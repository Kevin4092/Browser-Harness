import { describe, expect, it } from 'vitest';
import {
  ATTACH_LIMITS,
  attachedMessage,
  budgetAttachments,
  captureDropped,
  checkAttachable,
  commandKind,
  decideSend,
  reattachMessage,
  type FolderRoot,
  resolveDropped,
} from '../src/state/features/attachments';

/** Gefälschte Handles: Identität über das Objekt, nicht über den Namen */
class FakeHandle {
  constructor(
    readonly name: string,
    readonly kind: 'file' | 'directory' = 'file',
  ) {}
}

function root(name: string, tree: Map<FakeHandle, string[]>): FolderRoot {
  return {
    name,
    handle: {
      async resolve(h: unknown) {
        return tree.get(h as FakeHandle) ?? null;
      },
    },
  };
}

const file = (name: string, body = 'x', type = '') => new File([body], name, { type });

describe('resolveDropped', () => {
  const inFolder = new FakeHandle('Angebot.pdf');
  const sub = new FakeHandle('Bericht.docx');
  const dir = new FakeHandle('Akten', 'directory');
  const tree = new Map<FakeHandle, string[]>([
    [inFolder, ['Angebot.pdf']],
    [sub, ['Projekte', 'Bericht.docx']],
    [dir, ['Akten']],
  ]);

  it('Treffer im Ordner wird zur Erwähnung mit echtem Pfad', async () => {
    const r = await resolveDropped([{ file: file('Bericht.docx'), handle: Promise.resolve(sub as never) }], [root('Mein', tree)], { prefixed: false });
    expect(r).toEqual([{ kind: 'mention', path: 'Projekte/Bericht.docx' }]);
  });

  it('bei mehreren Ordnern mit Präfix, Ordner mit Schrägstrich', async () => {
    const r = await resolveDropped(
      [
        { file: file('Bericht.docx'), handle: Promise.resolve(sub as never) },
        { file: null, handle: Promise.resolve(dir as never) },
      ],
      [root('Andere', new Map()), root('Mein', tree)],
      { prefixed: true },
    );
    expect(r).toEqual([
      { kind: 'mention', path: 'Mein/Projekte/Bericht.docx' },
      { kind: 'mention', path: 'Mein/Akten/' },
    ]);
  });

  it('fremde gleichnamige Datei wird Anhang, nicht Erwähnung', async () => {
    const foreign = new FakeHandle('Angebot.pdf');
    const f = file('Angebot.pdf');
    const r = await resolveDropped([{ file: f, handle: Promise.resolve(foreign as never) }], [root('Mein', tree)], { prefixed: false });
    expect(r).toEqual([{ kind: 'attachment', file: f }]);
  });

  it('ohne Handle (Firefox, Einfügen) immer Anhang', async () => {
    const f = file('Angebot.pdf');
    expect(await resolveDropped([{ file: f, handle: null }], [root('Mein', tree)], { prefixed: false })).toEqual([{ kind: 'attachment', file: f }]);
    expect(await resolveDropped([f], [root('Mein', tree)], { prefixed: false })).toEqual([{ kind: 'attachment', file: f }]);
  });

  it('ohne Ordner immer Anhang; Handle-Fehler zählen als kein Treffer', async () => {
    const f = file('Angebot.pdf');
    expect(await resolveDropped([{ file: f, handle: Promise.resolve(inFolder as never) }], [], { prefixed: false })).toEqual([{ kind: 'attachment', file: f }]);
    const broken: FolderRoot = { name: 'X', handle: { resolve: () => Promise.reject(new Error('weg')) } };
    expect(await resolveDropped([{ file: f, handle: Promise.reject(new Error('nein')) }, { file: f, handle: Promise.resolve(inFolder as never) }], [broken], { prefixed: false })).toEqual([
      { kind: 'attachment', file: f },
      { kind: 'attachment', file: f },
    ]);
  });

  it('fremder Ordner wird abgelehnt', async () => {
    const r = await resolveDropped([{ file: file('Fremd'), handle: Promise.resolve(new FakeHandle('Fremd', 'directory') as never) }], [root('Mein', tree)], { prefixed: false });
    expect(r).toHaveLength(1);
    expect(r[0]!.kind).toBe('rejected');
  });
});

