import type { JsonSchema } from '@bh/model-client';
import type { DocumentKind, ExtractedDocument, ExtractOptions, ToolContext } from '@bh/agent-core';
import { basename, dirname, extname, glob, joinPath, normalizePath } from '@bh/fs';

export const TEXT_EXTENSIONS = new Set([
  'txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'jsonl', 'xml', 'html', 'htm', 'css', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx',
  'py', 'java', 'c', 'h', 'cpp', 'hpp', 'cs', 'go', 'rs', 'rb', 'php', 'sh', 'bat', 'ps1', 'sql', 'yaml', 'yml', 'toml', 'ini',
  'cfg', 'conf', 'log', 'tex', 'rtf', 'svg', 'vue', 'svelte', 'kt', 'swift', 'r', 'm', 'pl', 'lua', 'properties', 'env', 'gitignore',
]);
export const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'tif', 'tiff', 'heic']);
export const DOCUMENT_KINDS = new Set<DocumentKind>(['pdf', 'docx', 'xlsx', 'pptx', 'email', 'odf', 'legacy-office']);

/** Art einer Datei — über den Dokumentdienst, sonst anhand der Endung/Bytes */
export function detectKind(ctx: ToolContext, path: string, head?: Uint8Array): DocumentKind {
  const d = ctx.services.documents;
  if (d) return d.detect(path, head);
  const ext = extname(path);
  if (TEXT_EXTENSIONS.has(ext)) return 'text';
  if (IMAGE_EXTENSIONS.has(ext)) return 'image';
  if (ext === 'pdf') return 'pdf';
  if (head && !head.subarray(0, 8000).includes(0)) return 'text';
  return 'binary';
}

