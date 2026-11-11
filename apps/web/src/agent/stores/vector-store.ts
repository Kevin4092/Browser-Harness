/**
 * Semantischer Index je Arbeitsordner in IndexedDB.
 * Ein Datensatz pro Datei (alle Abschnitte), Schlüssel `<arbeitsbereich>\u0000<pfad>`.
 */
import type { VectorEntry, VectorStore } from '@bh/agent-core';
import type { KV } from './kv';

const SEP = '\u0000';

export class IdbVectorStore implements VectorStore {
  constructor(
    private kv: KV,
    /** Kennung des Arbeitsbereichs (z. B. sortierte Ordner-IDs) */
    private workspace: () => string,
  ) {}

  private prefix(): string {
    return `${this.workspace()}${SEP}`;
  }

  async all(): Promise<VectorEntry[]> {
    const p = this.prefix();
    const out: VectorEntry[] = [];
    for (const [k, v] of await this.kv.entries<VectorEntry[]>()) if (k.startsWith(p)) out.push(...v);
    return out;
  }

  async putMany(entries: VectorEntry[]): Promise<void> {
    const byPath = new Map<string, VectorEntry[]>();
    for (const e of entries) {
      const list = byPath.get(e.path) ?? [];
      list.push(e);
      byPath.set(e.path, list);
    }
    const p = this.prefix();
    const keys = [...byPath.keys()].map((path) => p + path);
    const existing = await this.kv.getMany<VectorEntry[]>(keys);
    const items: [string, unknown][] = [];
    [...byPath.entries()].forEach(([path, list], i) => {
      const merged = new Map((existing[i] ?? []).map((e) => [e.id, e]));
      for (const e of list) merged.set(e.id, e);
      items.push([p + path, [...merged.values()].sort((a, b) => a.chunk - b.chunk)]);
    });
    await this.kv.setMany(items);
  }

  async deleteByPath(path: string): Promise<void> {
    await this.kv.del(this.prefix() + path);
  }

  async clear(): Promise<void> {
    const p = this.prefix();
    await this.kv.delMany((await this.kv.keys()).filter((k) => k.startsWith(p)));
  }
}
