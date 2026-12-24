/**
 * Zeilen und Spalten in Excel-Dateien einfügen und löschen. Anders als beim bloßen Verschieben wächst alles mit, was
 * dazugehört: Formeln, Summen am Rand, Filter, Zebrastreifen, Zahlenformate und die Bereiche der Diagramme.
 */
import type { OfficeEditResult, OfficeEditSpec } from '@bh/agent-core';
import JSZip from 'jszip';
import { byTag, childEls, type El, firstChild, parse, R, recalcOnOpen, resolvePath, S, serialize, short } from './edit-office.js';
import { CellError, type CellValue, evaluate, Unsupported } from './formula.js';
import { TOTAL } from './table-word.js';
import { colLetter } from './util.js';

const C = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const XDR = 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing';
const LAST = { row: 1_048_575, col: 16_383 };

type Axis = 'row' | 'col';
/** n > 0: n Zeilen/Spalten vor at einfügen; n < 0: ab at löschen. grow: Bereiche, die direkt davor enden (oder dahinter beginnen), nehmen das Neue auf */
interface Shift {
  sheet: string;
  axis: Axis;
  at: number;
  n: number;
  grow?: 'before' | 'after';
}

const colNumber = (s: string) => [...s.toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
const REF = /"(?:[^"]|"")*"|(\[[^\]]*\][^!'"(),;]*!|'\[(?:[^']|'')*'!)\$?[A-Za-z]{0,3}\$?\d*(?::\$?[A-Za-z]{0,3}\$?\d*)?|((?:'(?:[^']|'')+'|[\p{L}_][\p{L}\p{N}_.]*)!)?(?<![\p{L}\p{N}_.$])(\$?[A-Za-z]{1,3}\$?\d+(?::\$?[A-Za-z]{1,3}\$?\d+)?|\$?[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}|\$?\d+:\$?\d+)(?![\p{L}\p{N}_(.!])/gu;

interface End {
  col?: number;
  row?: number;
  fixCol: boolean;
  fixRow: boolean;
}
const readEnd = (s: string): End => {
  const m = /^(\$?)([A-Za-z]*)(\$?)(\d*)$/.exec(s)!;
  // Bei „$5“ (ganze Zeile) landet das $ im ersten Fach
  return { fixCol: !!m[1] && !!m[2], fixRow: !!m[3] || (!!m[1] && !m[2]), col: m[2] ? colNumber(m[2]) : undefined, row: m[4] ? Number(m[4]) - 1 : undefined };
};
const writeEnd = (e: End) => `${e.col === undefined ? '' : `${e.fixCol ? '$' : ''}${colLetter(e.col)}`}${e.row === undefined ? '' : `${e.fixRow ? '$' : ''}${e.row + 1}`}`;

/** Bezug verschieben; null = alles Bezogene ist weg */
function moveRef(ref: string, s: Shift, self?: number): string | null {
  const parts = ref.split(':').map(readEnd);
  const [a, b] = [parts[0]!, parts[1] ?? parts[0]!];
  const [from, to] = [a[s.axis], b[s.axis]];
  if (from === undefined || to === undefined) return ref;
  let [x, y] = from <= to ? [from, to] : [to, from];
  const multi = parts.length > 1 && y > x;
  if (s.n > 0) {
    if (s.grow === 'after' && multi && x === s.at) y += s.n;
    // Laufende Summen (SUM($B$2:B5) in Zeile 5) enden absichtlich bei der eigenen Zeile
    else if (s.grow === 'before' && multi && y === s.at - 1 && !(self !== undefined && self >= x && self <= y)) y += s.n;
    else {
      if (x >= s.at) x += s.n;
      if (y >= s.at) y += s.n;
    }
  } else {
    const end = s.at - s.n;
    if (x >= s.at && y < end) return null;
    x = x >= end ? x + s.n : Math.min(x, s.at);
    y = y >= end ? y + s.n : y >= s.at ? s.at - 1 : y;
  }
  x = Math.min(x, LAST[s.axis]);
  y = Math.min(y, LAST[s.axis]);
  const [p, q] = from <= to ? [x, y] : [y, x];
  return parts.length === 1 ? writeEnd({ ...a, [s.axis]: p }) : `${writeEnd({ ...a, [s.axis]: p })}:${writeEnd({ ...b, [s.axis]: q })}`;
}

const sheetOf = (prefix: string) => prefix.slice(0, -1).replace(/^'|'$/g, '').replace(/''/g, "'");

/** Alle Bezüge einer Formel auf das geänderte Blatt nachziehen */
export function shiftFormula(f: string, own: string, s: Shift, self?: number): string {
  return f.replace(REF, (all, external: string | undefined, prefix: string | undefined, ref: string | undefined) => {
    if (external || !ref || (prefix ? sheetOf(prefix) : own).toLowerCase() !== s.sheet.toLowerCase()) return all;
    return `${prefix ?? ''}${moveRef(ref, s, self) ?? '#REF!'}`;
  });
}

/** Formel wie beim Ausfüllen nach unten bzw. rechts übertragen */
export function copyFormula(f: string, rows: number, cols: number): string {
  return f.replace(REF, (all, external: string | undefined, prefix: string | undefined, ref: string | undefined) => {
    if (external || !ref) return all;
    const out = ref.split(':').map((p) => {
      const e = readEnd(p);
      if (e.row !== undefined && !e.fixRow) e.row += rows;
      if (e.col !== undefined && !e.fixCol) e.col += cols;
      return (e.row ?? 0) < 0 || (e.col ?? 0) < 0 ? null : writeEnd(e);
    });
    return out.includes(null) ? '#REF!' : `${prefix ?? ''}${out.join(':')}`;
  });
}

const shiftList = (list: string, s: Shift) => list.split(/\s+/).map((r) => moveRef(r, s)).filter(Boolean).join(' ');

interface Sheet {
  name: string;
  path: string;
  doc: Document;
  data: El;
}
type Cell = NonNullable<OfficeEditSpec['cells']>[number]['value'];

export class Book {
  sheets: Sheet[] = [];
  private shared: string[] = [];
  private constructor(readonly zip: JSZip, readonly wb: Document, readonly rels: Document) {}

  static async open(bytes: Uint8Array): Promise<Book> {
    const zip = await JSZip.loadAsync(bytes);
    const [wbXml, relXml, sharedXml] = await Promise.all(['xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/sharedStrings.xml'].map((f) => zip.file(f)?.async('string')));
    if (!wbXml || !relXml) throw new Error('Das ist keine gültige Excel-Datei (xl/workbook.xml fehlt).');
    const book = new Book(zip, parse(wbXml), parse(relXml));
    if (sharedXml) book.shared = byTag(parse(sharedXml), S, 'si').map((si) => byTag(si, S, 't').filter((t) => (t.parentNode as El).localName !== 'rPh').map((t) => t.textContent ?? '').join(''));
    const target = new Map(childEls(book.rels.documentElement as El).map((r) => [r.getAttribute('Id'), r.getAttribute('Target') ?? '']));
    for (const el of byTag(book.wb, S, 'sheet')) {
      const path = resolvePath('xl/workbook.xml', target.get(el.getAttributeNS(R, 'id')) ?? '');
      const xml = await zip.file(path)?.async('string');
      const doc = xml ? parse(xml) : undefined;
      const data = doc && byTag(doc, S, 'sheetData')[0];
      if (doc && data) book.sheets.push({ name: el.getAttribute('name') ?? '', path, doc, data });
    }
    book.sheets.forEach(expandShared);
    return book;
  }

  row(s: Sheet, r: number): El | undefined {
    return childEls(s.data).find((x) => Number(x.getAttribute('r')) === r + 1);
  }

  text(c: El | undefined): CellValue {
    if (!c) return null;
    const t = c.getAttribute('t');
    const v = firstChild(c, S, 'v')?.textContent ?? '';
    if (t === 's') return this.shared[Number(v)] ?? '';
    if (t === 'inlineStr') return byTag(c, S, 't').map((x) => x.textContent ?? '').join('');
    if (t === 'str') return v;
    if (t === 'b') return v === '1';
    if (t === 'e') return new CellError(v);
    return v === '' ? null : Number(v);
  }

  /** Teile, auf die das Blatt verweist (Zeichnungen, Tabellen, Kommentare) */
  async parts(path: string): Promise<{ type: string; path: string }[]> {
    const file = path.replace(/([^/]+)$/, '_rels/$1.rels');
    const xml = await this.zip.file(file)?.async('string');
    return xml ? childEls(parse(xml).documentElement as El).filter((r) => r.getAttribute('TargetMode') !== 'External').map((r) => ({ type: (r.getAttribute('Type') ?? '').split('/').pop()!, path: resolvePath(path, r.getAttribute('Target') ?? '') })) : [];
  }

  async edit(path: string, change: (doc: Document) => void) {
    const xml = await this.zip.file(path)?.async('string');
    if (!xml) return;
    const doc = parse(xml);
    change(doc);
    this.zip.file(path, serialize(doc));
  }
}

export const at = (c: El) => readEnd((c.getAttribute('r') ?? 'A1').toUpperCase()) as { row: number; col: number } & End;
const cellAt = (row: El | undefined, col: number) => row && childEls(row).find((c) => c.localName === 'c' && at(c).col === col);
export const formula = (c: El | undefined) => (c ? firstChild(c, S, 'f')?.textContent || undefined : undefined);

/** Geteilte Formeln ausschreiben, damit jede für sich verschoben werden kann */
function expandShared(s: Sheet) {
  const masters = new Map<string, { f: string; row: number; col: number }>();
  for (const f of byTag(s.doc, S, 'f')) {
    if (f.getAttribute('t') !== 'shared') continue;
    const c = f.parentNode as El;
    const si = f.getAttribute('si') ?? '';
    if (f.textContent) masters.set(si, { f: f.textContent, ...at(c) });
    const m = masters.get(si);
    if (m && !f.textContent) f.appendChild(s.doc.createTextNode(copyFormula(m.f, at(c).row - m.row, at(c).col - m.col)));
    for (const a of ['t', 'si', 'ref']) f.removeAttribute(a);
  }
}

function setCell(s: Sheet, c: El, value: Cell) {
  for (const k of childEls(c)) if (['f', 'v', 'is'].includes(k.localName!)) c.removeChild(k);
  c.removeAttribute('t');
  const add = (parent: El, name: string, text?: string) => {
    const el = s.doc.createElementNS(S, c.prefix ? `${c.prefix}:${name}` : name) as El;
    if (text !== undefined) el.appendChild(s.doc.createTextNode(text));
    if (text !== undefined && /^\s|\s$/.test(text)) el.setAttribute('xml:space', 'preserve');
    return parent.appendChild(el) as El;
  };
  if (value === null || value === undefined || value === '') return;
  if (typeof value === 'string' && /^=./.test(value)) add(c, 'f', value.slice(1));
  else if (typeof value === 'number') add(c, 'v', String(value));
  else if (typeof value === 'boolean') {
    c.setAttribute('t', 'b');
    add(c, 'v', value ? '1' : '0');
  } else {
    c.setAttribute('t', 'inlineStr');
    add(add(c, 'is'), 't', String(value));
  }
}

function putCell(s: Sheet, row: El, col: number, like?: El): El {
  const known = cellAt(row, col);
  if (known) return known;
  const c = s.doc.createElementNS(S, row.prefix ? `${row.prefix}:c` : 'c') as El;
  c.setAttribute('r', `${colLetter(col)}${row.getAttribute('r')}`);
  const style = like?.getAttribute('s');
  if (style) c.setAttribute('s', style);
  row.insertBefore(c, childEls(row).find((x) => x.localName === 'c' && at(x).col > col) ?? null);
  return c;
}

/** Zahlen als Text („12.000“, „19 %“) sollen Zahlen werden, sonst rechnen die Summen nicht mit */
function typed(v: Cell): Cell {
  if (typeof v !== 'string') return v;
  const t = v.trim().replace(/\s*(€|EUR)$/i, '');
  if (/^-?(?:[1-9]\d{0,2}(?:\.\d{3})+|[1-9]\d*|0)(?:,\d+)?$/.test(t)) return Number(t.replace(/\./g, '').replace(',', '.'));
  if (/^-?(?:0|[1-9]\d*)\.\d+$/.test(t)) return Number(t);
  const p = /^(-?\d+(?:[.,]\d+)?)\s*%$/.exec(t);
  return p ? Number(p[1]!.replace(',', '.')) / 100 : v;
}

// ───────────────────────── Verschieben ─────────────────────────

/** Alle Bezüge in der ganzen Mappe nachziehen und Zellen umsetzen; die neuen Zeilen bzw. Spalten sind danach leer */
async function shift(book: Book, sheet: Sheet, s: Shift): Promise<void> {
  const parts = await book.parts(sheet.path);
  if (parts.some((p) => p.type === 'pivotTable')) throw new Error(`Auf dem Blatt „${sheet.name}“ liegt eine Pivot-Tabelle. Füge dort nichts ein; ändere stattdessen die Quelldaten.`);
  for (const other of book.sheets) {
    for (const name of ['f', 'formula', 'formula1', 'formula2']) for (const f of byTag(other.doc, S, name)) {
      const c = f.parentNode as El;
      if (f.textContent) f.textContent = shiftFormula(f.textContent, other.name, s, other === sheet && c.localName === 'c' ? at(c)[s.axis] : undefined);
    }
    for (const f of byTag(other.doc, 'http://schemas.microsoft.com/office/excel/2006/main', 'f')) if (f.textContent) f.textContent = shiftFormula(f.textContent, other.name, s);
  }
  for (const n of byTag(book.wb, S, 'definedName')) if (n.textContent) n.textContent = shiftFormula(n.textContent, '', s);

  const end = s.at - s.n;
  for (const row of childEls(sheet.data)) {
    const r = Number(row.getAttribute('r')) - 1;
    if (s.axis === 'row') {
      if (r < s.at) continue;
      if (s.n < 0 && r < end) {
        sheet.data.removeChild(row);
        continue;
      }
      row.setAttribute('r', String(r + s.n + 1));
      for (const c of childEls(row)) if (c.localName === 'c') c.setAttribute('r', `${colLetter(at(c).col)}${r + s.n + 1}`);
    } else {
      row.removeAttribute('spans');
      for (const c of childEls(row)) {
        if (c.localName !== 'c' || at(c).col < s.at) continue;
        if (s.n < 0 && at(c).col < end) row.removeChild(c);
        else c.setAttribute('r', `${colLetter(at(c).col + s.n)}${r + 1}`);
      }
    }
  }
  for (const d of byTag(sheet.doc, S, 'dimension')) d.parentNode?.removeChild(d);
  // Bereiche an Elementen: Filter, verbundene Zellen, bedingte Formate, Prüfregeln, Links, Matrixformeln
  for (const el of Array.from(sheet.doc.getElementsByTagName('*') as unknown as ArrayLike<El>)) {
    const inData = ['c', 'row', 'v', 'is', 't'].includes(el.localName!);
    if (inData || ['selection', 'pane', 'sheetView'].includes(el.localName!)) continue;
    for (const a of ['ref', 'sqref']) {
      const v = el.getAttribute(a);
      if (!v) continue;
      const next = shiftList(v, s);
      const lone = el.localName === 'mergeCell' && next && new Set(next.split(':')).size === 1;
      if (next && !lone) el.setAttribute(a, next);
      else el.parentNode?.removeChild(el);
    }
    if (el.localName === 'sqref' && el.textContent) el.textContent = shiftList(el.textContent, s);
  }
  for (const m of byTag(sheet.doc, S, 'mergeCells')) if (!childEls(m).length) m.parentNode?.removeChild(m);
  if (s.axis === 'col') shiftWidths(sheet, s);

  for (const p of parts) {
    if (p.type === 'table') await book.edit(p.path, (doc) => shiftTable(doc, s));
    else if (p.type === 'comments' || p.type === 'threadedComment') await book.edit(p.path, (doc) => {
      for (const el of Array.from(doc.getElementsByTagName('*') as unknown as ArrayLike<El>)) {
        const ref = el.getAttribute('ref');
        const next = ref && moveRef(ref, s);
        if (next) el.setAttribute('ref', next);
        else if (ref) el.parentNode?.removeChild(el);
      }
    });
    else if (p.type === 'vmlDrawing') {
      const xml = await book.zip.file(p.path)?.async('string');
      const tag = s.axis === 'row' ? 'Row' : 'Column';
      if (xml) book.zip.file(p.path, xml.replace(new RegExp(`(<x:${tag}>)(\\d+)(?=</x:${tag}>)`, 'g'), (_, a: string, v: string) => a + (Number(v) >= s.at ? Math.max(s.at, Number(v) + s.n) : v)));
    } else if (p.type === 'drawing') await book.edit(p.path, (doc) => {
      for (const e of byTag(doc, XDR, s.axis)) {
        const v = Number(e.textContent);
        if (v >= s.at) e.textContent = String(Math.max(s.at, v + s.n));
      }
    });
  }
}

function shiftWidths(sheet: Sheet, s: Shift) {
  const cols = byTag(sheet.doc, S, 'cols')[0];
  if (!cols) return;
  for (const c of childEls(cols)) {
    let [min, max] = [Number(c.getAttribute('min')) - 1, Number(c.getAttribute('max')) - 1];
    if (max < s.at) continue;
    if (s.n > 0 && min < s.at) {
      const rest = c.cloneNode(true) as El;
      c.setAttribute('max', String(s.at));
      rest.setAttribute('min', String(s.at + s.n + 1));
      rest.setAttribute('max', String(Math.min(max + s.n, LAST.col) + 1));
      cols.insertBefore(rest, c.nextSibling);
      continue;
    }
    const end = s.at - s.n;
    if (s.n > 0) [min, max] = [min + s.n, Math.min(max + s.n, LAST.col)];
    else [min, max] = [min >= end ? min + s.n : Math.min(min, s.at), max >= end ? max + s.n : s.at - 1];
    if (max < min) cols.removeChild(c);
    else {
      c.setAttribute('min', String(min + 1));
      c.setAttribute('max', String(max + 1));
    }
  }
  if (!childEls(cols).length) cols.parentNode?.removeChild(cols);
}

/** Als Tabelle formatierter Bereich: Umfang und Spaltenliste */
function shiftTable(doc: Document, s: Shift) {
  const root = doc.documentElement as El;
  const before = (root.getAttribute('ref') ?? '').split(':').map(readEnd);
  for (const el of [root, ...byTag(root, S, 'autoFilter')]) {
    const next = moveRef(el.getAttribute('ref') ?? '', s);
    if (next) el.setAttribute('ref', next);
  }
  if (s.axis !== 'col' || before.length < 2) return;
  const list = byTag(root, S, 'tableColumns')[0]!;
  const cols = childEls(list);
  const width = (root.getAttribute('ref') ?? '').split(':').map(readEnd).reduce((_, e, i, a) => (i ? e.col! - a[0]!.col! + 1 : 0), 0);
  const k = s.at - before[0]!.col!;
  if (s.n < 0) cols.slice(Math.max(0, k), Math.max(0, k) + cols.length - width).forEach((c) => list.removeChild(c));
  else {
    for (let i = cols.length; i < width; i++) {
      const c = doc.createElementNS(S, list.prefix ? `${list.prefix}:tableColumn` : 'tableColumn') as El;
      c.setAttribute('id', String(Math.max(...childEls(list).map((x) => Number(x.getAttribute('id')) || 0)) + 1));
      c.setAttribute('name', `Spalte${i + 1}`);
      c.setAttribute('bh', '1');
      list.insertBefore(c, cols[k] ?? null);
    }
  }
  list.setAttribute('count', String(width));
}

// ───────────────────────── Diagramme ─────────────────────────

const chartRef = (f: string) => {
  const m = /^((?:'(?:[^']|'')+'|[^'!]+)!)(.+)$/.exec(f.trim());
  if (!m) return null;
  const ends = m[2]!.split(':').map(readEnd);
  return { prefix: m[1]!, sheet: sheetOf(m[1]!), a: ends[0]!, b: ends[1] ?? ends[0]! };
};

