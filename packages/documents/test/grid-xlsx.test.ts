import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { copyFormula, shiftFormula } from '../src/grid-xlsx.js';
import { createDocumentService } from '../src/index.js';

const docs = createDocumentService();
const f = (s: string) => ({ f: s });
const PLAN = [
  ['Produkt', 'Q1', 'Q2', 'Gesamt'],
  ['Notebooks', 80000, 95000, f('SUM(B2:C2)')],
  ['Monitore', 20000, 22000, f('SUM(B3:C3)')],
  ['Zubehör', 9000, 9500, f('SUM(B4:C4)')],
  ['Dienstleistung', 40000, 42000, f('SUM(B5:C5)')],
  ['Summe', f('SUM(B2:B5)'), f('SUM(C2:C5)'), f('SUM(D2:D5)')],
];
const plan = (charts: unknown[] = [{ type: 'column', title: 'Umsatz', category: 'Produkt', values: ['Q1', 'Q2'] }], more: unknown[] = []) => docs.create({ format: 'xlsx', sheets: [{ name: 'Planung', rows: PLAN, charts }, ...more] } as never);
const edit = (b: Uint8Array, spec: object) => docs.editOffice!(b, 'xlsx', spec);
const part = async (b: Uint8Array, name: string) => (await JSZip.loadAsync(b)).file(name)!.async('string');
const sheet = (b: Uint8Array, name = 'Planung') => XLSX.read(b, { type: 'array', cellFormula: true, cellNF: true }).Sheets[name]!;
const refs = (xml: string) => [...xml.matchAll(/<c:f>(.*?)<\/c:f>/g)].map((m) => m[1]!.replace(/&apos;/g, "'"));

describe('Bezüge', () => {
  const s = (at: number, n: number, grow?: 'before' | 'after') => ({ sheet: 'A', axis: 'row' as const, at, n, grow });
  it('verschiebt, wächst und schrumpft', () => {
    expect(shiftFormula('SUM(B2:B5)+$C$7+LOG10(A1)', 'A', s(3, 1))).toBe('SUM(B2:B6)+$C$8+LOG10(A1)');
    expect(shiftFormula('SUM(B2:B5)', 'A', s(5, 1))).toBe('SUM(B2:B5)');
    expect(shiftFormula('SUM(B2:B5)', 'A', s(5, 1, 'before'))).toBe('SUM(B2:B6)');
    expect(shiftFormula('SUM($B$2:B5)', 'A', s(5, 1, 'before'), 4)).toBe('SUM($B$2:B5)');
    expect(shiftFormula('SUM(B2:B5)', 'A', s(1, 1, 'after'))).toBe('SUM(B2:B6)');
    expect(shiftFormula('SUM(B2:B5)&B3', 'A', s(2, -1))).toBe('SUM(B2:B4)&#REF!');
  });
  it('lässt Text, andere Blätter und andere Mappen in Ruhe', () => {
    expect(shiftFormula('IF(A9="A9",Anders!A9,[1]A!A9)', 'A', s(2, 1))).toBe('IF(A10="A9",Anders!A9,[1]A!A9)');
    expect(shiftFormula("'A'!A9+A9", 'B', s(2, 1))).toBe("'A'!A10+A9");
    expect(copyFormula('F2/$F$7+SUM($A2:B$3)', 1, 0)).toBe('F3/$F$7+SUM($A3:B$3)');
  });
});

