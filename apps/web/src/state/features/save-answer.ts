/**
 * Antwort als Word/PDF speichern und drucken: Dateiname, Zitat-Umwandlung, Speichern.
 * Ohne Zugriff auf den AppController – was die Umgebung braucht, kommt über Parameter (SaveMenu.tsx).
 */
import { parseCitations, type SourceRef } from '@bh/agent-core';
import { numberSources, sourceKey } from '../sources';

export type SaveFormat = 'docx' | 'pdf';

const TYPES: Record<SaveFormat, { mime: string; description: string }> = {
  docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', description: 'Word-Dokument' },
  pdf: { mime: 'application/pdf', description: 'PDF-Dokument' },
};

// ───────────────────────── Markdown ─────────────────────────

/** Zerlegt in Fließtext und umzäunte Codeblöcke; `open` ist der Zaun eines nicht geschlossenen Blocks. */
function splitFences(markdown: string): { parts: { code: boolean; text: string }[]; open?: string } {
  const parts: { code: boolean; text: string }[] = [];
  let fence: string | undefined;
  let buf = '';
  const flush = (code: boolean) => {
    if (buf) parts.push({ code, text: buf });
    buf = '';
  };
  for (const line of markdown.split(/(?<=\n)/)) {
    if (fence) {
      buf += line;
      const end = /^[ \t]*(`{3,}|~{3,})[ \t]*\r?\n?$/.exec(line)?.[1];
      if (end && end[0] === fence[0] && end.length >= fence.length) {
        flush(true);
        fence = undefined;
      }
      continue;
    }
    const start = /^[ \t]*(`{3,}(?=[^`]*$)|~{3,})/.exec(line.trimEnd())?.[1];
    if (start) {
      flush(false);
      fence = start;
    }
    buf += line;
  }
  flush(fence !== undefined);
  return { parts, open: fence };
}

/** Inline-Code (Gruppe 1) oder Zitat `[[…]]` – was zuerst beginnt, gewinnt */
const CODE_OR_CITATION = /(?<!`)(`+)(?!`)(?:(?!\n[ \t]*\n)[\s\S])+?(?<!`)\1(?!`)|\[\[[^\]\n]{1,300}\]\]/g;

const escapeMarkdown = (s: string) => s.replace(/\s+/g, ' ').replace(/[\\`*_[\]]/g, '\\$&');

function sourceLine(s: SourceRef): string {
  if (s.kind === 'web' && /^https?:\/\//.test(s.ref)) {
    const named = s.label && s.label !== s.ref && s.label !== s.ref.replace(/^https?:\/\//, '');
    return escapeMarkdown(named ? `${s.label} – ${s.ref}` : s.ref);
  }
  return escapeMarkdown(`${s.label}${s.locator && !s.label.includes(s.locator) ? ` · ${s.locator}` : ''}`);
}

/**
 * Antworttext für das Dokument: Zitate werden zu „[1]“, darunter die Liste „Quellen“.
 * Nummern wie am Bildschirm (`numberSources`); doppelte Klammern in Code bleiben stehen.
 * `fromTools` sind die Quellen aus den Werkzeugaufrufen des Zugs.
 */
export function answerMarkdown(markdown: string, fromTools: SourceRef[]): string {
  const { parts, open } = splitFences(markdown);
  const citable = parts
    .filter((p) => !p.code)
    .map((p) => p.text.replace(CODE_OR_CITATION, (m) => (m.startsWith('`') ? ' ' : m)))
    .join('\n');
  const sources = numberSources(fromTools, citable);
  if (!sources.length) return markdown;
  const numbers = new Map(sources.map((s, i) => [sourceKey(s), i + 1]));
  const body = parts
    .map((p) =>
      p.code
        ? p.text
        : p.text.replace(CODE_OR_CITATION, (m) => {
            const cited = m.startsWith('`') ? undefined : parseCitations(m)[0];
            return cited ? `[${numbers.get(sourceKey(cited.source))}]` : m;
          }),
    )
    .join('')
    .trimEnd();
  const list = sources.map((s, i) => `${i + 1}. ${sourceLine(s)}`).join('\n');
  return `${body}${open ? `\n${open}` : ''}\n\n## Quellen\n\n${list}\n`;
}

// ───────────────────────── Dateiname ─────────────────────────

function firstHeading(markdown: string): string | undefined {
  for (const part of splitFences(markdown).parts) {
    if (part.code) continue;
    for (const m of part.text.matchAll(/^ {0,3}#{1,6}[ \t]+(.+)$/gm)) {
      const text = m[1]!
        .trim()
        .replace(/[ \t]+#+$/, '')
        .replace(/\[\[[^\]\n]*\]\]/g, '')
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/[*`]|~~/g, '')
        .replace(/(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, '')
        .trim();
      if (text) return text;
    }
  }
  return undefined;
}

function cleanName(name: string): string {
  const flat = name
    .replace(/\s+/g, ' ')
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/ {2,}/g, ' ')
    .replace(/^[. ]+/, '');
  const short = [...flat].slice(0, 80).join('').replace(/[. ]+$/, '');
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(short) ? `_${short}` : short;
}

const baseName = (markdown: string, sessionTitle: string) => cleanName(firstHeading(markdown) ?? '') || cleanName(sessionTitle) || 'Antwort';

/** Dateiname aus der ersten Überschrift oder dem Sitzungstitel */
export function answerFileName(markdown: string, sessionTitle: string, format: SaveFormat): string {
  return `${baseName(markdown, sessionTitle)}.${format}`;
}

// ───────────────────────── Speichern ─────────────────────────

interface Writable {
  write(data: ArrayBuffer): Promise<void>;
  close(): Promise<void>;
  abort?(): Promise<void>;
}

export type SavePicker = (options: {
  suggestedName: string;
  types: { description: string; accept: Record<string, string[]> }[];
}) => Promise<{ name: string; createWritable(): Promise<Writable> }>;

export interface SaveDeps {
  render(arg: { format: SaveFormat; markdown: string; title?: string }): Promise<ArrayBuffer>;
  toast(text: string, tone?: 'error'): void;
  /** `showSaveFilePicker`, wo der Browser es kennt */
  picker?: SavePicker;
  download(name: string, blob: Blob): void;
}

/**
 * Erst den Ort wählen lassen (der Dialog braucht den frischen Klick), dann erzeugen und schreiben;
 * ohne Auswahl-Dialog wird heruntergeladen. Abbruch im Dialog ist kein Fehler.
 */
export async function saveAnswer(format: SaveFormat, markdown: string, sessionTitle: string, deps: SaveDeps): Promise<void> {
  const base = baseName(markdown, sessionTitle);
  let name = `${base}.${format}`;
  const { mime, description } = TYPES[format];
  try {
    let handle: Awaited<ReturnType<SavePicker>> | undefined;
    if (deps.picker) {
      try {
        handle = await deps.picker({ suggestedName: name, types: [{ description, accept: { [mime]: [`.${format}`] } }] });
      } catch (e) {
        if ((e as Error | undefined)?.name === 'AbortError') return;
        // Dialog nicht erlaubt (z. B. eingebettete Seite): herunterladen
      }
    }
    // Word setzt den Titel sichtbar vor den Text, deshalb bekommt ihn nur das PDF (als Eigenschaft der Datei).
    const bytes = await deps.render({ format, markdown, title: format === 'pdf' ? base : undefined });
    if (handle) {
      const writable = await handle.createWritable();
      try {
        await writable.write(bytes);
        await writable.close();
      } catch (e) {
        await writable.abort?.().catch(() => undefined);
        throw e;
      }
      name = handle.name;
    } else {
      deps.download(name, new Blob([bytes], { type: mime }));
    }
    deps.toast(`Als ‚${name}‘ gespeichert.`);
  } catch (e) {
    deps.toast(`Speichern hat nicht geklappt: ${e instanceof Error ? e.message : String(e)}`, 'error');
  }
}

// ───────────────────────── Drucken ─────────────────────────

interface PrintTarget {
  classList: { add(name: string): void; remove(name: string): void };
}
interface PrintRoot {
  dataset: Record<string, string | undefined>;
}
interface PrintWindow {
  print(): void;
  addEventListener(type: 'afterprint', listener: () => void): void;
  removeEventListener(type: 'afterprint', listener: () => void): void;
}

/** Nur diese Antwort drucken: Marken setzen (Stile in feature-druck.css), bei `afterprint` wieder entfernen. */
export function printAnswer(el: PrintTarget, root: PrintRoot, win: PrintWindow): void {
  const done = () => {
    el.classList.remove('is-printing');
    delete root.dataset.print;
    win.removeEventListener('afterprint', done);
  };
  el.classList.add('is-printing');
  root.dataset.print = 'antwort';
  win.addEventListener('afterprint', done);
  try {
    win.print();
  } catch (e) {
    done();
    throw e;
  }
}
