import { createDocumentService } from '@bh/documents';
import { describe, expect, it, vi } from 'vitest';
import { pageList, readKnowledgeFile } from '../src/agent/features/knowledge-file';
import { splitDocument, splitText, titleOf, type ReadDocument } from '../src/state/features/knowledge-files';
import { KnowledgeUploader, statusText, type KnowledgeUpload, type UploadHost } from '../src/state/features/knowledge-upload';

const documents = createDocumentService();
const buf = (bytes: Uint8Array): ArrayBuffer => bytes.slice().buffer;
const enc = (s: string) => buf(new TextEncoder().encode(s));
const words = (n: number, w = 'Wort') => Array.from({ length: n }, (_, i) => `${w}${i}`).join(' ');

describe('Aufteilen', () => {
  it('kurze Dokumente bleiben ein Eintrag ohne Zusatz im Titel', () => {
    expect(splitDocument('Lager_Handbuch.docx', { kind: 'docx', sections: [{ text: 'Kurz' }], notes: [] })).toEqual([{ title: 'Lager Handbuch', content: 'Kurz' }]);
    expect(titleOf('2026-12-24 Protokoll.v2.pdf')).toBe('2026-12-24 Protokoll.v2');
    expect(titleOf('.env')).toBe('.env');
  });

  it('verliert keine Wörter und hält die Größe ein', () => {
    const text = `# Eins\n${words(900)}\n\n## Zwei\n${words(300, 'Satz')}\n\n${words(500, 'Ende')}`;
    const parts = splitText(text, 1000);
    expect(parts.length).toBeGreaterThan(3);
    expect(parts.every((p) => p.length <= 1000)).toBe(true);
    expect(parts.join(' ').split(/\s+/)).toEqual(text.split(/\s+/));
  });

  it('kommt mit Text ohne Leerzeichen zurecht', () => {
    const parts = splitText('x'.repeat(2500), 1000);
    expect(parts.join('')).toBe('x'.repeat(2500));
    expect(parts.every((p) => p.length <= 1000)).toBe(true);
  });

  it('trennt vor einer Überschrift statt mitten im Abschnitt', () => {
    const parts = splitText(`${words(110)}\n## Kündigung\n${words(60)}`, 1000);
    expect(parts[1]!.startsWith('## Kündigung')).toBe(true);
  });

  it('wiederholt den Tabellenkopf samt Spaltennamen, jede Zeile kommt genau einmal vor', () => {
    const rows = Array.from({ length: 80 }, (_, i) => `| ${i + 2} | Kunde ${i} | ${i * 10} |`);
    const text = ['## Blatt „Kunden“', '', '| Zeile | A | B |', '| --- | --- | --- |', '| 1 | Name | Umsatz |', ...rows].join('\n');
    const parts = splitText(text, 700);
    expect(parts.length).toBeGreaterThan(2);
    for (const p of parts.slice(1)) expect(p.startsWith('| Zeile | A | B |\n| --- | --- | --- |\n| 1 | Name | Umsatz |\n')).toBe(true);
    expect(parts.join('\n').split('\n').filter((l) => /Kunde \d/.test(l))).toEqual(rows);
  });

  it('CSV: jeder Teil hat die Kopfzeile', () => {
    const text = ['Name;Ort', ...Array.from({ length: 100 }, (_, i) => `Kunde ${i};Bonn`)].join('\n');
    const parts = splitText(text, 300, 'Name;Ort');
    expect(parts.every((p) => p.startsWith('Name;Ort\nKunde') && p.length <= 300)).toBe(true);
    expect(parts.join('\n').match(/Kunde \d+;/g)).toHaveLength(100);
  });

  it('PDF: ganze Seiten zusammen, Titel nennt die Seiten', () => {
    const doc: ReadDocument = { kind: 'pdf', unit: 'Seite', sections: Array.from({ length: 6 }, (_, i) => ({ page: i + 1, text: i === 2 ? '' : 'a'.repeat(400) })), notes: [] };
    const parts = splitDocument('Handbuch.pdf', doc, 900);
    expect(parts.map((p) => p.title)).toEqual(['Handbuch (Seite 1–2)', 'Handbuch (Seite 4–5)', 'Handbuch (Seite 6)']);
    expect(parts[1]!.content).toMatch(/^\*\*Seite 4\*\*\n\na+\n\n\*\*Seite 5\*\*\n\na+$/);
  });

  it('eine sehr lange Seite: durchnummeriert, damit kein Titel doppelt ist', () => {
    const parts = splitDocument('A.pdf', { kind: 'pdf', unit: 'Seite', sections: [{ page: 1, text: words(400) }], notes: [] }, 900);
    expect(parts[0]!.title).toBe(`A (Teil 1 von ${parts.length})`);
    expect(new Set(parts.map((p) => p.title)).size).toBe(parts.length);
  });
});

