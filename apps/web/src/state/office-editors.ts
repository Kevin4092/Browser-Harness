/**
 * Offene Dokumente im Office-Editor. Jeder Editor lebt in einem eigenen Element direkt unter <body>, das über den Platz
 * in der Vorschau gelegt wird: Ein Rahmen, der im DOM wandert, lädt neu, und beim Tabwechsel ginge der Stand verloren.
 */
import type { OfficeSaveResult, OfficeSession } from '../agent/protocol';
import { type Box, boxesScript, CONTENT_SCRIPT, diffScript, mergeBoxes, REMEMBER, showBoxes, SINCE } from './office-changes';

export type OfficeStatus = 'loading' | 'ready' | 'failed' | 'conflict';
export interface OfficeSelection {
  /** Ortsangabe, z. B. „Blatt Umsatz, B2:C5“; bei Word leer */
  where: string;
  text: string;
  /** nur Cursor bzw. einzelne Zelle: Zusammenhang, aber keine bewusste Auswahl */
  single?: boolean;
}
export interface OfficeDocState {
  status: OfficeStatus;
  saving: boolean;
  /** Neuer Stand lädt im Hintergrund, bis dahin ist der alte zu sehen */
  refreshing?: boolean;
  error?: string;
  selection?: OfficeSelection | null;
}

interface Deps {
  open(path: string): Promise<OfficeSession>;
  save(path: string, opts: { copy?: boolean; byAgent?: boolean }): Promise<{ result: OfficeSaveResult; path: string }>;
  /** @param id Sitzung; beim nahtlosen Wechsel gibt es für kurze Zeit zwei */
  close(path: string, id?: string): Promise<void>;
  changed(docs: Record<string, OfficeDocState>): void;
  notice(text: string): void;
  dark(): boolean;
}

interface DocEditor {
  destroyEditor(): void;
}
type DocsApi = { DocEditor: new (id: string, config: Record<string, unknown>) => DocEditor };

interface Doc {
  path: string;
  state: OfficeDocState;
  el: HTMLElement;
  editor?: DocEditor;
  plugin?: MessageEventSource;
  selectionCode: string;
  /** Der Editor überträgt gerade Änderungen an seinen Server */
  busy: boolean;
  /** Sitzung beim Gateway */
  id?: string;
  /** Alter Stand, der sichtbar bleibt, bis dieser hier fertig geladen ist */
  previous?: Doc;
  /** Stelle, die nach dem Laden zu sehen sein soll */
  view?: Promise<unknown>;
  /** Inhalt des alten Stands, um die Änderungen des neuen zu zeigen */
  before?: Promise<unknown>;
  slide?: number;
  /** Bis dahin nimmt sich der Editor den Fokus nur selbst, geklickt hat niemand */
  startsUntil: number;
  /** Zeiger und Rahmen des Agenten */
  pointer?: { stop(): void };
  /** Verlauf beim letzten geprüften Stand (MARK) */
  mark?: unknown;
  /** Wie oft der Editor „alles übertragen“ gemeldet hat */
  transfers: number;
  /** Letzte Meldung „geändert“ bzw. letztes Skript */
  changedAt: number;
  /** Änderungen, die noch nicht in der Datei stehen */
  unsaved: boolean;
  /** Darunter eigene Eingaben des Nutzers (sonst nur Nachzügler einer Änderung des Agenten) */
  typed?: boolean;
  saveTimer?: ReturnType<typeof setTimeout>;
  /** Auswahl wird gerade abgefragt */
  asking?: boolean;
  saving?: Promise<void>;
  running: number;
  ready: Promise<void>;
  settle(ok: boolean, error?: string): void;
  used: number;
}

const MAX_OPEN = 3;
const SAVE_AFTER_MS = 1500;
/** Echte Änderungen meldet der Editor nach etwa einer Sekunde als übertragen */
const XLSX_SETTLE_MS = 2500;
/** So lange nach einem ändernden Skript auf die Übertragung warten; Word und Excel brauchen gut eine Sekunde */
const TRANSFER_MS = 6000;
/** Neuer Stand liegt fertig unter dem alten: kurz Zeit zum Zeichnen */
const SWAP_MS = 250;
/** So lange nach dem Öffnen greift der Editor noch von selbst nach dem Fokus */
const START_FOCUS_MS = 1500;
/** Großzügig: Beim Start des Editors stockt die Seite, und zwischen Verlust und Meldung vergeht Zeit */
const LOST_MS = 3000;
const OPEN_TIMEOUT_MS = 45_000;
const RUN_TIMEOUT_MS = 60_000;

