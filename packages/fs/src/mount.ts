import { BaseFileSystem, sortEntries } from './base.js';
import { normalizePath, splitPath } from './path.js';
import { type FileStat, type FileSystem, FsError } from './types.js';

/**
 * Mehrere Arbeitsordner in einem Dateisystem. Bei genau einem Ordner wird er
 * direkt als Wurzel verwendet; bei mehreren erscheint jeder unter seinem Namen.
 */
export class MountFs extends BaseFileSystem {
  private mounts = new Map<string, FileSystem>();

  get name(): string {
    return [...this.mounts.keys()].join(', ') || 'Kein Ordner';
  }

  get size(): number {
    return this.mounts.size;
  }

  entries(): [string, FileSystem][] {
    return [...this.mounts];
  }

  /** Bindet einen Ordner ein und liefert den verwendeten (eindeutigen) Namen. */
  mount(fs: FileSystem, preferredName = fs.name): string {
    let name = preferredName.replace(/[\\/]/g, '_') || 'Ordner';
    let i = 2;
    while (this.mounts.has(name)) name = `${preferredName} (${i++})`;
    this.mounts.set(name, fs);
    return name;
  }

  unmount(name: string): void {
    this.mounts.delete(name);
  }

  /** Bei einem Ordner sind Pfade direkt relativ dazu, bei mehreren mit Präfix. */
  private resolve(path: string): { fs: FileSystem; sub: string; prefix: string } | null {
    const p = normalizePath(path);
    if (this.mounts.size === 1) {
      const [[, fs]] = this.mounts;
      return { fs, sub: p, prefix: '' };
    }
    const [head, ...rest] = splitPath(p);
    if (!head) return null;
    const fs = this.mounts.get(head);
    if (!fs) throw new FsError('ENOENT', `Unbekannter Arbeitsordner "${head}". Vorhanden: ${[...this.mounts.keys()].join(', ')}`);
    return { fs, sub: rest.join('/'), prefix: head };
  }

  private prefixed(prefix: string, s: FileStat): FileStat {
    if (!prefix) return s;
    return { ...s, path: s.path ? `${prefix}/${s.path}` : prefix, name: s.path ? s.name : prefix };
  }

  private requireMount(path: string) {
    const r = this.resolve(path);
    if (!r) throw new FsError('EACCES', 'Bitte einen Pfad innerhalb eines Arbeitsordners angeben');
    return r;
  }

  async stat(path: string): Promise<FileStat | null> {
    if (this.mounts.size === 0) return null;
    const r = this.resolve(path);
    if (!r) return { path: '', name: '', kind: 'directory', size: 0, mtime: 0 };
    const s = await r.fs.stat(r.sub);
    return s && this.prefixed(r.prefix, s);
  }

  async list(path: string): Promise<FileStat[]> {
    if (this.mounts.size === 0) return [];
    const r = this.resolve(path);
    if (!r) {
      return sortEntries(
        [...this.mounts.keys()].map((name) => ({ path: name, name, kind: 'directory' as const, size: 0, mtime: 0 })),
      );
    }
    return (await r.fs.list(r.sub)).map((s) => this.prefixed(r.prefix, s));
  }

  async readFile(path: string): Promise<Uint8Array> {
    const r = this.requireMount(path);
    return r.fs.readFile(r.sub);
  }

  async writeFile(path: string, data: Uint8Array | string): Promise<void> {
    const r = this.requireMount(path);
    if (r.fs.readOnly) throw new FsError('EROFS', `Ordner ist schreibgeschützt: ${r.prefix || r.fs.name}`);
    return r.fs.writeFile(r.sub, data);
  }

  async mkdir(path: string): Promise<void> {
    const r = this.requireMount(path);
    return r.fs.mkdir(r.sub);
  }

  async remove(path: string, options?: { recursive?: boolean }): Promise<void> {
    const r = this.requireMount(path);
    if (r.sub === '') throw new FsError('EACCES', 'Ein Arbeitsordner selbst kann nicht gelöscht werden');
    return r.fs.remove(r.sub, options);
  }

  async move(from: string, to: string): Promise<void> {
    const a = this.requireMount(from);
    const b = this.requireMount(to);
    if (a.fs === b.fs) return a.fs.move(a.sub, b.sub);
    // ordnerübergreifend: kopieren + löschen (nur Dateien)
    const st = await a.fs.stat(a.sub);
    if (st?.kind !== 'file') throw new FsError('EINVAL', 'Ordner können nicht zwischen Arbeitsordnern verschoben werden');
    if (await b.fs.stat(b.sub)) throw new FsError('EEXIST', `Ziel existiert bereits: ${to}`);
    await b.fs.writeFile(b.sub, await a.fs.readFile(a.sub));
    await a.fs.remove(a.sub);
  }
}
