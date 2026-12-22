import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type OfficeDocState, OfficeEditors } from '../src/state/office-editors';

const ORIGIN = 'https://ki.example.test';
const HOLD = Symbol('keine Antwort');

/** Gerade so viel DOM, wie die Editoren benutzen */
class El {
  children: El[] = [];
  parent?: El;
  className = '';
  id = '';
  src = '';
  dataset: Record<string, string> = {};
  style = { cssText: '' };
  contentWindow?: object;
  onload?: () => void;
  private classes = new Set<string>();
  classList = { contains: (c: string) => this.classes.has(c), toggle: (c: string, on: boolean) => void (on ? this.classes.add(c) : this.classes.delete(c)) };
  constructor(readonly tag: string) {}
  append(c: El) {
    c.parent = this;
    this.children.push(c);
    if (c.tag === 'script') queueMicrotask(() => c.onload?.());
  }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
  }
  querySelector(tag: string): El | null {
    for (const c of this.children) {
      const hit = c.tag === tag ? c : c.querySelector(tag);
      if (hit) return hit;
    }
    return null;
  }
  getBoundingClientRect = () => ({ left: 0, top: 0, width: 10, height: 10 });
}

interface Command {
  id: number;
  code: string;
}

/** Ein geöffneter Editor samt Plugin-Rahmen */
interface Frame {
  path: string;
  iframe: El;
  commands: Command[];
  destroyed: boolean;
  /** Antwort des Plugins je Skript; HOLD = keine */
  answer(code: string): unknown;
  send(data: Record<string, unknown>, over?: { origin?: string; parent?: object }): void;
  busy(b: boolean): void;
}

const isLockdown = (code: string) => code.includes('RTCPeerConnection');
const isTheme = (code: string) => code.includes('currentThemeId');
const isRepaint = (code: string) => code.includes('OnRePaintAttack');
const defaultAnswer = (code: string): unknown => (isLockdown(code) ? 'undefined' : isTheme(code) ? false : 'ok');
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

let body: El;
let focus: El | null;
let onMessage: (e: unknown) => void;

