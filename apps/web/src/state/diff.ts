/**
 * Diff im Stil „Änderungen nachverfolgen“ (Word): wortgenau innerhalb geänderter Bereiche,
 * zeilenweise für lange Dateien, unveränderte Bereiche eingeklappt.
 */
import { diffLines, diffWordsWithSpace } from 'diff';

export type Segment = { type: 'same' | 'ins' | 'del'; text: string };

export type DiffBlock =
  | { kind: 'same'; text: string }
  | { kind: 'collapsed'; count: number; text: string }
  | { kind: 'change'; segments: Segment[] };

export interface DiffResult {
  blocks: DiffBlock[];
  inserted: number;
  deleted: number;
  identical: boolean;
}

const CONTEXT = 2;
const WORD_LIMIT = 6000;

function splitKeep(text: string): string[] {
  const parts = text.split(/(?<=\n)/);
  return parts.filter((p) => p !== '');
}

function wordSegments(a: string, b: string): Segment[] {
  if (a.length + b.length > WORD_LIMIT) {
    const out: Segment[] = [];
    if (a) out.push({ type: 'del', text: a });
    if (b) out.push({ type: 'ins', text: b });
    return out;
  }
  return diffWordsWithSpace(a, b).map((c) => ({ type: c.added ? 'ins' : c.removed ? 'del' : 'same', text: c.value }));
}

function countWords(s: string): number {
  return s.split(/\s+/).filter(Boolean).length;
}

export function computeDiff(before: string, after: string): DiffResult {
  const a = before.replace(/\r\n/g, '\n');
  const b = after.replace(/\r\n/g, '\n');
  if (a === b) return { blocks: [{ kind: 'same', text: a }], inserted: 0, deleted: 0, identical: true };

  const changes = diffLines(a, b);
  const blocks: DiffBlock[] = [];
  let inserted = 0;
  let deleted = 0;
  let i = 0;
  while (i < changes.length) {
    const c = changes[i]!;
    if (!c.added && !c.removed) {
      blocks.push({ kind: 'same', text: c.value });
      i++;
      continue;
    }
    let removed = '';
    let added = '';
    while (i < changes.length && (changes[i]!.added || changes[i]!.removed)) {
      if (changes[i]!.added) added += changes[i]!.value;
      else removed += changes[i]!.value;
      i++;
    }
    const segs = removed && added ? wordSegments(removed, added) : removed ? [{ type: 'del' as const, text: removed }] : [{ type: 'ins' as const, text: added }];
    for (const s of segs) {
      if (s.type === 'ins') inserted += countWords(s.text);
      if (s.type === 'del') deleted += countWords(s.text);
    }
    blocks.push({ kind: 'change', segments: segs });
  }

  // Unveränderte Bereiche einklappen (Kontext um Änderungen bleibt stehen)
  const out: DiffBlock[] = [];
  blocks.forEach((blk, k) => {
    if (blk.kind !== 'same') {
      out.push(blk);
      return;
    }
    const lines = splitKeep(blk.text);
    const first = k === 0;
    const last = k === blocks.length - 1;
    const keepHead = first ? 0 : CONTEXT;
    const keepTail = last ? 0 : CONTEXT;
    if (lines.length <= keepHead + keepTail + 2) {
      out.push(blk);
      return;
    }
    if (keepHead) out.push({ kind: 'same', text: lines.slice(0, keepHead).join('') });
    const hidden = lines.slice(keepHead, lines.length - keepTail);
    out.push({ kind: 'collapsed', count: hidden.length, text: hidden.join('') });
    if (keepTail) out.push({ kind: 'same', text: lines.slice(lines.length - keepTail).join('') });
  });
  return { blocks: out, inserted, deleted, identical: false };
}

/** Kurzbeschreibung: „3 Wörter eingefügt, 1 Wort gelöscht“ */
export function summarizeDiff(d: DiffResult): string {
  if (d.identical) return 'Keine Änderung';
  const parts: string[] = [];
  if (d.inserted) parts.push(`${d.inserted} ${d.inserted === 1 ? 'Wort' : 'Wörter'} eingefügt`);
  if (d.deleted) parts.push(`${d.deleted} ${d.deleted === 1 ? 'Wort' : 'Wörter'} gelöscht`);
  return parts.join(', ') || 'Leerzeichen geändert';
}