/** Füllfarbe einer Reihe oder eines Stücks */
const colorOf = (el: El) => {
  const pr = firstChild(el, C, 'spPr');
  return pr && childEls(byTag(pr, A, 'solidFill')[0] ?? pr).find((c) => ['schemeClr', 'srgbClr'].includes(c.localName!))?.getAttribute('val');
};

/** Gibt dem kopierten Element die Themenfarbe, die sich von den vorhandenen am deutlichsten abhebt */
function recolor(el: El, others: El[], palette: string[]) {
  const old = colorOf(el);
  if (!old || palette.length < 6) return;
  const hex = (v: string) => (/^accent[1-6]$/.test(v) ? palette[Number(v[6]) - 1]! : v);
  const rgb = (v: string) => [0, 2, 4].map((i) => parseInt(hex(v).slice(i, i + 2), 16) || 0);
  const used = others.map(colorOf).filter((v): v is string => !!v).map(rgb);
  const far = palette.map((v) => Math.min(...used.map((u) => rgb(v).reduce((s, x, i) => s + (x - u[i]!) ** 2, 0))));
  const best = far.indexOf(Math.max(...far));
  for (const c of [...byTag(el, A, 'srgbClr'), ...byTag(el, A, 'schemeClr')]) if (c.getAttribute('val') === old) c.setAttribute('val', c.localName === 'schemeClr' ? `accent${best + 1}` : palette[best]!);
}

