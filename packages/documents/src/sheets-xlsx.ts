/**
 * Neue Blätter und Diagramme für bestehende Excel-Dateien. Gebaut werden sie wie bei neuen Mappen (create-xlsx.ts),
 * mit den vorhandenen Blättern als Unterlage, und dann samt Formaten in die Datei übernommen.
 */
import type { OfficeEditResult, OfficeEditSpec, SheetCell } from '@bh/agent-core';
import JSZip from 'jszip';
import { createXlsx } from './create-xlsx.js';
import { byTag, childEls, type El, firstChild, parse, R, recalcOnOpen, resolvePath, S, serialize } from './edit-office.js';
import { CellError } from './formula.js';
import { at, Book, formula, recalculate } from './grid-xlsx.js';

const XDR = 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing';
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
const RELS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const TYPES = 'http://schemas.openxmlformats.org/package/2006/content-types';
const relFile = (path: string) => path.replace(/([^/]+)$/, '_rels/$1.rels');
/** Standardzeile in EMU */
const ROW = 17 * 12_700;

function rowsOf(book: Book, s: Book['sheets'][number]): SheetCell[][] {
  const rows: SheetCell[][] = [];
  for (const c of byTag(s.data, S, 'c')) {
    const p = at(c);
    const f = formula(c);
    const v = book.text(c);
    if (v === null && !f) continue;
    while (rows.length <= p.row) rows.push([]);
    const row = rows[p.row]!;
    while (row.length < p.col) row.push(null);
    row[p.col] = f ? { f } : v instanceof CellError ? v.code : v;
  }
  return rows;
}

/** Hausfarbe und Schrift der vorhandenen Tabellenköpfe */
async function look(book: Book): Promise<{ accent?: string; font?: string }> {
  const xml = await book.zip.file('xl/styles.xml')?.async('string');
  if (!xml) return {};
  const root = parse(xml).documentElement as El;
  const list = (n: string) => childEls(firstChild(root, S, n) ?? root);
  for (const s of book.sheets) for (const c of byTag(s.data, S, 'c').slice(0, 60)) {
    const xf = list('cellXfs')[Number(c.getAttribute('s') ?? 0)];
    const fill = xf && list('fills')[Number(xf.getAttribute('fillId'))];
    const rgb = fill && byTag(fill, S, 'fgColor')[0]?.getAttribute('rgb')?.slice(-6);
    const font = xf && list('fonts')[Number(xf.getAttribute('fontId'))];
    const name = font && firstChild(font, S, 'name')?.getAttribute('val');
    // Kopfzeilen sind kräftig gefärbt; ein blasser Streifen taugt nicht als Hausfarbe
    if (rgb && [0, 2, 4].reduce((n, i) => n + parseInt(rgb.slice(i, i + 2), 16), 0) < 560) return { accent: `#${rgb}`, font: name ?? undefined };
  }
  const plain = list('fonts')[0];
  return { font: (plain && firstChild(plain, S, 'name')?.getAttribute('val')) ?? undefined };
}