/** Direktverbindungen (WebRTC) deckt die Sicherheitsrichtlinie des Editors nicht ab, deshalb verschwinden sie, bevor ein Skript des Agenten läuft */
const LOCKDOWN = `(function(){if(typeof RTCPeerConnection!=='undefined')RTCPeerConnection=undefined;if(typeof webkitRTCPeerConnection!=='undefined')webkitRTCPeerConnection=undefined;return typeof RTCPeerConnection})()`;

/** Nach dem Umschalten zeichnen Word und PowerPoint die Seite nicht immer von selbst neu */
const REPAINT = `(function(){var c=Asc.editor.WordControl;if(c){c.OnRePaintAttack();c.OnScroll()}return 1})()`;

/** Stand des Verlaufs: ändert sich mit jeder Änderung am Dokument, nicht beim Lesen */
const MARK = `(function(){var h=AscCommon.History;return h.Index+'/'+(h.Points?h.Points.length:0)})()`;

/** Sichtbare Stelle: Blatt, Folie bzw. Bildlauf */
const VIEW = `(function(){var a=Asc.editor,w=a.WordControl;if(a.wb)return JSON.stringify({sheet:a.asc_getActiveWorksheetIndex()});return JSON.stringify({page:a.getCurrentPage(),y:w?w.m_dScrollY:0})})()`;
const showView = (v: string) =>
  `(function(){var v=${v},a=Asc.editor,w=a.WordControl;if(a.wb){if(v.sheet<a.asc_getWorksheetsCount())a.asc_showWorksheet(v.sheet)}else if(w&&w.m_oLogicDocument&&a.getCountPages){if(v.y===undefined||a.editorId===AscCommon.c_oEditorId.Presentation){if(v.page<a.getCountPages())w.GoToPage(v.page)}else if(w.m_oScrollVerApi)w.m_oScrollVerApi.scrollToY(Math.min(v.y,w.m_dScrollY_max))}return 1})()`;

/** Hell/Dunkel im laufenden Editor umstellen: Neu laden würde den Rückgängig-Verlauf kosten. Gleiche Namen wie im Gateway (office-editor.ts). */
const themeScript = (dark: boolean) =>
  `(function(){var t='${dark ? 'theme-night' : 'theme-classic-light'}',T=Common.UI.Themes;if(T.currentThemeId()===t)return false;T.setTheme(t);return true})()`;

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
let seq = 0;

export const isEditable = (path: string): boolean => /\.(docx|xlsx|pptx)$/i.test(path);

export class OfficeEditors {
  private docs = new Map<string, Doc>();
  private replies = new Map<number, { doc: Doc; end: (result: unknown) => void }>();
  private library?: Promise<DocsApi>;
  private slot?: { path: string; el: HTMLElement };

  private wasFocused = false;
  private lost?: { el: HTMLElement; at: number };

  constructor(private deps: Deps) {
    // Ohne Browserfenster (z. B. in Tests) gibt es nichts zu beobachten
    if (typeof window === 'undefined') return;
    setInterval(() => this.watchSelection(), 700);
    addEventListener('message', (e) => this.onMessage(e));
    addEventListener('focusout', (e) => (this.lost = { el: e.target as HTMLElement, at: Date.now() }));
    addEventListener('blur', () => setTimeout(() => this.keepFocus()));
    addEventListener('beforeunload', (e) => {
      if (![...this.docs.values()].some((d) => d.unsaved || d.busy)) return;
      void this.flush();
      e.preventDefault();
    });
  }

  // ───────────── Öffnen und Schließen ─────────────

