/** Tabellen (Excel, ODS, CSV) als Datensätze lesen, z. B. für Serienbriefe. */
import type { DataTable } from '@bh/agent-core';
import { decodeText, extname } from '@bh/fs';
import * as XLSX from 'xlsx';
import { SPREADSHEET_EXT } from './detect.js';

const pad = (n: number, len = 2) => String(n).padStart(len, '0');

/** Wert so, wie er in einem deutschen Brief stehen soll: 24.12.2026, 1.234,50 € */
export function display(cell: XLSX.CellObject | undefined): string {
  if (!cell || cell.t === 'z' || cell.v === undefined || cell.v === null) return '';
  if (cell.t === 'b') return cell.v ? 'ja' : 'nein';
  if (cell.t === 'e') return '';
  if (cell.t !== 'n') return String(cell.w ?? cell.v).trim();
  const fmt = String(cell.z ?? 'General');
  if (XLSX.SSF.is_date(fmt)) {
    const d = XLSX.SSF.parse_date_code(cell.v as number);
    const time = d.H || d.M || d.S ? `${pad(d.H)}:${pad(d.M)}` : '';
    // Reine Uhrzeit hat kein Datum (Tag 0)
    if ((cell.v as number) < 1) return time || '00:00';
    return `${pad(d.d)}.${pad(d.m)}.${pad(d.y, 4)}${time ? ` ${time}` : ''}`;
  }
  // SheetJS formatiert englisch: Punkt und Komma zwischen Ziffern tauschen
  return String(cell.w ?? cell.v).trim().replace(/(?<=\d)[.,](?=\d)/g, (c) => (c === ',' ? '.' : ','));
}

export function readTable(bytes: Uint8Array, path: string, sheet?: string): DataTable {
  const ext = extname(path);
  if (!SPREADSHEET_EXT.has(ext)) throw new Error(`„${path}“ ist keine Tabelle (möglich: ${[...SPREADSHEET_EXT].join(', ')}).`);
  const csv = ext === 'csv' || ext === 'tsv';
  // CSV: Werte bleiben Text, damit führende Nullen (Postleitzahlen) nicht verschwinden
  const wb = csv ? XLSX.read(decodeText(bytes), { type: 'string', raw: true }) : XLSX.read(bytes, { type: 'array', cellNF: true, sheetStubs: true });
  const name = sheet && !csv ? wb.SheetNames.find((n) => n.toLowerCase() === sheet.toLowerCase()) : wb.SheetNames[0];
  if (!name) throw new Error(`Tabellenblatt „${sheet}“ gibt es nicht. Vorhanden: ${wb.SheetNames.join(', ')}.`);
  const ws = wb.Sheets[name]!;
  const range = ws['!ref'] ? XLSX.utils.decode_range(ws['!ref']) : null;
  const warnings: string[] = [];
  const errors: string[] = [];
  const open: string[] = [];
  const grid: string[][] = [];
  for (let r = range?.s.r ?? 0; range && r <= range.e.r; r++) {
    const row: string[] = [];
    for (let c = range.s.c; c <= range.e.c; c++) {
      const ref = XLSX.utils.encode_cell({ r, c });
      const cell = ws[ref] as XLSX.CellObject | undefined;
      if (cell?.t === 'e') errors.push(ref);
      if (cell?.t === 'z' && cell.f) open.push(ref);
      row.push(display(cell));
    }
    if (row.some(Boolean)) grid.push(row);
  }
  const [head, ...body] = grid;
  if (!head || !body.length) throw new Error(`„${path}“ enthält keine Datensätze (erwartet: erste Zeile Überschriften, darunter Daten).`);
  const double = head.filter((h, i) => h && head.indexOf(h) !== i);
  if (double.length) warnings.push(`Spalte „${double[0]}“ kommt mehrfach vor; es zählt die erste.`);
  if (errors.length) warnings.push(`Zellen mit Fehlerwert bleiben leer: ${errors.slice(0, 5).join(', ')}${errors.length > 5 ? ' …' : ''}.`);
  if (open.length) warnings.push(`Formeln ohne gespeichertes Ergebnis bleiben leer: ${open.slice(0, 5).join(', ')}${open.length > 5 ? ' …' : ''}. Die Datei einmal in Excel öffnen und speichern.`);
  const rows = body.map((row) => {
    const rec: Record<string, string> = {};
    head.forEach((h, i) => {
      if (h && !Object.hasOwn(rec, h)) rec[h] = row[i]!;
    });
    return rec;
  });
  return { ...(csv ? {} : { sheet: name }), headers: [...new Set(head.filter(Boolean))], rows, warnings };
}
