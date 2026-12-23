import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { createDocumentService } from '../src/index.js';
import { checkSums, editWordTable, markdownRows } from '../src/table-word.js';

const docs = createDocumentService();
const HEAD = '| Pos. | Artikel | Menge | Einzelpreis | Gesamt |\n|---|---|---|---|---|\n';
const OFFER = `${HEAD}| 1 | Notebook | 5 | 1.190,00 € | 5.950,00 € |\n| 2 | Dockingstation | 5 | 180,00 € | 900,00 € |\n| 3 | Einrichtung pauschal | 1 | 650,00 € | 650,00 € |\n| | Nettosumme | | | 7.500,00 € |\n| | zzgl. 19 % MwSt. | | | 1.425,00 € |\n| | **Gesamtbetrag brutto** | | | **8.925,00 €** |`;
const file = (markdown: string) => docs.create({ format: 'docx', title: 'Angebot', markdown });
const xmlOf = async (b: Uint8Array) => (await JSZip.loadAsync(b)).file('word/document.xml')!.async('string');
const table = async (b: Uint8Array) => (await docs.extract(b, 'a.docx')).text.split('\n').filter((l) => l.startsWith('|')).join('\n');

describe('Word-Tabelle über den Zielzustand ändern', () => {
  it('streicht eine Position, ändert Preise und lässt die Gestaltung, wie sie ist', async () => {
    const before = await file(OFFER);
    const target = `${HEAD}| 1 | Notebook | 5 | 1.130,50 € | 5.652,50 € |\n| 2 | Einrichtung pauschal | 1 | 650,00 € | 650,00 € |\n| | Nettosumme | | | 6.302,50 € |\n| | zzgl. 19 % MwSt. | | | 1.197,48 € |\n| | **Gesamtbetrag brutto** | | | **7.499,98 €** |`;
    const r = await editWordTable(before, markdownRows(target));
    expect(r.changes[0]!.where).toBe('Zeile „Dockingstation“ gestrichen');
    expect(r.warnings).toEqual([]);
    const now = await table(r.bytes);
    expect(now).toContain('| 1 | Notebook | 5 | 1.130,50 € | 5.652,50 € |\n| 2 | Einrichtung pauschal | 1 | 650,00 € | 650,00 € |');
    expect(now).not.toContain('Docking');
    expect(now).toContain('**Gesamtbetrag brutto**');
    // Kopf und Breiten unverändert
    const grid = (x: string) => /<w:tblGrid>.*?<\/w:tblGrid>/s.exec(x)![0];
    expect(grid(await xmlOf(r.bytes))).toBe(grid(await xmlOf(before)));
  });

  it('weist auf Reste des Gestrichenen im Text hin', async () => {
    const r = await editWordTable(await file(`Angebot über Notebooks und Dockingstationen\n\n${OFFER}`), markdownRows(OFFER.replace(/\| 2 \| Dock.*\n/, '')));
    expect(r.warnings.at(-1)).toContain('„Angebot über Notebooks und Dockingstationen“');
  });

  it('fügt Zeilen vor den Summen ein, als Kopie einer normalen Zeile', async () => {
    const target = OFFER.replace('| | Nettosumme', '| 4 | Schulung | 2 | 400,00 € | 800,00 € |\n| | Nettosumme').replace('7.500,00', '8.300,00').replace('1.425,00', '1.577,00').replace('8.925,00', '9.877,00');
    const r = await editWordTable(await file(OFFER), markdownRows(target));
    expect(r.changes.find((c) => c.where.includes('eingefügt'))!.after).toBe('4 | Schulung | 2 | 400,00 € | 800,00 €');
    expect(await table(r.bytes)).toContain('| 4 | Schulung | 2 | 400,00 € | 800,00 € |\n|  | Nettosumme');
    expect(r.warnings).toEqual([]);
  });

  it('fügt eine Spalte hinzu, ohne dass die Tabelle breiter wird oder kurze Wörter umbrechen', async () => {
    const before = await file('| Aufgabe | Zuständig | Termin |\n|---|---|---|\n| Vertrag prüfen und Rückmeldung geben | Boysen | 12.01.2027 |\n| Angebot senden | Marek | 15.01.2027 |');
    const r = await editWordTable(before, markdownRows('| Aufgabe | Zuständig | Termin | Status |\n|---|---|---|---|\n| Vertrag prüfen und Rückmeldung geben | Boysen | 12.01.2027 | offen |\n| Angebot senden | Marek | 15.01.2027 | offen |'));
    expect(r.changes).toEqual([{ where: 'Spalte „Status“ eingefügt', before: '', after: 'Status' }]);
    expect(await table(r.bytes)).toContain('| Angebot senden | Marek | 15.01.2027 | offen |');
    const widths = (x: string) => [...x.matchAll(/<w:gridCol w:w="(\d+)"/g)].map((m) => Number(m[1]));
    const [a, b] = [widths(await xmlOf(before)), widths(await xmlOf(r.bytes))];
    expect(b).toHaveLength(4);
    expect(Math.abs(b.reduce((s, w) => s + w, 0) - a.reduce((s, w) => s + w, 0))).toBeLessThan(6);
    expect(b[1]).toBeGreaterThan(9 * 112);
    // Und wieder weg
    const back = await editWordTable(r.bytes, markdownRows('| Aufgabe | Termin |\n|---|---|\n| Vertrag prüfen und Rückmeldung geben | 12.01.2027 |\n| Angebot senden | 15.01.2027 |'));
    expect(back.changes.map((c) => c.where)).toEqual(['Spalte „Zuständig“ gestrichen', 'Spalte „Status“ gestrichen']);
  });

  it('findet die richtige von mehreren Tabellen oder fragt nach', async () => {
    const b = await file('| A | B |\n|---|---|\n| 1 | x |\n\nText\n\n| Name | Ort |\n|---|---|\n| Mira | Kiel |');
    const r = await editWordTable(b, markdownRows('| Name | Ort |\n|---|---|\n| Mira | Kiel |\n| Jan | Bremen |'));
    expect(await table(r.bytes)).toContain('| Mira | Kiel |\n| Jan | Bremen |');
    await expect(editWordTable(b, [['Ganz', 'anders'], ['1', '2']])).rejects.toThrow(/Welche Tabelle[\s\S]*2: Name \| Ort/);
    await expect(editWordTable(b, markdownRows('| Name | Ort |\n|---|---|\n| Mira | Kiel |'))).rejects.toThrow('schon genau so');
    await expect(editWordTable(b, markdownRows('| Name | Ort |\n|---|---|\n| … | … |'))).rejects.toThrow('Kürze nicht');
  });

  it('kommt mit verbundenen Zellen in Summenzeilen zurecht', async () => {
    const cell = (t: string, n = 1) => `<w:tc><w:tcPr><w:tcW w:w="${n * 1000}" w:type="dxa"/>${n > 1 ? `<w:gridSpan w:val="${n}"/>` : ''}</w:tcPr><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>${t}</w:t></w:r></w:p></w:tc>`;
    const zip = await JSZip.loadAsync(await file('x'));
    const xml = (await zip.file('word/document.xml')!.async('string')).replace(/<w:p[ >]/, (p) => `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1000"/><w:gridCol w:w="1000"/><w:gridCol w:w="1000"/></w:tblGrid><w:tr>${cell('Artikel')}${cell('Menge')}${cell('Betrag')}</w:tr><w:tr>${cell('Stift')}${cell('2')}${cell('4,00 €')}</w:tr><w:tr>${cell('Summe', 2)}${cell('4,00 €')}</w:tr></w:tbl>${p}`);
    zip.file('word/document.xml', xml);
    const b = await zip.generateAsync({ type: 'uint8array' });
    for (const total of ['| Summe | | 7,00 € |', '| Summe | 7,00 € |']) {
      const r = await editWordTable(b, markdownRows(`| Artikel | Menge | Betrag |\n|---|---|---|\n| Stift | 2 | 4,00 € |\n| Block | 1 | 3,00 € |\n${total}`));
      expect(r.rows).toEqual([['Artikel', 'Menge', 'Betrag'], ['Stift', '2', '4,00 €'], ['Block', '1', '3,00 €'], ['Summe', '7,00 €']]);
    }
    const wide = await editWordTable(b, markdownRows('| Artikel | Farbe | Menge | Betrag |\n|---|---|---|---|\n| Stift | rot | 2 | 4,00 € |\n| Summe | | | 4,00 € |'));
    expect(wide.rows).toEqual([['Artikel', 'Farbe', 'Menge', 'Betrag'], ['Stift', 'rot', '2', '4,00 €'], ['Summe', '4,00 €']]);
    expect(await xmlOf(wide.bytes)).toContain('<w:gridSpan w:val="3"/>');
  });
});