  /** Öffnet das Dokument (falls nötig) und wartet, bis es bedienbar ist */
  open(path: string, previous?: Doc): Promise<void> {
    const known = this.docs.get(path);
    if (known) {
      known.used = Date.now();
      return known.ready;
    }
    const el = document.createElement('div');
    el.className = 'office-layer';
    document.body.append(el);
    let ok!: () => void;
    let no!: (e: Error) => void;
    const ready = new Promise<void>((a, b) => ((ok = a), (no = b)));
    ready.catch(() => undefined);
    const doc: Doc = {
      path,
      el,
      ready,
      state: { status: 'loading', saving: false },
      selectionCode: '',
      busy: false,
      transfers: 0,
      changedAt: 0,
      startsUntil: Infinity,
      unsaved: false,
      running: 0,
      previous,
      used: Date.now(),
      settle: (good, error) => {
        if (doc.state.status !== 'loading') return;
        this.update(doc, { status: good ? 'ready' : 'failed', error });
        doc.startsUntil = Date.now() + START_FOCUS_MS;
        if (good) {
          void this.applyTheme(doc);
          void this.ask(doc, MARK, false).then((m) => (doc.mark ??= m));
          if (doc.previous) void this.swap(doc);
          ok();
        } else {
          no(new Error(error));
          this.retire(doc);
          this.teardown(doc);
        }
      },
    };
    this.docs.set(path, doc);
    this.update(doc, {});
    this.place();
    setTimeout(() => doc.settle(false, 'Der Office-Editor hat nicht rechtzeitig geöffnet.'), OPEN_TIMEOUT_MS);
    void this.start(doc).catch((e) => doc.settle(false, (e as Error).message));
    void this.trim();
    return ready;
  }

  private async start(doc: Doc): Promise<void> {
    const s = await this.deps.open(doc.path);
    const api = await (this.library ??= loadLibrary(s.script).catch((e) => {
      this.library = undefined;
      throw e;
    }));
    if (this.docs.get(doc.path) !== doc) {
      void this.deps.close(doc.path, s.id).catch(() => undefined);
      return;
    }
    doc.id = s.id;
    doc.selectionCode = s.selection;
    const holder = document.createElement('div');
    holder.id = `office-${++seq}`;
    doc.el.append(holder);
    doc.editor = new api.DocEditor(holder.id, {
      ...s.config,
      events: {
        onDocumentStateChange: (e: { data: boolean }) => this.onStateChange(doc, e.data),
        onError: (e: { data?: { errorDescription?: string } }) => doc.settle(false, e.data?.errorDescription || 'Der Office-Editor konnte die Datei nicht öffnen.'),
      },
    });
  }

  private teardown(doc: Doc): void {
    doc.pointer?.stop();
    for (const r of [...this.replies.values()]) if (r.doc === doc) r.end(undefined);
    clearTimeout(doc.saveTimer);
    try {
      doc.editor?.destroyEditor();
    } catch {
      /* Rahmen schon weg */
    }
    doc.el.remove();
    doc.plugin = undefined;
    if (doc.id) void this.deps.close(doc.path, doc.id).catch(() => undefined);
  }

  // ───────────── Nahtloser Wechsel ─────────────

  /** Neuen Inhalt laden, ohne dass die Ansicht verschwindet: der alte Stand bleibt darüber liegen, bis der neue fertig ist */
  private refresh(old: Doc): void {
    const { path } = old;
    // Gerade nicht zu sehen: erst beim nächsten Gebrauch öffnen
    if (this.slot?.path !== path) return this.drop(old);
    if (old.state.status === 'ready') this.retire(old);
    // Lädt schon ein neuer Stand, ist auch der überholt; sichtbar bleibt weiter der letzte fertige
    const shown = old.state.status === 'loading' ? old.previous : old;
    const view = old === shown ? this.ask(old, VIEW, false) : old.view;
    const before = old === shown ? this.ask(old, CONTENT_SCRIPT, false) : old.before;
    if (old !== shown) old.previous = undefined;
    this.docs.delete(path);
    if (old !== shown) this.discard(old);
    clearTimeout(shown?.saveTimer);
    void this.open(path, shown).catch(() => undefined);
    const doc = this.docs.get(path)!;
    doc.view = view;
    doc.before = before;
    doc.slide = old.slide;
    // Eingaben in den alten Stand gingen verloren
    if (shown) shown.el.inert = true;
    this.publish();
  }

  private async swap(doc: Doc): Promise<void> {
    const view = await Promise.race([doc.view, wait(500)]);
    if (doc.slide !== undefined) await this.ask(doc, showView(JSON.stringify({ page: doc.slide })), false);
    else if (typeof view === 'string') await this.ask(doc, showView(view), false);
    doc.slide = undefined;
    await wait(SWAP_MS);
    this.retire(doc);
    const before = await Promise.race([doc.before, wait(500)]);
    doc.before = undefined;
    if (typeof before === 'string') void this.point(doc, diffScript(before));
  }