describe('Lesen', () => {
  it('liest Word, PDF und Excel vollständig', async () => {
    const long = Array.from({ length: 900 }, (_, i) => `Absatz ${i} mit etwas Text darin.`).join('\n\n');
    const docx = await documents.create({ format: 'docx', markdown: `# Titel\n\n${long}` });
    const w = await readKnowledgeFile({ documents }, { name: 'a.docx', data: buf(docx) });
    expect(w.unit).toBeUndefined();
    expect(w.sections[0]!.text).toContain('Absatz 899 ');
    const pdf = await documents.create({ format: 'pdf', markdown: `# Titel\n\n${long}` });
    const p = await readKnowledgeFile({ documents }, { name: 'a.pdf', data: buf(pdf) });
    expect(p.unit).toBe('Seite');
    expect(p.sections.length).toBeGreaterThan(5);
    expect(p.sections.map((s) => s.text).join('\n')).toContain('Absatz 899 ');
    const xlsx = await documents.create({ format: 'xlsx', sheets: [{ name: 'Liste', rows: [['Name'], ...Array.from({ length: 1200 }, (_, i) => [`Kunde ${i}`])] }] });
    const x = await readKnowledgeFile({ documents }, { name: 'a.xlsx', data: buf(xlsx) });
    expect(x.sections[0]!.text).toContain('Kunde 1199');
    expect(x.notes).toEqual([]);
  });

  it('CSV bleibt zeilenweise lesbar, HTML wird Text, RTF wird abgelehnt', async () => {
    const csv = await readKnowledgeFile({ documents }, { name: 'a.csv', data: enc('\uFEFFName;Ort\r\nAnna;Bonn') });
    expect(csv.head).toBe('Name;Ort');
    expect(splitDocument('a.csv', csv)[0]!.content).toBe('```\nName;Ort\nAnna;Bonn\n```');
    const html = await readKnowledgeFile({ documents }, { name: 'a.html', data: enc('<style>p{}</style><p>Hallo <b>Welt</b></p>') });
    expect(html.sections[0]!.text.trim()).toBe('Hallo **Welt**');
    await expect(readKnowledgeFile({ documents }, { name: 'a.rtf', data: enc('{\\rtf1 Hallo}') })).rejects.toThrow('Word-Dokument');
  });

  it('verständliche Gründe bei leeren und unbekannten Dateien', async () => {
    await expect(readKnowledgeFile({ documents }, { name: 'a.txt', data: new ArrayBuffer(0) })).rejects.toThrow('Die Datei ist leer.');
    await expect(readKnowledgeFile({ documents }, { name: 'a.txt', data: enc('  \n ') })).rejects.toThrow('kein Text');
    await expect(readKnowledgeFile({ documents }, { name: 'a.bin', data: buf(new Uint8Array(64)) })).rejects.toThrow('Dateiformat');
    await expect(readKnowledgeFile({ documents }, { name: 'a.txt', data: enc('a'.repeat(4_000_001)) })).rejects.toThrow('zu viel Text');
  });

  const scan = (texts: string[]) => ({
    ...documents,
    detect: () => 'pdf' as const,
    extract: async () => ({ kind: 'pdf' as const, text: '', pages: texts.map((text, i) => ({ page: i + 1, text })), pagesWithoutText: texts.flatMap((t, i) => (t.length < 20 ? [i + 1] : [])) }),
    renderPdfPages: async (_b: Uint8Array, pages: number[]) => pages.map((page) => ({ page, dataUrl: `data:image/png;base64,${page}` })),
  });
  const full = 'Diese Seite hat genug eigenen Text.';

  it('Scans: erkennt nur Seiten ohne Text und meldet den Fortschritt', async () => {
    const seen: string[] = [];
    const steps: string[] = [];
    const ocr = async (b64: string) => (seen.push(b64), { text: b64 === '3' ? '' : `Erkannt ${b64}` });
    const r = await readKnowledgeFile({ documents: scan([full, '', '', 'Anhang']), ocr }, { name: 'a.pdf', data: enc('x') }, { onPage: (d, t) => steps.push(`${d}/${t}`) });
    expect(seen).toEqual(['2', '3', '4']);
    expect(steps).toEqual(['1/3', '2/3', '3/3']);
    expect(r.sections.map((s) => s.text)).toEqual([full, 'Erkannt 2', '', 'Erkannt 4']);
    expect(r.notes).toEqual(['Seite 3 ist ohne Text.']);
  });

  it('ohne Texterkennung: reiner Scan scheitert mit Grund, sonst Hinweis', async () => {
    await expect(readKnowledgeFile({ documents: scan(['', '']) }, { name: 'a.pdf', data: enc('x') })).rejects.toThrow('Das PDF ist ein Scan, und auf diesem Server ist keine Texterkennung eingerichtet.');
    expect((await readKnowledgeFile({ documents: scan([full, '', '']) }, { name: 'a.pdf', data: enc('x') })).notes).toEqual(['Ohne Text: Seite 2–3.']);
  });

  it('gibt bei ausgefallener Texterkennung nach drei Seiten auf', async () => {
    const ocr = vi.fn(async () => Promise.reject(new Error('nicht erreichbar')));
    await expect(readKnowledgeFile({ documents: scan(Array(50).fill('')), ocr }, { name: 'a.pdf', data: enc('x') })).rejects.toThrow(/Texterkennung funktioniert gerade nicht: nicht erreichbar/);
    expect(ocr).toHaveBeenCalledTimes(3);
  });

  it('lässt sich abbrechen', async () => {
    const abort = new AbortController();
    const ocr = vi.fn(async () => (abort.abort(), { text: 'x' }));
    await expect(readKnowledgeFile({ documents: scan(Array(50).fill('')), ocr }, { name: 'a.pdf', data: enc('x') }, { signal: abort.signal })).rejects.toThrow();
    expect(ocr).toHaveBeenCalledTimes(1);
  });

  it('Seitenliste', () => {
    expect([[3], [3, 4], [1, 3, 4, 5, 9]].map(pageList)).toEqual(['3', '3–4', '1, 3–5 und 9']);
  });
});

