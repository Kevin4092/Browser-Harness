/**
 * Vertrag für den Browser auf dem Server: Zustände und Eingaben zwischen Oberfläche und Gateway sowie das
 * Format des Bild- und Zustandsstroms. Ein Rahmen ist [1 Byte Art][4 Byte Länge, big-endian][Inhalt].
 */

export interface BrowserTab {
  id: string;
  title: string;
  url: string;
  loading: boolean;
  /** für den Agenten freigegeben */
  shared: boolean;
  /** Anmeldefeld sichtbar: der Agent ist für diesen Tab pausiert */
  paused?: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  /** Host, den der Browser nicht öffnen darf */
  blocked?: string;
}

export interface BrowserDialog {
  type: 'alert' | 'confirm' | 'prompt' | 'beforeunload';
  message: string;
  defaultPrompt?: string;
}

export interface BrowserPointer {
  action: 'click' | 'type' | 'select' | 'key' | 'scroll';
  tab: string;
  x: number;
  y: number;
  /** Rahmen um das Element, in Bildpunkten der Seite */
  box?: { x: number; y: number; width: number; height: number };
}

export interface BrowserDownloadInfo {
  id: string;
  filename: string;
  size: number;
  mime: string;
}

export interface BrowserFileChooser {
  tab: string;
  multiple: boolean;
}

export interface BrowserTransferFile {
  name: string;
  type: string;
  /** Dateiinhalt als Base64 */
  data: string;
}

export type BrowserEvent =
  | { type: 'state'; tabs: BrowserTab[]; active: string | null; dialog: BrowserDialog | null; agentBusy: boolean; viewport: { width: number; height: number } }
  | { type: 'cursor'; cursor: string }
  | { type: 'hint'; text: string }
  /** Eine Datei wurde im Browser heruntergeladen und liegt zum Abholen bereit */
  | ({ type: 'download' } & BrowserDownloadInfo)
  /** Die Seite hat eine Dateiauswahl geöffnet */
  | ({ type: 'fileChooser' } & BrowserFileChooser)
  /** Wohin der Agent gerade zeigt; die Oberfläche zeichnet Zeiger und Rahmen, die Seite selbst bekommt davon nichts mit */
  | ({ type: 'pointer' } & BrowserPointer)
  /** Sitzung beendet bzw. Stream von anderem Fenster übernommen */
  | { type: 'end'; reason: 'closed' | 'idle' | 'taken' | 'crashed' | 'shutdown'; message: string };

export type BrowserInput =
  | { type: 'mouse'; action: 'move' | 'down' | 'up'; x: number; y: number; button?: 'none' | 'left' | 'middle' | 'right'; buttons?: number; clickCount?: number; modifiers?: number }
  | { type: 'wheel'; x: number; y: number; dx: number; dy: number; modifiers?: number }
  | { type: 'key'; action: 'down' | 'up'; key: string; code?: string; keyCode?: number; text?: string; modifiers?: number }
  | { type: 'text'; text: string }
  | { type: 'paste'; text: string; html?: string }
  | { type: 'copy'; cut?: boolean }
  | { type: 'navigate'; url: string }
  | { type: 'back' }
  | { type: 'forward' }
  | { type: 'reload' }
  | { type: 'stop' }
  | { type: 'newTab' }
  | { type: 'closeTab'; tab: string }
  /** Alle Tabs; Anmeldungen bleiben, ebenso Seiten, die vor ungespeicherten Eingaben warnen */
  | { type: 'closeTabs' }
  | { type: 'activate'; tab: string }
  | { type: 'share'; tab: string; shared: boolean }
  | { type: 'resize'; width: number; height: number }
  | { type: 'dialog'; accept: boolean; text?: string };

export interface BrowserInputResult {
  /** Antwort auf "copy" */
  clipboard?: { text: string; html: string };
  /** Antwort auf "closeTabs": so viele blieben wegen ungespeicherter Eingaben offen */
  kept?: number;
}

// ───────────── Werkzeuge des Agenten ─────────────

export interface BrowserReadRequest {
  tab?: string;
  what?: 'text' | 'elements' | 'both' | 'image';
  search?: string;
  offset?: number;
}

export type BrowserAction = 'click' | 'type' | 'select' | 'key' | 'scroll' | 'wait';

export interface BrowserActRequest {
  action: BrowserAction;
  ref?: string;
  text?: string;
  tab?: string;
}

export interface BrowserWriteRequest {
  ref: string;
  markdown: string;
  mode: 'replace' | 'append' | 'cursor';
  tab?: string;
}

