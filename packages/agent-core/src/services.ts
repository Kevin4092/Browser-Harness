/**
 * Dienste, die der Host (Web-App, Office-Add-in, Evals) dem Agent bereitstellt.
 * Implementierungen: @bh/documents (DocumentService), @bh/sandbox (Python/Shell),
 * GatewayClient aus @bh/model-client (Web, OCR, Embeddings, MCP).
 */
import type { FileSystem } from '@bh/fs';
import type { BrowserActRequest, BrowserCheck, BrowserCheckRequest, BrowserCollectRequest, BrowserDownloadRequest, BrowserFillRequest, BrowserOpenRequest, BrowserReadRequest, BrowserReply, BrowserUploadRequest, BrowserWriteRequest, GatewayClient } from '@bh/model-client';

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
  /** Kommentare (Word), quote = kommentierte Stelle */
  comments?: { author: string; date?: string; quote: string; text: string }[];
}

export interface ExtractOptions {
  /** Nur diese Seiten (1-basiert, inklusiv), z. B. [3, 7] */
  pages?: [number, number];
  /** Text danach abschneiden */
  maxChars?: number;
  /** Nur dieses Tabellenblatt (XLSX) */
  sheet?: string;
  /** Höchstens so viele Zeilen je Tabellenblatt (XLSX, Standard 500) */
  maxRows?: number;
}

/** Zellwert; { v, z } = Zahl mit Excel-Zahlenformat, z. B. ein Datum als { v: 46380, z: 'dd.mm.yyyy' } */
export type SheetCell = string | number | boolean | null | { v: number; z: string } | { /** Formel ohne „=“, englische Funktionsnamen */ f: string };

import type { DesignName } from './designs.js';
export { DESIGN_CATALOG, DESIGN_NAMES, DESIGN_PALETTES, type DesignCatalogEntry, type DesignName, type DesignPalette } from './designs.js';
/** Gestaltung neuer Office-Dateien */
export interface DesignChoice {
  name?: DesignName;
  /** Hausfarbe, z. B. „#E30613“ */
  accent?: string;
  font?: string;
}

export interface ChartSpec {
  type: 'column' | 'bar' | 'line' | 'area' | 'pie' | 'doughnut';
  title?: string;
  categories: string[];
  series: { name: string; values: number[] }[];
  /** Einheit hinter den Werten, z. B. „%“ oder „Mio. €“ */
  unit?: string;
  stacked?: boolean;
  /** Kategorie, die hervorgehoben wird; die anderen treten zurück */
  highlight?: string;
}

export type SlideLayout = 'title' | 'section' | 'bullets' | 'cards' | 'steps' | 'stats' | 'compare' | 'chart' | 'table' | 'quote' | 'image' | 'closing' | 'free';

/** Element einer freien Folie; Lage in Einheiten der Zeichenfläche (Breite 1000). Fehlt sie bei allen, ordnet die App selbst an. */
export interface SlideElement {
  id?: string;
  /** id des Bereichs, in dem es liegt; nur ohne x und y */
  in?: string;
  shape?: 'box' | 'round' | 'circle' | 'diamond' | 'hexagon' | 'cylinder' | 'cloud' | 'triangle' | 'chevron' | 'arrow' | 'text';
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  text?: string;
  icon?: string;
  image?: string;
  chart?: ChartSpec;
  table?: SlideSpec['table'];
  /** accent1 bis accent6, surface, background, none oder #RRGGBB */
  fill?: string;
  color?: string;
  /** Rahmenfarbe */
  line?: string;
  dashed?: boolean;
  size?: number;
  bold?: boolean;
  align?: 'left' | 'center' | 'right';
}
/** Verbinder zwischen zwei Elementen, genannt nach id */
export interface SlideConnection {
  from: string;
  to: string | string[];
  text?: string;
  arrow?: 'end' | 'both' | 'none';
  dashed?: boolean;
  color?: string;
}
export interface SlideItem {
  title?: string;
  text?: string;
  /** Symbol, siehe slideIcons */
  icon?: string;
  /** Kennzahl oder Datum, z. B. „+38 %“ */
  value?: string;
}
/** Inhalt einer Folie; Anordnung, Schriftgrößen und Farben ergeben sich daraus */
export interface SlideSpec {
  layout?: SlideLayout;
  title: string;
  subtitle?: string;
  /** Einleitender Satz bzw. Text neben Diagramm, Tabelle oder Bild */
  text?: string;
  bullets?: string[];
  items?: SlideItem[];
  columns?: { title: string; bullets: string[]; icon?: string }[];
  chart?: ChartSpec;
  table?: { header: string[]; rows: (string | number | null)[][] };
  /** Für layout „free“ */
  elements?: SlideElement[];
  connect?: SlideConnection[];
  /** elements über die ganze Folie, ohne Titelzeile */
  full?: boolean;
  quote?: string;
  author?: string;
  /** Schlüssel in DeckSpec.images */
  image?: string;
  /** Quellenangabe klein am unteren Rand */
  source?: string;
  notes?: string;
}

