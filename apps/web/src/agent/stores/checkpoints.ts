/**
 * Checkpoints im Origin Private File System (OPFS): je Sitzung ein Ordner
 * `checkpoints/<sitzung>/` mit `entries.json` (Einträge) und `data/<id>.bin` (Sicherungskopien).
 * Fällt auf den Arbeitsspeicher zurück, wenn OPFS fehlt (z. B. privater Modus).
 */
import { type CheckpointEntry, type CheckpointStore, MemoryCheckpointStore } from '@bh/agent-core';

/** Minimaler Ausschnitt der Verzeichnis-API, den wir brauchen (auch für Tests nachbildbar) */
export interface DirLike {
  getDirectoryHandle(name: string, opts?: { create?: boolean }): Promise<DirLike>;
  getFileHandle(name: string, opts?: { create?: boolean }): Promise<FileLike>;
  removeEntry(name: string, opts?: { recursive?: boolean }): Promise<void>;
}

export interface FileLike {
  getFile(): Promise<{ arrayBuffer(): Promise<ArrayBuffer>; text(): Promise<string> }>;
  createWritable?(): Promise<{ write(data: BufferSource | string): Promise<void>; close(): Promise<void> }>;
  createSyncAccessHandle?(): Promise<{ truncate(n: number): void; write(d: BufferSource, o?: { at: number }): number; flush(): void; close(): void }>;
}

async function writeFile(dir: DirLike, name: string, data: Uint8Array | string): Promise<void> {
  const fh = await dir.getFileHandle(name, { create: true });
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  if (fh.createWritable) {
    try {
      const w = await fh.createWritable();
      await w.write(bytes as unknown as BufferSource);
      await w.close();
      return;
    } catch (e) {
      if (!fh.createSyncAccessHandle) throw e;
    }
  }
  if (fh.createSyncAccessHandle) {
    const h = await fh.createSyncAccessHandle();
    try {
      h.truncate(0);
      h.write(bytes as unknown as BufferSource, { at: 0 });
      h.flush();
    } finally {
      h.close();
    }
    return;
  }
  throw new Error('Schreiben in OPFS wird nicht unterstützt.');
}

export class OpfsCheckpointStore implements CheckpointStore {
  private entries: CheckpointEntry[] | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private dirP: Promise<DirLike> | null = null;

  constructor(
    private root: () => Promise<DirLike>,
    readonly sessionId: string,
  ) {}

  private dir(): Promise<DirLike> {
    if (!this.dirP) {
      this.dirP = (async () => {
        const r = await this.root();
        const cps = await r.getDirectoryHandle('checkpoints', { create: true });
        return cps.getDirectoryHandle(this.sessionId, { create: true });
      })();
      this.dirP.catch(() => (this.dirP = null));
    }
    return this.dirP;
  }

  private async dataDir(): Promise<DirLike> {
    return (await this.dir()).getDirectoryHandle('data', { create: true });
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.chain.then(fn, fn);
    this.chain = p.catch(() => undefined);
    return p;
  }

  private async load(): Promise<CheckpointEntry[]> {
    if (this.entries) return this.entries;
    const dir = await this.dir();
    try {
      const f = await (await dir.getFileHandle('entries.json')).getFile();
      this.entries = JSON.parse(await f.text()) as CheckpointEntry[];
    } catch {
      this.entries = [];
    }
    return this.entries;
  }

  private async persist(): Promise<void> {
    await writeFile(await this.dir(), 'entries.json', JSON.stringify(this.entries ?? []));
  }

  put(entry: CheckpointEntry, data: Uint8Array | null): Promise<void> {
    return this.serial(async () => {
      const list = await this.load();
      if (data) await writeFile(await this.dataDir(), `${entry.id}.bin`, data);
      list.push(entry);
      await this.persist();
    });
  }

  list(): Promise<CheckpointEntry[]> {
    return this.serial(async () => [...(await this.load())]);
  }

  get(id: string): Promise<Uint8Array | null> {
    return this.serial(async () => {
      try {
        const f = await (await (await this.dataDir()).getFileHandle(`${id}.bin`)).getFile();
        return new Uint8Array(await f.arrayBuffer());
      } catch {
        return null;
      }
    });
  }

  deleteFrom(turn: number): Promise<void> {
    return this.serial(async () => {
      const list = await this.load();
      const remove = list.filter((e) => e.turn >= turn);
      const data = await this.dataDir();
      for (const e of remove) await data.removeEntry(`${e.id}.bin`).catch(() => undefined);
      this.entries = list.filter((e) => e.turn < turn);
      await this.persist();
    });
  }

  /** Alle Sicherungen dieser Sitzung entfernen (Sitzung gelöscht) */
  async destroy(): Promise<void> {
    await this.serial(async () => {
      const r = await this.root();
      const cps = await r.getDirectoryHandle('checkpoints', { create: true });
      await cps.removeEntry(this.sessionId, { recursive: true }).catch(() => undefined);
      this.entries = [];
      this.dirP = null;
    });
  }
}

/** OPFS-Wurzel, falls verfügbar */
export function opfsRoot(): (() => Promise<DirLike>) | null {
  const sm = (globalThis.navigator as Navigator | undefined)?.storage;
  if (!sm || typeof sm.getDirectory !== 'function') return null;
  return () => sm.getDirectory() as unknown as Promise<DirLike>;
}

/** Wurzel eines Nutzers: `folder` unterhalb der gegebenen Wurzel, '' = die Wurzel selbst */
export function userRoot(root: () => Promise<DirLike>, folder: string): () => Promise<DirLike> {
  return folder ? async () => (await root()).getDirectoryHandle(folder, { create: true }) : root;
}

export function createCheckpointStore(sessionId: string, folder = ''): CheckpointStore {
  const root = opfsRoot();
  return root ? new OpfsCheckpointStore(userRoot(root, folder), sessionId) : new MemoryCheckpointStore();
}
