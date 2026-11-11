import { describe, expect, it } from 'vitest';
import { createMockHost, MockWord } from '../src/office/mock.js';
import { createHostTools } from '../src/tools/index.js';
import { preview, run } from './helpers.js';

function setup() {
  const host = createMockHost('word');
  const word = host.word as MockWord;
  word.items.push({ kind: 'table', values: [['Posten', 'Preis'], ['Tisch', '450']] });
  const tools = createHostTools(host, 'Angebot.docx');
  return { host, word, tools };
}

describe('Word-Werkzeuge', () => {
  it('liest Absätze mit Index, Überschriften, Listen und Tabellen als Markdown', async () => {
    const { tools } = setup();
    const r = await run(tools, 'WordRead');
    expect(r.isError).toBeFalsy();
    expect(r.content).toContain('[0] # Angebot Büroausstattung 2026');
    expect(r.content).toContain('[3] ## Leistungsumfang');
    expect(r.content).toContain('[4] - 20 höhenverstellbare Schreibtische');
    expect(r.content).toContain('Tabelle 1:');
    expect(r.content).toContain('| Posten | Preis |');
    expect(r.content).toContain('| --- | --- |');
    expect(r.content).toContain('| Tisch | 450 |');
  });

  it('liest nur die Auswahl', async () => {
    const { tools, word } = setup();
    word.selection = [1];
    const r = await run(tools, 'WordRead', { selection_only: true });
    expect(r.content).toContain('[1] Sehr geehrte Frau Winter,');
    expect(r.content).not.toContain('Leistungsumfang');
    word.selection = [];
    expect((await run(tools, 'WordRead', { selection_only: true })).content).toMatch(/nichts markiert/);
  });

  it('sucht und nennt Absätze', async () => {
    const { tools } = setup();
    const r = await run(tools, 'WordSearch', { text: 'lieferung' });
    expect(r.content).toMatch(/1 Treffer in 1 Absatz/);
    expect(r.content).toContain('[8]');
    expect((await run(tools, 'WordSearch', { text: 'gibtsnicht' })).content).toMatch(/Keine Treffer/);
  });

  it('ersetzt alle Treffer, meldet die Anzahl und schaltet die Nachverfolgung ein', async () => {
    const { tools, word } = setup();
    expect(word.tracking).toBe('Off');
    const r = await run(tools, 'WordReplace', { find: '20 ', replacement: 'zwanzig ' });
    expect(r.content).toContain('2 Stellen ersetzt');
    expect(r.content).toContain('Änderungen nachverfolgen');
    expect(word.tracking).toBe('TrackAll');
    expect(word.texts()).toContain('zwanzig Bürodrehstühle mit Armlehnen');
  });

  it('ersetzt mit all=false nur den ersten Treffer', async () => {
    const { tools, word } = setup();
    const r = await run(tools, 'WordReplace', { find: '20 ', replacement: 'X ', all: false });
    expect(r.content).toContain('1 Stelle ersetzt');
    expect(word.texts().filter((t) => t.startsWith('X ')).length).toBe(1);
  });

  it('zeigt vor dem Ersetzen eine Vorschau mit alt und neu', async () => {
    const { tools, word } = setup();
    const p = (await preview(tools, 'WordReplace', { find: 'Euro netto', replacement: 'EUR netto' }))!;
    expect(p.type).toBe('diff');
    if (p.type === 'diff') {
      expect(p.before).toContain('18.450 Euro netto');
      expect(p.after).toContain('18.450 EUR netto');
    }
    // Vorschau ändert nichts
    expect(word.texts().join('\n')).toContain('Euro netto');
    expect(word.tracking).toBe('Off');
  });

  it('fügt Markdown als Absätze ein (Ende, Anfang, nach Absatz N)', async () => {
    const { tools, word } = setup();
    await run(tools, 'WordInsert', { markdown: '## Neu\n\nText mit **fett**.\n\n- A\n- B' });
    const snap = word.snapshotAll().paragraphs;
    const last = snap.slice(-4);
    expect(last.map((p) => p.text)).toEqual(['Neu', 'Text mit fett.', 'A', 'B']);
    expect(last[0]!.headingLevel).toBe(2);
    expect(last[2]!.isListItem).toBe(true);
    const para = word.items.find((i) => i.kind === 'p' && i.text === 'Text mit fett.');
    expect(para && para.kind === 'p' && para.runs?.[1]).toEqual({ text: 'fett', bold: true });

    await run(tools, 'WordInsert', { markdown: 'Ganz oben', position: 'start' });
    expect(word.texts()[0]).toBe('Ganz oben');

    await run(tools, 'WordInsert', { markdown: 'Nach der Anrede', position: 'after_paragraph', paragraph: 2 });
    // Absatz 0 ist jetzt "Ganz oben" → alter Absatz 1 ("Sehr geehrte …") ist Index 2
    expect(word.texts().slice(2, 4)).toEqual(['Sehr geehrte Frau Winter,', 'Nach der Anrede']);
    expect(word.tracking).toBe('TrackAll');
  });

  it('verlangt bei after_paragraph die Absatznummer', async () => {
    const { tools } = setup();
    const r = await run(tools, 'WordInsert', { markdown: 'x', position: 'after_paragraph' });
    expect(r.isError).toBe(true);
  });

  it('kommentiert eine Fundstelle', async () => {
    const { tools, word } = setup();
    expect((await run(tools, 'WordComment', { find: 'Zahlungsziel', comment: 'Prüfen' })).isError).toBeFalsy();
    expect(word.comments).toEqual([{ find: 'Zahlungsziel', text: 'Prüfen', paragraph: 8 }]);
    expect((await run(tools, 'WordComment', { find: 'nirgends', comment: 'x' })).isError).toBe(true);
  });

  it('schaltet Nachverfolgung bewusst aus und danach nicht von selbst wieder ein', async () => {
    const { tools, word } = setup();
    await run(tools, 'WordTrackChanges', { enabled: true });
    expect(word.tracking).toBe('TrackAll');
    await run(tools, 'WordTrackChanges', { enabled: false });
    await run(tools, 'WordReplace', { find: 'Euro', replacement: 'EUR' });
    expect(word.tracking).toBe('Off');
  });

  it('markiert schreibende Werkzeuge als write und lesende als read', () => {
    const { tools } = setup();
    const kinds = Object.fromEntries(tools.map((t) => [t.name, t.kind]));
    expect(kinds).toEqual({ WordRead: 'read', WordSearch: 'read', WordReplace: 'write', WordInsert: 'write', WordComment: 'write', WordTrackChanges: 'write' });
  });
});
