/** Lesen von DOCX, Tabellen (XLSX/XLS/ODS), PPTX, ODT/ODP, E-Mails, Bildern und alten Office-Dateien. */
import type { ExtractedDocument, ExtractOptions } from '@bh/agent-core';
import { decodeText } from '@bh/fs';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import * as XLSX from 'xlsx';
import PostalMime from 'postal-mime';
import MsgReader from '@kenjiuno/msgreader';
import { htmlToMarkdown, htmlToText } from './html.js';
import { readComments } from './word-comments.js';
import { colLetter, decodeXmlEntities, truncateText } from './util.js';

/** Maximale Zeilen pro Tabellenblatt in der Textausgabe */
export const MAX_SHEET_ROWS = 500;
const MAX_SHEET_COLS = 100;

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

// ───────────────────────── DOCX ─────────────────────────

export async function extractDocx(bytes: Uint8Array, options: ExtractOptions = {}): Promise<ExtractedDocument> {
  const warnings: string[] = [];
  // mammoth: in Node nur `buffer`, im Browser nur `arrayBuffer`
  const B = (globalThis as { Buffer?: { from(b: Uint8Array): unknown } }).Buffer;
  const input = (B ? { buffer: B.from(bytes) } : { arrayBuffer: toArrayBuffer(bytes) }) as { arrayBuffer: ArrayBuffer };
  const res = await mammoth.convertToHtml(input);
  for (const m of res.messages ?? []) {
    if (m.type === 'error') warnings.push(`Word-Konvertierung: ${m.message}`);
  }
  const md = htmlToMarkdown(res.value);
  const { text } = truncateText(md, options.maxChars);
  const comments = await readComments(bytes).catch(() => []);
  return { kind: 'docx', text, ...(warnings.length ? { warnings } : {}), ...(comments.length ? { comments } : {}) };
}

// ───────────────────────── Tabellen ─────────────────────────

function cellText(cell: XLSX.CellObject | undefined): string {
  if (cell?.t === 'z') return cell.f ? `(=${cell.f.replace(/\|/g, '\\|')}, noch nicht berechnet)` : '';
  if (!cell || cell.v === undefined || cell.v === null) return '';
  let s: string;
  // Englische Tausendertrennung („1,234.50 €“) liest sich im Deutschen falsch: dann die reine Zahl mit Einheit
  if (typeof cell.v === 'number' && /^-?\d{1,3}(,\d{3})+(\.\d+)?(\s?€)?$/.test(cell.w ?? '')) s = cell.w!.endsWith('€') ? `${cell.v} €` : String(cell.v);
  else if (cell.w !== undefined) s = cell.w;
  else if (cell.v instanceof Date) s = cell.v.toISOString().slice(0, 10);
  else s = String(cell.v);
  s = s.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|');
  if (cell.f) s += ` (=${cell.f.replace(/\|/g, '\\|')})`;
  return s;
}

export function sheetToMarkdown(ws: XLSX.WorkSheet, name: string, maxRows = MAX_SHEET_ROWS): { md: string; rows: number; cols: number } {
  const ref = ws['!ref'];
  if (!ref) return { md: `## Blatt „${name}“ (leer)`, rows: 0, cols: 0 };
  const range = XLSX.utils.decode_range(ref);
  const rows = range.e.r - range.s.r + 1;
  const cols = range.e.c - range.s.c + 1;
  const lastCol = Math.min(range.e.c, range.s.c + MAX_SHEET_COLS - 1);
  const lines: string[] = [];
  const header = ['Zeile'];
  for (let c = range.s.c; c <= lastCol; c++) header.push(colLetter(c));
  lines.push(`| ${header.join(' | ')} |`, `| ${header.map(() => '---').join(' | ')} |`);
  let shown = 0;
  let r = range.s.r;
  for (; r <= range.e.r && shown < maxRows; r++) {
    const cells: string[] = [];
    let any = false;
    for (let c = range.s.c; c <= lastCol; c++) {
      const t = cellText(ws[XLSX.utils.encode_cell({ r, c })]);
      if (t) any = true;
      cells.push(t);
    }
    if (!any) continue;
    shown++;
    lines.push(`| ${r + 1} | ${cells.join(' | ')} |`);
  }
  let md = `## Blatt „${name}“ (${rows} Zeilen × ${cols} Spalten)\n\n${lines.join('\n')}`;
  const remaining = range.e.r - r + 1;
  if (remaining > 0) md += `\n\n… weitere ${remaining} Zeilen (ab Zeile ${r + 1}) nicht angezeigt`;
  if (cols > MAX_SHEET_COLS) md += `\n\n… weitere ${cols - MAX_SHEET_COLS} Spalten nicht angezeigt`;
  return { md, rows, cols };
}