async function themePalette(book: Book): Promise<string[]> {
  const xml = await book.zip.file(/^xl\/theme\/theme\d*\.xml$/)[0]?.async('string');
  return xml ? [...xml.matchAll(/<a:accent[1-6]>\s*<a:(?:srgbClr val|sysClr[^>]*lastClr)="([0-9A-Fa-f]{6})"/g)].map((m) => m[1]!) : [];
}

/** Bereiche der Diagramme nachziehen; liegt je Zeile (Spalte) eine Datenreihe, bekommt die neue eine eigene */
async function shiftCharts(book: Book, s: Shift, line?: number): Promise<string[]> {
  const notes: string[] = [];
  const palette = await themePalette(book);
  for (const path of Object.keys(book.zip.files).filter((n) => /^xl\/charts\/chart[^/]*\.xml$/.test(n))) {
    await book.edit(path, (doc) => {
      if (!byTag(doc, C, 'f').some((f) => chartRef(f.textContent ?? '')?.sheet.toLowerCase() === s.sheet.toLowerCase())) return;
      const all = byTag(doc, C, 'ser');
      const val = (ser: El) => byTag(ser, C, 'f').filter((f) => ['val', 'yVal'].includes((f.parentNode!.parentNode as El).localName!)).map((f) => chartRef(f.textContent ?? ''))[0];
      const lines = all.map((ser) => { const r = val(ser); return r && r.a[s.axis] !== undefined && r.a[s.axis] === r.b[s.axis] ? r.a[s.axis]! : -1; });
      let touched = false;
      all.forEach((ser) => {
        const r = val(ser);
        const f = byTag(ser, C, 'f');
        const moved = f.map((x) => shiftFormula(x.textContent ?? '', '', s));
        const gone = r && r.sheet.toLowerCase() === s.sheet.toLowerCase() && moveRef(`${writeEnd(r.a)}:${writeEnd(r.b)}`, s) === null;
        if (gone) {
          if (all.length > 1) ser.parentNode!.removeChild(ser);
          touched = true;
          return;
        }
        const size = (x: ReturnType<typeof chartRef>) => (x ? x.b[s.axis]! - x.a[s.axis]! + 1 : 0);
        const next = moved[f.findIndex((x) => ['val', 'yVal'].includes((x.parentNode!.parentNode as El).localName!))];
        const grown = r && next ? size(chartRef(next)) - size(r) : 0;
        f.forEach((x, i) => (x.textContent = moved[i]!));
        if (grown && r) {
          touched = true;
          movePoints(ser, s.at - r.a[s.axis]!, grown, size(r), palette);
        }
      });
      // Neue Datenreihe neben einer vorhandenen
      const by = line === undefined ? -1 : lines.findIndex((l) => l === line);
      if (by >= 0 && s.n > 0 && all.length > 1) {
        const old = all[by]!;
        for (let k = 0; k < s.n; k++) {
          const ser = old.cloneNode(true) as El;
          for (const f of byTag(ser, C, 'f')) {
            const r = chartRef(f.textContent ?? '');
            const now = moveRef(writeEnd({ ...readEnd('A1'), [s.axis]: line! }), s);
            const from = now ? readEnd(now)[s.axis]! : line!;
            if (r && r.a[s.axis] === from && r.b[s.axis] === from) for (const e of [r.a, r.b]) e[s.axis] = s.at + k;
            if (r) f.textContent = r.prefix + (r.a === r.b ? writeEnd(r.a) : `${writeEnd(r.a)}:${writeEnd(r.b)}`);
          }
          recolor(ser, byTag(doc, C, 'ser'), palette);
          for (const ext of byTag(ser, C, 'extLst')) ext.parentNode?.removeChild(ext);
          old.parentNode!.insertBefore(ser, s.at > line! ? old.nextSibling : old);
        }
        touched = true;
      }
      byTag(doc, C, 'ser').forEach((ser, i) => {
        for (const n of ['idx', 'order']) firstChild(ser, C, n)?.setAttribute('val', String(i));
      });
      if (touched) {
        const title = byTag(doc, C, 'title')[0];
        const name = title && byTag(title, A, 't').map((t) => t.textContent).join('');
        notes.push(`Das Diagramm${name ? ` „${name}“` : ''} ist angepasst.`);
      }
    });
  }
  return notes;
}

