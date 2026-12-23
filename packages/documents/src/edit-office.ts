/**
 * Gezielte Änderungen an bestehenden Word- (.docx) und Excel-Dateien (.xlsx). PowerPoint: edit-pptx.ts.
 *
 * Bearbeitet wird direkt das XML im ZIP: Alles, was nicht geändert wird (Layout, Formatvorlagen,
 * Kopf-/Fußzeilen, Bilder, Formeln, Zellformate), bleibt Byte für Byte erhalten.
 *
 * Word: Textstellen ersetzen — auch wenn Word den Text auf mehrere „Runs“ verteilt hat. Die Ersetzung
 * übernimmt die Formatierung der ersten betroffenen Stelle. Optional als Änderungsverfolgung
 * (w:del/w:ins), die man in Word annehmen oder ablehnen kann.
 *
 * Excel: Zellwerte und Formeln setzen; das Zellformat (Stil) bleibt. Formeln werden beim nächsten Öffnen
 * in Excel neu berechnet.
 */
import { type OfficeEditResult, type OfficeEditSpec, wordHunks } from '@bh/agent-core';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import JSZip from 'jszip';
import { editXlsxGrid } from './grid-xlsx.js';
import { addSheets } from './sheets-xlsx.js';
import { editWordTable } from './table-word.js';
import { addComments } from './word-comments.js';

export const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
export const S = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
export const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const XML_NS = 'http://www.w3.org/XML/1998/namespace';

export type El = Element;

export function parse(xml: string): Document {
  const errors: string[] = [];
  const doc = new DOMParser({ errorHandler: { warning: () => {}, error: (msg: string) => void errors.push(msg), fatalError: (msg: string) => void errors.push(msg) } }).parseFromString(xml, 'text/xml');
  if (errors.length) throw new Error(`Die Datei ist beschädigt (XML): ${errors[0]}`);
  return doc as unknown as Document;
}

export const serialize = (doc: Document) => new XMLSerializer().serializeToString(doc as never);

export function byTag(root: Document | El, ns: string, name: string): El[] {
  return Array.from(root.getElementsByTagNameNS(ns, name) as unknown as ArrayLike<El>);
}

export function childEls(el: El): El[] {
  return Array.from(el.childNodes as unknown as ArrayLike<Node>).filter((n): n is El => n.nodeType === 1);
}

export function firstChild(el: El, ns: string, name: string): El | undefined {
  return childEls(el).find((c) => c.namespaceURI === ns && c.localName === name);
}

export function setText(doc: Document, el: El, text: string): void {
  while (el.firstChild) el.removeChild(el.firstChild);
  el.appendChild(doc.createTextNode(text));
  if (/^\s|\s$|\s\s/.test(text)) el.setAttributeNS(XML_NS, 'xml:space', 'preserve');
}

function textEl(doc: Document, ns: string, qname: string, text: string): El {
  const el = doc.createElementNS(ns, qname) as El;
  el.appendChild(doc.createTextNode(text));
  el.setAttributeNS(XML_NS, 'xml:space', 'preserve');
  return el;
}

// ───────────────────────── Word ─────────────────────────

export interface Seg {
  t: El;
  start: number;
  len: number;
}

/** w:t-Elemente, die direkt zu diesem Absatz gehören (nicht zu einem verschachtelten Absatz in einem Textfeld) */
export function segments(p: El): Seg[] {
  const segs: Seg[] = [];
  let pos = 0;
  for (const t of byTag(p, W, 't')) {
    let a: Node | null = t.parentNode;
    while (a && !(a.nodeType === 1 && (a as El).namespaceURI === W && (a as El).localName === 'p')) a = a.parentNode;
    if (a !== p) continue;
    const len = (t.textContent ?? '').length;
    segs.push({ t, start: pos, len });
    pos += len;
  }
  return segs;
}

export const paragraphText = (p: El) =>
  segments(p)
    .map((s) => s.t.textContent ?? '')
    .join('');

export function findAll(hay: string, needle: string, from = 0): number[] {
  const out: number[] = [];
  for (let i = hay.indexOf(needle, from); i >= 0; i = hay.indexOf(needle, i + needle.length)) out.push(i);
  return out;
}