  /** Alten Stand wegräumen */
  private retire(doc: Doc): void {
    const old = doc.previous;
    if (!old) return;
    doc.previous = undefined;
    const focused = this.hasFocus(old);
    this.teardown(old);
    if (focused) {
      doc.startsUntil = 0;
      (doc.el.querySelector('iframe') as HTMLElement | null)?.focus?.();
    }
    this.place();
    this.publish();
  }

  /** Halb geladenen Stand verwerfen */
  private discard(doc: Doc): void {
    doc.settle(false, 'Das Dokument wurde geschlossen.');
  }

  /** Folie zeigen (ab 1), auch wenn der neue Stand noch lädt */
  showSlide(path: string, slide: number): void {
    const doc = this.docs.get(path);
    if (!doc) return;
    doc.slide = slide - 1;
    if (doc.state.status === 'ready' && !doc.previous) void this.ask(doc, showView(JSON.stringify({ page: slide - 1 })), false).then(() => (doc.slide = undefined));
  }

  /** Schließt ohne zu sichern; davor flush() */
  private drop(doc: Doc): void {
    if (this.docs.get(doc.path) !== doc) return;
    this.docs.delete(doc.path);
    this.retire(doc);
    doc.settle(false, 'Das Dokument wurde geschlossen.');
    if (doc.state.status !== 'failed') this.teardown(doc);
    this.publish();
  }

  /** Nicht mehr als MAX_OPEN Dokumente gleichzeitig, das am längsten unbenutzte zuerst */
  private async trim(): Promise<void> {
    const spare = [...this.docs.values()].filter((d) => d.path !== this.slot?.path && !d.running && d.state.status === 'ready').sort((a, b) => a.used - b.used);
    while (this.docs.size > MAX_OPEN && spare.length) {
      const d = spare.shift()!;
      await this.save(d);
      if (!d.unsaved) this.drop(d);
    }
  }

  // ───────────── Platz in der Vorschau ─────────────

  show(path: string, el: HTMLElement): () => void {
    const slot = { path, el };
    this.slot = slot;
    void this.open(path).catch(() => undefined);
    let frame = 0;
    const follow = () => {
      this.place();
      frame = requestAnimationFrame(follow);
    };
    follow();
    return () => {
      cancelAnimationFrame(frame);
      if (this.slot === slot) this.slot = undefined;
      this.place();
    };
  }

  private place(): void {
    for (const d of this.docs.values()) {
      const on = this.slot?.path === d.path && d.state.status !== 'failed';
      const r = on ? this.slot!.el.getBoundingClientRect() : null;
      for (const x of d.previous ? [d, d.previous] : [d]) {
        if (x.el.classList.contains('is-shown') !== on) x.el.classList.toggle('is-shown', on);
        // Der neue Stand lädt sichtbar, aber unter dem alten: Verborgene Rahmen zeichnet der Browser nicht
        if (x.el.classList.contains('is-under') !== !!x.previous) x.el.classList.toggle('is-under', !!x.previous);
        if (!r) continue;
        const css = `left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px`;
        if (x.el.dataset.box !== css) {
          x.el.dataset.box = css;
          x.el.style.cssText = css;
        }
      }
    }
  }

  // ───────────── Sichern ─────────────

  private onStateChange(doc: Doc, busy: boolean): void {
    if (this.docs.get(doc.path) !== doc) return;
    doc.busy = busy;
    if (busy) {
      const before = { unsaved: doc.unsaved, typed: doc.typed };
      doc.changedAt = Date.now();
      doc.unsaved = true;
      if (!doc.running && this.hasFocus(doc)) doc.typed = true;
      clearTimeout(doc.saveTimer);
      void this.falseAlarm(doc, before);
    } else {
      // Übertragen wird nur, was sich wirklich geändert hat
      doc.transfers++;
      doc.unsaved = true;
      if (!doc.running && this.hasFocus(doc)) doc.typed = true;
      this.saveSoon(doc);
    }
  }

