import { type Services, type Tool, type ToolContext, type VectorEntry } from '@bh/agent-core';
import { type FileSystem, isInside, isReadable, normalizePath } from '@bh/fs';
import type { GatewayClient } from '@bh/model-client';
import MiniSearch from 'minisearch';
import { DOCUMENT_KINDS, decodeWithInfo, detectKind } from './util.js';

/** Teilt Text in überlappende Abschnitte an Absatzgrenzen. */
export function chunkText(text: string, size = 1500, overlap = 200): string[] {
  const clean = text.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!clean) return [];
  if (clean.length <= size) return [clean];
  const paras = clean.split(/\n\n+/);
  const chunks: string[] = [];
  let cur = '';
  for (const p of paras) {
    if (cur && cur.length + p.length + 2 > size) {
      chunks.push(cur);
      cur = cur.slice(Math.max(0, cur.length - overlap));
    }
    if (p.length > size) {
      for (let i = 0; i < p.length; i += size - overlap) {
        const piece = p.slice(i, i + size);
        if (cur) {
          chunks.push(cur);
          cur = '';
        }
        chunks.push(piece);
      }
      continue;
    }
    cur = cur ? `${cur}\n\n${p}` : p;
  }
  if (cur.trim()) chunks.push(cur);
  return chunks;
}

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

export interface IndexProgress {
  done: number;
  total: number;
  current?: string;
}

/**
 * Semantischer Index über die Dateien des Arbeitsordners.
 * Vektoren vom Embedding-Modell (Gateway), gespeichert lokal (VectorStore),
 * kombiniert mit Volltextsuche (BM25) per Reciprocal Rank Fusion.
 */
export class SemanticIndex {
  constructor(
    private fs: FileSystem,
    private services: Services & { gateway: GatewayClient },
    private extractText: (path: string) => Promise<string | null>,
  ) {}

  /** Teil der Fassung einer Datei: Nach einem Modellwechsel gelten alle Vektoren als veraltet */
  private get model(): string {
    return this.services.embeddingModel ? `:${this.services.embeddingModel}` : '';
  }

  /** Bringt den Index auf Stand. Liefert, wie viele Dateien noch fehlen (bei maxFiles). */
  async update(opts: { path?: string; maxFiles?: number; signal?: AbortSignal; onProgress?: (p: IndexProgress) => void } = {}): Promise<{ indexed: number; pending: number; removed: number }> {
    const store = this.services.vectors!;
    const root = normalizePath(opts.path ?? '');
    const existing = await store.all();
    const versions = new Map<string, string>();
    for (const e of existing) versions.set(e.path, e.version);

    const files: { path: string; version: string }[] = [];
    const seen = new Set<string>();
    for await (const f of this.fs.walk(root, { signal: opts.signal })) {
      if (f.size > 30 * 1024 * 1024) continue;
      seen.add(f.path);
      const version = `${f.size}:${f.mtime}${this.model}`;
      if (versions.get(f.path) !== version) files.push({ path: f.path, version });
    }
    let removed = 0;
    for (const p of versions.keys()) {
      if (isInside(p, root) && !seen.has(p)) {
        await store.deleteByPath(p);
        removed++;
      }
    }
    const max = opts.maxFiles ?? Infinity;
    const batch = files.slice(0, max);
    let indexed = 0;
    for (const [n, f] of batch.entries()) {
      if (opts.signal?.aborted) break;
      opts.onProgress?.({ done: n, total: batch.length, current: f.path });
      const text = await this.extractText(f.path).catch(() => null);
      await store.deleteByPath(f.path);
      if (!text?.trim()) {
        // Platzhalter, damit die Datei nicht jedes Mal erneut versucht wird
        await store.putMany([{ id: `${f.path}#-1`, path: f.path, chunk: -1, text: '', version: f.version, vector: [] }]);
        continue;
      }
      const chunks = chunkText(text).slice(0, 200);
      const entries: VectorEntry[] = [];
      for (let i = 0; i < chunks.length; i += 32) {
        const part = chunks.slice(i, i + 32);
        const { embeddings } = await this.services.gateway.embed(
          part.map((c) => `${f.path}\n${c}`),
          opts.signal,
        );
        part.forEach((c, k) => entries.push({ id: `${f.path}#${i + k}`, path: f.path, chunk: i + k, text: c, version: f.version, vector: embeddings[k] ?? [] }));
      }
      await store.putMany(entries);
      indexed++;
    }
    opts.onProgress?.({ done: batch.length, total: batch.length });
    return { indexed, pending: files.length - batch.length, removed };
  }

