import * as XLSX from 'xlsx';

type Cell = string | number | boolean | null;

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

export function createXlsx(sheets: { name: string; rows: Cell[][] }[]): Uint8Array {
  const wb = XLSX.utils.book_new();
  const used = new Set<string>();
  const list = sheets.length ? sheets : [{ name: 'Tabelle1', rows: [] as Cell[][] }];
  list.forEach((s, i) => {
    // null → leere Zelle; Zahlen bleiben Zahlen
    const aoa = s.rows.map((r) => r.map((v) => (v === null || v === undefined ? undefined : v)));
    const ws = XLSX.utils.aoa_to_sheet(aoa as unknown[][]);
    const widths: number[] = [];
    for (const row of s.rows) {
      row.forEach((v, c) => {
        const len = v === null || v === undefined ? 0 : String(v).length;
        widths[c] = Math.max(widths[c] ?? 8, len + 2);
      });
    }
    ws['!cols'] = widths.map((w) => ({ wch: Math.min(60, w) }));
    XLSX.utils.book_append_sheet(wb, ws, safeSheetName(s.name, used, i));
  });
  const out = XLSX.write(wb, { type: 'array', bookType: 'xlsx', compression: true }) as ArrayBuffer;
  return new Uint8Array(out);
}