/** Farben und Beschriftungen einzelner Punkte: im Kreis hinten anhängen, sonst mit ihrem Punkt mitgehen */
function movePoints(ser: El, k: number, grown: number, size: number, palette: string[]) {
  const round = /^(pie|doughnut|ofPie)/.test((ser.parentNode as El).localName!);
  for (const name of ['dPt', 'dLbl']) {
    const points = byTag(ser, C, name);
    const idx = (p: El) => firstChild(p, C, 'idx')!;
    if (grown < 0) for (const p of points) {
      const i = Number(idx(p).getAttribute('val'));
      if (round ? i >= size + grown : i >= k && i < k - grown) p.parentNode!.removeChild(p);
      else if (!round && i >= k) idx(p).setAttribute('val', String(i + grown));
    }
    else if (!round) for (const p of points) {
      const i = Number(idx(p).getAttribute('val'));
      if (i >= k) idx(p).setAttribute('val', String(i + grown));
    }
    else if (points.length === size) for (let i = size; i < size + grown; i++) {
      const p = points.at(-1)!.cloneNode(true) as El;
      idx(p).setAttribute('val', String(i));
      if (name === 'dPt') recolor(p, byTag(ser, C, 'dPt'), palette);
      points.at(-1)!.parentNode!.insertBefore(p, byTag(ser, C, name).at(-1)!.nextSibling);
    }
  }
}

/** Ergebnisse aller Formeln neu ausrechnen und die in Diagrammen gespeicherten Werte auffrischen */
export async function recalculate(book: Book): Promise<Map<string, CellValue>> {
  const cells = new Map<string, { c: El; f?: string }>();
  const size = new Map<string, { rows: number; cols: number }>();
  for (const s of book.sheets) {
    const d = { rows: 0, cols: 0 };
    for (const c of byTag(s.data, S, 'c')) {
      const p = at(c);
      cells.set(`${s.name.toLowerCase()}!${p.row},${p.col}`, { c, f: formula(c) });
      d.rows = Math.max(d.rows, p.row + 1);
      d.cols = Math.max(d.cols, p.col + 1);
    }
    size.set(s.name.toLowerCase(), d);
  }
  const memo = new Map<string, CellValue>();
  const running = new Set<string>();
  const get = (sheet: string, row: number, col: number): CellValue => {
    const key = `${sheet.toLowerCase()}!${row},${col}`;
    if (memo.has(key)) return memo.get(key)!;
    const e = cells.get(key);
    if (!e) return null;
    let v: CellValue = book.text(e.c);
    if (e.f) {
      if (running.has(key)) throw new Unsupported('Zirkelbezug');
      running.add(key);
      try {
        v = evaluate(e.f, sheet, { get, size: (n) => size.get(n.toLowerCase()) });
      } finally {
        running.delete(key);
      }
    }
    memo.set(key, v);
    return v;
  };
  for (const s of book.sheets) for (const c of byTag(s.data, S, 'c')) {
    const f = firstChild(c, S, 'f');
    if (!f?.textContent) continue;
    let v: CellValue;
    try {
      v = get(s.name, at(c).row, at(c).col);
    } catch (e) {
      if (!(e instanceof Unsupported) && !(e instanceof RangeError)) throw e;
      continue; // Excel rechnet beim Öffnen
    }
    for (const x of childEls(c)) if (x.localName === 'v') c.removeChild(x);
    c.removeAttribute('t');
    if (v === null) continue;
    const el = s.doc.createElementNS(S, c.prefix ? `${c.prefix}:v` : 'v') as El;
    el.appendChild(s.doc.createTextNode(v instanceof CellError ? v.code : typeof v === 'boolean' ? (v ? '1' : '0') : String(v)));
    if (typeof v !== 'number') c.setAttribute('t', v instanceof CellError ? 'e' : typeof v === 'boolean' ? 'b' : 'str');
    c.insertBefore(el, f.nextSibling);
  }
  const safe = (sheet: string, r: number, c: number): CellValue => {
    try {
      return get(sheet, r, c);
    } catch {
      return null;
    }
  };
  for (const path of Object.keys(book.zip.files).filter((n) => /^xl\/charts\/chart[^/]*\.xml$/.test(n))) await book.edit(path, (doc) => {
    for (const f of byTag(doc, C, 'f')) {
      const r = chartRef(f.textContent ?? '');
      const cache = childEls(f.parentNode as El).find((x) => /^(str|num)Cache$/.test(x.localName!));
      if (!r || !cache || !size.has(r.sheet.toLowerCase()) || [r.a.row, r.a.col, r.b.row, r.b.col].includes(undefined)) continue;
      const values: CellValue[] = [];
      for (let y = r.a.row!; y <= r.b.row!; y++) for (let x = r.a.col!; x <= r.b.col!; x++) values.push(safe(r.sheet, y, x));
      const num = cache.localName === 'numCache';
      const old = byTag(cache, C, 'pt').map((p) => byTag(p, C, 'v')[0]?.textContent);
      // Datumswerte stehen im Textspeicher schon formatiert; ohne neue Punkte bleibt er, wie er ist
      if (!num && old.length === values.length && values.some((v) => typeof v === 'number')) continue;
      for (const x of childEls(cache)) if (['ptCount', 'pt'].includes(x.localName!)) cache.removeChild(x);
      const add = (parent: El, name: string) => parent.appendChild(doc.createElementNS(C, `${cache.prefix ? `${cache.prefix}:` : ''}${name}`)) as El;
      add(cache, 'ptCount').setAttribute('val', String(values.length));
      values.forEach((v, i) => {
        if (v === null || v instanceof CellError || (num && typeof v !== 'number')) return;
        const pt = add(cache, 'pt');
        pt.setAttribute('idx', String(i));
        add(pt, 'v').appendChild(doc.createTextNode(String(v)));
      });
    }
  });
  return memo;
}

