/**
 * Sitzungen des Browsers auf dem Server: je Nutzer ein eigener Browser-Kontext (Cookies nur im Speicher) mit
 * Tabs, Bild- und Zustandsstrom und den Eingaben des Nutzers. Ende heißt: Kontext wirklich löschen.
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { type BrowserDialog, type BrowserEvent, type BrowserPointer, type BrowserInput, type BrowserInputResult, type BrowserTab, type BrowserTransferFile, encodeEvent, encodeFrame, FRAME_IMAGE, FRAME_PING } from '@bh/model-client';
import type { Cdp } from './cdp.js';
import type { ServerBrowserConfig } from './config.js';
import { clipboardKey, keyEvent } from './keys.js';
import { type BrowserConnection, connectBrowser } from './launch.js';
import { decide, makePolicy, normalizeHost, type Policy, portOf } from './policy.js';
import { EgressProxy } from './proxy.js';

export const MAX_TABS = 8;
export const MAX_TRANSFER_BYTES = 15 * 1024 * 1024;
const MAX_CACHED_DOWNLOADS = 5;
const PING_MS = 15_000;
const MAX_FRAMES_PER_TAB = 50;

export interface CachedDownload {
  id: string;
  filename: string;
  mime: string;
  data: Buffer;
  createdAt: number;
}

export interface DownloadBegin {
  url: string;
  suggestedFilename: string;
  frameId: string;
  guid: string;
}

export function sanitizeFilename(name: string, fallback = 'download'): string {
  const cleaned = name.replace(/[\r\n\0]+/g, '').replace(/[/\\]+/g, '_').replace(/^\.+/, '').trim();
  return (cleaned || fallback).slice(0, 200);
}

export class BrowserError extends Error {
  constructor(
    message: string,
    public status: 400 | 404 | 409 | 429 | 502 = 409,
  ) {
    super(message);
    this.name = 'BrowserError';
  }
}

let pageScript: string | undefined;
const loadPageScript = () => (pageScript ??= fs.readFileSync(new URL('./page-script.js', import.meta.url), 'utf8'));

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface Viewport {
  width: number;
  height: number;
}

export const clampViewport = (w: unknown, h: unknown): Viewport => {
  const clamp = (v: unknown, fallback: number, min: number, max: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : fallback);
  return { width: clamp(w, 1280, 320, 2560), height: clamp(h, 800, 240, 2000) };
};

export const CRASHED = 'Die Seite ist abgestürzt. Öffne sie mit BrowserOpen neu.';

/**
 * Nur das geht noch an eine abgestürzte Seite. Andere Befehle, etwa das Bild zu übertragen oder die Größe zu ändern,
 * können in diesem Zustand das ganze Chromium mitreißen und damit die Sitzungen aller Nutzer.
 */
const REVIVES = new Set(['Page.navigate', 'Page.reload', 'Page.close', 'Page.getNavigationHistory', 'Page.navigateToHistoryEntry']);

export class Tab {
  url = 'about:blank';
  title = '';
  loading = false;
  shared = true;
  paused = false;
  blocked?: string;
  /** Fehler- oder Warnseite von Chromium, z. B. bei ungültigem Zertifikat */
  failed = false;
  /** Der Prozess der Seite ist abgestürzt; erst eine neue Navigation belebt den Tab wieder */
  crashed = false;
  canGoBack = false;
  canGoForward = false;
  dialog: BrowserDialog | null = null;
  /** CDP-Sitzungen eingebetteter Rahmen anderer Herkunft */
  readonly frames = new Set<string>();
  private worlds = new Map<string, number>();
  private dialogWaiters = new Set<() => void>();
  private crashWaiters = new Set<(e: Error) => void>();

  constructor(
    readonly id: string,
    readonly targetId: string,
    readonly sid: string,
    private cdp: () => Cdp,
  ) {}

  send<T = any>(method: string, params: Record<string, unknown> = {}, timeoutMs?: number): Promise<T> {
    return this.raw<T>(this.sid, method, params, timeoutMs);
  }

  /** Stürzt die Seite ab, kommen Antworten nie: dann sofort scheitern statt bis zum Zeitlimit zu warten */
  private async raw<T = any>(sid: string, method: string, params: Record<string, unknown>, timeoutMs?: number): Promise<T> {
    if (this.crashed && !REVIVES.has(method)) throw new BrowserError(CRASHED);
    let onCrash!: (e: Error) => void;
    const crash = new Promise<never>((_, reject) => (onCrash = reject));
    crash.catch(() => undefined);
    const work = this.cdp().send<T>(method, params, sid, timeoutMs);
    work.catch(() => undefined);
    this.crashWaiters.add(onCrash);
    try {
      return await Promise.race([work, crash]);
    } finally {
      this.crashWaiters.delete(onCrash);
    }
  }

  markCrashed(): void {
    this.crashed = true;
    this.loading = false;
    this.paused = false;
    this.dialog = null;
    this.worlds.clear();
    for (const fail of this.crashWaiters) fail(new BrowserError(CRASHED));
    this.crashWaiters.clear();
  }

