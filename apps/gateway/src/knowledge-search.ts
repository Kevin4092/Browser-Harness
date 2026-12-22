/**
 * Suche in Wissenssammlungen: SQLite FTS5 (Titel, Inhalt, Schlagworte) und, wenn ein Embedding-Dienst
 * konfiguriert ist, Vektorsuche über Textabschnitte. Beides wird per Reciprocal Rank Fusion (k = 60) vereint.
 * Die Rechteprüfung geschieht vor dem Aufruf: es werden nur die übergebenen Sammlungs-IDs durchsucht.
 */
import type { Ctx } from './context.js';
import type { Db } from './db.js';

/** Faltet Groß-/Kleinschreibung und Umlaute (ä→ae, ß→ss, Akzente entfernen). */
export function fold(s: string): string {
  return s
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '');
}

/** Grobe Endungskürzung für deutsche Wortformen (Kündigungsfristen → kuendigungsfrist). */
export function stem(t: string): string {
  for (const suf of ['en', 'er', 'es', 'em', 'e', 'n', 's']) {
    if (t.length - suf.length >= 4 && t.endsWith(suf)) return t.slice(0, -suf.length);
  }
  return t;
}

// Die Suche läuft auf dem Hauptthread: Aufwand = Wörter × Textlänge. Deshalb Anfrage und Wortzahl begrenzen.
export const MAX_QUERY_CHARS = 500;
const MAX_QUERY_WORDS = 20;

export const clipQuery = (q: string): string => q.slice(0, MAX_QUERY_CHARS);

function queryWords(q: string): string[] {
  return [...new Set(clipQuery(q).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1))].slice(0, MAX_QUERY_WORDS);
}

export function searchTerms(q: string): string[] {
  return [...new Set(fold(clipQuery(q)).split(/[^\p{L}\p{N}]+/u).filter((t) => t.length > 1).map(stem))].slice(0, MAX_QUERY_WORDS);
}

// ---------------------------------------------------------------- FTS

export interface IndexedEntry {
  id: string;
  base_id: string;
  title: string;
  content: string;
  tags: string; // JSON-Liste
}

export function ftsRemove(db: Db, entryId: string): void {
  db.prepare('DELETE FROM kb_fts WHERE entry_id = ?').run(entryId);
}

export function ftsIndex(db: Db, e: IndexedEntry): void {
  ftsRemove(db, e.id);
  let tags = '';
  try {
    tags = (JSON.parse(e.tags) as string[]).join(' ');
  } catch {
    /* keine Schlagworte */
  }
  db.prepare('INSERT INTO kb_fts(entry_id, base_id, title, content, tags) VALUES(?,?,?,?,?)').run(e.id, e.base_id, fold(e.title), fold(e.content), fold(tags));
}

/** Gleicht den Index beim Start mit den Einträgen ab (fehlende nachziehen, verwaiste entfernen). */
export function ftsSync(db: Db): void {
  db.exec('DELETE FROM kb_fts WHERE entry_id NOT IN (SELECT id FROM kb_entries)');
  const missing = db.prepare('SELECT * FROM kb_entries WHERE id NOT IN (SELECT entry_id FROM kb_fts)').all() as unknown as IndexedEntry[];
  for (const e of missing) ftsIndex(db, e);
}

/** Entry-IDs in Rangfolge (bm25; Titel zählt mehr als Schlagworte, diese mehr als Inhalt). */
export function ftsSearch(db: Db, terms: string[], baseIds: string[], limit = 50): { entryId: string; baseId: string }[] {
  if (!terms.length || !baseIds.length) return [];
  const match = terms.map((t) => `"${t}"*`).join(' OR ');
  const marks = baseIds.map(() => '?').join(',');
  const rows = db
    .prepare(`SELECT entry_id, base_id FROM kb_fts WHERE kb_fts MATCH ? AND base_id IN (${marks}) ORDER BY bm25(kb_fts, 0, 0, 6, 1, 3) LIMIT ?`)
    .all(match, ...baseIds, limit) as { entry_id: string; base_id: string }[];
  return rows.map((r) => ({ entryId: r.entry_id, baseId: r.base_id }));
}

