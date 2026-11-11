/**
 * Textcache für extrahierte Dokumente (IndexedDB), begrenzt nach Anzahl und Gesamtgröße.
 * Der Schlüssel enthält Pfad, Größe und Änderungszeit; veraltete Einträge werden also nie getroffen
 * und verschwinden mit der Zeit über die Verdrängung (am längsten nicht genutzt zuerst).
 */
import type { ExtractedDocument, TextCache } from '@bh/agent-core';
import type { KV } from './kv';

interface Meta {
  key: string;
  size: number;
  used: number;
}

const META = '__meta';

export interface TextCacheOptions {
  maxEntries?: number;
  maxChars?: number;
  /** Präfix, z. B. Arbeitsordner-ID, damit gleichnamige Pfade verschiedener Ordner nicht kollidieren */
  scope?: () => string;
}

export class IdbTextCache implements TextCache {
  private meta: Map<string, Meta> | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private maxEntries: number;
  private maxChars: number;

  constructor(
    private kv: KV,
    private opts: TextCacheOptions = {},
  ) {
    this.maxEntries = opts.maxEntries ?? 400;
    this.maxChars = opts.maxChars ?? 40_000_000;
  }

  private k(key: string): string {
    return `${this.opts.scope?.() ?? ''}|${key}`;
  }

  private async loadMeta(): Promise<Map<string, Meta>> {
    if (!this.meta) {
      const list = (await this.kv.get<Meta[]>(META)) ?? [];
      this.meta = new Map(list.map((m) => [m.key, m]));
    }
    return this.meta;
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.chain.then(fn, fn);
    this.chain = p.catch(() => undefined);
    return p;
  }

  async get(key: string): Promise<ExtractedDocument | undefined> {
    const k = this.k(key);
    const meta = await this.loadMeta();
    const m = meta.get(k);
    if (!m) return undefined;
    const doc = await this.kv.get<ExtractedDocument>(k);
    if (!doc) {
      meta.delete(k);
      return undefined;
    }
    m.used = Date.now();
    return doc;
  }

  set(key: string, doc: ExtractedDocument): Promise<void> {
    return this.serial(async () => {
      const k = this.k(key);
      const size = (doc.text?.length ?? 0) + (doc.pages?.reduce((n, p) => n + p.text.length, 0) ?? 0);
      if (size > this.maxChars / 4) return; // einzelne Riesendokumente nicht cachen
      const meta = await this.loadMeta();
      meta.set(k, { key: k, size, used: Date.now() });
      await this.kv.set(k, doc);
      const evict: string[] = [];
      const sorted = [...meta.values()].sort((a, b) => a.used - b.used);
      let total = sorted.reduce((n, m) => n + m.size, 0);
      let count = sorted.length;
      for (const m of sorted) {
        if (count <= this.maxEntries && total <= this.maxChars) break;
        if (m.key === k) continue;
        evict.push(m.key);
        meta.delete(m.key);
        total -= m.size;
        count--;
      }
      if (evict.length) await this.kv.delMany(evict);
      await this.kv.set(META, [...meta.values()]);
    });
  }

  /** Anzahl Einträge (für Tests und Einstellungen) */
  async size(): Promise<number> {
    return (await this.loadMeta()).size;
  }
}