  /** Erfüllt, sobald ein Dialog offen ist: solange steht die Seite still, und Befehle kommen nicht zurück */
  private dialogOpened(): { promise: Promise<void>; dispose(): void } {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => (resolve = r));
    if (this.dialog) resolve();
    else this.dialogWaiters.add(resolve);
    return { promise, dispose: () => this.dialogWaiters.delete(resolve) };
  }

  async unlessDialog<T>(work: Promise<T>): Promise<T | undefined> {
    const d = this.dialogOpened();
    work.catch(() => undefined);
    try {
      return await Promise.race([work, d.promise.then(() => undefined)]);
    } finally {
      d.dispose();
    }
  }

  openDialog(dialog: BrowserDialog): void {
    this.dialog = dialog;
    for (const w of this.dialogWaiters) w();
    this.dialogWaiters.clear();
  }

  resetWorlds(): void {
    this.worlds.clear();
  }

  private async world(sid: string, frameId: string): Promise<number> {
    const key = `${sid}/${frameId}`;
    const known = this.worlds.get(key);
    if (known !== undefined) return known;
    const { executionContextId } = await this.raw<{ executionContextId: number }>(sid, 'Page.createIsolatedWorld', { frameId, worldName: 'bh' }, 5000);
    await this.raw(sid, 'Runtime.evaluate', { expression: loadPageScript(), contextId: executionContextId }, 5000);
    this.worlds.set(key, executionContextId);
    return executionContextId;
  }

  private async evalIn<T>(sid: string, frameId: string, fn: string, args: unknown[]): Promise<T> {
    const expression = `__bh.${fn}(${args.map((a) => JSON.stringify(a ?? null)).join(',')})`;
    for (let attempt = 0; ; attempt++) {
      try {
        const contextId = await this.world(sid, frameId);
        const r = await this.raw(sid, 'Runtime.evaluate', { expression, contextId, returnByValue: true, awaitPromise: true }, 15_000);
        if (r.exceptionDetails) throw new Error(String(r.exceptionDetails.exception?.description ?? 'Fehler im Seitenskript').split('\n')[0]);
        return r.result.value as T;
      } catch (e) {
        // Nach einer Navigation gibt es die alte Welt nicht mehr
        if (attempt >= 2 || !/context|uniqueContextId|Inspected target navigated/i.test((e as Error).message)) throw e;
        this.worlds.delete(`${sid}/${frameId}`);
        await sleep(150);
      }
    }
  }

  /** Aufruf im Seitenskript des Hauptrahmens */
  call<T = any>(fn: string, ...args: unknown[]): Promise<T> {
    if (this.dialog) return Promise.reject(new BrowserError('Auf der Seite ist ein Dialog offen. Der Nutzer muss ihn im Reiter „Browser“ beantworten.'));
    return this.evalIn<T>(this.sid, this.targetId, fn, args);
  }

  /** Ist irgendwo (auch in eingebetteten Rahmen) ein sichtbares Passwort- oder Einmalcode-Feld? */
  async needsLogin(): Promise<boolean> {
    if (this.dialog) return this.paused;
    if (this.crashed) return false;
    let count = 0;
    for (const sid of [this.sid, ...this.frames]) {
      const tree = await this.raw<{ frameTree: any }>(sid, 'Page.getFrameTree', {}, 5000)
        .catch((e) => {
          if (sid === this.sid) throw e;
          return null;
        });
      const list = tree ? [tree.frameTree] : [];
      while (list.length && count < MAX_FRAMES_PER_TAB) {
        const node = list.shift()!;
        list.push(...(node.childFrames ?? []));
        count++;
        const main = sid === this.sid && node.frame.id === this.targetId;
        const found = await this.evalIn<boolean>(sid, node.frame.id, 'sensitive', []).catch((e) => {
          if (main) throw e;
          return false;
        });
        if (found) return (this.paused = true);
      }
    }
    return (this.paused = false);
  }

  info(): BrowserTab {
    return { id: this.id, title: this.title, url: this.url, loading: this.loading, shared: this.shared, paused: this.paused, canGoBack: this.canGoBack, canGoForward: this.canGoForward, ...(this.blocked ? { blocked: this.blocked } : {}) };
  }
}

interface Stream {
  events: BrowserEvent[];
  dirty: boolean;
  /** jüngstes Bild; wird erst beim Abholen bestätigt, ältere werden verworfen */
  image?: { data: Uint8Array; ack?: () => void; late: boolean };
  waiting: boolean;
  closed: boolean;
  wake?: () => void;
}

export class Session {
  readonly id = randomUUID();
  readonly tabs: Tab[] = [];
  activeId: string | null = null;
  lastUsed = Date.now();
  /** nächste freie Elementkennung, über alle Tabs eindeutig */
  nextRef = 1;
  /** Hosts, die der Nutzer dem Agenten bestätigt hat */
  readonly agentHosts = new Set<string>();
  readonly tickets = new Map<string, { fingerprint: string; expires: number }>();
  /** Heruntergeladene Dateien dieser Sitzung (nur im Speicher, beim Beenden weg) */
  readonly downloads = new Map<string, CachedDownload>();
  /** Wartende Agenten-Downloads, die Browser.downloadWillBegin selbst übernehmen */
  readonly downloadWaiters = new Set<(info: DownloadBegin) => void>();
  /** Offene Dateiauswahl, die der Nutzer im Reiter „Browser“ ausgelöst hat */
  pendingFileChooser: { tab: Tab; backendNodeId: number; multiple: boolean } | null = null;
  agentBusy = false;
  ended = false;
  /**
   * Eigene Zwischenablage dieser Sitzung. Die von Chromium teilen sich alle Nutzer des Prozesses, deshalb wird sie nie
   * gelesen. `shared`: durfte der Agent den Tab sehen, aus dem kopiert wurde?
   */
  clipboard: { text: string; html: string; tab: string; shared: boolean } | null = null;
  private tabSeq = 0;
  private pointed?: BrowserPointer;
  private stream?: Stream;
  private casting?: string;
  private queue: Promise<unknown> = Promise.resolve();
  private inputQueue: Promise<unknown> = Promise.resolve();
  private attached = new Map<string, () => void>();
  /** Fertig eingerichtete Tabs */
  private ready = new Set<string>();
  private cursor = 'default';
  private cursorAt = 0;
  private pauseTimer?: ReturnType<typeof setTimeout>;

  constructor(
    readonly userId: string,
    readonly contextId: string,
    public viewport: Viewport,
    private cdp: Cdp,
    private policy: Policy,
  ) {}

  touch(): void {
    this.lastUsed = Date.now();
  }

  get cdpClient(): Cdp {
    return this.cdp;
  }

  get active(): Tab | undefined {
    return this.tabs.find((t) => t.id === this.activeId);
  }

  tab(id: string): Tab | undefined {
    return this.tabs.find((t) => t.id === id);
  }