describe('Warteschlange', () => {
  function setup(over: Partial<UploadHost> = {}) {
    let list: KnowledgeUpload[] = [];
    const saved: { name: string; replace: boolean }[] = [];
    const host: UploadHost = {
      get: () => list,
      set: (l) => void (list = l),
      existing: async () => [],
      read: async (_id, f) => ({ kind: 'text', sections: [{ text: await f.text() }], notes: [] }),
      save: async (_b, i) => (saved.push({ name: i.name, replace: i.replace }), 'saved'),
      saved: vi.fn(),
      ...over,
    };
    const up = new KnowledgeUploader(host);
    const idle = () => vi.waitFor(() => expect(list.some((u) => ['waiting', 'reading', 'saving'].includes(u.status))).toBe(false));
    return { up, host, saved, idle, list: () => list, states: () => list.map((u) => `${u.name}:${u.status}`) };
  }
  const file = (name: string, text = 'Text') => new File([text], name);

  it('nacheinander; ein Fehler hält die übrigen nicht auf', async () => {
    let running = 0;
    const t = setup({
      read: async (_id, f) => {
        expect(++running).toBe(1);
        await new Promise((r) => setTimeout(r, 5));
        running--;
        if (f.name === 'b.pdf') throw new Error('kaputt');
        return { kind: 'text', sections: [{ text: 'x' }], notes: ['Seite 2 ist ohne Text.'] };
      },
    });
    await t.up.add('k', [file('a.pdf'), file('b.pdf'), file('c.pdf')], [{ name: 'Ordner', reason: 'Das ist ein Ordner.' }]);
    await t.idle();
    expect(t.states()).toEqual(['Ordner:failed', 'a.pdf:done', 'b.pdf:failed', 'c.pdf:done']);
    expect(t.list()[1]!.detail).toBe('Seite 2 ist ohne Text.');
    expect(t.list()[2]!.detail).toBe('kaputt');
    expect(t.host.saved).toHaveBeenCalledTimes(2);
  });

  it('vorhandene Dateien warten auf „Ersetzen“, auch bei zerlegten Umlauten', async () => {
    const t = setup({ existing: async () => ['Prüfung.pdf'] });
    await t.up.add('k', [file('Prüfung.pdf'.normalize('NFD')), file('neu.pdf')]);
    await t.idle();
    expect(t.states()).toEqual(['Prüfung.pdf:exists', 'neu.pdf:done']);
    expect(t.saved).toEqual([{ name: 'neu.pdf', replace: false }]);
    t.up.replace([t.list()[0]!.id]);
    await t.idle();
    expect(t.saved[1]).toEqual({ name: 'Prüfung.pdf', replace: true });
  });

  it('hat ein Kollege die Datei gerade hochgeladen, wird nachgefragt statt ersetzt', async () => {
    const t = setup({ save: async (_b, i) => (i.replace ? 'saved' : 'exists') });
    await t.up.add('k', [file('a.pdf')]);
    await t.idle();
    expect(t.states()).toEqual(['a.pdf:exists']);
    t.up.replace([t.list()[0]!.id]);
    await t.idle();
    expect(t.states()).toEqual(['a.pdf:done']);
  });

  it('derselbe Name zweimal in einer Auswahl: nur die erste Datei', async () => {
    const t = setup();
    await t.up.add('k', [file('a.pdf', '1'), file('a.pdf', '2')]);
    await t.idle();
    expect(t.states()).toEqual(['a.pdf:done', 'a.pdf:failed']);
  });

  it('Abbrechen beendet die laufende und verwirft die wartenden', async () => {
    let aborted = false;
    const t = setup({
      read: (_id, _f, signal) => new Promise((_r, reject) => signal.addEventListener('abort', () => ((aborted = true), reject(new Error('Abgebrochen'))))),
    });
    await t.up.add('k', [file('a.pdf'), file('b.pdf')]);
    t.up.remove(t.list().map((u) => u.id));
    await vi.waitFor(() => expect(aborted).toBe(true));
    await t.idle();
    expect(t.list()).toEqual([]);
    expect(t.saved).toEqual([]);
  });

  it('Text zum Stand', () => {
    const u = { id: '1', baseId: 'k', name: 'a.pdf' };
    expect(statusText({ ...u, status: 'reading', ocr: { done: 3, total: 12 } })).toBe('Text wird erkannt, Seite 3 von 12');
    expect(statusText({ ...u, status: 'done', entries: 1 })).toBe('Übernommen');
    expect(statusText({ ...u, status: 'done', entries: 7 })).toBe('Übernommen, 7 Einträge');
  });
});