export function extractSpreadsheet(bytes: Uint8Array, options: ExtractOptions = {}): ExtractedDocument {
  const warnings: string[] = [];
  let wb: XLSX.WorkBook;
  try {
    // sheetStubs: sonst fehlen Formeln ohne gespeichertes Ergebnis, also gerade die frisch gesetzten
    wb = XLSX.read(bytes, { type: 'array', cellFormula: true, cellDates: true, cellNF: false, sheetStubs: true });
  } catch (e) {
    throw new Error(`Tabelle konnte nicht gelesen werden: ${e instanceof Error ? e.message : String(e)}`);
  }
  const sheets: { name: string; rows: number; cols: number }[] = [];
  const parts: string[] = [];
  let names = wb.SheetNames;
  if (options.sheet) {
    const found = names.find((n) => n === options.sheet) ?? names.find((n) => n.toLowerCase() === options.sheet!.toLowerCase());
    if (!found) {
      warnings.push(`Blatt „${options.sheet}“ nicht gefunden. Vorhandene Blätter: ${names.join(', ')}.`);
    } else names = [found];
  }
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    const ref = ws['!ref'];
    if (ref) {
      const r = XLSX.utils.decode_range(ref);
      sheets.push({ name, rows: r.e.r - r.s.r + 1, cols: r.e.c - r.s.c + 1 });
    } else sheets.push({ name, rows: 0, cols: 0 });
  }
  for (const name of names) {
    const { md } = sheetToMarkdown(wb.Sheets[name], name, options.maxRows);
    parts.push(md);
  }
  const { text } = truncateText(parts.join('\n\n'), options.maxChars);
  return { kind: 'xlsx', text, sheets, ...(warnings.length ? { warnings } : {}) };
}

/** CSV/TSV: Text 1:1, damit Grep & Co. funktionieren. */
export function extractPlainText(bytes: Uint8Array, ext: string, options: ExtractOptions = {}): ExtractedDocument {
  let text = decodeText(bytes);
  if (ext === 'html' || ext === 'htm') text = htmlToText(text);
  const t = truncateText(text, options.maxChars);
  return { kind: 'text', text: t.text };
}

// ───────────────────────── PPTX ─────────────────────────

function paragraphsOf(xml: string): string[] {
  const out: string[] = [];
  const re = /<a:p[ >][\s\S]*?<\/a:p>|<a:p\/>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    let s = '';
    const tre = /<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>|<a:br\s*\/>|<a:tab\s*\/>/g;
    let t: RegExpExecArray | null;
    while ((t = tre.exec(m[0]))) {
      if (t[1] !== undefined) s += decodeXmlEntities(t[1]);
      else s += t[0].startsWith('<a:br') ? '\n' : '\t';
    }
    if (s.trim()) out.push(s.trim());
  }
  return out;
}