  /** Aufrufe des Agenten nacheinander */
  inTurn<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => undefined);
    return next;
  }

  // ───────────── Tabs ─────────────

  async createTab(url?: string): Promise<Tab> {
    if (this.tabs.length >= MAX_TABS) throw new BrowserError(`Es sind schon ${MAX_TABS} Tabs offen. Schließe zuerst einen.`);
    const { targetId } = await this.cdp.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank', browserContextId: this.contextId });
    // Nicht schon, wenn der Tab in der Liste steht: Eine Navigation während der Einrichtung lässt Chromium abstürzen
    if (!this.ready.has(targetId)) {
      await new Promise<void>((resolve, reject) => {
        this.attached.set(targetId, resolve);
        setTimeout(() => reject(new BrowserError('Der Browser hat keinen neuen Tab geöffnet.', 502)), 10_000).unref?.();
      }).finally(() => this.attached.delete(targetId));
    }
    const tab = this.tabs.find((t) => t.targetId === targetId);
    if (!tab) throw new BrowserError('Der Browser hat keinen neuen Tab geöffnet.', 502);
    await this.activate(tab.id);
    if (url) await this.navigate(tab, url);
    return tab;
  }

  /** Neue Seite (auch Popups, z. B. bei der Anmeldung über Firmen-SSO) */
  async adopt(sessionId: string, info: { targetId: string; openerId?: string }): Promise<void> {
    const opener = this.tabs.find((t) => t.targetId === info.openerId);
    const popupTooMany = this.tabs.length >= MAX_TABS;
    if (popupTooMany) {
      this.hint(`Es sind schon ${MAX_TABS} Tabs offen, ein weiteres Fenster wurde geschlossen.`);
      await this.cdp.send('Target.closeTarget', { targetId: info.targetId }).catch(() => undefined);
      return;
    }
    const tab = new Tab(`t${++this.tabSeq}`, info.targetId, sessionId, () => this.cdp);
    // Ein Popup aus einem gesperrten Tab bleibt gesperrt
    if (opener) tab.shared = opener.shared;
    this.tabs.push(tab);
    const setup = [
      tab.send('Page.enable'),
      tab.send('Emulation.setDeviceMetricsOverride', { ...this.viewport, deviceScaleFactor: 1, mobile: false }),
      // Auch Tabs im Hintergrund verhalten sich wie vorn, damit der Agent sie bedienen kann
      tab.send('Emulation.setFocusEmulationEnabled', { enabled: true }),
      tab.send('Page.setInterceptFileChooserDialog', { enabled: true }),
      tab.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true, filter: [{ type: 'iframe' }] }),
      tab.send('Runtime.runIfWaitingForDebugger'),
    ];
    await Promise.all(setup.map((p) => p.catch(() => undefined)));
    this.ready.add(info.targetId);
    this.attached.get(info.targetId)?.();
    if (opener) await this.activate(tab.id).catch(() => undefined);
    this.changed();
  }

  removeTab(tab: Tab): void {
    const i = this.tabs.indexOf(tab);
    if (i < 0) return;
    this.tabs.splice(i, 1);
    this.ready.delete(tab.targetId);
    if (this.pendingFileChooser?.tab === tab) this.pendingFileChooser = null;
    this.cdp.drop(tab.sid);
    if (this.casting === tab.sid) this.casting = undefined;
    if (this.activeId === tab.id) {
      this.activeId = null;
      const next = this.tabs[Math.min(i, this.tabs.length - 1)];
      if (next) void this.activate(next.id).catch(() => undefined);
    }
    this.changed();
  }

  async activate(id: string): Promise<void> {
    const tab = this.tab(id);
    if (!tab) return;
    this.activeId = id;
    await tab.unlessDialog(tab.send('Page.bringToFront')).catch(() => undefined);
    await this.cast();
    this.changed();
  }

  async navigate(tab: Tab, url: string): Promise<string | undefined> {
    tab.blocked = undefined;
    tab.loading = true;
    this.changed();
    const r = await tab.unlessDialog(tab.send<{ errorText?: string }>('Page.navigate', { url }, 30_000));
    if (r?.errorText) {
      tab.loading = false;
      // Das Ereignis dazu kommt erst danach; bis dahin darf der Agent nicht auf die Fehlerseite
      if (!/ERR_ABORTED/.test(r.errorText)) tab.failed = true;
    }
    return r?.errorText;
  }

  /** Ist der Host dieser Adresse laut Regel gesperrt? (Die eigentliche Sperre ist der Proxy.) */
  blockedHost(url: string): string | null {
    try {
      const u = new URL(url);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      return decide(this.policy, normalizeHost(u.hostname), portOf(u)) ? null : u.host;
    } catch {
      return null;
    }
  }

  private async history(tab: Tab): Promise<{ currentIndex: number; entries: { id: number; url: string; title: string }[] }> {
    const h = await tab.send('Page.getNavigationHistory', {}, 5000);
    // Die leere Startseite gehört nicht zum Verlauf des Nutzers
    const blank = h.entries[0]?.url === 'about:blank' && h.currentIndex > 0 ? 1 : 0;
    return { currentIndex: h.currentIndex - blank, entries: h.entries.slice(blank) };
  }

  private async refresh(tab: Tab): Promise<void> {
    if (tab.dialog) return;
    const h = await this.history(tab).catch(() => null);
    if (!h) return;
    tab.canGoBack = h.currentIndex > 0;
    tab.canGoForward = h.currentIndex < h.entries.length - 1;
    const entry = h.entries[h.currentIndex];
    if (entry && !tab.blocked) tab.title = entry.title;
    this.changed();
  }

  // ───────────── Ereignisse aus dem Browser ─────────────

  onTabEvent(tab: Tab, method: string, params: any): void {
    switch (method) {
      case 'Page.frameStartedLoading':
      case 'Page.frameStoppedLoading':
        if (params.frameId !== tab.targetId) return;
        tab.loading = method === 'Page.frameStartedLoading';
        if (!tab.loading) {
          void this.refresh(tab);
          this.checkPause(tab);
        }
        this.changed();
        return;
      case 'Page.frameNavigated': {
        const f = params.frame;
        if (f.parentId) return;
        tab.resetWorlds();
        if (this.pendingFileChooser?.tab === tab) this.pendingFileChooser = null;
        const url: string = f.unreachableUrl || `${f.url}${f.urlFragment ?? ''}`;
        // file:, data:, chrome: … sperrt Chromium für Seiten selbst; das hier ist die zweite Sicherung
        if (!/^(https?:|about:blank|chrome-error:|blob:https?:)/i.test(url)) {
          void tab.send('Page.navigate', { url: 'about:blank' }).catch(() => undefined);
          this.hint('Diese Art von Adresse ist im Browser auf dem Server gesperrt.');
          return;
        }
        tab.url = url;
        if (tab.crashed) {
          tab.crashed = false;
          if (this.casting === tab.sid) this.casting = undefined;
          void tab.send('Emulation.setDeviceMetricsOverride', { ...this.viewport, deviceScaleFactor: 1, mobile: false }).catch(() => undefined);
          void this.cast();
        }
        tab.failed = !!f.unreachableUrl || /^chrome-error:/i.test(f.url);
        tab.blocked = this.blockedHost(url) ?? undefined;
        this.changed();
        return;
      }
      case 'Page.navigatedWithinDocument':
        if (params.frameId !== tab.targetId) return;
        tab.url = params.url;
        void this.refresh(tab);
        return;
      case 'Page.javascriptDialogOpening':
        tab.openDialog({ type: params.type, message: String(params.message ?? '').slice(0, 2000), ...(params.type === 'prompt' ? { defaultPrompt: String(params.defaultPrompt ?? '') } : {}) });
        if (this.activeId !== tab.id) void this.activate(tab.id).catch(() => undefined);
        this.changed();
        return;
      case 'Page.javascriptDialogClosed':
        tab.dialog = null;
        void this.refresh(tab);
        this.changed();
        return;
      case 'Page.fileChooserOpened':
        if (typeof params.backendNodeId === 'number') {
          const multiple = params.mode === 'selectMultiple';
          this.pendingFileChooser = { tab, backendNodeId: params.backendNodeId, multiple };
          this.event({ type: 'fileChooser', tab: tab.id, multiple });
        } else {
          this.hint('Diese Dateiauswahl konnte im Browser auf dem Server nicht übernommen werden.');
        }
        return;
      case 'Page.screencastFrame':
        this.onImage(tab, params);
        return;
    }
  }

  private checkPause(tab: Tab): void {
    clearTimeout(this.pauseTimer);
    this.pauseTimer = setTimeout(() => {
      if (this.ended || !this.tabs.includes(tab)) return;
      const before = tab.paused;
      void tab.needsLogin().then(
        () => before !== tab.paused && this.changed(),
        () => undefined,
      );
    }, 400);
  }

  // ───────────── Zwischenablage ─────────────

  /** Markierung der Seite merken; ohne Markierung bleibt wie gewohnt das zuletzt Kopierte stehen */
  async copy(tab: Tab, cut: boolean): Promise<{ text: string; html: string }> {
    const s = await tab.unlessDialog(tab.call<{ text: string; html: string; editable?: boolean }>('selection'));
    if (!s?.text) return { text: '', html: '' };
    this.clipboard = { text: s.text, html: s.html, tab: tab.id, shared: tab.shared && !tab.paused };
    // Gelöscht wird nur in Eingabefeldern: Anderswo löscht die Entf-Taste oft ganze Einträge
    if (cut && s.editable) for (const action of ['down', 'up'] as const) await tab.unlessDialog(tab.send('Input.dispatchKeyEvent', keyEvent({ action, key: 'Delete' })));
    return { text: s.text, html: s.html };
  }

  async paste(tab: Tab, text: string, html = ''): Promise<void> {
    const r = await tab.unlessDialog(tab.call<{ inserted: boolean }>('paste', html, text));
    if (r && !r.inserted) await tab.unlessDialog(tab.send('Input.insertText', { text }));
  }

  // ───────────── Dateien (Upload & Download) ─────────────

  cacheDownload(filename: string, mime: string, data: Buffer): CachedDownload {
    while (this.downloads.size >= MAX_CACHED_DOWNLOADS) {
      const oldest = this.downloads.keys().next().value;
      if (!oldest) break;
      this.downloads.delete(oldest);
    }
    const item: CachedDownload = {
      id: randomUUID(),
      filename: sanitizeFilename(filename),
      mime: mime || 'application/octet-stream',
      data,
      createdAt: Date.now(),
    };
    this.downloads.set(item.id, item);
    return item;
  }

  async captureManualDownload(tab: Tab, url: string, suggestedFilename: string): Promise<void> {
    if (!url || !this.tabs.includes(tab)) return;
    const r = await tab.call<{ ok?: boolean; data?: string; mime?: string; filename?: string; size?: number; error?: string }>('fetchBlob', url, MAX_TRANSFER_BYTES);
    if (!r?.ok || typeof r.data !== 'string') {
      if (r?.error === 'too-large') this.hint('Die Datei ist größer als 15 MB und kann nicht über den Browser übertragen werden.');
      else this.hint('Die Datei konnte im Browser nicht direkt abgerufen werden. Bitte den Agenten, sie mit BrowserDownload zu speichern.');
      return;
    }
    const data = Buffer.from(r.data, 'base64');
    if (data.length > MAX_TRANSFER_BYTES) {
      this.hint('Die Datei ist größer als 15 MB und kann nicht über den Browser übertragen werden.');
      return;
    }
    const name = suggestedFilename || r.filename || 'download';
    const item = this.cacheDownload(name, r.mime || 'application/octet-stream', data);
    this.event({ type: 'download', id: item.id, filename: item.filename, size: item.data.length, mime: item.mime });
  }

  /** Vom Nutzer im Reiter „Browser“ gewählte Dateien an die offene Dateiauswahl übergeben */
  async fulfillFileChooser(files: BrowserTransferFile[]): Promise<{ count: number; names: string[] }> {
    const pending = this.pendingFileChooser;
    this.pendingFileChooser = null;
    if (!pending || !this.tabs.includes(pending.tab)) {
      throw new BrowserError('Es ist keine Dateiauswahl mehr offen. Klicke das Dateifeld auf der Seite noch einmal an.', 409);
    }
    const { tab, backendNodeId } = pending;
    const { object } = await tab.send<{ object?: { objectId?: string } }>('DOM.resolveNode', { backendNodeId }, 5000);
    if (!object?.objectId) throw new BrowserError('Das Dateifeld ist nicht mehr auf der Seite.', 409);
    try {
      const res = await tab.send<{ result?: { value?: { ok?: boolean; count?: number; names?: string[]; error?: string } } }>(
        'Runtime.callFunctionOn',
        {
          objectId: object.objectId,
          returnByValue: true,
          functionDeclaration: `function(files) {
            if (!this || this.tagName !== 'INPUT' || this.type !== 'file') return { error: 'noinput' };
            const dt = new DataTransfer();
            const list = this.multiple ? files : files.slice(0, 1);
            for (const f of list) {
              const raw = atob(f.data);
              const bytes = new Uint8Array(raw.length);
              for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
              dt.items.add(new File([bytes], f.name, { type: f.type || 'application/octet-stream' }));
            }
            this.files = dt.files;
            this.dispatchEvent(new Event('input', { bubbles: true }));
            this.dispatchEvent(new Event('change', { bubbles: true }));
            return { ok: true, count: dt.files.length, names: Array.from(dt.files, (f) => f.name) };
          }`,
          arguments: [{ value: files }],
        },
        15_000,
      );
      const val = res.result?.value;
      if (!val?.ok) throw new BrowserError('Die Datei konnte nicht in das Feld übernommen werden.', 409);
      this.touch();
      return { count: val.count ?? files.length, names: val.names ?? files.map((f) => f.name) };
    } finally {
      void tab.send('Runtime.releaseObject', { objectId: object.objectId }).catch(() => undefined);
    }
  }

  // ───────────── Bild- und Zustandsstrom ─────────────

  changed(): void {
    if (!this.stream) return;
    this.stream.dirty = true;
    this.stream.wake?.();
  }

  hint(text: string): void {
    this.event({ type: 'hint', text });
  }

  /** Zeiger des Agenten in der Oberfläche; true, wenn er sich dafür bewegen muss */
  pointer(p: BrowserPointer): boolean {
    const was = this.pointed;
    this.pointed = p;
    this.event({ type: 'pointer', ...p });
    return !was || was.tab !== p.tab || Math.hypot(was.x - p.x, was.y - p.y) > 6;
  }

  private event(e: BrowserEvent): void {
    if (!this.stream) return;
    this.stream.events.push(e);
    if (this.stream.events.length > 20) this.stream.events.shift();
    this.stream.wake?.();
  }

  state(): BrowserEvent {
    return { type: 'state', tabs: this.tabs.map((t) => t.info()), active: this.activeId, dialog: this.active?.dialog ?? null, agentBusy: this.agentBusy, viewport: this.viewport };
  }

  private onImage(tab: Tab, params: { data: string; sessionId: number }): void {
    const ack = () => void tab.send('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => undefined);
    const s = this.stream;
    if (!s || tab.id !== this.activeId) return ack();
    s.image?.ack?.();
    s.image = { data: Buffer.from(params.data, 'base64'), ack, late: !s.waiting };
    s.wake?.();
  }

  /** Bild des vorderen Tabs übertragen, sofern jemand zusieht */
  private async cast(restart = false): Promise<void> {
    const tab = this.stream ? this.active : undefined;
    if (this.casting && (restart || this.casting !== tab?.sid)) {
      const old = this.tabs.find((t) => t.sid === this.casting);
      this.casting = undefined;
      await old?.unlessDialog(old.send('Page.stopScreencast')).catch(() => undefined);
    }
    if (!tab || tab.crashed || this.casting === tab.sid) return;
    this.casting = tab.sid;
    await tab.unlessDialog(tab.send('Page.startScreencast', { format: 'jpeg', quality: 70, maxWidth: this.viewport.width, maxHeight: this.viewport.height, everyNthFrame: 1 })).catch(() => undefined);
    void this.snapshot(tab);
  }

  /** Einzelbild: beim Start und nachdem ein verzögertes Bild abgeholt wurde (sonst könnte der letzte Stand fehlen) */
  private async snapshot(tab: Tab): Promise<void> {
    const r = await tab.unlessDialog(tab.send<{ data: string }>('Page.captureScreenshot', { format: 'jpeg', quality: 70 }, 5000)).catch(() => undefined);
    const s = this.stream;
    if (!r || !s || tab.id !== this.activeId) return;
    s.image?.ack?.();
    s.image = { data: Buffer.from(r.data, 'base64'), late: false };
    s.wake?.();
  }

  attachStream(): ReadableStream<Uint8Array> {
    this.endStream('taken', 'Der Browser wird jetzt in einem anderen Fenster angezeigt.');
    const s: Stream = { events: [], dirty: true, waiting: false, closed: false };
    this.stream = s;
    void this.cast(true);
    let late: ReturnType<typeof setTimeout> | undefined;
    return new ReadableStream<Uint8Array>(
      {
        pull: async (controller) => {
          for (;;) {
            if (s.events.length) return controller.enqueue(encodeEvent(s.events.shift()!));
            if (s.closed) return controller.close();
            if (s.dirty) {
              s.dirty = false;
              return controller.enqueue(encodeEvent(this.state()));
            }
            if (s.image) {
              const { data, ack, late: wasLate } = s.image;
              s.image = undefined;
              controller.enqueue(encodeFrame(FRAME_IMAGE, data));
              ack?.();
              clearTimeout(late);
              if (wasLate) {
                late = setTimeout(() => {
                  const tab = this.active;
                  if (tab && this.stream === s && !s.image) void this.snapshot(tab);
                }, 400);
              }
              return;
            }
            s.waiting = true;
            const woke = await new Promise<boolean>((resolve) => {
              const timer = setTimeout(() => resolve(false), PING_MS);
              timer.unref?.();
              s.wake = () => {
                clearTimeout(timer);
                resolve(true);
              };
            });
            s.wake = undefined;
            s.waiting = false;
            if (!woke && !s.closed) return controller.enqueue(encodeFrame(FRAME_PING, new Uint8Array(0)));
          }
        },
        cancel: () => {
          clearTimeout(late);
          s.closed = true;
          s.image?.ack?.();
          if (this.stream === s) {
            this.stream = undefined;
            void this.cast();
          }
        },
      },
      { highWaterMark: 0 },
    );
  }

  get watched(): boolean {
    return !!this.stream;
  }

  endStream(reason: Extract<BrowserEvent, { type: 'end' }>['reason'], message: string): void {
    const s = this.stream;
    if (!s) return;
    this.stream = undefined;
    s.image?.ack?.();
    s.image = undefined;
    s.dirty = false;
    s.events.push({ type: 'end', reason, message });
    s.closed = true;
    s.wake?.();
  }

  // ───────────── Eingaben des Nutzers ─────────────

  input(events: BrowserInput[]): Promise<BrowserInputResult> {
    const run = async () => {
      const result: BrowserInputResult = {};
      for (const e of events) {
        this.touch();
        try {
          Object.assign(result, await this.apply(e));
        } catch (err) {
          this.hint(err instanceof BrowserError ? err.message : 'Die Eingabe ist im Browser nicht angekommen.');
        }
      }
      return result;
    };
    const next = this.inputQueue.then(run, run);
    this.inputQueue = next.catch(() => undefined);
    return next;
  }

  private async closeTabs(): Promise<BrowserInputResult> {
    const kept = await Promise.all(
      [...this.tabs].map(async (t) => {
        // Hinter einem offenen Hinweisfenster hängt die Seite und reagiert nicht mehr
        if (t.dialog) await this.cdp.send('Target.closeTarget', { targetId: t.targetId }).catch(() => undefined);
        else await t.unlessDialog(t.send('Page.close')).catch(() => undefined);
        for (let i = 0; i < 40 && this.tabs.includes(t); i++) {
          if (t.dialog?.type === 'beforeunload') {
            await t.send('Page.handleJavaScriptDialog', { accept: false }).catch(() => undefined);
            t.dialog = null;
            return true;
          }
          await new Promise((r) => setTimeout(r, 50));
        }
        return false;
      }),
    );
    this.changed();
    return { kept: kept.filter(Boolean).length };
  }

  private async apply(e: BrowserInput): Promise<BrowserInputResult | void> {
    if (e.type === 'newTab') return void (await this.createTab());
    if (e.type === 'resize') {
      this.viewport = clampViewport(e.width, e.height);
      for (const t of this.tabs) await t.unlessDialog(t.send('Emulation.setDeviceMetricsOverride', { ...this.viewport, deviceScaleFactor: 1, mobile: false })).catch(() => undefined);
      await this.cast(true);
      return this.changed();
    }
    if (e.type === 'activate') return this.activate(e.tab);
    if (e.type === 'share') {
      const t = this.tab(e.tab);
      if (t) t.shared = e.shared;
      return this.changed();
    }
    if (e.type === 'closeTab') {
      const t = this.tab(e.tab);
      // Page.close statt closeTarget, damit die Seite vor ungespeicherten Änderungen warnen kann
      if (t) await t.unlessDialog(t.send('Page.close')).catch(() => undefined);
      return;
    }
    if (e.type === 'closeTabs') return this.closeTabs();
    if (e.type === 'navigate') {
      const tab = this.active ?? (await this.createTab());
      const blocked = this.blockedHost(e.url);
      if (blocked) {
        tab.blocked = blocked;
        return this.changed();
      }
      const error = await this.navigate(tab, e.url);
      if (error && !/ERR_ABORTED/.test(error)) this.hint(`Die Seite konnte nicht geladen werden (${error.replace('net::', '')}).`);
      return;
    }
    const tab = this.active;
    if (!tab) return;
    if (e.type === 'dialog') {
      if (!tab.dialog) return;
      await tab.send('Page.handleJavaScriptDialog', { accept: e.accept, ...(e.text !== undefined ? { promptText: e.text } : {}) });
      tab.dialog = null;
      return this.changed();
    }
    if (e.type === 'back' || e.type === 'forward') {
      const h = await this.history(tab);
      const entry = h.entries[h.currentIndex + (e.type === 'back' ? -1 : 1)];
      if (entry) await tab.unlessDialog(tab.send('Page.navigateToHistoryEntry', { entryId: entry.id }));
      return;
    }
    if (e.type === 'reload') return void (await tab.unlessDialog(tab.send('Page.reload')));
    if (e.type === 'stop') return void (await tab.send('Page.stopLoading'));
    // Bei offenem Dialog steht die Seite still; Maus und Tastatur würden hängen bleiben
    if (tab.dialog || tab.crashed) return;
    // Sonst ließe sich die Warnung vor einem ungültigen Zertifikat wegklicken oder mit „thisisunsafe“ übergehen
    if (tab.failed) {
      if (e.type === 'mouse' && e.action === 'up') this.hint('Fehlerseiten des Browsers lassen sich nicht bedienen. Lade die Seite neu oder öffne eine andere Adresse. Warnungen vor unsicheren Verbindungen klärt die IT.');
      return;
    }
    switch (e.type) {
      case 'mouse':
        // Die mittlere Taste fügt unter Linux die Markierung ein, auch die eines anderen Nutzers
        if (e.button === 'middle') return;
        await tab.unlessDialog(
          tab.send('Input.dispatchMouseEvent', { type: e.action === 'move' ? 'mouseMoved' : e.action === 'down' ? 'mousePressed' : 'mouseReleased', x: e.x, y: e.y, button: e.button ?? 'none', buttons: (e.buttons ?? 0) & ~4, clickCount: e.clickCount ?? 0, modifiers: e.modifiers ?? 0 }),
        );
        if (e.action === 'move') await this.updateCursor(tab, e.x, e.y);
        else if (e.action === 'up') this.checkPause(tab);
        return;
      case 'wheel':
        await tab.unlessDialog(tab.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: e.x, y: e.y, deltaX: e.dx, deltaY: e.dy, modifiers: e.modifiers ?? 0 }));
        return;
      case 'key': {
        const op = clipboardKey(e);
        if (!op) await tab.unlessDialog(tab.send('Input.dispatchKeyEvent', keyEvent(e)));
        else if (e.action === 'down') {
          if (op !== 'paste') return { clipboard: await this.copy(tab, op === 'cut') };
          if (this.clipboard) await this.paste(tab, this.clipboard.text, this.clipboard.html);
        }
        return;
      }
      case 'text':
        await tab.unlessDialog(tab.send('Input.insertText', { text: e.text }));
        return;
      case 'paste':
        // Vom Rechner des Nutzers. Nicht merken: Es kann ein Kennwort sein, und der Agent könnte es sonst wieder einfügen
        return this.paste(tab, e.text, e.html);
      case 'copy':
        return { clipboard: await this.copy(tab, !!e.cut) };
    }
  }

  private async updateCursor(tab: Tab, x: number, y: number): Promise<void> {
    if (Date.now() - this.cursorAt < 120) return;
    this.cursorAt = Date.now();
    const cursor = await tab.unlessDialog(tab.call<string>('cursorAt', x, y)).catch(() => undefined);
    if (cursor && cursor !== this.cursor) {
      this.cursor = cursor;
      this.event({ type: 'cursor', cursor });
    }
  }
}

