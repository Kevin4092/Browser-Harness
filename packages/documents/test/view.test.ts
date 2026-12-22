import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import type { OfficeView, SheetView } from '@bh/agent-core';
import { createDocumentService } from '../src/index.js';
import { CellError, type CellValue, evaluate, Unsupported } from '../src/formula.js';
import { changedIndexes } from '../src/view-changes.js';

const docs = createDocumentService();
type Xlsx = Extract<OfficeView, { type: 'xlsx' }>;
type Pptx = Extract<OfficeView, { type: 'pptx' }>;

describe('Formelrechner', () => {
  const grid: Record<string, CellValue[][]> = { T: [['Köln', 10, 0.1], ['Bonn', 20, 0.2], ['Köln', 30, null], ['x', '5', true]], 'Blatt 2': [[7]] };
  const calc = (f: string, sheet = 'T') => evaluate(f, sheet, { get: (s, r, c) => grid[s]?.[r]?.[c] ?? null, size: (s) => (grid[s] ? { rows: grid[s]!.length, cols: 3 } : undefined) });
  it.each<[string, CellValue]>([
    ['1+2*3^2', 19], ['-2^2', 4], ['(1+2)*3', 9], ['50%*4', 2], ['"a"&"b"&1', 'ab1'], ['10/4', 2.5], ['2>1', true], ['"A"="a"', true],
    ['SUM(B1:B4)', 60], ['SUM(B:B)', 60], ['SUM(B1,B2;5)', 35], ['AVERAGE(B1:B3)', 20], ['MIN(B1:B3)+MAX(B1:B3)', 40], ['COUNT(A1:C4)', 5], ['COUNTA(A1:A4)', 4],
    ['SUMIF(A1:A4,"köln",B1:B4)', 40], ['COUNTIF(B1:B3,">=20")', 2], ['SUMIFS(B1:B3,A1:A3,"K*",B1:B3,">10")', 30], ['SUMPRODUCT(B1:B2,C1:C2)', 5],
    ['IF(B1>5,"ja","nein")', 'ja'], ['IF(FALSE,1/0,3)', 3], ['IFERROR(1/0,"–")', '–'], ['ROUND(1.005,2)', 1.01], ['ROUND(-2.5,0)', -3], ['MOD(-3,5)', 2],
    ['VLOOKUP("Bonn",A1:C3,2,FALSE)', 20], ['INDEX(B1:B3,MATCH("Bonn",A1:A3,0))', 20], ["'Blatt 2'!A1*2", 14], ['$B$1+B$2', 30], ['DATE(2026,2,1)', 46054], ['LEFT(A1,2)&RIGHT(A1)', 'Kön'],
  ])('%s', (f, want) => expect(calc(f)).toEqual(want));
  it('Fehlerwerte und Unbekanntes', () => {
    expect(calc('1/0')).toEqual(new CellError('#DIV/0!'));
    expect(calc('A1+1')).toEqual(new CellError('#VALUE!'));
    expect(calc('Fehlt!A1')).toEqual(new CellError('#REF!'));
    expect(() => calc('XYZ(1)')).toThrow(Unsupported);
    expect(() => calc('Umsatz*2')).toThrow(Unsupported);
    expect(() => calc('1+')).toThrow(Unsupported);
    expect(() => calc('constructor(1)')).toThrow(Unsupported);
  });
});

describe('changedIndexes', () => {
  it('Eingefügtes verschiebt den Rest nicht', () => {
    expect(changedIndexes(['a', 'b', 'b'], ['neu', 'a', 'b', 'b', 'b'])).toEqual([0, 4]);
  });
});

