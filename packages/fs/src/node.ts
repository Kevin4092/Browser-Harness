import { promises as fsp } from 'node:fs';
import nodePath from 'node:path';
import { BaseFileSystem, sortEntries, toBytes } from './base.js';
import { basename, dirname, joinPath, normalizePath } from './path.js';
import { type FileStat, FsError } from './types.js';

/** Dateisystem auf einem echten Node-Ordner — für Evaluationen und Server-Werkzeuge. */
export class NodeFs extends BaseFileSystem {
  readonly name: string;

  constructor(
    public readonly rootDir: string,
    name?: string,
  ) {
    super();
    this.rootDir = nodePath.resolve(rootDir);
    this.name = name ?? nodePath.basename(this.rootDir);
  }

  private abs(path: string): string {
    return nodePath.join(this.rootDir, ...normalizePath(path).split('/').filter(Boolean));
  }

  async stat(path: string): Promise<FileStat | null> {
    const p = normalizePath(path);
    try {
      const s = await fsp.stat(this.abs(p));
      return {
        path: p,
        name: p === '' ? this.name : basename(p),
        kind: s.isDirectory() ? 'directory' : 'file',
        size: s.isDirectory() ? 0 : s.size,
        mtime: s.mtimeMs,
      };
    } catch {
      return null;
    }
  }

  async list(path: string): Promise<FileStat[]> {
    const p = normalizePath(path);
    let names: string[];
    try {
      names = await fsp.readdir(this.abs(p));
    } catch (e) {
      throw wrap(e, p);
    }
    const out = await Promise.all(names.map((n) => this.stat(joinPath(p, n))));
    return sortEntries(out.filter((x): x is FileStat => !!x));
  }

  async readFile(path: string): Promise<Uint8Array> {
    try {
      return new Uint8Array(await fsp.readFile(this.abs(path)));
    } catch (e) {
      throw wrap(e, path);
    }
  }

  async writeFile(path: string, data: Uint8Array | string): Promise<void> {
    const p = normalizePath(path);
    await fsp.mkdir(this.abs(dirname(p)), { recursive: true });
    const tmp = this.abs(p) + '.bh-tmp';
    await fsp.writeFile(tmp, toBytes(data));
    await fsp.rename(tmp, this.abs(p));
  }

  async mkdir(path: string): Promise<void> {
    await fsp.mkdir(this.abs(path), { recursive: true });
  }

  async remove(path: string, options: { recursive?: boolean } = {}): Promise<void> {
    const p = normalizePath(path);
    if (p === '') throw new FsError('EACCES', 'Die Wurzel kann nicht gelöscht werden');
    try {
      await fsp.rm(this.abs(p), { recursive: !!options.recursive });
    } catch (e) {
      throw wrap(e, p);
    }
  }

  async move(from: string, to: string): Promise<void> {
    if (await this.stat(to)) throw new FsError('EEXIST', `Ziel existiert bereits: ${to}`);
    await fsp.mkdir(this.abs(dirname(to)), { recursive: true });
    try {
      await fsp.rename(this.abs(from), this.abs(to));
    } catch (e) {
      throw wrap(e, from);
    }
  }
}

function wrap(e: unknown, path: string): Error {
  const code = (e as NodeJS.ErrnoException)?.code;
  if (code === 'ENOENT') return new FsError('ENOENT', `Nicht gefunden: ${path}`);
  if (code === 'ENOTDIR') return new FsError('ENOTDIR', `Kein Ordner: ${path}`);
  if (code === 'EISDIR') return new FsError('EISDIR', `Ist ein Ordner: ${path}`);
  if (code === 'EACCES' || code === 'EPERM') return new FsError('EACCES', `Keine Berechtigung: ${path}`);
  if (code === 'ENOTEMPTY') return new FsError('EINVAL', `Ordner ist nicht leer: ${path}`);
  return e instanceof Error ? e : new Error(String(e));
}