export interface BrowserOpenRequest {
  url: string;
  newTab?: boolean;
}

/** Mehrere Felder eines Formulars auf einmal; value ist Text, Eintrag, Datum oder ja/nein */
export interface BrowserFillRequest {
  fields: { ref: string; value: string }[];
  tab?: string;
}

/** Tabelle der Seite vollständig holen; next ist Kennung oder Beschriftung des Knopfs zum Weiterblättern */
export interface BrowserCollectRequest {
  next?: string;
  /** Nummer der Tabelle ab 1, sonst die größte */
  table?: number;
  /** Ein Verweis auf eine Unterseite als Muster: Alle gleichartigen werden besucht und ihre Angaben zu Spalten */
  details?: string;
  /** Welche Angaben der Unterseiten; ohne: alle gefundenen */
  fields?: string[];
  tab?: string;
}

export interface BrowserDownloadRequest {
  /** Kennung eines Links oder Knopfs, der den Download auslöst */
  ref?: string;
  /** Direkte Adresse (statt Klick) */
  url?: string;
  tab?: string;
}

export interface BrowserUploadRequest {
  ref: string;
  files: BrowserTransferFile[];
  tab?: string;
}

/** Was vor der Ausführung geprüft wird: Seite und Element in Klartext, ggf. eine Pflicht-Rückfrage */
export type BrowserCheckRequest =
  | ({ kind: 'act' } & BrowserActRequest)
  | ({ kind: 'write' } & BrowserWriteRequest)
  | ({ kind: 'open' } & BrowserOpenRequest)
  | ({ kind: 'fill' } & BrowserFillRequest)
  | ({ kind: 'download' } & BrowserDownloadRequest)
  | { kind: 'upload'; ref: string; fileNames: string[]; tab?: string };

export interface BrowserCheck {
  page: string;
  element: string;
  /** Die Aktion braucht immer die Zustimmung des Nutzers; ticket gehört zur anschließenden Ausführung */
  confirm?: { ticket: string; reason: string };
  /** so nicht ausführbar; Text sagt, was zu tun ist */
  error?: string;
}

export interface BrowserTable {
  title: string;
  /** Sprache der Seite, entscheidet über 1.234 und 1,234 */
  lang: string;
  head: string[];
  rows: string[][];
  pages: number;
  /** Besuchte Unterseiten */
  details?: number;
}

export interface BrowserReply {
  content: string;
  /** Bilder der Seite als Data-URL */
  images?: string[];
  table?: BrowserTable;
  /** Heruntergeladene Datei (Base64), wird vom Host in den Arbeitsordner geschrieben */
  download?: { filename: string; mime: string; data: string; size: number };
  isError?: boolean;
}

// ───────────── Rahmenformat ─────────────

export const FRAME_STATE = 0;
export const FRAME_IMAGE = 1;
export const FRAME_PING = 2;
const MAX_FRAME = 16 * 1024 * 1024;

export function encodeFrame(kind: number, payload: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(5 + payload.length);
  out[0] = kind;
  new DataView(out.buffer).setUint32(1, payload.length);
  out.set(payload, 5);
  return out;
}

export const encodeEvent = (e: BrowserEvent): Uint8Array<ArrayBuffer> => encodeFrame(FRAME_STATE, new TextEncoder().encode(JSON.stringify(e)));

/** Setzt Rahmen aus beliebig zerteilten Stücken eines Stroms zusammen */
export class FrameDecoder {
  private rest: Uint8Array = new Uint8Array(0);

  push(chunk: Uint8Array): { kind: number; payload: Uint8Array<ArrayBuffer> }[] {
    let buf = chunk;
    if (this.rest.length) {
      buf = new Uint8Array(this.rest.length + chunk.length);
      buf.set(this.rest);
      buf.set(chunk, this.rest.length);
    }
    const out: { kind: number; payload: Uint8Array<ArrayBuffer> }[] = [];
    let at = 0;
    while (buf.length - at >= 5) {
      const length = new DataView(buf.buffer, buf.byteOffset + at + 1, 4).getUint32(0);
      if (length > MAX_FRAME) throw new Error('Ungültiger Rahmen im Browser-Strom.');
      if (buf.length - at - 5 < length) break;
      out.push({ kind: buf[at]!, payload: new Uint8Array(buf.subarray(at + 5, at + 5 + length)) });
      at += 5 + length;
    }
    this.rest = buf.slice(at);
    return out;
  }
}