  /** „Geändert“ meldet der Editor auch beim Blättern zwischen Folien, dann aber nie „fertig“. Ohne neuen Eintrag im Verlauf zählt es nicht. */
  private async falseAlarm(doc: Doc, before: { unsaved: boolean; typed?: boolean }): Promise<void> {
    const { transfers, changedAt } = doc;
    const mark = await this.ask(doc, MARK, false);
    const same = mark !== undefined && mark === doc.mark;
    if (mark !== undefined) doc.mark = mark;
    if (!same || doc.transfers !== transfers || doc.changedAt !== changedAt) return;
    doc.busy = false;
    Object.assign(doc, before);
    if (doc.unsaved) this.saveSoon(doc);
  }

  private saveSoon(doc: Doc): void {
    clearTimeout(doc.saveTimer);
    if (doc.state.status === 'ready') doc.saveTimer = setTimeout(() => void this.save(doc), SAVE_AFTER_MS);
  }

  /** Wartet, bis der Editor alles übertragen hat; sonst fehlt das zuletzt Getippte */
  private async settled(doc: Doc): Promise<void> {
    await wait(60);
    for (let i = 0; doc.busy && i < 150; i++) {
      // Excel meldet nach Skripten, die nur lesen, „geändert“, aber nie „fertig“
      if (/\.xlsx$/i.test(doc.path) && Date.now() - doc.changedAt > XLSX_SETTLE_MS) doc.busy = false;
      else await wait(100);
    }
  }

  private save(doc: Doc): Promise<void> {
    if (doc.saving) return doc.saving.then(() => (doc.unsaved ? this.save(doc) : undefined));
    if (!doc.unsaved || doc.state.status !== 'ready') return Promise.resolve();
    clearTimeout(doc.saveTimer);
    const work = async () => {
      this.update(doc, { saving: true });
      let typed = false;
      try {
        await this.settled(doc);
        // Fehlalarm, siehe falseAlarm
        if (!doc.unsaved) return;
        typed = !!doc.typed;
        doc.unsaved = false;
        doc.typed = false;
        const { result } = await this.deps.save(doc.path, { byAgent: !typed });
        if (result === 'conflict') {
          doc.unsaved = true;
          doc.typed ||= typed;
          this.update(doc, { status: 'conflict' });
        } else this.update(doc, { error: undefined });
      } catch (e) {
        doc.unsaved = true;
        doc.typed ||= typed;
        this.update(doc, { error: `Noch nicht gespeichert: ${(e as Error).message}` });
        clearTimeout(doc.saveTimer);
        doc.saveTimer = setTimeout(() => void this.save(doc), 10_000);
      } finally {
        this.update(doc, { saving: false });
      }
    };
    doc.saving = work().finally(() => (doc.saving = undefined));
    return doc.saving;
  }

  /** Alles Getippte in die Dateien schreiben; close = danach alle Dokumente schließen */
  async flush(close = false): Promise<void> {
    const docs = [...this.docs.values()];
    await Promise.all(docs.map((d) => this.save(d)));
    if (!close) return;
    for (const d of docs) {
      if (d.unsaved) {
        const r = await this.deps.save(d.path, { copy: true }).catch(() => null);
        if (r) this.deps.notice(`Deine Fassung von ${d.path} liegt als Kopie in ${r.path}.`);
      }
      this.drop(d);
    }
  }

  /** Die Datei hat von anderer Seite einen neuen Inhalt bekommen */
  fileChanged(path: string): void {
    const doc = this.docs.get(path);
    if (!doc || doc.state.status === 'conflict') return;
    // Nachzügler einer Änderung des Agenten sind kein Grund, den Nutzer zu fragen
    if (doc.unsaved && (doc.typed || doc.state.error) && doc.state.status === 'ready') this.update(doc, { status: 'conflict' });
    else this.refresh(doc);
  }

  reload(path: string): void {
    const doc = this.docs.get(path);
    if (!doc) return;
    this.drop(doc);
    if (this.slot?.path === path) void this.open(path).catch(() => undefined);
  }

  async keepCopy(path: string): Promise<string> {
    const r = await this.deps.save(path, { copy: true });
    this.reload(path);
    return r.path;
  }

  // ───────────── Skripte und Auswahl ─────────────

  isOpen(path: string): boolean {
    return this.docs.get(path)?.state.status === 'ready';
  }

