/// <reference lib="dom" />
import { BaseFileSystem, sortEntries, toBytes } from './base.js';
import { basename, dirname, joinPath, normalizePath, splitPath } from './path.js';
import { type FileStat, FsError } from './types.js';

/**
 * Dateisystem über die File System Access API (Chrome/Edge).
 * Grundlage ist ein Ordner-Handle aus `showDirectoryPicker()`.
 */
export class BrowserFs extends BaseFileSystem {
  readonly name: string;

  constructor(public readonly root: FileSystemDirectoryHandle) {
    super();
    this.name = root.name;
  }

  static isSupported(): boolean {
    return typeof globalThis !== 'undefined' && 'showDirectoryPicker' in globalThis;
  }

  /** Öffnet den Ordnerauswahldialog mit Schreibrecht. */
  static async pick(id = 'arbeitsordner'): Promise<BrowserFs> {
    const picker = (globalThis as any).showDirectoryPicker as (o: unknown) => Promise<FileSystemDirectoryHandle>;
    const handle = await picker({ id, mode: 'readwrite', startIn: 'documents' });
    return new BrowserFs(handle);
  }

  /** Prüft (und erbittet bei `request`) die Berechtigung für den Ordner. */
  static async ensurePermission(
    handle: FileSystemHandle,
    mode: 'read' | 'readwrite' = 'readwrite',
    request = true,
  ): Promise<boolean> {
    const h = handle as any;
    if ((await h.queryPermission?.({ mode })) === 'granted') return true;
    if (!request) return false;
    return (await h.requestPermission?.({ mode })) === 'granted';
  }

  private async dirHandle(path: string, create = false): Promise<FileSystemDirectoryHandle> {
    let dir = this.root;
    for (const seg of splitPath(path)) {
      try {
        dir = await dir.getDirectoryHandle(seg, { create });
      } catch (e) {
        throw mapError(e, path);
      }
    }
    return dir;
  }

  private async fileHandle(path: string, create = false): Promise<FileSystemFileHandle> {
    const p = normalizePath(path);
    if (p === '') throw new FsError('EISDIR', 'Wurzel ist ein Ordner');
    const dir = await this.dirHandle(dirname(p), create);
    try {
      return await dir.getFileHandle(basename(p), { create });
    } catch (e) {
      throw mapError(e, p);
    }
  }

  async stat(path: string): Promise<FileStat | null> {
    const p = normalizePath(path);
    if (p === '') return { path: '', name: this.name, kind: 'directory', size: 0, mtime: 0 };
    let parent: FileSystemDirectoryHandle;
    try {
      parent = await this.dirHandle(dirname(p));
    } catch {
      return null;
    }
    const name = basename(p);
    try {
      const fh = await parent.getFileHandle(name);
      const f = await fh.getFile();
      return { path: p, name, kind: 'file', size: f.size, mtime: f.lastModified };
    } catch {
      /* kein File */
    }
    try {
      await parent.getDirectoryHandle(name);
      return { path: p, name, kind: 'directory', size: 0, mtime: 0 };
    } catch {
      return null;
    }
  }

  async list(path: string): Promise<FileStat[]> {
    const p = normalizePath(path);
    const dir = await this.dirHandle(p);
    const out: FileStat[] = [];
    const jobs: Promise<void>[] = [];
    for await (const [name, handle] of (dir as any).entries() as AsyncIterable<[string, FileSystemHandle]>) {
      const cp = joinPath(p, name);
      if (handle.kind === 'directory') {
        out.push({ path: cp, name, kind: 'directory', size: 0, mtime: 0 });
      } else {
        jobs.push(
          (handle as FileSystemFileHandle)
            .getFile()
            .then((f) => {
              out.push({ path: cp, name, kind: 'file', size: f.size, mtime: f.lastModified });
            })
            .catch(() => {
              out.push({ path: cp, name, kind: 'file', size: 0, mtime: 0 });
            }),
        );
      }
    }
    await Promise.all(jobs);
    return sortEntries(out);
  }

  async readFile(path: string): Promise<Uint8Array> {
    const fh = await this.fileHandle(path);
    const f = await fh.getFile();
    return new Uint8Array(await f.arrayBuffer());
  }

  async writeFile(path: string, data: Uint8Array | string): Promise<void> {
    const fh = await this.fileHandle(path, true);
    let w: FileSystemWritableFileStream;
    try {
      w = await fh.createWritable();
    } catch (e) {
      throw mapError(e, path);
    }
    // createWritable schreibt in eine Schattendatei; erst close() übernimmt sie.
    try {
      await w.write(toBytes(data) as unknown as BufferSource);
      await w.close();
    } catch (e) {
      await w.abort().catch(() => {});
      throw mapError(e, path);
    }
  }

  async mkdir(path: string): Promise<void> {
    await this.dirHandle(path, true);
  }

  async remove(path: string, options: { recursive?: boolean } = {}): Promise<void> {
    const p = normalizePath(path);
    if (p === '') throw new FsError('EACCES', 'Die Wurzel kann nicht gelöscht werden');
    const parent = await this.dirHandle(dirname(p));
    try {
      await parent.removeEntry(basename(p), { recursive: !!options.recursive });
    } catch (e) {
      throw mapError(e, p);
    }
  }

  async move(from: string, to: string): Promise<void> {
    const f = normalizePath(from);
    const t = normalizePath(to);
    if (await this.stat(t)) throw new FsError('EEXIST', `Ziel existiert bereits: ${t}`);
    const st = await this.stat(f);
    if (!st) throw new FsError('ENOENT', `Nicht gefunden: ${f}`);
    // Native move() gibt es in Chromium für Dateien; sonst kopieren + löschen.
    if (st.kind === 'file') {
      const fh = (await this.fileHandle(f)) as any;
      if (typeof fh.move === 'function') {
        try {
          const target = await this.dirHandle(dirname(t), true);
          await fh.move(target, basename(t));
          return;
        } catch {
          /* Fallback unten */
        }
      }
      await this.writeFile(t, await this.readFile(f));
      await this.remove(f);
      return;
    }
    await this.mkdir(t);
    for await (const e of this.walk(f, { includeDirectories: true, ignoreNames: [] })) {
      const rel = e.path.slice(f.length + 1);
      if (e.kind === 'directory') await this.mkdir(joinPath(t, rel));
      else await this.writeFile(joinPath(t, rel), await this.readFile(e.path));
    }
    await this.remove(f, { recursive: true });
  }
}

function mapError(e: unknown, path: string): Error {
  const name = (e as DOMException)?.name;
  if (name === 'NotFoundError') return new FsError('ENOENT', `Nicht gefunden: ${path}`);
  if (name === 'TypeMismatchError') return new FsError('ENOTDIR', `Falscher Typ (Datei/Ordner): ${path}`);
  if (name === 'NotAllowedError' || name === 'SecurityError')
    return new FsError('EACCES', `Keine Berechtigung für ${path}. Bitte Zugriff auf den Ordner erneut erlauben.`);
  if (name === 'InvalidModificationError') return new FsError('EINVAL', `Ordner ist nicht leer: ${path}`);
  if (name === 'NoModificationAllowedError')
    return new FsError('EACCES', `Datei ist gesperrt (evtl. in einem anderen Programm geöffnet): ${path}`);
  return e instanceof Error ? e : new Error(String(e));
}