/** Formate der neuen Mappe an die vorhandenen anhängen; liefert die neue Nummer eines Zellformats */
async function mergeStyles(book: Book, made: JSZip): Promise<(s: string) => string> {
  const path = 'xl/styles.xml';
  const [oldXml, newXml] = await Promise.all([book.zip.file(path)?.async('string'), made.file(path)!.async('string')]);
  if (!oldXml) {
    book.zip.file(path, newXml);
    return (s) => s;
  }
  const doc = parse(oldXml);
  const root = doc.documentElement as El;
  const add = parse(newXml).documentElement as El;
  const append = (name: string, change?: (e: El) => void): number => {
    let list = firstChild(root, S, name);
    const items = childEls(firstChild(add, S, name) ?? (add.ownerDocument!.createElement('x') as El));
    if (!list) {
      if (!items.length) return 0;
      list = root.insertBefore(doc.createElementNS(S, root.prefix ? `${root.prefix}:${name}` : name), root.firstChild) as El;
    }
    const start = childEls(list).length;
    for (const x of items) {
      const c = doc.importNode(x, true) as El;
      change?.(c);
      list.appendChild(c);
    }
    list.setAttribute('count', String(childEls(list).length));
    return start;
  };
  const known = byTag(root, S, 'numFmt');
  let free = Math.max(163, ...known.map((f) => Number(f.getAttribute('numFmtId')) || 0));
  const formats = new Map<string, string>();
  append('numFmts', (f) => {
    const id = String(++free);
    formats.set(f.getAttribute('numFmtId')!, id);
    f.setAttribute('numFmtId', id);
  });
  const [fonts, fills, borders] = [append('fonts'), append('fills'), append('borders')];
  const xfs = append('cellXfs', (x) => {
    for (const [n, by] of [['fontId', fonts], ['fillId', fills], ['borderId', borders]] as const) x.setAttribute(n, String(Number(x.getAttribute(n)) + by));
    x.setAttribute('numFmtId', formats.get(x.getAttribute('numFmtId')!) ?? x.getAttribute('numFmtId')!);
  });
  book.zip.file(path, serialize(doc));
  return (s) => String(Number(s) + xfs);
}

const free = (zip: JSZip, dir: string, name: string) => {
  for (let i = 1; ; i++) if (!zip.file(`${dir}/${name}${i}.xml`)) return `${dir}/${name}${i}.xml`;
};

async function contentType(book: Book, part: string, type: string) {
  await book.edit('[Content_Types].xml', (doc) => {
    const o = doc.createElementNS(TYPES, 'Override') as El;
    o.setAttribute('PartName', `/${part}`);
    o.setAttribute('ContentType', type);
    doc.documentElement.appendChild(o);
  });
}