/** Einfarbig leere Streifen am Bildrand, als Anteil der Breite bzw. Höhe */
export interface EmptyEdges {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface DeckOptions {
  design?: DesignChoice;
  /** Text in der Fußzeile */
  footer?: string;
  /** Bilder (PNG, JPEG) zu SlideSpec.image */
  images?: Record<string, Uint8Array>;
}

/** Änderungen an einer Präsentation; Foliennummern beziehen sich auf den Stand davor (ab 1) */
export interface DeckChanges extends DeckOptions {
  replace?: (SlideSpec & { slide: number })[];
  /** after: 0 = ganz vorn, ohne Angabe ans Ende */
  insert?: (SlideSpec & { after?: number })[];
  delete?: number[];
  /** Neue Reihenfolge der bisherigen Folien */
  order?: number[];
  /** Gestaltung aus dieser Vorlage übernehmen (statt design) */
  template?: Uint8Array;
  /** design darf auch eine fremde Vorlage ersetzen */
  dropTemplate?: boolean;
}

export interface DeckResult {
  bytes: Uint8Array;
  /** Nummern der neuen und ersetzten Folien im Ergebnis */
  changed: number[];
  /** Was nicht passt, z. B. zu viel Text */
  warnings: string[];
}

/** Auffälligkeit auf einer Folie: zu kleine Schrift, zu wenig Kontrast, Text läuft über … */
export interface DeckProblem {
  slide: number;
  text: string;
}

export type CreateDocumentSpec =
  | { format: 'docx'; markdown: string; title?: string; subtitle?: string; letter?: LetterSpec; signatures?: string[]; design?: DesignChoice; template?: Uint8Array; images?: Record<string, Uint8Array> }
  | { format: 'pdf'; markdown: string; title?: string }
  | { format: 'xlsx'; sheets: { name: string; rows: SheetCell[][]; charts?: SheetChart[] }[]; design?: DesignChoice }
  | ({ format: 'pptx'; slides: SlideSpec[]; title?: string; template?: Uint8Array } & DeckOptions);

/** Kopf eines Geschäftsbriefs; Zeilen in der Reihenfolge, in der sie stehen */
export interface LetterSpec {
  from?: string[];
  to?: string[];
  date?: string;
  /** Angaben unter dem Datum, z. B. „Angebotsnummer: A-17“ */
  details?: string[];
  subject?: string;
}

/** Diagramm in einer neuen Excel-Datei; die Zahlen kommen aus dem Blatt */
export interface SheetChart {
  type: ChartSpec['type'];
  title?: string;
  /** Überschrift der Spalte mit den Kategorien (Standard: erste Spalte) */
  category?: string;
  /** Überschriften der Spalten mit den Werten (Standard: alle Zahlenspalten) */
  values?: string[];
  stacked?: boolean;
}

export interface PdfFormField {
  name: string;
  type: 'text' | 'checkbox' | 'radio' | 'dropdown' | 'button' | 'signature' | 'unknown';
  value?: string | boolean;
  options?: string[];
}

/** Gezielte Änderung einer bestehenden Word-, Excel- oder PowerPoint-Datei (Formatierung bleibt erhalten) */
export interface OfficeEditSpec {
  /** Word und PowerPoint: Textstellen ersetzen; slide = nur auf dieser Folie (1-basiert) */
  replacements?: { find: string; replace: string; all?: boolean; slide?: number }[];
  /** Word: Kommentare an Textstellen; der Text selbst bleibt unverändert */
  comments?: { find: string; text: string }[];
  /** Word: als Änderungsverfolgung (annehmen/ablehnen in Word) statt direkt */
  trackChanges?: boolean;
  /** Name, unter dem Änderungsverfolgungen und Kommentare erscheinen */
  author?: string;
  /** Excel: Zellen setzen; value "=…" oder formula = Formel (englische Funktionsnamen) */
  cells?: { cell: string; sheet?: string; value?: string | number | boolean | null; formula?: string }[];
  /** Word: eine Tabelle, wie sie danach aussehen soll (Markdown oder Zeilen, erste Zeile = Kopf); number = die wievielte, sonst nach Inhalt */
  table?: { rows: string | string[][]; number?: number };
  /** Excel: Zeilen und Spalten einfügen oder löschen; Bezüge, Summen und Diagramme gehen mit. Zeilen als Nummer oder Text darin, Spalten als Buchstabe oder Überschrift */
  insertRows?: { sheet?: string; after?: string | number; before?: string | number; values: (string | number | boolean | null)[] }[];
  insertColumns?: { sheet?: string; after?: string; before?: string; title?: string; formula?: string; values?: (string | number | boolean | null)[]; number?: string }[];
  remove?: { sheet?: string; row?: string | number; column?: string }[];
  /** Excel: Datenzeilen einer Tabelle ordnen; Kopf und Summen bleiben, wo sie sind. Mehrere Angaben: die erste zählt am meisten */
  sort?: { by: string; descending?: boolean; sheet?: string }[];
  /** Excel: neue Blätter und Diagramme, aufgebaut wie beim Erstellen einer Mappe */
  addSheets?: { name: string; rows: SheetCell[][]; charts?: SheetChart[] }[];
  addCharts?: (SheetChart & { sheet?: string })[];
}

export interface OfficeEditResult {
  bytes: Uint8Array;
  /** Je geänderter Absatz bzw. Zelle: Ort, Text vorher und nachher */
  changes: { where: string; before: string; after: string }[];
  warnings: string[];
  /** Die geänderte Tabelle danach, als Text */
  grid?: string;
}

/** Seiten aus PDFs und Bildern zu einem PDF zusammenstellen */
export interface PdfAssembleSpec {
  sources: {
    name: string;
    bytes: Uint8Array;
    /** Seiten in gewünschter Reihenfolge, z. B. "1-3,5,8-"; leer = alle */
    pages?: string;
    /** Drehung im Uhrzeigersinn: 90, 180, 270 */
    rotate?: number;
  }[];
  /** "Seite 1 von 5" unten auf jede Seite */
  pageNumbers?: boolean;
  /** Schräger Schriftzug über jede Seite, z. B. "ENTWURF" */
  stamp?: string;
  /** Ergebnis in Dateien zu je n Seiten aufteilen */
  splitEvery?: number;
}

export interface PdfAssembleResult {
  files: { bytes: Uint8Array; pages: number }[];
  warnings: string[];
}

/** Tabelle als Datensätze: erste nicht leere Zeile = Überschriften, Werte wie angezeigt in deutscher Schreibweise */
export interface DataTable {
  sheet?: string;
  headers: string[];
  rows: Record<string, string>[];
  warnings: string[];
}

/** Ordnet Platzhalter und Spalten einander zu: „Straße_Nr.“ und „straße nr“ meinen dasselbe Feld */
export const fieldKey = (s: string): string => s.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** CSS-Eigenschaften in der Schreibweise von React */
export type ViewStyle = Record<string, string | number>;

export interface CellView {
  text: string;
  /** Verweis in WorkbookView.styles */
  style?: number;
  /** Zahlen stehen ohne eigene Ausrichtung rechts */
  numeric?: boolean;
  formula?: string;
  /** Ergebnis stammt noch von vor der Änderung; Excel rechnet es beim Öffnen neu */
  stale?: boolean;
  changed?: boolean;
}

export interface SheetView {
  name: string;
  /** Spaltenbreiten in px, 0 = ausgeblendet */
  widths: number[];
  /** Zeile fehlt in rows, wenn sie ausgeblendet ist; n = Zeilennummer, 1-basiert */
  rows: { n: number; height?: number; cells: (CellView | null)[] }[];
  merges: { row: number; col: number; rows: number; cols: number }[];
  /** Belegte Größe des ganzen Blatts */
  totalRows: number;
  totalCols: number;
  changed: number;
}

export interface TextParagraph {
  style: ViewStyle;
  bullet?: { text: string; style: ViewStyle };
  runs: { text: string; style: ViewStyle }[];
}

export interface ShapeView {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Drehung, Füllung, Rand und Form */
  style: ViewStyle;
  /** Verweis in DeckView.images */
  image?: number;
  line?: {
    color: string;
    width: number;
    flip: boolean;
    /** Verlauf geknickter Verbinder, gemessen ab x und y der Form */
    points?: [number, number][];
    dashed?: boolean;
    /** Pfeilspitzen */
    head?: boolean;
    tail?: boolean;
  };
  text?: { style: ViewStyle; paragraphs: TextParagraph[] };
  table?: { widths: number[]; rows: { height: number; cells: { style: ViewStyle; paragraphs: TextParagraph[]; colSpan?: number; rowSpan?: number }[] }[] };
  /** Inhalt, den die Ansicht nicht zeichnen kann, z. B. "Diagramm" */
  label?: string;
  changed?: boolean;
}

export interface SlideView {
  n: number;
  background: string;
  backgroundImage?: number;
  shapes: ShapeView[];
  notes?: string;
  hidden?: boolean;
}

/** Word zeichnet die Oberfläche selbst aus der Datei; before = Absatztexte (ohne Leerraum) vor der letzten Änderung */
export type OfficeView =
  | { type: 'docx'; before?: string[] }
  | { type: 'xlsx'; sheets: SheetView[]; styles: ViewStyle[]; active: number }
  | { type: 'pptx'; width: number; height: number; slides: SlideView[]; images: string[] };

export interface InvoiceParty {
  name: string;
  address: string;
  vatId?: string;
  taxNumber?: string;
}

export interface EInvoice {
  /** z. B. "XRechnung (UBL)" oder "ZUGFeRD/Factur-X EN 16931 (CII)" */
  format: string;
  kind: string;
  number: string;
  /** Datumsangaben als JJJJ-MM-TT */
  issueDate?: string;
  dueDate?: string;
  deliveryDate?: string;
  currency: string;
  seller: InvoiceParty;
  buyer: InvoiceParty;
  /** Leitweg-ID bzw. Referenz des Käufers */
  buyerReference?: string;
  orderReference?: string;
  lines: { id: string; name: string; description?: string; quantity?: number; unit?: string; unitPrice?: number; net?: number; taxRate?: number }[];
  taxes: { category: string; rate?: number; basis?: number; amount?: number; reason?: string }[];
  totals: { lines?: number; allowances?: number; charges?: number; net?: number; tax?: number; gross?: number; prepaid?: number; due?: number };
  payment: { iban?: string; bic?: string; reference?: string; terms?: string };
  notes: string[];
  /** Fehler (falsche Summe, fehlende Pflichtangabe) und Hinweise */
  problems: { level: 'fehler' | 'hinweis'; text: string }[];
}

export interface TemplateResult {
  bytes: Uint8Array;
  /** Platzhalter bzw. Formularfelder, für die es keinen Wert gab */
  missing: string[];
  warnings: string[];
}

export interface PackedFile {
  /** Relativer Pfad mit "/", bereits von unzulässigen Zeichen und ".." befreit */
  path: string;
  bytes: Uint8Array;
}

export interface UnpackResult {
  files: PackedFile[];
  /** Nicht ausgepackt, mit Grund */
  skipped: { name: string; reason: string }[];
}

export interface DocumentService {
  /** Erkennt die Dokumentart anhand von Pfad und (optional) ersten Bytes */
  detect(path: string, head?: Uint8Array): DocumentKind;
  /** Text/Markdown aus einer Datei gewinnen */
  extract(bytes: Uint8Array, path: string, options?: ExtractOptions): Promise<ExtractedDocument>;
  /** PDF-Seiten als PNG-Data-URLs rendern (für OCR oder Bildverständnis). Nur im Browser verfügbar. */
  renderPdfPages?(bytes: Uint8Array, pages: number[], scale?: number): Promise<{ page: number; dataUrl: string }[]>;
  /** Mehrere PDF-Seiten verkleinert und nummeriert auf einem Bild. Nur im Browser verfügbar. */
  renderPdfSheet?(bytes: Uint8Array, opts: { pages?: number[]; max?: number }): Promise<{ images: string[]; shown: number[]; pageCount: number }>;
  /** Neues Dokument erzeugen */
  create(spec: CreateDocumentSpec): Promise<Uint8Array>;
  /** Wie create für PowerPoint, dazu Hinweise auf Folien mit zu viel Inhalt */
  createDeck?(spec: Extract<CreateDocumentSpec, { format: 'pptx' }>): Promise<DeckResult>;
  /** Prüft Formeln einer Excel-Mappe auf Fehlerwerte (#DIV/0! usw.) und fehlende Blattnamen */
  auditXlsx?(sheets: { name: string; rows: SheetCell[][] }[]): string[];
  /** Folien ersetzen, einfügen, löschen, umstellen oder die Gestaltung wechseln */
  changeDeck?(bytes: Uint8Array, changes: DeckChanges): Promise<DeckResult>;
  /** Lesbarkeit prüfen: Schriftgröße, Kontrast, Überlauf */
  checkDeck?(bytes: Uint8Array): Promise<DeckProblem[]>;
  /** Excel-Datei je sichtbarem Blatt einmal, mit diesem Blatt im Vordergrund (für das Umwandeln in PDF) */
  sheetCopies?(bytes: Uint8Array, max?: number): Promise<Uint8Array[]>;
  /** Enthält die Office-Datei echte Diagramme? */
  hasCharts?(bytes: Uint8Array): Promise<boolean>;
  imageSize?(bytes: Uint8Array): { width: number; height: number; type: string } | undefined;
  /** Nummern der Folien, die sich zwischen zwei Fassungen unterscheiden */
  changedSlides?(before: Uint8Array, after: Uint8Array): Promise<number[]>;
  listPdfFormFields(bytes: Uint8Array): Promise<PdfFormField[]>;
  fillPdfForm(bytes: Uint8Array, values: Record<string, string | boolean>, flatten?: boolean): Promise<Uint8Array>;
  /** Bestehende .docx/.xlsx/.pptx gezielt ändern; wirft bei nicht gefundenem oder mehrdeutigem Text */
  editOffice?(bytes: Uint8Array, kind: 'docx' | 'xlsx' | 'pptx', spec: OfficeEditSpec): Promise<OfficeEditResult>;
  assemblePdf?(spec: PdfAssembleSpec): Promise<PdfAssembleResult>;
  /** Zeichenmodell für die Live-Ansicht; before = Fassung vor der letzten Änderung, um Geändertes zu markieren */
  viewOffice?(bytes: Uint8Array, kind: 'docx' | 'xlsx' | 'pptx', before?: Uint8Array): Promise<OfficeView>;
  /** Legt erkannten Text unsichtbar über die Seiten eines Scans, damit das PDF durchsuchbar wird */
  addPdfText?(bytes: Uint8Array, pages: { page: number; text: string }[]): Promise<{ bytes: Uint8Array; warnings: string[] }>;
  /** Liest eine E-Rechnung (XRechnung oder ZUGFeRD/Factur-X, auch im PDF eingebettet) und prüft sie; wirft, wenn es keine ist */
  readInvoice?(bytes: Uint8Array, path: string): Promise<EInvoice>;
  readTable?(bytes: Uint8Array, path: string, sheet?: string): Promise<DataTable>;
  /** Platzhalter einer Word-Vorlage bzw. Felder eines PDF-Formulars */
  listPlaceholders?(bytes: Uint8Array, kind: 'docx' | 'pdf'): Promise<string[]>;
  /** Füllt eine Word-Vorlage oder ein PDF-Formular; Namen werden ohne Rücksicht auf Groß-/Kleinschreibung und Trennzeichen zugeordnet */
  fillTemplate?(bytes: Uint8Array, kind: 'docx' | 'pdf', values: Record<string, string>): Promise<TemplateResult>;
  /** Inhalt eines ZIP-Archivs auflisten, ohne auszupacken */
  listArchive?(bytes: Uint8Array): Promise<{ path: string; size: number }[]>;
  /** ZIP-Archiv auspacken bzw. Anhänge einer E-Mail (eml/msg) holen */
  unpack?(bytes: Uint8Array, path: string): Promise<UnpackResult>;
  pack?(files: PackedFile[]): Promise<Uint8Array>;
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

/** Dokumente, die der Nutzer im Office-Editor neben dem Chat offen hat */
export interface LiveOfficeService {
  /**
   * Führt ein Skript im geöffneten Dokument aus und speichert die Datei.
   * null = Editor nicht nutzbar bzw. Datei nicht offen (open: false); bytes fehlt, wenn sich nichts geändert hat
   * oder der Editor trotz Änderung keine neue Fassung geliefert hat (unsaved).
   */
  run(path: string, code: string, opts: { open: boolean }): Promise<{ result: unknown; bytes?: Uint8Array; unsaved?: boolean } | null>;
  /** Folie (ab 1) in der Ansicht des Nutzers nach vorn holen, falls die Datei offen ist */
  showSlide?(path: string, slide: number): void;
}

/** Browser auf dem Server, den der Nutzer neben dem Chat sieht (Gateway prüft die Sicherheitsregeln) */
export interface BrowserService {
  /** Seite und Element in Klartext; `confirm` = braucht immer die Zustimmung des Nutzers */
  check(req: BrowserCheckRequest, signal?: AbortSignal): Promise<BrowserCheck>;
  open(req: BrowserOpenRequest & { ticket?: string }, signal?: AbortSignal): Promise<BrowserReply>;
  read(req: BrowserReadRequest, signal?: AbortSignal): Promise<BrowserReply>;
  act(req: BrowserActRequest & { ticket?: string }, signal?: AbortSignal): Promise<BrowserReply>;
  write(req: BrowserWriteRequest & { ticket?: string }, signal?: AbortSignal): Promise<BrowserReply>;
  fill(req: BrowserFillRequest, signal?: AbortSignal): Promise<BrowserReply>;
  collect(req: BrowserCollectRequest, signal?: AbortSignal): Promise<BrowserReply>;
  download?(req: BrowserDownloadRequest & { ticket?: string }, signal?: AbortSignal): Promise<BrowserReply>;
  upload?(req: BrowserUploadRequest & { ticket?: string }, signal?: AbortSignal): Promise<BrowserReply>;
}

/** Zentral hinterlegte Word- und PowerPoint-Vorlagen der Firma */
export interface OfficeTemplates {
  /** standard = gilt für neue Dateien ohne weitere Angabe */
  list(): Promise<{ id: string; name: string; kind: 'docx' | 'pptx'; description?: string; standard: boolean }[]>;
  load(id: string): Promise<Uint8Array>;
}

export interface Services {
  templates?: OfficeTemplates;
  /** Bevorzugte eingebaute Office-Gestaltung des Nutzers (gilt ohne zentrale Firmenvorlage und ohne eigene Angabe im Aufruf) */
  defaultDesign?: () => DesignChoice | undefined;
  /** Tiefe Recherche: background = Host zeigt Hintergrundaufgaben und ihr Ergebnis; parallel = gleichzeitige Modellanfragen (1 oder 2) */
  research?: { background?: boolean; parallel?: number };
  browser?: BrowserService;
  liveOffice?: LiveOfficeService;
  /** Word, Excel oder PowerPoint in PDF umwandeln (Office-Editor auf dem Server) */
  officePdf?: (bytes: Uint8Array, name: string, signal?: AbortSignal) => Promise<Uint8Array>;
  /** SVG in ein PNG rendern (nur im Browser); preview = verkleinerte Data-URL zum Ansehen */
  drawSvg?: (svg: string, opts: { width: number; background?: string; signal?: AbortSignal }) => Promise<{ png: Uint8Array; preview: string; width: number; height: number; empty?: EmptyEdges }>;
  documents?: DocumentService;
  python?: PythonService;
  shell?: ShellService;
  gateway?: GatewayClient;
  textCache?: TextCache;
  vectors?: VectorStore;
  /** Embedding-Modell der gespeicherten Vektoren; wechselt es, werden sie neu berechnet */
  embeddingModel?: string;
}
