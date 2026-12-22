/** Excel-Blätter für die Live-Ansicht: Werte wie in Excel formatiert, Formatierung als CSS, Formeln nachgerechnet. */
import type { CellView, OfficeView, SheetView, ViewStyle } from '@bh/agent-core';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { byTag, childEls, type El, firstChild, parse, R, resolvePath, S } from './edit-office.js';
import { CellError, type CellValue, evaluate, Unsupported } from './formula.js';
import { display } from './table.js';
import { changedIndexes } from './view-changes.js';
import { lighten, parseHex, themeColors, toHex } from './view-color.js';

const MAX_ROWS = 1000;
const MAX_COLS = 60;
const MAX_CELLS = 20_000;
const INDEXED = '000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF 000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF 800000 008000 000080 808000 800080 008080 C0C0C0 808080 9999FF 993366 FFFFCC CCFFFF 660066 FF8080 0066CC CCCCFF 000080 FF00FF FFFF00 00FFFF 800080 800000 008080 0000FF 00CCFF CCFFFF CCFFCC FFFF99 99CCFF FF99CC CC99FF FFCC99 3366FF 33CCCC 99CC00 FFCC00 FF9900 FF6600 666699 969696 003366 339966 003300 333300 993300 993366 333399 333333'.split(' ');
const THEME_ORDER = ['lt1', 'dk1', 'lt2', 'dk2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink'];
const BORDER: Record<string, string> = { thin: '1px solid', hair: '1px dotted', dotted: '1px dotted', dashed: '1px dashed', dashDot: '1px dashed', medium: '2px solid', mediumDashed: '2px dashed', thick: '3px solid', double: '3px double' };

function readStyles(xml: string | undefined, theme: Map<string, string>): ViewStyle[] {
  if (!xml) return [];
  const doc = parse(xml);
  const color = (e: El | undefined): string | undefined => {
    if (!e || e.getAttribute('auto') === '1') return undefined;
    const th = e.getAttribute('theme');
    const ix = e.getAttribute('indexed');
    const hex = e.getAttribute('rgb') || (th !== null && th !== '' ? theme.get(THEME_ORDER[Number(th)] ?? '') : ix ? INDEXED[Number(ix)] : undefined);
    if (!hex) return undefined;
    const tint = Number(e.getAttribute('tint')) || 0;
    return toHex(tint ? lighten(parseHex(hex), tint < 0 ? 1 + tint : 1 - tint, tint < 0 ? 0 : tint) : parseHex(hex));
  };
  const list = (name: string) => {
    const box = firstChild(doc.documentElement as unknown as El, S, name);
    return box ? childEls(box) : [];
  };
  const child = (e: El | undefined, name: string) => (e ? firstChild(e, S, name) : undefined);
  const on = (e: El | undefined) => !!e && e.getAttribute('val') !== '0' && e.getAttribute('val') !== 'false';
  const fonts = list('fonts').map((f): ViewStyle => {
    const out: ViewStyle = {};
    const size = Number(child(f, 'sz')?.getAttribute('val'));
    if (size && size !== 11) out.fontSize = `${size}pt`;
    if (on(child(f, 'b'))) out.fontWeight = 700;
    if (on(child(f, 'i'))) out.fontStyle = 'italic';
    const line = [child(f, 'u') && 'underline', on(child(f, 'strike')) && 'line-through'].filter(Boolean).join(' ');
    if (line) out.textDecoration = line;
    const c = color(child(f, 'color'));
    if (c && c !== '#000000') out.color = c;
    return out;
  });
  const fills = list('fills').map((f): ViewStyle => {
    const p = child(f, 'patternFill');
    const type = p?.getAttribute('patternType');
    const c = type && type !== 'none' && type !== 'gray125' ? color(child(p, type === 'solid' ? 'fgColor' : 'bgColor')) : undefined;
    return c ? { background: c } : {};
  });
  const borders = list('borders').map((b): ViewStyle => {
    const out: ViewStyle = {};
    for (const [name, key] of [['left', 'borderLeft'], ['right', 'borderRight'], ['top', 'borderTop'], ['bottom', 'borderBottom']] as const) {
      const e = child(b, name);
      const css = BORDER[e?.getAttribute('style') ?? ''];
      if (css) out[key] = `${css} ${color(child(e, 'color')) ?? '#000000'}`;
    }
    return out;
  });
  return list('cellXfs').map((x) => {
    const at = (name: string) => Number(x.getAttribute(name)) || 0;
    const out: ViewStyle = { ...fonts[at('fontId')], ...fills[at('fillId')], ...borders[at('borderId')] };
    const al = child(x, 'alignment');
    const h = al?.getAttribute('horizontal');
    if (h === 'center' || h === 'centerContinuous') out.textAlign = 'center';
    else if (h === 'left' || h === 'right' || h === 'justify') out.textAlign = h;
    const v = al?.getAttribute('vertical');
    if (v === 'top') out.verticalAlign = 'top';
    else if (v === 'center') out.verticalAlign = 'middle';
    if (al?.getAttribute('wrapText') === '1') out.whiteSpace = 'pre-wrap';
    if (Number(al?.getAttribute('indent'))) out.paddingLeft = `${Number(al!.getAttribute('indent')) * 9 + 4}px`;
    return out;
  });
}

