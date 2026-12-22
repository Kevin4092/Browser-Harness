/**
 * Kleine Schlüssel-Wert-Ablage. Im Browser IndexedDB (idb-keyval), in Tests Arbeitsspeicher.
 * Hauptthread und Worker greifen auf dieselben IndexedDB-Datenbanken zu.
 */
import { clear, createStore, del, delMany, entries, get, getMany, keys, set, setMany, update, type UseStore } from 'idb-keyval';

export interface KV {
  get<T>(key: string): Promise<T | undefined>;
  getMany<T>(keys: string[]): Promise<(T | undefined)[]>;
  set(key: string, value: unknown): Promise<void>;
  setMany(items: [string, unknown][]): Promise<void>;
  del(key: string): Promise<void>;
  delMany(keys: string[]): Promise<void>;
  keys(): Promise<string[]>;
  entries<T>(): Promise<[string, T][]>;
  clear(): Promise<void>;
}

export class MemoryKV implements KV {
  readonly map = new Map<string, unknown>();
  async get<T>(key: string) {
    return structuredClone(this.map.get(key)) as T | undefined;
  }
  async getMany<T>(ks: string[]) {
    return ks.map((k) => structuredClone(this.map.get(k)) as T | undefined);
  }
  async set(key: string, value: unknown) {
    this.map.set(key, structuredClone(value));
  }
  async setMany(items: [string, unknown][]) {
    for (const [k, v] of items) this.map.set(k, structuredClone(v));
  }
  async del(key: string) {
    this.map.delete(key);
  }
  async delMany(ks: string[]) {
    for (const k of ks) this.map.delete(k);
  }
  async keys() {
    return [...this.map.keys()];
  }
  async entries<T>() {
    return [...this.map].map(([k, v]) => [k, structuredClone(v) as T] as [string, T]);
  }
  async clear() {
    this.map.clear();
  }
}

export class IdbKV implements KV {
  private store: UseStore;
  constructor(db: string, storeName = 'kv') {
    this.store = createStore(db, storeName);
  }
  get<T>(key: string) {
    return get<T>(key, this.store);
  }
  getMany<T>(ks: string[]) {
    return getMany<T>(ks, this.store) as Promise<(T | undefined)[]>;
  }
  set(key: string, value: unknown) {
    return set(key, value, this.store);
  }
  setMany(items: [string, unknown][]) {
    return setMany(items, this.store);
  }
  del(key: string) {
    return del(key, this.store);
  }
  delMany(ks: string[]) {
    return delMany(ks, this.store);
  }
  async keys() {
    return (await keys(this.store)).map(String);
  }
  async entries<T>() {
    return (await entries<IDBValidKey, T>(this.store)).map(([k, v]) => [String(k), v] as [string, T]);
  }
  clear() {
    return clear(this.store);
  }
}

/** IndexedDB, falls vorhanden, sonst Arbeitsspeicher (z. B. privater Modus mit gesperrter DB). */
export function openKV(db: string, storeName = 'kv'): KV {
  return typeof indexedDB !== 'undefined' ? new IdbKV(db, storeName) : new MemoryKV();
}

/** Datenbanknamen an einer Stelle */
export const DB = {
  sessions: 'bh-sessions',
  folders: 'bh-folders',
  settings: 'bh-settings',
  textCache: 'bh-textcache',
  vectors: 'bh-vectors',
  schedules: 'bh-schedules',
} as const;

/** Vertröstet jeden Zugriff, bis die Datenbank feststeht (der Nutzer ist erst nach der Anmeldung bekannt). */
export function lazyKV(ready: Promise<KV>): KV {
  return {
    get: async <T>(key: string) => (await ready).get<T>(key),
    getMany: async <T>(ks: string[]) => (await ready).getMany<T>(ks),
    set: async (key, value) => (await ready).set(key, value),
    setMany: async (items) => (await ready).setMany(items),
    del: async (key) => (await ready).del(key),
    delMany: async (ks) => (await ready).delMany(ks),
    keys: async () => (await ready).keys(),
    entries: async <T>() => (await ready).entries<T>(),
    clear: async () => (await ready).clear(),
  };
}

/** Lokaler Speicher eines Nutzers; im gemeinsamen Browserprofil hat jeder seinen eigenen. */
export interface UserStorage {
  /** Datenbankname dieses Nutzers */
  db(name: string): string;
  /** Ordner im OPFS; '' = Wurzel */
  folder: string;
}

/** Trägt `tag` als Besitzer des Altbestands ein, falls es noch keinen gibt, und liefert den Besitzer. */
export type ClaimLegacy = (tag: string) => Promise<string>;

const claimLegacy: ClaimLegacy = async (tag) => {
  if (typeof indexedDB === 'undefined') return '';
  const store = createStore('bh-nutzer', 'kv');
  // Eine einzige Transaktion: Auch bei mehreren Tabs gewinnt genau einer
  await update<string>('altbestand', (owner) => owner ?? tag, store);
  return (await get<string>('altbestand', store)) ?? '';
};

/** Gekürzte SHA-256 der Nutzerkennung; ohne sicheren Kontext (kein crypto.subtle) die Kennung selbst */
export async function userTag(userId: string): Promise<string> {
  if (!globalThis.crypto?.subtle) return encodeURIComponent(userId);
  const sum = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(userId));
  return Array.from(new Uint8Array(sum, 0, 8), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Daten aus der Zeit vor der Trennung bleiben, wo sie sind (alte Datenbanknamen, OPFS-Wurzel), und gehören
 * ab jetzt fest dem ersten angemeldeten Nutzer. Nichts wird kopiert oder gelöscht.
 */
export async function userStorage(userId: string, claim: ClaimLegacy = claimLegacy): Promise<UserStorage> {
  const tag = await userTag(userId);
  const legacy = (await claim(tag)) === tag;
  return { db: (name) => (legacy ? name : `${name}-${tag}`), folder: legacy ? '' : `nutzer-${tag}` };
}
