/**
 * Zuletzt genutzte Ordner: Ordner-Handles (File System Access API) mit Name und Datum.
 * Handles lassen sich in IndexedDB ablegen; beim erneuten Öffnen fragt der Browser ggf. nach.
 */
import type { KV } from './kv';

export interface RecentFolder {
  id: string;
  name: string;
  lastUsed: number;
  handle: FileSystemDirectoryHandle;
}

const LIST = 'recent';

export function newFolderId(): string {
  return `f_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

export class RecentFolderStore {
  constructor(
    private kv: KV,
    private max = 12,
  ) {}

  async list(): Promise<RecentFolder[]> {
    const l = (await this.kv.get<RecentFolder[]>(LIST)) ?? [];
    return [...l].sort((a, b) => b.lastUsed - a.lastUsed);
  }

  /** Ordner merken. Ist derselbe Ordner schon bekannt (isSameEntry), wird dessen ID weiterverwendet. */
  async remember(handle: FileSystemDirectoryHandle, now = Date.now()): Promise<RecentFolder> {
    const list = await this.list();
    let found: RecentFolder | undefined;
    for (const f of list) {
      if (f.name !== handle.name) continue;
      try {
        if (await f.handle.isSameEntry(handle)) {
          found = f;
          break;
        }
      } catch {
        /* Handle nicht mehr gültig */
      }
    }
    const entry: RecentFolder = { id: found?.id ?? newFolderId(), name: handle.name, lastUsed: now, handle };
    const next = [entry, ...list.filter((f) => f.id !== entry.id)].slice(0, this.max);
    await this.kv.set(LIST, next);
    return entry;
  }

  async touch(id: string, now = Date.now()): Promise<void> {
    const list = await this.list();
    await this.kv.set(
      LIST,
      list.map((f) => (f.id === id ? { ...f, lastUsed: now } : f)),
    );
  }

  async get(id: string): Promise<RecentFolder | undefined> {
    return (await this.list()).find((f) => f.id === id);
  }

  async forget(id: string): Promise<void> {
    await this.kv.set(
      LIST,
      (await this.list()).filter((f) => f.id !== id),
    );
  }
}

/** „vor 2 Tagen“ */
export function relativeTime(ms: number, now = Date.now()): string {
  const diff = Math.max(0, now - ms);
  const min = Math.round(diff / 60_000);
  if (min < 1) return 'gerade eben';
  if (min < 60) return `vor ${min} Minute${min === 1 ? '' : 'n'}`;
  const h = Math.round(min / 60);
  if (h < 24) return `vor ${h} Stunde${h === 1 ? '' : 'n'}`;
  const d = Math.round(h / 24);
  if (d === 1) return 'gestern';
  if (d < 7) return `vor ${d} Tagen`;
  const w = Math.round(d / 7);
  if (d < 31) return `vor ${w} Woche${w === 1 ? '' : 'n'}`;
  return new Date(ms).toLocaleDateString('de-DE', { day: 'numeric', month: 'long', year: 'numeric' });
}
