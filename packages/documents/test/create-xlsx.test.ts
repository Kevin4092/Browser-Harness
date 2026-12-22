import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { describe, expect, it } from 'vitest';
import { createXlsx } from '../src/create-xlsx.js';
import { createDocumentService } from '../src/index.js';

const read = (bytes: Uint8Array) => XLSX.read(bytes, { type: 'array', cellNF: true, sheetStubs: true });
const part = async (bytes: Uint8Array, path: string) => (await (await JSZip.loadAsync(bytes)).file(path)?.async('string')) ?? '';
const table = [
  ['Monat', 'Umsatz', 'Anteil', 'Jahr', 'Artikelnummer', 'Datum'],
  ['Januar', 1200.5, 0.25, 2026, 100234, '2026-01-31'],
  ['Februar', 3600, 0.75, 2026, 100235, '2026-02-28'],
  ['Summe', { f: 'SUM(B2:B3)' }, { f: 'SUM(C2:C3)' }],
];

describe('Excel erzeugen', () => {
  it('erkennt Zahlenformate aus Überschrift und Inhalt', async () => {
    const ws = read(await createXlsx([{ name: 'T', rows: table }])).Sheets['T']!;
    expect(ws['B2']!.z).toBe('#,##0.00 "€"');
    expect(ws['B4']).toMatchObject({ f: 'SUM(B2:B3)', v: 4800.5 });
    expect(ws['C2']!.z).toBe('0.0%');
    expect(ws['D2']!.w).toBe('2026');
    expect(ws['E2']!.w).toBe('100234');
    expect(ws['F2']).toMatchObject({ t: 'n', v: 46053 });
    expect(ws['F2']!.w).toBe('31.01.2026');
  });

  it('macht aus großen Werten unter „%“ keine Prozent', async () => {
    const ws = read(await createXlsx([{ name: 'T', rows: [['Ort', 'MwSt %'], ['Köln', 19]] }])).Sheets['T']!;
    expect(String(ws['B2']!.z)).not.toContain('%');
  });

  it('fixiert die Kopfzeile unter einem Titel, filtert ohne Summenzeile und richtet den Druck ein', async () => {
    const bytes = await createXlsx([{ name: 'T', rows: [['Übersicht'], [], ...table] }]);
    const xml = await part(bytes, 'xl/worksheets/sheet1.xml');
    expect(xml).toContain('ySplit="3"');
    expect(xml).toContain('<autoFilter ref="A3:F5"/>');
    expect(xml).toContain('showGridLines="0"');
    expect(xml).toContain('orientation="landscape" fitToWidth="1"');
    expect(await part(bytes, 'xl/styles.xml')).toContain('Montserrat');
  });

  it('zeichnet Diagramme ohne die Summenzeile und neben bzw. unter den Daten', async () => {
    const bytes = await createXlsx([{ name: 'T', rows: table, charts: [{ type: 'column', values: ['umsatz'] }, { type: 'pie', category: 'Monat', values: ['Anteil'] }] }]);
    const chart = await part(bytes, 'xl/charts/chart1.xml');
    expect(chart).toContain('$B$2:$B$3');
    expect(await part(bytes, 'xl/charts/chart2.xml')).toContain('<c:pieChart>');
    expect(await part(bytes, 'xl/worksheets/sheet1.xml')).toContain('<drawing r:id="rIdDrawing"/>');
    expect(await part(bytes, 'xl/drawings/_rels/drawing1.xml.rels')).toContain('chart2.xml');
    expect(await part(bytes, '[Content_Types].xml')).toContain('/xl/charts/chart2.xml');
    const rows = [...(await part(bytes, 'xl/drawings/drawing1.xml')).matchAll(/<xdr:row>(\d+)</g)].map((m) => Number(m[1]));
    for (const r of rows) expect(r).toBeGreaterThan(table.length - 1);
  });

  it('nimmt ohne Angabe alle Zahlenspalten außer Jahr, Nummer und Datum', async () => {
    const chart = await part(await createXlsx([{ name: 'T', rows: table, charts: [{ type: 'line' }] }]), 'xl/charts/chart1.xml');
    expect(chart.match(/<c:ser>/g)).toHaveLength(2);
  });

  it('beschriftet ein Diagramm über Datumswerte mit dem Datum', async () => {
    const chart = await part(await createXlsx([{ name: 'T', rows: table, charts: [{ type: 'line', category: 'Datum', values: ['Umsatz'] }] }]), 'xl/charts/chart1.xml');
    expect(chart).toContain('<c:v>31.01.2026</c:v>');
  });

  it('nennt eine fehlende Spalte', async () => {
    await expect(createXlsx([{ name: 'T', rows: table, charts: [{ type: 'column', values: ['Gewinn'] }] }])).rejects.toThrow(/„Gewinn“ gibt es im Blatt „T“ nicht. Vorhanden: Monat/);
  });

  it('kommt mit leeren Blättern zurecht', async () => {
    const bytes = await createXlsx([]);
    expect(await part(bytes, 'xl/worksheets/sheet1.xml')).not.toContain('<cols');
    expect(read(bytes).SheetNames).toEqual(['Tabelle1']);
  });

  it('Kostenstellen sind Nummern, keine Beträge', async () => {
    const svc = createDocumentService();
    const b = await svc.create({ format: 'xlsx', sheets: [{ name: 'S', rows: [['Kostenstelle', 'Kosten'], [4100, 1983.4]] }] });
    expect((await svc.readTable!(b, 'x.xlsx')).rows[0]).toEqual({ Kostenstelle: '4100', Kosten: '1.983,40 €' });
  });
});
