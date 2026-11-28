/**
 * Anhängen: Herkunft einer abgelegten Datei bestimmen (resolveDropped), Grenzen und Budget.
 * Rein funktional (kein Zugriff auf `app`), damit Vitest in Node es testen kann.
 * Das Blockformat liegt in ./attachment-format.ts.
 *
 * Herkunft: Eine abgelegte Datei gilt nur dann als Datei aus dem Ordner, wenn der Browser ein
 * Handle liefert und ein eingebundenes Ordner-Handle es per `resolve()` als Nachfahren erkennt.
 * Ein Vergleich über den Dateinamen findet nicht statt – eine fremde gleichnamige Datei wird Anhang.
 */
import type { Attachment } from './attachment-format';

export const ATTACH_LIMITS = {
  /** höchstens so viele Anhänge pro Nachricht */
  maxCount: 5,
  /** höchstens so groß je Datei */
  maxBytes: 25 * 1024 * 1024,
  /** höchstens so viele Zeichen je Anhang */
  maxChars: 60_000,
  /** Schätzung Zeichen je Token für das Budget (Hälfte des Kontextfensters) */
  charsPerToken: 3.5,
  /** Kontextfenster (Token), wenn das Modell keines meldet (0, NaN): vorsichtige Vorgabe statt alles wegzukürzen */
  fallbackContextTokens: 32_000,
} as const;

export type DropOrigin =
  | { kind: 'mention'; path: string }
  | { kind: 'attachment'; file: File }
  | { kind: 'rejected'; name: string; reason: string };

/** Ein abgelegter Eintrag; das Handle muss synchron im Drop-Ereignis angefordert worden sein */
export interface DroppedEntry {
  file: File | null;
  handle: Promise<FileSystemHandle | null> | null;
}

/** Eingebundener nativer Ordner: Name im MountFs und sein Handle (nur `resolve` wird gebraucht) */
export interface FolderRoot {
  name: string;
  handle: { resolve(possibleDescendant: FileSystemHandle): Promise<string[] | null> };
}

interface DropItemLike {
  kind: string;
  getAsFile(): File | null;
  getAsFileSystemHandle?: () => Promise<FileSystemHandle | null>;
}

/**
 * Synchron im Drop-Ereignis aufrufen: Nach dem ersten `await` sind DataTransfer-Einträge leer.
 * Holt für jeden Datei-Eintrag Handle (Chromium) und File, bevor irgendetwas abgewartet wird.
 */
export function captureDropped(dt: { items?: ArrayLike<DropItemLike> | null; files: ArrayLike<File> }): DroppedEntry[] {
  const items = dt.items ? Array.from(dt.items).filter((i) => i.kind === 'file') : [];
  if (!items.length) return Array.from(dt.files ?? []).map((file) => ({ file, handle: null }));
  return items.map((item) => {
    let handle: Promise<FileSystemHandle | null> | null = null;
    if (typeof item.getAsFileSystemHandle === 'function') {
      try {
        handle = Promise.resolve(item.getAsFileSystemHandle.call(item)).catch(() => null);
      } catch {
        handle = null;
      }
    }
    return { file: item.getAsFile(), handle };
  });
}

/**
 * Herkunft bestimmen: Treffer in einem eingebundenen Ordner → Erwähnung mit dem echten Pfad,
 * sonst Anhang (auch ohne Handle: Firefox, Dateiknopf, Einfügen, Upload- und Demo-Ordner).
 * `prefixed`: Das MountFs hat mehrere Ordner, Pfade beginnen mit dem Ordnernamen.
 */
export async function resolveDropped(entries: (DroppedEntry | File)[], roots: FolderRoot[], opts: { prefixed: boolean }): Promise<DropOrigin[]> {
  const out: DropOrigin[] = [];
  for (const raw of entries) {
    const entry: DroppedEntry = raw instanceof File ? { file: raw, handle: null } : raw;
    const handle = entry.handle ? await entry.handle.catch(() => null) : null;
    let path: string | null = null;
    if (handle) {
      for (const root of roots) {
        const parts = await root.handle.resolve(handle).catch(() => null);
        if (!parts || !parts.length) continue;
        path = [...(opts.prefixed ? [root.name] : []), ...parts].join('/') + (handle.kind === 'directory' ? '/' : '');
        break;
      }
    }
    if (path) out.push({ kind: 'mention', path });
    else if (handle?.kind === 'directory') {
      out.push({ kind: 'rejected', name: handle.name, reason: `„${handle.name}“ ist ein Ordner. Ordner lassen sich nicht anhängen; hänge einzelne Dateien an.` });
    } else if (entry.file) out.push({ kind: 'attachment', file: entry.file });
  }
  return out;
}

/** Fehlertext, wenn die Datei nicht angehängt werden kann; `count`: schon vorhandene Anhänge */
export function checkAttachable(file: Pick<File, 'name' | 'size'>, count: number): string | null {
  if (count >= ATTACH_LIMITS.maxCount) return `Höchstens ${ATTACH_LIMITS.maxCount} Anhänge pro Nachricht.`;
  if (file.size > ATTACH_LIMITS.maxBytes) return `„${file.name}“ ist zu groß (höchstens 25 MB).`;
  if (file.size === 0) return `„${file.name}“ ist leer.`;
  return null;
}

