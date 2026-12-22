import type { SheetCell } from '@bh/agent-core';
import * as XLSX from 'xlsx';
import { CellError, type CellValue, evaluate, Unsupported } from './formula.js';

type Cell = SheetCell;

/** Formatierte Zahl als fertige Zelle; Breite nach der angezeigten Länge */
const isFormatted = (v: Cell | undefined): v is { v: number; z: string } => typeof v === 'object' && v !== null && 'v' in v;
const isFormula = (v: Cell | undefined): v is { f: string } => typeof v === 'object' && v !== null && 'f' in v;

function safeSheetName(name: string, used: Set<string>, index: number): string {
  let n = (name || `Tabelle${index + 1}`).replace(/[\\/?*[\]:]/g, '_').trim().slice(0, 31) || `Tabelle${index + 1}`;
  let k = 2;
  const base = n;
  while (used.has(n.toLowerCase())) {
    const suffix = ` (${k++})`;
    n = base.slice(0, 31 - suffix.length) + suffix;
  }
  used.add(n.toLowerCase());
  return n;
}

/** Ergebnis gleich mitschreiben: Vorschau, Editor und andere Programme zeigen es dann ohne Neuberechnung. undefined = Excel rechnet beim Öffnen. */
function calculator(sheets: { rows: Cell[][] }[], names: string[]): (sheet: string, row: number, col: number) => CellValue | undefined {
  const rows = new Map(sheets.map((s, i) => [names[i]!.toLowerCase(), s.rows]));
  const memo = new Map<string, CellValue>();
  const running = new Set<string>();
  const get = (sheet: string, row: number, col: number): CellValue => {
    const v = rows.get(sheet.toLowerCase())?.[row]?.[col];
    if (v === null || v === undefined) return null;
    if (typeof v !== 'object') return v;
    if ('v' in v) return v.v;
    const key = `${sheet.toLowerCase()}!${row},${col}`;
    if (memo.has(key)) return memo.get(key)!;
    if (running.has(key)) throw new Unsupported('Zirkelbezug');
    running.add(key);
    try {
      const out = evaluate(v.f, sheet, { get, size: (s) => { const r = rows.get(s.toLowerCase()); return r && { rows: r.length, cols: r.reduce((n, x) => Math.max(n, x.length), 0) }; } });
      memo.set(key, out);
      return out;
    } finally {
      running.delete(key);
    }
  };
  return (sheet, row, col) => {
    try {
      return get(sheet, row, col);
    } catch (e) {
      if (e instanceof Unsupported || e instanceof RangeError) return undefined;
      throw e;
    }
  };
}

const ERROR_CODE: Record<string, number> = { '#NULL!': 0, '#DIV/0!': 7, '#VALUE!': 15, '#REF!': 23, '#NAME?': 29, '#NUM!': 36, '#N/A': 42 };

function formulaCell(f: string, v: CellValue | undefined): XLSX.CellObject {
  if (v instanceof CellError) return { t: 'e', v: ERROR_CODE[v.code] ?? 15, f };
  if (typeof v === 'string') return { t: 's', v, f };
  if (typeof v === 'boolean') return { t: 'b', v, f };
  return v === undefined ? ({ t: 'z', f } as XLSX.CellObject) : { t: 'n', v: v ?? 0, f };
}

export function createXlsx(sheets: { name: string; rows: Cell[][] }[]): Uint8Array {
  const wb = XLSX.utils.book_new();
  const used = new Set<string>();
  const list = sheets.length ? sheets : [{ name: 'Tabelle1', rows: [] as Cell[][] }];
  const names = list.map((s, i) => safeSheetName(s.name, used, i));
  const result = calculator(list, names);
  list.forEach((s, i) => {
    // null → leere Zelle; Zahlen bleiben Zahlen
    const aoa = s.rows.map((r, y) => r.map((v, x) => (v === null || v === undefined ? undefined : isFormula(v) ? formulaCell(v.f, result(names[i]!, y, x)) : isFormatted(v) ? { t: 'n', v: v.v, z: v.z } : v)));
    const ws = XLSX.utils.aoa_to_sheet(aoa as unknown[][]);
    const widths: number[] = [];
    for (const row of s.rows) {
      row.forEach((v, c) => {
        const len = v === null || v === undefined ? 0 : isFormatted(v) || isFormula(v) ? 10 : String(v).length;
        widths[c] = Math.max(widths[c] ?? 8, len + 2);
      });
    }
    ws['!cols'] = widths.map((w) => ({ wch: Math.min(60, w) }));
    XLSX.utils.book_append_sheet(wb, ws, names[i]!);
  });
  const out = XLSX.write(wb, { type: 'array', bookType: 'xlsx', compression: true }) as ArrayBuffer;
  return new Uint8Array(out);
}
