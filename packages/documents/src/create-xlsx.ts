/**
 * Excel-Dateien: SheetJS schreibt Werte und Formeln, aber keine Formate. Schrift, Farben, Zahlenformate,
 * Fixierung, Seiteneinrichtung und Diagramme werden deshalb danach im ZIP ergänzt.
 */
import type { DesignChoice, SheetCell, SheetChart } from '@bh/agent-core';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { chartXml, numberFormat } from './chart-xml.js';
import { contrast, type Design, inkOn, makeDesign } from './design.js';
import { CellError, type CellValue, evaluate, Unsupported } from './formula.js';
import { colLetter, escapeXml } from './util.js';
import { lighten, parseHex, toHex } from './view-color.js';

type Cell = SheetCell;
export interface SheetInput {
  name: string;
  rows: Cell[][];
  charts?: SheetChart[];
}

/** Formatierte Zahl als fertige Zelle */
const isFormatted = (v: Cell | undefined): v is { v: number; z: string } => typeof v === 'object' && v !== null && 'v' in v;
const isFormula = (v: Cell | undefined): v is { f: string } => typeof v === 'object' && v !== null && 'f' in v;
const isEmpty = (v: Cell | undefined) => v === null || v === undefined || v === '';
const isText = (v: Cell | undefined): v is string => typeof v === 'string' && v.trim() !== '';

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

// ───────────────────────── Aufbau eines Blatts ─────────────────────────

interface Layout {
  /** Erste und letzte Zeile dieses Abschnitts */
  from: number;
  to: number;
  /** Zeile der Überschriften, -1 ohne Tabelle */
  head: number;
  /** Letzte Zeile des zusammenhängenden Tabellenblocks */
  end: number;
  /** Summenzeile, -1 ohne */
  total: number;
  cols: number;
}

const filled = (r: Cell[] | undefined) => !!r?.some((v) => !isEmpty(v));

/**
 * Mehrere Tabellen untereinander, z. B. „Umsatz je Kunde“ und „Umsatz je Status“: Nach einer Leerzeile beginnt eine neue,
 * wenn (nach höchstens einem Titel) eine reine Textzeile kommt und direkt darunter eine Zeile mit Zahlen.
 */
function layouts(rows: Cell[][]): Layout[] {
  const out = [layout(rows, 0)];
  for (;;) {
    const at = out.at(-1)!;
    if (at.head < 0) return out;
    let next = -1;
    for (let y = at.end + 1; y < rows.length - 1 && next < 0; y++) {
      if (filled(rows[y - 1]) || !filled(rows[y])) continue;
      const titled = rows[y]!.filter((v) => !isEmpty(v)).length === 1 && isText(rows[y]!.find((v) => !isEmpty(v)));
      const head = titled ? y + 1 + (filled(rows[y + 1]) ? 0 : 1) : y;
      const cells = (rows[head] ?? []).filter((v) => !isEmpty(v));
      if (cells.length >= 2 && cells.every(isText) && rows[head + 1]?.some((v) => typeof v === 'number' || isFormula(v) || isFormatted(v))) next = y;
    }
    if (next < 0) return out;
    at.to = next - 1;
    out.push(layout(rows, next));
  }
}

