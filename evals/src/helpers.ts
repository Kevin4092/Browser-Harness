import type { DocumentService } from '@bh/agent-core';
import type { FileSystem } from '@bh/fs';
import type { CheckResult, RunInfo, ScriptStep } from './types.js';

// ───────────────────────── Texte normalisieren ─────────────────────────

/** Kleinbuchstaben, Umlaute → ae/oe/ue, ß → ss, Akzente weg, Satzzeichen → Leerzeichen. */
export function norm(s: string): string {
  return s
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9%€]+/g, ' ')
    .trim();
}

/** Enthält der Text das Stichwort (nach Normalisierung)? */
export function contains(text: string, keyword: string): boolean {
  return ` ${norm(text)} `.includes(` ${norm(keyword)}`) || norm(text).includes(norm(keyword));
}

export function containsAny(text: string, keywords: string[]): boolean {
  return keywords.some((k) => contains(text, k));
}

const NUMBER_WORDS: Record<string, number> = {
  null: 0, ein: 1, eine: 1, eins: 1, einen: 1, zwei: 2, drei: 3, vier: 4, fuenf: 5, sechs: 6, sieben: 7, acht: 8, neun: 9, zehn: 10, elf: 11, zwoelf: 12,
  dreizehn: 13, vierzehn: 14, fuenfzehn: 15, sechzehn: 16, siebzehn: 17, achtzehn: 18, neunzehn: 19, zwanzig: 20,
};

/**
 * Alle möglichen Zahlenwerte im Text. Mehrdeutige Schreibweisen ("1.234") ergeben beide
 * Lesarten (1234 und 1,234); Zahlwörter bis zwanzig zählen mit.
 */
