import { MountFs } from './mount.js';
import type { FileStat, FileSystem, WalkOptions } from './types.js';
import { FsError } from './types.js';

/** Schreibgeschützte Sicht auf ein Dateisystem (Plan-/Lesemodus). */
export class ReadOnlyFs implements FileSystem {
  readonly readOnly = true;
  constructor(private inner: FileSystem) {}
  get name() {
    return this.inner.name;
  }
  stat(path: string): Promise<FileStat | null> {
    return this.inner.stat(path);
  }
  list(path: string): Promise<FileStat[]> {
    return this.inner.list(path);
  }
  readFile(path: string): Promise<Uint8Array> {
    return this.inner.readFile(path);
  }
  readText(path: string): Promise<string> {
    return this.inner.readText(path);
  }
  walk(path?: string, options?: WalkOptions): AsyncIterable<FileStat> {
    return this.inner.walk(path, options);
  }
  private deny(): Promise<never> {
    return Promise.reject(new FsError('EROFS', 'Nur-Lese-Modus: Änderungen sind nicht erlaubt.'));
  }
  writeFile(_path: string, _data: Uint8Array | string): Promise<void> {
    return this.deny();
  }
  mkdir(_path: string): Promise<void> {
    return this.deny();
  }
  remove(_path: string, _options?: { recursive?: boolean }): Promise<void> {
    return this.deny();
  }
  move(_from: string, _to: string): Promise<void> {
    return this.deny();
  }
}

/** Leitet Schreibzugriffe auf eigene Funktionen um (z. B. Checkpoints, Papierkorb). */
export class InterceptFs implements FileSystem {
  constructor(
    private inner: FileSystem,
    private hooks: {
      writeFile(path: string, data: Uint8Array | string): Promise<void>;
      remove(path: string, options?: { recursive?: boolean }): Promise<void>;
      move(from: string, to: string): Promise<void>;
      mkdir(path: string): Promise<void>;
    },
  ) {}
  get name() {
    return this.inner.name;
  }
  get readOnly() {
    return this.inner.readOnly;
  }
  stat(path: string) {
    return this.inner.stat(path);
  }
  list(path: string) {
    return this.inner.list(path);
  }
  readFile(path: string) {
    return this.inner.readFile(path);
  }
  readText(path: string) {
    return this.inner.readText(path);
  }
  walk(path?: string, options?: WalkOptions) {
    return this.inner.walk(path, options);
  }
  writeFile(path: string, data: Uint8Array | string) {
    return this.hooks.writeFile(path, data);
  }
  mkdir(path: string) {
    return this.hooks.mkdir(path);
  }
  remove(path: string, options?: { recursive?: boolean }) {
    return this.hooks.remove(path, options);
  }
  move(from: string, to: string) {
    return this.hooks.move(from, to);
  }
}

export type FsOp = 'read' | 'write' | 'destructive';

/** Entscheidet für jeden einzelnen Pfad, ob ein Werkzeug ihn anfassen darf */
export interface FsGuard {
  /** Gibt es Pfade, die nicht gelesen werden dürfen? Sonst entfällt die Prüfung beim Auflisten */
  active(): boolean;
  /** Grund der Ablehnung oder null */
  denied(path: string, op: FsOp): string | null;
  /** Ausgelassen oder abgelehnt, weil geschützt */
  hidden?(path: string): void;
}

/**
 * Dateisystem mit Richtlinien und Verbotsregeln: Geschütztes fehlt in Listen,
 * direkte Zugriffe scheitern mit dem Grund. So gilt eine Regel für jedes Werkzeug,
 * auch für Suche, Shell und Python.
 */
export class GuardedFs implements FileSystem {
  constructor(
    readonly inner: FileSystem,
    private guard: () => FsGuard,
  ) {}
  get name() {
    return this.inner.name;
  }
  get readOnly() {
    return this.inner.readOnly;
  }
  private check(path: string, op: FsOp): void {
    const g = this.guard();
    const reason = g.denied(path, op);
    if (!reason) return;
    // Die Shell meldet nur „nicht gefunden“; so erfährt das Modell trotzdem, woran es liegt
    if (op === 'read') g.hidden?.(path);
    throw new FsError('EACCES', reason);
  }
  private visible(path: string): boolean {
    const g = this.guard();
    if (!g.denied(path, 'read')) return true;
    g.hidden?.(path);
    return false;
  }
  readable(path: string): boolean {
    const g = this.guard();
    return !g.active() || !g.denied(path, 'read');
  }
  async stat(path: string): Promise<FileStat | null> {
    this.check(path, 'read');
    return this.inner.stat(path);
  }
  async list(path: string): Promise<FileStat[]> {
    this.check(path, 'read');
    const all = await this.inner.list(path);
    return this.guard().active() ? all.filter((e) => this.visible(e.path)) : all;
  }
  async readFile(path: string): Promise<Uint8Array> {
    this.check(path, 'read');
    return this.inner.readFile(path);
  }
  async readText(path: string): Promise<string> {
    this.check(path, 'read');
    return this.inner.readText(path);
  }
  async *walk(path?: string, options?: WalkOptions): AsyncIterable<FileStat> {
    this.check(path ?? '', 'read');
    const active = this.guard().active();
    for await (const e of this.inner.walk(path, options)) if (!active || this.visible(e.path)) yield e;
  }
  async writeFile(path: string, data: Uint8Array | string): Promise<void> {
    this.check(path, 'write');
    return this.inner.writeFile(path, data);
  }
  async mkdir(path: string): Promise<void> {
    this.check(path, 'write');
    return this.inner.mkdir(path);
  }
  async remove(path: string, options?: { recursive?: boolean }): Promise<void> {
    this.check(path, 'destructive');
    return this.inner.remove(path, options);
  }
  async move(from: string, to: string): Promise<void> {
    this.check(from, 'read');
    this.check(from, 'destructive');
    this.check(to, 'write');
    return this.inner.move(from, to);
  }
}

function unwrap(fs: FileSystem): FileSystem {
  return fs instanceof GuardedFs ? unwrap(fs.inner) : fs;
}

/** Namen der eingebundenen Ordner, wenn Pfade mit dem Ordnernamen beginnen (mehrere Ordner); sonst leer */
export function mountNames(fs: FileSystem): string[] {
  const f = unwrap(fs);
  return f instanceof MountFs && f.size > 1 ? f.entries().map(([n]) => n) : [];
}

/** false, wenn noch kein Ordner freigegeben ist */
export function hasFolder(fs: FileSystem): boolean {
  const f = unwrap(fs);
  return !(f instanceof MountFs) || f.size > 0;
}

/** Darf dieser Pfad gelesen werden? (für Treffer aus einem Index) */
export function isReadable(fs: FileSystem, path: string): boolean {
  return fs instanceof GuardedFs ? fs.readable(path) : true;
}
