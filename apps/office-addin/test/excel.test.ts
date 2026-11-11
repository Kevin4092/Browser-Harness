import { describe, expect, it } from 'vitest';
import { createMockHost, MockExcel } from '../src/office/mock.js';
import { createHostTools } from '../src/tools/index.js';
import { preview, run } from './helpers.js';

function setup() {
  const host = createMockHost('excel');
  return { excel: host.excel as MockExcel, tools: createHostTools(host, 'Umsatz.xlsx') };
}

describe('Excel-Werkzeuge', () => {
  it('listet Blätter mit benutztem Bereich', async () => {
    const { tools } = setup();
    const r = await run(tools, 'ExcelSheets');
    expect(r.content).toContain('Umsatz (aktiv): A1:D4 (4 Zeilen, 4 Spalten)');
  });

  it('liest als Markdown-Tabelle mit Spalten und Zeilen, Formeln optional', async () => {
    const { tools } = setup();
    const r = await run(tools, 'ExcelRead', { sheet: 'Umsatz', range: 'A1:D3' });
    expect(r.content).toContain('|  | A | B | C | D |');
    expect(r.content).toContain('| 1 | Monat | Region Nord | Region Süd | Gesamt |');
    expect(r.content).toContain('| 2 | Januar | 12400 | 9800 | 22200 |');
    expect(r.content).not.toContain('=SUM');
    const f = await run(tools, 'ExcelRead', { range: 'D2:D3', formulas: true });
    expect(f.content).toContain('22200 [=SUM(B2:C2)]');
  });

  it('schreibt Werte und Formeln ab der Startzelle', async () => {
    const { tools, excel } = setup();
    const r = await run(tools, 'ExcelWrite', { range: 'A5', values: [['April', 14000, 12000, '=SUM(B5:C5)']] });
    expect(r.isError).toBeFalsy();
    expect(r.content).toContain('4 Zellen geschrieben');
    expect(excel.cell('Umsatz', 'A5')).toBe('April');
    expect(excel.cell('Umsatz', 'D5')).toBe('=SUM(B5:C5)');
    const back = await run(tools, 'ExcelRead', { range: 'D5' });
    expect(back.content).toContain('26000');
  });

  it('lehnt falsche Bereichsgrößen und falsche Blätter ab', async () => {
    const { tools } = setup();
    expect((await run(tools, 'ExcelWrite', { range: 'A1:B1', values: [[1, 2, 3]] })).isError).toBe(true);
    expect((await run(tools, 'ExcelWrite', { range: 'A1', values: [] })).isError).toBe(true);
    const r = await run(tools, 'ExcelWrite', { sheet: 'Gibtsnicht', range: 'A1', values: [[1]] });
    expect(r.isError).toBe(true);
    expect(r.content).toContain('Gibtsnicht');
  });

  it('zeigt vor dem Schreiben alt und neu', async () => {
    const { tools, excel } = setup();
    const p = (await preview(tools, 'ExcelWrite', { range: 'B2', values: [[99999]] }))!;
    expect(p.type).toBe('diff');
    if (p.type === 'diff') {
      expect(p.path).toBe('aktives Blatt!B2');
      expect(p.before).toContain('12400');
      expect(p.after).toContain('99999');
    }
    expect(excel.cell('Umsatz', 'B2')).toBe(12400);
  });

  it('legt Blätter an, formatiert und erstellt Diagramme', async () => {
    const { tools, excel } = setup();
    expect((await run(tools, 'ExcelAddSheet', { name: 'Auswertung' })).isError).toBeFalsy();
    expect((await run(tools, 'ExcelAddSheet', { name: 'Auswertung' })).isError).toBe(true);
    await run(tools, 'ExcelFormat', { sheet: 'Umsatz', range: 'B2:D4', number_format: '#,##0.00 €', autofit: true });
    await run(tools, 'ExcelFormat', { range: 'A1:D1', bold: true });
    await run(tools, 'ExcelFormat', { range: 'A1:D4', as_table: true, has_headers: true });
    expect(excel.formats.length).toBe(3);
    expect(excel.formats[0]!.opts).toMatchObject({ numberFormat: '#,##0.00 €', autofit: true });
    await run(tools, 'ExcelChart', { range: 'A1:C4', type: 'line', title: 'Umsatz' });
    expect(excel.charts).toEqual([{ sheet: 'Umsatz', address: 'A1:C4', kind: 'line', title: 'Umsatz' }]);
    expect((await run(tools, 'ExcelFormat', { range: 'A1' })).isError).toBe(true);
  });

  it('liest die Auswahl', async () => {
    const { tools, excel } = setup();
    expect((await run(tools, 'ExcelSelection')).content).toMatch(/nichts markiert/);
    excel.selected = { sheet: 'Umsatz', address: 'A1:B2' };
    const r = await run(tools, 'ExcelSelection');
    expect(r.content).toContain('Auswahl: Umsatz!A1:B2');
    expect(r.content).toContain('Region Nord');
  });
});