/** Kopfzeile ist die erste Zeile mit mindestens zwei Texten, nach der Daten folgen; davor stehen Titel */
function layout(rows: Cell[][], from: number): Layout {
  const cols = rows.reduce((n, r) => Math.max(n, r.length), 0);
  const to = rows.length - 1;
  let head = rows.findIndex((r, y) => y >= from && r.filter(isText).length >= 2 && rows.slice(y + 1).some(filled));
  // Einspaltige Liste
  if (head < 0 && cols === 1 && isText(rows[0]?.[0]) && filled(rows[1])) head = 0;
  if (head < 0) return { from, to, head, end: -1, total: -1, cols };
  let start = head + 1;
  while (start < rows.length && !filled(rows[start])) start++;
  let end = start;
  while (filled(rows[end + 1])) end++;
  let total = -1;
  for (let y = end; y > head + 1 && total < 0; y--) {
    const first = rows[y]!.find((v) => !isEmpty(v));
    if (isText(first) && /^\s*(summe|gesamt|total|insgesamt)/i.test(first)) total = y;
    else if (y === end && rows[y]!.some((v) => isFormula(v) && /^\s*(SUM|SUBTOTAL)\(/i.test(v.f))) total = y;
  }
  return { from, to, head, end, total, cols };
}

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

// Mit geschützten Punkten: „dd.mm.yyyy“ kann SheetJS beim Lesen nicht darstellen, Excel zeigt beides gleich
const DATE = 'dd\\.mm\\.yyyy';

/** JJJJ-MM-TT wird ein echtes Datum */
function dates(rows: Cell[][], head: number): Cell[][] {
  if (head < 0) return rows;
  return rows.map((r, y) => r.map((v) => {
    const m = y > head && typeof v === 'string' ? ISO.exec(v) : null;
    if (!m) return v;
    const t = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!);
    // 31.02. und Daten vor 1900 bleiben Text
    if (new Date(t).toISOString().slice(0, 10) !== v || +m[1]! < 1901) return v;
    return { v: t / 86_400_000 + 25_569, z: DATE };
  }));
}

const PLAIN_HEADER = /\bnr\b|nr\.|nummer|\bplz\b|postleitzahl|\bid\b|\bkonto\b|artikel-?nr|\bcode\b|kosten(stelle|träger|art)/i;
const YEAR_HEADER = /jahr\b|\byear\b/i;
const MONEY_HEADER = /€|preis|betrag|umsatz|kosten|\beuro?\b/i;
const SCALED = /mio|mrd|tsd|t€|tausend|million/i;

/** Zahlenformat einer Spalte aus Überschrift und Inhalt */
function columnFormat(header: string, values: number[]): string | undefined {
  if (!values.length) return undefined;
  if (PLAIN_HEADER.test(header)) return values.every(Number.isInteger) ? '0' : 'General';
  // „Vorjahr“ kann auch Beträge enthalten: ohne Tausenderpunkt nur, was wie eine Jahreszahl aussieht
  if (YEAR_HEADER.test(header) && values.every((v) => Number.isInteger(v) && v >= 1800 && v <= 2200)) return '0';
  if (/%|anteil|prozent|quote/i.test(header) && values.every((v) => Math.abs(v) <= 1)) return '0.0%';
  if (MONEY_HEADER.test(header) && !/%|anzahl|menge|stück/i.test(header) && !SCALED.test(header)) return '#,##0.00 "€"';
  const decimals = values.some((v) => !Number.isInteger(Math.round(v * 1e6) / 1e6));
  // Sehr kleine Werte nicht auf 0,00 runden
  if (values.some((v) => v !== 0 && Math.abs(v) < 0.01)) return 'General';
  return decimals ? '#,##0.00' : '#,##0';
}

/** So breit wie die Anzeige, in Zeichen */
function shownLength(v: CellValue | undefined, format: string | undefined): number {
  if (typeof v !== 'number') return v === null || v === undefined ? 0 : v instanceof CellError ? v.code.length : String(v).length;
  if (format && XLSX.SSF.is_date(format)) return 10;
  return shown(v, format ?? 'General').length;
}

/** Zahl so, wie das Format sie zeigt; SheetJS wirft bei manchen gültigen Formaten */
function shown(v: number, format: string): string {
  try {
    return XLSX.SSF.format(format, v);
  } catch {
    return String(v);
  }
}

// ───────────────────────── Formate ─────────────────────────

interface Look {
  format?: string;
  kind: 'plain' | 'title' | 'note' | 'label' | 'input' | 'head' | 'body' | 'total';
  band?: boolean;
  right?: boolean;
  wrap?: boolean;
}

interface Colors {
  font: string;
  text: string;
  muted: string;
  accent: string;
  surface: string;
  accents: string[];
}