beforeEach(() => {
  vi.useFakeTimers();
  body = new El('body');
  focus = null;
  const head = new El('head');
  vi.stubGlobal('document', {
    body,
    head,
    createElement: (t: string) => new El(t),
    hasFocus: () => true,
    get activeElement() {
      return focus;
    },
  });
  vi.stubGlobal('location', { origin: ORIGIN });
  vi.stubGlobal('addEventListener', (name: string, fn: (e: unknown) => void) => {
    if (name === 'message') onMessage = fn;
  });
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function setup() {
  /** je Dokument der zuletzt angelegte Editor */
  const frames = new Map<string, Frame>();
  const created: string[] = [];
  const log: unknown[][] = [];
  const notices: string[] = [];
  let states: Record<string, OfficeDocState> = {};
  const server = { dark: false, save: async (_path: string): Promise<'saved' | 'conflict'> => 'saved' };

  class DocEditor {
    frame: Frame;
    constructor(holderId: string, config: any) {
      const layer = body.children.find((l) => l.children.some((c) => c.id === holderId))!;
      const holder = layer.children.find((c) => c.id === holderId)!;
      const iframe = new El('iframe');
      iframe.contentWindow = {};
      holder.append(iframe);
      const plugin = {
        parent: iframe.contentWindow,
        postMessage: (m: Command, origin: string) => {
          expect(origin).toBe(ORIGIN);
          frame.commands.push(m);
          const result = frame.answer(m.code);
          if (result !== HOLD) queueMicrotask(() => frame.send({ id: m.id, result }));
        },
      };
      const frame: Frame = (this.frame = {
        path: config.document.title,
        iframe,
        commands: [],
        destroyed: false,
        answer: defaultAnswer,
        send: (data, over = {}) =>
          onMessage({ data: { bhOffice: true, ...data }, origin: over.origin ?? ORIGIN, source: over.parent ? { parent: over.parent, postMessage: plugin.postMessage } : plugin }),
        busy: (b) => config.events.onDocumentStateChange({ data: b }),
      });
      frames.set(frame.path, frame);
      created.push(frame.path);
    }
    destroyEditor() {
      this.frame.destroyed = true;
    }
  }
  vi.stubGlobal('window', { DocsAPI: { DocEditor } });

  const editors = new OfficeEditors({
    open: async (path) => ({ id: path, script: 'api.js', config: { document: { title: path } }, selection: 'AUSWAHL' }),
    save: async (path, opts) => {
      log.push(['save', path, opts]);
      if (opts.copy) return { result: 'saved', path: `Kopie von ${path}` };
      return { result: await server.save(path), path };
    },
    close: async (path) => void log.push(['close', path]),
    changed: (s) => (states = s),
    notice: (t) => notices.push(t),
    dark: () => server.dark,
  });

  /** Öffnet und lässt das Plugin sich melden */
  const openReady = async (path: string) => {
    const ready = editors.open(path);
    await tick();
    frames.get(path)!.send({ ready: true });
    await tick();
    await ready;
    return frames.get(path)!;
  };
  /** Eingabe des Nutzers: der Rahmen hat den Fokus */
  const type = (f: Frame) => {
    focus = f.iframe;
    f.busy(true);
    f.busy(false);
    focus = null;
  };
  const saves = () => log.filter((l) => l[0] === 'save').map((l) => [l[1], l[2]]);
  return { editors, frames, created, log, notices, server, openReady, type, saves, status: (p: string) => states[p]?.status, states: () => states };
}

const user = { byAgent: false };
const agent = { byAgent: true };

describe('Office-Editoren: Öffnen', () => {
  it('gilt erst als bereit, wenn die Absicherung mit „undefined“ geantwortet hat', async () => {
    const m = setup();
    const ready = m.editors.open('a.docx');
    await tick();
    const f = m.frames.get('a.docx')!;
    f.answer = () => HOLD;
    f.send({ ready: true });
    await tick(1000);
    expect(m.status('a.docx')).toBe('loading');
    expect(m.editors.isOpen('a.docx')).toBe(false);
    expect(f.commands).toHaveLength(1);
    const rtc = () => undefined;
    expect(new Function('RTCPeerConnection', 'webkitRTCPeerConnection', `return ${f.commands[0]!.code}`)(rtc, rtc)).toBe('undefined');

    f.send({ id: f.commands[0]!.id, result: 'undefined' });
    await tick();
    await ready;
    expect(m.status('a.docx')).toBe('ready');
  });

  it('scheitert bei anderer Antwort und räumt den Editor weg', async () => {
    const m = setup();
    const ready = m.editors.open('a.docx');
    const failed = expect(ready).rejects.toThrow('absichern');
    await tick();
    const f = m.frames.get('a.docx')!;
    f.answer = () => 'function';
    f.send({ ready: true });
    await tick();
    await failed;
    expect(m.status('a.docx')).toBe('failed');
    expect(f.destroyed).toBe(true);
    expect(body.children).toEqual([]);
    expect(m.log).toEqual([['close', 'a.docx']]);
    expect(await m.editors.run('a.docx', 'skript', true)).toBeNull();
  });

  it('scheitert nach Zeitablauf, ob das Plugin sich meldet oder nicht', async () => {
    const m = setup();
    const run = m.editors.run('a.docx', 'skript', true);
    const silent = expect(m.editors.open('b.docx')).rejects.toThrow('rechtzeitig');
    await tick();
    m.frames.get('a.docx')!.answer = () => HOLD;
    m.frames.get('a.docx')!.send({ ready: true });
    await tick(45_000);
    await silent;
    expect(await run).toBeNull();
    expect([m.status('a.docx'), m.status('b.docx')]).toEqual(['failed', 'failed']);
    expect(body.children).toEqual([]);
  });

  it('überhört Nachrichten fremden Ursprungs und unbekannter Rahmen', async () => {
    const m = setup();
    void m.editors.open('a.docx');
    await tick();
    const f = m.frames.get('a.docx')!;
    f.send({ ready: true }, { origin: 'https://angreifer.example.test' });
    f.send({ ready: true }, { parent: {} });
    f.send({ ready: true, bhOffice: false });
    await tick();
    expect(f.commands).toEqual([]);
    expect(m.status('a.docx')).toBe('loading');

    f.send({ ready: true });
    await tick();
    f.answer = () => HOLD;
    let result: unknown;
    void m.editors.run('a.docx', 'skript', false).then((r) => (result = r));
    await tick();
    const id = f.commands.at(-1)!.id;
    f.send({ id, result: 'gefälscht' }, { origin: 'https://angreifer.example.test' });
    f.send({ id, result: 'gefälscht' }, { parent: {} });
    await tick(200);
    expect(result).toBeUndefined();
    f.send({ id, result: 'echt' });
    await tick(200);
    expect(result).toEqual({ result: 'echt' });
  });
});

describe('Office-Editoren: Sichern', () => {
  it('sichert nach der Pause genau einmal, Eingaben des Nutzers ohne byAgent', async () => {
    const m = setup();
    const f = await m.openReady('a.docx');
    m.type(f);
    await tick(1000);
    m.type(f);
    await tick(1400);
    expect(m.saves()).toEqual([]);
    await tick(200);
    await tick(10_000);
    expect(m.saves()).toEqual([['a.docx', user]]);

    // Nachzügler ohne Fokus im Editor stammen nicht vom Nutzer
    f.busy(true);
    f.busy(false);
    await tick(2000);
    expect(m.saves().at(-1)).toEqual(['a.docx', agent]);
  });

  it('flush wartet, bis der Editor fertig übertragen hat', async () => {
    const m = setup();
    const f = await m.openReady('a.docx');
    focus = f.iframe;
    f.busy(true);
    let done = false;
    void m.editors.flush().then(() => (done = true));
    await tick(3000);
    expect(done).toBe(false);
    expect(m.saves()).toEqual([]);
    f.busy(false);
    await tick(200);
    expect(done).toBe(true);
    await tick(5000);
    expect(m.saves()).toEqual([['a.docx', user]]);
  });

  it('bei Konflikt: keine Skripte mehr, Kopie behalten lädt neu', async () => {
    const m = setup();
    m.editors.show('a.docx', new El('div') as unknown as HTMLElement);
    const f = await m.openReady('a.docx');
    m.server.save = async () => 'conflict';
    m.type(f);
    await tick(2000);
    expect(m.status('a.docx')).toBe('conflict');
    expect(await m.editors.run('a.docx', 'skript', true)).toBeNull();
    m.editors.fileChanged('a.docx');
    expect(f.destroyed).toBe(false);

    expect(await m.editors.keepCopy('a.docx')).toBe('Kopie von a.docx');
    expect(f.destroyed).toBe(true);
    await tick();
    expect(m.created).toEqual(['a.docx', 'a.docx']);
    expect(m.status('a.docx')).toBe('loading');
  });

  it('Änderung von außen: lädt ohne eigene Eingaben neu, sonst Konflikt', async () => {
    const m = setup();
    m.editors.show('a.docx', new El('div') as unknown as HTMLElement);
    const a = await m.openReady('a.docx');
    const b = await m.openReady('b.docx');
    m.type(b);
    m.editors.fileChanged('b.docx');
    expect(m.status('b.docx')).toBe('conflict');
    m.editors.fileChanged('a.docx');
    await tick();
    expect(a.destroyed).toBe(true);
    expect(m.frames.get('a.docx')).not.toBe(a);
    await tick(5000);
    expect(m.saves()).toEqual([]);
  });

  it('flush(true) schließt alles und legt nicht gespeicherte Fassungen als Kopie ab', async () => {
    const m = setup();
    const a = await m.openReady('a.docx');
    const b = await m.openReady('b.docx');
    m.type(a);
    m.editors.fileChanged('a.docx');
    await m.editors.flush(true);
    expect(m.saves()).toEqual([['a.docx', { copy: true }]]);
    expect(m.notices).toEqual(['Deine Fassung von a.docx liegt als Kopie in Kopie von a.docx.']);
    expect([a.destroyed, b.destroyed]).toEqual([true, true]);
    expect(m.states()).toEqual({});
    expect(body.children).toEqual([]);
  });

  // FEHLER in office-editors.ts (save): typed wird vor deps.save gelöscht und im Fehlerfall nicht wiederhergestellt
  it('behält nach fehlgeschlagenem Sichern, dass der Nutzer getippt hat', async () => {
    const m = setup();
    const f = await m.openReady('a.docx');
    m.server.save = async () => {
      throw new Error('Netz weg');
    };
    m.type(f);
    await tick(2000);
    expect(m.states()['a.docx']!.error).toContain('Netz weg');
    m.server.save = async () => 'saved';
    await tick(11_000);
    expect(m.saves()).toEqual([['a.docx', user], ['a.docx', user]]);
  });
});

describe('Office-Editoren: Skripte', () => {
  it('sichert vorher das Getippte und überlässt die Änderung des Skripts dem Agenten', async () => {
    const m = setup();
    const f = await m.openReady('a.docx');
    m.type(f);
    f.answer = (code) => {
      expect(m.saves()).toEqual([['a.docx', user]]);
      f.busy(true);
      f.busy(false);
      return `Ergebnis von ${code}`;
    };
    const run = m.editors.run('a.docx', 'skript', false);
    await tick(500);
    expect(await run).toEqual({ result: 'Ergebnis von skript' });
    await tick(5000);
    expect(m.saves()).toHaveLength(1);

    // Nachzügler nach dem Skript werden dem Agenten zugerechnet, auch mit Fokus erst danach
    f.busy(true);
    f.busy(false);
    await tick(2000);
    expect(m.saves().at(-1)).toEqual(['a.docx', agent]);
  });

  it('öffnet nur auf Wunsch und ordnet gleichzeitige Antworten richtig zu', async () => {
    const m = setup();
    expect(await m.editors.run('a.docx', 'x', false)).toBeNull();
    expect(m.created).toEqual([]);

    const f = await m.openReady('a.docx');
    f.answer = () => HOLD;
    const one = m.editors.run('a.docx', 'eins', true);
    const two = m.editors.run('a.docx', 'zwei', true);
    await tick();
    const [a, b] = f.commands.slice(-2);
    f.send({ id: b!.id, result: b!.code });
    f.send({ id: a!.id, result: a!.code });
    await tick(500);
    expect(await Promise.all([one, two])).toEqual([{ result: 'eins' }, { result: 'zwei' }]);
  });

  // FEHLER in office-editors.ts (run): nach save() wird der Status nicht erneut geprüft; unsaved = false verwirft die
  // Markierung des Konflikts, flush(true) schließt dann ohne Kopie
  it('verliert die Eingaben nicht, wenn das Sichern vor dem Skript einen Konflikt ergibt', async () => {
    const m = setup();
    const f = await m.openReady('a.docx');
    m.type(f);
    m.server.save = async () => 'conflict';
    const run = m.editors.run('a.docx', 'skript', false);
    await tick(500);
    await run;
    expect(m.status('a.docx')).toBe('conflict');
    await m.editors.flush(true);
    expect(m.saves()).toContainEqual(['a.docx', { copy: true }]);
  });

  // FEHLER in office-editors.ts (teardown): offene Anfragen (replies) werden nicht beendet, run() hängt bis zu 60 s
  it('beendet ein wartendes Skript, wenn das Dokument geschlossen wird', async () => {
    const m = setup();
    const f = await m.openReady('a.docx');
    f.answer = () => HOLD;
    let done = false;
    void m.editors.run('a.docx', 'skript', false).then(() => (done = true));
    await tick();
    m.editors.reload('a.docx');
    await tick(2000);
    expect(done).toBe(true);
  });
});

describe('Office-Editoren: Darstellung und Anzahl', () => {
  it('stellt alle offenen Dokumente um, ohne sie neu zu öffnen', async () => {
    const m = setup();
    const a = await m.openReady('a.docx');
    const b = await m.openReady('b.xlsx');
    m.server.dark = true;
    b.answer = (code) => (isTheme(code) ? true : defaultAnswer(code));
    const before = [a.commands.length, b.commands.length];
    m.editors.themeChanged();
    await tick(500);
    const [newA, newB] = [a.commands.slice(before[0]), b.commands.slice(before[1])];
    expect(newA.map((c) => [isTheme(c.code), c.code.includes('theme-night')])).toEqual([[true, true]]);
    // Neu gezeichnet wird nur, wo sich etwas geändert hat
    expect(newB.map((c) => [isTheme(c.code), isRepaint(c.code)])).toEqual([[true, false], [false, true]]);
    expect(m.created).toHaveLength(2);
    expect([a.destroyed, b.destroyed]).toEqual([false, false]);
  });

  it('hält höchstens drei offen und sichert vor dem Schließen', async () => {
    const m = setup();
    const a = await m.openReady('a.docx');
    await tick(10);
    const b = await m.openReady('b.docx');
    await tick(10);
    await m.openReady('c.docx');
    m.type(a);
    await m.openReady('d.docx');
    await tick(200);
    expect(m.log).toEqual([['save', 'a.docx', user], ['close', 'a.docx']]);
    expect([a.destroyed, b.destroyed]).toEqual([true, false]);
    expect(Object.keys(m.states())).toEqual(['b.docx', 'c.docx', 'd.docx']);
  });

  it('schließt nichts, was sich nicht sichern lässt', async () => {
    const m = setup();
    const a = await m.openReady('a.docx');
    await tick(10);
    const b = await m.openReady('b.docx');
    await tick(10);
    await m.openReady('c.docx');
    m.server.save = async () => {
      throw new Error('weg');
    };
    m.type(a);
    await m.openReady('d.docx');
    await tick(200);
    expect([a.destroyed, b.destroyed]).toEqual([false, true]);
  });
});