describe('Zeilen und Spalten in Excel', () => {
  it('fügt eine Zeile ein: Formeln, Summen, Streifen und Diagramm gehen mit', async () => {
    const r = await edit(await plan(), { insertRows: [{ after: 'Monitore', values: ['Drucker', '12.000', 11000, 99] }] });
    const ws = sheet(r.bytes);
    expect([ws.A4.v, ws.B4.v, ws.D4.f, ws.D4.v]).toEqual(['Drucker', 12000, 'SUM(B4:C4)', 23000]);
    expect([ws.B7.f, ws.B7.v, ws.D7.v]).toEqual(['SUM(B2:B6)', 161000, 340500]);
    const chart = await part(r.bytes, 'xl/charts/chart1.xml');
    expect(refs(chart)).toEqual(["'Planung'!$B$1", "'Planung'!$A$2:$A$6", "'Planung'!$B$2:$B$6", "'Planung'!$C$1", "'Planung'!$A$2:$A$6", "'Planung'!$C$2:$C$6"]);
    expect(chart).toMatch(/<c:strCache><c:ptCount val="5"\/>.*Drucker.*Zubehör/s);
    expect(r.warnings.join(' ')).toMatch(/„Umsatz“ ist angepasst/);
    expect(r.grid).toContain('4: Drucker | 12000 | 11000 | 23000');
    const xml = await part(r.bytes, 'xl/worksheets/sheet1.xml');
    const style = (c: string) => new RegExp(`r="${c}"[^>]*?s="(\\d+)"|s="(\\d+)"[^>]*?r="${c}"`).exec(xml)!.slice(1).find(Boolean);
    expect([style('B4'), style('B5'), style('B6')]).toEqual([style('B2'), style('B3'), style('B2')]);
    expect(xml).toContain('<autoFilter ref="A1:D6"');
  });

  it('ohne Ortsangabe vor der Summe; hinter der letzten und vor der ersten Zeile wachsen die Summen mit', async () => {
    for (const where of [{}, { after: 'Dienstleistung' }, { before: 'Summe' }, { after: 'Produkt' }, { before: 2 }]) {
      const r = await edit(await plan(), { insertRows: [{ ...where, values: ['Drucker', 1000, 2000] }] });
      const ws = sheet(r.bytes);
      expect([JSON.stringify(where), ws.B7.f, ws.B7.v, ws.D7.v]).toEqual([JSON.stringify(where), 'SUM(B2:B6)', 150000, 320500]);
      expect(refs(await part(r.bytes, 'xl/charts/chart1.xml'))[1]).toBe("'Planung'!$A$2:$A$6");
    }
  });

  it('fügt eine Spalte mit Formel ein und rechnet sie aus', async () => {
    const r = await edit(await plan(), { insertColumns: [{ after: 'Gesamt', title: 'Anteil', formula: '=D2/$D$6' }] });
    const ws = sheet(r.bytes);
    expect([ws.E1.v, ws.E2.f, ws.E5.f, ws.E6.f, ws.E6.v]).toEqual(['Anteil', 'D2/$D$6', 'D5/$D$6', 'D6/$D$6', 1]);
    expect(ws.E2.z).toBe('0.0%');
    expect(refs(await part(r.bytes, 'xl/charts/chart1.xml'))).toHaveLength(6);
  });

  it('eine neue Wertespalte zählt in den Summen mit und bekommt im Diagramm eine eigene Reihe', async () => {
    const r = await edit(await plan(), { insertColumns: [{ after: 'Q2', title: 'Q3', values: [1, 2, 3, 4, 5] }], insertRows: [{ after: 'Monitore', values: ['Drucker', 5, 6] }] });
    const ws = sheet(r.bytes);
    expect([ws.D1.v, ws.D2.v, ws.E2.f, ws.E2.v]).toEqual(['Q3', 1, 'SUM(B2:D2)', 175001]);
    expect(r.changes).toHaveLength(2);
    const chart = await part(r.bytes, 'xl/charts/chart1.xml');
    expect(refs(chart).slice(-3)).toEqual(["'Planung'!$D$1", "'Planung'!$A$2:$A$6", "'Planung'!$D$2:$D$6"]);
    expect([...chart.matchAll(/<c:order val="(\d)"/g)].map((m) => m[1])).toEqual(['0', '1', '2']);
    const colors = [...chart.matchAll(/<\/c:tx><c:spPr><a:solidFill><a:srgbClr val="(\w+)"/g)].map((m) => m[1]);
    expect(new Set(colors).size).toBe(3);
  });

  it('löscht Zeilen und Spalten, aber nichts, worauf Formeln einzeln zeigen', async () => {
    const b = await plan(undefined, [{ name: 'Info', rows: [['Wert', 'Zahl'], ['Notebooks', f('Planung!D2')]] }]);
    const r = await edit(b, { remove: [{ row: 'Zubehör' }, { column: 'Q1', sheet: 'Planung' }] });
    const ws = sheet(r.bytes);
    expect([ws.A4.v, ws.B5.f, ws.C5.v]).toEqual(['Dienstleistung', 'SUM(B2:B4)', 159000]);
    expect(sheet(r.bytes, 'Info').B2.f).toBe('Planung!C2');
    expect(refs(await part(r.bytes, 'xl/charts/chart1.xml'))).toEqual(["'Planung'!$B$1", "'Planung'!$A$2:$A$4", "'Planung'!$B$2:$B$4"]);
    await expect(edit(b, { remove: [{ row: 'Notebooks', sheet: 'Planung' }] })).rejects.toThrow('Info!B2');
  });

  it('färbt neue Stücke im Kreisdiagramm', async () => {
    const r = await edit(await plan([{ type: 'pie', title: 'Anteile', category: 'Produkt', values: ['Gesamt'] }]), { insertRows: [{ after: 'Monitore', values: ['Drucker', 1, 2] }] });
    const chart = await part(r.bytes, 'xl/charts/chart1.xml');
    expect(chart.match(/<c:dPt>/g)).toHaveLength(5);
    expect(new Set([...chart.matchAll(/<c:dPt>.*?<a:solidFill><a:srgbClr val="(\w+)"/gs)].map((m) => m[1])).size).toBe(5);
  });

  it('sagt klar, was nicht eindeutig ist', async () => {
    const b = await plan(undefined, [{ name: 'Zwei', rows: PLAN }]);
    await expect(edit(b, { insertRows: [{ after: 'Monitore', values: ['x'] }] })).rejects.toThrow(/Planung 3, Zwei 3.*sheet/);
    await expect(edit(await plan(), { insertRows: [{ after: 'Tablets', values: ['x'] }] })).rejects.toThrow('gibt es nicht');
    await expect(edit(await plan(), { insertRows: [{ values: [1, 2, 3, 4, 5, 6] }] })).rejects.toThrow('4 Spalten');
    await expect(edit(await plan(), { insertColumns: [{ title: 'Status', values: ['a', 'b'] }] })).rejects.toThrow('4 Datenzeilen');
    const r = await edit(await plan(), { insertColumns: [{ title: 'Status', values: ['offen'] }] });
    expect([sheet(r.bytes).E5.v, sheet(r.bytes).E6?.v]).toEqual(['offen', undefined]);
  });
});