/** SheetJS wirft bei manchen (auch gültigen) Zahlenformaten */
function formatted(z: string, v: number): string {
  try {
    return XLSX.SSF.format(z, v);
  } catch {
    return String(v);
  }
}

const GERMAN_ERROR: Record<string, string> = { '#VALUE!': '#WERT!', '#REF!': '#BEZUG!', '#N/A': '#NV', '#NUM!': '#ZAHL!' };

async function build(bytes: Uint8Array): Promise<{ view: Extract<OfficeView, { type: 'xlsx' }>; keys: string[][] }> {
  const zip = await JSZip.loadAsync(bytes);
  const read = (p: string) => zip.file(p)?.async('string');
  const wbXml = await read('xl/workbook.xml');
  const relXml = await read('xl/_rels/workbook.xml.rels');
  if (!wbXml || !relXml) throw new Error('Das ist keine gültige Excel-Datei.');
  const wbDoc = parse(wbXml);
  const relDoc = parse(relXml);
  const targets = new Map(byTag(relDoc, relDoc.documentElement.namespaceURI ?? '', 'Relationship').map((r) => [r.getAttribute('Id') ?? '', r]));
  const themeRel = [...targets.values()].find((r) => (r.getAttribute('Type') ?? '').endsWith('/theme'));
  const themeXml = themeRel && (await read(resolvePath('xl/workbook.xml', themeRel.getAttribute('Target') ?? '')));
  const styles = readStyles(await read('xl/styles.xml'), themeColors(themeXml ? (parse(themeXml).documentElement as unknown as El) : undefined));
  const wb = XLSX.read(bytes, { type: 'array', cellNF: true, cellFormula: true, nodim: true, sheetStubs: true });
  // Von uns oder Python geschrieben: gespeicherte Ergebnisse sind alt oder fehlen
  const recalc = ['1', 'true'].includes(byTag(wbDoc, S, 'calcPr')[0]?.getAttribute('fullCalcOnLoad') ?? '');

  const ranges = new Map(wb.SheetNames.map((n) => {
    const ws = wb.Sheets[n]!;
    return [n.toLowerCase(), { ws, range: ws['!ref'] ? XLSX.utils.decode_range(ws['!ref']) : null }];
  }));
  const memo = new Map<string, { v: CellValue; stale: boolean }>();
  const running = new Set<string>();
  const cached = (c: XLSX.CellObject): CellValue => (c.t === 'e' ? new CellError(String(c.w ?? '#N/A')) : c.v === undefined || c.t === 'z' ? null : (c.v as number | string | boolean));
  const value = (sheet: string, row: number, col: number): { v: CellValue; stale: boolean } => {
    const c = ranges.get(sheet.toLowerCase())?.ws[XLSX.utils.encode_cell({ r: row, c: col })] as XLSX.CellObject | undefined;
    if (!c) return { v: null, stale: false };
    if (!c.f || (!recalc && c.v !== undefined && c.t !== 'z')) return { v: cached(c), stale: false };
    const key = `${sheet.toLowerCase()}!${row},${col}`;
    const known = memo.get(key);
    if (known) return known;
    if (running.has(key)) throw new Unsupported('Zirkelbezug');
    running.add(key);
    let out: { v: CellValue; stale: boolean };
    try {
      if (c.F && c.F.includes(':')) throw new Unsupported('Matrixformel');
      out = { v: evaluate(c.f, sheet, { get: (s, r, k) => value(s, r, k).v, size: (s) => { const e = ranges.get(s.toLowerCase()); return e && { rows: (e.range?.e.r ?? -1) + 1, cols: (e.range?.e.c ?? -1) + 1 }; } }), stale: false };
    } catch (e) {
      if (!(e instanceof Unsupported) && !(e instanceof RangeError)) throw e;
      out = { v: cached(c), stale: true };
    }
    running.delete(key);
    memo.set(key, out);
    return out;
  };

  const sheets: SheetView[] = [];
  const keys: string[][] = [];
  for (const sheet of byTag(wbDoc, S, 'sheet')) {
    const name = sheet.getAttribute('name') ?? '';
    const entry = ranges.get(name.toLowerCase());
    const xml = await read(resolvePath('xl/workbook.xml', targets.get(sheet.getAttributeNS(R, 'id') ?? '')?.getAttribute('Target') ?? ''));
    if (!entry || !xml || (sheet.getAttribute('state') || 'visible') !== 'visible') continue;
    const { ws, range } = entry;
    const totalRows = (range?.e.r ?? -1) + 1;
    const totalCols = (range?.e.c ?? -1) + 1;
    const cols = Math.min(Math.max(totalCols, 8), MAX_COLS);
    const rowCount = Math.min(Math.max(totalRows, 20), MAX_ROWS, Math.floor(MAX_CELLS / cols));
    // Formatnummern stehen nicht im SheetJS-Modell; je Zelle aus dem XML holen
    const styleOf = new Map([...xml.matchAll(/<(?:\w+:)?c\s([^>]*?)\/?>/g)].map((m) => [/\br="([A-Z]+\d+)"/.exec(m[1]!)?.[1] ?? '', Number(/\bs="(\d+)"/.exec(m[1]!)?.[1]) || 0]));
    const heights = new Map([...xml.matchAll(/<(?:\w+:)?row\s([^>]*?)\/?>/g)].map((m) => [Number(/\br="(\d+)"/.exec(m[1]!)?.[1]), { ht: Number(/\bht="([\d.]+)"/.exec(m[1]!)?.[1]) || 0, hidden: /\bhidden="(1|true)"/.test(m[1]!) }]));
    const widths = Array.from({ length: cols }, () => 80);
    for (const m of xml.matchAll(/<(?:\w+:)?col\s([^>]*?)\/?>/g)) {
      const attr = (n: string) => Number(new RegExp(`\\b${n}="([\\d.]+)"`).exec(m[1]!)?.[1]);
      const w = /\bhidden="(1|true)"/.test(m[1]!) ? 0 : Math.round(Math.min(attr('width') || 10.7, 80) * 7 + 5);
      for (let c = attr('min'); c <= Math.min(attr('max'), cols); c++) widths[c - 1] = w;
    }
    const rows: SheetView['rows'] = [];
    const sheetKeys: string[] = [];
    for (let r = 0; r < rowCount; r++) {
      const h = heights.get(r + 1);
      if (h?.hidden) continue;
      const cells = widths.map((_, c): CellView | null => {
        const ref = XLSX.utils.encode_cell({ r, c });
        const cell = ws[ref] as XLSX.CellObject | undefined;
        const style = styleOf.get(ref);
        const { v, stale } = value(name, r, c);
        const z = String(cell?.z ?? 'General');
        const text = v === null ? '' : v instanceof CellError ? (GERMAN_ERROR[v.code] ?? v.code) : typeof v === 'boolean' ? (v ? 'WAHR' : 'FALSCH') : typeof v === 'string' ? v : display({ t: 'n', v, z, w: formatted(z, v) });
        if (!text && !style && !cell?.f) return null;
        return { text, ...(style && Object.keys(styles[style] ?? {}).length ? { style } : {}), ...(typeof v === 'number' ? { numeric: true } : {}), ...(cell?.f ? { formula: `=${cell.f}` } : {}), ...(stale ? { stale: true } : {}) };
      });
      cells.forEach((x, c) => sheetKeys.push(`${XLSX.utils.encode_cell({ r, c })}|${x?.text ?? ''}|${x?.formula ?? ''}|${x?.style ? JSON.stringify(styles[x.style]) : ''}`));
      rows.push({ n: r + 1, ...(h?.ht ? { height: Math.round((h.ht * 4) / 3) } : {}), cells });
    }
    const merges = (ws['!merges'] ?? []).filter((m) => m.s.r < rowCount && m.s.c < cols).map((m) => ({ row: m.s.r + 1, col: m.s.c, rows: m.e.r - m.s.r + 1, cols: Math.min(m.e.c, cols - 1) - m.s.c + 1 }));
    sheets.push({ name, widths, rows, merges, totalRows, totalCols, changed: 0 });
    keys.push(sheetKeys);
  }
  const active = Number(byTag(wbDoc, S, 'workbookView')[0]?.getAttribute('activeTab')) || 0;
  return { view: { type: 'xlsx', sheets, styles, active: Math.min(active, Math.max(sheets.length - 1, 0)) }, keys };
}