const shade = (hex: string, mul: number, add: number) => toHex(lighten(parseHex(hex), mul, add)).slice(1).toUpperCase();

/** Tabellen stehen immer auf Weiß: dunkle Designs bekommen dunkle Schrift und kräftigere Akzente */
function colors(d: Design): Colors {
  const readable = (c: string, min: number) => {
    for (let i = 0; i < 20 && contrast(c, 'FFFFFF') < min; i++) c = shade(c, 0.92, 0);
    return c;
  };
  const accent = readable(d.accents[0], 4.5);
  return {
    font: d.font, accent,
    text: d.dark ? '1F2933' : d.text,
    muted: d.dark ? '566270' : d.muted,
    surface: shade(accent, 0.08, 0.915),
    accents: [accent, ...d.accents.slice(1).map((c) => readable(c, 2.5))],
  };
}

function stylesheet(c: Colors) {
  const argb = (hex: string) => `<color rgb="FF${hex}"/>`;
  const font = (size: number, ink: string, bold = false) => `<font>${bold ? '<b/>' : ''}<sz val="${size}"/>${argb(ink)}<name val="${escapeXml(c.font)}"/></font>`;
  const fonts = [font(10, c.text), font(10, inkOn(c.accent), true), font(10, c.text, true), font(15, c.accent, true), font(10, c.muted)];
  const solid = (hex: string) => `<fill><patternFill patternType="solid"><fgColor rgb="FF${hex}"/><bgColor indexed="64"/></patternFill></fill>`;
  const fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>', solid(c.accent), solid(c.surface)];
  const edge = (side: string, style?: string, ink = 'D5DAE1') => (style ? `<${side} style="${style}">${argb(ink)}</${side}>` : `<${side}/>`);
  const box = (top?: string, bottom?: string, ink?: string) => `<border><left/><right/>${edge('top', top, ink)}${edge('bottom', bottom, ink)}<diagonal/></border>`;
  const borders = [box(), box(undefined, 'thin'), box('medium', 'thin', c.accent)];
  const formats: string[] = [];
  const xfs: string[] = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'];
  const seen = new Map<string, number>();
  const LOOK = { plain: [0, 0, 0], title: [3, 0, 0], note: [4, 0, 0], label: [0, 0, 1], input: [2, 3, 1], head: [1, 2, 0], body: [0, 0, 1], total: [2, 0, 2] } as const;
  return {
    index(look: Look): number {
      const key = JSON.stringify([look.format, look.kind, look.band, look.right, look.wrap]);
      let i = seen.get(key);
      if (i !== undefined) return i;
      let num = 0;
      if (look.format && look.format !== 'General') {
        const builtin = ({ '0': 1, '0.00': 2, '#,##0': 3, '#,##0.00': 4, '0%': 9, '0.00%': 10 } as Record<string, number>)[look.format];
        if (builtin === undefined && !formats.includes(look.format)) formats.push(look.format);
        num = builtin ?? 164 + formats.indexOf(look.format);
      }
      const [f, fill, border] = LOOK[look.kind];
      const table = look.kind === 'head' || look.kind === 'body' || look.kind === 'total';
      const align = `<alignment vertical="${look.kind === 'title' ? 'bottom' : 'center'}"${look.right ? ' horizontal="right"' : table ? ' horizontal="left"' : ''}${look.wrap ? ' wrapText="1"' : ''}${table ? ` indent="${look.kind === 'head' && look.right ? 3 : 1}"` : ''}/>`;
      // Einzug braucht eine ausdrückliche Ausrichtung; rechtsbündige Überschriften machen dem Filterpfeil Platz
      i = xfs.push(`<xf numFmtId="${num}" fontId="${f}" fillId="${look.band ? 3 : fill}" borderId="${border}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">${align}</xf>`) - 1;
      seen.set(key, i);
      return i;
    },
    xml: () => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${formats.length ? `<numFmts count="${formats.length}">${formats.map((z, i) => `<numFmt numFmtId="${164 + i}" formatCode="${escapeXml(z)}"/>`).join('')}</numFmts>` : ''}<fonts count="${fonts.length}">${fonts.join('')}</fonts><fills count="${fills.length}">${fills.join('')}</fills><borders count="${borders.length}">${borders.join('')}</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs><cellStyles count="1"><cellStyle name="Standard" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
  };
}