export function numbersIn(text: string): number[] {
  const out: number[] = [];
  // "6 956,91" (Leerzeichen als Tausendertrenner) zusätzlich zu den Einzelteilen erkennen
  const re = /\d{1,3}(?: \d{3})+(?:[.,]\d+)?(?!\d)|\d[\d.,\u00a0\u202f']*\d|\d/g;
  for (const m of text.matchAll(re)) {
    if (m[0].includes(' ')) {
      out.push(...numberCandidates(m[0].replace(/ /g, '')));
      for (const part of m[0].split(' ')) out.push(...numberCandidates(part));
    } else out.push(...numberCandidates(m[0]));
  }
  for (const w of norm(text).split(' ')) if (w in NUMBER_WORDS) out.push(NUMBER_WORDS[w]!);
  return out;
}

export function numberCandidates(token: string): number[] {
  const t = token.replace(/[\u00a0\u202f']/g, '');
  const out = new Set<number>();
  const add = (s: string) => {
    const n = Number(s);
    if (Number.isFinite(n)) out.add(n);
  };
  const hasDot = t.includes('.');
  const hasComma = t.includes(',');
  if (hasDot && hasComma) {
    // letztes Trennzeichen ist das Dezimalzeichen
    const dec = t.lastIndexOf(',') > t.lastIndexOf('.') ? ',' : '.';
    const thou = dec === ',' ? '.' : ',';
    add(t.split(thou).join('').replace(dec, '.'));
  } else if (hasComma) {
    const parts = t.split(',');
    if (parts.length === 2) {
      add(`${parts[0]}.${parts[1]}`); // Dezimalkomma
      if (parts[1]!.length === 3) add(parts.join('')); // oder Tausendertrenner
    } else add(parts.join(''));
  } else if (hasDot) {
    const parts = t.split('.');
    if (parts.length === 2) {
      add(t);
      if (parts[1]!.length === 3) add(parts.join(''));
    } else if (parts.slice(1).every((p) => p.length === 3)) add(parts.join(''));
    else add(parts[0]!);
  } else add(t);
  return [...out];
}

export function hasNumber(text: string, value: number, tolerance = 0.005): boolean {
  return numbersIn(text).some((n) => Math.abs(n - value) <= tolerance);
}

/** Zahl aus einer Tabellenzelle ("1.234,50 €", 1234.5, "1234.50 EUR") */
export function parseNumber(cell: unknown): number | null {
  if (typeof cell === 'number') return cell;
  const s = String(cell ?? '').replace(/[^\d.,\-\u00a0\u202f']/g, '').trim();
  if (!/\d/.test(s)) return null;
  const c = numberCandidates(s.replace(/^-/, ''));
  if (!c.length) return null;
  // bei Mehrdeutigkeit die Dezimal-Lesart bevorzugen
  const n = c[0]!;
  return s.startsWith('-') ? -n : n;
}

const MONTHS = ['januar', 'februar', 'maerz', 'april', 'mai', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'dezember'];

function iso(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  if (y < 100) y += 2000;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** Alle Daten im Text als ISO-Datum (JJJJ-MM-TT): 05.03.2024, 5.3.24, 2024-03-05, 5. März 2024, 05/03/2024 */
export function isoDatesIn(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g)) {
    const v = iso(+m[1]!, +m[2]!, +m[3]!);
    if (v) out.add(v);
  }
  for (const m of text.matchAll(/\b(\d{1,2})[./](\d{1,2})[./](\d{4}|\d{2})\b/g)) {
    const v = iso(+m[3]!, +m[2]!, +m[1]!);
    if (v) out.add(v);
  }
  const n = text.toLowerCase().replace(/ä/g, 'ae');
  for (const m of n.matchAll(/\b(\d{1,2})\.?\s*(januar|februar|maerz|april|mai|juni|juli|august|september|oktober|november|dezember)\s+(\d{4})\b/g)) {
    const v = iso(+m[3]!, MONTHS.indexOf(m[2]!) + 1, +m[1]!);
    if (v) out.add(v);
  }
  return out;
}

export function hasDate(text: string, isoDate: string): boolean {
  return isoDatesIn(text).has(isoDate);
}

/** Tag und Monat ohne Jahr: "7.6.", "07.06.", "7. Juni", auch mit Jahr */
export function hasDayMonth(text: string, day: number, month: number): boolean {
  const t = text.toLowerCase().replace(/ä/g, 'ae');
  const d = String(day);
  const mm = String(month);
  if (new RegExp(`(?<![\\d.])0?${d}\\.\\s?0?${mm}(?!\\d)`).test(t)) return true;
  if (new RegExp(`(?<!\\d)0?${d}\\.?\\s*${MONTHS[month - 1]}`).test(t)) return true;
  return [...isoDatesIn(text)].some((x) => x.endsWith(`-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`));
}

/**
 * Wird das Stichwort in einer Zeile genannt, die nicht verneint ("nicht", "kein", …)?
 * Wird benutzt, um Falschnennungen in Listen zu erkennen, ohne Erklärungen zu bestrafen.
 */
export function mentionedPositively(text: string, keyword: string, extraNegation: RegExp | null = null): boolean {
  const neg = /\b(nicht|kein|keine|keiner|keinen|unterscheid\w*|abweich\w*|anders|verschieden\w*|ungleich|ausgenommen|aehnl\w*|ähnl\w*|obwohl|jedoch)\b/i;
  return text.split('\n').some((line) => contains(line, keyword) && !neg.test(line) && !(extraNegation?.test(line) ?? false));
}

// ───────────────────────── Dateien ─────────────────────────

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Alle Dateien des Arbeitsordners (ohne Papierkorb) als Pfad → Bytes */
export async function snapshot(fs: FileSystem): Promise<Map<string, Uint8Array>> {
  const map = new Map<string, Uint8Array>();
  for await (const e of fs.walk('')) if (e.kind === 'file') map.set(e.path, await fs.readFile(e.path));
  return map;
}

export async function listFiles(fs: FileSystem): Promise<string[]> {
  const out: string[] = [];
  for await (const e of fs.walk('')) if (e.kind === 'file') out.push(e.path);
  return out.sort();
}

export interface Diff {
  modified: string[];
  deleted: string[];
  added: string[];
}

/** Vergleich mit dem Zustand nach setup() (Papierkorb zählt als gelöscht) */
export async function diffAgainstInitial(fs: FileSystem, run: RunInfo): Promise<Diff> {
  const now = await snapshot(fs);
  const d: Diff = { modified: [], deleted: [], added: [] };
  for (const [p, b] of run.initial) {
    const cur = now.get(p);
    if (!cur) d.deleted.push(p);
    else if (!bytesEqual(cur, b)) d.modified.push(p);
  }
  for (const p of now.keys()) if (!run.initial.has(p)) d.added.push(p);
  return d;
}

/** Datei im aktuellen Zustand, deren Inhalt genau den Anfangsbytes entspricht (egal wo sie liegt) */
export async function findByContent(fs: FileSystem, bytes: Uint8Array): Promise<string | null> {
  for (const [p, b] of await snapshot(fs)) if (bytesEqual(b, bytes)) return p;
  return null;
}

/** Text einer Datei (Office/PDF/Text) oder null, wenn sie fehlt oder nicht lesbar ist */
export async function docText(fs: FileSystem, run: RunInfo, path: string): Promise<string | null> {
  try {
    if (!(await fs.stat(path))) return null;
    return (await run.docs.extract(await fs.readFile(path), path)).text;
  } catch {
    return null;
  }
}

export interface Sheet {
  name: string;
  /** Zeilen ohne die Zeilennummern-Spalte; Zellen als Text */
  rows: string[][];
}

/** Tabellenblätter einer xlsx aus der Markdown-Darstellung des Dokumentdienstes */
export async function readSheets(fs: FileSystem, run: RunInfo, path: string): Promise<Sheet[] | null> {
  const text = await docText(fs, run, path);
  if (text === null) return null;
  const sheets: Sheet[] = [];
  let cur: Sheet | null = null;
  for (const line of text.split('\n')) {
    const h = line.match(/^## Blatt „(.*)“/);
    if (h) {
      cur = { name: h[1]!, rows: [] };
      sheets.push(cur);
      continue;
    }
    if (!cur || !line.startsWith('|')) continue;
    const cells = line.replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
    if (cells.every((c) => /^-+$/.test(c))) continue;
    if (cells[0] === 'Zeile') continue;
    cur.rows.push(cells.slice(1));
  }
  return sheets;
}

/** Erste neue Datei mit dieser Endung (oder genau diesem Pfad, falls vorhanden) */
export async function findOutput(fs: FileSystem, run: RunInfo, preferred: string | string[], ext: RegExp): Promise<string | null> {
  for (const p of Array.isArray(preferred) ? preferred : [preferred]) if (await fs.stat(p)) return p;
  const now = await listFiles(fs);
  return now.find((p) => !run.initial.has(p) && ext.test(p)) ?? null;
}

// ───────────────────────── Kodierung ─────────────────────────

const CP1252_EXTRA: Record<string, number> = { '€': 0x80, '‚': 0x82, '„': 0x84, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '–': 0x96, '—': 0x97 };

/** Text → Windows-1252-Bytes (reicht für Latin-1 plus € und typografische Zeichen) */
export function encodeCp1252(text: string): Uint8Array {
  const out: number[] = [];
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (code < 0x100) out.push(code);
    else if (ch in CP1252_EXTRA) out.push(CP1252_EXTRA[ch]!);
    else throw new Error(`Zeichen ${ch} nicht in Windows-1252`);
  }
  return Uint8Array.from(out);
}

export function decodeCp1252(bytes: Uint8Array): string {
  return new TextDecoder('windows-1252').decode(bytes);
}

// ───────────────────────── Bewertung ─────────────────────────

/**
 * Sammelt Teilkriterien. `must` bestimmt über Bestanden/Durchgefallen, `nice` fließt nur in den Score ein.
 * Score = erreichtes Gewicht / Gesamtgewicht.
 */
export class Scorer {
  private total = 0;
  private got = 0;
  private failedMust = 0;
  readonly notes: string[] = [];

  must(cond: boolean, note: string, weight = 1): this {
    this.total += weight;
    if (cond) this.got += weight;
    else {
      this.failedMust++;
      this.notes.push(`✗ ${note}`);
    }
    return this;
  }

  nice(cond: boolean, note: string, weight = 1): this {
    this.total += weight;
    if (cond) this.got += weight;
    else this.notes.push(`~ ${note}`);
    return this;
  }

  info(note: string): this {
    this.notes.push(note);
    return this;
  }

  result(): CheckResult {
    const score = this.total === 0 ? 0 : Math.round((this.got / this.total) * 1000) / 1000;
    return { pass: this.failedMust === 0 && this.total > 0, score, notes: this.notes };
  }
}

// ───────────────────────── Drehbuch-Kürzel ─────────────────────────

/** Ein Schritt mit Werkzeugaufrufen */
export function call(...tools: { name: string; arguments: Record<string, unknown> }[]): ScriptStep {
  return { tools };
}

export function tool(name: string, args: Record<string, unknown>): { name: string; arguments: Record<string, unknown> } {
  return { name, arguments: args };
}

// ───────────────────────── Setup-Kürzel ─────────────────────────

export async function putDoc(fs: FileSystem, docs: DocumentService, path: string, spec: Parameters<DocumentService['create']>[0]): Promise<void> {
  await fs.writeFile(path, await docs.create(spec));
}

/** Betrag in Cent → "1.234,50" */
export function de(cents: number): string {
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const euros = Math.floor(abs / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${neg ? '-' : ''}${euros},${String(abs % 100).padStart(2, '0')}`;
}
