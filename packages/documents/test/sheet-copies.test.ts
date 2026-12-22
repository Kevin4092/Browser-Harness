import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { createDocumentService } from '../src/index.js';

const docs = createDocumentService();
const sheets = ['Eins', 'Zwei', 'Drei'].map((name) => ({ name, rows: [['Kategorie', 'Betrag'], ['Fahrt', 12.5]] }));
const active = async (b: Uint8Array) => /activeTab="(\d+)"/.exec(await (await JSZip.loadAsync(b)).file('xl/workbook.xml')!.async('string'))?.[1];

describe('Excel Blatt für Blatt in PDF', () => {
  it('stellt je Kopie ein sichtbares Blatt nach vorn', async () => {
    const book = await docs.create({ format: 'xlsx', sheets });
    expect(await Promise.all((await docs.sheetCopies!(book)).map(active))).toEqual(['0', '1', '2']);
    const zip = await JSZip.loadAsync(book);
    const file = 'xl/workbook.xml';
    zip.file(file, (await zip.file(file)!.async('string')).replace('name="Zwei"', 'name="Zwei" state="hidden"').replace('<sheets>', '<bookViews><workbookView xWindow="0" firstSheet="1" activeTab="2"/></bookViews><sheets>'));
    expect(await Promise.all((await docs.sheetCopies!(await zip.generateAsync({ type: 'uint8array' }))).map(active))).toEqual(['0', '2']);
  });

  it('lässt einzelne Blätter und Unlesbares unverändert', async () => {
    const one = await docs.create({ format: 'xlsx', sheets: sheets.slice(0, 1) });
    expect(await docs.sheetCopies!(one)).toEqual([one]);
    const junk = new Uint8Array([1, 2, 3]);
    expect(await docs.sheetCopies!(junk)).toEqual([junk]);
  });

  it('erkennt Diagramme und zeigt Beträge ganz oder mit zwei Stellen', async () => {
    const chart = (values: number[]) => docs.create({ format: 'pptx', slides: [{ title: 'A' }, { title: 'B', chart: { type: 'column', categories: ['Q1', 'Q2'], series: [{ name: 'U', values }], unit: '€' } }] });
    const code = async (b: Uint8Array) => /<c:formatCode>([^<]*)/.exec(await (await JSZip.loadAsync(b)).file(/charts\/chart/)[0]!.async('string'))![1];
    const broken = await chart([1240, 980.5]);
    expect(await docs.hasCharts!(broken)).toBe(true);
    expect(await docs.hasCharts!(await docs.create({ format: 'pptx', slides: [{ title: 'A' }] }))).toBe(false);
    expect(await code(broken)).toContain('#,##0.00');
    expect(await code(await chart([1240, 980]))).not.toContain('.0');
  });
});