describe('captureDropped', () => {
  it('holt Handles synchron für alle Einträge, bevor etwas abgewartet wird', () => {
    const calls: string[] = [];
    const items = [
      { kind: 'file', getAsFile: () => (calls.push('file1'), file('a.txt')), getAsFileSystemHandle: () => (calls.push('h1'), Promise.resolve(null)) },
      { kind: 'string', getAsFile: () => null },
      { kind: 'file', getAsFile: () => (calls.push('file2'), file('b.txt')), getAsFileSystemHandle: () => (calls.push('h2'), Promise.resolve(null)) },
    ];
    const r = captureDropped({ items: items as never, files: [] as never });
    expect(calls).toEqual(['h1', 'file1', 'h2', 'file2']);
    expect(r.map((e) => e.file?.name)).toEqual(['a.txt', 'b.txt']);
    expect(r.every((e) => e.handle instanceof Promise)).toBe(true);
  });

  it('ohne getAsFileSystemHandle (Firefox) bleibt das Handle leer', () => {
    const r = captureDropped({ items: [{ kind: 'file', getAsFile: () => file('a.txt') }] as never, files: [] as never });
    expect(r).toEqual([{ file: expect.any(File), handle: null }]);
  });

  it('fällt auf files zurück, wenn es keine items gibt', () => {
    const r = captureDropped({ files: [file('a.txt')] as never });
    expect(r.map((e) => [e.file?.name, e.handle])).toEqual([['a.txt', null]]);
  });
});

describe('Grenzen und Budget', () => {
  it('prüft Anzahl, Größe und leere Dateien', () => {
    expect(checkAttachable(file('a.txt'), 0)).toBeNull();
    expect(checkAttachable(file('a.txt'), ATTACH_LIMITS.maxCount)).toMatch(/Höchstens 5 Anhänge/);
    expect(checkAttachable(file('leer.txt', ''), 0)).toMatch(/leer/);
    const big = { name: 'gross.pdf', size: ATTACH_LIMITS.maxBytes + 1 } as File;
    expect(checkAttachable(big, 0)).toMatch(/zu groß \(höchstens 25 MB\)/);
  });

  it('lässt kleine Anhänge unverändert', () => {
    const list = [{ name: 'a', kind: 'text', text: 'abc', truncated: false }];
    expect(budgetAttachments(list, 32_768)).toEqual({ list, cut: [] });
  });

  it('kürzt je Anhang auf 60 000 Zeichen', () => {
    const r = budgetAttachments([{ name: 'a', kind: 'text', text: 'x'.repeat(70_000), truncated: false }], 1_000_000);
    expect(r.list[0]!.text).toHaveLength(60_000);
    expect(r.list[0]!.truncated).toBe(true);
    expect(r.cut).toEqual(['a']);
  });

  it('teilt die Hälfte des Kontextfensters gerecht auf', () => {
    // 10 000 Token → 17 500 Zeichen für alle Anhänge
    const r = budgetAttachments(
      [
        { name: 'klein', kind: 'text', text: 'k'.repeat(1_000), truncated: false },
        { name: 'gross1', kind: 'text', text: 'g'.repeat(20_000), truncated: false },
        { name: 'gross2', kind: 'pdf', text: 'h'.repeat(20_000), truncated: true },
      ],
      10_000,
    );
    const total = r.list.reduce((n, a) => n + a.text.length, 0);
    expect(total).toBeLessThanOrEqual(17_500);
    expect(r.list[0]!.text).toHaveLength(1_000);
    expect(r.list[0]!.truncated).toBe(false);
    expect(r.list[1]!.text.length).toBe(r.list[2]!.text.length);
    expect(r.list[1]!.truncated && r.list[2]!.truncated).toBe(true);
    // gross2 war schon gekürzt gemeldet
    expect(r.cut).toEqual(['gross1']);
  });

  it('decideSend: Sitzung, Warten, Fehlschläge', () => {
    const base = { text: 'Hallo', images: 0, ready: 1, failed: 0, pending: 0, madeIn: 's1', session: 's1' };
    expect(decideSend(base)).toBe('send');
    // Anhänge oder wartendes Senden aus einer anderen Sitzung: nie dorthin senden
    expect(decideSend({ ...base, session: 's2' })).toBe('stale');
    expect(decideSend({ ...base, pending: 1, session: 's2' })).toBe('stale');
    expect(decideSend({ ...base, pending: 1 })).toBe('wait');
    // fehlgeschlagener Anhang: nicht still weglassen
    expect(decideSend({ ...base, failed: 1 })).toBe('warn-failed');
    expect(decideSend({ ...base, ready: 0, failed: 1, text: '' })).toBe('warn-failed');
    expect(decideSend({ ...base, ready: 0, text: '  ' })).toBe('none');
    expect(decideSend({ ...base, ready: 0, images: 1, text: '' })).toBe('send');
    // ohne Anhänge zählt die Sitzung nicht
    expect(decideSend({ ...base, ready: 0, madeIn: null, session: 's2' })).toBe('send');
  });

  it('Meldungen wie im Entwurf', () => {
    expect(attachedMessage('Angebot.pdf', { pages: 12 })).toBe('Angebot.pdf angehängt (12 Seiten).');
    expect(attachedMessage('Angebot.pdf', { pages: 1 })).toBe('Angebot.pdf angehängt (1 Seite).');
    expect(attachedMessage('notiz.txt', {})).toBe('notiz.txt angehängt.');
  });
});