export interface ServerBrowserOptions {
  /** Ports des Gateways, die der Browser nie erreichen darf */
  selfPorts?: number[];
  onChange?(sessions: number): void;
}

export class ServerBrowser {
  readonly policy: Policy;
  private sessions = new Map<string, Session>();
  private byUser = new Map<string, Promise<Session>>();
  private starting?: Promise<BrowserConnection>;
  private proxy?: EgressProxy;
  /** Für den Proxy gesperrte Ports auf diesem Rechner; der Debug-Port kommt nach dem Start des Browsers dazu */
  private selfPorts: number[] = [];
  private sweeper?: ReturnType<typeof setInterval>;
  private emptySince = Date.now();
  private closed = false;

  constructor(
    readonly cfg: ServerBrowserConfig,
    private o: ServerBrowserOptions = {},
  ) {
    this.policy = makePolicy(cfg.allow, cfg.publicInternet);
    this.selfPorts.push(...(o.selfPorts ?? []));
    const cdp = cfg.cdpUrl ? new URL(cfg.cdpUrl) : undefined;
    // Läuft der Browser auf diesem Rechner, ist auch seine Debug-Schnittstelle tabu
    if (cdp?.port && /^(localhost|127\.|\[::1\])/.test(cdp.hostname)) this.selfPorts.push(Number(cdp.port));
  }

