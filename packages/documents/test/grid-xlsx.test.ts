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