// ───────────────────────── Aufträge ─────────────────────────

const norm = (v: CellValue | undefined) => (v === null || v === undefined || v instanceof CellError ? '' : String(v)).trim().toLowerCase();

/** Rechteck der Tabelle um eine Zeile: Kopf, Daten, Summen */
class Table {
  head = -1;
  from = 0;
  to = 0;
  last = 0;
  constructor(readonly book: Book, readonly sheet: Sheet, readonly row: number) {
    const filled = (r: number) => { const el = book.row(sheet, r); return el ? childEls(el).filter((c) => c.localName === 'c' && (formula(c) || norm(book.text(c)))) : []; };
    let top = row;
    while (top > 0 && filled(top - 1).length > 1) top--;
    this.last = row;
    while (filled(this.last + 1).length) this.last++;
    // Kopf: letzte reine Textzeile, bevor Zahlen oder Formeln kommen
    const texts = (r: number) => filled(r).length > 1 && filled(r).every((c) => !formula(c) && typeof book.text(c) === 'string');
    for (let r = top; r < this.last && texts(r); r++) {
      this.head = r;
      if (!texts(r + 1)) break;
      if (r === top && !filled(r + 1).some((c) => formula(c) || typeof book.text(c) === 'number')) { const deeper = Array.from({ length: Math.min(4, this.last - r) }, (_, i) => r + 2 + i).some((x) => x <= this.last && !texts(x)); if (!deeper) break; else if (this.sameStyle(r + 1, r + 2)) break; }
    }
    const cols = [this.head >= 0 ? this.head : row, row].flatMap((r) => filled(r).map((c) => at(c).col));
    this.from = Math.min(...cols);
    this.to = Math.max(...cols);
  }
  sameStyle(a: number, b: number): boolean {
    const st = (r: number) => cellAt(this.book.row(this.sheet, r), this.from)?.getAttribute('s') ?? '';
    return st(a) === st(b);
  }
  cell(r: number, c: number) { return cellAt(this.book.row(this.sheet, r), c); }
  value(r: number, c: number) { return this.book.text(this.cell(r, c)); }
  isTotal(r: number): boolean {
    if (r <= this.head) return false;
    for (let c = this.from; c <= this.to; c++) {
      const f = formula(this.cell(r, c));
      const down = f && /^\s*(?:SUM|SUBTOTAL|AVERAGE)\(/i.test(f) && [...f.matchAll(/\$?[A-Z]{1,3}\$?(\d+):\$?[A-Z]{1,3}\$?(\d+)/gi)].some((m) => Number(m[2]) > Number(m[1]) && Number(m[2]) <= r);
      if (down) return true;
      const v = this.value(r, c);
      if (typeof v === 'string' && v && c <= this.from + 1 && TOTAL.test(v) && r > this.head + 1) return /^\s*(zwischen)?(summe|gesamt|total|insgesamt)/i.test(v);
    }
    return false;
  }
  isData(r: number) { return r > this.head && r <= this.last && !this.isTotal(r); }
  get data() { return Array.from({ length: Math.max(0, this.last - this.head) }, (_, i) => this.head + 1 + i).filter((r) => this.isData(r)); }
  headers() { return Array.from({ length: this.to - this.from + 1 }, (_, i) => String(this.head < 0 ? '' : (this.value(this.head, this.from + i) ?? ''))); }
}

/** Alte Zellen, die an einer gelöschten Stelle hingen */
function broken(book: Book): string[] {
  return book.sheets.flatMap((s) => byTag(s.data, S, 'f').filter((f) => /#REF!/.test(f.textContent ?? '')).map((f) => `${s.name}!${(f.parentNode as El).getAttribute('r')}`));
}

export async function editXlsxGrid(bytes: Uint8Array, spec: OfficeEditSpec): Promise<OfficeEditResult & { grid: string }> {
  const book = await Book.open(bytes);
  const changes: OfficeEditResult['changes'] = [];
  const warnings = new Set<string>();
  const applied: Shift[] = [];
  const known = new Set(broken(book));
  const names = book.sheets.map((s) => s.name).join(', ');
  let shown: { sheet: Sheet; row: number } | undefined;

  const sheets = (name?: string) => {
    if (!name) return book.sheets;
    const s = book.sheets.find((x) => x.name.toLowerCase() === name.trim().toLowerCase());
    if (!s) throw new Error(`Tabellenblatt „${name}“ gibt es nicht. Vorhanden: ${names}.`);
    return [s];
  };
  const moved = (sheet: Sheet, axis: Axis, i: number) => applied.filter((s) => s.sheet === sheet.name && s.axis === axis).reduce((x, s) => (x >= s.at ? x + s.n : x), i);
  const single = (list: Sheet[], what: string) => {
    if (list.length > 1) throw new Error(`Die Mappe hat mehrere Blätter (${names}). Nenne für ${what} das Blatt mit sheet.`);
    return list[0]!;
  };
  /** Zeile nach Nummer oder nach einem Text darin */
  const findRow = (key: string | number, name?: string): { sheet: Sheet; row: number } => {
    const list = sheets(name);
    const asNumber = typeof key === 'number' || /^\d+$/.test(key.trim());
    if (asNumber) {
      const num = Number(key);
      // Eine als Text übergebene Zahl wie "4801" oder "2026" kann eine Rechnungs-/Artikelnummer sein,
      // wenn es gar keine so hohe Zeile gibt – dann normal als Zellinhalt suchen.
      if (typeof key === 'number' || list.some((s) => !!book.row(s, moved(s, 'row', num - 1)))) {
        const sheet = single(list, `Zeile ${key}`);
        const row = moved(sheet, 'row', num - 1);
        if (typeof key === 'number' || book.row(sheet, row)) return { sheet, row };
      }
    }
    const q = String(key).trim().toLowerCase();
    for (const test of [(v: string) => v === q, ...(q.length > 1 ? [(v: string) => v.startsWith(q)] : []), ...(q.length > 2 ? [(v: string) => v.includes(q)] : [])]) {
      const hits = list.flatMap((sheet) => childEls(sheet.data).flatMap((r) => { const i = childEls(r).findIndex((c) => c.localName === 'c' && test(norm(book.text(c)))); return i < 0 ? [] : [{ sheet, row: Number(r.getAttribute('r')) - 1, col: i }]; }));
      if (!hits.length) continue;
      const left = Math.min(...hits.map((h) => h.col));
      const best = hits.filter((h) => h.col === left);
      if (best.length > 1) throw new Error(`„${key}“ steht in mehreren Zeilen (${best.slice(0, 8).map((h) => `${h.sheet.name} ${h.row + 1}`).join(', ')}). Nimm die Zeilennummer${new Set(best.map((h) => h.sheet)).size > 1 ? ' und sheet' : ''}.`);
      return best[0]!;
    }
    throw new Error(`Eine Zeile mit „${key}“ gibt es nicht${name ? ` auf dem Blatt „${name}“` : ''}. Lies die Datei und nimm Text oder Nummer einer vorhandenen Zeile.`);
  };
  /** Die Tabelle, um die es geht, wenn nur eine Spalte genannt ist */
  const findColumn = (key: string | undefined, name?: string): { t: Table; col: number } => {
    const list = sheets(name);
    const q = key?.trim().toLowerCase();
    const tables = list.flatMap((sheet) => {
      const out: Table[] = [];
      for (const r of childEls(sheet.data)) {
        const n = Number(r.getAttribute('r')) - 1;
        if (childEls(r).filter((c) => norm(book.text(c)) || formula(c)).length < 2 || (out.length && n <= out.at(-1)!.last)) continue;
        const t = new Table(book, sheet, n);
        if (t.head >= 0 && t.last > t.head) out.push(t);
      }
      return out;
    });
    const letter = key && /^[A-Z]{1,2}$/.test(key.trim()) ? colNumber(key.trim()) : -1;
    // „H“ meint die Spalte H, nicht eine Überschrift, in der ein h vorkommt; kurze Angaben müssen am Anfang stehen
    const tests = q ? [(v: string) => v === q, ...(letter >= 0 ? [] : [(v: string) => v.startsWith(q), ...(q.length > 2 ? [(v: string) => v.includes(q)] : [])])] : [];
    for (const test of tests) {
      const hits = tables.flatMap((t) => t.headers().flatMap((h, i) => (test(h.trim().toLowerCase()) ? [{ t, col: t.from + i }] : [])));
      if (hits.length === 1) return hits[0]!;
      if (hits.length > 1) throw new Error(`Die Spalte „${key}“ gibt es mehrfach (${hits.map((h) => `${h.t.sheet.name} ${colLetter(h.col)}${h.t.head + 1}`).join(', ')}). Nimm den Spaltenbuchstaben${new Set(hits.map((h) => h.t.sheet)).size > 1 ? ' und sheet' : ''}.`);
    }
    const t = tables.length > 1 && new Set(tables.map((x) => x.sheet)).size > 1 ? undefined : tables.sort((a, b) => b.last - b.head - (a.last - a.head))[0];
    if (!t) throw new Error(tables.length ? `Die Mappe hat mehrere Blätter (${names}). Nenne das Blatt mit sheet.` : 'Auf dem Blatt gibt es keine Tabelle mit Überschriften.');
    if (letter >= 0) return { t, col: moved(t.sheet, 'col', letter) };
    if (q) throw new Error(`Die Spalte „${key}“ gibt es nicht. Vorhanden: ${tables.map((x) => x.headers().filter(Boolean).join(', ')).join(' / ')}.`);
    return { t, col: t.to };
  };
  const apply = async (sheet: Sheet, s: Shift, line?: number) => {
    await shift(book, sheet, s);
    for (const n of await shiftCharts(book, s, line)) warnings.add(n);
    applied.push(s);
  };
  const lineText = (t: Table, r: number) => Array.from({ length: t.to - t.from + 1 }, (_, i) => t.cell(r, t.from + i)).map((c) => (formula(c) ? `=${formula(c)}` : norm(book.text(c)) ? String(book.text(c)) : '')).join(' | ');

  for (const d of spec.remove ?? []) {
    if (d.row !== undefined) {
      const { sheet, row } = findRow(d.row, d.sheet);
      const t = new Table(book, sheet, row);
      if (row <= t.head) throw new Error(`Zeile ${row + 1} ist die Kopfzeile der Tabelle.`);
      changes.push({ where: `${sheet.name}, Zeile ${row + 1} gelöscht`, before: lineText(t, row), after: '' });
      const zebra = stripes(t);
      await apply(sheet, { sheet: sheet.name, axis: 'row', at: row, n: -1 });
      zebra?.();
      shown = { sheet, row: Math.min(row, t.last - 1) };
    } else if (d.column !== undefined) {
      const { t, col } = findColumn(d.column, d.sheet);
      changes.push({ where: `${t.sheet.name}, Spalte ${colLetter(col)} gelöscht`, before: String(t.value(t.head, col) ?? ''), after: '' });
      await apply(t.sheet, { sheet: t.sheet.name, axis: 'col', at: col, n: -1 });
      shown = { sheet: t.sheet, row: t.head };
    }
  }

  for (const add of spec.insertRows ?? []) {
    if (!Array.isArray(add.values) || !add.values.length) throw new Error('insert_rows braucht values: die Werte der neuen Zeile von links nach rechts, z. B. ["Drucker", 12000, 11000].');
    let t: Table;
    let row: number;
    if (add.after !== undefined || add.before !== undefined) {
      const f = findRow((add.after ?? add.before)!, add.sheet);
      t = new Table(book, f.sheet, f.row);
      if (t.to < t.from) throw new Error(`Zeile ${f.row + 1} ist leer oder gehört zu keiner Tabelle. Nenne eine vorhandene Zeilennummer oder einen Text aus der Tabelle.`);
      row = add.after !== undefined ? f.row + 1 : f.row;
    } else {
      t = findColumn(undefined, add.sheet).t;
      row = (t.data.at(-1) ?? t.head) + 1;
    }
    if (row <= t.head) throw new Error('Über der Kopfzeile lässt sich keine Datenzeile einfügen.');
    // „Nach der letzten Zeile“ meint bei Tabellen mit Summe: vor der Summe, außer sie ist ausdrücklich genannt
    const pattern = [row - 1, row, ...t.data].find((r) => t.isData(r));
    const zebra = stripes(t);
    const like = pattern === undefined ? undefined : t.book.row(t.sheet, pattern);
    const width = t.to - t.from + 1;
    const columns = Array.from({ length: width }, (_, i) => t.from + i);
    const derived = columns.filter((c) => like && rowFormula(formula(cellAt(like, c)), pattern!));
    const own = columns.filter((c) => !derived.includes(c));
    let targets = columns;
    if (add.values.length > width) throw new Error(`Die Tabelle hat ${width} Spalten (${t.headers().join(', ')}), values hat ${add.values.length} Werte.`);
    if (add.values.length < width && add.values.length === own.length) targets = own;
    const s: Shift = { sheet: t.sheet.name, axis: 'row', at: row, n: 1, ...(t.isData(row - 1) ? { grow: 'before' as const } : row - 1 === t.head && t.data.length ? { grow: 'after' as const } : {}) };
    const src = like && { row: like, at: pattern! >= row ? pattern! + 1 : pattern! };
    // Formeln in add.values gelten bereits für die neue Zeile und dürfen nicht durch deren eigenes Einfügen (s) verschoben werden
    const priorShifts = [...applied];
    await apply(t.sheet, s, pattern);
    const el = t.sheet.doc.createElementNS(S, t.sheet.data.prefix ? `${t.sheet.data.prefix}:row` : 'row') as El;
    if (src) for (const a of Array.from(src.row.attributes)) if (!['r', 'spans', 'hidden'].includes(a.name)) el.setAttribute(a.name, a.value);
    el.setAttribute('r', String(row + 1));
    t.sheet.data.insertBefore(el, childEls(t.sheet.data).find((r) => Number(r.getAttribute('r')) > row + 1) ?? null);
    if (src) for (const c of childEls(src.row)) if (c.localName === 'c') putCell(t.sheet, el, at(c).col, c);
    // Ausdrücklich übergebene Formeln (z. B. =SUM(E2:E4) in einer neuen Summenzeile) nicht durch Zeilenformeln überschreiben
    const explicitFormulas = new Set<number>();
    targets.forEach((c, i) => {
      if (i >= add.values.length) return;
      const raw = add.values[i];
      if (typeof raw === 'string' && raw.trim().startsWith('=')) explicitFormulas.add(c);
    });
    const copiedDerived: number[] = [];
    targets.forEach((c, i) => {
      if ((derived.includes(c) && !explicitFormulas.has(c)) || i >= add.values.length) return;
      let v = typed(add.values[i]!);
      if (typeof v === 'string' && v.startsWith('=')) for (const x of priorShifts) v = `=${shiftFormula(v.slice(1), t.sheet.name, x)}`;
      setCell(t.sheet, putCell(t.sheet, el, c, src && cellAt(src.row, c)), v);
    });
    for (const c of derived) {
      if (explicitFormulas.has(c)) continue;
      setCell(t.sheet, putCell(t.sheet, el, c), `=${copyFormula(formula(cellAt(src!.row, c))!, row - src!.at, 0)}`);
      copiedDerived.push(c);
    }
    if (copiedDerived.length) warnings.add(`Berechnete Spalten (${copiedDerived.map((c) => String(t.value(t.head, c) || colLetter(c))).join(', ')}) haben auch in der neuen Zeile ihre Formel.`);
    zebra?.();
    changes.push({ where: `${t.sheet.name}, Zeile ${row + 1} eingefügt`, before: '', after: lineText(t, row) });
    shown = { sheet: t.sheet, row };
  }

  for (const add of spec.insertColumns ?? []) {
    if (!add.title && !add.values?.length && !add.formula) throw new Error('insert_columns braucht title und dazu formula oder values.');
    const key = add.after ?? add.before;
    const { t, col: base } = findColumn(key, add.sheet);
    const col = add.before !== undefined && add.after === undefined ? base : base + 1;
    const rows = t.data;
    const totals = Array.from({ length: t.last - t.head }, (_, i) => t.head + 1 + i).filter((r) => t.isTotal(r));
    let values = add.values?.map(typed) ?? [];
    // Mit Überschrift angegeben
    if (values.length === rows.length + 1 && add.title && norm(values[0] as CellValue) === norm(add.title)) values = values.slice(1);
    if (values.length === 1 && rows.length > 1) values = rows.map(() => values[0]!);
    if (values.length > rows.length + totals.length) throw new Error(`Die Tabelle hat ${rows.length} Datenzeilen, values hat ${values.length} Werte.`);
    if (!add.formula && values.length && values.length < rows.length) throw new Error(`Die Tabelle hat ${rows.length} Datenzeilen, values hat nur ${values.length} Werte. Gib für jede Zeile einen Wert an, null für leer; ein einziger Wert gilt für alle.`);
    const numeric = !!add.formula || values.some((v) => typeof v === 'number' || (typeof v === 'string' && v.startsWith('=')));
    const isNumber = (c: number) => rows.some((r) => formula(t.cell(r, c)) || typeof t.value(r, c) === 'number');
    const styles = Array.from({ length: t.to - t.from + 1 }, (_, i) => t.from + i).sort((a, b) => Math.abs(a - (col - 0.6)) - Math.abs(b - (col - 0.6)));
    const like = styles.find((c) => isNumber(c) === numeric) ?? styles[0]!;
    const plain = !add.formula && !values.some((v) => typeof v === 'string' && v.startsWith('='));
    const inside = col > t.from && col <= t.to;
    const s: Shift = { sheet: t.sheet.name, axis: 'col', at: col, n: 1, ...(plain || !inside ? { grow: 'before' as const } : {}) };
    // Eine eigene Datenreihe nur für Werte, nicht für Anteile und Summen
    await apply(t.sheet, s, plain && numeric ? base : undefined);
    const from = like >= col ? like + 1 : like;
    const put = (r: number, v: Cell) => {
      const row = t.book.row(t.sheet, r);
      if (!row) return;
      const c = putCell(t.sheet, row, col, cellAt(row, from));
      setCell(t.sheet, c, v);
      if (format && r !== t.head) c.setAttribute('s', format(c.getAttribute('s') ?? '0'));
    };
    const code = add.number ?? (/anteil|quote|marge|%|prozent/i.test(add.title ?? '') && (add.formula ? add.formula.includes('/') : values.every((v) => typeof v !== 'number' || Math.abs(v) <= 1)) ? '0.0%' : undefined);
    const format = code && numeric ? await numberStyle(book, code) : undefined;
    let f = add.formula?.trim().replace(/^=/, '');
    // Die Formel ist für den Stand der Datei geschrieben, wie das Modell sie gelesen hat; neue Zeilen davor zählen mit
    if (f) for (const x of applied) f = shiftFormula(f, t.sheet.name, { ...x, grow: undefined });
    const first = f ? [...f.matchAll(REF)].filter((m) => m[3] && !m[2] && !m[3].includes(':')).map((m) => readEnd(m[3]!)).find((e) => !e.fixRow && e.row !== undefined)?.row : undefined;
    const fill = (r: number) => `=${copyFormula(f!, first === undefined ? 0 : r - first, 0)}`;
    if (t.head >= 0) put(t.head, add.title ?? '');
    rows.forEach((r, i) => put(r, f ? fill(r) : values[i]));
    totals.forEach((r, i) => {
      const given = values[rows.length + i];
      const sum = formula(t.cell(r, from));
      if (given !== undefined) put(r, given);
      else if (f && /\//.test(f)) put(r, fill(r));
      else if (numeric && sum && /^\s*(SUM|SUBTOTAL)\(/i.test(sum) && !/\+|\*/.test(sum)) put(r, `=${copyFormula(sum, 0, col - from)}`);
      else put(r, null);
    });
    setWidth(t.sheet, col, Math.max(String(add.title ?? '').length + 4, numeric ? 12 : Math.min(40, ...[Math.max(...values.map((v) => String(v ?? '').length)) + 4])));
    for (const p of await book.parts(t.sheet.path)) if (p.type === 'table') await book.edit(p.path, (doc) => {
      for (const c of byTag(doc, S, 'tableColumn')) if (c.getAttribute('bh')) {
        c.removeAttribute('bh');
        if (add.title) c.setAttribute('name', add.title);
      }
    });
    changes.push({ where: `${t.sheet.name}, Spalte ${colLetter(col)} eingefügt`, before: '', after: [add.title, f ? `=${f}` : values.map((v) => v ?? '').join(', ')].filter(Boolean).join(': ') });
    shown = { sheet: t.sheet, row: rows[0] ?? t.head };
  }

  for (const o of [...(spec.sort ?? [])].reverse()) {
    if (!o.by) throw new Error('sort braucht by: die Überschrift der Spalte, z. B. {by: "Umsatz", descending: true}.');
    const { t, col } = findColumn(o.by, o.sheet);
    const rows = t.data;
    if (rows.length < 2) throw new Error(`Auf dem Blatt „${t.sheet.name}“ gibt es nichts zu sortieren.`);
    if (rows.at(-1)! - rows[0]! !== rows.length - 1) throw new Error('Die Tabelle hat Zwischensummen, Sortieren würde die Gruppen zerreißen.');
    const zebra = stripes(t);
    await recalculate(book); // Berechnete Spalten: nach dem Ergebnis ordnen
    const before = rows.map((r) => { const v = t.value(r, col); return { r, v: v instanceof CellError ? null : v }; });
    const sorted = [...before].sort((a, b) => {
      const empty = [a, b].map((x) => x.v === null || x.v === '');
      if (empty[0] || empty[1]) return Number(empty[0]) - Number(empty[1]); // Leeres immer ans Ende
      const c = typeof a.v === 'number' && typeof b.v === 'number' ? a.v - b.v : typeof a.v === typeof b.v ? String(a.v).localeCompare(String(b.v), 'de', { numeric: true }) : typeof a.v === 'number' ? -1 : 1;
      return o.descending ? -c : c;
    });
    const taken = sorted.map(({ r }) => childEls(book.row(t.sheet, r)!).filter((c) => c.localName === 'c' && at(c).col >= t.from && at(c).col <= t.to));
    for (const list of taken) for (const c of list) c.parentNode!.removeChild(c);
    sorted.forEach(({ r }, i) => {
      const row = book.row(t.sheet, rows[i]!)!;
      for (const c of taken[i]!) {
        const f = formula(c);
        const col = at(c).col;
        c.setAttribute('r', `${colLetter(col)}${rows[i]! + 1}`);
        if (f) setCell(t.sheet, c, `=${copyFormula(f, rows[i]! - r, 0)}`);
        row.insertBefore(c, childEls(row).find((x) => x.localName === 'c' && at(x).col > col) ?? null);
      }
    });
    zebra?.();
    changes.push({ where: `${t.sheet.name}, sortiert nach „${String(t.value(t.head, col) ?? o.by)}“${o.descending ? ' absteigend' : ''}`, before: '', after: `${rows.length} Zeilen` });
    shown = { sheet: t.sheet, row: rows[0]! };
  }

  const lost = broken(book).filter((c) => !known.has(c));
  if (lost.length) throw new Error(`Formeln in ${lost.slice(0, 8).join(', ')} beziehen sich auf das, was gelöscht werden soll. Passe sie zuerst mit cells an.`);
  await recalculate(book);
  for (const s of book.sheets) book.zip.file(s.path, serialize(s.doc));
  await recalcOnOpen(book.zip, book.wb, book.rels);
  const t = shown && new Table(book, shown.sheet, shown.row);
  const cellText = (r: number, c: number) => { const v = t!.value(r, c); return v === null ? '' : v instanceof CellError ? v.code : typeof v === 'number' ? String(Math.round(v * 1e6) / 1e6) : String(v); };
  const list = t ? Array.from({ length: Math.min(40, t.last - Math.max(0, t.head) + 1) }, (_, i) => Math.max(0, t.head) + i).map((r) => `${r + 1}: ${Array.from({ length: t.to - t.from + 1 }, (_, i) => cellText(r, t.from + i)).join(' | ')}`) : [];
  return { bytes: await book.zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }), changes: changes.map((c) => ({ ...c, before: short(c.before), after: short(c.after) })), warnings: [...warnings], grid: list.join('\n') };
}

/** Formel, die sich nur auf die eigene Zeile bezieht (Zeilensumme, Anteil): gehört in jede Zeile */
function rowFormula(f: string | undefined, row: number): boolean {
  if (!f) return false;
  const refs = [...f.matchAll(REF)].filter((m) => m[3]).flatMap((m) => m[3]!.split(':').map(readEnd));
  return refs.some((e) => e.row === row && !e.fixRow);
}

/** Abwechselnd gefärbte Zeilen: Funktion, die das Muster nach dem Einfügen oder Löschen wiederherstellt */
function stripes(t: Table): (() => void) | undefined {
  const rows = t.data;
  if (rows.length < 3) return undefined;
  const style = (r: number, c: number) => t.cell(r, c)?.getAttribute('s') ?? '0';
  const cols = Array.from({ length: t.to - t.from + 1 }, (_, i) => t.from + i);
  const pair = [0, 1].map((k) => cols.map((c) => style(rows[k]!, c)));
  if (pair[0]!.join() === pair[1]!.join()) return undefined;
  if (!rows.every((r, i) => cols.every((c, k) => style(r, c) === pair[i % 2]![k]))) return undefined;
  const [head, sheet, book] = [t.head, t.sheet, t.book];
  return () => {
    const now = new Table(book, sheet, head + 1);
    now.data.forEach((r, i) => cols.forEach((c, k) => {
      const row = book.row(sheet, r);
      if (row) putCell(sheet, row, c).setAttribute('s', pair[i % 2]![k]!);
    }));
  };
}

function setWidth(sheet: Sheet, col: number, width: number) {
  const cols = byTag(sheet.doc, S, 'cols')[0];
  if (!cols) return;
  const c = sheet.doc.createElementNS(S, cols.prefix ? `${cols.prefix}:col` : 'col') as El;
  for (const [k, v] of Object.entries({ min: col + 1, max: col + 1, width, customWidth: 1 })) c.setAttribute(k, String(v));
  cols.insertBefore(c, childEls(cols).find((x) => Number(x.getAttribute('min')) > col + 1) ?? null);
}

/** Zellformat mit anderem Zahlenformat; liefert eine Funktion alter Stil → neuer Stil */
async function numberStyle(book: Book, code: string): Promise<(style: string) => string> {
  const path = 'xl/styles.xml';
  const xml = await book.zip.file(path)?.async('string');
  if (!xml) return (s) => s;
  const doc = parse(xml);
  const root = doc.documentElement as El;
  const make = (name: string) => doc.createElementNS(S, root.prefix ? `${root.prefix}:${name}` : name) as El;
  let list = firstChild(root, S, 'numFmts');
  if (!list) list = root.insertBefore(make('numFmts'), root.firstChild) as El;
  let fmt = childEls(list).find((f) => f.getAttribute('formatCode') === code);
  if (!fmt) {
    fmt = list.appendChild(make('numFmt')) as El;
    fmt.setAttribute('numFmtId', String(Math.max(163, ...childEls(list).map((f) => Number(f.getAttribute('numFmtId')) || 0)) + 1));
    fmt.setAttribute('formatCode', code);
    list.setAttribute('count', String(childEls(list).length));
  }
  const xfs = firstChild(root, S, 'cellXfs')!;
  const made = new Map<string, string>();
  return (style) => {
    if (made.has(style)) return made.get(style)!;
    const xf = (childEls(xfs)[Number(style)] ?? childEls(xfs)[0]!).cloneNode(true) as El;
    xf.setAttribute('numFmtId', fmt!.getAttribute('numFmtId')!);
    xf.setAttribute('applyNumberFormat', '1');
    xfs.appendChild(xf);
    const n = String(childEls(xfs).length - 1);
    xfs.setAttribute('count', String(childEls(xfs).length));
    made.set(style, n);
    book.zip.file(path, serialize(doc));
    return n;
  };
}
