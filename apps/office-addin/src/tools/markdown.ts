import type { Run, WordBlock, WordBlockStyle } from '../office/host.js';

/** Zerlegt Inline-Markdown (**fett**, *kursiv*, ***beides***, `code`) in Textabschnitte. */
export function parseInline(text: string): Run[] {
  const runs: Run[] = [];
  const re = /(\*\*\*([^*]+)\*\*\*|\*\*([^*]+)\*\*|__([^_]+)__|\*([^*\s][^*]*)\*|(?<![A-Za-z0-9])_([^_]+)_(?![A-Za-z0-9])|`([^`]+)`)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  const push = (r: Run) => {
    if (!r.text) return;
    const prev = runs[runs.length - 1];
    if (prev && !!prev.bold === !!r.bold && !!prev.italic === !!r.italic) prev.text += r.text;
    else runs.push(r);
  };
  while ((m = re.exec(text))) {
    push({ text: text.slice(last, m.index) });
    if (m[2] !== undefined) push({ text: m[2], bold: true, italic: true });
    else if (m[3] !== undefined || m[4] !== undefined) push({ text: (m[3] ?? m[4])!, bold: true });
    else if (m[5] !== undefined || m[6] !== undefined) push({ text: (m[5] ?? m[6])!, italic: true });
    else push({ text: m[7]! });
    last = m.index + m[0].length;
  }
  push({ text: text.slice(last) });
  return runs.length ? runs : [{ text: '' }];
}

function para(style: WordBlockStyle, text: string): WordBlock {
  return { type: 'paragraph', style, runs: parseInline(text) };
}

const isTableRow = (l: string) => /^\s*\|.*\|\s*$/.test(l);
const isSeparator = (l: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);

function splitRow(l: string): string[] {
  return l
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim().replace(/\*\*|`/g, ''));
}

/** Markdown → Absatzblöcke für Word (Überschriften, Listen, Zitate, Tabellen, Fließtext). */
export function markdownToBlocks(markdown: string): WordBlock[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const blocks: WordBlock[] = [];
  let buf: string[] = [];
  const flush = () => {
    if (buf.length) blocks.push(para('normal', buf.join(' ')));
    buf = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim()) {
      flush();
      continue;
    }
    const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) {
      flush();
      blocks.push(para(`heading${Math.min(h[1]!.length, 4)}` as WordBlockStyle, h[2]!));
      continue;
    }
    if (isTableRow(line)) {
      flush();
      const rows: string[][] = [];
      while (i < lines.length && isTableRow(lines[i]!)) {
        if (!isSeparator(lines[i]!)) rows.push(splitRow(lines[i]!));
        i++;
      }
      i--;
      const width = Math.max(...rows.map((r) => r.length));
      blocks.push({ type: 'table', rows: rows.map((r) => [...r, ...Array(width - r.length).fill('')]) });
      continue;
    }
    const b = /^\s*[-*+]\s+(.*)$/.exec(line);
    if (b) {
      flush();
      blocks.push(para('bullet', b[1]!));
      continue;
    }
    const n = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (n) {
      flush();
      blocks.push(para('number', n[1]!));
      continue;
    }
    const q = /^\s*>\s?(.*)$/.exec(line);
    if (q) {
      flush();
      blocks.push(para('quote', q[1]!));
      continue;
    }
    buf.push(line.trim());
  }
  flush();
  return blocks;
}

/** Klartext eines Runs-Arrays */
export function runsText(runs: Run[]): string {
  return runs.map((r) => r.text).join('');
}

/** Block → lesbare Markdown-Zeile (für Vorschau) */
export function blocksToMarkdown(blocks: WordBlock[]): string {
  return blocks
    .map((b) => {
      if (b.type === 'table') return b.rows.map((r) => `| ${r.join(' | ')} |`).join('\n');
      const t = b.runs.map((r) => (r.bold && r.italic ? `***${r.text}***` : r.bold ? `**${r.text}**` : r.italic ? `*${r.text}*` : r.text)).join('');
      switch (b.style) {
        case 'heading1': return `# ${t}`;
        case 'heading2': return `## ${t}`;
        case 'heading3': return `### ${t}`;
        case 'heading4': return `#### ${t}`;
        case 'bullet': return `- ${t}`;
        case 'number': return `1. ${t}`;
        case 'quote': return `> ${t}`;
        default: return t;
      }
    })
    .join('\n');
}