async function relate(book: Book, from: string, type: string, target: string): Promise<string> {
  const file = relFile(from);
  if (!book.zip.file(file)) book.zip.file(file, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${PKG}"/>`);
  let id = '';
  await book.edit(file, (doc) => {
    const used = new Set(childEls(doc.documentElement as El).map((r) => r.getAttribute('Id')));
    for (let i = 1; used.has((id = `rId${i}`)); ) i++;
    const r = doc.createElementNS(PKG, 'Relationship') as El;
    for (const [k, v] of Object.entries({ Id: id, Type: `${RELS}/${type}`, Target: `/${target}` })) r.setAttribute(k, v);
    doc.documentElement.appendChild(r);
  });
  return id;
}

/** Diagramme aus der gebauten Mappe in eine Zeichnung übernehmen, unterhalb der vorhandenen */
async function takeCharts(book: Book, made: JSZip, source: string, drawing: string, below: number): Promise<void> {
  const from = `xl/drawings/${source}`;
  const rels = new Map(childEls(parse(await made.file(relFile(from))!.async('string')).documentElement as El).map((r) => [r.getAttribute('Id'), resolvePath(from, r.getAttribute('Target')!)]));
  const src = parse(await made.file(from)!.async('string'));
  const anchors = childEls(src.documentElement as El);
  const first = Math.min(...anchors.map((a) => Number(byTag(a, XDR, 'row')[0]!.textContent)));
  for (const a of anchors) {
    const chart = Array.from(a.getElementsByTagName('*') as unknown as ArrayLike<El>).find((e) => e.localName === 'chart')!;
    const part = free(book.zip, 'xl/charts', 'chart');
    book.zip.file(part, await made.file(rels.get(chart.getAttributeNS(R, 'id'))!)!.async('string'));
    await contentType(book, part, 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml');
    chart.setAttributeNS(R, 'r:id', await relate(book, drawing, 'chart', part));
    const row = byTag(a, XDR, 'row')[0]!;
    if (below > first) row.textContent = String(Number(row.textContent) + below - first);
    await book.edit(drawing, (doc) => {
      const c = doc.importNode(a, true) as El;
      const ids = Array.from(doc.getElementsByTagName('*') as unknown as ArrayLike<El>).filter((e) => e.localName === 'cNvPr').map((e) => Number(e.getAttribute('id')) || 0);
      byTag(c, XDR, 'cNvPr')[0]?.setAttribute('id', String(Math.max(1, ...ids) + 1));
      doc.documentElement.appendChild(c);
    });
  }
}

const EMPTY_DRAWING = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<xdr:wsDr xmlns:xdr="${XDR}" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${RELS}"/>`;

/** Reihenfolge der Elemente, die in einem Blatt auf drawing folgen dürfen */
const AFTER_DRAWING = ['legacyDrawing', 'legacyDrawingHF', 'drawingHF', 'picture', 'oleObjects', 'controls', 'webPublishItems', 'tableParts', 'extLst'];

export async function addSheets(bytes: Uint8Array, spec: OfficeEditSpec): Promise<OfficeEditResult> {
  const book = await Book.open(bytes);
  const add = spec.addSheets ?? [];
  const names = book.sheets.map((s) => s.name);
  for (const s of add) if (names.some((n) => n.toLowerCase() === s.name.trim().toLowerCase())) throw new Error(`Das Blatt „${s.name}“ gibt es schon. Ändere es mit cells, insert_rows oder add_charts, oder nimm einen anderen Namen.`);
  const wanted = new Map<string, NonNullable<OfficeEditSpec['addCharts']>>();
  for (const { sheet, ...chart } of spec.addCharts ?? []) {
    const name = sheet === undefined && names.length === 1 ? names[0] : names.find((n) => n.toLowerCase() === sheet?.trim().toLowerCase());
    if (!name) throw new Error(sheet ? `Tabellenblatt „${sheet}“ gibt es nicht. Vorhanden: ${names.join(', ')}. Diagramme für ein neues Blatt gehören dort in charts.` : `Die Mappe hat mehrere Blätter (${names.join(', ')}). Nenne für add_charts das Blatt mit sheet.`);
    wanted.set(name, [...(wanted.get(name) ?? []), chart]);
  }
  const made = await JSZip.loadAsync(await createXlsx([...book.sheets.map((s) => ({ name: s.name, rows: rowsOf(book, s), charts: wanted.get(s.name) })), ...add], await look(book)));
  const changes: OfficeEditResult['changes'] = [];
  const drawingOf = async (i: number) => /drawings\/(drawing\d+\.xml)/.exec((await made.file(`xl/worksheets/_rels/sheet${i + 1}.xml.rels`)?.async('string')) ?? '')?.[1];
  const newDrawing = async (sheet: string) => {
    const part = free(book.zip, 'xl/drawings', 'drawing');
    book.zip.file(part, EMPTY_DRAWING);
    await contentType(book, part, 'application/vnd.openxmlformats-officedocument.drawing+xml');
    return { part, id: await relate(book, sheet, 'drawing', part) };
  };

  for (const [i, s] of book.sheets.entries()) {
    const source = await drawingOf(i);
    if (!source) continue;
    let drawing = (await book.parts(s.path)).find((p) => p.type === 'drawing')?.path;
    let below = 0;
    if (drawing) {
      const doc = parse(await book.zip.file(drawing)!.async('string'));
      for (const a of childEls(doc.documentElement as El)) {
        const row = (n: string) => Number(byTag(firstChild(a, XDR, n) ?? a, XDR, 'row')[0]?.textContent ?? 0);
        below = Math.max(below, (firstChild(a, XDR, 'to') ? row('to') : row('from') + Math.ceil(Number(firstChild(a, XDR, 'ext')?.getAttribute('cy') ?? 0) / ROW)) + 2);
      }
    } else {
      const d = await newDrawing(s.path);
      drawing = d.part;
      const root = s.doc.documentElement as El;
      const el = s.doc.createElementNS(S, root.prefix ? `${root.prefix}:drawing` : 'drawing') as El;
      el.setAttributeNS(R, 'r:id', d.id);
      root.insertBefore(el, childEls(root).find((e) => AFTER_DRAWING.includes(e.localName!)) ?? null);
    }
    await takeCharts(book, made, source, drawing, below);
    for (const c of wanted.get(s.name)!) changes.push({ where: `${s.name}, Diagramm eingefügt`, before: '', after: c.title ?? c.type });
  }

  if (add.length) {
    const style = await mergeStyles(book, made);
    const madeNames = byTag(parse(await made.file('xl/workbook.xml')!.async('string')), S, 'sheet').map((s) => s.getAttribute('name')!);
    const holder = byTag(book.wb, S, 'sheets')[0]!;
    for (const [k, s] of add.entries()) {
      const i = book.sheets.length + k;
      const doc = parse(await made.file(`xl/worksheets/sheet${i + 1}.xml`)!.async('string'));
      const root = doc.documentElement as El;
      for (const e of [...byTag(doc, S, 'c'), ...byTag(doc, S, 'row'), ...byTag(doc, S, 'col')]) {
        const a = e.localName === 'col' ? 'style' : 's';
        if (e.getAttribute(a)) e.setAttribute(a, style(e.getAttribute(a)!));
      }
      for (const v of byTag(doc, S, 'sheetView')) v.removeAttribute('tabSelected');
      const part = free(book.zip, 'xl/worksheets', 'sheet');
      book.zip.file(part, '');
      await contentType(book, part, 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml');
      const source = await drawingOf(i);
      const drawing = firstChild(root, S, 'drawing');
      if (source && drawing) {
        const d = await newDrawing(part);
        drawing.setAttributeNS(R, 'r:id', d.id);
        await takeCharts(book, made, source, d.part, 0);
      }
      const el = book.wb.createElementNS(S, holder.prefix ? `${holder.prefix}:sheet` : 'sheet') as El;
      el.setAttribute('name', madeNames[i]!);
      el.setAttribute('sheetId', String(Math.max(0, ...childEls(holder).map((x) => Number(x.getAttribute('sheetId')) || 0)) + 1));
      const root2 = book.rels.documentElement as El;
      const used = new Set(childEls(root2).map((r) => r.getAttribute('Id')));
      let id = '';
      for (let n = 1; used.has((id = `rId${n}`)); ) n++;
      const rel = book.rels.createElementNS(PKG, 'Relationship') as El;
      for (const [a, v] of Object.entries({ Id: id, Type: `${RELS}/worksheet`, Target: `/${part}` })) rel.setAttribute(a, v);
      root2.appendChild(rel);
      el.setAttributeNS(R, 'r:id', id);
      holder.appendChild(el);
      book.sheets.push({ name: madeNames[i]!, path: part, doc, data: byTag(doc, S, 'sheetData')[0]! });
      changes.push({ where: `Blatt „${madeNames[i]}“ angelegt`, before: '', after: `${s.rows.length} Zeilen${s.charts?.length ? `, ${s.charts.length} Diagramm${s.charts.length > 1 ? 'e' : ''}` : ''}` });
    }
  }
  await recalculate(book);
  for (const s of book.sheets) book.zip.file(s.path, serialize(s.doc));
  book.zip.file('xl/_rels/workbook.xml.rels', serialize(book.rels));
  await recalcOnOpen(book.zip, book.wb, book.rels);
  const shown = add.length ? book.sheets.at(-1)! : undefined;
  const grid = shown && rowsOf(book, shown).slice(0, 40).map((r, y) => `${y + 1}: ${r.map((v, x) => { const c = byTag(shown.data, S, 'c').find((e) => at(e).row === y && at(e).col === x); const now = c ? book.text(c) : v; return now === null ? '' : now instanceof CellError ? now.code : String(typeof now === 'number' ? Math.round(now * 1e6) / 1e6 : now); }).join(' | ')}`).join('\n');
  return { bytes: await book.zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }), changes, warnings: [], ...(grid ? { grid } : {}) };
}
