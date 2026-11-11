/** Hilfen für A1-Zellbezüge. */

export function colToLetters(col: number): string {
  let s = '';
  let n = col;
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export function lettersToCol(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

export interface CellRef {
  row: number;
  col: number;
}

export function parseCell(ref: string): CellRef | null {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d+)$/.exec(ref.trim());
  if (!m) return null;
  return { col: lettersToCol(m[1]!), row: Number(m[2]) };
}

export function cellAddress(row: number, col: number): string {
  return `${colToLetters(col)}${row}`;
}

export interface ParsedRange {
  sheet?: string;
  start: CellRef;
  end: CellRef;
}

/** "Tabelle1!A1:C3", "'Mein Blatt'!B2", "A1:C3" */
export function parseAddress(address: string): ParsedRange | null {
  let sheet: string | undefined;
  let rest = address.trim();
  const bang = rest.lastIndexOf('!');
  if (bang >= 0) {
    sheet = rest.slice(0, bang).replace(/^'(.*)'$/, '$1').replace(/''/g, "'");
    rest = rest.slice(bang + 1);
  }
  const [a, b] = rest.split(':');
  const start = parseCell(a ?? '');
  if (!start) return null;
  const end = b ? parseCell(b) : start;
  if (!end) return null;
  return { sheet, start, end };
}

/** Bereich ab Startzelle mit gegebener Größe */
export function rangeFor(start: CellRef, rows: number, cols: number): string {
  const end = { row: start.row + rows - 1, col: start.col + cols - 1 };
  return rows === 1 && cols === 1 ? cellAddress(start.row, start.col) : `${cellAddress(start.row, start.col)}:${cellAddress(end.row, end.col)}`;
}

/** Blattname für Anzeige und Formeln: 'Mein Blatt'!A1 */
export function quoteSheet(name: string): string {
  return /^[A-Za-z0-9_À-ÿ]+$/.test(name) ? name : `'${name.replace(/'/g, "''")}'`;
}