  /** null = nicht offen bzw. Editor nicht nutzbar */
  async run(path: string, code: string, open: boolean): Promise<{ result: unknown; changed: boolean } | null> {
    const status = this.docs.get(path)?.state.status;
    if (status === 'failed' || status === 'conflict' || (!status && !open)) return null;
    // Lädt gerade ein neuerer Stand nach, zählt der
    for (let last: Doc | undefined; ; ) {
      try {
        await this.open(path);
        break;
      } catch {
        const now = this.docs.get(path);
        if (!now || now === last || now.state.status === 'failed') return null;
        last = now;
      }
    }
    const doc = this.docs.get(path);
    if (!doc) return null;
    doc.running++;
    try {
      await this.save(doc);
      // Eigene Eingaben des Nutzers ließen sich nicht sichern: dann nichts darüber laufen lassen
      if (doc.state.status !== 'ready' || (doc.unsaved && doc.typed)) return null;
      const [mark, transfers] = [await this.mark(doc), doc.transfers];
      await this.ask(doc, REMEMBER, false);
      const result = await this.ask(doc, code, true);
      const after = await this.mark(doc);
      // Gleich nachsehen: Mit der Übertragung räumt der Editor seinen Verlauf auf
      if (mark !== after) await this.point(doc, SINCE);
      doc.mark = after;
      if (this.docs.get(path) !== doc) return null;
      doc.changedAt = Date.now();
      const changed = mark !== after;
      // „Geändert“ und „übertragen“ meldet der Editor erst bis zu anderthalb Sekunden nach dem Skript; vorher gäbe es nichts zu sichern
      if (changed) {
        for (let i = 0; doc.transfers === transfers && i < TRANSFER_MS / 50; i++) await wait(50);
        await this.settled(doc);
      } else doc.busy = false;
      if (this.docs.get(path) !== doc) return null;
      // Gleich danach sichert der Agent selbst und verbucht die Änderung in seinem Zug
      doc.unsaved = false;
      clearTimeout(doc.saveTimer);
      return { result, changed };
    } finally {
      doc.running--;
    }
  }

  /** Zeigt dem Nutzer, was sich gerade geändert hat. Wartet nur auf das Ermitteln, nicht auf die Bewegung. */
  private async point(doc: Doc, find: string): Promise<void> {
    if (this.slot?.path !== doc.path || this.docs.get(doc.path) !== doc) return;
    if (!(await this.ask(doc, find, false))) return;
    void (async () => {
      // Arbeitet der Nutzer selbst im Dokument, bleibt seine Ansicht stehen
      const places = async (go: boolean): Promise<Box[]> => {
        const raw = await this.ask(doc, boxesScript(go), false);
        return typeof raw === 'string' ? (JSON.parse(raw) as Box[]) : [];
      };
      let boxes: Box[] = [];
      // Word springt kurz nach dem Skript noch einmal zur Schreibmarke zurück
      for (let i = 0; i < 4 && !boxes.length; i++) {
        await places(!this.hasFocus(doc));
        await wait(120);
        boxes = mergeBoxes(await places(false));
      }
      if (!boxes.length || this.slot?.path !== doc.path || this.docs.get(doc.path) !== doc) return;
      doc.pointer?.stop();
      const shown = showBoxes(doc.el, boxes);
      doc.pointer = shown;
      let on = true;
      void shown.done.then(() => (on = false));
      // Blättert der Nutzer weiter, stimmen die Rahmen nicht mehr
      const view = await this.ask(doc, VIEW, false);
      while (on) {
        await wait(200);
        if (on && (await this.ask(doc, VIEW, false)) !== view) shown.stop();
      }
    })().catch(() => undefined);
  }

  /** Solange der Editor nach dem ersten Skript noch beschäftigt ist, antwortet er leer; das ist keine Änderung */
  private async mark(doc: Doc): Promise<unknown> {
    for (let i = 0; ; i++) {
      const m = await this.ask(doc, MARK, false);
      if (m !== undefined || i === 50 || ![...this.docs.values()].includes(doc)) return m;
      await wait(60);
    }
  }

