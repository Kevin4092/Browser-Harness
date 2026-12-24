/**
 * Suche in Wissenssammlungen: Volltext über Titel, Inhalt und Schlagworte (SQLite FTS5 bzw. PostgreSQL tsvector) und, wenn ein Embedding-Dienst
 * konfiguriert ist, Vektorsuche über Textabschnitte. Beides wird per Reciprocal Rank Fusion (k = 60) vereint.
 * Die Rechteprüfung geschieht vor dem Aufruf: es werden nur die übergebenen Sammlungs-IDs durchsucht.
 */
import type { Ctx } from './context.js';
import { kvGet, kvSet, type Db, type Sql } from './db.js';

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

/** Häufige Füllwörter (gefaltet), damit Fragen wie „Wie hoch ist die Kündigungsfrist?“ nicht auf „die“ oder „ist“ treffen */
const STOPWORDS = new Set(
  (
    'der die das den dem des ein eine einer eines einem einen und oder aber mit ohne von vom zu zum zur im in am an auf aus bei beim fuer ueber unter vor nach zwischen durch bis seit um als wie was wer wo wann warum welche welcher welches ' +
    'ist sind war waren wird werden wurde wurden hat haben hatte hatten kann koennen muss muessen soll sollen darf duerfen ' +
    'nicht kein keine keinen auch noch schon sehr mehr nur alle alles dieser diese dieses ich wir ihr sie mein dein unser ' +
    'the and for with from that this are was were have has had how what who where when why which can not into about'
  ).split(' '),
);

function queryWords(q: string): string[] {
  return [...new Set(clipQuery(q).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1))].slice(0, MAX_QUERY_WORDS);
}

export function searchTerms(q: string): string[] {
  const raw = [...new Set(fold(clipQuery(q)).split(/[^\p{L}\p{N}]+/u).filter((t) => t.length > 1))];
  const content = raw.filter((t) => !STOPWORDS.has(t));
  const chosen = content.length ? content : raw;
  return [...new Set(chosen.map(stem))].slice(0, MAX_QUERY_WORDS);
}

// ---------------------------------------------------------------- FTS

export interface IndexedEntry {
  id: string;
  base_id: string;
  title: string;
  content: string;
  tags: string; // JSON-Liste
}

export async function ftsRemove(db: Sql, entryId: string): Promise<void> {
  await db.run('DELETE FROM kb_fts WHERE entry_id = ?', entryId);
}

/** Für PostgreSQL dieselbe Zerlegung wie bei SQLite (unicode61): nur Buchstaben und Ziffern sind Wörter. */
const words = (s: string) => s.split(/[^\p{L}\p{N}]+/u).join(' ');

/** Innerhalb einer Transaktion aufrufen (Entfernen und Einfügen gehören zusammen). */
export async function ftsIndex(t: Sql, art: Db['art'], e: IndexedEntry): Promise<void> {
  await ftsRemove(t, e.id);
  let tags = '';
  try {
    tags = (JSON.parse(e.tags) as string[]).join(' ');
  } catch {
    /* keine Schlagworte */
  }
  if (art === 'sqlite') {
    await t.run('INSERT INTO kb_fts(entry_id, base_id, title, content, tags) VALUES(?,?,?,?,?)', e.id, e.base_id, fold(e.title), fold(e.content), fold(tags));
  } else {
    // Gewichte: A = Titel, B = Schlagworte, C = Inhalt
    await t.run(
      `INSERT INTO kb_fts(entry_id, base_id, doc) VALUES(?, ?,
         setweight(to_tsvector('simple', ?), 'A') || setweight(to_tsvector('simple', ?), 'B') || setweight(to_tsvector('simple', ?), 'C'))`,
      e.id,
      e.base_id,
      words(fold(e.title)),
      words(fold(tags)),
      words(fold(e.content)),
    );
  }
}

/** Gleicht den Index beim Start mit den Einträgen ab (fehlende nachziehen, verwaiste entfernen). */
export async function ftsSync(db: Db): Promise<void> {
  await db.run('DELETE FROM kb_fts WHERE entry_id NOT IN (SELECT id FROM kb_entries)');
  const missing = await db.all<{ id: string; base_id: string }>('SELECT id, base_id FROM kb_entries WHERE id NOT IN (SELECT entry_id FROM kb_fts)');
  for (const m of missing) {
    // Unter der Sperre der Sammlung neu lesen: eine andere Instanz kann den Eintrag inzwischen ändern oder löschen
    await db.tx(async (t) => {
      const e = await t.get<IndexedEntry>('SELECT id, base_id, title, content, tags FROM kb_entries WHERE id = ?', m.id);
      if (e) await ftsIndex(t, db.art, e);
    }, `kb:${m.base_id}`);
  }
}