describe('Neue Blätter und Diagramme', () => {
  it('hängt ein gestaltetes Blatt an, dessen Formeln auf das alte zeigen', async () => {
    const r = await edit(await plan(), { addSheets: [{ name: 'Kurz & knapp', rows: [['Produkt', 'Umsatz', 'Anteil'], ['Notebooks', f('Planung!D2'), f('B2/Planung!$D$6')], ['Monitore', f('Planung!D3'), f('B3/Planung!$D$6')], ['Summe', f('SUM(B2:B3)'), f('SUM(C2:C3)')]], charts: [{ type: 'column', title: 'Top', values: ['Umsatz'] }] }] });
    const wb = XLSX.read(r.bytes, { type: 'array', cellFormula: true, cellNF: true, cellStyles: true });
    expect(wb.SheetNames).toEqual(['Planung', 'Kurz & knapp']);
    const ws = wb.Sheets['Kurz & knapp']!;
    expect([ws.B2.f, ws.B2.v, ws.B4.v, ws.C2.z]).toEqual(['Planung!D2', 175000, 217000, '0.0%']);
    const chart = await part(r.bytes, 'xl/charts/chart2.xml');
    expect(refs(chart).at(-1)).toContain('!$B$2:$B$3');
    expect(chart).toMatch(/<c:numCache>.*<c:v>175000<\/c:v>/s);
    // Der Kopf sieht aus wie der alte
    const styles = await part(r.bytes, 'xl/styles.xml');
    const xfs = /<cellXfs.*?<\/cellXfs>/s.exec(styles)![0].match(/<xf .*?(?:\/>|<\/xf>)/gs)!;
    const fills = /<fills.*?<\/fills>/s.exec(styles)![0].match(/<fill>.*?<\/fill>/gs)!;
    const fillOf = async (n: number) => fills[Number(/fillId="(\d+)"/.exec(xfs[Number(/r="A1"[^>]*s="(\d+)"/.exec(await part(r.bytes, `xl/worksheets/sheet${n}.xml`))![1])]!)![1])];
    expect(await fillOf(2)).toBe(await fillOf(1));
    expect(r.grid).toContain('2: Notebooks | 175000 | 0.551181');
    await expect(edit(r.bytes, { addSheets: [{ name: 'planung', rows: [['a']] }] })).rejects.toThrow('gibt es schon');
  });

  it('setzt Diagramme unter die vorhandenen oder auf ein Blatt ohne', async () => {
    const chart = { type: 'pie', title: 'Anteile', category: 'Produkt', values: ['Gesamt'] };
    const r = await edit(await plan(), { addCharts: [chart] });
    const rows = [...(await part(r.bytes, 'xl/drawings/drawing1.xml')).matchAll(/<xdr:row>(\d+)/g)].map((m) => Number(m[1]));
    expect(rows).toHaveLength(2);
    expect(rows[1]).toBeGreaterThan(rows[0]! + 10);
    const bare = await edit(await plan([]), { addCharts: [chart], insertRows: [{ values: ['Drucker', 1, 2] }] });
    expect(refs(await part(bare.bytes, 'xl/charts/chart1.xml')).at(-1)).toBe("'Planung'!$D$2:$D$6");
    expect(await part(bare.bytes, 'xl/worksheets/sheet1.xml')).toMatch(/<drawing [^>]*r:id="rId1"/);
    const view = await docs.viewOffice!(bare.bytes, 'xlsx');
    expect(view.type).toBe('xlsx');
  });
});

