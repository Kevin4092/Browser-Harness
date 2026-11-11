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
