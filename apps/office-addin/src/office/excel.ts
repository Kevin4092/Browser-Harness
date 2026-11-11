/// <reference types="office-js" />
import { cellAddress, parseAddress, rangeFor } from './a1.js';
import type { CellValue, ChartKind, ExcelApi, ExcelFormatOptions, RangeData, SheetInfo } from './host.js';

const CHART_TYPES: Record<ChartKind, string> = {
  column: 'ColumnClustered',
  bar: 'BarClustered',
  line: 'Line',
  pie: 'Pie',
  area: 'Area',
  scatter: 'XYScatter',
};

/** "Blatt 1!A1:B2" → { sheet, address } */
function splitFullAddress(full: string): { sheet: string; address: string } {
  const i = full.lastIndexOf('!');
  const sheet = full.slice(0, i).replace(/^'(.*)'$/, '$1').replace(/''/g, "'");
  return { sheet, address: full.slice(i + 1) };
}

const MAX_READ_ROWS = 1000;

export class OfficeExcel implements ExcelApi {
  async sheets(): Promise<SheetInfo[]> {
    return Excel.run(async (ctx) => {
      const sheets = ctx.workbook.worksheets;
      sheets.load('items/name');
      const active = ctx.workbook.worksheets.getActiveWorksheet();
      active.load('name');
      await ctx.sync();
      const ranges = sheets.items.map((ws) => {
        const r = ws.getUsedRangeOrNullObject(true);
        r.load('address,rowCount,columnCount');
        return r;
      });
      await ctx.sync();
      return sheets.items.map((ws, i) => {
        const r = ranges[i]!;
        return {
          name: ws.name,
          usedRange: r.isNullObject ? null : splitFullAddress(r.address).address,
          rows: r.isNullObject ? 0 : r.rowCount,
          cols: r.isNullObject ? 0 : r.columnCount,
          active: ws.name === active.name,
        };
      });
    });
  }

  async read(opts: { sheet?: string; address?: string; formulas?: boolean }): Promise<RangeData | null> {
    return Excel.run(async (ctx) => {
      const ws = opts.sheet ? ctx.workbook.worksheets.getItem(opts.sheet) : ctx.workbook.worksheets.getActiveWorksheet();
      let range: Excel.Range;
      if (opts.address) range = ws.getRange(opts.address);
      else {
        const used = ws.getUsedRangeOrNullObject(true);
        used.load('rowCount');
        await ctx.sync();
        if (used.isNullObject) return null;
        range = used.rowCount > MAX_READ_ROWS ? used.getRow(0).getResizedRange(MAX_READ_ROWS - 1, 0) : used;
      }
      range.load('address,values,rowIndex,columnIndex' + (opts.formulas ? ',formulas' : ''));
      await ctx.sync();
      const { sheet, address } = splitFullAddress(range.address);
      return {
        sheet,
        address,
        startRow: range.rowIndex + 1,
        startCol: range.columnIndex + 1,
        values: range.values as CellValue[][],
        ...(opts.formulas ? { formulas: range.formulas as CellValue[][] } : {}),
      };
    });
  }

  async write(sheet: string | undefined, address: string, values: CellValue[][]): Promise<void> {
    await Excel.run(async (ctx) => {
      const ws = sheet ? ctx.workbook.worksheets.getItem(sheet) : ctx.workbook.worksheets.getActiveWorksheet();
      // null würde "unverändert" bedeuten → leere Zelle
      ws.getRange(address).formulas = values.map((r) => r.map((v) => (v === null ? '' : v)));
      await ctx.sync();
    });
  }

  async addSheet(name: string): Promise<void> {
    await Excel.run(async (ctx) => {
      ctx.workbook.worksheets.add(name).activate();
      await ctx.sync();
    });
  }

  async format(sheet: string | undefined, address: string, opts: ExcelFormatOptions): Promise<void> {
    await Excel.run(async (ctx) => {
      const ws = sheet ? ctx.workbook.worksheets.getItem(sheet) : ctx.workbook.worksheets.getActiveWorksheet();
      const range = ws.getRange(address);
      range.load('rowCount,columnCount');
      await ctx.sync();
      if (opts.numberFormat !== undefined) range.numberFormat = Array.from({ length: range.rowCount }, () => Array(range.columnCount).fill(opts.numberFormat));
      if (opts.bold !== undefined) range.format.font.bold = opts.bold;
      if (opts.asTable) {
        const t = ws.tables.add(range, opts.hasHeaders !== false);
        if (opts.tableName) t.name = opts.tableName.replace(/[^A-Za-z0-9_]/g, '_');
      }
      if (opts.autofit) range.format.autofitColumns();
      await ctx.sync();
    });
  }

  async addChart(sheet: string | undefined, address: string, opts: { kind: ChartKind; title?: string }): Promise<void> {
    await Excel.run(async (ctx) => {
      const ws = sheet ? ctx.workbook.worksheets.getItem(sheet) : ctx.workbook.worksheets.getActiveWorksheet();
      const chart = ws.charts.add(CHART_TYPES[opts.kind] as Excel.ChartType, ws.getRange(address), 'Auto' as Excel.ChartSeriesBy);
      if (opts.title) chart.title.text = opts.title;
      const a = parseAddress(address);
      if (a) {
        // Rechts neben den Daten platzieren, damit nichts verdeckt wird
        const topLeft = cellAddress(a.start.row, a.end.col + 2);
        const bottomRight = cellAddress(a.start.row + 15, a.end.col + 9);
        chart.setPosition(topLeft, bottomRight);
      }
      await ctx.sync();
    });
  }

  async selection(): Promise<RangeData | null> {
    return Excel.run(async (ctx) => {
      const r = ctx.workbook.getSelectedRange();
      r.load('address,values,rowIndex,columnIndex');
      await ctx.sync();
      const { sheet, address } = splitFullAddress(r.address);
      return { sheet, address, startRow: r.rowIndex + 1, startCol: r.columnIndex + 1, values: r.values as CellValue[][] };
    });
  }
}

export { rangeFor };