// ───────────────────────── Blatt ─────────────────────────

interface Sheet {
  name: string;
  rows: Cell[][];
  at: Layout;
  value: (y: number, x: number) => CellValue | undefined;
  formats: (string | undefined)[];
  widths: number[];
  numeric: boolean[];
}

/** Der Abschnitt, zu dem eine Zeile gehört */
const partAt = (parts: Sheet[], y: number) => parts.find((p) => y <= p.at.to) ?? parts.at(-1)!;

function analyse(name: string, rows: Cell[][], at: Layout, value: Sheet['value']): Sheet {
  const columns = Array.from({ length: at.cols }, (_, x) => x);
  const body = at.head < 0 ? [] : rows.map((_, y) => y).filter((y) => y > at.head && y <= at.to);
  const formats: (string | undefined)[] = [];
  const numeric: boolean[] = [];
  for (const x of columns) {
    const given = body.map((y) => rows[y]![x]).find(isFormatted)?.z;
    const values = body.map((y) => (isEmpty(rows[y]![x]) ? undefined : value(y, x))).filter((v) => v !== undefined && v !== null && v !== '');
    const numbers = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    // Überwiegend Zahlen: Spalte rechtsbündig; einzelne Texte wie „k. A.“ stören nicht
    numeric[x] = numbers.length > 0 && numbers.length >= values.length * 0.7;
    formats[x] = given ?? columnFormat(String(at.head < 0 ? '' : (rows[at.head]![x] ?? '')), numbers);
  }
  const widths = columns.map((x) => {
    let width = 8;
    rows.forEach((r, y) => {
      // Titel über der Tabelle laufen in die Nachbarzellen und bestimmen keine Breite
      if (y < at.from || y > at.to || isEmpty(r[x]) || (y < at.head && !isInput(r))) return;
      const v = r[x]!;
      const z = isFormatted(v) ? v.z : typeof v === 'number' || isFormula(v) ? formats[x] : undefined;
      const length = shownLength(value(y, x), z);
      // Montserrat läuft breiter als die Zeichenbreite, in der Excel misst
      width = Math.max(width, Math.ceil(length * (y === at.head || y === at.total ? 1.3 : 1.18)) + (y === at.head ? 5 : 3));
    });
    return Math.min(48, width);
  });
  return { name, rows, at, value, formats, widths, numeric };
}

/** Annahme über der Tabelle, z. B. „Skonto | 2 %“: Bezeichnung und Wert */
const isInput = (r: Cell[] | undefined) => !!r && isText(r.find((v) => !isEmpty(v))) && r.some((v) => typeof v === 'number' || isFormula(v) || (isFormatted(v) && !isText(v)));

/** Überschrift des Blatts: die erste gefüllte Zeile, wenn sie keine Annahme ist */
function titleRow(s: Sheet): number {
  const first = s.rows.findIndex((r, y) => y >= s.at.from && filled(r));
  return first < s.at.head && !isInput(s.rows[first]) ? first : -1;
}

const RATE = /%|anteil|prozent|quote|satz|zuschlag|skonto|rabatt|steuer|mwst|ust|marge|provision|zins|kosten|inflation|wachstum/i;

/** 0,25 bei „Handlungskosten“ heißt 25 % */
const inputFormat = (label: string, n: number) => (RATE.test(label) && n !== 0 && Math.abs(n) < 1 ? (Number.isInteger(Math.round(n * 1e8) / 1e6) ? '0%' : '0.0#%') : columnFormat(label, [n]));

