import { constants, promises as fsp } from 'node:fs';
import { randomUUID } from 'node:crypto';
import nodePath from 'node:path';
import { BaseFileSystem, sortEntries, toBytes } from './base.js';
import { basename, dirname, joinPath, normalizePath } from './path.js';
import { type FileStat, FsError } from './types.js';

/**
 * Dateisystem auf einem echten Node-Ordner — für Evaluationen und Server-Werkzeuge.
 * Verweise (Symlinks) funktionieren, solange ihr Ziel im Ordner liegt; nach außen führt keiner.
 */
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

  /** Tatsächlicher Ort eines Pfads: alle Verweise aufgelöst, auch hängende und noch nicht vorhandene Teile. */
  private async real(abs: string, depth = 0): Promise<string> {
    try {
      return await fsp.realpath(abs);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw e;
    }
    const parent = nodePath.dirname(abs);
    if (parent === abs) return abs;
    const link = await fsp.readlink(abs).catch(() => null);
    if (link === null) return nodePath.join(await this.real(parent, depth), nodePath.basename(abs));
    if (depth > 40) throw new FsError('EINVAL', `Zu viele Verweise: ${abs}`);
    // Hängender Verweis: Teil für Teil folgen, damit „..“ wie im Betriebssystem wirkt
    let cur = nodePath.isAbsolute(link) ? nodePath.parse(link).root : await this.real(parent, depth + 1);
    for (const part of link.split(/[\\/]+/)) {
      if (part === '..') cur = nodePath.dirname(cur);
      else if (part && part !== '.') cur = await this.real(nodePath.join(cur, part), depth + 1);
    }
    return cur;
  }

  /** Aufgelöster Pfad; Fehler, wenn er außerhalb der (ebenfalls aufgelösten) Wurzel liegt. */
  private async inside(abs: string, path: string): Promise<string> {
    let target: string;
    let root: string;
    try {
      [target, root] = await Promise.all([this.real(abs), this.real(this.rootDir)]);
    } catch (e) {
      throw wrap(e, path);
    }
    const prefix = root.endsWith(nodePath.sep) ? root : root + nodePath.sep;
    if (target !== root && !target.startsWith(prefix)) throw new OutsideError(path);
    return target;
  }

  /** Der Eintrag selbst, ohne einem Verweis am Ende zu folgen (Löschen, Verschieben) */
  private async entry(path: string): Promise<string> {
    const abs = this.abs(path);
    return nodePath.join(await this.inside(nodePath.dirname(abs), path), nodePath.basename(abs));
  }

  async stat(path: string): Promise<FileStat | null> {
    const p = normalizePath(path);
    try {
      const s = await fsp.stat(await this.inside(this.abs(p), p));
      return {
        path: p,
        name: p === '' ? this.name : basename(p),
        kind: s.isDirectory() ? 'directory' : 'file',
        size: s.isDirectory() ? 0 : s.size,
        mtime: s.mtimeMs,
      };
    } catch (e) {
      if (e instanceof OutsideError) throw e;
      return null;
    }
  }

  async list(path: string): Promise<FileStat[]> {
    const p = normalizePath(path);
    const dir = await this.inside(this.abs(p), p);
    let names: string[];
    try {
      names = await fsp.readdir(dir);
    } catch (e) {
      throw wrap(e, p);
    }
    // Verweise nach außen tauchen nicht auf
    const out = await Promise.all(names.map((n) => this.stat(joinPath(p, n)).catch(() => null)));
    return sortEntries(out.filter((x): x is FileStat => !!x));
  }

  async readFile(path: string): Promise<Uint8Array> {
    const target = await this.inside(this.abs(path), path);
    try {
      return new Uint8Array(await fsp.readFile(target, { flag: constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) }));
    } catch (e) {
      throw wrap(e, path);
    }
  }

  async writeFile(path: string, data: Uint8Array | string): Promise<void> {
    const p = normalizePath(path);
    // Bei einem Verweis innerhalb des Ordners wird sein Ziel geschrieben
    const target = await this.inside(this.abs(p), p);
    await fsp.mkdir(nodePath.dirname(target), { recursive: true });
    // Zufälliger Name und „wx“: Ein vorbereiteter Verweis an dieser Stelle wird nie beschrieben
    const tmp = `${target}.${randomUUID().slice(0, 8)}.bh-tmp`;
    try {
      // Zugriffsrechte der bisherigen Datei behalten: Was nur der Besitzer lesen darf, bleibt so
      const mode = await fsp.stat(target).then((x) => x.mode & 0o777, () => undefined);
      await fsp.writeFile(tmp, toBytes(data), { flag: 'wx', mode });
      if (mode !== undefined) await fsp.chmod(tmp, mode);
      await fsp.rename(tmp, target);
    } catch (e) {
      await fsp.rm(tmp, { force: true });
      throw wrap(e, p);
    }
  }

  async mkdir(path: string): Promise<void> {
    await fsp.mkdir(await this.inside(this.abs(path), path), { recursive: true });
  }

  async remove(path: string, options: { recursive?: boolean } = {}): Promise<void> {
    const p = normalizePath(path);
    if (p === '') throw new FsError('EACCES', 'Die Wurzel kann nicht gelöscht werden');
    const entry = await this.entry(p);
    try {
      // Ein Verweis wird selbst entfernt, nie sein Ziel
      if ((await fsp.lstat(entry)).isSymbolicLink()) await fsp.unlink(entry);
      else await fsp.rm(entry, { recursive: !!options.recursive });
    } catch (e) {
      throw wrap(e, p);
    }
  }

  async move(from: string, to: string): Promise<void> {
    if (await this.stat(to)) throw new FsError('EEXIST', `Ziel existiert bereits: ${to}`);
    if (normalizePath(from) === '') throw new FsError('EACCES', 'Die Wurzel kann nicht verschoben werden');
    const source = await this.entry(from);
    const target = await this.entry(to);
    await fsp.mkdir(nodePath.dirname(target), { recursive: true });
    try {
      await fsp.rename(source, target);
    } catch (e) {
      throw wrap(e, from);
    }
  }
}

class OutsideError extends FsError {
  constructor(path: string) {
    super('EACCES', `Der Verweis führt aus dem Ordner heraus und wird nicht verfolgt: ${path}`);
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