  async search(query: string, opts: { path?: string; limit?: number; signal?: AbortSignal } = {}): Promise<{ path: string; text: string; score: number }[]> {
    const limit = opts.limit ?? 8;
    const root = normalizePath(opts.path ?? '');
    const all = (await this.services.vectors!.all()).filter((e) => e.chunk >= 0 && isInside(e.path, root) && isReadable(this.fs, e.path));
    if (!all.length) return [];
    const [qv] = (await this.services.gateway.embed([query], opts.signal)).embeddings;
    const byVector = all
      .map((e) => ({ e, s: qv && e.version.endsWith(this.model) ? cosine(qv, e.vector) : 0 }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, 50);
    const ms = new MiniSearch<{ id: string; text: string; path: string }>({ fields: ['text', 'path'], storeFields: ['id'] });
    ms.addAll(all.map((e) => ({ id: e.id, text: e.text, path: e.path })));
    const byText = ms.search(query, { fuzzy: 0.2, prefix: true }).slice(0, 50);
    const score = new Map<string, number>();
    byVector.forEach(({ e }, rank) => score.set(e.id, (score.get(e.id) ?? 0) + 1 / (60 + rank)));
    byText.forEach((r, rank) => score.set(String(r.id), (score.get(String(r.id)) ?? 0) + 1 / (60 + rank)));
    const byId = new Map(all.map((e) => [e.id, e]));
    return [...score.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([id, s]) => ({ path: byId.get(id)!.path, text: byId.get(id)!.text, score: s }));
  }
}

/** Text einer Datei für den Index (Text oder Dokument) */
export function makeExtractor(ctx: Pick<ToolContext, 'fs' | 'services'> & Partial<ToolContext>): (path: string) => Promise<string | null> {
  return async (path) => {
    const fakeCtx = ctx as ToolContext;
    const kind = detectKind(fakeCtx, path);
    if (kind === 'text') return decodeWithInfo(await ctx.fs.readFile(path)).text;
    if (DOCUMENT_KINDS.has(kind) && ctx.services.documents) {
      const bytes = await ctx.fs.readFile(path);
      return (await ctx.services.documents.extract(bytes, path)).text;
    }
    return null;
  };
}

export const SemanticSearchTool: Tool<{ query: string; path?: string; limit?: number }> = {
  name: 'SemanticSearch',
  label: 'Inhaltssuche',
  kind: 'read',
  description: `Bedeutungsbasierte Suche über alle Texte und Dokumente im Arbeitsordner (findet auch umschriebene Stellen, z. B. "Kündigungsfrist" findet "kann mit einer Frist von drei Monaten beendet werden"). Liefert passende Abschnitte mit Dateipfad. Für exakte Wörter/Zahlen ist Grep besser. Der Index wird bei Bedarf automatisch aktualisiert.`,
  parameters: {
    type: 'object',
    properties: { query: { type: 'string' }, path: { type: 'string' }, limit: { type: 'integer' } },
    required: ['query'],
  },
  isEnabled: ({ services }) => !!services.gateway && !!services.vectors,
  paths: (i) => [i.path ?? ''],
  title: (i) => `"${i.query}"`,
  async run(i, ctx) {
    const index = new SemanticIndex(ctx.fs, ctx.services as Services & { gateway: GatewayClient }, makeExtractor(ctx));
    const upd = await index.update({ path: i.path, maxFiles: 150, signal: ctx.signal });
    const hits = await index.search(i.query, { path: i.path, limit: Math.min(i.limit ?? 8, 20), signal: ctx.signal });
    const note = upd.pending ? `\n\nHinweis: ${upd.pending} Dateien sind noch nicht im Index (Befehl /index baut ihn vollständig auf).` : '';
    if (!hits.length) return { content: `Keine passenden Stellen gefunden.${note}` };
    return {
      content: hits.map((h, n) => `${n + 1}. ${h.path}\n${h.text.slice(0, 800)}`).join('\n\n---\n\n') + note,
      display: { type: 'files', paths: [...new Set(hits.map((h) => h.path))] },
    };
  },
};
