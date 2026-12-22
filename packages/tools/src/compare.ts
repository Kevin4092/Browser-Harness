import { errorResult, type Tool, type ToolContext } from '@bh/agent-core';
import { basename, normalizePath } from '@bh/fs';
import { diffArrays } from 'diff';
import { decodeWithInfo, detectKind, DOCUMENT_KINDS, loadDocument } from './util.js';

const MAX_CHANGES = 60;
const MAX_ROWS = 20_000;
/** Größere Texte zeigt die Oberfläche nicht als Markierung an, nur als Liste */
const MAX_DISPLAY = 200_000;

export interface Change {
  /** Überschrift bzw. Tabellenblatt davor */
  where: string;
  before: string;
  after: string;
}

interface Side {
  kind: string;
  text: string;
  notes: string[];
}

async function load(ctx: ToolContext, path: string): Promise<Side> {
  const st = await ctx.fs.stat(path);
  if (!st || st.kind !== 'file') throw new Error(`Datei nicht gefunden: ${path}`);
  const bytes = await ctx.fs.readFile(path);
  const kind = detectKind(ctx, path, bytes.subarray(0, 8192));
  if (kind === 'text') return { kind, text: decodeWithInfo(bytes).text.replace(/\r\n/g, '\n'), notes: [] };
  if (!DOCUMENT_KINDS.has(kind)) throw new Error(`${path} enthält keinen vergleichbaren Text (${kind}).`);
  const doc = await loadDocument(ctx, path, kind === 'xlsx' ? { maxRows: MAX_ROWS } : {});
  const notes: string[] = [];
  if (doc.pagesWithoutText?.length) notes.push(`${path}: Seite ${doc.pagesWithoutText.join(', ')} ohne Textebene (Scan) und deshalb nicht verglichen.`);
  if (/^… weitere \d+ (Zeilen|Spalten)/m.test(doc.text)) notes.push(`${path}: Die Tabelle ist sehr groß und wurde nicht vollständig verglichen.`);
  if (kind !== 'pdf' || !doc.pages) return { kind, text: doc.text, notes };
  const { text, dropped } = withoutPageFurniture(doc.pages.map((p) => p.text));
  if (dropped.length) notes.push(`${path}: Seitenzahlen und wiederkehrende Kopf-/Fußzeilen wurden nicht verglichen (${dropped.slice(0, 4).map((d) => `„${d}“`).join(', ')}${dropped.length > 4 ? ' …' : ''}).`);
  return { kind, text, notes };
}

const PAGE_NUMBER = /^[-–\s]*(?:(?:Seite|Page|S\.)\s*)?\d+(?:\s*(?:\/|von|of)\s*\d+)?[-–\s]*$/i;

/** Seitenzahlen und Zeilen, die oben oder unten auf fast jeder Seite stehen, zerschneiden sonst Sätze und gelten als Unterschied. */
export function withoutPageFurniture(pages: string[]): { text: string; dropped: string[] } {
  const all = pages.map((p) => p.split('\n').filter((l) => l.trim()));
  const key = (l: string) => l.replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
  const isEdge = (i: number, n: number) => i < 2 || i >= n - 2;
  const count = new Map<string, number>();
  for (const ls of all) for (const k of new Set(ls.filter((_, i) => isEdge(i, ls.length)).map(key))) count.set(k, (count.get(k) ?? 0) + 1);
  // Ab drei Seiten ist eine Wiederholung am Rand kein Zufall mehr
  const often = Math.max(3, Math.ceil(pages.length * 0.6));
  const dropped = new Set<string>();
  const text = all
    .map((ls) =>
      ls.filter((l, i) => {
        const atRim = i === 0 || i === ls.length - 1;
        if (!((atRim && PAGE_NUMBER.test(l)) || (isEdge(i, ls.length) && count.get(key(l))! >= often))) return true;
        dropped.add(l.trim());
        return false;
      }).join('\n'),
    )
    .join('\n');
  return { text, dropped: [...dropped] };
}