/** Text einer Folie: Titel zuerst, dann übrige Formen. Folien-/Datums-/Fußzeilen-Platzhalter werden ausgelassen. */
function slideText(xml: string): { title: string; body: string[] } {
  let title = '';
  const body: string[] = [];
  const shapes = xml.match(/<p:sp[ >][\s\S]*?<\/p:sp>|<p:graphicFrame[ >][\s\S]*?<\/p:graphicFrame>/g) ?? [];
  for (const sp of shapes) {
    const ph = /<p:ph\b([^>]*)\/?>/.exec(sp);
    const type = ph ? /type="([^"]*)"/.exec(ph[1])?.[1] : undefined;
    if (type === 'sldNum' || type === 'dt' || type === 'ftr') continue;
    const paras = paragraphsOf(sp);
    if (!paras.length) continue;
    if ((type === 'title' || type === 'ctrTitle') && !title) title = paras.join(' ');
    else body.push(...paras);
  }
  return { title, body };
}

export async function orderedSlides(zip: JSZip): Promise<string[]> {
  const all = Object.keys(zip.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n));
  const numeric = [...all].sort((a, b) => Number(/(\d+)\.xml$/.exec(a)![1]) - Number(/(\d+)\.xml$/.exec(b)![1]));
  try {
    const pres = await zip.file('ppt/presentation.xml')?.async('string');
    const rels = await zip.file('ppt/_rels/presentation.xml.rels')?.async('string');
    if (!pres || !rels) return numeric;
    const relMap = new Map<string, string>();
    for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
      const id = /\bId="([^"]*)"/.exec(m[0])?.[1];
      const target = /\bTarget="([^"]*)"/.exec(m[0])?.[1];
      if (id && target) relMap.set(id, target.startsWith('/') ? target.slice(1) : `ppt/${target.replace(/^\.\//, '')}`);
    }
    const ordered: string[] = [];
    for (const m of pres.matchAll(/<p:sldId\b[^>]*\br:id="([^"]*)"/g)) {
      const t = relMap.get(m[1]);
      if (t && zip.file(t)) ordered.push(t);
    }
    return ordered.length ? ordered : numeric;
  } catch {
    return numeric;
  }
}

async function notesFor(zip: JSZip, slidePath: string): Promise<string> {
  const relPath = slidePath.replace('ppt/slides/', 'ppt/slides/_rels/') + '.rels';
  const rels = await zip.file(relPath)?.async('string');
  if (!rels) return '';
  const m = /<Relationship\b[^>]*Target="([^"]*notesSlide[^"]*)"/.exec(rels);
  if (!m) return '';
  const target = m[1].startsWith('/') ? m[1].slice(1) : 'ppt/' + m[1].replace(/^\.\.\//, '');
  const xml = await zip.file(target)?.async('string');
  if (!xml) return '';
  const shapes = xml.match(/<p:sp[ >][\s\S]*?<\/p:sp>/g) ?? [];
  const out: string[] = [];
  for (const sp of shapes) {
    const type = /<p:ph\b[^>]*type="([^"]*)"/.exec(sp)?.[1];
    if (type && type !== 'body') continue; // Folienbild, Foliennummer usw.
    out.push(...paragraphsOf(sp));
  }
  return out.join('\n');
}

export async function extractPptx(bytes: Uint8Array, options: ExtractOptions = {}): Promise<ExtractedDocument> {
  const zip = await JSZip.loadAsync(bytes);
  const slides = await orderedSlides(zip);
  const pageCount = slides.length;
  let from = 1;
  let to = pageCount;
  if (options.pages) {
    from = Math.max(1, Math.min(pageCount, options.pages[0]));
    to = Math.max(from, Math.min(pageCount, options.pages[1]));
  }
  const pages: { page: number; text: string }[] = [];
  for (let i = from; i <= to; i++) {
    const path = slides[i - 1];
    const xml = await zip.file(path)!.async('string');
    const { title, body } = slideText(xml);
    const notes = await notesFor(zip, path);
    let text = '';
    if (title) text += `# ${title}\n`;
    text += body.map((b) => (/\n/.test(b) ? b : `- ${b}`)).join('\n');
    if (notes) text += `\n\nNotizen: ${notes}`;
    pages.push({ page: i, text: text.trim() });
  }
  const out = pages.map((p) => `--- Folie ${p.page} ---\n${p.text}`).join('\n\n');
  const { text } = truncateText(out, options.maxChars);
  const meta: Record<string, string | number> = { Folien: pageCount };
  return { kind: 'pptx', text, pages, pageCount, metadata: meta };
}

