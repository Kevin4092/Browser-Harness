/**
 * Sitzungen in IndexedDB: je Sitzung ein Datensatz (SessionState + Werkzeuganzeigen + Ordner)
 * und eine kompakte Liste für die Seitenleiste.
 */
import type { SessionState } from '@bh/agent-core';
import type { ChatMessage } from '@bh/model-client';
import type { SessionMeta, SessionRecord, ToolEntry } from '../protocol';
import type { KV } from './kv';

const INDEX = 'index';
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
      const meta = metaOf(slim);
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
