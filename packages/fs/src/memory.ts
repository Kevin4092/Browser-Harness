import { BaseFileSystem, sortEntries, toBytes } from './base.js';
import { basename, dirname, isInside, joinPath, normalizePath } from './path.js';
import { type FileStat, FsError } from './types.js';

interface Node {
  kind: 'file' | 'directory';
  data?: Uint8Array;
  mtime: number;
}

/** Dateisystem im Arbeitsspeicher — für Tests, Demos und Evaluationen. */
export class MemoryFs extends BaseFileSystem {
  private nodes = new Map<string, Node>([['', { kind: 'directory', mtime: Date.now() }]]);

  constructor(
    public readonly name = 'Speicher',
    files: Record<string, string | Uint8Array> = {},
  ) {
    super();
    for (const [p, c] of Object.entries(files)) this.writeSync(p, c);
  }

  /** Synchrones Schreiben zum Befüllen in Tests */
  writeSync(path: string, data: string | Uint8Array): void {
    const p = normalizePath(path);
    this.ensureDir(dirname(p));
    this.nodes.set(p, { kind: 'file', data: toBytes(data), mtime: Date.now() });
  }

  /** Alle Dateien als Text (Tests) */
  snapshot(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [p, n] of [...this.nodes].sort(([a], [b]) => a.localeCompare(b))) {
      if (n.kind === 'file') out[p] = new TextDecoder().decode(n.data);
    }
    return out;
  }

  private ensureDir(path: string): void {
    const p = normalizePath(path);
    if (p === '') return;
    const n = this.nodes.get(p);
    if (n?.kind === 'file') throw new FsError('ENOTDIR', `Kein Ordner: ${p}`);
    if (!n) {
      this.ensureDir(dirname(p));
      this.nodes.set(p, { kind: 'directory', mtime: Date.now() });
    }
  }

  private toStat(path: string, n: Node): FileStat {
    return { path, name: basename(path), kind: n.kind, size: n.data?.length ?? 0, mtime: n.mtime };
  }

  async stat(path: string): Promise<FileStat | null> {
    const p = normalizePath(path);
    const n = this.nodes.get(p);
    return n ? this.toStat(p, n) : null;
  }

  async list(path: string): Promise<FileStat[]> {
    const p = normalizePath(path);
    const n = this.nodes.get(p);
    if (!n) throw new FsError('ENOENT', `Ordner nicht gefunden: ${p || '/'}`);
    if (n.kind !== 'directory') throw new FsError('ENOTDIR', `Kein Ordner: ${p}`);
    const out: FileStat[] = [];
    for (const [cp, cn] of this.nodes) {
      if (cp !== '' && dirname(cp) === p && cp !== p) out.push(this.toStat(cp, cn));
    }
    return sortEntries(out);
  }

  async readFile(path: string): Promise<Uint8Array> {
    const p = normalizePath(path);
    const n = this.nodes.get(p);
    if (!n) throw new FsError('ENOENT', `Datei nicht gefunden: ${p}`);
    if (n.kind !== 'file') throw new FsError('EISDIR', `Ist ein Ordner: ${p}`);
    return n.data!.slice();
  }

  async writeFile(path: string, data: Uint8Array | string): Promise<void> {
    const p = normalizePath(path);
    if (p === '') throw new FsError('EISDIR', 'Wurzel ist ein Ordner');
    if (this.nodes.get(p)?.kind === 'directory') throw new FsError('EISDIR', `Ist ein Ordner: ${p}`);
    this.writeSync(p, data);
  }

  async mkdir(path: string): Promise<void> {
    this.ensureDir(path);
  }

  async remove(path: string, options: { recursive?: boolean } = {}): Promise<void> {
    const p = normalizePath(path);
    if (p === '') throw new FsError('EACCES', 'Die Wurzel kann nicht gelöscht werden');
    const n = this.nodes.get(p);
    if (!n) throw new FsError('ENOENT', `Nicht gefunden: ${p}`);
    const children = [...this.nodes.keys()].filter((k) => k !== p && isInside(k, p));
    if (children.length && !options.recursive) throw new FsError('EINVAL', `Ordner ist nicht leer: ${p}`);
    for (const c of children) this.nodes.delete(c);
    this.nodes.delete(p);
  }

  async move(from: string, to: string): Promise<void> {
    const f = normalizePath(from);
    const t = normalizePath(to);
    if (!this.nodes.has(f)) throw new FsError('ENOENT', `Nicht gefunden: ${f}`);
    if (this.nodes.has(t)) throw new FsError('EEXIST', `Ziel existiert bereits: ${t}`);
    if (isInside(t, f)) throw new FsError('EINVAL', 'Ordner kann nicht in sich selbst verschoben werden');
    this.ensureDir(dirname(t));
    const moves = [...this.nodes].filter(([k]) => isInside(k, f));
    for (const [k] of moves) this.nodes.delete(k);
    for (const [k, n] of moves) this.nodes.set(k === f ? t : joinPath(t, k.slice(f.length + 1)), n);
  }
}