// ---------------------------------------------------------------- Snippet

const simple = (s: string) => s.toLowerCase().replace(/ä/g, 'a').replace(/ö/g, 'o').replace(/ü/g, 'u').replace(/ß/g, 's');

/** Position der besten Fundstelle im Originaltext (längenerhaltende Faltung), sonst -1. */
export function findHit(content: string, query: string): number {
  const text = simple(content);
  for (const word of queryWords(query)) {
    const w = simple(word);
    const expanded = stem(fold(word));
    const variants = [w, stem(w), expanded, expanded.replace(/ae/g, 'a').replace(/oe/g, 'o').replace(/ue/g, 'u')];
    for (const v of variants) {
      const i = v.length > 1 ? text.indexOf(v) : -1;
      if (i >= 0) return i;
    }
  }
  return -1;
}

export function snippetAt(content: string, at: number): string {
  const start = Math.max(0, at - 80);
  const s = content.slice(start, start + 240).replace(/\s+/g, ' ').trim();
  return (start > 0 ? '… ' : '') + s + (start + 240 < content.length ? ' …' : '');
}

// ---------------------------------------------------------------- Abschnitte und Vektoren

/** Kosinus-Untergrenze: darunter gilt ein Abschnitt als unverwandt. */
const MIN_SIMILARITY = 0.2;
const CHUNK = 1500;
const OVERLAP = 200;

export function chunkText(text: string): { start: number; len: number }[] {
  if (text.length <= CHUNK) return [{ start: 0, len: text.length }];
  const out: { start: number; len: number }[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + CHUNK);
    if (end < text.length) {
      const brk = Math.max(text.lastIndexOf('\n', end), text.lastIndexOf(' ', end));
      if (brk > start + CHUNK - 300) end = brk;
    }
    out.push({ start, len: end - start });
    if (end >= text.length) break;
    start = Math.max(end - OVERLAP, start + 1);
  }
  return out;
}

const pending = new WeakMap<Ctx, Set<Promise<unknown>>>();

function track(ctx: Ctx, p: Promise<unknown>): void {
  const set = pending.get(ctx) ?? new Set();
  pending.set(ctx, set);
  const q = p.catch(() => undefined).finally(() => set.delete(q));
  set.add(q);
}

/** Wartet, bis alle laufenden Hintergrund-Indizierungen fertig sind (für Tests und das geordnete Beenden). */
export async function waitForIndexing(ctx: Ctx): Promise<void> {
  while (pending.get(ctx)?.size) await Promise.all([...pending.get(ctx)!]);
}

function normalize(v: number[]): Float32Array {
  const f = new Float32Array(v);
  let n = 0;
  for (const x of f) n += x * x;
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < f.length; i++) f[i]! /= n;
  return f;
}