describe('Sortieren', () => {
  const LIST = [['Kunde', 'Region', 'Umsatz', 'Rang'], ['Müller', 'Nord', 48000, f('C2/1000')], ['Förde', 'Nord', 125500, f('C3/1000')], ['Alpen', 'Süd', 87300, f('C4/1000')], ['Elbtal', 'Ost', 23400, f('C5/1000')], ['Isar', 'Süd', 98700, f('C6/1000')], ['Gesamt', null, f('SUM(C2:C6)'), null]];
  const list = () => docs.create({ format: 'xlsx', sheets: [{ name: 'Kunden', rows: LIST }] } as never);
  const names = (b: Uint8Array) => [2, 3, 4, 5, 6, 7].map((r) => sheet(b, 'Kunden')[`A${r}`]?.v);

  it('ordnet Datenzeilen samt Formeln, Kopf und Summe bleiben', async () => {
    const r = await edit(await list(), { sort: [{ by: 'Umsatz', descending: true }] });
    expect(names(r.bytes)).toEqual(['Förde', 'Isar', 'Alpen', 'Müller', 'Elbtal', 'Gesamt']);
    const ws = sheet(r.bytes, 'Kunden');
    expect([ws.D2.f, ws.D2.v, ws.D6.f, ws.C7.f, ws.C7.v]).toEqual(['C2/1000', 125.5, 'C6/1000', 'SUM(C2:C6)', 382900]);
    expect(names((await edit(r.bytes, { sort: [{ by: 'Region' }, { by: 'Kunde' }] })).bytes)).toEqual(['Förde', 'Müller', 'Elbtal', 'Alpen', 'Isar', 'Gesamt']);
    // Streifen bleiben an ihrem Platz
    const style = async (b: Uint8Array) => [...(await part(b, 'xl/worksheets/sheet1.xml')).matchAll(/<c r="A\d"[^>]*s="(\d+)"/g)].map((m) => m[1]);
    expect(await style(r.bytes)).toEqual(await style(await list()));
  });

  it('löscht zuerst und sortiert dann', async () => {
    const r = await edit(await list(), { remove: [{ row: 'Elbtal' }], sort: [{ by: 'C', descending: true }] });
    expect(names(r.bytes).slice(0, 5)).toEqual(['Förde', 'Isar', 'Alpen', 'Müller', 'Gesamt']);
    expect(sheet(r.bytes, 'Kunden').C6.f).toBe('SUM(C2:C5)');
  });

  it('Zellen für eine gelöschte Zeile beschreiben den Stand danach', async () => {
    const cells = [['A5', 'Neu'], ['C5', 1000]].map(([cell, value]) => ({ cell, value }));
    for (const row of [5, 'Elbtal']) {
      const r = await edit(await list(), { remove: [{ row }], cells });
      expect(names(r.bytes).slice(0, 5)).toEqual(['Müller', 'Förde', 'Alpen', 'Neu', 'Gesamt']);
    }
  });
});

