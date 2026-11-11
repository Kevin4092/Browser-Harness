/**
 * Leichte HTML → Markdown/Text-Umwandlung ohne DOM (läuft im Web Worker und in Node).
 * Gedacht für mammoth-Ausgabe (sauberes, einfaches HTML) und grob für beliebige HTML-Dateien.
 */
import { decodeXmlEntities } from './util.js';

interface Ctx {
  /** Listenstack: 'ul' | 'ol' mit Zähler */
  lists: { type: 'ul' | 'ol'; n: number }[];
}

/** Zerlegt in Tags und Text. */
function tokenize(html: string): { tag?: string; close?: boolean; attrs?: string; text?: string }[] {
  const out: { tag?: string; close?: boolean; attrs?: string; text?: string }[] = [];
  const re = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|([^<]+|<)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    if (m[0].startsWith('<!--')) continue;
    if (m[2]) out.push({ tag: m[2].toLowerCase(), close: m[1] === '/', attrs: m[3] });
    else if (m[4] !== undefined) out.push({ text: m[4] });
  }
  return out;
}

function attr(attrs: string | undefined, name: string): string | undefined {
  if (!attrs) return undefined;
  const m = new RegExp(`${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(attrs);
  return m ? decodeXmlEntities(m[1] ?? m[2] ?? m[3] ?? '') : undefined;
}

function cleanInline(s: string): string {
  return s.replace(/[ \t\r\n ]+/g, ' ');
}

/** HTML (mammoth-Stil) → Markdown inkl. Überschriften, Listen, Tabellen, fett/kursiv, Links. */
export function htmlToMarkdown(html: string): string {
  const toks = tokenize(html);
  const ctx: Ctx = { lists: [] };
  const blocks: { t: string; li?: boolean }[] = [];
  let href: string | undefined;
  let inline = '';
  let skip = 0; // script/style
  let pre = false;
  // Tabellenzustand
  let table: string[][] | null = null;
  let row: string[] | null = null;
  let cell: string | null = null;
  let headerRow = false;

  const flushInline = (prefix = '', li = false) => {
    const t = inline.replace(/ +/g, ' ').trim();
    inline = '';
    if (t) blocks.push({ t: prefix + t, li });
  };

  for (const t of toks) {
    if (t.text !== undefined) {
      if (skip) continue;
      const txt = decodeXmlEntities(t.text);
      if (pre) inline += txt;
      else if (cell !== null) cell += cleanInline(txt);
      else inline += cleanInline(txt);
      continue;
    }
    const tag = t.tag!;
    if (tag === 'script' || tag === 'style' || tag === 'head') {
      skip += t.close ? -1 : 1;
      if (skip < 0) skip = 0;
      continue;
    }
    if (skip) continue;
    const target = (s: string) => {
      if (cell !== null) cell += s;
      else inline += s;
    };
    switch (tag) {
      case 'h1':
      case 'h2':
      case 'h3':
      case 'h4':
      case 'h5':
      case 'h6':
        if (!t.close) flushInline();
        else flushInline('#'.repeat(Number(tag[1])) + ' ');
        break;
      case 'p':
      case 'div':
      case 'section':
      case 'article':
      case 'blockquote':
        if (cell === null) flushInline(tag === 'blockquote' && !t.close ? '' : '');
        else if (t.close) cell += ' ';
        break;
      case 'br':
        if (cell !== null) cell += ' ';
        else inline += pre ? '\n' : '  \n';
        break;
      case 'hr':
        flushInline();
        blocks.push({ t: '---' });
        break;
      case 'strong':
      case 'b':
        target('**');
        break;
      case 'em':
      case 'i':
        target('*');
        break;
      case 'code':
        target('`');
        break;
      case 'pre':
        if (!t.close) {
          flushInline();
          pre = true;
          inline = '';
        } else {
          pre = false;
          const code = inline.replace(/\n+$/, '');
          inline = '';
          blocks.push({ t: '```\n' + code + '\n```' });
        }
        break;
      case 'a':
        if (!t.close) {
          const h = attr(t.attrs, 'href');
          href = h && !h.startsWith('#') ? h : undefined;
          if (href) target('[');
        } else {
          if (href) target(`](${href})`);
          href = undefined;
        }
        break;
      case 'img': {
        const alt = attr(t.attrs, 'alt');
        if (alt) target(`[Bild: ${alt}]`);
        break;
      }
      case 'ul':
      case 'ol':
        if (!t.close) {
          flushInline(ctx.lists.length ? listPrefix(ctx) : '', ctx.lists.length > 0);
          ctx.lists.push({ type: tag, n: 0 });
        } else {
          flushInline(listPrefix(ctx), true);
          ctx.lists.pop();
        }
        break;
      case 'li':
        if (!t.close) {
          flushInline();
          const l = ctx.lists[ctx.lists.length - 1];
          if (l) l.n++;
        } else {
          flushInline(listPrefix(ctx), true);
        }
        break;
      case 'table':
        if (!t.close) {
          flushInline();
          table = [];
          headerRow = false;
        } else if (table) {
          blocks.push({ t: renderTable(table, headerRow) });
          table = null;
        }
        break;
      case 'tr':
        if (!t.close) row = [];
        else if (row && table) {
          table.push(row);
          row = null;
        }
        break;
      case 'th':
      case 'td':
        if (!t.close) {
          cell = '';
          if (tag === 'th' && table && table.length === 0) headerRow = true;
        } else if (cell !== null && row) {
          row.push(cell.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim());
          cell = null;
        }
        break;
      default:
        break;
    }
  }
  flushInline();
  let out = '';
  blocks.forEach((b, i) => {
    if (i > 0) out += b.li && blocks[i - 1].li ? '\n' : '\n\n';
    out += b.t;
  });
  return out.replace(/\*\*\s*\*\*/g, '').trim();
}

/** Präfix (Einrückung + Marker) für den aktuellen Listeneintrag. */
function listPrefix(ctx: Ctx): string {
  const l = ctx.lists[ctx.lists.length - 1];
  if (!l) return '';
  return '  '.repeat(ctx.lists.length - 1) + (l.type === 'ol' ? `${l.n}. ` : '- ');
}

function renderTable(rows: string[][], hasHeader: boolean): string {
  if (rows.length === 0) return '';
  const cols = Math.max(...rows.map((r) => r.length));
  const norm = rows.map((r) => Array.from({ length: cols }, (_, i) => r[i] ?? ''));
  const header = norm[0].map((c) => c.replace(/^\*\*(.+)\*\*$/, '$1'));
  const body = norm.slice(1);
  const line = (r: string[]) => `| ${r.join(' | ')} |`;
  return [line(header), `| ${Array(cols).fill('---').join(' | ')} |`, ...body.map(line)].join('\n');
}

/** Grober HTML → Text (für .html/.htm-Dateien). Überschriften, Listen, Tabellen bleiben lesbar. */
export function htmlToText(html: string): string {
  // Titel behalten
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const body = /<body[^>]*>([\s\S]*)<\/body>/i.exec(html);
  const md = htmlToMarkdown(body ? body[1] : html);
  const t = title ? decodeXmlEntities(title[1]).trim() : '';
  return (t && !md.includes(t) ? `${t}\n\n` : '') + md;
}
