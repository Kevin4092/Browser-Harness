/** Minimaler Markdown-Parser (Blöcke + Inline) für DOCX- und PDF-Erzeugung. */

export interface Run {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
  /** Platzhalter, den noch jemand ausfüllen muss */
  mark?: boolean;
}

export type Block =
  | { type: 'heading'; level: number; runs: Run[] }
  | { type: 'paragraph'; runs: Run[] }
  | { type: 'list'; ordered: boolean; items: { level: number; runs: Run[]; number?: number }[] }
  | { type: 'table'; header: Run[][]; rows: Run[][][] }
  | { type: 'code'; lines: string[] }
  | { type: 'hr' }
  | { type: 'image'; alt: string; src: string }
  | { type: 'quote'; runs: Run[] };

/** Inline-Formatierung: ***fett kursiv***, **fett**, *kursiv*, _kursiv_, `code`, [Text](url). */
const ENTITIES: Record<string, string> = { nbsp: '\u00a0', ensp: ' ', emsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", ndash: '–', mdash: '—', euro: '€', sect: '§', shy: '\u00ad', hellip: '…' };
/** Modelle setzen Abstände gern mit &nbsp; – als Text gehört das nicht ins Dokument */
const entities = (s: string) => s.replace(/&(?:#(\d{2,6})|([a-z]{2,6}));/gi, (all, n?: string, name?: string) => (n ? String.fromCodePoint(Math.min(Number(n), 0x10ffff)) : (ENTITIES[name!.toLowerCase()] ?? all)));

export function parseInline(src: string): Run[] {
  src = entities(src);
  const runs: Run[] = [];
  let i = 0;
  let buf = '';
  let bold = false;
  let italic = false;
  const push = () => {
    if (buf) runs.push({ text: buf, ...(bold ? { bold: true } : {}), ...(italic ? { italic: true } : {}) });
    buf = '';
  };
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\\' && i + 1 < src.length && /[\\`*_{}[\]()#+\-.!|~]/.test(src[i + 1])) {
      buf += src[i + 1];
      i += 2;
      continue;
    }
    if (ch === '`') {
      const end = src.indexOf('`', i + 1);
      if (end > i) {
        push();
        runs.push({ text: src.slice(i + 1, end), code: true });
        i = end + 1;
        continue;
      }
    }
    if (ch === '*' && src.startsWith('***', i)) {
      push();
      bold = !bold;
      italic = !italic;
      i += 3;
      continue;
    }
    if (ch === '*' && src.startsWith('**', i)) {
      push();
      bold = !bold;
      i += 2;
      continue;
    }
    if (ch === '*' && src[i + 1] !== ' ') {
      push();
      italic = !italic;
      i += 1;
      continue;
    }
    if (ch === '*' && italic) {
      push();
      italic = false;
      i += 1;
      continue;
    }
    if (ch === '_' && (i === 0 || /[\s(]/.test(src[i - 1])) && src[i + 1] !== ' ' && src.indexOf('_', i + 1) > i) {
      push();
      italic = true;
      i += 1;
      continue;
    }
    if (ch === '_' && italic && (i + 1 >= src.length || /[\s.,;:!?)]/.test(src[i + 1]))) {
      push();
      italic = false;
      i += 1;
      continue;
    }
    if (ch === '[') {
      const m = /^\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/.exec(src.slice(i));
      if (m) {
        buf += m[1] === m[2] ? m[1] : `${m[1]} (${m[2]})`;
        i += m[0].length;
        continue;
      }
    }
    buf += ch;
    i++;
  }
  push();
  return runs;
}

function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && s[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (s[i] === '|') {
      cells.push(cur.trim());
      cur = '';
    } else cur += s[i];
  }
  cells.push(cur.trim());
  return cells;
}

const isSeparator = (l: string) => /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/.test(l) && l.includes('-');

/** Zeile, die nur aus Bildern besteht: ![Text](pfad) */
const IMAGE = /!\[([^\]]*)\]\(\s*(<[^>]+>|[^)\s]+)(?:\s+"[^"]*")?\s*\)/g;

