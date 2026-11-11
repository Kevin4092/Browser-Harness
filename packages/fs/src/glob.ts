import picomatch from 'picomatch';
import type { FileStat, FileSystem } from './types.js';
import { normalizePath } from './path.js';

export interface GlobOptions {
  /** Startordner */
  path?: string;
  limit?: number;
  signal?: AbortSignal;
  /** Groß-/Kleinschreibung ignorieren (Standard: ja — Windows-Nutzer erwarten das) */
  nocase?: boolean;
}

export function createMatcher(pattern: string, nocase = true): (path: string) => boolean {
  // Muster ohne "/" passen auf den Dateinamen in jeder Tiefe (wie in vielen Tools gewohnt).
  const pat = pattern.includes('/') ? pattern : `**/${pattern}`;
  return picomatch(pat, { dot: false, nocase });
}

/** Findet Dateien per Glob-Muster, neueste zuerst. */
export async function glob(fs: FileSystem, pattern: string, options: GlobOptions = {}): Promise<FileStat[]> {
  const base = normalizePath(options.path ?? '');
  const isMatch = createMatcher(pattern, options.nocase ?? true);
  const out: FileStat[] = [];
  for await (const e of fs.walk(base, { signal: options.signal })) {
    const rel = base ? e.path.slice(base.length + 1) : e.path;
    if (isMatch(rel)) out.push(e);
  }
  out.sort((a, b) => b.mtime - a.mtime || a.path.localeCompare(b.path));
  return options.limit ? out.slice(0, options.limit) : out;
}