/** Tabellen: Zeilennummern und Kopfzeile weg, sonst gälte nach einer eingefügten Zeile alles darunter als geändert */
function tableLines(text: string): string[] {
  return text
    .split('\n')
    .filter((l) => l.trim() && !/^\| Zeile \|/.test(l) && !/^\|( --- \|)+$/.test(l))
    .map((l) => l.replace(/^(## Blatt „.*“) \(.*\)$/, '$1').replace(/^\| \d+ \| (.*) \|$/, '$1'));
}

/** PDF kennt keine Absätze, nur Zeilen: Fließtext bilden und in Sätze teilen */
function sentences(text: string): string[] {
  return text
    .replace(/^\s*(#{1,6}|[-*])\s+/gm, '')
    .replace(/\*\*|\\(?=[^\w\s])/g, '')
    .replace(/(\p{Ll})[-\u00ad]\n(\p{Ll})/gu, '$1$2')
    .replace(/\s+/g, ' ')
    .trim()
    .split(/(?<=[.!?;:]) /)
    .filter(Boolean);
}

export function compareTexts(a: { kind: string; text: string }, b: { kind: string; text: string }): { changes: Change[]; before: string; after: string } | null {
  const flow = (a.kind === 'pdf' || b.kind === 'pdf') && a.kind !== 'xlsx' && b.kind !== 'xlsx';
  const units = (s: { kind: string; text: string }) => (flow ? sentences(s.text) : s.kind === 'xlsx' ? tableLines(s.text) : s.text.split('\n').filter((l) => l.trim()));
  const ua = units(a);
  const ub = units(b);
  const key = (s: string) => s.replace(/\s+/g, ' ').trim();
  const parts = diffArrays(ua.map(key), ub.map(key), { timeout: 10_000 });
  if (!parts) return null;

  const changes: Change[] = [];
  let ia = 0;
  let ib = 0;
  let where = '';
  for (let k = 0; k < parts.length; k++) {
    const p = parts[k]!;
    if (!p.added && !p.removed) {
      for (const u of ub.slice(ib, ib + p.value.length)) if (/^#{1,6}\s/.test(u)) where = u.replace(/^#+\s+/, '');
      ia += p.value.length;
      ib += p.value.length;
      continue;
    }
    const removed: string[] = [];
    const added: string[] = [];
    for (; k < parts.length && (parts[k]!.added || parts[k]!.removed); k++) {
      const n = parts[k]!.value.length;
      if (parts[k]!.removed) removed.push(...ua.slice(ia, (ia += n)));
      else added.push(...ub.slice(ib, (ib += n)));
    }
    k--;
    // Gleich viele Stellen: paarweise zuordnen, sonst als Block
    if (removed.length === added.length) removed.forEach((r, i) => changes.push({ where, before: r, after: added[i]! }));
    else changes.push({ where, before: removed.join('\n'), after: added.join('\n') });
  }
  return { changes, before: ua.join('\n'), after: ub.join('\n') };
}

/** Kürzt lange Stellen auf den Bereich um den ersten Unterschied */
function around(s: string, other: string, max = 700): string {
  if (s.length <= max) return s;
  let i = 0;
  while (i < s.length && s[i] === other[i]) i++;
  const start = Math.max(0, Math.min(i - 150, s.length - max));
  return `${start ? '… ' : ''}${s.slice(start, start + max)}${start + max < s.length ? ' …' : ''}`;
}

export const CompareTool: Tool<{ old_path: string; new_path: string }> = {
  name: 'Compare',
  label: 'Vergleichen',
  kind: 'read',
  description: `Vergleicht zwei Fassungen eines Dokuments und listet alle Textunterschiede auf (vorher/nachher). Geht mit Word, PDF, Excel, PowerPoint und Text, auch gemischt (z. B. Word-Entwurf gegen unterschriebenes PDF). Verlässlicher, als beide Dateien zu lesen und selbst zu vergleichen. Formatierung und Bilder werden nicht verglichen.`,
  parameters: {
    type: 'object',
    properties: { old_path: { type: 'string', description: 'Ältere Fassung' }, new_path: { type: 'string', description: 'Neuere Fassung' } },
    required: ['old_path', 'new_path'],
  },
  paths: (i) => [i.old_path, i.new_path],
  title: (i) => `${basename(i.old_path)} ↔ ${basename(i.new_path)}`,
  async run(i, ctx) {
    const pa = normalizePath(i.old_path);
    const pb = normalizePath(i.new_path);
    const [a, b] = await Promise.all([load(ctx, pa), load(ctx, pb)]);
    const notes = [...a.notes, ...b.notes];
    if (a.kind === 'docx' || b.kind === 'docx') notes.push('Bei Word-Dateien sind Kopf- und Fußzeilen sowie automatische Nummerierungen nicht enthalten.');
    if (!a.text.trim() || !b.text.trim()) return errorResult(`${!a.text.trim() ? pa : pb} enthält keinen Text (vermutlich ein Scan). Lies die Datei mit Read, dort greift die Texterkennung.`);
    const r = compareTexts(a, b);
    if (!r) return errorResult('Die Dateien sind zu groß oder zu verschieden für einen Vergleich.');
    const tail = notes.length ? `\n\nHinweise:\n${notes.map((n) => `- ${n}`).join('\n')}` : '';
    if (!r.changes.length) return { content: `Kein Unterschied im Text zwischen ${pa} und ${pb}.${tail}` };
    const count = (f: (c: Change) => boolean) => r.changes.filter(f).length;
    const added = count((c) => !c.before);
    const gone = count((c) => !c.after);
    const items = r.changes.slice(0, MAX_CHANGES).map((c, n) => {
      const head = `${n + 1}. ${!c.before ? 'Neu' : !c.after ? 'Entfallen' : 'Geändert'}${c.where ? ` (${c.where})` : ''}`;
      return [head, c.before && `   Vorher: ${around(c.before, c.after)}`, c.after && `   Nachher: ${around(c.after, c.before)}`].filter(Boolean).join('\n');
    });
    const more = r.changes.length > MAX_CHANGES ? `\n\n… und ${r.changes.length - MAX_CHANGES} weitere` : '';
    return {
      content: `${r.changes.length} ${r.changes.length === 1 ? 'Unterschied' : 'Unterschiede'} von ${pa} zu ${pb} (${r.changes.length - added - gone} geändert, ${added} neu, ${gone} entfallen):\n\n${items.join('\n')}${more}${tail}`,
      display: r.before.length + r.after.length <= MAX_DISPLAY ? { type: 'diff', path: pb, before: r.before, after: r.after } : undefined,
    };
  },
};