/** Texte über den Embedding-Upstream einbetten; null bei fehlender Konfiguration oder Fehler. */
export async function embedTexts(ctx: Ctx, texts: string[]): Promise<Float32Array[] | null> {
  const emb = ctx.config.embedding;
  if (!emb || !texts.length) return null;
  const out: Float32Array[] = [];
  try {
    for (let i = 0; i < texts.length; i += 32) {
      const res = await ctx.fetch(`${emb.baseUrl}/embeddings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(emb.apiKey ? { Authorization: `Bearer ${emb.apiKey}` } : {}), ...emb.headers },
        body: JSON.stringify({ model: emb.model, input: texts.slice(i, i + 32) }),
        signal: AbortSignal.timeout(60_000),
      });
      if (!res.ok) return null;
      const j: any = await res.json();
      const data = (j.data ?? []).sort((a: any, b: any) => a.index - b.index).map((d: any) => normalize(d.embedding));
      if (data.length !== Math.min(32, texts.length - i)) return null;
      out.push(...data);
    }
    return out;
  } catch {
    return null;
  }
}

async function indexVectors(ctx: Ctx, e: IndexedEntry): Promise<void> {
  const chunks = chunkText(e.content);
  const vecs = await embedTexts(ctx, chunks.map((c) => `${e.title}\n${e.content.slice(c.start, c.start + c.len)}`));
  // Eintrag inzwischen gelöscht oder geändert? Dann nicht schreiben.
  const cur = ctx.db.prepare('SELECT content FROM kb_entries WHERE id = ?').get(e.id) as { content: string } | undefined;
  if (!vecs || !cur || cur.content !== e.content) return;
  ctx.db.prepare('DELETE FROM kb_chunks WHERE entry_id = ?').run(e.id);
  const ins = ctx.db.prepare('INSERT INTO kb_chunks(entry_id, base_id, idx, start, len, vec) VALUES(?,?,?,?,?,?)');
  chunks.forEach((c, i) => ins.run(e.id, e.base_id, i, c.start, c.len, Buffer.from(vecs[i]!.buffer)));
}

export function removeVectors(db: Db, entryId: string): void {
  db.prepare('DELETE FROM kb_chunks WHERE entry_id = ?').run(entryId);
}

/** Beim Speichern: alte Vektoren verwerfen, neue im Hintergrund berechnen (nur mit konfiguriertem Embedding). */
export function scheduleIndexing(ctx: Ctx, e: IndexedEntry): void {
  removeVectors(ctx.db, e.id);
  if (ctx.config.embedding) track(ctx, indexVectors(ctx, e));
}

/** Beim Start: fehlende Vektoren nachziehen, begrenzt und nacheinander. */
export function backfillVectors(ctx: Ctx, limit = 200): void {
  if (!ctx.config.embedding) return;
  const rows = ctx.db
    .prepare('SELECT id, base_id, title, content, tags FROM kb_entries WHERE id NOT IN (SELECT entry_id FROM kb_chunks) LIMIT ?')
    .all(limit) as unknown as IndexedEntry[];
  if (!rows.length) return;
  track(
    ctx,
    (async () => {
      for (const e of rows) await indexVectors(ctx, e);
    })(),
  );
}

export interface VectorHit {
  entryId: string;
  baseId: string;
  start: number;
  score: number;
}

export async function vectorSearch(ctx: Ctx, query: string, baseIds: string[], limit = 50): Promise<VectorHit[]> {
  if (!ctx.config.embedding || !baseIds.length) return [];
  const q = await embedTexts(ctx, [clipQuery(query)]);
  if (!q) return [];
  const marks = baseIds.map(() => '?').join(',');
  const rows = ctx.db.prepare(`SELECT entry_id, base_id, start, vec FROM kb_chunks WHERE base_id IN (${marks})`).all(...baseIds) as { entry_id: string; base_id: string; start: number; vec: Uint8Array }[];
  const qv = q[0]!;
  const best = new Map<string, VectorHit>();
  for (const r of rows) {
    const v = new Float32Array(r.vec.slice().buffer);
    if (v.length !== qv.length) continue;
    let dot = 0;
    for (let i = 0; i < v.length; i++) dot += v[i]! * qv[i]!;
    const cur = best.get(r.entry_id);
    if (!cur || dot > cur.score) best.set(r.entry_id, { entryId: r.entry_id, baseId: r.base_id, start: r.start, score: dot });
  }
  return [...best.values()].filter((h) => h.score >= MIN_SIMILARITY).sort((a, b) => b.score - a.score).slice(0, limit);
}

/** Reciprocal Rank Fusion über mehrere Ranglisten (Schlüssel = Eintrags-ID). */
export function rrf(lists: string[][], k = 60): Map<string, number> {
  const out = new Map<string, number>();
  for (const l of lists) l.forEach((id, i) => out.set(id, (out.get(id) ?? 0) + 1 / (k + i + 1)));
  return out;
}
