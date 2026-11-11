import type { Tool, ToolContext } from '@bh/agent-core';
import type { JsonSchema } from '@bh/model-client';
import type { CellValue, RangeData } from '../office/host.js';
import { colToLetters } from '../office/a1.js';

export type HostTool<I = any> = Tool<I>;

export interface ToolEnv {
  /** Name des geöffneten Dokuments bzw. der E-Mail (für Titel und Rückfragen) */
  docName: string;
}

export function obj(properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema {
  return { type: 'object', properties, required, additionalProperties: false };
}

export function clip(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

export function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function errorMessage(e: unknown): string {
  return (e as Error)?.message ?? String(e);
}

/** Zellwert als Text */
export function cellText(v: CellValue | undefined): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'boolean') return v ? 'WAHR' : 'FALSCH';
  return String(v);
}

function mdCell(s: string): string {
  return s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

/** Bereich als Markdown-Tabelle mit Spaltenbuchstaben und Zeilennummern (damit das Modell Adressen ableiten kann) */
export function rangeToMarkdown(data: RangeData, opts: { maxRows?: number; maxCols?: number } = {}): string {
  const maxRows = opts.maxRows ?? 200;
  const maxCols = opts.maxCols ?? 40;
  const rows = data.values.slice(0, maxRows);
  const cols = Math.min(data.values[0]?.length ?? 0, maxCols);
  const head = ['', ...Array.from({ length: cols }, (_, j) => colToLetters(data.startCol + j))];
  const lines = [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`];
  rows.forEach((r, i) => {
    const cells = r.slice(0, cols).map((v, j) => {
      const f = data.formulas?.[i]?.[j];
      const shown = cellText(v);
      if (typeof f === 'string' && f.startsWith('=')) return mdCell(shown ? `${shown} [${f}]` : `[${f}]`);
      return mdCell(shown);
    });
    lines.push(`| ${[String(data.startRow + i), ...cells].join(' | ')} |`);
  });
  let out = lines.join('\n');
  const notes: string[] = [];
  if (data.values.length > maxRows) notes.push(`${data.values.length - maxRows} weitere Zeilen nicht angezeigt`);
  if ((data.values[0]?.length ?? 0) > maxCols) notes.push(`${(data.values[0]?.length ?? 0) - maxCols} weitere Spalten nicht angezeigt`);
  if (notes.length) out += `\n\n(${notes.join(', ')}; frage einen kleineren Bereich ab)`;
  return out;
}

/** Zeilenweise Darstellung für Vorher/Nachher-Vergleiche */
export function rowsForDiff(startRow: number, startCol: number, values: CellValue[][]): string {
  return values.map((r, i) => `Zeile ${startRow + i} (ab ${colToLetters(startCol)}): ${r.map((v) => cellText(v)).join(' | ')}`).join('\n');
}

export function textToHtml(text: string): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return text
    .replace(/\r\n?/g, '\n')
    .split(/\n{2,}/)
    .map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`)
    .join('');
}

export type { ToolContext };