describe('Excel-Ansicht', () => {
  const make = () => docs.create({ format: 'xlsx', sheets: [{ name: 'Umsatz', rows: [['Ort', 'Betrag', 'Tag'], ['Köln', { v: 1200.5, z: '#,##0.00' }, { v: 46_380, z: 'dd.mm.yyyy' }], ['Bonn', 800, null], ['Summe', null, null]] }] });
  const cell = (s: SheetView, ref: string) => s.rows.find((r) => r.n === Number(ref.slice(1)))!.cells[ref.charCodeAt(0) - 65]!;

  it('zeigt Werte deutsch formatiert, rechnet Formeln nach und markiert Geändertes samt Folgen', async () => {
    const a = (await docs.editOffice!(await make(), 'xlsx', { cells: [{ cell: 'B4', value: '=SUM(B2:B3)' }, { cell: 'C4', value: '=XYZ(1)' }] })).bytes;
    const first = ((await docs.viewOffice!(a, 'xlsx')) as Xlsx).sheets[0]!;
    expect(cell(first, 'B2')).toMatchObject({ text: '1.200,50', numeric: true });
    expect(cell(first, 'C2').text).toBe('24.12.2026');
    expect(cell(first, 'B4')).toMatchObject({ text: '2000,5', formula: '=SUM(B2:B3)' });
    expect(cell(first, 'C4')).toMatchObject({ stale: true });
    expect(first.changed).toBe(0);

    const b = (await docs.editOffice!(a, 'xlsx', { cells: [{ cell: 'B3', value: 1000 }] })).bytes;
    const s = ((await docs.viewOffice!(b, 'xlsx', a)) as Xlsx).sheets[0]!;
    expect(cell(s, 'B4').text).toBe('2200,5');
    expect(s.rows.flatMap((r) => r.cells.flatMap((c, i) => (c?.changed ? [`${'ABCDEFGH'[i]}${r.n}`] : [])))).toEqual(['B3', 'B4']);
    expect(s.changed).toBe(2);
  });

  it('neue Zeilen und Spalten unter der Tabelle sieht die Ansicht ebenso wie das Lesen', async () => {
    const a = await docs.create({ format: 'xlsx', sheets: [{ name: 'T', rows: [['Netto'], [1], [2]] }] });
    const b = (await docs.editOffice!(a, 'xlsx', { cells: [{ cell: 'A4', value: '=SUM(A2:A3)' }, { cell: 'C6', value: 'Stand heute' }] })).bytes;
    const s = ((await docs.viewOffice!(b, 'xlsx', a)) as Xlsx).sheets[0]!;
    expect(cell(s, 'A4')).toMatchObject({ text: '3', changed: true });
    expect(cell(s, 'C6')).toMatchObject({ text: 'Stand heute', changed: true });
    const { text } = await docs.extract(b, 'x.xlsx');
    expect(text).toContain('Stand heute');
    expect(text).toContain('(=SUM(A2:A3), noch nicht berechnet)');
  });

  it('übernimmt Schrift, Füllung, Rahmen, Spaltenbreite und verbundene Zellen', async () => {
    const zip = await JSZip.loadAsync(await make());
    zip.file('xl/styles.xml', `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts><font/><font><b/><sz val="14"/><color rgb="FFFF0000"/></font></fonts><fills><fill/><fill/><fill><patternFill patternType="solid"><fgColor theme="4" tint="0.5"/></patternFill></fill></fills><borders><border/><border><bottom style="medium"><color indexed="12"/></bottom></border></borders><cellXfs><xf/><xf fontId="1" fillId="2" borderId="1"><alignment horizontal="center" wrapText="1"/></xf></cellXfs></styleSheet>`);
    const xml = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
    zip.file('xl/worksheets/sheet1.xml', xml.replace(/<c r="A1"[^>]*?(?=\s*t=|>)/, '<c r="A1" s="1"').replace('</sheetData>', '</sheetData><mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells>').replace(/<cols>.*?<\/cols>/s, '<cols><col min="1" max="1" width="20"/><col min="2" max="2" width="9" hidden="1"/></cols>'));
    const v = (await docs.viewOffice!(await zip.generateAsync({ type: 'uint8array' }), 'xlsx')) as Xlsx;
    const s = v.sheets[0]!;
    expect(v.styles[cell(s, 'A1').style!]).toMatchObject({ fontWeight: 700, fontSize: '14pt', color: '#ff0000', background: expect.stringMatching(/^#/), borderBottom: '2px solid #0000ff', textAlign: 'center', whiteSpace: 'pre-wrap' });
    expect(s.widths.slice(0, 3)).toEqual([145, 0, 80]);
    expect(s.merges).toEqual([{ row: 1, col: 0, rows: 1, cols: 2 }]);
  });
});

describe('PowerPoint-Ansicht', () => {
  const make = () => docs.create({ format: 'pptx', slides: [{ title: 'Umsatz', bullets: ['Köln wächst', 'Bonn stabil'], notes: 'Langsam sprechen' }, { title: 'Ausblick' }] });
  const words = (s: Pptx['slides'][number]['shapes'][number]) => s.text?.paragraphs.map((p) => p.runs.map((r) => r.text).join('')).join('|');

  it('Lage und Schrift kommen aus Layout und Master; Notizen und Aufzählung sind da', async () => {
    const v = (await docs.viewOffice!(await make(), 'pptx')) as Pptx;
    expect(v.slides).toHaveLength(2);
    const [title, body] = v.slides[0]!.shapes.filter((s) => s.text);
    expect(words(title!)).toBe('Umsatz');
    expect(words(body!)).toBe('Köln wächst|Bonn stabil');
    for (const s of [title!, body!]) {
      expect(s.w).toBeGreaterThan(300);
      expect(s.x + s.w).toBeLessThanOrEqual(v.width);
    }
    expect(body!.y).toBeGreaterThan(title!.y);
    expect(parseFloat(String(title!.text!.paragraphs[0]!.runs[0]!.style.fontSize))).toBeGreaterThan(parseFloat(String(body!.text!.paragraphs[0]!.runs[0]!.style.fontSize)));
    expect(body!.text!.paragraphs[0]!.bullet?.text).toBe('•');
    expect(v.slides[0]!.notes).toBe('Langsam sprechen');
  });

  it('markiert nur die geänderte Form', async () => {
    const a = await make();
    const b = (await docs.editOffice!(a, 'pptx', { replacements: [{ find: 'Ausblick', replace: 'Plan 2027' }] })).bytes;
    const v = (await docs.viewOffice!(b, 'pptx', a)) as Pptx;
    expect(v.slides.flatMap((s) => s.shapes.filter((x) => x.changed).map((x) => [s.n, words(x)]))).toEqual([[2, 'Plan 2027']]);
  });

  it('Formen, Gruppen, Farben, Linien, Tabellen und Diagramme', async () => {
    const zip = await JSZip.loadAsync(await make());
    const name = 'ppt/slides/slide2.xml';
    const xfrm = (x: number, y: number, w: number, h: number, extra = '', tag = 'a') => `<${tag}:xfrm ${extra}><a:off x="${x * 9525}" y="${y * 9525}"/><a:ext cx="${w * 9525}" cy="${h * 9525}"/></${tag}:xfrm>`;
    const nv = (id: number, tag = 'sp') => `<p:nv${tag === 'sp' ? 'Sp' : tag}Pr><p:cNvPr id="${id}" name="n"/><p:cNvPr id="0" name=""/><p:nvPr/></p:nv${tag === 'sp' ? 'Sp' : tag}Pr>`;
    const extra = `<p:sp>${nv(50)}<p:spPr>${xfrm(10, 20, 100, 50, 'rot="5400000"')}<a:prstGeom prst="ellipse"/><a:solidFill><a:srgbClr val="FF0000"><a:alpha val="50000"/></a:srgbClr></a:solidFill><a:ln w="19050"><a:solidFill><a:srgbClr val="00FF00"/></a:solidFill></a:ln></p:spPr></p:sp>
<p:grpSp>${nv(51, 'GrpSp')}<p:grpSpPr><a:xfrm><a:off x="952500" y="0"/><a:ext cx="1905000" cy="952500"/><a:chOff x="0" y="0"/><a:chExt cx="952500" cy="952500"/></a:xfrm></p:grpSpPr><p:sp>${nv(52)}<p:spPr>${xfrm(10, 10, 20, 20)}<a:solidFill><a:schemeClr val="accent1"/></a:solidFill></p:spPr></p:sp></p:grpSp>
<p:cxnSp>${nv(53, 'CxnSp')}<p:spPr>${xfrm(0, 0, 100, 0)}<a:prstGeom prst="line"/><a:ln w="9525"><a:solidFill><a:srgbClr val="0000FF"/></a:solidFill></a:ln></p:spPr></p:cxnSp>
<p:graphicFrame>${nv(54, 'GraphicFrame')}${xfrm(0, 100, 200, 60, '', 'p')}<a:graphic><a:graphicData uri="x/table"><a:tbl><a:tblPr/><a:tblGrid><a:gridCol w="952500"/><a:gridCol w="952500"/></a:tblGrid><a:tr h="285750"><a:tc gridSpan="2"><a:txBody><a:bodyPr/><a:p><a:r><a:t>Kopf</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc><a:tc hMerge="1"><a:txBody><a:bodyPr/><a:p/></a:txBody></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>
<p:graphicFrame>${nv(55, 'GraphicFrame')}${xfrm(0, 200, 200, 60, '', 'p')}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"/></a:graphic></p:graphicFrame></p:spTree>`;
    zip.file(name, (await zip.file(name)!.async('string')).replace('</p:spTree>', extra));
    const v = (await docs.viewOffice!(await zip.generateAsync({ type: 'uint8array' }), 'pptx')) as Pptx;
    const by = (id: string) => v.slides[1]!.shapes.find((s) => s.id === id)!;
    expect(by('50')).toMatchObject({ x: 10, y: 20, w: 100, h: 50, style: { transform: 'rotate(90deg)', background: '#ff000080', border: '2px solid #00ff00', borderRadius: '50%' } });
    expect(by('52')).toMatchObject({ x: 120, y: 10, w: 40, h: 20 });
    expect(by('53').line).toEqual({ color: '#0000ff', width: 1, flip: false });
    expect(by('54').table).toMatchObject({ widths: [100, 100], rows: [{ height: 30, cells: [{ colSpan: 2 }] }] });
    expect(by('55').label).toBe('Diagramm');
  });
});

describe('Word-Ansicht', () => {
  it('liefert die Absätze der vorigen Fassung', async () => {
    const a = await docs.create({ format: 'docx', markdown: '# Titel\n\nErster **Absatz**.' });
    expect(await docs.viewOffice!(a, 'docx')).toEqual({ type: 'docx' });
    expect(await docs.viewOffice!(a, 'docx', a)).toEqual({ type: 'docx', before: ['Titel', 'ErsterAbsatz.'] });
  });
});