/** Markdown-Zeichen, die Read bei Word-Dateien einfügt, aber nicht im Dokument stehen */
export function stripMarkdown(s: string): string {
  return s
    .replace(/\\([\\`*_{}[\]()#+\-.!>|])/g, '$1')
    .replace(/\*\*|__/g, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*]\s+/gm, '');
}

/** Unsichtbare Zeichen für „ab hier fett“ und den ersetzten Bereich, bis bold() sie in Formatierung umsetzt */
const [B_ON, B_OFF, R_ON, R_OFF] = ['\uE000', '\uE001', '\uE002', '\uE003'];
const MARKS = /[\uE000-\uE003]/g;

/** **fett** im neuen Text wird Formatierung; tidy räumt den Rest auf */
function markBold(s: string, tidy: (s: string) => string = (x) => x.replace(/\*\*|__/g, '')): string {
  const marked = tidy(s.replace(/\*\*(?=\S)([^*\n]+?)\*\*/g, `${B_ON}$1${B_OFF}`));
  return marked.includes(B_ON) ? `${R_ON}${marked}${R_OFF}` : marked;
}

interface ParagraphStyles {
  /** Kennungen der Überschriften Ebene 1 bis 6 */
  headings: string[];
  bullet?: string;
  /** Aufzählung (w:numId), falls die Vorlage selbst kein Zeichen mitbringt */
  bulletNum?: string;
}

/** Die erste Liste im Dokument, deren oberste Ebene ein Zeichen statt einer Zahl hat */
async function bulletNum(zip: JSZip): Promise<string | undefined> {
  const xml = await zip.file('word/numbering.xml')?.async('string');
  if (!xml) return undefined;
  const doc = parse(xml);
  const val = (el: El | undefined) => el?.getAttributeNS(W, 'val');
  const bullets = new Set(byTag(doc, W, 'abstractNum').filter((a) => val(firstChild(byTag(a, W, 'lvl')[0] ?? a, W, 'numFmt')) === 'bullet').map((a) => a.getAttributeNS(W, 'abstractNumId')));
  return byTag(doc, W, 'num').find((n) => bullets.has(val(firstChild(n, W, 'abstractNumId')) ?? null))?.getAttributeNS(W, 'numId') ?? undefined;
}

async function paragraphStyles(zip: JSZip): Promise<ParagraphStyles> {
  const xml = await zip.file('word/styles.xml')?.async('string');
  const byName = new Map(xml ? byTag(parse(xml), W, 'style').filter((s) => s.getAttributeNS(W, 'type') === 'paragraph').map((s) => [(firstChild(s, W, 'name')?.getAttributeNS(W, 'val') ?? '').toLowerCase(), s.getAttributeNS(W, 'styleId') ?? '']) : []);
  const bullet = byName.get('list bullet') ?? byName.get('aufzählungszeichen');
  const own = xml && bullet && byTag(parse(xml), W, 'style').find((s) => s.getAttributeNS(W, 'styleId') === bullet);
  return {
    headings: [1, 2, 3, 4, 5, 6].map((n) => byName.get(`heading ${n}`) ?? byName.get(`überschrift ${n}`) ?? ''),
    bullet,
    bulletNum: own && !byTag(own, W, 'numPr').length ? await bulletNum(zip) : undefined,
  };
}

/** „§ 6 Schluss“ → „§ 7 Schluss“: gleiche Zählweise und nicht kleiner, oder derselbe Text mit anderer Nummer */
function sameHeading(before: string, now: string): boolean {
  const read = (s: string) => /^\s*(§+|art(?:ikel|\.)|abschnitt|kapitel|teil|anlage|)\s*(\d+(?:\.\d+)*)([.):]?)\s+(.+)$/i.exec(s.trim());
  const [a, b] = [read(before), read(now)];
  if (!a || !b || now.length > 100) return false;
  if (a[4]!.trim().toLowerCase() === b[4]!.trim().toLowerCase()) return true;
  const last = (n: string) => Number(n.split('.').at(-1));
  return a[1]!.toLowerCase() === b[1]!.toLowerCase() && a[3] === b[3] && a[2]!.split('.').length === b[2]!.split('.').length && last(b[2]!) >= last(a[2]!) && !/[.;,:]$/.test(b[4]!);
}

class WordEditor {
  private nextId: number;
  private readonly date = new Date().toISOString().replace(/\.\d+Z$/, 'Z');

  constructor(
    private readonly doc: Document,
    xml: string,
    private readonly author: string,
  ) {
    let max = 0;
    for (const m of xml.matchAll(/w:id="(\d+)"/g)) max = Math.max(max, Number(m[1]));
    this.nextId = max + 1;
  }

  paragraphs(): El[] {
    return byTag(this.doc, W, 'p');
  }

  /** Ersetzt [a, b) im Absatz direkt */
  replaceDirect(p: El, a: number, b: number, replace: string): void {
    let first = true;
    for (const s of segments(p)) {
      if (s.start + s.len <= a || s.start >= b) continue;
      const text = s.t.textContent ?? '';
      const from = Math.max(a, s.start) - s.start;
      const to = Math.min(b, s.start + s.len) - s.start;
      setText(this.doc, s.t, text.slice(0, from) + (first ? replace : '') + text.slice(to));
      first = false;
    }
  }

  /** Ersetzt wie replaceDirect, aber bei gemischter Formatierung nur die geänderten Wörter, damit Fettes fett bleibt und Normales normal */
  replaceKept(p: El, a: number, b: number, replace: string): void {
    const hit = segments(p).filter((s) => s.start + s.len > a && s.start < b);
    const look = (s: Seg) => {
      const rPr = s.t.parentNode && firstChild(s.t.parentNode as El, W, 'rPr');
      return rPr ? new XMLSerializer().serializeToString(rPr as never) : '';
    };
    if (replace.includes(R_ON)) {
      this.replaceDirect(p, a, b, replace);
      this.bold(p);
      return;
    }
    if (replace.includes('\n') || new Set(hit.map(look)).size < 2) return this.replaceDirect(p, a, b, replace);
    const old = paragraphText(p).slice(a, b);
    const hunks = wordHunks(old, replace);
    if (hunks.length === 1 && hunks[0]!.to - hunks[0]!.from === old.length) {
      // Ganz neuer Text: Er bekommt das Aussehen, das bisher überwog
      const len = (s: Seg) => Math.min(b, s.start + s.len) - Math.max(a, s.start);
      const main = hit.reduce((x, y) => (len(y) > len(x) ? y : x));
      const parts = hit.map((s) => [s, Math.max(a, s.start), Math.min(b, s.start + s.len)] as const);
      for (const [s, from, to] of parts.reverse()) this.replaceDirect(p, from, to, s === main ? replace : '');
      return;
    }
    for (const h of hunks.reverse()) {
      if (h.to > h.from) this.replaceDirect(p, a + h.from, a + h.to, h.text);
      else {
        // Reine Einfügung: ans Ende der Stelle davor, am Anfang vor die erste
        const at = a + h.from;
        const s = segments(p).find((x) => x.len && x.start < at && x.start + x.len >= at) ?? segments(p).find((x) => x.start === at);
        if (s) setText(this.doc, s.t, (s.t.textContent ?? '').slice(0, at - s.start) + h.text + (s.t.textContent ?? '').slice(at - s.start));
      }
    }
  }

  /** Setzt die Zeichen aus markBold in Formatierung um: Im ersetzten Bereich ist nur fett, was so ausgezeichnet war */
  private bold(p: El): void {
    const doc = this.doc;
    let [inside, on] = [false, false];
    for (const s of segments(p)) {
      const text = s.t.textContent ?? '';
      if (!inside && !/[\uE000-\uE003]/.test(text)) continue;
      const run = s.t.parentNode as El;
      const pieces: { text: string; inside: boolean; on: boolean }[] = [];
      for (const part of text.split(/([\uE000-\uE003])/)) {
        if (part === R_ON) inside = true;
        else if (part === R_OFF) inside = false;
        else if (part === B_ON) on = true;
        else if (part === B_OFF) on = false;
        else if (part) pieces.push({ text: part, inside, on });
      }
      if (run?.localName !== 'r' || run.namespaceURI !== W) {
        setText(doc, s.t, text.replace(MARKS, ''));
        continue;
      }
      // Was im selben Lauf neben dem Text steht (Tabulator, Bild), bleibt beim ersten bzw. letzten Stück
      const kids = childEls(run).filter((c) => c.localName !== 'rPr');
      const at = kids.indexOf(s.t);
      const rPr = firstChild(run, W, 'rPr');
      (pieces.length ? pieces : [{ text: '', inside: false, on: false }]).forEach((piece, i, all) => {
        const r = doc.createElementNS(W, 'w:r') as El;
        const look = (rPr ? rPr.cloneNode(true) : doc.createElementNS(W, 'w:rPr')) as El;
        if (piece.inside) {
          for (const c of childEls(look)) if (c.namespaceURI === W && (c.localName === 'b' || c.localName === 'bCs')) look.removeChild(c);
          if (piece.on) {
            // Reihenfolge laut Schema: Vorlage und Schriftart stehen vor fett
            const next = childEls(look).find((c) => c.localName !== 'rStyle' && c.localName !== 'rFonts') ?? null;
            look.insertBefore(doc.createElementNS(W, 'w:b'), next);
          }
        }
        if (childEls(look).length) r.appendChild(look);
        if (i === 0) for (const k of kids.slice(0, at)) r.appendChild(k);
        r.appendChild(textEl(doc, W, 'w:t', piece.text));
        if (i === all.length - 1) for (const k of kids.slice(at + 1)) r.appendChild(k);
        run.parentNode!.insertBefore(r, run);
      });
      run.parentNode!.removeChild(run);
    }
  }

  /** Ersetzt [a, b) im Absatz als Änderungsverfolgung; a === b fügt nur ein */
  replaceTracked(p: El, a: number, b: number, replace: string): void {
    const doc = this.doc;
    const all = segments(p);
    const hit = a === b ? all.filter((s) => s.start <= a && s.start + s.len >= a).slice(0, 1) : all.filter((s) => s.start + s.len > a && s.start < b);
    if (!hit.length) return;
    let firstRPr: El | undefined;
    let last: El | undefined;
    for (const s of hit) {
      const run = s.t.parentNode as El;
      if (!run || run.namespaceURI !== W || run.localName !== 'r') throw new Error('Unerwarteter Aufbau im Word-Dokument.');
      const rPr = firstChild(run, W, 'rPr');
      if (!firstRPr) firstRPr = rPr;
      const text = s.t.textContent ?? '';
      const from = Math.max(a, s.start) - s.start;
      const to = Math.min(b, s.start + s.len) - s.start;
      const kids = childEls(run).filter((c) => c !== rPr);
      const idx = kids.indexOf(s.t);
      const mkRun = (content: El[]): El => {
        const r = doc.createElementNS(W, 'w:r') as El;
        if (rPr) r.appendChild(rPr.cloneNode(true));
        for (const c of content) r.appendChild(c);
        return r;
      };
      const before = [...kids.slice(0, idx).map((c) => c.cloneNode(true) as El), ...(from > 0 ? [textEl(doc, W, 'w:t', text.slice(0, from))] : [])];
      const after = [...(to < text.length ? [textEl(doc, W, 'w:t', text.slice(to))] : []), ...kids.slice(idx + 1).map((c) => c.cloneNode(true) as El)];
      const del = this.mark('w:del');
      del.appendChild(mkRun([textEl(doc, W, 'w:delText', text.slice(from, to))]));
      const parent = run.parentNode!;
      if (before.length) parent.insertBefore(mkRun(before), run);
      parent.insertBefore(del, run);
      if (after.length) parent.insertBefore(mkRun(after), run);
      parent.removeChild(run);
      last = del;
    }
    if (replace && last) {
      const ins = this.mark('w:ins');
      const r = doc.createElementNS(W, 'w:r') as El;
      if (firstRPr) r.appendChild(firstRPr.cloneNode(true));
      r.appendChild(textEl(doc, W, 'w:t', replace));
      ins.appendChild(r);
      last.parentNode!.insertBefore(ins, last.nextSibling);
    }
    if (a === b) last?.parentNode?.removeChild(last);
  }

  /**
   * Zeilenumbrüche im neuen Text werden eigene Absätze mit demselben Format, „## “ davor macht eine Überschrift daraus,
   * „- “ einen Aufzählungspunkt.
   */
  splitLines(p: El, styles: ParagraphStyles, before = ''): void {
    const doc = this.doc;
    let current = p;
    for (;;) {
      const seg = segments(current).find((s) => s.t.textContent!.includes('\n'));
      if (!seg) break;
      const run = seg.t.parentNode as El;
      const text = seg.t.textContent!;
      const at = text.indexOf('\n');
      const right = text.slice(at).replace(/^\n+/, '');
      // In Links und Feldern bleibt es bei einem Absatz
      if (run.parentNode !== current) {
        setText(doc, seg.t, text.replace(/\n+/g, ' '));
        continue;
      }
      const next = doc.createElementNS(W, 'w:p') as El;
      const pPr = firstChild(current, W, 'pPr');
      if (pPr) {
        next.appendChild(pPr.cloneNode(true));
        for (const s of byTag(pPr, W, 'sectPr')) pPr.removeChild(s);
      }
      const rest = run.cloneNode(false) as El;
      const rPr = firstChild(run, W, 'rPr');
      if (rPr) rest.appendChild(rPr.cloneNode(true));
      if (right) rest.appendChild(textEl(doc, W, 'w:t', right));
      while (seg.t.nextSibling) rest.appendChild(seg.t.nextSibling);
      while (run.nextSibling) {
        const n = run.nextSibling;
        run.parentNode.removeChild(n);
        next.appendChild(n);
      }
      next.insertBefore(rest, childEls(next).find((c) => c.localName !== 'pPr') ?? null);
      setText(doc, seg.t, text.slice(0, at));
      current.parentNode!.insertBefore(next, current.nextSibling);
      this.applyMark(current, styles, current !== p, before);
      if (!paragraphText(current).trim() && !byTag(current, W, 'drawing').length) current.parentNode!.removeChild(current);
      current = next;
    }
    this.applyMark(current, styles, current !== p, before);
    if (current !== p && !paragraphText(current).trim() && !byTag(current, W, 'drawing').length && !byTag(current, W, 'sectPr').length) current.parentNode!.removeChild(current);
  }

  private applyMark(p: El, styles: ParagraphStyles, added: boolean, before: string): void {
    const m = /^\s*(?:(#{1,6})|[-*•])\s+/.exec(paragraphText(p));
    let pPr = firstChild(p, W, 'pPr');
    const own = pPr && firstChild(pPr, W, 'pStyle')?.getAttributeNS(W, 'val');
    if (!m) {
      // Fließtext nach einer Überschrift ist keine Überschrift mehr
      if (added && own && styles.headings.includes(own) && !sameHeading(before, paragraphText(p))) {
        p.removeChild(pPr!);
        for (const r of byTag(p, W, 'r')) { const rPr = firstChild(r, W, 'rPr'); if (rPr) r.removeChild(rPr); }
      }
      return;
    }
    if (!added && !m[1]) return;
    const style = m[1] ? styles.headings[m[1].length - 1] : styles.bullet;
    if (!style) {
      if (m[1]) this.replaceDirect(p, 0, m[0].length, '');
      return;
    }
    this.replaceDirect(p, 0, m[0].length, '');
    const sect = pPr && firstChild(pPr, W, 'sectPr');
    if (pPr) p.removeChild(pPr);
    pPr = this.doc.createElementNS(W, 'w:pPr') as El;
    const s = this.doc.createElementNS(W, 'w:pStyle') as El;
    s.setAttributeNS(W, 'w:val', style);
    pPr.appendChild(s);
    if (!m[1] && styles.bulletNum) {
      const num = this.doc.createElementNS(W, 'w:numPr') as El;
      for (const [name, value] of [['w:ilvl', '0'], ['w:numId', styles.bulletNum]] as const) {
        const el = this.doc.createElementNS(W, name) as El;
        el.setAttributeNS(W, 'w:val', value);
        num.appendChild(el);
      }
      pPr.appendChild(num);
    }
    if (sect) pPr.appendChild(sect);
    p.insertBefore(pPr, p.firstChild);
    if (m[1]) for (const r of byTag(p, W, 'r')) { const rPr = firstChild(r, W, 'rPr'); if (rPr) r.removeChild(rPr); }
  }

  private mark(name: 'w:del' | 'w:ins'): El {
    const el = this.doc.createElementNS(W, name) as El;
    el.setAttributeNS(W, 'w:id', String(this.nextId++));
    el.setAttributeNS(W, 'w:author', this.author);
    el.setAttributeNS(W, 'w:date', this.date);
    return el;
  }
}

const linesOf = (s: string) => s.replace(/\r/g, '').split('\n').map((l) => l.trim()).filter(Boolean);
const plain = (s: string) => stripMarkdown(s).replace(/\s+/g, ' ').trim();

/** Aufeinanderfolgende Absätze (Leerabsätze zählen nicht), die zusammen genau so lauten wie find */
function spansOf(all: El[], find: string): El[][] {
  const want = linesOf(find).map(plain);
  const full = all.filter((p) => paragraphText(p).trim());
  const text = full.map((p) => plain(paragraphText(p)));
  const out: El[][] = [];
  for (let i = 0; i + want.length <= full.length; i++) if (want.every((w, k) => w === text[i + k])) { out.push(full.slice(i, i + want.length)); i += want.length - 1; }
  return out;
}

/** Ordnet die neuen Zeilen den alten Absätzen zu: Gleiches bleibt liegen, was zu viel ist, wird leer */
function pairLines(ps: El[], find: string, replace: string, tracked: boolean): [El, string][] {
  const old = linesOf(find);
  const now = linesOf(replace);
  let head = 0;
  while (head < Math.min(old.length, now.length) - 1 && plain(old[head]!) === plain(now[head]!)) head++;
  let tail = 0;
  while (tail < Math.min(old.length, now.length) - head - 1 && plain(old[old.length - 1 - tail]!) === plain(now[now.length - 1 - tail]!)) tail++;
  const mid = now.slice(head, now.length - tail);
  const slots = old.length - head - tail;
  return ps.slice(head, old.length - tail).map((p, i) => {
    const own = i === slots - 1 ? mid.slice(i) : mid.slice(i, i + 1);
    // Das Zeichen einer Überschrift oder Aufzählung steckt schon im Format des Absatzes
    const same = (a: string, b = '') => /^(#{1,6}|[-*•])\s/.exec(a)?.[1] === /^(#{1,6}|[-*•])\s/.exec(b)?.[1];
    const clean = own.map((l, k) => (tracked ? stripMarkdown(l) : markBold(l, k === 0 && same(old[head + i]!, l) ? stripMarkdown : undefined)));
    return [p, clean.join(tracked ? ' ' : '\n')];
  });
}

/** Eine Überschrift, von der kein Wort geblieben ist */
function headingReplaced(p: El, styles: ParagraphStyles, before: string, after: string): boolean {
  const pPr = firstChild(p, W, 'pPr');
  const own = pPr && firstChild(pPr, W, 'pStyle')?.getAttributeNS(W, 'val');
  if (!own || !styles.headings.includes(own)) return false;
  const words = (s: string) => s.toLowerCase().match(/[\p{L}\d]{3,}/gu) ?? [];
  const left = new Set(words(after));
  return words(before).length > 0 && !words(before).some((w) => left.has(w));
}

export const WORD_PARTS = /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/;

function partLabel(name: string): string {
  if (name.includes('header')) return 'Kopfzeile';
  if (name.includes('footer')) return 'Fußzeile';
  if (name.includes('footnotes')) return 'Fußnote';
  if (name.includes('endnotes')) return 'Endnote';
  return 'Absatz';
}

export async function editDocx(bytes: Uint8Array, spec: OfficeEditSpec): Promise<OfficeEditResult> {
  const reps = spec.replacements ?? [];
  const notes = spec.comments ?? [];
  if (spec.table) {
    if (spec.trackChanges) throw new Error('Tabellen lassen sich nicht mit Änderungsverfolgung umbauen. Lass track_changes weg oder ändere einzelne Zellen mit replacements.');
    const first = reps.length || notes.length ? await editDocx(bytes, { ...spec, table: undefined }) : undefined;
    const r = await editWordTable(first?.bytes ?? bytes, spec.table.rows, spec.table.number);
    return { ...r, changes: [...(first?.changes ?? []), ...r.changes], warnings: [...(first?.warnings ?? []), ...r.warnings] };
  }
  if (!reps.length && !notes.length) throw new Error('Für Word-Dateien sind replacements, comments oder table nötig.');
  const zip = await JSZip.loadAsync(bytes);
  const names = Object.keys(zip.files)
    .filter((n) => WORD_PARTS.test(n))
    .sort((a, b) => (a === 'word/document.xml' ? -1 : b === 'word/document.xml' ? 1 : a.localeCompare(b)));
  if (!names.includes('word/document.xml')) throw new Error('Das ist keine gültige Word-Datei (word/document.xml fehlt).');
  const parts = await Promise.all(
    names.map(async (name) => {
      const xml = await zip.file(name)!.async('string');
      const doc = parse(xml);
      return { name, doc, ed: new WordEditor(doc, xml, spec.author || 'KI-Assistent') };
    }),
  );

  // Originaltexte der Absätze für die Vorschau
  const original = new Map<El, string>();
  const emptied = new Set<El>();
  const warnings: string[] = [];

  for (const rep of reps) {
    if (!rep.find) throw new Error('find darf nicht leer sein.');
    let find = rep.find;
    const count = (f: string) => parts.reduce((n, p) => n + p.ed.paragraphs().reduce((m, para) => m + findAll(paragraphText(para), f).length, 0), 0);
    let n = count(find);
    if (!n && /\n/.test(find.trim())) {
      // Mehrere Absätze am Stück: Absatz für Absatz abgleichen
      const spans = parts.flatMap((part) => spansOf(part.ed.paragraphs(), find).map((ps) => ({ part, ps })));
      if (spans.length > 1 && !rep.all) throw new Error(`„${short(rep.find)}“ kommt ${spans.length}-mal vor. Gib mehr umgebenden Text an oder setze all: true.`);
      for (const { part, ps } of spans) for (const [p, now] of pairLines(ps, find, rep.replace, !!spec.trackChanges)) {
        const text = paragraphText(p);
        if (now === text) continue;
        if (!original.has(p)) original.set(p, text);
        if (spec.trackChanges) for (const h of wordHunks(text, now).reverse()) part.ed.replaceTracked(p, h.from, h.to, h.text);
        else part.ed.replaceKept(p, 0, text.length, now);
        if (!now) emptied.add(p);
      }
      if (spans.length) continue;
    }
    if (!n) {
      const alt = stripMarkdown(find);
      if (alt && alt !== find && count(alt)) {
        find = alt;
        n = count(alt);
      }
    }
    const lines = rep.replace.replace(/\r/g, '').trim().split(/\n+/);
    // Steht die Fundstelle selbst mit ** im Dokument, sind es dort wirklich Sternchen
    const literal = find === rep.find && find.includes('**');
    const bold = !literal && /\*\*(?=\S)[^*\n]+?\*\*/.test(rep.replace);
    const replace = spec.trackChanges
      ? lines.length > 1 ? lines.map(stripMarkdown).join(' ') : find === rep.find && !bold ? rep.replace : stripMarkdown(rep.replace)
      : lines.length > 1 ? lines.map((l) => markBold(l)).join('\n') : bold ? markBold(rep.replace, find === rep.find ? undefined : stripMarkdown) : find === rep.find ? rep.replace : stripMarkdown(rep.replace);
    if (!n) {
      const multi = find.includes('\n') ? ' Bei mehreren Absätzen muss find sie vollständig und lückenlos nennen; sonst ersetze jeden einzeln.' : '';
      throw new Error(`„${short(rep.find)}“ steht nicht im Dokument. Kopiere den Text genau so, wie Read ihn zeigt (ohne Markdown-Zeichen).${multi}`);
    }
    // Steht der Text mehrmals da, aber nur ein Absatz lautet genau so (etwa eine Überschrift), ist der gemeint
    const exact = n > 1 && !rep.all ? parts.flatMap((part) => part.ed.paragraphs().filter((p) => paragraphText(p).trim() === find.trim())) : [];
    if (n > 1 && !rep.all && exact.length !== 1) throw new Error(`„${short(rep.find)}“ kommt ${n}-mal vor. Gib mehr umgebenden Text an oder setze all: true.`);
    for (const part of parts) {
      for (const p of part.ed.paragraphs()) {
        if (exact.length === 1 && p !== exact[0]) continue;
        let cursor = 0;
        for (;;) {
          const text = paragraphText(p);
          const at = text.indexOf(find, cursor);
          if (at < 0) break;
          if (!original.has(p)) original.set(p, text);
          // Von hinten, damit die Stellen davor ihre Position behalten
          if (spec.trackChanges) for (const h of wordHunks(find, replace).reverse()) part.ed.replaceTracked(p, at + h.from, at + h.to, h.text);
          else part.ed.replaceKept(p, at, at + find.length, replace);
          cursor = at + replace.replace(MARKS, '').length;
        }
      }
    }
  }

  const changes: OfficeEditResult['changes'] = [];
  const styles = await paragraphStyles(zip);
  for (const part of parts) {
    const paras = part.ed.paragraphs();
    let touched = false;
    paras.forEach((p, i) => {
      const before = original.get(p);
      if (before === undefined) return;
      touched = true;
      const after = paragraphText(p);
      changes.push({ where: `${partLabel(part.name)} ${i + 1}`, before, after });
      if (!spec.trackChanges && headingReplaced(p, styles, before, after)) warnings.push(`Die Überschrift „${short(before)}“ gibt es jetzt nicht mehr. Wollte der Nutzer nur eine zusätzliche, setz die alte wieder ein (replace mit Zeilenumbruch).`);
      if (emptied.has(p) && !spec.trackChanges) {
        const cell = p.parentNode as El;
        if (!byTag(p, W, 'sectPr').length && !byTag(p, W, 'drawing').length && !(cell.localName === 'tc' && childEls(cell).filter((c) => c.localName === 'p').length < 2)) cell.removeChild(p);
        return;
      }
      if (!spec.trackChanges && (/\n/.test(paragraphText(p)) || (/^#{1,6}\s/.test(paragraphText(p)) && !before.startsWith('#')))) part.ed.splitLines(p, styles, before);
    });
    if (touched) zip.file(part.name, serialize(part.doc));
  }
  if (notes.length) {
    const main = parts.find((p) => p.name === 'word/document.xml')!;
    changes.push(...(await addComments(zip, main.doc, notes, spec.author || 'KI-Assistent')));
    zip.file(main.name, serialize(main.doc));
  }
  if (spec.trackChanges && reps.length) warnings.push('Die Änderungen sind als Änderungsverfolgung markiert und lassen sich in Word annehmen oder ablehnen.');
  return { bytes: await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }), changes, warnings };
}

export const short = (s: string) => (s.length > 80 ? `${s.slice(0, 77)}…` : s);

// ───────────────────────── Excel ─────────────────────────

const CELL_RE = /^\$?([A-Z]{1,3})\$?([1-9]\d{0,6})$/;

function colNum(col: string): number {
  let n = 0;
  for (const ch of col) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

export function resolvePath(base: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const parts = base.split('/').slice(0, -1);
  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}

function cellDisplay(c: El | undefined, shared: string[]): string {
  if (!c) return '';
  const f = firstChild(c, S, 'f');
  const v = firstChild(c, S, 'v')?.textContent ?? '';
  const t = c.getAttribute('t');
  if (f && f.textContent) return `=${f.textContent}`;
  if (t === 's') return shared[Number(v)] ?? '';
  if (t === 'inlineStr') return byTag(c, S, 't').map((x) => x.textContent ?? '').join('');
  if (t === 'b') return v === '1' ? 'WAHR' : 'FALSCH';
  return v;
}

/** Überschreiben die Zellen den Text, an dem eine zu löschende Zeile erkannt wird? Dann beschreiben sie den Stand danach */
async function findsGone(bytes: Uint8Array, spec: OfficeEditSpec): Promise<boolean> {
  const byText = (spec.remove ?? []).filter((d) => d.row !== undefined && !/^\d+$/.test(String(d.row).trim()));
  if (!byText.length) return false;
  const alone = (b: Uint8Array) => editXlsxGrid(b, { remove: byText }).then(() => true, () => false);
  return (await alone(bytes)) && !(await alone((await editXlsx(bytes, { cells: spec.cells })).bytes));
}

export async function editXlsx(bytes: Uint8Array, spec: OfficeEditSpec): Promise<OfficeEditResult> {
  // Dieselbe neue Spalte in insert_columns und noch einmal in cells: einmal genügt
  const twice = (spec.cells ?? []).filter((c) => typeof c.value === 'string' && spec.insertColumns?.some((i) => i.title && i.title.trim() === String(c.value).trim())).map((c) => `${c.sheet ?? ''}!${c.cell.replace(/[\d$]/g, '').toUpperCase()}`);
  const cells = (spec.cells ?? []).filter((c) => !twice.includes(`${c.sheet ?? ''}!${c.cell.replace(/[\d$]/g, '').toUpperCase()}`));
  if (spec.addSheets?.length || spec.addCharts?.length) {
    const rest = { ...spec, addSheets: undefined, addCharts: undefined };
    const first = cells.length || rest.insertRows?.length || rest.insertColumns?.length || rest.remove?.length || rest.sort?.length ? await editXlsx(bytes, rest) : undefined;
    const r = await addSheets(first?.bytes ?? bytes, spec);
    return { ...r, changes: [...(first?.changes ?? []), ...r.changes], warnings: [...(first?.warnings ?? []), ...r.warnings], grid: r.grid ?? first?.grid };
  }
  if (spec.insertRows?.length || spec.insertColumns?.length || spec.remove?.length || spec.sort?.length) {
    // Werte für eine Zeile, die im selben Zug wegfällt: Die Adressen meinen den Stand danach
    const after = cells.length && (spec.remove ?? []).some((d) => /^\d+$/.test(String(d.row ?? '').trim()) && cells.some((c) => (c.sheet ?? d.sheet) === (d.sheet ?? c.sheet) && /\d+$/.exec(c.cell)?.[0] === String(d.row).trim()));
    if (after || (cells.length && (await findsGone(bytes, spec)))) {
      const grid = await editXlsxGrid(bytes, spec);
      const last = await editXlsx(grid.bytes, { cells });
      return { ...last, changes: [...grid.changes, ...last.changes], warnings: [...grid.warnings, ...last.warnings] };
    }
    // Sonst erst die Zellen, denn ihre Adressen gelten für die Datei, wie sie gelesen wurde
    const first = cells.length ? await editXlsx(bytes, { cells }) : undefined;
    const r = await editXlsxGrid(first?.bytes ?? bytes, spec);
    return { ...r, changes: [...(first?.changes ?? []), ...r.changes], warnings: r.warnings };
  }
  if (!cells.length) throw new Error('Für Excel-Dateien sind cells nötig.');
  const zip = await JSZip.loadAsync(bytes);
  const wbXml = await zip.file('xl/workbook.xml')?.async('string');
  const relXml = await zip.file('xl/_rels/workbook.xml.rels')?.async('string');
  if (!wbXml || !relXml) throw new Error('Das ist keine gültige Excel-Datei (xl/workbook.xml fehlt).');
  const wb = parse(wbXml);
  const rels = parse(relXml);
  const relTarget = new Map(byTag(rels, rels.documentElement.namespaceURI ?? '', 'Relationship').map((r) => [r.getAttribute('Id') ?? '', r.getAttribute('Target') ?? '']));
  const sheets = byTag(wb, S, 'sheet').map((s) => ({ name: s.getAttribute('name') ?? '', path: resolvePath('xl/workbook.xml', relTarget.get(s.getAttributeNS(R, 'id') ?? '') ?? '') }));
  if (!sheets.length) throw new Error('Die Arbeitsmappe enthält keine Tabellenblätter.');

  const sharedXml = await zip.file('xl/sharedStrings.xml')?.async('string');
  const shared = sharedXml ? byTag(parse(sharedXml), S, 'si').map((si) => byTag(si, S, 't').filter((t) => (t.parentNode as El).localName !== 'rPh').map((t) => t.textContent ?? '').join('')) : [];

  const docs = new Map<string, Document>();
  const changes: OfficeEditResult['changes'] = [];
  const warnings: string[] = [];

  for (const edit of cells) {
    let ref = String(edit.cell ?? '').trim().toUpperCase();
    let sheetName = edit.sheet;
    const bang = ref.lastIndexOf('!');
    if (bang > 0) {
      sheetName ??= edit.cell.slice(0, bang).replace(/^'|'$/g, '');
      ref = ref.slice(bang + 1);
    }
    const m = CELL_RE.exec(ref);
    if (!m) throw new Error(`„${edit.cell}“ ist keine Zelladresse (z. B. B3).`);
    ref = `${m[1]}${m[2]}`;
    const sheet = sheetName ? sheets.find((s) => s.name.toLowerCase() === sheetName!.toLowerCase()) : sheets[0];
    if (!sheet) throw new Error(`Tabellenblatt „${sheetName}“ gibt es nicht. Vorhanden: ${sheets.map((s) => s.name).join(', ')}.`);
    let doc = docs.get(sheet.path);
    if (!doc) {
      const xml = await zip.file(sheet.path)?.async('string');
      if (!xml) throw new Error(`Tabellenblatt „${sheet.name}“ konnte nicht gelesen werden.`);
      doc = parse(xml);
      docs.set(sheet.path, doc);
    }
    const data = byTag(doc, S, 'sheetData')[0];
    // Der angegebene Bereich wächst nicht mit; ohne ihn (er ist freiwillig) lesen alle Programme den echten Umfang
    for (const d of byTag(doc, S, 'dimension')) d.parentNode?.removeChild(d);
    if (!data) throw new Error(`Tabellenblatt „${sheet.name}“ ist kein normales Tabellenblatt (z. B. ein Diagrammblatt).`);

    // Zeile finden oder einsortieren
    const rowNum = Number(m[2]);
    let row = childEls(data).find((r) => r.localName === 'row' && Number(r.getAttribute('r')) === rowNum);
    if (!row) {
      row = doc.createElementNS(S, data.prefix ? `${data.prefix}:row` : 'row') as El;
      row.setAttribute('r', String(rowNum));
      const next = childEls(data).find((r) => r.localName === 'row' && Number(r.getAttribute('r')) > rowNum);
      data.insertBefore(row, next ?? null);
    }
    // Zelle finden oder einsortieren
    const col = colNum(m[1]!);
    let c = childEls(row).find((x) => x.localName === 'c' && x.getAttribute('r')?.toUpperCase() === ref);
    const before = cellDisplay(c, shared);
    if (c) {
      const f = firstChild(c, S, 'f');
      if (f?.getAttribute('t') === 'shared' && f.getAttribute('ref')) throw new Error(`${ref} ist der Ausgangspunkt einer geteilten Formel (${f.getAttribute('ref')}). Ändere diese Zelle mit Python.`);
      if (f?.getAttribute('t') === 'array') throw new Error(`${ref} enthält eine Matrixformel. Ändere diese Zelle mit Python.`);
    } else {
      c = doc.createElementNS(S, row.prefix ? `${row.prefix}:c` : 'c') as El;
      c.setAttribute('r', ref);
      const next = childEls(row).find((x) => x.localName === 'c' && colNum((x.getAttribute('r') ?? '').replace(/\d+$/, '').toUpperCase()) > col);
      row.insertBefore(c, next ?? null);
    }

    // Inhalt setzen, Stil (s) bleibt
    for (const k of childEls(c)) if (k.localName === 'f' || k.localName === 'v' || k.localName === 'is') c.removeChild(k);
    c.removeAttribute('t');
    const q = (local: string) => (c!.prefix ? `${c!.prefix}:${local}` : local);
    let value: string | number | boolean | null | undefined = edit.value;
    let formula = edit.formula?.replace(/^=/, '');
    if (formula === undefined && typeof value === 'string' && value.startsWith('=') && value.length > 1) formula = value.slice(1);
    if (typeof value === 'string' && /^-?(0|[1-9]\d*)(\.\d+)?$/.test(value.trim())) value = Number(value.trim());
    if (formula) {
      c.appendChild(textEl(doc, S, q('f'), formula));
      if (/\b(SUMME|MITTELWERT|WENN|ANZAHL|SVERWEIS|RUNDEN)\s*\(/i.test(formula)) warnings.push(`${ref}: Formeln brauchen englische Funktionsnamen (z. B. SUM statt SUMME) und Kommas als Trennzeichen.`);
    } else if (typeof value === 'number') {
      if (!Number.isFinite(value)) throw new Error(`${ref}: ungültige Zahl.`);
      const v = doc.createElementNS(S, q('v')) as El;
      v.appendChild(doc.createTextNode(String(value)));
      c.appendChild(v);
    } else if (typeof value === 'boolean') {
      c.setAttribute('t', 'b');
      const v = doc.createElementNS(S, q('v')) as El;
      v.appendChild(doc.createTextNode(value ? '1' : '0'));
      c.appendChild(v);
    } else if (typeof value === 'string' && value !== '') {
      c.setAttribute('t', 'inlineStr');
      const is = doc.createElementNS(S, q('is')) as El;
      is.appendChild(textEl(doc, S, q('t'), value));
      c.appendChild(is);
    }
    changes.push({ where: `${sheet.name}!${ref}`, before, after: cellDisplay(c, shared) });
  }

  for (const [path, doc] of docs) zip.file(path, serialize(doc));

  await recalcOnOpen(zip, wb, rels);
  if (changes.some((ch) => ch.before.startsWith('=') || ch.after.startsWith('='))) warnings.push('Formeln berechnet Excel beim nächsten Öffnen neu.');
  return { bytes: await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }), changes, warnings: [...new Set(warnings)] };
}

/** Excel beim Öffnen neu rechnen lassen; schreibt workbook.xml */
export async function recalcOnOpen(zip: JSZip, wb: Document, rels: Document): Promise<void> {
  // Excel rechnet beim Öffnen neu; die Berechnungskette baut es selbst wieder auf
  let calc = byTag(wb, S, 'calcPr')[0];
  if (!calc) {
    calc = wb.createElementNS(S, wb.documentElement.prefix ? `${wb.documentElement.prefix}:calcPr` : 'calcPr') as El;
    // Reihenfolge laut Schema: … sheets, functionGroups, externalReferences, definedNames, calcPr …
    const before = ['definedNames', 'externalReferences', 'functionGroups', 'sheets'].map((n) => firstChild(wb.documentElement as El, S, n)).find(Boolean);
    wb.documentElement.insertBefore(calc, before?.nextSibling ?? null);
  }
  calc.setAttribute('fullCalcOnLoad', '1');
  zip.file('xl/workbook.xml', serialize(wb));
  if (zip.file('xl/calcChain.xml')) {
    zip.remove('xl/calcChain.xml');
    for (const r of byTag(rels, rels.documentElement.namespaceURI ?? '', 'Relationship')) if ((r.getAttribute('Target') ?? '').endsWith('calcChain.xml')) r.parentNode!.removeChild(r);
    zip.file('xl/_rels/workbook.xml.rels', serialize(rels));
    const ct = await zip.file('[Content_Types].xml')?.async('string');
    if (ct) zip.file('[Content_Types].xml', ct.replace(/<Override[^>]*PartName="\/xl\/calcChain\.xml"[^>]*\/>/, ''));
  }
}