function look(s: Sheet, y: number, x: number): Look | undefined {
  const { head, end, total, cols } = s.at;
  const v = s.rows[y]?.[x];
  const own = isFormatted(v) ? v.z : undefined;
  if (head < 0) return isEmpty(v) ? undefined : { kind: 'plain', format: own };
  if (y < head) {
    if (isEmpty(v)) return undefined;
    if (isInput(s.rows[y])) {
      if (typeof v !== 'number' && !isFormula(v) && !isFormatted(v)) return { kind: 'label' };
      const n = s.value(y, x);
      return { kind: 'input', right: true, format: own ?? (typeof n === 'number' ? inputFormat(String(s.rows[y]!.slice(0, x).findLast(isText) ?? ''), n) : undefined) };
    }
    return { kind: y === titleRow(s) ? 'title' : 'note', format: own };
  }
  if (y === head) return x < cols ? { kind: 'head', right: s.numeric[x], wrap: true, format: typeof v === 'number' ? '0' : own } : undefined;
  if (!filled(s.rows[y]) || x >= cols) return undefined;
  const number = typeof v === 'number' || isFormula(v);
  const wrap = typeof v === 'string' && v.length * 1.18 + 3 > s.widths[x]!;
  return {
    kind: y === total ? 'total' : 'body',
    band: y !== total && y <= end && (y - head) % 2 === 0,
    right: s.numeric[x] && (number || isFormatted(v) || y === total),
    wrap,
    format: own ?? (number ? s.formats[x] : undefined),
  };
}