/** Extrahiert Text aus Dokumenten mit Cache (Pfad + Größe + Änderungszeit). */
export async function loadDocument(ctx: ToolContext, path: string, options: ExtractOptions = {}): Promise<ExtractedDocument> {
  const p = normalizePath(path);
  const docs = ctx.services.documents;
  if (!docs) throw new Error('Dokumentformate werden in dieser Umgebung nicht unterstützt.');
  const st = await ctx.fs.stat(p);
  if (!st) throw new Error(await notFoundMessage(ctx, p, 'Nutze Glob oder List, um den richtigen Pfad zu finden.'));
  // v2: mit Word-Kommentaren und Hinweis auf E-Rechnungen; ältere Cache-Einträge kennen beides nicht
  const key = `v2|${p}|${st.size}|${st.mtime}|${JSON.stringify(options)}`;
  const cached = await ctx.services.textCache?.get(key);
  if (cached) return cached;
  const bytes = await ctx.fs.readFile(p);
  const doc = await docs.extract(bytes, p, options);
  await ctx.services.textCache?.set(key, doc);
  return doc;
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace('.', ',')} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2).replace('.', ',')} GB`;
}

export function formatDate(ms: number): string {
  if (!ms) return '';
  return new Date(ms).toLocaleString('de-DE', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

/** Nummerierte Zeilen im Stil von `cat -n` */
export function numberLines(lines: string[], start: number, maxLineLength = 2000): string {
  const width = String(start + lines.length).length;
  return lines
    .map((l, i) => {
      const line = l.length > maxLineLength ? l.slice(0, maxLineLength) + '…(Zeile gekürzt)' : l;
      return `${String(start + i).padStart(Math.max(6, width))}\t${line}`;
    })
    .join('\n');
}

export function bytesToBase64(bytes: Uint8Array): string {
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) s += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(s);
}

export function base64ToBytes(b64: string): Uint8Array {
  const s = atob(b64.replace(/^data:[^,]+,/, ''));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export function mimeForImage(path: string): string {
  const ext = extname(path);
  return ext === 'jpg' ? 'image/jpeg' : ext === 'tif' ? 'image/tiff' : `image/${ext || 'png'}`;
}

// ───────────── Textkodierung erhalten ─────────────

export interface TextEncodingInfo {
  encoding: 'utf-8' | 'utf-8-bom' | 'utf-16le' | 'windows-1252';
  lineEnding: '\n' | '\r\n';
}

export function decodeWithInfo(bytes: Uint8Array): { text: string; info: TextEncodingInfo } {
  let text: string;
  let encoding: TextEncodingInfo['encoding'];
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    text = new TextDecoder('utf-8').decode(bytes.subarray(3));
    encoding = 'utf-8-bom';
  } else if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    text = new TextDecoder('utf-16le').decode(bytes.subarray(2));
    encoding = 'utf-16le';
  } else {
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      encoding = 'utf-8';
    } catch {
      text = new TextDecoder('windows-1252').decode(bytes);
      encoding = 'windows-1252';
    }
  }
  const lineEnding = text.includes('\r\n') ? '\r\n' : '\n';
  return { text, info: { encoding, lineEnding } };
}

const CP1252_EXTRA: Record<number, number> = {
  0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87, 0x02c6: 0x88, 0x2030: 0x89,
  0x0160: 0x8a, 0x2039: 0x8b, 0x0152: 0x8c, 0x017d: 0x8e, 0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95,
  0x2013: 0x96, 0x2014: 0x97, 0x02dc: 0x98, 0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b, 0x0153: 0x9c, 0x017e: 0x9e, 0x0178: 0x9f,
};

export function encodeWithInfo(text: string, info: TextEncodingInfo): Uint8Array {
  if (info.encoding === 'windows-1252') {
    const out = new Uint8Array(text.length);
    let n = 0;
    for (const ch of text) {
      const c = ch.codePointAt(0)!;
      out[n++] = c < 0x80 || (c >= 0xa0 && c <= 0xff) ? c : (CP1252_EXTRA[c] ?? 0x3f);
    }
    return out.subarray(0, n);
  }
  if (info.encoding === 'utf-16le') {
    const out = new Uint8Array(2 + text.length * 2);
    out[0] = 0xff;
    out[1] = 0xfe;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      out[2 + i * 2] = c & 0xff;
      out[3 + i * 2] = c >> 8;
    }
    return out;
  }
  const body = new TextEncoder().encode(text);
  if (info.encoding === 'utf-8-bom') {
    const out = new Uint8Array(body.length + 3);
    out.set([0xef, 0xbb, 0xbf]);
    out.set(body, 3);
    return out;
  }
  return body;
}

/** Zeilenenden des Modells (\n) an die Datei anpassen */
export function adaptLineEndings(s: string, info: TextEncodingInfo): string {
  const lf = s.replace(/\r\n/g, '\n');
  return info.lineEnding === '\r\n' ? lf.replace(/\n/g, '\r\n') : lf;
}

/** Seitenbereich "3-5" oder "4" → [3,5] */
export function parsePageRange(s: string | undefined): [number, number] | undefined {
  if (!s) return undefined;
  const m = /^\s*(\d+)\s*(?:[-–]\s*(\d+))?\s*$/.exec(String(s));
  if (!m) return undefined;
  const a = Number(m[1]);
  const b = m[2] ? Number(m[2]) : a;
  return [Math.min(a, b), Math.max(a, b)];
}

/** "3", "1-6" oder "2, 4-5" → einzelne Nummern; undefined = nicht lesbar */
export function parsePageList(s: string, max = 100): number[] | undefined {
  const out = new Set<number>();
  for (const part of s.split(/[,;\s]+(?![-–])/).filter((x) => x && !/^(und|,)$/.test(x))) {
    const r = parsePageRange(part);
    if (!r) return undefined;
    for (let n = r[0]; n <= r[1] && out.size < max; n++) out.add(n);
  }
  return out.size ? [...out].sort((a, b) => a - b) : undefined;
}

/** Freier Dateiname: "a.pdf", sonst "a (2).pdf" …; taken = in diesem Lauf schon vergebene Namen */
export async function freePath(ctx: ToolContext, path: string, taken = new Set<string>()): Promise<string> {
  const p = normalizePath(path);
  const name = p.slice(p.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  for (let i = 1; ; i++) {
    const candidate = i === 1 ? p : joinPath(dirname(p), `${stem} (${i})${ext}`);
    if (taken.has(candidate.toLowerCase()) || (await ctx.fs.stat(candidate))) continue;
    taken.add(candidate.toLowerCase());
    return candidate;
  }
}

export interface FileSelection {
  paths?: string[];
  pattern?: string;
  folder?: string;
}

/** Dateien aus paths oder Glob-Muster, nach Namen sortiert und ohne Doppelte; wirft, wenn nichts passt */
export async function selectFiles(ctx: ToolContext, i: FileSelection, max: number): Promise<string[]> {
  const out = new Set<string>();
  for (const raw of i.paths ?? []) {
    const p = normalizePath(String(raw));
    if ((await ctx.fs.stat(p))?.kind !== 'file') throw new Error(await notFoundMessage(ctx, p, 'Nutze Glob oder List, um den richtigen Pfad zu finden.'));
    out.add(p);
  }
  if (i.pattern) {
    const found = await glob(ctx.fs, i.pattern, { path: i.folder, signal: ctx.signal });
    // Sperrdateien von Office (~$Name.docx) sind keine Dokumente
    for (const p of found.map((f) => f.path).filter((f) => !basename(f).startsWith('~$')).sort((a, b) => a.localeCompare(b, 'de', { numeric: true }))) out.add(p);
  }
  if (!out.size) throw new Error(i.pattern ? `Keine Dateien gefunden für "${i.pattern}"${i.folder ? ` in ${i.folder}` : ''}.` : 'Gib paths oder pattern an.');
  if (out.size > max) throw new Error(`Das sind ${out.size} Dateien (höchstens ${max} auf einmal). Grenze die Auswahl mit folder oder pattern ein.`);
  return [...out];
}

/** Pfade einer Auswahl für die Berechtigungsprüfung */
export const selectionPaths = (i: FileSelection): string[] => [...(i.paths ?? []).map(String), ...(i.pattern ? [i.folder ?? ''] : [])];

/** Tag als Excel-Datum mit deutschem Format */
export function excelDate(iso: string): { v: number; z: string } {
  return { v: Date.parse(`${iso.slice(0, 10)}T00:00:00Z`) / 86_400_000 + 25_569, z: 'dd.mm.yyyy' };
}

/** 2026-12-24 → 24.12.2026 */
export const germanDate = (iso: string): string => iso.replace(/(\d{4})-(\d{2})-(\d{2})/g, '$3.$2.$1');

/** Kurze Aufzählung mit „… und n weitere“ */
export function shortList(items: string[], max = 10): string {
  return items.slice(0, max).map((i) => `- ${i}`).join('\n') + (items.length > max ? `\n- … und ${items.length - max} weitere` : '');
}

/** Falsch geschriebene Felder nicht still übergehen: erstes Feld, das das Schema nicht kennt, als Fehlertext */
export function unknownField(value: unknown, schema: JsonSchema | undefined, at = ''): string | null {
  if (!schema || !value || typeof value !== 'object') return null;
  if (Array.isArray(value)) return value.reduce<string | null>((e, v, i) => e ?? unknownField(v, schema.items, `${at}[${i}]`), null);
  const known = schema.properties;
  if (!known) return null;
  for (const [key, v] of Object.entries(value)) {
    if (v === undefined || v === null || v === '') continue;
    const name = at ? `${at}.${key}` : key;
    if (!(key in known)) return `Das Feld „${name}“ gibt es nicht. Möglich: ${Object.keys(known).join(', ')}.`;
    const inner = unknownField(v, known[key], name);
    if (inner) return inner;
  }
  return null;
}

/** Normalisiert Dateinamen für unscharfe Suche (Kleinschreibung, Umlaute, Trennzeichen) */
function foldPathPart(s: string): string {
  return s
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[_\-.]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stemOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

function tokensOf(s: string): string[] {
  return foldPathPart(s)
    .split(' ')
    .filter((w) => w.length >= 2);
}

/** Sucht ähnliche Dateipfade im Arbeitsordner, damit kleine Modelle ohne extra Glob/List-Runde korrigieren können */
export async function suggestSimilarPaths(ctx: ToolContext, requestedPath: string, max = 5): Promise<string[]> {
  const clean = normalizePath(requestedPath);
  if (!clean) return [];
  const wantBase = basename(clean);
  const wantFoldBase = foldPathPart(wantBase);
  const wantFoldStem = foldPathPart(stemOf(wantBase));
  const wantExt = extname(clean);
  const wantDir = dirname(clean).toLowerCase();
  const wantTokens = tokensOf(stemOf(wantBase));
  if (!wantFoldStem && !wantTokens.length) return [];

  const scored: { path: string; score: number }[] = [];
  const ignore = [ctx.workspace.trashDir, '.harness', 'node_modules', '.git'];
  try {
    for await (const entry of ctx.fs.walk('', { limit: 2000, signal: ctx.signal, ignoreNames: ignore })) {
      const candBase = basename(entry.path);
      if (candBase.startsWith('~$')) continue;
      const candFoldBase = foldPathPart(candBase);
      const candFoldStem = foldPathPart(stemOf(candBase));
      let score = 0;

      if (candFoldBase === wantFoldBase) {
        score = 100;
      } else if (wantFoldStem && candFoldStem === wantFoldStem) {
        score = 80;
      } else if (wantFoldStem.length >= 3 && (candFoldStem.includes(wantFoldStem) || wantFoldStem.includes(candFoldStem))) {
        score = 55;
      }

      if (wantTokens.length) {
        const candFoldPath = foldPathPart(entry.path);
        const candTokenSet = new Set(tokensOf(stemOf(candBase)));
        let baseHits = 0;
        let pathHits = 0;
        for (const t of wantTokens) {
          if (candTokenSet.has(t) || (t.length >= 3 && candFoldStem.includes(t))) baseHits++;
          if (candFoldPath.includes(t)) pathHits++;
        }
        const tokenScore = baseHits * 20 + (pathHits === wantTokens.length ? 15 : pathHits * 5);
        if (tokenScore > score) score = tokenScore;
        else if (score > 0) score += baseHits * 4;
      }

      if (score < 30) continue;
      if (wantExt && extname(entry.path) === wantExt) score += 8;
      if (wantDir && dirname(entry.path).toLowerCase() === wantDir) score += 6;
      scored.push({ path: entry.path, score });
    }
  } catch {
    return [];
  }
  scored.sort((a, b) => b.score - a.score || a.path.length - b.path.length || a.path.localeCompare(b.path, 'de'));
  return scored.slice(0, max).map((s) => s.path);
}

/** Fehlermeldung für fehlende Dateien inkl. konkreter Pfadvorschläge aus dem Ordner */
export async function notFoundMessage(ctx: ToolContext, path: string, fallbackHint: string): Promise<string> {
  const similar = await suggestSimilarPaths(ctx, path);
  if (similar.length) {
    return `Datei nicht gefunden: ${path}. Ähnliche Dateien im Ordner: ${similar.join(', ')}`;
  }
  return `Datei nicht gefunden: ${path}. ${fallbackHint}`;
}
