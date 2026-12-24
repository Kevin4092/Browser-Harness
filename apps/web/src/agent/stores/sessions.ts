/**
 * Sitzungen in IndexedDB: je Sitzung ein Datensatz (SessionState + Werkzeuganzeigen + Ordner)
 * und eine kompakte Liste für die Seitenleiste.
 */
import type { SessionState } from '@bh/agent-core';
import type { ChatMessage } from '@bh/model-client';
import type { SessionFolder, SessionMeta, SessionRecord, SessionSearchHit, ToolEntry } from '../protocol';
import type { KV } from './kv';

const INDEX = 'index';
const FOLDERS = 'folders';
const rec = (id: string) => `s:${id}`;

/** Text einer Nachricht für Vorschau und Suche */
export function messagePlainText(m: ChatMessage): string {
  if (typeof m.content === 'string') return m.content;
  return (m.content ?? []).map((p) => (p.type === 'text' ? p.text : '')).join(' ');
}

export function metaOf(record: SessionRecord): SessionMeta {
  const s = record.state;
  const firstUser = s.messages.find((m) => m.role === 'user');
  return {
    id: s.id,
    title: s.title,
    created: s.created,
    updated: s.updated,
    folders: record.folders,
    preview: firstUser ? messagePlainText(firstUser).slice(0, 200) : undefined,
    messageCount: s.messages.length,
  };
}

const MAX_TEXT = 300_000;
const MAX_CONTENT = 20_000;

function clip(s: string | undefined, max: number): string | undefined {
  if (s === undefined || s.length <= max) return s;
  return `${s.slice(0, max)}\n…(für die Anzeige gekürzt)`;
}

/** Werkzeuganzeigen für die Ablage verkleinern (große Diffs, viele Bilder). */
export function slimToolEntry(t: ToolEntry): ToolEntry {
  const out: ToolEntry = { ...t };
  if (t.result) {
    const r = { ...t.result, content: clip(t.result.content, MAX_CONTENT) ?? '' };
    const d = t.result.display;
    if (d?.type === 'diff') r.display = { ...d, before: clip(d.before, MAX_TEXT) ?? '', after: clip(d.after, MAX_TEXT) ?? '' };
    else if (d?.type === 'images') r.display = { ...d, images: d.images.slice(0, 6) };
    else if (d?.type === 'code-run') r.display = { ...d, stdout: clip(d.stdout, MAX_CONTENT) ?? '', stderr: clip(d.stderr, MAX_CONTENT) ?? '', images: d.images?.slice(0, 6) };
    else if (d?.type === 'text') r.display = { ...d, text: clip(d.text, MAX_CONTENT) ?? '' };
    out.result = r;
  }
  if (t.sub) out.sub = { ...t.sub, tools: t.sub.tools.map(slimToolEntry) };
  return out;
}

export class SessionStore {
  private chain: Promise<unknown> = Promise.resolve();
  constructor(private kv: KV) {}

