import { PDFDocument, PDFFont, PDFPage, StandardFonts, rgb } from 'pdf-lib';
import { parseMarkdown, runsToPlain, type Run } from './markdown.js';

const REPLACEMENTS: Record<string, string> = {
  '‘': "'", '’': "'", '‚': ',', '“': '"', '”': '"', '„': '"',
  '–': '-', '—': '-', '−': '-', '‑': '-', '→': '->', '←': '<-', '≥': '>=',
  '≤': '<=', '≠': '!=', ' ': ' ', ' ': ' ', ' ': ' ', ' ': ' ', ' ': ' ',
  '✓': 'x', '✔': 'x', '•': '•', '●': '•', '▪': '•', '★': '*',
  '​': '', '﻿': '', '­': '',
};

const PAGE_W = 595.28;
const PAGE_H = 841.89;
const MARGIN = 56;

interface Fonts {
  regular: PDFFont;
  bold: PDFFont;
  italic: PDFFont;
  boldItalic: PDFFont;
  mono: PDFFont;
}

interface Word {
  text: string;
  font: PDFFont;
  size: number;
  width: number;
  space: number; // Breite des folgenden Leerzeichens
}

/** Ersetzt Zeichen, die die PDF-Standardschriften nicht kennen */
export function pdfTextCleaner(font: PDFFont): (s: string) => string {
  const allowed = new Set(font.getCharacterSet());
  return (s) => {
    let out = '';
    for (const ch of s) {
      const cp = ch.codePointAt(0)!;
      if (ch === '\t') out += '    ';
      else if (REPLACEMENTS[ch] !== undefined) out += REPLACEMENTS[ch];
      else if (allowed.has(cp)) out += ch;
      else if (cp < 0x20) out += '';
      else out += '?';
    }
    return out;
  };
}

