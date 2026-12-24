/**
 * Dateien in Wissenssammlungen: gelesenes Dokument in Einträge aufteilen. Rein funktional, in Node testbar.
 * Kurze Einträge sind Absicht: Die Suche trifft genauer, und der Agent kann einen Eintrag am Stück lesen.
 */
export const KNOWLEDGE_FILE_LIMITS = {
  /** höchstens so groß je Datei */
  maxBytes: 50 * 1024 * 1024,
  /** höchstens so viel Text je Datei; darüber lehnt die App ab, statt still zu kürzen */
  maxChars: 4_000_000,
  /** Zielgröße eines Eintrags */
  partChars: 24_000,
  /** höchstens so viele Seiten je Datei durch die Texterkennung schicken */
  maxOcrPages: 500,
  /** höchstens so viele Zeilen je Tabellenblatt */
  maxRows: 20_000,
} as const;

export interface ReadDocument {
  kind: string;
  /** Bezeichnung der nummerierten Abschnitte; fehlt bei fortlaufendem Text */
  unit?: 'Seite' | 'Folie';
  sections: { page?: number; text: string }[];
  /** Kopfzeile, die jeder Teil braucht, um verständlich zu bleiben (CSV) */
  head?: string;
  /** Zeilen unverändert zeigen, kein Markdown (CSV, JSON, Protokolle) */
  verbatim?: boolean;
  /** Was der Nutzer wissen sollte, z. B. Seiten ohne Text */
  notes: string[];
}

export interface FilePart {
  title: string;
  content: string;
}

/** macOS liefert Umlaute in Dateinamen zerlegt; ohne Angleichen gälte dieselbe Datei als neue */
export const fileKey = (name: string): string => name.normalize('NFC').trim();

/** „Handbuch_Lager.pdf“ → „Handbuch Lager“ */
export function titleOf(name: string): string {
  const base = fileKey(name).replace(/\.[^.\s]{1,8}$/, '').replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();
  return (base || fileKey(name)).slice(0, 160).trim();
}

const SEPARATOR = /^\|(\s*:?-+:?\s*\|)+\s*$/;

/** Kopf einer Markdown-Tabelle; bei Tabellenblättern gehört die erste Zeile dazu, dort stehen meist die Spaltennamen */
function tableHead(lines: string[], at: number): string[] {
  const head = [lines[at - 1]!, lines[at]!];
  if (/^\|\s*Zeile\s*\|/.test(head[0]!) && lines[at + 1]?.startsWith('|')) head.push(lines[at + 1]!);
  return head;
}

/** Text in Stücke bis `max` Zeichen teilen: vor Überschriften, sonst an Absätzen, Zeilen, Wörtern. Tabellen bekommen ihren Kopf wieder. */
export function splitText(text: string, max: number, header?: string): string[] {
  if (text.length <= max) return [text];
  // Ein sehr breiter Kopf darf nicht das halbe Stück füllen
  const head = header && header.length <= max / 4 ? header : undefined;
  const out: string[] = [];
  let cur: string[] = head ? [head] : [];
  let size = head ? head.length + 1 : 0;
  /** So viele Zeilen am Anfang des Stücks sind nur wiederholt */
  let repeated = cur.length;
  let table: string[] | null = null;
  const lines = (head && text.startsWith(head) ? text.slice(head.length).replace(/^\n/, '') : text).split('\n');

  const flush = (carry: string[]) => {
    if (cur.length > repeated && cur.slice(repeated).some((l) => l.trim())) out.push(cur.join('\n').trim());
    const keep = carry.join('\n').length <= max / 4 ? carry : [];
    cur = [...keep];
    repeated = keep.length;
    size = keep.reduce((n, l) => n + l.length + 1, 0);
  };
  const add = (line: string) => {
    cur.push(line);
    size += line.length + 1;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const inTable = line.startsWith('|');
    if (!inTable) table = null;
    else if (i > 0 && SEPARATOR.test(line) && lines[i - 1]!.startsWith('|')) table = tableHead(lines, i);
    const carry = head ? [head] : inTable && table ? table : [];

    // Ab zwei Dritteln lieber an einer Überschrift oder einem Absatz trennen als mitten im Text
    const good = /^#{1,6}\s/.test(line) || (!inTable && !line.trim() && size > max * 0.85);
    if (size > max * 0.66 && good) flush(head ? [head] : []);
    if (size + line.length + 1 > max && cur.length > repeated) flush(carry);

    let rest = line;
    while (size + rest.length + 1 > max) {
      const room = Math.max(1, max - size - 1);
      const space = rest.lastIndexOf(' ', room);
      const cut = space > room / 2 ? space : room;
      add(rest.slice(0, cut));
      rest = rest.slice(cut).trimStart();
      flush(head ? [head] : []);
    }
    add(rest);
  }
  flush([]);
  return out;
}

/** Als Codeblock; der Zaun ist länger als jeder, der im Text vorkommt */
function fenced(text: string): string {
  const fence = '`'.repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));
  return `${fence}\n${text}\n${fence}`;
}

interface Part {
  content: string;
  from?: number;
  to?: number;
}

function parts(doc: ReadDocument, max: number): Part[] {
  if (!doc.unit) return doc.sections.flatMap((s) => splitText(s.text.trim(), max, doc.head).map((content) => ({ content: doc.verbatim && content ? fenced(content) : content })));
  const out: Part[] = [];
  let cur: Part | null = null;
  for (const s of doc.sections) {
    const text = s.text.trim();
    if (!text) continue;
    const mark = `**${doc.unit} ${s.page}**\n\n`;
    if (cur && cur.content.length + mark.length + text.length + 2 <= max) {
      cur.content += `\n\n${mark}${text}`;
      cur.to = s.page;
      continue;
    }
    for (const piece of splitText(text, max - mark.length)) out.push((cur = { content: mark + piece, from: s.page, to: s.page }));
  }
  return out;
}

/** Dokument in Einträge aufteilen; mehrere Teile tragen Seiten oder Nummer im Titel */
export function splitDocument(name: string, doc: ReadDocument, max: number = KNOWLEDGE_FILE_LIMITS.partChars): FilePart[] {
  const title = titleOf(name);
  const list = parts(doc, max).filter((p) => p.content.trim());
  if (list.length <= 1) return list.map((p) => ({ title, content: p.content }));
  const label = (p: Part) => `${doc.unit} ${p.from === p.to ? p.from : `${p.from}–${p.to}`}`;
  // Verteilt sich eine Seite auf mehrere Teile, wären die Titel sonst gleich
  const byPage = !!doc.unit && new Set(list.map(label)).size === list.length;
  return list.map((p, i) => ({ title: `${title} (${byPage ? label(p) : `Teil ${i + 1} von ${list.length}`})`, content: p.content }));
}