  private ask(doc: Doc, code: string, recalculate: boolean): Promise<unknown> {
    const id = ++seq;
    if (!doc.plugin) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      const end = (r: unknown) => {
        clearTimeout(timer);
        this.replies.delete(id);
        resolve(r);
      };
      const timer = setTimeout(() => end(undefined), RUN_TIMEOUT_MS);
      this.replies.set(id, { doc, end });
      (doc.plugin as Window).postMessage({ bhOffice: true, id, code, recalculate }, location.origin);
    });
  }

  private onMessage(e: MessageEvent): void {
    const m = e.data as { bhOffice?: boolean; id?: number; result?: unknown; ready?: boolean } | null;
    if (!m || m.bhOffice !== true || e.origin !== location.origin || !e.source) return;
    const from = (e.source as Window).parent;
    const doc = [...this.docs.values()].flatMap((d) => (d.previous ? [d, d.previous] : [d])).find((d) => d.el.querySelector('iframe')?.contentWindow === from);
    if (!doc) return;
    if (m.ready) {
      doc.plugin = e.source;
      void this.ask(doc, LOCKDOWN, false).then((r) => doc.settle(r === 'undefined', r === 'undefined' ? undefined : 'Der Office-Editor ließ sich nicht absichern.'));
    } else if (m.id !== undefined) this.replies.get(m.id)?.end(m.result);
  }

  /**
   * Auswahl mitlesen, solange der Nutzer im Editor arbeitet, und noch einmal, wenn er in den Chat wechselt.
   * Abgefragt statt gemeldet, weil der Editor Auswahl-Ereignisse nicht verlässlich an Plugins gibt.
   */
  private watchSelection(): void {
    const doc = this.slot && this.docs.get(this.slot.path);
    const focused = !!doc && this.hasFocus(doc);
    const left = !focused && this.wasFocused;
    this.wasFocused = focused;
    if (doc && (focused || left) && doc.state.status === 'ready' && !doc.busy && !doc.running && !doc.asking) void this.readSelection(doc);
  }

  /** Hell oder Dunkel der App in alle offenen Editoren übernehmen */
  themeChanged(): void {
    for (const doc of this.docs.values()) if (doc.state.status === 'ready') void this.applyTheme(doc);
  }

  private async applyTheme(doc: Doc): Promise<void> {
    const changed = await this.ask(doc, themeScript(this.deps.dark()), false);
    if (!changed) return;
    await wait(300);
    if (this.docs.get(doc.path) === doc) await this.ask(doc, REPAINT, false);
  }

  /** Beim Öffnen reißt der Editor den Fokus an sich; wer gerade im Chat tippt, schriebe sonst ins Dokument */
  private keepFocus(): void {
    const frame = document.activeElement;
    const doc = [...this.docs.values()].find((d) => frame && d.el.contains(frame));
    if (!doc || Date.now() > doc.startsUntil || (doc.state.status === 'ready' && frame!.matches(':hover'))) return;
    if (this.lost && this.lost.el.isConnected && Date.now() - this.lost.at < LOST_MS) this.lost.el.focus({ preventScroll: true });
    else (frame as HTMLElement).blur();
  }

  private hasFocus(doc: Doc): boolean {
    return document.hasFocus() && document.activeElement === doc.el.querySelector('iframe');
  }

  private async readSelection(doc: Doc): Promise<void> {
    doc.asking = true;
    const raw = await this.ask(doc, doc.selectionCode, false);
    doc.asking = false;
    let selection: OfficeSelection | null = null;
    try {
      selection = (JSON.parse(String(raw)) as { ok?: OfficeSelection | null }).ok ?? null;
    } catch {
      return;
    }
    if (JSON.stringify(selection) !== JSON.stringify(doc.state.selection ?? null)) this.update(doc, { selection });
  }

  private update(doc: Doc, patch: Partial<OfficeDocState>): void {
    doc.state = { ...doc.state, ...patch };
    if (this.docs.get(doc.path) === doc) this.publish();
  }

  private publish(): void {
    this.deps.changed(Object.fromEntries([...this.docs].map(([p, d]) => [p, d.previous ? { ...d.state, status: 'ready' as const, refreshing: true } : d.state])));
  }
}

function loadLibrary(src: string): Promise<DocsApi> {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => {
      const api = (window as unknown as { DocsAPI?: DocsApi }).DocsAPI;
      if (api) resolve(api);
      else reject(new Error('Der Office-Editor antwortet nicht wie erwartet.'));
    };
    s.onerror = () => {
      s.remove();
      reject(new Error('Der Office-Editor ist nicht erreichbar.'));
    };
    document.head.append(s);
  });
}