/** Kürzere Zeilen hat jemand mit Absicht umbrochen (Anschrift, Grußformel), längere sind nur umbrochener Fließtext */
const PROSE = 65;

/**
 * images: Zeilen mit Bildern werden zu eigenen Blöcken; sonst bleiben sie Text.
 * breaks: gewollte Zeilenumbrüche im Absatz bleiben als \n im Text erhalten.
 */
export function parseMarkdown(md: string, opts: { images?: boolean; breaks?: boolean } = {}): Block[] {
  if (opts.breaks) md = md.replace(/<br\s*\/?>/gi, '\u2028');
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;
  let para: string[] = [];
  const flushPara = () => {
    if (para.length) {
      const text = para.map((l, k) => (k === para.length - 1 ? l.replace(/\\$/, '') : opts.breaks && (/(\\| {2,})$/.test(l) || l.trim().length < PROSE) ? `${l.trim().replace(/\\$/, '')}\n` : `${l.trim()} `)).join('');
      blocks.push({ type: 'paragraph', runs: parseInline(text.trim()) });
      para = [];
    }
  };
  while (i < lines.length) {
    const line = lines[i];
    // Codeblock
    const fence = /^\s*(```|~~~)/.exec(line);
    if (fence) {
      flushPara();
      const code: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) code.push(lines[i++]);
      i++;
      blocks.push({ type: 'code', lines: code });
      continue;
    }
    if (!line.replace(/&nbsp;/g, ' ').trim()) {
      flushPara();
      i++;
      continue;
    }
    if (opts.images && line.trim().startsWith('![') && !line.replace(IMAGE, '').trim()) {
      flushPara();
      for (const m of line.matchAll(IMAGE)) blocks.push({ type: 'image', alt: m[1]!, src: m[2]!.replace(/^<|>$/g, '') });
      i++;
      continue;
    }
    const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) {
      flushPara();
      blocks.push({ type: 'heading', level: h[1].length, runs: parseInline(h[2]) });
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flushPara();
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }
    // Tabelle
    if (line.includes('|') && i + 1 < lines.length && isSeparator(lines[i + 1])) {
      flushPara();
      const header = splitRow(line).map(parseInline);
      i += 2;
      const rows: Run[][][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        const cells = splitRow(lines[i]).map(parseInline);
        while (cells.length < header.length) cells.push([]);
        rows.push(cells.slice(0, Math.max(header.length, cells.length)));
        i++;
      }
      blocks.push({ type: 'table', header, rows });
      continue;
    }
    // Liste
    const li = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (li) {
      flushPara();
      const ordered = /\d/.test(li[2]);
      const items: { level: number; runs: Run[]; number?: number }[] = [];
      const counters: number[] = [];
      while (i < lines.length) {
        const m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]);
        if (m) {
          const level = Math.min(3, Math.floor(m[1].replace(/\t/g, '    ').length / 2));
          counters.length = level + 1;
          counters[level] = (counters[level] ?? 0) + 1;
          items.push({ level, runs: parseInline(m[3]), number: /\d/.test(m[2]) ? counters[level] : undefined });
          i++;
        } else if (/^\s{2,}\S/.test(lines[i]) && items.length && lines[i].trim() && !/^\s*(```|~~~)/.test(lines[i])) {
          // Fortsetzungszeile
          items[items.length - 1].runs.push(...parseInline(' ' + lines[i].trim()));
          i++;
        } else break;
      }
      blocks.push({ type: 'list', ordered, items });
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      flushPara();
      const q: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) q.push(lines[i++].replace(/^\s*>\s?/, ''));
      blocks.push({ type: 'quote', runs: parseInline(q.join(' ')) });
      continue;
    }
    para.push(opts.breaks ? line.trimStart() : line.trim());
    i++;
  }
  flushPara();
  return blocks;
}

export function runsToPlain(runs: Run[]): string {
  return runs.map((r) => r.text).join('');
}