describe('Spalten nach Buchstabe', () => {
  const heads = (b: Uint8Array) => 'ABCDEFG'.split('').map((c) => sheet(b)[`${c}1`]?.v);
  it('ein Buchstabe meint die Spalte, nie einen Teil einer Überschrift', async () => {
    const rows = [['Quartal', 'Monitore', 'Zubehör', 'Gesamt'], ['Q1', 1, 2, f('SUM(B2:C2)')], ['Q2', 3, 4, f('SUM(B3:C3)')]];
    const b = await docs.create({ format: 'xlsx', sheets: [{ name: 'Planung', rows }] } as never);
    // H ist leer: „Zubehör“ darf nicht verschwinden
    const h = await edit(b, { remove: [{ column: 'H' }] }).then((r) => heads(r.bytes), () => heads(b));
    expect(h.slice(0, 4)).toEqual(['Quartal', 'Monitore', 'Zubehör', 'Gesamt']);
    expect(heads((await edit(b, { remove: [{ column: 'B' }] })).bytes).slice(0, 3)).toEqual(['Quartal', 'Zubehör', 'Gesamt']);
    const s = await edit(b, { sort: [{ by: 'B', descending: true }] });
    expect(sheet(s.bytes).A2.v).toBe('Q2');
    await expect(edit(b, { remove: [{ row: 'Q' }] })).rejects.toThrow('gibt es nicht');
  });

  it('legt eine doppelt angegebene Spalte nur einmal an', async () => {
    const r = await edit(await plan(), { cells: [{ cell: 'E1', value: 'Anteil' }, { cell: 'E2', value: '=D2/$D$6' }], insertColumns: [{ after: 'Gesamt', title: 'Anteil', formula: '=D2/$D$6' }] });
    expect(heads(r.bytes)).toEqual(['Produkt', 'Q1', 'Q2', 'Gesamt', 'Anteil', undefined, undefined]);
  });

  it('erhält ausdrückliche Summenformeln in einer neu angehängten Zeile ohne Zirkelbezug', async () => {
    const rows = [
      ['Nummer', 'Netto', 'Brutto'],
      [4711, 1240, f('ROUND(B2*1.19,2)')],
      [4752, 980.5, f('ROUND(B3*1.19,2)')],
    ];
    const b = await docs.create({ format: 'xlsx', sheets: [{ name: 'Rechnungen', rows }] } as never);
    const r = await edit(b, {
      cells: [
        { cell: 'A4', value: 4801 },
        { cell: 'B4', value: 3450 },
        { cell: 'C4', value: '=ROUND(B4*1.19,2)' },
      ],
      insertRows: [{ after: 4, values: ['Summe', '=SUM(B2:B4)', '=SUM(C2:C4)'] }],
    });
    const ws = sheet(r.bytes, 'Rechnungen');
    expect(ws.B5.f).toBe('SUM(B2:B4)');
    expect(ws.C5.f).toBe('SUM(C2:C4)');
    expect(ws.B5.v).toBeCloseTo(5670.5, 2);
    expect(ws.C5.v).toBeCloseTo(6747.9, 2);
  });

  it('findet Zeilen auch über numerische Zellwerte wie Rechnungsnummern (after: "4752")', async () => {
    const rows = [
      ['Nummer', 'Netto', 'Brutto'],
      [4711, 1240, f('ROUND(B2*1.19,2)')],
      [4752, 980.5, f('ROUND(B3*1.19,2)')],
    ];
    const b = await docs.create({ format: 'xlsx', sheets: [{ name: 'Rechnungen', rows }] } as never);
    const r = await edit(b, { insertRows: [{ after: '4752', values: [4801, 3450, '=ROUND(B4*1.19,2)'] }] });
    const ws = sheet(r.bytes, 'Rechnungen');
    expect([ws.A4.v, ws.B4.v, ws.C4.v]).toEqual([4801, 3450, 4105.5]);
    await expect(edit(b, { insertRows: [{ after: 999, values: [1, 2, 3] }] })).rejects.toThrow('ist leer oder gehört zu keiner Tabelle');
  });
});
