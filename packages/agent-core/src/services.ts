/**
 * Dienste, die der Host (Web-App, Office-Add-in, Evals) dem Agent bereitstellt.
 * Implementierungen: @bh/documents (DocumentService), @bh/sandbox (Python/Shell),
 * GatewayClient aus @bh/model-client (Web, OCR, Embeddings, MCP).
 */
import type { FileSystem } from '@bh/fs';
import type { GatewayClient } from '@bh/model-client';

// ───────────────────────── Dokumente ─────────────────────────

export type DocumentKind = 'text' | 'pdf' | 'docx' | 'xlsx' | 'pptx' | 'email' | 'image' | 'odf' | 'legacy-office' | 'binary';

export interface ExtractedDocument {
  kind: DocumentKind;
  /** Inhalt als Markdown bzw. Klartext */
  text: string;
  /** Seiten (PDF) bzw. Folien (PPTX), 1-basiert */
  pages?: { page: number; text: string }[];
  /** Tabellenblätter (XLSX) */
  sheets?: { name: string; rows: number; cols: number }[];
  /** Gesamtseitenzahl (auch wenn nur ein Bereich extrahiert wurde) */
  pageCount?: number;
  /** true, wenn das Dokument (oder einzelne Seiten) keinen Text enthält → OCR nötig */
  needsOcr?: boolean;
  /** Seiten ohne Textebene (PDF) */
  pagesWithoutText?: number[];
  metadata?: Record<string, string | number>;
  warnings?: string[];
}

export interface ExtractOptions {
  /** Nur diese Seiten (1-basiert, inklusiv), z. B. [3, 7] */
  pages?: [number, number];
  /** Text danach abschneiden */
  maxChars?: number;
  /** Nur dieses Tabellenblatt (XLSX) */
  sheet?: string;
}

export type CreateDocumentSpec =
  | { format: 'docx'; markdown: string; title?: string }
  | { format: 'pdf'; markdown: string; title?: string }
  | { format: 'xlsx'; sheets: { name: string; rows: (string | number | boolean | null)[][] }[] }
  | { format: 'pptx'; slides: { title: string; bullets?: string[]; notes?: string }[]; title?: string };

export interface PdfFormField {
  name: string;
  type: 'text' | 'checkbox' | 'radio' | 'dropdown' | 'button' | 'signature' | 'unknown';
  value?: string | boolean;
  options?: string[];
}

/** Gezielte Änderung einer bestehenden Word- oder Excel-Datei (Formatierung bleibt erhalten) */
export interface OfficeEditSpec {
  /** Word: Textstellen ersetzen */
  replacements?: { find: string; replace: string; all?: boolean }[];
  /** Word: als Änderungsverfolgung (annehmen/ablehnen in Word) statt direkt */
  trackChanges?: boolean;
  /** Name, unter dem Änderungsverfolgungen erscheinen */
  author?: string;
  /** Excel: Zellen setzen; value "=…" oder formula = Formel (englische Funktionsnamen) */
  cells?: { cell: string; sheet?: string; value?: string | number | boolean | null; formula?: string }[];
}

export interface OfficeEditResult {
  bytes: Uint8Array;
  /** Je geänderter Absatz bzw. Zelle: Ort, Text vorher und nachher */
  changes: { where: string; before: string; after: string }[];
  warnings: string[];
}

export interface DocumentService {
  /** Erkennt die Dokumentart anhand von Pfad und (optional) ersten Bytes */
  detect(path: string, head?: Uint8Array): DocumentKind;
  /** Text/Markdown aus einer Datei gewinnen */
  extract(bytes: Uint8Array, path: string, options?: ExtractOptions): Promise<ExtractedDocument>;
  /** PDF-Seiten als PNG-Data-URLs rendern (für OCR oder Bildverständnis). Nur im Browser verfügbar. */
  renderPdfPages?(bytes: Uint8Array, pages: number[], scale?: number): Promise<{ page: number; dataUrl: string }[]>;
  /** Neues Dokument erzeugen */
  create(spec: CreateDocumentSpec): Promise<Uint8Array>;
  listPdfFormFields(bytes: Uint8Array): Promise<PdfFormField[]>;
  fillPdfForm(bytes: Uint8Array, values: Record<string, string | boolean>, flatten?: boolean): Promise<Uint8Array>;
  /** Bestehende .docx/.xlsx gezielt ändern; wirft bei nicht gefundenem oder mehrdeutigem Text */
  editOffice?(bytes: Uint8Array, kind: 'docx' | 'xlsx', spec: OfficeEditSpec): Promise<OfficeEditResult>;
}