function sheetXml(xml: string, parts: Sheet[], styles: ReturnType<typeof stylesheet>, breaks?: number[]): string {
  const written = new Map<string, string>();
  for (const m of xml.matchAll(/<c r="([A-Z]+\d+)"[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g)) written.set(m[1]!, m[0]);
  const rows: string[] = [];
  parts[0]!.rows.forEach((_, y) => {
    const s = partAt(parts, y);
    let cells = '';
    for (let x = 0; x < s.at.cols; x++) {
      const ref = `${colLetter(x)}${y + 1}`;
      const style = look(s, y, x);
      const attr = style ? ` s="${styles.index(style)}"` : '';
      const cell = written.get(ref);
      if (cell) cells += cell.replace(/^<c [^>]*?(?=\/?>)/, (tag) => tag.replace(/ s="\d+"/, '') + attr);
      else if (style) cells += `<c r="${ref}"${attr}/>`;
    }
    const height = y === s.at.head ? 24 : y === s.at.total ? 21 : s.at.head >= 0 && y < s.at.head && y === titleRow(s) ? 26 : 0;
    if (cells || height) rows.push(`<row r="${y + 1}"${height && !(y === s.at.head && s.rows[y]!.some((v, x) => typeof v === 'string' && v.length * 1.3 + 5 > s.widths[x]!)) ? ` ht="${height}" customHeight="1"` : ''}>${cells}</row>`);
  });
  const s = parts[0]!;
  // Bei mehreren Tabellen stünde sonst die falsche Kopfzeile oben
  const frozen = parts.length === 1 && s.at.head >= 0 && s.at.head < 20 ? `<pane ySplit="${s.at.head + 1}" topLeftCell="A${s.at.head + 2}" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A${s.at.head + 2}" sqref="A${s.at.head + 2}"/>` : '';
  const page = `<pageMargins left="0.5" right="0.5" top="0.7" bottom="0.7" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>${breaks?.length ? `<rowBreaks count="${breaks.length}" manualBreakCount="${breaks.length}">${breaks.map((y) => `<brk id="${y}" max="16383" man="1"/>`).join('')}</rowBreaks>` : ''}`;
  return xml
    .replace(/<sheetPr\b[^>]*?(\/>|>[\s\S]*?<\/sheetPr>)/, '')
    .replace(/<dimension/, '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><dimension')
    .replace(/<sheetViews>[\s\S]*?<\/sheetViews>|<sheetViews\/>/, `<sheetViews><sheetView workbookViewId="0" showGridLines="0">${frozen}</sheetView></sheetViews><sheetFormatPr defaultRowHeight="17" customHeight="1"/>`)
    .replace(/<sheetData\/>|<sheetData>[\s\S]*<\/sheetData>/, () => `<sheetData>${rows.join('')}</sheetData>`)
    .replace(/<pageMargins[^>]*\/>/, '')
    .replace(/(<ignoredErrors>|<\/worksheet>)/, (m) => `${page}${m}`)
    .replace('</worksheet>', `${breaks ? '<drawing r:id="rIdDrawing"/>' : ''}</worksheet>`);
}

// ───────────────────────── Diagramme ─────────────────────────

/** Zeichenbreite, Zeilenhöhe und bedruckbare Fläche einer Querseite in Pixeln, grob */
const PX = 7;
const ROW_PX = 22;
const PAGE = { width: 1020, height: 640 };

/** Die Tabelle, aus der ein Diagramm seine Spalten nimmt, mit den Zeilennummern ihrer Daten */
function chartSource(parts: Sheet[], chart: SheetChart) {
  const wanted = [chart.category, ...(chart.values ?? [])].filter((n): n is string => !!n);
  const all = parts.map((s) => Array.from({ length: s.at.cols }, (_, x) => String(s.rows[s.at.head]?.[x] ?? '').trim()));
  const has = (h: string[], n: string) => h.some((x) => x.toLowerCase() === n.trim().toLowerCase());
  const fits = parts.filter((_, i) => wanted.every((n) => has(all[i]!, n)));
  // Passen mehrere, entscheidet der Titel: „Umsatz je Status“
  const words = (t: unknown) => String(t ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 3);
  const score = (s: Sheet) => words(chart.title).filter((w) => words(`${s.rows[titleRow(s)]?.find((v) => !isEmpty(v)) ?? ''} ${all[parts.indexOf(s)]!.join(' ')}`).includes(w)).length;
  const s = (fits.length ? fits : parts).reduce((a, b) => (score(b) > score(a) ? b : a));
  const { head, end, total } = s.at;
  if (head < 0) throw new Error(`Diagramm: Das Blatt „${s.name}“ hat keine Tabelle mit Überschriften und Daten.`);
  const headers = Array.from({ length: s.at.cols }, (_, x) => String(s.rows[head]![x] ?? '').trim());
  const column = (name: string) => {
    const x = headers.findIndex((h) => h.toLowerCase() === name.trim().toLowerCase());
    if (x < 0) throw new Error(`Diagramm: Die Spalte „${name}“ gibt es im Blatt „${s.name}“ nicht. Vorhanden: ${all.map((h) => h.filter(Boolean).join(', ')).join(' | ')}.`);
    return x;
  };
  // Nur der zusammenhängende Block direkt unter der Kopfzeile, ohne Summenzeile
  let last = head;
  while (last < end && last + 1 !== total && filled(s.rows[last + 1])) last++;
  if (last === head) throw new Error(`Diagramm: Im Blatt „${s.name}“ stehen direkt unter der Kopfzeile keine Daten.`);
  const data = Array.from({ length: last - head }, (_, i) => head + 1 + i);
  return { s, head, headers, column, data };
}

function charts(parts: Sheet[], list: SheetChart[], c: Colors): { xml: string[]; drawing: string; breaks: number[] } {
  const sheet = parts[0]!;

  const width = sheet.widths.reduce((a, b) => a + b, 0);
  // Neben schmalen Tabellen untereinander, sonst darunter paarweise nebeneinander
  const beside = width <= 70;
  const [cx, cy] = beside ? [540, 320] : list.length > 1 ? [500, 300] : [Math.max(560, Math.min(900, width * PX)), 320];
  const perRow = beside || list.length < 2 ? 1 : 2;
  const gap = (sheet.widths[0] ?? 8) * PX;
  const top = beside ? Math.max(0, sheet.at.head) : sheet.rows.length + 1;
  const col = beside ? sheet.at.cols + 1 : 0;
  // Beim Drucken wird auf eine Seite Breite verkleinert; so viele Pixel passen dann in die Höhe
  const total_px = beside ? (width + 3) * PX + cx : Math.max(width * PX, perRow * cx);
  const page = PAGE.height * Math.max(1, total_px / PAGE.width);
  const breaks: number[] = [];
  let pageStart = 0;
  const rowsPerChart = Math.ceil(cy / ROW_PX) + 2;

  const xml: string[] = [];
  let drawing = '';
  list.forEach((chart, i) => {
    const { s, head, headers, column, data } = chartSource(parts, chart);
    const row = top + Math.floor(i / perRow) * rowsPerChart;
    // Kein Diagramm über den Seitenrand
    if (i % perRow === 0 && (row - pageStart) * ROW_PX + cy > page) breaks.push((pageStart = row - 1));
    // Zweites Diagramm der Zeile beginnt in der Spalte hinter dem ersten
    let [at, offset] = [col, 0];
    if (i % perRow) {
      for (offset = cx + Math.min(gap, 24); offset >= (sheet.widths[at] ?? 9) * PX + 5; at++) offset -= (sheet.widths[at] ?? 9) * PX + 5;
    }
    const category = chart.category ? column(chart.category) : 0;
    const values = chart.values?.length
      ? chart.values.map(column)
      : headers.map((_, x) => x).filter((x) => x !== category && s.numeric[x] && s.formats[x] !== '0' && !XLSX.SSF.is_date(s.formats[x] ?? 'General'));
    if (!values.length) throw new Error(`Diagramm: Im Blatt „${s.name}“ gibt es keine Spalte mit Zahlen. Vorhanden: ${headers.filter(Boolean).join(', ')}.`);
    const used = chart.type === 'pie' || chart.type === 'doughnut' ? values.slice(0, 1) : values;
    const formats = new Set(used.map((x) => s.formats[x] ?? 'General'));
    const percent = [...formats].every((z) => z.includes('%'));
    const unit = [...formats].every((z) => z.includes('€')) ? '€' : '';
    const series = used.map((x) => ({ name: headers[x] || `Reihe ${x + 1}`, values: data.map((y) => { const v = s.value(y, x); return typeof v === 'number' ? v : 0; }) }));
    const categories = data.map((y) => {
      const v = s.value(y, category);
      const z = s.formats[category];
      return typeof v === 'number' && z ? shown(v, z) : String(v instanceof CellError ? v.code : (v ?? ''));
    });
    let out = chartXml(
      { type: chart.type, title: chart.title, stacked: chart.stacked, unit, categories, series },
      { sheet: s.name, row: head, col: category, valueCols: used },
      { size: 9, width: (cx / 96) * 2.54, colors: c.accents, text: c.text, muted: c.muted },
    );
    // Anteile stehen als 0,25 in der Tabelle und sollen auch im Diagramm 25 % heißen
    const all = series.flatMap((x) => x.values);
    if (percent) out = out.replaceAll(escapeXml(numberFormat(all, unit)), '0.0%');
    // Cent-Beträge machen die Beschriftungen nur breit
    else if (unit && Math.max(...all.map(Math.abs)) >= 1000) out = out.replaceAll(escapeXml(numberFormat(all, unit)), escapeXml(numberFormat([0], unit)));
    xml.push(out);
    drawing += `<xdr:oneCellAnchor><xdr:from><xdr:col>${at}</xdr:col><xdr:colOff>${offset * 9525}</xdr:colOff><xdr:row>${row}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext cx="${cx * 9525}" cy="${cy * 9525}"/><xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${i + 2}" name="Diagramm ${i + 1}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId${i + 1}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:oneCellAnchor>`;
  });
  return { xml, breaks, drawing: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${drawing}</xdr:wsDr>` };
}

const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
const RELS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const relations = (list: [string, string, string][]) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${PKG}">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="${RELS}/${type}" Target="${target}"/>`).join('')}</Relationships>`;

export async function createXlsx(sheets: SheetInput[], design?: DesignChoice): Promise<Uint8Array> {
  const wb = XLSX.utils.book_new();
  const used = new Set<string>();
  const list: SheetInput[] = sheets.length ? sheets : [{ name: 'Tabelle1', rows: [] }];
  const names = list.map((s, i) => safeSheetName(s.name, used, i));
  const found = list.map((s) => layouts(s.rows));
  const typed = list.map((s, i) => ({ rows: dates(s.rows, found[i]![0]!.head) }));
  const result = calculator(typed, names);
  const analysed = typed.map(({ rows }, i) => {
    const value = (y: number, x: number): CellValue | undefined => {
      const v = rows[y]?.[x];
      return isFormula(v) ? result(names[i]!, y, x) : isFormatted(v) ? v.v : (v ?? null);
    };
    const parts = found[i]!.map((at) => analyse(names[i]!, rows, at, value));
    // Die Spalten teilen sich alle Tabellen des Blatts
    const widths = parts[0]!.widths.map((_, x) => Math.max(...parts.map((p) => p.widths[x]!)));
    for (const p of parts) p.widths = widths;
    return parts;
  });

  analysed.forEach((parts, i) => {
    const s = parts[0]!;
    // null → leere Zelle; Zahlen bleiben Zahlen
    const aoa = s.rows.map((r, y) => r.map((v, x) => (v === null || v === undefined ? undefined : isFormula(v) ? formulaCell(v.f, result(names[i]!, y, x)) : isFormatted(v) ? { t: 'n', v: v.v, z: v.z } : v)));
    const ws = XLSX.utils.aoa_to_sheet(aoa as unknown[][]);
    if (s.widths.length) ws['!cols'] = s.widths.map((wch) => ({ wch }));
    const { head, end, total } = s.at;
    const last = total >= 0 ? total - 1 : end;
    if (parts.length === 1 && head >= 0 && last - head >= 2) ws['!autofilter'] = { ref: `A${head + 1}:${colLetter(s.at.cols - 1)}${last + 1}` };
    XLSX.utils.book_append_sheet(wb, ws, s.name);
  });
  const zip = await JSZip.loadAsync(XLSX.write(wb, { type: 'array', bookType: 'xlsx', compression: true }) as ArrayBuffer);

  const c = colors(makeDesign(design));
  const styles = stylesheet(c);
  let types = '';
  let chartNo = 0;
  let drawingNo = 0;
  for (const [i, parts] of analysed.entries()) {
    const path = `xl/worksheets/sheet${i + 1}.xml`;
    const wanted = list[i]!.charts ?? [];
    const made = wanted.length ? charts(parts, wanted, c) : undefined;
    zip.file(path, sheetXml(await zip.file(path)!.async('string'), parts, styles, made?.breaks));
    if (!made) continue;
    const d = ++drawingNo;
    const rels: [string, string, string][] = made.xml.map((xml, k) => {
      const n = ++chartNo;
      zip.file(`xl/charts/chart${n}.xml`, xml);
      types += `<Override PartName="/xl/charts/chart${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`;
      return [`rId${k + 1}`, 'chart', `../charts/chart${n}.xml`];
    });
    zip.file(`xl/drawings/drawing${d}.xml`, made.drawing);
    zip.file(`xl/drawings/_rels/drawing${d}.xml.rels`, relations(rels));
    zip.file(`xl/worksheets/_rels/sheet${i + 1}.xml.rels`, relations([['rIdDrawing', 'drawing', `../drawings/drawing${d}.xml`]]));
    types += `<Override PartName="/xl/drawings/drawing${d}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`;
  }
  zip.file('xl/styles.xml', styles.xml());
  if (types) zip.file('[Content_Types].xml', (await zip.file('[Content_Types].xml')!.async('string')).replace('</Types>', `${types}</Types>`));
  // Diagramme nehmen die Schrift aus dem Design der Datei
  const theme = await zip.file('xl/theme/theme1.xml')?.async('string');
  if (theme) zip.file('xl/theme/theme1.xml', theme.replace(/(<a:(?:major|minor)Font>\s*<a:latin typeface=")[^"]*"(?: panose="[^"]*")?/g, (_, start: string) => `${start}${escapeXml(c.font)}"`));
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}
