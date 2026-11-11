/**
 * Abstraktion über die Office-Programme.
 *
 * Alle Werkzeuge sprechen nur diese Schnittstellen an. Es gibt zwei Umsetzungen:
 *  - echtes Office.js (word.ts, excel.ts, powerpoint.ts, outlook.ts)
 *  - Attrappe im Arbeitsspeicher (mock.ts) für Tests und den Demo-Modus im Browser
 *
 * Die Schnittstelle enthält bewusst KEINE Möglichkeit, E-Mails zu senden.
 */

export type HostKind = 'word' | 'excel' | 'powerpoint' | 'outlook';

export const HOST_LABELS: Record<HostKind, string> = {
  word: 'Word',
  excel: 'Excel',
  powerpoint: 'PowerPoint',
  outlook: 'Outlook',
};

// ───────────────────────── Word ─────────────────────────

export interface WordParagraph {
  /** 0-basiert, zählt alle Absätze des Dokuments (auch in Tabellen) */
  index: number;
  text: string;
  /** Formatvorlage, z. B. "Überschrift 1", "Standard" */
  style: string;
  /** 1–9 bei Überschriften, sonst 0 */
  headingLevel: number;
  isListItem: boolean;
  /** Gehört der Absatz zu einer Tabelle, deren Nummer (0-basiert) */
  tableIndex?: number;
}

export interface WordTable {
  index: number;
  values: string[][];
}

export interface WordSnapshot {
  paragraphs: WordParagraph[];
  tables: WordTable[];
}

/** Formatierter Textabschnitt */
export interface Run {
  text: string;
  bold?: boolean;
  italic?: boolean;
}

export type WordBlockStyle = 'normal' | 'heading1' | 'heading2' | 'heading3' | 'heading4' | 'bullet' | 'number' | 'quote';

export type WordBlock =
  | { type: 'paragraph'; style: WordBlockStyle; runs: Run[] }
  | { type: 'table'; rows: string[][] };

export type InsertPosition =
  | { where: 'start' }
  | { where: 'end' }
  | { where: 'selection' }
  | { where: 'afterParagraph'; paragraph: number };

export type TrackMode = 'Off' | 'TrackAll' | 'TrackMineOnly';

export interface WordApi {
  /** Gesamter Inhalt; mit selectionOnly nur die markierten Absätze */
  read(opts?: { selectionOnly?: boolean }): Promise<WordSnapshot>;
  /** Absätze (Index) mit Treffern und Trefferzahl insgesamt */
  search(text: string, opts?: { matchCase?: boolean; wholeWord?: boolean }): Promise<{ total: number; paragraphs: number[] }>;
  /** Ersetzt Text, liefert die Anzahl der Ersetzungen */
  replace(find: string, replacement: string, opts?: { all?: boolean; matchCase?: boolean; wholeWord?: boolean }): Promise<number>;
  insert(position: InsertPosition, blocks: WordBlock[]): Promise<void>;
  /** Kommentar an der ersten (bzw. n-ten) Fundstelle; false, wenn nicht gefunden */
  comment(find: string, text: string, opts?: { occurrence?: number }): Promise<boolean>;
  getTrackChanges(): Promise<TrackMode>;
  setTrackChanges(mode: TrackMode): Promise<void>;
  getSelectionText(): Promise<string>;
}

// ───────────────────────── Excel ─────────────────────────

export type CellValue = string | number | boolean | null;

export interface SheetInfo {
  name: string;
  /** z. B. "A1:D20" oder null bei leerem Blatt */
  usedRange: string | null;
  rows: number;
  cols: number;
  active: boolean;
}

export interface RangeData {
  sheet: string;
  /** z. B. "B2:D5" (ohne Blattname) */
  address: string;
  startRow: number; // 1-basiert
  startCol: number; // 1-basiert
  values: CellValue[][];
  /** Nur wenn angefordert; Zellen ohne Formel enthalten den Wert */
  formulas?: CellValue[][];
}

export interface ExcelFormatOptions {
  numberFormat?: string;
  bold?: boolean;
  autofit?: boolean;
  /** Bereich als Excel-Tabelle formatieren */
  asTable?: boolean;
  tableName?: string;
  hasHeaders?: boolean;
}

export type ChartKind = 'column' | 'bar' | 'line' | 'pie' | 'area' | 'scatter';

export interface ExcelApi {
  sheets(): Promise<SheetInfo[]>;
  /** Ohne address: benutzter Bereich des Blatts. Ohne sheet: aktives Blatt. */
  read(opts: { sheet?: string; address?: string; formulas?: boolean }): Promise<RangeData | null>;
  /** Schreibt Werte oder Formeln (Strings, die mit "=" beginnen); ab der linken oberen Zelle von address */
  write(sheet: string | undefined, address: string, values: CellValue[][]): Promise<void>;
  addSheet(name: string): Promise<void>;
  format(sheet: string | undefined, address: string, opts: ExcelFormatOptions): Promise<void>;
  addChart(sheet: string | undefined, address: string, opts: { kind: ChartKind; title?: string }): Promise<void>;
  selection(): Promise<RangeData | null>;
}

// ───────────────────────── PowerPoint ─────────────────────────

export interface SlideInfo {
  /** 1-basiert */
  index: number;
  shapes: { name: string; text: string }[];
}

export interface PowerPointApi {
  slides(): Promise<SlideInfo[]>;
  addSlide(title: string, bullets: string[]): Promise<number>;
  replaceText(find: string, replacement: string, opts?: { all?: boolean; matchCase?: boolean }): Promise<number>;
}

// ───────────────────────── Outlook ─────────────────────────

export interface MailInfo {
  subject: string;
  from: string;
  to: string[];
  cc: string[];
  date: string;
  body: string;
  attachments: { name: string; size?: number; contentType?: string }[];
}

export interface MailApi {
  /** read = geöffnete E-Mail, compose = Entwurf wird verfasst */
  mode(): 'read' | 'compose';
  read(): Promise<MailInfo>;
  /** Öffnet das Antwortfenster mit vorbefülltem Text. Sendet NICHT. */
  displayReply(body: string, all: boolean): Promise<void>;
  /** Text im Verfassen-Modus: an der Cursorposition einfügen oder den gesamten Text ersetzen */
  insertText(text: string, mode: 'cursor' | 'replace'): Promise<void>;
  setSubject?(subject: string): Promise<void>;
}

// ───────────────────────── Gesamt ─────────────────────────

export interface OfficeHost {
  kind: HostKind;
  /** true, wenn kein echtes Office dahintersteckt (Demo-Modus) */
  demo: boolean;
  documentName(): Promise<string>;
  word?: WordApi;
  excel?: ExcelApi;
  powerpoint?: PowerPointApi;
  mail?: MailApi;
}

/** Fehlermeldung, wenn eine Funktion im Programm nicht verfügbar ist */
export class HostUnsupportedError extends Error {
  constructor(what: string) {
    super(`${what} wird von dieser Office-Version nicht unterstützt.`);
    this.name = 'HostUnsupportedError';
  }
}