// ───────────────────────── ODF ─────────────────────────

function odfInline(xml: string): string {
  return decodeXmlEntities(
    xml
      .replace(/<text:s(?:\s+text:c="(\d+)")?\s*\/>/g, (_, n) => ' '.repeat(n ? Number(n) : 1))
      .replace(/<text:tab\s*\/>/g, '\t')
      .replace(/<text:line-break\s*\/>/g, '\n')
      .replace(/<text:note-citation[\s\S]*?<\/text:note-citation>/g, '')
      .replace(/<[^>]+>/g, ''),
  );
}

function odfBlockText(xml: string): string {
  let s = xml;
  s = s.replace(/<text:h\b[^>]*?(?:text:outline-level="(\d+)")?[^>]*>([\s\S]*?)<\/text:h>/g, (_m, lvl, inner) => {
    return `\n\n${'#'.repeat(Math.min(6, Number(lvl) || 1))} ${odfInline(inner).trim()}\n\n`;
  });
  s = s.replace(/<text:list-item\b[^>]*>/g, '\n- ').replace(/<\/text:list-item>/g, '');
  s = s.replace(/<table:table-cell\b[^>]*?\/>/g, ' | ');
  s = s.replace(/<table:table-cell\b[^>]*>/g, '').replace(/<\/table:table-cell>/g, ' | ');
  s = s.replace(/<\/table:table-row>/g, '\n');
  s = s.replace(/<\/text:p>/g, '\n');
  // Überschriften sind bereits ersetzt; Rest-Tags entfernen, Absätze in odfInline-Manier
  s = s
    .replace(/<text:s(?:\s+text:c="(\d+)")?\s*\/>/g, (_, n) => ' '.repeat(n ? Number(n) : 1))
    .replace(/<text:tab\s*\/>/g, '\t')
    .replace(/<text:line-break\s*\/>/g, '\n')
    .replace(/<[^>]+>/g, '');
  s = decodeXmlEntities(s);
  return s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

export async function extractOdf(bytes: Uint8Array, path: string, options: ExtractOptions = {}): Promise<ExtractedDocument> {
  const zip = await JSZip.loadAsync(bytes);
  const content = await zip.file('content.xml')?.async('string');
  if (!content) throw new Error('Ungültige ODF-Datei: content.xml fehlt.');
  const bodyXml = /<office:body>([\s\S]*)<\/office:body>/.exec(content)?.[1] ?? content;
  const isPres = /\.(odp|otp)$/i.test(path) || bodyXml.includes('<office:presentation');
  if (isPres) {
    const slides = bodyXml.split(/<draw:page\b/).slice(1);
    const pageCount = slides.length;
    let from = 1;
    let to = pageCount;
    if (options.pages) {
      from = Math.max(1, Math.min(pageCount, options.pages[0]));
      to = Math.max(from, Math.min(pageCount, options.pages[1]));
    }
    const pages: { page: number; text: string }[] = [];
    for (let i = from; i <= to; i++) {
      const raw = slides[i - 1];
      pages.push({ page: i, text: odfBlockText(raw.replace(/<presentation:notes[\s\S]*?<\/presentation:notes>/g, '')) });
    }
    const out = pages.map((p) => `--- Folie ${p.page} ---\n${p.text}`).join('\n\n');
    return { kind: 'odf', text: truncateText(out, options.maxChars).text, pages, pageCount };
  }
  return { kind: 'odf', text: truncateText(odfBlockText(bodyXml), options.maxChars).text };
}

// ───────────────────────── E-Mail ─────────────────────────

function fmtAddr(a: { name?: string; address?: string } | undefined): string {
  if (!a) return '';
  if (a.name && a.address) return `${a.name} <${a.address}>`;
  return a.address || a.name || '';
}

function formatMail(h: { from?: string; to?: string; cc?: string; date?: string; subject?: string }, body: string, attachments: string[]): string {
  const lines: string[] = [];
  if (h.from) lines.push(`Von: ${h.from}`);
  if (h.to) lines.push(`An: ${h.to}`);
  if (h.cc) lines.push(`Cc: ${h.cc}`);
  if (h.date) lines.push(`Datum: ${h.date}`);
  lines.push(`Betreff: ${h.subject ?? '(kein Betreff)'}`);
  let out = lines.join('\n') + '\n\n' + body.trim();
  if (attachments.length) out += `\n\nAnhänge (${attachments.length}):\n` + attachments.map((a) => `- ${a}`).join('\n');
  return out;
}

export async function extractEml(bytes: Uint8Array, options: ExtractOptions = {}): Promise<ExtractedDocument> {
  const mail = await PostalMime.parse(bytes);
  const body = mail.text?.trim() ? mail.text : mail.html ? htmlToText(mail.html) : '';
  const atts = (mail.attachments ?? []).map((a) => {
    const size = a.content ? (typeof a.content === 'string' ? a.content.length : a.content.byteLength) : 0;
    return `${a.filename ?? '(ohne Namen)'} (${a.mimeType}${size ? `, ${formatSize(size)}` : ''})`;
  });
  const text = formatMail(
    {
      from: fmtAddr(mail.from),
      to: (mail.to ?? []).map(fmtAddr).join(', '),
      cc: (mail.cc ?? []).map(fmtAddr).join(', '),
      date: mail.date ? formatDate(mail.date) : undefined,
      subject: mail.subject,
    },
    body,
    atts,
  );
  const metadata: Record<string, string | number> = {};
  if (mail.subject) metadata['Betreff'] = mail.subject;
  if (mail.from?.address) metadata['Von'] = mail.from.address;
  return { kind: 'email', text: truncateText(text, options.maxChars).text, metadata };
}

export function extractMsg(bytes: Uint8Array, options: ExtractOptions = {}): ExtractedDocument {
  const reader = new MsgReader(toArrayBuffer(bytes));
  const d = reader.getFileData();
  if (d.error) throw new Error(`MSG konnte nicht gelesen werden: ${d.error}`);
  const rec = d.recipients ?? [];
  const names = (type: string) =>
    rec
      .filter((r) => (r.recipType ?? 'to') === type)
      .map((r) => (r.name && r.smtpAddress ? `${r.name} <${r.smtpAddress}>` : r.smtpAddress || r.email || r.name || ''))
      .filter(Boolean)
      .join(', ');
  const body = d.body?.trim() ? d.body : d.bodyHtml ? htmlToText(d.bodyHtml) : '';
  const atts = (d.attachments ?? []).map((a) => `${a.fileName ?? a.name ?? '(ohne Namen)'}${a.contentLength ? ` (${formatSize(a.contentLength)})` : ''}`);
  const date = d.messageDeliveryTime ?? d.clientSubmitTime ?? d.creationTime;
  const text = formatMail(
    {
      from: d.senderName && d.senderEmail ? `${d.senderName} <${d.senderEmail}>` : d.senderEmail || d.senderName,
      to: names('to'),
      cc: names('cc'),
      date: date ? formatDate(date) : undefined,
      subject: d.subject,
    },
    body,
    atts,
  );
  const metadata: Record<string, string | number> = {};
  if (d.subject) metadata['Betreff'] = d.subject;
  return { kind: 'email', text: truncateText(text, options.maxChars).text, metadata };
}

function formatSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function formatDate(d: string): string {
  const t = new Date(d);
  return Number.isNaN(t.getTime()) ? d : t.toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Berlin' });
}

// ───────────────────────── Bilder ─────────────────────────

export function imageSize(b: Uint8Array): { width: number; height: number; type: string } | undefined {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length > 24 && b[0] === 0x89 && b[1] === 0x50) return { type: 'PNG', width: dv.getUint32(16), height: dv.getUint32(20) };
  if (b.length > 10 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return { type: 'GIF', width: dv.getUint16(6, true), height: dv.getUint16(8, true) };
  if (b.length > 26 && b[0] === 0x42 && b[1] === 0x4d) return { type: 'BMP', width: Math.abs(dv.getInt32(18, true)), height: Math.abs(dv.getInt32(22, true)) };
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) {
        i++;
        continue;
      }
      const marker = b[i + 1];
      if (marker === 0xff) {
        i++;
        continue;
      }
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { type: 'JPEG', height: dv.getUint16(i + 5), width: dv.getUint16(i + 7) };
      }
      if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
        i += 2;
        continue;
      }
      i += 2 + dv.getUint16(i + 2);
    }
  }
  return undefined;
}