  /** Schreibzugriffe nacheinander, damit der Index konsistent bleibt */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.chain.then(fn, fn);
    this.chain = p.catch(() => undefined);
    return p;
  }

  async list(): Promise<SessionMeta[]> {
    const idx = (await this.kv.get<SessionMeta[]>(INDEX)) ?? [];
    return [...idx].sort((a, b) => b.updated - a.updated);
  }

  async get(id: string): Promise<SessionRecord | undefined> {
    return this.kv.get<SessionRecord>(rec(id));
  }

  save(record: SessionRecord): Promise<SessionMeta[]> {
    return this.serial(async () => {
      const slim: SessionRecord = {
        ...record,
        tools: Object.fromEntries(Object.entries(record.tools).map(([k, v]) => [k, slimToolEntry(v)])),
      };
      await this.kv.set(rec(record.state.id), slim);
      const idx = (await this.kv.get<SessionMeta[]>(INDEX)) ?? [];
      const old = idx.find((m) => m.id === record.state.id);
      const meta: SessionMeta = { ...metaOf(slim), pinned: old?.pinned, archived: old?.archived, folderId: old?.folderId };
      const next = [meta, ...idx.filter((m) => m.id !== meta.id)];
      await this.kv.set(INDEX, next);
      return [...next].sort((a, b) => b.updated - a.updated);
    });
  }

  delete(id: string): Promise<SessionMeta[]> {
    return this.serial(async () => {
      await this.kv.del(rec(id));
      const idx = ((await this.kv.get<SessionMeta[]>(INDEX)) ?? []).filter((m) => m.id !== id);
      await this.kv.set(INDEX, idx);
      return [...idx].sort((a, b) => b.updated - a.updated);
    });
  }

  /** Löscht nicht angeheftete Sitzungen, deren letzte Änderung länger als `days` Tage zurückliegt (außer `keepId`). */
  pruneOlderThan(days: number, keepId?: string, now = Date.now()): Promise<{ deleted: string[]; sessions: SessionMeta[] }> {
    return this.serial(async () => {
      const idx = (await this.kv.get<SessionMeta[]>(INDEX)) ?? [];
      if (days <= 0) return { deleted: [], sessions: [...idx].sort((a, b) => b.updated - a.updated) };
      const cutoff = now - days * 86_400_000;
      const deleted: string[] = [];
      const kept: SessionMeta[] = [];
      for (const m of idx) {
        if (!m.pinned && m.id !== keepId && m.updated < cutoff) {
          deleted.push(m.id);
          await this.kv.del(rec(m.id));
        } else {
          kept.push(m);
        }
      }
      if (deleted.length) await this.kv.set(INDEX, kept);
      return { deleted, sessions: [...kept].sort((a, b) => b.updated - a.updated) };
    });
  }

  /** Anheften, archivieren, einem Ordner zuordnen */
  updateMeta(id: string, patch: { pinned?: boolean; archived?: boolean; folderId?: string | null }): Promise<SessionMeta[]> {
    return this.serial(async () => {
      const idx = ((await this.kv.get<SessionMeta[]>(INDEX)) ?? []).map((m) => {
        if (m.id !== id) return m;
        const n = { ...m };
        if (patch.pinned !== undefined) n.pinned = patch.pinned || undefined;
        if (patch.archived !== undefined) n.archived = patch.archived || undefined;
        if (patch.folderId !== undefined) n.folderId = patch.folderId ?? undefined;
        return n;
      });
      await this.kv.set(INDEX, idx);
      return [...idx].sort((a, b) => b.updated - a.updated);
    });
  }

  async folders(): Promise<SessionFolder[]> {
    return ((await this.kv.get<SessionFolder[]>(FOLDERS)) ?? []).sort((a, b) => a.name.localeCompare(b.name, 'de'));
  }

  saveFolder(f: { id?: string; name: string }): Promise<SessionFolder[]> {
    return this.serial(async () => {
      const list = (await this.kv.get<SessionFolder[]>(FOLDERS)) ?? [];
      const name = f.name.trim().slice(0, 60) || 'Neuer Ordner';
      const next = f.id ? list.map((x) => (x.id === f.id ? { ...x, name } : x)) : [...list, { id: `sf_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, name, created: Date.now() }];
      await this.kv.set(FOLDERS, next);
      return next.sort((a, b) => a.name.localeCompare(b.name, 'de'));
    });
  }

  /** Ordner löschen; die Sitzungen darin bleiben erhalten (ohne Ordner) */
  deleteFolder(id: string): Promise<{ folders: SessionFolder[]; sessions: SessionMeta[] }> {
    return this.serial(async () => {
      const folders = ((await this.kv.get<SessionFolder[]>(FOLDERS)) ?? []).filter((x) => x.id !== id);
      await this.kv.set(FOLDERS, folders);
      const idx = ((await this.kv.get<SessionMeta[]>(INDEX)) ?? []).map((m) => (m.folderId === id ? { ...m, folderId: undefined } : m));
      await this.kv.set(INDEX, idx);
      return { folders: folders.sort((a, b) => a.name.localeCompare(b.name, 'de')), sessions: [...idx].sort((a, b) => b.updated - a.updated) };
    });
  }

  /** Volltextsuche über Titel und alle Nachrichten (Nutzer und Assistent) */
  async search(query: string, max = 40): Promise<SessionSearchHit[]> {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const idx = (await this.kv.get<SessionMeta[]>(INDEX)) ?? [];
    const records = await this.kv.getMany<SessionRecord>(idx.map((m) => rec(m.id)));
    const hits: (SessionSearchHit & { score: number })[] = [];
    idx.forEach((m, i) => {
      const r = records[i];
      if (!r) return;
      const texts = [m.title, ...r.state.messages.filter((x) => x.role === 'user' || x.role === 'assistant').map((x) => x.display ?? messagePlainText(x))];
      const all = texts.join('\n').toLowerCase();
      if (!words.every((w) => all.includes(w))) return;
      const first = texts.find((t) => t.toLowerCase().includes(words[0]!)) ?? m.title;
      const pos = first.toLowerCase().indexOf(words[0]!);
      const start = Math.max(0, pos - 50);
      const snippet = `${start > 0 ? '…' : ''}${first.slice(start, pos + 110).replace(/\s+/g, ' ').trim()}${pos + 110 < first.length ? '…' : ''}`;
      hits.push({ id: m.id, title: m.title, updated: m.updated, snippet, archived: m.archived, score: m.title.toLowerCase().includes(words[0]!) ? 2 : 1 });
    });
    return hits.sort((a, b) => b.score - a.score || b.updated - a.updated).slice(0, max).map(({ score, ...h }) => (void score, h));
  }

  rename(id: string, title: string): Promise<SessionMeta[]> {
    return this.serial(async () => {
      const r = await this.kv.get<SessionRecord>(rec(id));
      if (r) {
        r.state.title = title;
        await this.kv.set(rec(id), r);
      }
      const idx = ((await this.kv.get<SessionMeta[]>(INDEX)) ?? []).map((m) => (m.id === id ? { ...m, title } : m));
      await this.kv.set(INDEX, idx);
      return [...idx].sort((a, b) => b.updated - a.updated);
    });
  }
}

/** Suche in der Sitzungsliste (Titel und erste Nachricht), ohne Groß-/Kleinschreibung */
export function filterSessions(list: SessionMeta[], query: string): SessionMeta[] {
  const q = query.trim().toLowerCase();
  if (!q) return list;
  const words = q.split(/\s+/);
  return list.filter((m) => {
    const hay = `${m.title} ${m.preview ?? ''} ${m.folders.map((f) => f.name).join(' ')}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** Leere Sitzungen (ohne Nachrichten) nicht in der Liste ablegen */
export function isEmptySession(state: SessionState): boolean {
  return state.messages.length === 0;
}