export async function createPdf(markdown: string, title?: string): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setProducer('Browser Harness');
  pdf.setCreator('Browser Harness');
  if (title) pdf.setTitle(title);
  const fonts: Fonts = {
    regular: await pdf.embedFont(StandardFonts.Helvetica),
    bold: await pdf.embedFont(StandardFonts.HelveticaBold),
    italic: await pdf.embedFont(StandardFonts.HelveticaOblique),
    boldItalic: await pdf.embedFont(StandardFonts.HelveticaBoldOblique),
    mono: await pdf.embedFont(StandardFonts.Courier),
  };
  const clean = pdfTextCleaner(fonts.regular);

  let page: PDFPage = pdf.addPage([PAGE_W, PAGE_H]);
  let y = PAGE_H - MARGIN;
  const bottom = MARGIN + 14;
  const newPage = () => {
    page = pdf.addPage([PAGE_W, PAGE_H]);
    y = PAGE_H - MARGIN;
  };
  const ensure = (h: number) => {
    if (y - h < bottom) newPage();
  };

  const pickFont = (r: Run, boldAll: boolean): PDFFont => {
    if (r.code) return fonts.mono;
    const b = r.bold || boldAll;
    return b && r.italic ? fonts.boldItalic : b ? fonts.bold : r.italic ? fonts.italic : fonts.regular;
  };

  /** Zerlegt Runs in Wörter inkl. Messung. */
  const toWords = (runs: Run[], size: number, boldAll = false): Word[] => {
    const words: Word[] = [];
    for (const r of runs) {
      const font = pickFont(r, boldAll);
      const text = clean(r.text);
      const parts = text.split(/(\s+)/);
      for (const p of parts) {
        if (p === '') continue;
        if (/^\s+$/.test(p)) {
          const last = words[words.length - 1];
          if (last) last.space = font.widthOfTextAtSize(' ', size);
          continue;
        }
        words.push({ text: p, font, size, width: font.widthOfTextAtSize(p, size), space: 0 });
      }
    }
    return words;
  };

  /** Bricht Wörter in Zeilen der Breite maxW um. Überlange Wörter werden hart getrennt. */
  const wrap = (words: Word[], maxW: number): Word[][] => {
    const lines: Word[][] = [];
    let cur: Word[] = [];
    let w = 0;
    for (let word of words) {
      // hartes Trennen
      while (word.width > maxW) {
        let n = word.text.length;
        while (n > 1 && word.font.widthOfTextAtSize(word.text.slice(0, n), word.size) > maxW) n--;
        const head: Word = { ...word, text: word.text.slice(0, n), width: word.font.widthOfTextAtSize(word.text.slice(0, n), word.size), space: 0 };
        if (cur.length) {
          lines.push(cur);
          cur = [];
          w = 0;
        }
        lines.push([head]);
        const rest = word.text.slice(n);
        word = { ...word, text: rest, width: word.font.widthOfTextAtSize(rest, word.size) };
      }
      const add = cur.length ? cur[cur.length - 1].space || 0 : 0;
      if (cur.length && w + add + word.width > maxW) {
        lines.push(cur);
        cur = [word];
        w = word.width;
      } else {
        w += cur.length ? add + word.width : word.width;
        cur.push(word);
      }
    }
    if (cur.length) lines.push(cur);
    return lines;
  };

  const drawLine = (line: Word[], x: number, yy: number, color = rgb(0, 0, 0)) => {
    let cx = x;
    for (const w of line) {
      if (w.text) page.drawText(w.text, { x: cx, y: yy, size: w.size, font: w.font, color });
      cx += w.width + w.space;
    }
  };

  const paragraph = (runs: Run[], size: number, opts: { x?: number; bold?: boolean; after?: number; before?: number; color?: ReturnType<typeof rgb>; prefix?: string; keepWithNext?: boolean } = {}) => {
    const x = opts.x ?? MARGIN;
    const lead = size * 1.3;
    if (opts.before) y -= opts.before;
    const words = toWords(runs, size, opts.bold);
    const maxW = PAGE_W - MARGIN - x;
    const lines = wrap(words, maxW);
    if (lines.length === 0) lines.push([]);
    // Überschrift nicht allein am Seitenende
    ensure(lead * (opts.keepWithNext ? 3 : Math.min(lines.length, 2)));
    lines.forEach((line, idx) => {
      ensure(lead);
      y -= size; // Grundlinie
      if (idx === 0 && opts.prefix) {
        page.drawText(clean(opts.prefix), { x: x - fonts.regular.widthOfTextAtSize(clean(opts.prefix), size) - 4, y, size, font: fonts.regular });
      }
      drawLine(line, x, y, opts.color);
      y -= lead - size;
    });
    y -= opts.after ?? 0;
  };

  const sizes = [22, 18, 15, 13, 12, 11];

  for (const b of parseMarkdown(markdown)) {
    switch (b.type) {
      case 'heading':
        paragraph(b.runs, sizes[Math.min(5, b.level - 1)], { bold: true, before: b.level === 1 ? 6 : 8, after: 4, keepWithNext: true });
        break;
      case 'paragraph':
        paragraph(b.runs, 11, { after: 6 });
        break;
      case 'quote':
        paragraph(b.runs.map((r) => ({ ...r, italic: true })), 11, { x: MARGIN + 18, after: 6, color: rgb(0.3, 0.3, 0.3) });
        break;
      case 'hr':
        ensure(12);
        y -= 4;
        page.drawLine({ start: { x: MARGIN, y }, end: { x: PAGE_W - MARGIN, y }, thickness: 0.7, color: rgb(0.6, 0.6, 0.6) });
        y -= 8;
        break;
      case 'code': {
        const size = 9;
        const lead = size * 1.35;
        const lines = b.lines.length ? b.lines : [''];
        y -= 2;
        for (const raw of lines) {
          const text = clean(raw);
          // harte Umbrüche auf Seitenbreite
          const maxW = PAGE_W - 2 * MARGIN - 8;
          const charW = fonts.mono.widthOfTextAtSize('M', size);
          const per = Math.max(10, Math.floor(maxW / charW));
          const chunks = text.length ? text.match(new RegExp(`.{1,${per}}`, 'g'))! : [''];
          for (const c of chunks) {
            ensure(lead);
            page.drawRectangle({ x: MARGIN, y: y - lead + 2, width: PAGE_W - 2 * MARGIN, height: lead, color: rgb(0.95, 0.95, 0.95) });
            page.drawText(c, { x: MARGIN + 4, y: y - size, size, font: fonts.mono });
            y -= lead;
          }
        }
        y -= 8;
        break;
      }
      case 'list':
        for (const it of b.items) {
          const x = MARGIN + 18 + it.level * 16;
          paragraph(it.runs, 11, { x, after: 2, prefix: b.ordered ? `${it.number ?? 1}.` : it.level % 2 ? '-' : '•' });
        }
        y -= 4;
        break;
      case 'table': {
        const cols = Math.max(b.header.length, ...b.rows.map((r) => r.length), 1);
        const size = 9.5;
        const pad = 4;
        const totalW = PAGE_W - 2 * MARGIN;
        // Spaltenbreite proportional zur längsten Zelle (mit Ober-/Untergrenze)
        const natural = Array.from({ length: cols }, (_, c) => {
          const cells = [b.header[c] ?? [], ...b.rows.map((r) => r[c] ?? [])];
          const longest = Math.max(...cells.map((cell) => fonts.regular.widthOfTextAtSize(clean(runsToPlain(cell)), size)));
          return Math.max(30, Math.min(longest + 2 * pad, totalW));
        });
        const sum = natural.reduce((a, c) => a + c, 0);
        let widths = natural.map((w) => (w / sum) * totalW);
        const minW = 36;
        widths = widths.map((w) => Math.max(minW, w));
        const wsum = widths.reduce((a, c) => a + c, 0);
        widths = widths.map((w) => (w / wsum) * totalW);

        const drawRow = (cells: Run[][], header: boolean) => {
          const wrapped = widths.map((w, c) => wrap(toWords(cells[c] ?? [], size, header), w - 2 * pad));
          const lead = size * 1.3;
          const h = Math.max(...wrapped.map((l) => Math.max(1, l.length))) * lead + 2 * pad - (lead - size) / 2;
          ensure(h);
          let x = MARGIN;
          widths.forEach((w, c) => {
            page.drawRectangle({
              x, y: y - h, width: w, height: h,
              borderColor: rgb(0.55, 0.55, 0.55), borderWidth: 0.5,
              color: header ? rgb(0.9, 0.9, 0.9) : undefined,
            });
            let ty = y - pad;
            for (const line of wrapped[c]) {
              ty -= size;
              drawLine(line, x + pad, ty);
              ty -= lead - size;
            }
            x += w;
          });
          y -= h;
        };
        y -= 2;
        drawRow(b.header, true);
        for (const r of b.rows) drawRow(r, false);
        y -= 10;
        break;
      }
    }
  }

  // Seitenzahlen
  const pages = pdf.getPages();
  pages.forEach((p, i) => {
    const t = `Seite ${i + 1} / ${pages.length}`;
    const w = fonts.regular.widthOfTextAtSize(t, 9);
    p.drawText(t, { x: (PAGE_W - w) / 2, y: MARGIN - 18, size: 9, font: fonts.regular, color: rgb(0.4, 0.4, 0.4) });
  });
  return pdf.save();
}