describe('Rechenprobe', () => {
  const rows = markdownRows(OFFER);
  it('schweigt, wenn alles stimmt oder ein Rabatt im Spiel ist', () => {
    expect(checkSums(rows)).toEqual([]);
    expect(checkSums([['Artikel', 'Betrag'], ['a', '10,00 €'], ['Rabatt 10 %', '-1,00 €'], ['Summe', '9,00 €']])).toEqual([]);
    expect(checkSums([['Aufgabe', 'Termin'], ['x', '12.01.2027']])).toEqual([]);
  });
  it('findet falsche Zeilen, Summen und Steuern', () => {
    const wrong = rows.map((r) => [...r]);
    wrong[1]![4] = '5.900,00 €';
    expect(checkSums(wrong).join('\n')).toMatch(/5 × 1\.190,00 sind 5\.950,00[\s\S]*Nettosumme“: Es müssten 7\.450,00/);
    const tax = rows.map((r) => [...r]);
    tax[5]![4] = '1.400,00 €';
    expect(checkSums(tax)[0]).toContain('19 % von 7.500,00 sind 1.425,00');
  });
});

describe('Absätze beim Ersetzen', () => {
  const edit = (b: Uint8Array, replacements: { find: string; replace: string }[], trackChanges = false) => docs.editOffice!(b, 'docx', { replacements, trackChanges });
  const styles = async (b: Uint8Array) => [...(await xmlOf(b)).matchAll(/<w:p[ >].*?<\/w:p>/gs)].map((m) => [/<w:pStyle w:val="(\w+)"/.exec(m[0])?.[1] ?? '', [...m[0].matchAll(/<w:t[^>]*>([^<]*)/g)].map((x) => x[1]).join('')]);

  it('Zeilenumbruch gibt einen Absatz, ## eine Überschrift', async () => {
    const b = await file('Vorher mit **Fett** drin und Ende.\n\n## Alt\n\nLetzter.');
    const r = await edit(b, [{ find: 'mit Fett drin', replace: 'neu\n\n**Zweiter' }, { find: 'Letzter.', replace: '## Kurz\nSatz.\n- Punkt' }, { find: 'Alt', replace: 'Neu\nText darunter' }]);
    const s = (await styles(r.bytes)).filter(([, x]) => x);
    expect(s.map(([, x]) => x).slice(-7)).toEqual(['Vorher neu', 'Zweiter und Ende.', 'Neu', 'Text darunter', 'Kurz', 'Satz.', 'Punkt']);
    expect(s.slice(-7).map(([x]) => /head|über/i.test(x!))).toEqual([false, false, true, false, true, false, false]);
    expect(s.at(-1)![0]).toMatch(/bullet/i);
    expect((await docs.extract(r.bytes, 'a.docx')).text).toContain('## Kurz\n\nSatz.');
  });

  it('als Änderungsverfolgung bleibt es ein Absatz', async () => {
    const r = await edit(await file('Eins.'), [{ find: 'Eins.', replace: 'Eins.\nZwei.' }], true);
    expect(await xmlOf(r.bytes)).toMatch(/<w:t[^>]*>Eins\.<\/w:t><\/w:r><w:ins [^>]*>.*?<w:t[^>]*> Zwei\.<\/w:t>/s);
  });

  it('gleich gezählte Überschriften bleiben Überschriften, Fließtext nicht', async () => {
    const r = await edit(await file('## § 6 Schluss\n\nEnde.'), [{ find: '§ 6 Schluss', replace: '§ 6 Vertraulichkeit\nAlles bleibt geheim.\n\n§ 7 Schluss' }]);
    expect((await docs.extract(r.bytes, 'a.docx')).text).toContain('## § 6 Vertraulichkeit\n\nAlles bleibt geheim.\n\n## § 7 Schluss\n\nEnde.');
    const n = await edit(await file('## 3. Kosten'), [{ find: '3. Kosten', replace: '3. Kosten\n1. Miete' }]);
    expect((await docs.extract(n.bytes, 'a.docx')).text).not.toContain('## 1. Miete');
  });

  it('ersetzt mehrere ganze Absätze am Stück', async () => {
    const text = async (b: Uint8Array) => (await docs.extract(b, 'a.docx')).text;
    const f = await file('Müller GmbH und Team\n\n## Müller GmbH\n\nEin langer Absatz.\n\nNoch einer.\n\n## Team\n\nEnde.');
    const r = await edit(f, [{ find: '## Müller GmbH\n\nEin langer Absatz.', replace: '## Kurzfassung\n\nKurz.\n\n## Müller GmbH\n\nMehr.' }]);
    expect(await text(r.bytes)).toContain('## Kurzfassung\n\nKurz.\n\n## Müller GmbH\n\nMehr.\n\nNoch einer.\n\n## Team');
    const less = await edit(f, [{ find: 'Ein langer Absatz.\nNoch einer.', replace: 'Kurz.' }]);
    expect(await text(less.bytes)).toContain('## Müller GmbH\n\nKurz.\n\n## Team');
    await expect(edit(f, [{ find: 'Ein langer Absatz.\nEnde.', replace: 'x' }])).rejects.toThrow('lückenlos');
  });

  it('nimmt bei mehreren Fundstellen den Absatz, der genau so lautet, und meldet verlorene Überschriften', async () => {
    const f = await file('Müller GmbH und Team\n\n## Müller GmbH\n\nText.');
    const r = await edit(f, [{ find: 'Müller GmbH', replace: 'Kurzfassung' }]);
    expect((await docs.extract(r.bytes, 'a.docx')).text).toContain('Müller GmbH und Team\n\n## Kurzfassung');
    expect(r.warnings.join()).toContain('„Müller GmbH“ gibt es jetzt nicht mehr');
    expect((await edit(f, [{ find: '## Müller GmbH', replace: '## Müller GmbH (Kunde)' }])).warnings).toEqual([]);
    await expect(edit(f, [{ find: 'Müller', replace: 'x' }])).rejects.toThrow('2-mal');
  });

  it('Änderungsverfolgung markiert nur die geänderten Wörter', async () => {
    const [a, b] = ['Kündbar mit einer Frist von 1 Monat zum Monatsende.', 'Kündbar mit einer Frist von 3 Monaten zum Quartalsende.'];
    const r = await edit(await file(`**Hinweis:** ${a}`), [{ find: a, replace: b }], true);
    const xml = await xmlOf(r.bytes);
    expect([...xml.matchAll(/<w:delText[^>]*>([^<]*)/g)].map((m) => m[1])).toEqual(['1 Monat', 'Monatsende']);
    expect([...xml.matchAll(/<w:ins .*?<w:t[^>]*>([^<]*)/gs)].map((m) => m[1])).toEqual(['3 Monaten', 'Quartalsende']);
    expect(r.changes[0]!.after).toBe(`Hinweis: ${b}`);
  });
});