describe('Budget bei unbekanntem Kontextfenster', () => {
  it('kürzt bei 0 oder NaN nicht alles weg, sondern nimmt eine vorsichtige Vorgabe', () => {
    const list = [{ name: 'a', kind: 'text', text: 'x'.repeat(1000), truncated: false }];
    for (const w of [0, Number.NaN, -5, Number.POSITIVE_INFINITY]) {
      expect(budgetAttachments(list, w), String(w)).toEqual({ list, cut: [] });
    }
    const big = [{ name: 'b', kind: 'text', text: 'x'.repeat(59_000), truncated: false }];
    const r = budgetAttachments(big, Number.NaN);
    expect(r.list[0]!.text.length).toBe(Math.floor((ATTACH_LIMITS.fallbackContextTokens * ATTACH_LIMITS.charsPerToken) / 2));
  });
});

describe('Befehle und Notizen mit Anhang', () => {
  const isSlash = (t: string) => t === '/zusammenfassen' || t.startsWith('/zusammenfassen ');
  it('erkennt Slash-Befehle und #-Notizen, sonst nichts', () => {
    expect(commandKind('/zusammenfassen kurz', isSlash)).toBe('command');
    expect(commandKind('/gibtsnicht', isSlash)).toBeNull();
    expect(commandKind('# Ich heiße Mia', isSlash)).toBe('note');
    expect(commandKind('## Überschrift', isSlash)).toBeNull();
    expect(commandKind('Fasse zusammen', isSlash)).toBeNull();
    expect(commandKind('  /zusammenfassen', isSlash)).toBe('command');
  });
});

describe('Zurückspulen mit Anhängen', () => {
  it('nennt die Anhänge, die neu angehängt werden müssen', () => {
    expect(reattachMessage([])).toBeNull();
    expect(reattachMessage(['Angebot.pdf'])).toBe('Der Anhang „Angebot.pdf“ ist nicht mehr dabei. Häng ihn erneut an, bevor du sendest.');
    expect(reattachMessage(['a.txt', 'b.txt'])).toBe('Die Anhänge „a.txt“, „b.txt“ sind nicht mehr dabei. Häng sie erneut an, bevor du sendest.');
  });
});
