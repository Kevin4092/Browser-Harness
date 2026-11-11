import { joinPath, normalizePath } from './path.js';
import { DEFAULT_IGNORE, type FileStat, type FileSystem, type WalkOptions, isTempOfficeFile } from './types.js';

export const textEncoder = new TextEncoder();
export const textDecoder = new TextDecoder('utf-8');

/** Dekodiert Text; fällt bei ungültigem UTF-8 auf Windows-1252 zurück (alte deutsche Dateien). */
export function decodeText(bytes: Uint8Array): string {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return textDecoder.decode(bytes.subarray(3));
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

export function sortEntries(entries: FileStat[]): FileStat[] {
  return entries.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1;
    return a.name.localeCompare(b.name, 'de', { numeric: true, sensitivity: 'base' });
  });
}

/** Gemeinsame Logik für alle Dateisysteme (walk, readText). */
export abstract class BaseFileSystem implements FileSystem {
  abstract readonly name: string;
  readonly readOnly?: boolean;

  abstract stat(path: string): Promise<FileStat | null>;
  abstract list(path: string): Promise<FileStat[]>;
  abstract readFile(path: string): Promise<Uint8Array>;
  abstract writeFile(path: string, data: Uint8Array | string): Promise<void>;
  abstract mkdir(path: string): Promise<void>;
  abstract remove(path: string, options?: { recursive?: boolean }): Promise<void>;
  abstract move(from: string, to: string): Promise<void>;

  async readText(path: string): Promise<string> {
    return decodeText(await this.readFile(path));
  }

  async *walk(path = '', options: WalkOptions = {}): AsyncIterable<FileStat> {
    const ignore = options.ignoreNames
      ? new Set(options.ignoreNames)
      : DEFAULT_IGNORE;
    const limit = options.limit ?? Infinity;
    let count = 0;
    const queue: string[] = [normalizePath(path)];
    while (queue.length) {
      if (options.signal?.aborted) return;
      const dir = queue.shift()!;
      let entries: FileStat[];
      try {
        entries = await this.list(dir);
      } catch {
        continue; // nicht lesbare Ordner überspringen
      }
      for (const e of entries) {
        if (ignore.has(e.name) || isTempOfficeFile(e.name)) continue;
        if (e.kind === 'directory') {
          queue.push(e.path);
          if (!options.includeDirectories) continue;
        }
        yield e;
        if (++count >= limit) return;
      }
    }
  }
}

export function toBytes(data: Uint8Array | string): Uint8Array {
  return typeof data === 'string' ? textEncoder.encode(data) : data;
}

export { joinPath };
