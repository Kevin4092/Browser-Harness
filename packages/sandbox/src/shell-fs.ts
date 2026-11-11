/**
 * Adapter: unser `FileSystem` (@bh/fs) als `IFileSystem` von just-bash.
 * Der Arbeitsbereich wird später unter `/work` eingehängt; hier sind alle Pfade
 * relativ zur Einhängestelle. Schreibzugriffe werden im Nur-Lese-Modus abgewiesen
 * und alle berührten Dateien für `changedFiles` vermerkt.
 */
import { type FileStat, type FileSystem, FsError, normalizePath } from '@bh/fs';
import type { FsStat, IFileSystem } from 'just-bash';

export type ChangeKind = 'created' | 'modified' | 'deleted';
export interface ChangedFile {
  path: string;
  change: ChangeKind;
}

type Content = string | Uint8Array;
type Encoding = 'utf8' | 'utf-8' | 'ascii' | 'binary' | 'base64' | 'hex' | 'latin1';

const enc = new TextEncoder();
const dec = new TextDecoder('utf-8');

function fail(code: string, text: string, path: string, op: string): never {
  throw new Error(`${code}: ${text}, ${op} '${path}'`);
}

function rel(path: string): string {
  try {
    return normalizePath(path);
  } catch {
    throw new Error(`EACCES: Pfad verlässt den Arbeitsordner, '${path}'`);
  }
}

function encodingOf(options: unknown): Encoding {
  if (typeof options === 'string') return options as Encoding;
  const e = (options as { encoding?: Encoding | null } | undefined)?.encoding;
  return e ?? 'utf8';
}

function toBytes(content: Content, encoding: Encoding = 'utf8'): Uint8Array {
  if (typeof content !== 'string') return content;
  switch (encoding) {
    case 'binary':
    case 'latin1':
    case 'ascii': {
      const out = new Uint8Array(content.length);
      for (let i = 0; i < content.length; i++) out[i] = content.charCodeAt(i) & 0xff;
      return out;
    }
    case 'base64':
      return Uint8Array.from(atob(content), (c) => c.charCodeAt(0));
    case 'hex': {
      const out = new Uint8Array(content.length >> 1);
      for (let i = 0; i < out.length; i++) out[i] = parseInt(content.slice(i * 2, i * 2 + 2), 16);
      return out;
    }
    default:
      return enc.encode(content);
  }
}

function fromBytes(bytes: Uint8Array, encoding: Encoding): string {
  switch (encoding) {
    case 'binary':
    case 'latin1':
    case 'ascii': {
      let s = '';
      for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return s;
    }
    case 'base64': {
      let s = '';
      for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(s);
    }
    case 'hex':
      return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
    default:
      return dec.decode(bytes);
  }
}

export class WorkFsAdapter implements IFileSystem {
  /** Pfad → existierte die Datei vor dem ersten Zugriff dieses Laufs? */
  private touched = new Map<string, boolean>();

  constructor(
    private fs: FileSystem,
    private readOnly = false,
  ) {}

  // ───────── Änderungsprotokoll ─────────

  /** Vermerkt eine Datei (vor der Änderung aufrufen). */
  async markPath(path: string): Promise<void> {
    const p = rel(path);
    if (this.touched.has(p)) return;
    const s = await this.fs.stat(p);
    this.touched.set(p, s?.kind === 'file');
  }

  /** Vermerkt alle Dateien unterhalb eines Ordners (oder die Datei selbst). */
  private async markTree(path: string): Promise<void> {
    const p = rel(path);
    const s = await this.fs.stat(p);
    if (!s) return;
    if (s.kind === 'file') return void (await this.markPath(p));
    for await (const e of this.fs.walk(p, { ignoreNames: [] })) {
      if (e.kind === 'file') await this.markPath(e.path);
    }
  }

  /** Aus den Vermerken die Änderungen ableiten (Endzustand gegen Anfangszustand). */
  async changes(): Promise<ChangedFile[]> {
    const out: ChangedFile[] = [];
    for (const [path, existed] of [...this.touched].sort(([a], [b]) => a.localeCompare(b))) {
      const s = await this.fs.stat(path);
      const exists = s?.kind === 'file';
      if (existed && exists) out.push({ path, change: 'modified' });
      else if (!existed && exists) out.push({ path, change: 'created' });
      else if (existed && !exists) out.push({ path, change: 'deleted' });
    }
    return out;
  }