  get count(): number {
    return this.sessions.size;
  }

  private async startProxy(): Promise<string> {
    if (!this.proxy) {
      const cdp = this.cfg.cdpUrl ? new URL(this.cfg.cdpUrl) : undefined;
      const proxy = new EgressProxy({
        policy: this.policy,
        host: this.cfg.proxyHost,
        port: this.cfg.proxyPort,
        selfPorts: this.selfPorts,
        ...(cdp && this.cfg.proxyHost !== '127.0.0.1' ? { clientHost: cdp.hostname } : {}),
      });
      await proxy.listen();
      this.proxy = proxy;
    }
    return this.cfg.proxyUrl ?? `http://127.0.0.1:${this.proxy.port}`;
  }

  /** Verbindung zum Browser; nach Absturz oder Trennung startet der nächste Aufruf neu */
  private connection(): Promise<BrowserConnection> {
    if (this.starting) return this.starting;
    const start = (async () => {
      const proxyUrl = await this.startProxy();
      const conn = await connectBrowser(this.cfg, proxyUrl);
      if (conn.debugPort) this.selfPorts.push(conn.debugPort);
      const { cdp } = conn;
      cdp.on((method, params, sid) => this.onEvent(cdp, method, params, sid));
      cdp.onClose(() => {
        if (this.starting === start) this.starting = undefined;
        this.byUser.clear();
        for (const s of this.sessions.values()) {
          s.ended = true;
          s.endStream('crashed', 'Die Verbindung zum Browser auf dem Server ist abgebrochen. Bitte neu starten.');
        }
        this.sessions.clear();
        this.o.onChange?.(0);
        void conn.close().catch(() => undefined);
      });
      await cdp.send('Target.setDiscoverTargets', { discover: true });
      await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: 'page' }] });
      return conn;
    })();
    this.starting = start;
    start.catch(() => {
      if (this.starting === start) this.starting = undefined;
    });
    this.sweeper ??= setInterval(() => void this.sweep(), 30_000);
    this.sweeper.unref?.();
    return start;
  }

  private findTab(sid: string): { session: Session; tab: Tab } | null {
    for (const session of this.sessions.values()) {
      const tab = session.tabs.find((t) => t.sid === sid);
      if (tab) return { session, tab };
    }
    return null;
  }

  private onEvent(cdp: Cdp, method: string, params: any, sid: string | undefined): void {
    if (method === 'Target.attachedToTarget') {
      const info = params.targetInfo;
      if (info.type === 'page') {
        const session = [...this.sessions.values()].find((s) => s.contextId === info.browserContextId);
        if (session && !session.tabs.some((t) => t.targetId === info.targetId)) void session.adopt(params.sessionId, info).catch(() => undefined);
        else if (!session && params.waitingForDebugger) void cdp.send('Runtime.runIfWaitingForDebugger', {}, params.sessionId).catch(() => undefined);
      } else if (sid) {
        const found = this.findTab(sid) ?? [...this.sessions.values()].flatMap((session) => session.tabs.filter((t) => t.frames.has(sid)).map((tab) => ({ session, tab })))[0];
        found?.tab.frames.add(params.sessionId);
        if (info.type === 'iframe') void cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true, filter: [{ type: 'iframe' }] }, params.sessionId).catch(() => undefined);
      }
      return;
    }
    if (method === 'Target.detachedFromTarget') {
      cdp.drop(params.sessionId);
      for (const s of this.sessions.values()) for (const t of s.tabs) t.frames.delete(params.sessionId);
      const found = this.findTab(params.sessionId);
      found?.session.removeTab(found.tab);
      return;
    }
    if (method === 'Target.targetDestroyed' || method === 'Target.targetCrashed' || method === 'Target.targetInfoChanged') {
      const targetId = params.targetId ?? params.targetInfo?.targetId;
      for (const session of this.sessions.values()) {
        const tab = session.tabs.find((t) => t.targetId === targetId);
        if (!tab) continue;
        if (method === 'Target.targetDestroyed') session.removeTab(tab);
        else if (method === 'Target.targetCrashed') {
          session.hint('Die Seite ist abgestürzt. Lade sie neu.');
          tab.markCrashed();
          session.changed();
        } else if (!tab.blocked && params.targetInfo.title !== tab.title) {
          tab.title = params.targetInfo.title;
          session.changed();
        }
      }
      return;
    }
    if (method === 'Browser.downloadWillBegin') {
      const info: DownloadBegin = {
        url: String(params.url ?? ''),
        suggestedFilename: String(params.suggestedFilename ?? ''),
        frameId: String(params.frameId ?? ''),
        guid: String(params.guid ?? ''),
      };
      let handled = false;
      for (const s of this.sessions.values()) {
        const tab = s.tabs.find((t) => t.targetId === info.frameId);
        if (!tab) continue;
        handled = true;
        if (s.downloadWaiters.size) {
          for (const w of s.downloadWaiters) w(info);
        } else {
          void s.captureManualDownload(tab, info.url, info.suggestedFilename).catch(() =>
            s.hint('Die Datei konnte im Browser nicht direkt abgerufen werden. Bitte den Agenten, sie mit BrowserDownload zu speichern.'),
          );
        }
      }
      if (!handled) {
        for (const s of this.sessions.values()) {
          if (s.downloadWaiters.size) {
            for (const w of s.downloadWaiters) w(info);
          }
        }
      }
      return;
    }
    if (sid) {
      const found = this.findTab(sid);
      found?.session.onTabEvent(found.tab, method, params);
    }
  }

  /** Sitzung des Nutzers; bei Bedarf anlegen */
  open(userId: string, viewport: Viewport = clampViewport(1280, 800)): Promise<Session> {
    if (this.closed) return Promise.reject(new BrowserError('Der Server wird gerade beendet.', 502));
    const existing = this.byUser.get(userId);
    if (existing) return existing;
    if (this.byUser.size >= this.cfg.maxSessions) {
      return Promise.reject(new BrowserError('Alle Browser-Plätze sind belegt. Bitte versuche es später noch einmal.', 429));
    }
    const created = (async () => {
      const { cdp } = await this.connection();
      const proxyUrl = await this.startProxy();
      const { browserContextId } = await cdp.send<{ browserContextId: string }>('Target.createBrowserContext', { disposeOnDetach: true, proxyServer: proxyUrl, proxyBypassList: '<-loopback>' });
      await cdp.send('Browser.setDownloadBehavior', { behavior: 'deny', browserContextId, eventsEnabled: true }).catch(() => undefined);
      // Seiten dürfen die Zwischenablage nicht lesen: Dort kann Text eines anderen Nutzers liegen. Ohne diese Sperre keine Sitzung
      try {
        for (const permission of [{ name: 'clipboard-read' }, { name: 'clipboard-write', allowWithoutSanitization: true }]) {
          await cdp.send('Browser.setPermission', { permission, setting: 'denied', browserContextId });
        }
      } catch (e) {
        await cdp.send('Target.disposeBrowserContext', { browserContextId }).catch(() => undefined);
        throw e;
      }
      const session = new Session(userId, browserContextId, viewport, cdp, this.policy);
      this.sessions.set(session.id, session);
      this.o.onChange?.(this.sessions.size);
      try {
        await session.createTab();
      } catch (e) {
        await this.end(session, 'crashed', 'Der Browser konnte nicht gestartet werden.');
        throw e;
      }
      return session;
    })();
    this.byUser.set(userId, created);
    created.catch(() => {
      if (this.byUser.get(userId) === created) this.byUser.delete(userId);
    });
    return created;
  }

  /** Nur die eigene Sitzung */
  get(id: string, userId: string): Session | undefined {
    const s = this.sessions.get(id);
    return s && s.userId === userId ? s : undefined;
  }

  ofUser(userId: string): Session | undefined {
    return [...this.sessions.values()].find((s) => s.userId === userId);
  }

  async endUser(userId: string): Promise<void> {
    const pending = this.byUser.get(userId);
    const s = await pending?.catch(() => undefined);
    if (s) await this.end(s, 'closed', 'Die Browser-Sitzung wurde beendet.');
  }

  async end(s: Session, reason: Extract<BrowserEvent, { type: 'end' }>['reason'], message: string): Promise<void> {
    if (s.ended) return;
    s.ended = true;
    s.downloads.clear();
    s.downloadWaiters.clear();
    s.pendingFileChooser = null;
    s.endStream(reason, message);
    this.sessions.delete(s.id);
    this.byUser.delete(s.userId);
    this.o.onChange?.(this.sessions.size);
    if (!this.sessions.size) this.emptySince = Date.now();
    const conn = await this.starting?.catch(() => undefined);
    await conn?.cdp.send('Target.disposeBrowserContext', { browserContextId: s.contextId }).catch(() => undefined);
  }

  /** Leerlaufende Sitzungen beenden; ohne Sitzungen nach derselben Frist auch den Browser */
  async sweep(now = Date.now()): Promise<void> {
    const limit = this.cfg.idleMinutes * 60_000;
    for (const s of [...this.sessions.values()]) {
      if (s.agentBusy) s.touch();
      else if (now - s.lastUsed > limit) await this.end(s, 'idle', `Die Browser-Sitzung wurde nach ${this.cfg.idleMinutes} Minuten ohne Nutzung beendet.`);
    }
    if (!this.sessions.size && !this.byUser.size && this.starting && now - this.emptySince > limit) {
      const conn = await this.starting.catch(() => undefined);
      this.starting = undefined;
      await conn?.close().catch(() => undefined);
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    clearInterval(this.sweeper);
    for (const s of [...this.sessions.values()]) await this.end(s, 'shutdown', 'Der Server wird beendet.');
    const conn = await this.starting?.catch(() => undefined);
    this.starting = undefined;
    await conn?.close().catch(() => undefined);
    await this.proxy?.close();
    this.proxy = undefined;
  }
}