const EMPTY_KEY = /^[A-Z]+\d+\|\|\|$/;

export async function viewXlsx(bytes: Uint8Array, before?: Uint8Array): Promise<OfficeView> {
  const { view, keys } = await build(bytes);
  const old = before && (await build(before).catch(() => null));
  if (!old) return view;
  view.sheets.forEach((s, i) => {
    const at = old.view.sheets.findIndex((o) => o.name === s.name);
    const cells = s.rows.flatMap((row, r) => row.cells.map((_, c) => ({ r, c })));
    const oldKeys = at < 0 ? [] : old.keys[at]!;
    const known = new Set(oldKeys.map((k) => k.slice(0, k.indexOf('|'))));
    // Leere Zellen zählen nur, wenn vorher etwas darin stand
    const hits = changedIndexes(oldKeys, keys[i]!).filter((k) => !EMPTY_KEY.test(keys[i]![k]!) || known.has(keys[i]![k]!.split('|')[0]!));
    const filled = keys[i]!.filter((k) => !EMPTY_KEY.test(k)).length;
    s.changed = hits.length;
    // Verschobene Zeilen ändern fast jede Zelle; dann hilft eine Markierung nicht
    if (hits.length > 200 && hits.length > filled * 0.5) return;
    for (const k of hits) {
      const { r, c } = cells[k]!;
      s.rows[r]!.cells[c] = { ...(s.rows[r]!.cells[c] ?? { text: '' }), changed: true };
    }
  });
  return view;
}