  /** Von außen (z. B. python-Befehl) gemeldete Änderungen übernehmen. */
  addExternal(changes: ChangedFile[]): void {
    for (const c of changes) {
      if (!this.touched.has(c.path)) this.touched.set(c.path, c.change !== 'created');
    }
  }

  private guardWrite(path: string, op: string): void {
    if (this.readOnly) fail('EROFS', 'Nur-Lese-Modus: Schreiben ist nicht erlaubt', path, op);
  }

  private async statOrThrow(path: string, op: string): Promise<FileStat> {
    const s = await this.fs.stat(rel(path));
    if (!s) fail('ENOENT', 'no such file or directory', path, op);
    return s;
  }

  private toFsStat(s: FileStat): FsStat {
    return {
      isFile: s.kind === 'file',
      isDirectory: s.kind === 'directory',
      isSymbolicLink: false,
      mode: s.kind === 'directory' ? 0o755 : 0o644,
      size: s.size,
      mtime: new Date(s.mtime || 0),
    };
  }

  // ───────── IFileSystem ─────────

  async readFile(path: string, options?: unknown): Promise<string> {
    return fromBytes(await this.readFileBuffer(path), encodingOf(options));
  }

  async readFileBuffer(path: string): Promise<Uint8Array> {
    const s = await this.statOrThrow(path, 'open');
    if (s.kind === 'directory') fail('EISDIR', 'illegal operation on a directory', path, 'read');
    return this.fs.readFile(s.path);
  }

  async writeFile(path: string, content: Content, options?: unknown): Promise<void> {
    this.guardWrite(path, 'open');
    const p = rel(path);
    const s = await this.fs.stat(p);
    if (s?.kind === 'directory') fail('EISDIR', 'illegal operation on a directory', path, 'open');
    await this.markPath(p);
    await this.fs.writeFile(p, toBytes(content, encodingOf(options)));
  }

  async appendFile(path: string, content: Content, options?: unknown): Promise<void> {
    this.guardWrite(path, 'open');
    const p = rel(path);
    const s = await this.fs.stat(p);
    if (s?.kind === 'directory') fail('EISDIR', 'illegal operation on a directory', path, 'open');
    await this.markPath(p);
    const old = s ? await this.fs.readFile(p) : new Uint8Array(0);
    const add = toBytes(content, encodingOf(options));
    const all = new Uint8Array(old.length + add.length);
    all.set(old);
    all.set(add, old.length);
    await this.fs.writeFile(p, all);
  }

  async exists(path: string): Promise<boolean> {
    try {
      return (await this.fs.stat(rel(path))) !== null;
    } catch {
      return false;
    }
  }

  async stat(path: string): Promise<FsStat> {
    return this.toFsStat(await this.statOrThrow(path, 'stat'));
  }

  async lstat(path: string): Promise<FsStat> {
    return this.stat(path);
  }

  async mkdir(path: string, options?: { recursive?: boolean }): Promise<void> {
    this.guardWrite(path, 'mkdir');
    const p = rel(path);
    const s = await this.fs.stat(p);
    if (s) {
      if (options?.recursive && s.kind === 'directory') return;
      fail('EEXIST', 'file already exists', path, 'mkdir');
    }
    if (!options?.recursive) {
      const parent = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
      const ps = await this.fs.stat(parent);
      if (!ps) fail('ENOENT', 'no such file or directory', path, 'mkdir');
    }
    await this.fs.mkdir(p);
  }

  async createExclusive(path: string, options: { directory?: boolean }): Promise<void> {
    this.guardWrite(path, 'open');
    const p = rel(path);
    if (await this.fs.stat(p)) fail('EEXIST', 'file already exists', path, 'open');
    if (options.directory) await this.fs.mkdir(p);
    else {
      await this.markPath(p);
      await this.fs.writeFile(p, new Uint8Array(0));
    }
  }

  async readdir(path: string): Promise<string[]> {
    return (await this.readdirWithFileTypes(path)).map((e) => e.name);
  }