/** Entry-IDs in Rangfolge (bm25 bzw. ts_rank; Titel zählt mehr als Schlagworte, diese mehr als Inhalt). */
export async function ftsSearch(db: Db, terms: string[], baseIds: string[], limit = 50): Promise<{ entryId: string; baseId: string }[]> {
  if (!terms.length || !baseIds.length) return [];
  const marks = baseIds.map(() => '?').join(',');
  let rows: { entry_id: string; base_id: string }[];
  // Die Wörter bestehen nur aus Buchstaben und Ziffern (searchTerms): keine Suchsyntax einschleusbar
  if (db.art === 'sqlite') {
    const match = terms.map((t) => `"${t}"*`).join(' OR ');
    rows = await db.all(`SELECT entry_id, base_id FROM kb_fts WHERE kb_fts MATCH ? AND base_id IN (${marks}) ORDER BY bm25(kb_fts, 0, 0, 6, 1, 3) LIMIT ?`, match, ...baseIds, limit);
  } else {
    const match = terms.map((t) => `${t}:*`).join(' | ');
    rows = await db.all(
      `SELECT entry_id, base_id FROM kb_fts, to_tsquery('simple', ?) AS q WHERE doc @@ q AND base_id IN (${marks})
       ORDER BY ts_rank('{0.1, 0.17, 0.5, 1.0}', doc, q, 1) DESC, entry_id LIMIT ?`,
      match,
      ...baseIds,
      limit,
    );
  }
  return rows.map((r) => ({ entryId: r.entry_id, baseId: r.base_id }));
}

// ---------------------------------------------------------------- Snippet

const simple = (s: string) => s.toLowerCase().replace(/ä/g, 'a').replace(/ö/g, 'o').replace(/ü/g, 'u').replace(/ß/g, 's');