export function extractImage(bytes: Uint8Array): ExtractedDocument {
  const size = imageSize(bytes);
  const metadata: Record<string, string | number> = { Bytes: bytes.length };
  if (size) {
    metadata['Breite'] = size.width;
    metadata['Höhe'] = size.height;
    metadata['Format'] = size.type;
  }
  return { kind: 'image', text: '', needsOcr: true, metadata, warnings: ['Bilddatei ohne Textebene: Inhalt über Bildverständnis oder OCR erfassen.'] };
}

// ───────────────────────── Alte Office-Dateien ─────────────────────────

/** Notlösung: druckbare Zeichenfolgen aus einer OLE2-Datei (.doc). */
export function roughLegacyText(b: Uint8Array): string {
  // 8-Bit (Word „komprimiert“, Windows-1252)
  const cp = new TextDecoder('windows-1252');
  const runs8: string[] = [];
  let start = -1;
  const flush8 = (end: number) => {
    if (start >= 0 && end - start >= 16) runs8.push(cp.decode(b.subarray(start, end)));
    start = -1;
  };
  for (let i = 0; i < b.length; i++) {
    const c = b[i];
    const ok = (c >= 0x20 && c <= 0x7e) || c >= 0xa0 || c === 0x0d || c === 0x0a || c === 0x09 || c === 0x07;
    if (ok) {
      if (start < 0) start = i;
    } else flush8(i);
  }
  flush8(b.length);
  // UTF-16LE
  const runs16: string[] = [];
  let cur = '';
  for (let i = 0; i + 1 < b.length; i += 2) {
    const lo = b[i];
    const hi = b[i + 1];
    const code = lo | (hi << 8);
    const ok = (code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0x24f) || code === 0x20ac || code === 0x0d || code === 0x09;
    if (ok) cur += String.fromCharCode(code);
    else {
      if (cur.length >= 16) runs16.push(cur);
      cur = '';
    }
  }
  if (cur.length >= 16) runs16.push(cur);
  const len = (a: string[]) => a.reduce((n, s) => n + s.length, 0);
  const chosen = len(runs16) > len(runs8) ? runs16 : runs8;
  return chosen
    .join('\n')
    .replace(/\r\n?|\u0007/g, '\n')
    .split('\n')
    .filter((l) => l.trim() && !/^(Root Entry|WordDocument|SummaryInformation|DocumentSummaryInformation|CompObj|Microsoft Word|MSWordDoc|Word\.Document)/.test(l.trim()))
    .join('\n');
}

export function extractLegacy(bytes: Uint8Array, ext: string, options: ExtractOptions = {}): ExtractedDocument {
  const warnings = [
    ext === 'ppt' || ext === 'pps'
      ? 'Altes PowerPoint-Format (.ppt) wird nicht unterstützt: Bitte in PowerPoint öffnen und als PPTX speichern.'
      : 'Altes Word-Format (.doc) wird nicht unterstützt: Bitte in Word öffnen und als DOCX speichern.',
  ];
  let text = '';
  if (ext === 'doc' || ext === 'dot') {
    text = roughLegacyText(bytes);
    if (text) warnings.push('Der Text wurde nur grob aus der Binärdatei gewonnen (Notlösung): Formatierung und Tabellen fehlen, Fehler sind möglich.');
  }
  return { kind: 'legacy-office', text: truncateText(text, options.maxChars).text, warnings };
}