  async readdirWithFileTypes(path: string) {
    const s = await this.statOrThrow(path, 'scandir');
    if (s.kind !== 'directory') fail('ENOTDIR', 'not a directory', path, 'scandir');
    const list = await this.fs.list(s.path);
    return list.map((e) => ({
      name: e.name,
      isFile: e.kind === 'file',
      isDirectory: e.kind === 'directory',
      isSymbolicLink: false,
    }));
  }

  async rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void> {
    this.guardWrite(path, 'rm');
    const p = rel(path);
    const s = await this.fs.stat(p);
    if (!s) {
      if (options?.force) return;
      fail('ENOENT', 'no such file or directory', path, 'rm');
    }
    if (s.kind === 'directory') {
      const kids = await this.fs.list(p);
      if (kids.length && !options?.recursive) fail('ENOTEMPTY', 'directory not empty', path, 'rm');
      await this.markTree(p);
      await this.fs.remove(p, { recursive: true });
    } else {
      await this.markPath(p);
      await this.fs.remove(p);
    }
  }

  async cp(src: string, dest: string, options?: { recursive?: boolean }): Promise<void> {
    this.guardWrite(dest, 'cp');
    const s = await this.statOrThrow(src, 'cp');
    const to = rel(dest);
    if (s.kind === 'file') {
      const d = await this.fs.stat(to);
      if (d?.kind === 'directory') fail('EISDIR', 'illegal operation on a directory', dest, 'cp');
      await this.markPath(to);
      await this.fs.writeFile(to, await this.fs.readFile(s.path));
      return;
    }
    if (!options?.recursive) fail('EISDIR', 'is a directory (use -r)', src, 'cp');
    await this.fs.mkdir(to);
    for await (const e of this.fs.walk(s.path, { ignoreNames: [], includeDirectories: true })) {
      const target = s.path === '' ? e.path : to + e.path.slice(s.path.length);
      const t = to === '' ? e.path : target;
      if (e.kind === 'directory') await this.fs.mkdir(t);
      else {
        await this.markPath(t);
        await this.fs.writeFile(t, await this.fs.readFile(e.path));
      }
    }
  }

  async mv(src: string, dest: string): Promise<void> {
    this.guardWrite(dest, 'rename');
    const s = await this.statOrThrow(src, 'rename');
    const to = rel(dest);
    await this.markTree(s.path);
    const d = await this.fs.stat(to);
    if (d) {
      if (d.kind === 'file' && s.kind === 'file') {
        await this.markPath(to);
        await this.fs.remove(to);
      } else fail('EEXIST', 'file already exists', dest, 'rename');
    }
    if (s.kind === 'directory') {
      // Zielpfade der enthaltenen Dateien ebenfalls vormerken
      for await (const e of this.fs.walk(s.path, { ignoreNames: [] })) {
        if (e.kind === 'file') await this.markPath(to + e.path.slice(s.path.length));
      }
    } else await this.markPath(to);
    await this.fs.move(s.path, to);
  }

  resolvePath(base: string, path: string): string {
    const parts = (path.startsWith('/') ? path : `${base}/${path}`).split('/');
    const out: string[] = [];
    for (const seg of parts) {
      if (seg === '' || seg === '.') continue;
      if (seg === '..') out.pop();
      else out.push(seg);
    }
    return '/' + out.join('/');
  }

  getAllPaths(): string[] {
    return [];
  }

  async chmod(path: string): Promise<void> {
    await this.statOrThrow(path, 'chmod');
  }

  async symlink(_target: string, linkPath: string): Promise<void> {
    fail('ENOSYS', 'Symlinks werden im Arbeitsordner nicht unterstützt', linkPath, 'symlink');
  }

  async link(_existing: string, newPath: string): Promise<void> {
    fail('ENOSYS', 'Hardlinks werden im Arbeitsordner nicht unterstützt', newPath, 'link');
  }

  async readlink(path: string): Promise<string> {
    fail('EINVAL', 'invalid argument', path, 'readlink');
  }

  async realpath(path: string): Promise<string> {
    await this.statOrThrow(path, 'realpath');
    return '/' + rel(path);
  }

  async utimes(path: string): Promise<void> {
    await this.statOrThrow(path, 'utime');
  }
}

export { FsError };