// ───────────────────────── Code-Ausführung ─────────────────────────

export interface PythonRunOptions {
  /** Arbeitsbereich; wird unter /work eingebunden (bei mehreren Ordnern /work/<Name>) */
  fs: FileSystem;
  /** Nur lesend einbinden (Plan-/Lesemodus) */
  readOnly?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
  onOutput?: (stream: 'stdout' | 'stderr', text: string) => void;
}

export interface PythonRunResult {
  stdout: string;
  stderr: string;
  /** repr() des letzten Ausdrucks */
  result?: string;
  error?: string;
  /** mit matplotlib erzeugte Diagramme (PNG-Data-URLs) */
  images?: string[];
  /** Pfade (relativ zum Arbeitsbereich), die angelegt/geändert/gelöscht wurden */
  changedFiles?: { path: string; change: 'created' | 'modified' | 'deleted' }[];
  durationMs: number;
}

export interface PythonService {
  run(code: string, options: PythonRunOptions): Promise<PythonRunResult>;
  /** Pakete, die zusätzlich zu den Standardpaketen geladen werden können */
  availablePackages?(): string[];
}

export interface ShellRunOptions {
  fs: FileSystem;
  readOnly?: boolean;
  /** Arbeitsverzeichnis relativ zum Arbeitsbereich */
  cwd?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface ShellRunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  changedFiles?: { path: string; change: 'created' | 'modified' | 'deleted' }[];
  durationMs: number;
}

export interface ShellService {
  run(command: string, options: ShellRunOptions): Promise<ShellRunResult>;
  /** Liste der verfügbaren Befehle (für die Werkzeugbeschreibung) */
  commands?(): string[];
}

// ───────────────────────── Speicher (Host-spezifisch) ─────────────────────────

/** Cache für extrahierten Dokumenttext. Schlüssel enthält Pfad, Größe und Änderungszeit. */
export interface TextCache {
  get(key: string): Promise<ExtractedDocument | undefined>;
  set(key: string, doc: ExtractedDocument): Promise<void>;
}

export class MemoryTextCache implements TextCache {
  private map = new Map<string, ExtractedDocument>();
  constructor(private max = 500) {}
  async get(key: string) {
    return this.map.get(key);
  }
  async set(key: string, doc: ExtractedDocument) {
    if (this.map.size >= this.max) this.map.delete(this.map.keys().next().value!);
    this.map.set(key, doc);
  }
}

export interface VectorEntry {
  id: string; // `${path}#${chunk}`
  path: string;
  chunk: number;
  text: string;
  /** Schlüssel der Dateiversion (Größe + Änderungszeit) */
  version: string;
  vector: number[];
}

/** Ablage für den semantischen Index (Web: IndexedDB, sonst Speicher). */
export interface VectorStore {
  /** Alle Einträge eines Arbeitsbereichs */
  all(): Promise<VectorEntry[]>;
  putMany(entries: VectorEntry[]): Promise<void>;
  deleteByPath(path: string): Promise<void>;
  clear(): Promise<void>;
}

export class MemoryVectorStore implements VectorStore {
  private entries = new Map<string, VectorEntry>();
  async all() {
    return [...this.entries.values()];
  }
  async putMany(entries: VectorEntry[]) {
    for (const e of entries) this.entries.set(e.id, e);
  }
  async deleteByPath(path: string) {
    for (const [k, e] of this.entries) if (e.path === path) this.entries.delete(k);
  }
  async clear() {
    this.entries.clear();
  }
}

export interface Services {
  documents?: DocumentService;
  python?: PythonService;
  shell?: ShellService;
  gateway?: GatewayClient;
  textCache?: TextCache;
  vectors?: VectorStore;
}