/**
 * Anhänge ins Budget bringen: je Anhang höchstens 60 000 Zeichen, zusammen höchstens die Hälfte
 * des Kontextfensters (Zeichen ÷ 3,5 = Token). Kurze Anhänge bleiben ganz, der Rest wird gerecht geteilt.
 * `cut`: Namen, die hier neu gekürzt wurden (vorher noch nicht als gekürzt markiert).
 */
export function budgetAttachments(list: Attachment[], contextWindow: number): { list: Attachment[]; cut: string[] } {
  const window = Number.isFinite(contextWindow) && contextWindow > 0 ? contextWindow : ATTACH_LIMITS.fallbackContextTokens;
  let remaining = Math.max(0, Math.floor((window * ATTACH_LIMITS.charsPerToken) / 2));
  const caps = new Array<number>(list.length);
  const order = list.map((a, i) => ({ i, len: Math.min(a.text.length, ATTACH_LIMITS.maxChars) })).sort((a, b) => a.len - b.len);
  order.forEach(({ i, len }, k) => {
    const share = Math.floor(remaining / (order.length - k));
    caps[i] = Math.min(len, share);
    remaining -= caps[i]!;
  });
  const cut: string[] = [];
  const out = list.map((a, i) => {
    if (a.text.length <= caps[i]!) return a;
    if (!a.truncated) cut.push(a.name);
    return { ...a, text: a.text.slice(0, caps[i]), truncated: true };
  });
  return { list: out, cut };
}

export type SendDecision = 'send' | 'wait' | 'warn-failed' | 'stale' | 'none';

/**
 * Was beim Senden (oder wenn ein wartendes Senden fällig wird) passiert.
 * `madeIn`: Sitzung, in der die Anhänge bzw. das wartende Senden entstanden sind (null: keine Anhänge).
 * Aus einer anderen Sitzung wird nie gesendet; fehlgeschlagene Anhänge werden nicht still weggelassen.
 */
export function decideSend(i: { text: string; images: number; ready: number; failed: number; pending: number; madeIn: string | null; session: string }): SendDecision {
  if (i.madeIn !== null && i.madeIn !== i.session) return 'stale';
  if (i.pending > 0) return 'wait';
  if (i.failed > 0) return 'warn-failed';
  if (!i.text.trim() && !i.images && !i.ready) return 'none';
  return 'send';
}

/**
 * Ist die Eingabe ein Slash-Befehl (`isSlash` prüft gegen die bekannten Befehle) oder eine #-Notiz?
 * Beides funktioniert nicht zusammen mit Anhängen oder Bildern (app.submit).
 */
export function commandKind(text: string, isSlash: (trimmed: string) => boolean): 'command' | 'note' | null {
  const t = text.trim();
  if (t.startsWith('/') && isSlash(t)) return 'command';
  if (/^#(?!#)\s*\S/.test(t)) return 'note';
  return null;
}

/** Warnung, wenn ein Befehl oder eine Notiz zusammen mit Anhang oder Bild gesendet werden soll */
export const COMMAND_WITH_ATTACHMENT_WARNING = 'Befehle und #-Notizen gehen nicht zusammen mit Anhängen oder Bildern. Entferne den Anhang oder schreib eine normale Nachricht.';

/** Hinweis nach dem Zurückspulen: der Text kommt zurück ins Eingabefeld, die Anhänge nicht */
export function reattachMessage(names: string[]): string | null {
  if (!names.length) return null;
  const list = names.map((n) => `„${n}“`).join(', ');
  return names.length === 1
    ? `Der Anhang ${list} ist nicht mehr dabei. Häng ihn erneut an, bevor du sendest.`
    : `Die Anhänge ${list} sind nicht mehr dabei. Häng sie erneut an, bevor du sendest.`;
}

/** Warnung, wenn ein Anhang sich nicht lesen ließ und trotzdem gesendet werden soll */
export const FAILED_ATTACHMENT_WARNING = 'Ein Anhang ließ sich nicht lesen. Entferne ihn, dann kann ich senden.';

/** „Angebot.pdf angehängt (12 Seiten).“ */
export function attachedMessage(name: string, r: { pages?: number }): string {
  return r.pages ? `${name} angehängt (${r.pages} ${r.pages === 1 ? 'Seite' : 'Seiten'}).` : `${name} angehängt.`;
}

/** „Angebot.pdf ist lang, ich lese nur den Anfang.“ */
export function truncatedMessage(name: string): string {
  return `${name} ist lang, ich lese nur den Anfang.`;
}

/** Hinweis am Kärtchen */
export const ATTACHMENT_HINT = 'Nur zum Lesen. Zum Bearbeiten lege die Datei in deinen Ordner.';

/** Anzeigename der Dokumentart */
export function kindLabel(kind?: string): string {
  switch (kind) {
    case 'pdf':
      return 'PDF';
    case 'docx':
      return 'Word';
    case 'xlsx':
      return 'Excel';
    case 'pptx':
      return 'PowerPoint';
    case 'odf':
      return 'OpenDocument';
    case 'legacy-office':
      return 'Office';
    case 'email':
      return 'E-Mail';
    case 'image':
      return 'Bild';
    case 'text':
      return 'Text';
    case undefined:
    case '':
      return '';
    default:
      return kind.toUpperCase();
  }
}
