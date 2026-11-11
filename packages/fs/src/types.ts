export type EntryKind = 'file' | 'directory';

export interface FileStat {
  /** Relativer Pfad im Arbeitsbereich ("" = Wurzel) */
  path: string;
  name: string;
  kind: EntryKind;
  /** Größe in Byte (Ordner: 0) */
  size: number;
  /** Änderungszeit in ms seit 1970 (Ordner: 0, falls unbekannt) */
  mtime: number;
}

export interface WalkOptions {
  /** Ordner- oder Dateinamen, die übersprungen werden (exakte Namen) */
  ignoreNames?: Set<string> | string[];
  /** Maximale Anzahl Einträge, danach wird abgebrochen */
  limit?: number;
  /** Ordner mitliefern (Standard: nein) */
  includeDirectories?: boolean;
  signal?: AbortSignal;
}

export interface FileSystem {
  /** Anzeigename, z. B. Ordnername */
  readonly name: string;
  readonly readOnly?: boolean;

  stat(path: string): Promise<FileStat | null>;
  /** Direkte Kinder eines Ordners, sortiert: Ordner zuerst, dann alphabetisch */
  list(path: string): Promise<FileStat[]>;
  readFile(path: string): Promise<Uint8Array>;
  readText(path: string): Promise<string>;
  /** Schreibt eine Datei; fehlende Elternordner werden angelegt. */
  writeFile(path: string, data: Uint8Array | string): Promise<void>;
  mkdir(path: string): Promise<void>;
  /** Entfernt endgültig. Höhere Schichten verschieben stattdessen in den Papierkorb. */
  remove(path: string, options?: { recursive?: boolean }): Promise<void>;
  move(from: string, to: string): Promise<void>;
  walk(path?: string, options?: WalkOptions): AsyncIterable<FileStat>;
}

export class FsError extends Error {
  constructor(
    public code: 'ENOENT' | 'EEXIST' | 'ENOTDIR' | 'EISDIR' | 'EACCES' | 'EROFS' | 'EINVAL',
    message: string,
  ) {
    super(message);
    this.name = 'FsError';
  }
}

export const DEFAULT_IGNORE = new Set([
  'node_modules',
  '.git',
  '.svn',
  '.hg',
  '.DS_Store',
  'Thumbs.db',
  'desktop.ini',
  '__pycache__',
  '.papierkorb',
  '.harness',
]);

/** Office-Sperrdateien wie "~$Angebot.docx" */
export function isTempOfficeFile(name: string): boolean {
  return name.startsWith('~$') || name.startsWith('.~lock.');
}