/** Position der besten Fundstelle im Originaltext (bevorzugt inhaltliche Begriffe und Stellen mit mehreren Treffern), sonst -1. */
export function findHit(content: string, query: string): number {
  const text = simple(content);
  const all = queryWords(query);
  const contentWords = all.filter((w) => !STOPWORDS.has(fold(w)));
  const ranked = [...(contentWords.length ? contentWords : all)].sort((a, b) => b.length - a.length);
  const variantsOf = (word: string) => {
    const w = simple(word);
    const expanded = stem(fold(word));
    return [...new Set([w, stem(w), expanded, expanded.replace(/ae/g, 'a').replace(/oe/g, 'o').replace(/ue/g, 'u')])].filter((v) => v.length > 1);
  };
  const perWord = ranked.map((word) => {
    const vars = variantsOf(word);
    const positions: number[] = [];
    for (const v of vars) {
      let from = 0;
      while (positions.length < 8) {
        const i = text.indexOf(v, from);
        if (i < 0) break;
        positions.push(i);
        from = i + v.length;
      }
      if (positions.length) break;
    }
    return { len: word.length, positions };
  });
  const candidates = perWord.flatMap((w) => w.positions);
  if (!candidates.length) return -1;
  // Stelle mit den meisten verschiedenen Suchbegriffen im Ausschnitt (240 Zeichen) wählen
  let bestPos = candidates[0]!;
  let bestScore = -1;
  for (const pos of candidates) {
    let distinct = 0;
    let weight = 0;
    for (const w of perWord) {
      if (w.positions.some((p) => p >= pos - 80 && p <= pos + 160)) {
        distinct++;
        weight += w.len;
      }
    }
    const score = distinct * 1000 + weight;
    if (score > bestScore) {
      bestScore = score;
      bestPos = pos;
    }
  }
  return bestPos;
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

/** Modell, mit dem die gespeicherten Vektoren berechnet sind. Vektoren verschiedener Modelle sind nicht vergleichbar. */
const VECTOR_MODEL = 'embedding_model';

/** false = der Dienst hat keine Vektoren geliefert */
async function indexVectors(ctx: Ctx, e: IndexedEntry): Promise<boolean> {
  const model = ctx.config.embedding?.model;
  const chunks = chunkText(e.content);
  const vecs = await embedTexts(ctx, chunks.map((c) => `${e.title}\n${e.content.slice(c.start, c.start + c.len)}`));
  if (!vecs) return false;
  await ctx.db.tx(async (t) => {
    // Eintrag inzwischen gelöscht oder geändert, oder ein anderes Modell eingestellt? Dann nicht schreiben.
    const cur = await t.get<{ content: string }>('SELECT content FROM kb_entries WHERE id = ?', e.id);
    if (!cur || cur.content !== e.content) return;
    const valid = await kvGet<string>(t, VECTOR_MODEL);
    if (valid !== undefined && valid !== model) return;
    await removeVectors(t, e.id);
    for (const [i, c] of chunks.entries()) {
      await t.run('INSERT INTO kb_chunks(entry_id, base_id, idx, start, len, vec) VALUES(?,?,?,?,?,?)', e.id, e.base_id, i, c.start, c.len, Buffer.from(vecs[i]!.buffer));
    }
  }, `kb:${e.base_id}`);
  return true;
}

/**
 * Nach einem Wechsel des Embedding-Modells alle Vektoren neu berechnen. Die Sperre sorgt dafür, dass bei mehreren
 * Instanzen nur eine damit anfängt. force: auf Wunsch auch ohne Wechsel.
 */
export async function syncVectorModel(ctx: Ctx, force = false): Promise<void> {
  const model = ctx.config.embedding?.model;
  if (!model) return;
  const stale = await ctx.db.tx(async (t) => {
    const known = await kvGet<string>(t, VECTOR_MODEL);
    if (known === model && !force) return false;
    await kvSet(t, VECTOR_MODEL, model);
    // Beim ersten Mal ist nichts vermerkt: Die vorhandenen Vektoren stammen vom bisher eingestellten Modell
    if (known === undefined && !force) return false;
    await t.run('DELETE FROM kb_chunks');
    return true;
  }, VECTOR_MODEL);
  if (stale) backfillVectors(ctx);
}

export async function vectorProgress(ctx: Ctx): Promise<{ done: number; total: number }> {
  const row = await ctx.db.get<{ done: number; total: number }>('SELECT (SELECT COUNT(DISTINCT entry_id) FROM kb_chunks) AS done, (SELECT COUNT(*) FROM kb_entries) AS total');
  return { done: Number(row?.done ?? 0), total: Number(row?.total ?? 0) };
}

export async function removeVectors(db: Sql, entryId: string): Promise<void> {
  await db.run('DELETE FROM kb_chunks WHERE entry_id = ?', entryId);
}

/** Nach dem Speichern: neue Vektoren im Hintergrund berechnen, nacheinander (die alten entfernt die Speicher-Transaktion). */
export function scheduleIndexing(ctx: Ctx, entries: IndexedEntry[]): void {
  if (!ctx.config.embedding || !entries.length) return;
  track(
    ctx,
    (async () => {
      let failed = 0;
      for (const e of entries) {
        failed = (await indexVectors(ctx, e)) ? 0 : failed + 1;
        if (failed >= 3) return;
      }
    })(),
  );
}

const PAGE = 200;

/** Fehlende Vektoren nacheinander nachziehen. Antwortet der Dienst mehrmals nicht, ist beim nächsten Start wieder Zeit. */
export function backfillVectors(ctx: Ctx): void {
  const model = ctx.config.embedding?.model;
  if (!model) return;
  track(
    ctx,
    (async () => {
      let after = '';
      let failed = 0;
      for (;;) {
        const rows = await ctx.db.all<IndexedEntry>('SELECT id, base_id, title, content, tags FROM kb_entries WHERE id > ? AND id NOT IN (SELECT entry_id FROM kb_chunks) ORDER BY id LIMIT ?', after, PAGE);
        for (const e of rows) {
          if (ctx.config.embedding?.model !== model) return;
          failed = (await indexVectors(ctx, e)) ? 0 : failed + 1;
          if (failed >= 3) return;
        }
        if (rows.length < PAGE) return;
        after = rows[rows.length - 1]!.id;
      }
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
  const rows = await ctx.db.all<{ entry_id: string; base_id: string; start: number; vec: Uint8Array }>(`SELECT entry_id, base_id, start, vec FROM kb_chunks WHERE base_id IN (${marks})`, ...baseIds);
  const qv = q[0]!;
  const best = new Map<string, VectorHit>();
  for (const r of rows) {
    const v = new Float32Array(new Uint8Array(r.vec).buffer);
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
