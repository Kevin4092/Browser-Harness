/** Stand einer Recherche in .harness/recherche: nach jedem Schritt gesichert, damit nichts doppelt gelesen wird. */
import type { ToolContext } from '@bh/agent-core';
import { joinPath, MountFs } from '@bh/fs';
import { depthOf, SOURCE_KINDS } from './types.js';
import type { ResearchState } from './types.js';

/** Ohne freigegebenen Ordner nur im Arbeitsspeicher (geht beim Neuladen verloren) */
const memory = new WeakMap<object, Map<string, string>>();

export function hasFolder(ctx: ToolContext): boolean {
  return !(ctx.fs instanceof MountFs) || ctx.fs.size > 0;
}

/** Bei mehreren Ordnern liegt alles im ersten */
export function rootPrefix(ctx: ToolContext): string {
  return ctx.fs instanceof MountFs && ctx.fs.size > 1 ? ctx.fs.entries()[0]![0] : '';
}

const dirOf = (ctx: ToolContext) => joinPath(rootPrefix(ctx), '.harness/recherche');

function memoryOf(ctx: ToolContext): Map<string, string> {
  const key = ctx.jobs as object;
  let m = memory.get(key);
  if (!m) memory.set(key, (m = new Map()));
  return m;
}

export async function saveState(ctx: ToolContext, state: ResearchState): Promise<void> {
  const text = JSON.stringify(state);
  // Im Nur-Lese- und Planmodus wird im Ordner nichts angelegt
  if (!hasFolder(ctx) || ctx.mode === 'readonly' || ctx.mode === 'plan') memoryOf(ctx).set(state.id, text);
  // am Arbeitsbereich vorbei: der Stand ist keine Änderung, die man zurückspult
  else await ctx.fs.writeFile(joinPath(dirOf(ctx), `${state.id}.json`), text);
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

function readState(text: string): ResearchState | null {
  try {
    const s = JSON.parse(text) as ResearchState;
    if (s?.v !== 1 || typeof s.id !== 'string' || typeof s.question !== 'string' || !s.plan || !s.docs || !Array.isArray(s.facts)) return null;
    s.plan.subquestions = strings(s.plan.subquestions);
    s.plan.queries = strings(s.plan.queries);
    s.plan.internalQueries = strings(s.plan.internalQueries);
    s.plan.sources = strings(s.plan.sources).filter((x) => (SOURCE_KINDS as string[]).includes(x)) as ResearchState['plan']['sources'];
    s.plan.depth = depthOf(s.plan.depth);
    s.queries = { web: strings(s.queries?.web), internal: strings(s.queries?.internal) };
    s.asked = strings(s.asked);
    s.conflicts = strings(s.conflicts);
    s.down = strings(s.down);
    s.unreachable = Array.isArray(s.unreachable) ? s.unreachable : [];
    s.openSubs = Array.isArray(s.openSubs) ? s.openSubs : [];
    s.verdicts ??= {};
    return s;
  } catch {
    return null;
  }
}

/** Nicht abgeschlossene Läufe, der neueste zuerst */
export async function unfinished(ctx: ToolContext): Promise<ResearchState[]> {
  const texts = [...memoryOf(ctx).values()];
  const dir = hasFolder(ctx) ? dirOf(ctx) : '';
  if (dir && (await ctx.fs.stat(dir))) {
    const files = (await ctx.fs.list(dir)).filter((f) => f.kind === 'file' && f.name.endsWith('.json'));
    texts.push(...(await Promise.all(files.map((f) => ctx.fs.readText(joinPath(dir, f.name)).catch(() => '')))));
  }
  return texts.map(readState).filter((s): s is ResearchState => !!s && s.phase !== 'fertig').sort((a, b) => b.updated - a.updated);
}

/** Dateiname aus der Frage */
export function slug(question: string): string {
  const words = question.replace(/https?:\S+/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ');
  let out = '';
  for (const w of words) {
    if (out && out.length + w.length > 50) break;
    out += `${out ? '-' : ''}${w}`;
  }
  return out.slice(0, 60) || 'Recherche';
}
