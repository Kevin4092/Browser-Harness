/**
 * Sitzungsdatei (`<Titel>.bhsitzung.json`): Export aus einem SessionRecord und strenger Import.
 *
 * Die Datei kommt beim Import von jemand anderem und ist fremde Eingabe: Sie wird von Hand geprüft,
 * jedes Feld einzeln übernommen (unbekannte Felder fallen weg), Bilder nur als data-URL, Links nur http(s).
 * Rechte, Regeln, Modus, Modell, Ordner und Einstellungen kommen nie aus der Datei. Importierte Nachrichten tragen
 * `imported: true`; die Oberfläche zeigt sie wörtlich als reinen Text, damit alles, was das Modell bekommt, sichtbar ist.
 */
import { type PermissionMode, type SessionState, SUMMARY_PREFIX, type TodoItem, TOOL_IMAGES_PREFIX, type ToolCallView, type ToolResultView } from '@bh/agent-core';
import type { ChatMessage, ContentPart, ToolCall } from '@bh/model-client';
import type { SessionRecord, ToolEntry } from '../protocol';

export const SESSION_FILE_FORMAT = 'browser-harness-sitzung';
export const SESSION_FILE_VERSION = 1;
/** Höchstgröße einer Sitzungsdatei in Byte */
export const SESSION_FILE_MAX_BYTES = 20 * 1024 * 1024;
export const SESSION_FILE_SUFFIX = '.bhsitzung.json';

const IMPORTED = '(importiert)';
const DEFAULT_TITLE = 'Sitzung';

export const SESSION_FILE_ERRORS = {
  tooBig: 'Die Datei ist zu groß (höchstens 20 MB).',
  invalid: 'Die Datei ist keine gültige Sitzungsdatei (kein lesbares JSON).',
  foreign: 'Die Datei ist keine Sitzungsdatei von Browser Harness.',
  newer: 'Die Sitzungsdatei stammt aus einer neueren Version von Browser Harness. Lade die Seite neu und versuche es noch einmal.',
  unknownVersion: 'Die Sitzungsdatei hat eine unbekannte Version.',
} as const;

class CorruptFile extends Error {
  constructor(detail: string) {
    super(`Die Sitzungsdatei ist beschädigt (${detail}).`);
  }
}

/** Dateiname zum Herunterladen */
export function sessionFileName(title: string): string {
  const base = title.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60).trim();
  return `${base || DEFAULT_TITLE}${SESSION_FILE_SUFFIX}`;
}

// ───────────────────────── Export ─────────────────────────

/** Inhalt der Sitzungsdatei (JSON-Text). Ohne withSteps fallen tool-Nachrichten, tool_calls, Denkprozess, Verlaufszusammenfassungen (Platzhalter), Ressourcen- und Hinweisblöcke weg. */
export function toSessionFile(record: SessionRecord, opts: { withSteps: boolean; now?: number }): string {
  const s = record.state;
  const cleaned = s.messages.map((m) => cleanMessage(m, opts.withSteps));
  const { messages, turns } = normalizeHistory(cleaned, s.turns ?? [], { withSteps: opts.withSteps, dropToolImages: !opts.withSteps });
  const tools = opts.withSteps ? pickTools(messages, record.tools ?? {}) : {};
  const state: Record<string, unknown> = {
    title: s.title,
    created: s.created,
    updated: s.updated,
    messages,
    turns,
    todos: (s.todos ?? []).map((t) => readTodo(t)).filter((t): t is TodoItem => !!t),
  };
  if (s.assistantId) state.assistantId = s.assistantId;
  const file = {
    format: SESSION_FILE_FORMAT,
    version: SESSION_FILE_VERSION,
    exportedAt: new Date(opts.now ?? Date.now()).toISOString(),
    title: s.title,
    record: {
      state,
      tools,
      // Ordner nur als Namen (Text), keine Kennungen
      folders: (record.folders ?? []).map((f) => f.name),
    },
  };
  return JSON.stringify(file);
}

/** Ersatz für eine Verlaufszusammenfassung ohne Arbeitsschritte (sie nennt oft Dateien und Inhalte) */
export const SUMMARY_OMITTED = `${SUMMARY_PREFIX}\n(Beim Weitergeben ohne Arbeitsschritte weggelassen.)`;
const RESOURCE_BLOCK_RE = /^<ressource server="[^>\n]*>\n[\s\S]*?\n<\/ressource>(?=\n|$)/gm;
const HINTS_BLOCK_RE = /^<hinweise>\n[\s\S]*?\n<\/hinweise>(?=\n|$)/gm;

/** Ohne Arbeitsschritte: Ressourcen- und Hinweisblöcke (Hooks, Hintergrundaufgaben) aus Nutzertext entfernen */
function stripStepBlocks(text: string): string {
  return text.replace(RESOURCE_BLOCK_RE, '').replace(HINTS_BLOCK_RE, '').replace(/\n{3,}/g, '\n\n').trim();
}

function userContentWithoutSteps(content: ChatMessage['content']): ChatMessage['content'] {
  const first = typeof content === 'string' ? content : content?.find((p) => p.type === 'text')?.text;
  if (first?.startsWith(SUMMARY_PREFIX)) return SUMMARY_OMITTED;
  if (typeof content === 'string') return stripStepBlocks(content);
  if (!Array.isArray(content)) return content;
  return content.map((p) => (p.type === 'text' ? { ...p, text: stripStepBlocks(p.text) } : p));
}

/** Nachricht mit erlaubten Feldern (eigene Daten, daher ohne Prüfung); Denkprozess nur mit Arbeitsschritten */
function cleanMessage(m: ChatMessage, withSteps: boolean): ChatMessage {
  const out: ChatMessage = { role: m.role, content: Array.isArray(m.content) ? m.content.map((p) => ({ ...p })) : m.content };
  if (m.tool_calls?.length) out.tool_calls = m.tool_calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.function.name, arguments: c.function.arguments } }));
  if (m.role === 'tool') {
    out.tool_call_id = m.tool_call_id;
    if (m.name) out.name = m.name;
  }
  // der Denkprozess zitiert oft gelesene Dateien – gehört zu den Arbeitsschritten
  if (withSteps && m.reasoning) out.reasoning = m.reasoning;
  // ebenso Zusammenfassungen des Verlaufs, eingebundene Ressourcen und Hinweise von Hooks
  if (!withSteps && m.role === 'user') out.content = userContentWithoutSteps(out.content);
  if (m.display !== undefined) out.display = m.display;
  if (m.steered) out.steered = true;
  return out;
}

function pickTools(messages: ChatMessage[], tools: Record<string, ToolEntry>): Record<string, ToolEntry> {
  const out: Record<string, ToolEntry> = {};
  for (const m of messages) {
    for (const c of m.tool_calls ?? []) {
      if (!Object.hasOwn(tools, c.id)) continue;
      const entry = readToolEntry(tools[c.id], 0);
      if (entry) out[c.id] = entry;
    }
  }
  return out;
}

// ───────────────────────── Abfolge ─────────────────────────

function textOf(content: ChatMessage['content']): string {
  if (typeof content === 'string') return content;
  if (!content) return '';
  return content.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n');
}

function isEmpty(content: ChatMessage['content']): boolean {
  if (content === null) return true;
  if (typeof content === 'string') return !content.trim();
  return content.length === 0 || content.every((p) => p.type === 'text' && !p.text.trim());
}

/** Wie isSyntheticUser (erster Textteil) und wie die Gesprächsansicht (alle Textteile) */
function isToolImages(m: ChatMessage): boolean {
  if (m.role !== 'user') return false;
  const first = typeof m.content === 'string' ? m.content : (m.content?.find((p) => p.type === 'text')?.text ?? '');
  return first.startsWith(TOOL_IMAGES_PREFIX) || textOf(m.content).startsWith(TOOL_IMAGES_PREFIX);
}

/**
 * Bringt den Verlauf in eine gültige Abfolge: jede tool-Nachricht antwortet auf einen offenen Aufruf,
 * jeder Aufruf wird beantwortet, aufeinanderfolgende Antworten werden zusammengeführt.
 * Ohne Arbeitsschritte fallen tool-Nachrichten, Aufrufe und Bilder aus Werkzeugergebnissen weg.
 * Die Zug-Indizes werden auf den neuen Verlauf umgerechnet.
 */
function normalizeHistory(input: ChatMessage[], turns: SessionState['turns'], opts: { withSteps: boolean; dropToolImages: boolean }): { messages: ChatMessage[]; turns: SessionState['turns'] } {
  const { withSteps, dropToolImages } = opts;
  const out: ChatMessage[] = [];
  const map = new Map<number, number>();
  let pending = new Set<string>();
  let caller: ChatMessage | null = null;

  const closePending = () => {
    if (caller && pending.size) {
      const calls = (caller.tool_calls ?? []).filter((c) => !pending.has(c.id));
      if (calls.length) caller.tool_calls = calls;
      else {
        delete caller.tool_calls;
        // ganz ohne beantworteten Aufruf steht der Aufrufer noch am Ende
        if (isEmpty(caller.content) && out.at(-1) === caller) {
          out.pop();
          for (const [k, v] of map) if (v === out.length) map.delete(k);
        }
      }
    }
    pending = new Set();
    caller = null;
  };

  input.forEach((m, i) => {
    if (m.role === 'tool') {
      if (!withSteps || !m.tool_call_id || !pending.has(m.tool_call_id)) return;
      pending.delete(m.tool_call_id);
      map.set(i, out.length);
      out.push(m);
      return;
    }
    closePending();
    if (m.role === 'user') {
      if (dropToolImages && isToolImages(m)) return;
      map.set(i, out.length);
      out.push(m);
      return;
    }
    if (m.role !== 'assistant') return;
    const msg: ChatMessage = { ...m };
    if (!withSteps || !msg.tool_calls?.length) delete msg.tool_calls;
    if (isEmpty(msg.content) && !msg.tool_calls) return;
    const prev = out.at(-1);
    let target = msg;
    if (prev?.role === 'assistant' && !prev.tool_calls) {
      const a = textOf(prev.content);
      const b = textOf(msg.content);
      prev.content = a && b ? `${a}\n\n${b}` : a || b || null;
      if (msg.reasoning) prev.reasoning = prev.reasoning ? `${prev.reasoning}\n\n${msg.reasoning}` : msg.reasoning;
      if (msg.tool_calls) prev.tool_calls = msg.tool_calls;
      map.set(i, out.length - 1);
      target = prev;
    } else {
      map.set(i, out.length);
      out.push(msg);
    }
    if (target.tool_calls) {
      pending = new Set(target.tool_calls.map((c) => c.id));
      caller = target;
    }
  });
  closePending();

  const nextTurns: SessionState['turns'] = [];
  for (const t of turns) {
    const idx = map.get(t.index);
    if (idx === undefined || out[idx]?.role !== 'user') continue;
    nextTurns.push({ ...t, index: idx });
  }
  return { messages: out, turns: nextTurns };
}

// ───────────────────────── Import ─────────────────────────

/** Rahmen für eine importierte Sitzung (vom Runtime gesetzt, nicht aus der Datei) */
export interface ImportContext {
  /** neue Sitzungskennung */
  id: string;
  mode: PermissionMode;
  modelId: string;
  /** bekannte Assistenten; ein unbekannter wird entfernt */
  assistantIds: string[];
  now: number;
}

function byteLength(text: string): number {
  if (text.length * 3 <= SESSION_FILE_MAX_BYTES) return text.length;
  return new TextEncoder().encode(text).byteLength;
}

/** Datei streng prüfen und als neue lokale Sitzung aufbereiten (folders leer, Titel mit „(importiert)“) */
export function importSessionRecord(json: string, ctx: ImportContext): SessionRecord {
  if (typeof json !== 'string') throw new Error(SESSION_FILE_ERRORS.invalid);
  if (json.length > SESSION_FILE_MAX_BYTES || byteLength(json) > SESSION_FILE_MAX_BYTES) throw new Error(SESSION_FILE_ERRORS.tooBig);
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    throw new Error(SESSION_FILE_ERRORS.invalid);
  }
  if (!isObj(data) || data.format !== SESSION_FILE_FORMAT) throw new Error(SESSION_FILE_ERRORS.foreign);
  const version = data.version;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) throw new Error(SESSION_FILE_ERRORS.unknownVersion);
  if (version > SESSION_FILE_VERSION) throw new Error(SESSION_FILE_ERRORS.newer);

  const record = data.record;
  if (!isObj(record)) throw new CorruptFile('kein Inhalt');
  const state = record.state;
  if (!isObj(state)) throw new CorruptFile('kein Gesprächsverlauf');
  if (!Array.isArray(state.messages)) throw new CorruptFile('Nachrichten fehlen');
  const raw = state.messages.map((m, i) => readMessage(m, i + 1));
  const rawTurns = state.turns === undefined ? [] : state.turns;
  if (!Array.isArray(rawTurns)) throw new CorruptFile('Züge');
  const turns = rawTurns.map((t, i) => readTurn(t, i + 1, raw.length, ctx.now));
  // Bilder aus Werkzeugergebnissen fallen weg (Prüfung nach dem Entfernen unsichtbarer Zeichen in readMessage)
  const { messages, turns: normalizedTurns } = normalizeHistory(raw, turns, { withSteps: true, dropToolImages: true });
  // Werkzeugaufrufe bekommen neue Kennungen; jede Nachricht trägt die Marke „importiert“ (Anzeige als reiner Text)
  // (je Aufruf neu; die Abfolge ist gültig, Antworten folgen direkt auf ihren Aufrufer)
  let n = 0;
  let current = new Map<string, string>();
  for (const m of messages) {
    m.imported = true;
    if (m.tool_calls) {
      current = new Map();
      for (const c of m.tool_calls) {
        const id = `${ctx.id}_w${++n}`;
        current.set(c.id, id);
        c.id = id;
      }
    }
    if (m.role === 'tool') m.tool_call_id = current.get(m.tool_call_id!) ?? m.tool_call_id;
  }
  // Züge neu nummerieren (0..n-1, je Nachricht einmal): neue Züge zählen ab turns.length weiter und dürfen nicht kollidieren
  const seenIndex = new Set<number>();
  const nextTurns = [...normalizedTurns]
    .sort((a, b) => a.index - b.index)
    .filter((t) => !seenIndex.has(t.index) && seenIndex.add(t.index))
    .map((t, k) => ({ turn: k, index: t.index, text: textOf(messages[t.index]!.content).slice(0, 200), time: t.time }));

  const todos = Array.isArray(state.todos) ? state.todos.map(readTodo).filter((t): t is TodoItem => !!t) : [];
  const assistantId = typeof state.assistantId === 'string' && ctx.assistantIds.includes(state.assistantId) ? state.assistantId : undefined;
  const baseTitle = cleanTitle(state.title) || cleanTitle(data.title) || DEFAULT_TITLE;
  const title = baseTitle.endsWith(IMPORTED) ? baseTitle : `${baseTitle} ${IMPORTED}`;

  const next: SessionState = {
    id: ctx.id,
    title,
    created: ctx.now,
    updated: ctx.now,
    messages,
    todos,
    mode: ctx.mode,
    usage: { promptTokens: 0, completionTokens: 0, cachedTokens: 0, requests: 0 },
    turns: nextTurns,
    contextTokens: 0,
    modelId: ctx.modelId,
    loadedInstructions: [],
    activatedTools: [],
  };
  if (assistantId) next.assistantId = assistantId;
  // Werkzeugeinträge kommen nicht aus der Datei: die Ansicht zeigt Aufrufe und Ergebnisse aus den Nachrichten
  return { state: next, tools: {}, folders: [] };
}

// ───────────────────────── Bereinigung ─────────────────────────

/**
 * Unsichtbare Zeichen und Steuerzeichen (außer Zeilenumbruch und Tab): weiche Trennung, Nullbreite, Bidi-Steuerung,
 * Variantenwähler, Tag-Zeichen (Ebene 14). Wird auf jeden Text angewendet, bevor irgendetwas anderes geprüft wird.
 */
// eslint-disable-next-line no-control-regex
const INVISIBLE = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u2028-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF0-\uFFFB\u{1D173}-\u{1D17A}\u{E0000}-\u{E0FFF}]/gu;

const PICTO_BEFORE = /(?:\p{Extended_Pictographic}|[\u{1F3FB}-\u{1F3FF}]|\uFE0F)$/u;
const PICTO_AFTER = /^\p{Extended_Pictographic}/u;

/** Emoji-Verbinder (ZWJ zwischen Bildzeichen) und Emoji-Darstellung (FE0F nach einem Bildzeichen) bleiben */
function keepEmojiJoiner(ch: string, s: string, at: number): boolean {
  if (ch === '\u200D') return PICTO_BEFORE.test(s.slice(Math.max(0, at - 4), at)) && PICTO_AFTER.test(s.slice(at + 1, at + 3));
  if (ch === '\uFE0F') return /\p{Extended_Pictographic}$/u.test(s.slice(Math.max(0, at - 2), at));
  return false;
}

export function stripInvisible(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(INVISIBLE, (ch: string, at: number, s: string) => (keepEmojiJoiner(ch, s, at) ? ch : ''));
}

// ───────────────────────── Prüfung einzelner Teile ─────────────────────────

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);


function cleanTitle(v: unknown): string {
  if (typeof v !== 'string') return '';
  return stripInvisible(v).replace(/\s+/g, ' ').trim().slice(0, 200).trim();
}

const DATA_IMAGE = /^data:image\/(?:png|jpeg|jpg|gif|webp|bmp);base64,[A-Za-z0-9+/]+={0,2}$/;

/** Nur eingebettete Rasterbilder – keine Adresse, die beim Anzeigen etwas nachlädt */
function isDataImage(v: unknown): v is string {
  return typeof v === 'string' && DATA_IMAGE.test(v);
}

function isWebUrl(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

function readContent(v: unknown, role: string, at: number): ChatMessage['content'] {
  if (typeof v === 'string') return stripInvisible(v);
  if (v === null || v === undefined) {
    if (role === 'user') throw new CorruptFile(`Nachricht ${at} ohne Inhalt`);
    return null;
  }
  if (!Array.isArray(v)) throw new CorruptFile(`Inhalt von Nachricht ${at}`);
  const parts: ContentPart[] = [];
  for (const p of v) {
    if (!isObj(p)) throw new CorruptFile(`Inhalt von Nachricht ${at}`);
    if (p.type === 'text') {
      if (typeof p.text !== 'string') throw new CorruptFile(`Text in Nachricht ${at}`);
      parts.push({ type: 'text', text: stripInvisible(p.text) });
    } else if (p.type === 'image_url') {
      const img = isObj(p.image_url) ? p.image_url : null;
      if (!img || !isDataImage(img.url)) continue; // fremde Adressen fallen weg
      const detail = img.detail === 'auto' || img.detail === 'low' || img.detail === 'high' ? img.detail : undefined;
      parts.push({ type: 'image_url', image_url: detail ? { url: img.url, detail } : { url: img.url } });
    } else {
      throw new CorruptFile(`Inhalt von Nachricht ${at}`);
    }
  }
  return parts;
}

function readToolCall(v: unknown, at: number): ToolCall {
  if (!isObj(v) || typeof v.id !== 'string' || !v.id || !isObj(v.function)) throw new CorruptFile(`Werkzeugaufruf in Nachricht ${at}`);
  const name = str(v.function.name);
  const args = str(v.function.arguments);
  if (name === undefined || args === undefined) throw new CorruptFile(`Werkzeugaufruf in Nachricht ${at}`);
  return { id: stripInvisible(v.id), type: 'function', function: { name: stripInvisible(name), arguments: stripInvisible(args) } };
}

function readMessage(v: unknown, at: number): ChatMessage {
  if (!isObj(v)) throw new CorruptFile(`Nachricht ${at}`);
  const role = v.role;
  if (role !== 'user' && role !== 'assistant' && role !== 'tool') throw new CorruptFile(`Rolle in Nachricht ${at}`);
  const m: ChatMessage = { role, content: readContent(v.content, role, at) };
  if (role === 'assistant' && v.tool_calls !== undefined) {
    if (!Array.isArray(v.tool_calls)) throw new CorruptFile(`Werkzeugaufrufe in Nachricht ${at}`);
    const calls = v.tool_calls.map((c) => readToolCall(c, at));
    if (new Set(calls.map((c) => c.id)).size !== calls.length) throw new CorruptFile(`doppelte Werkzeugaufrufe in Nachricht ${at}`);
    if (calls.length) m.tool_calls = calls;
  }
  if (role === 'tool') {
    if (typeof v.tool_call_id !== 'string') throw new CorruptFile(`Werkzeugantwort in Nachricht ${at}`);
    m.tool_call_id = stripInvisible(v.tool_call_id);
    if (typeof v.name === 'string') m.name = stripInvisible(v.name);
  }
  if (role === 'assistant' && typeof v.reasoning === 'string' && v.reasoning) m.reasoning = stripInvisible(v.reasoning);
  // display fällt weg: die Anzeige muss genau das zeigen, was das Modell bekommt
  if (role === 'user' && v.steered === true) m.steered = true;
  return m;
}

function readTurn(v: unknown, at: number, count: number, now: number): SessionState['turns'][number] {
  if (!isObj(v)) throw new CorruptFile(`Zug ${at}`);
  const turn = num(v.turn);
  const index = num(v.index);
  if (turn === undefined || index === undefined || !Number.isInteger(index) || index < 0 || index >= count) throw new CorruptFile(`Zug ${at}`);
  return { turn, index, text: str(v.text) ?? '', time: num(v.time) ?? now };
}

function readTodo(v: unknown): TodoItem | null {
  if (!isObj(v) || typeof v.content !== 'string') return null;
  if (v.status !== 'pending' && v.status !== 'in_progress' && v.status !== 'completed') return null;
  const t: TodoItem = { content: v.content, status: v.status };
  if (typeof v.activeForm === 'string') t.activeForm = v.activeForm;
  return t;
}

const MAX_DEPTH = 24;

/** Reine JSON-Werte kopieren; Prototyp-Schlüssel und zu tiefe Verschachtelung fallen weg */
function cloneJson(v: unknown, depth: number): unknown {
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (depth >= MAX_DEPTH) return null;
  if (Array.isArray(v)) return v.map((x) => cloneJson(x, depth + 1));
  if (!isObj(v)) return null;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(v)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    out[k] = cloneJson(v[k], depth + 1);
  }
  return out;
}

const KINDS: readonly ToolCallView['kind'][] = ['read', 'write', 'destructive', 'meta'];

function readCallView(v: unknown): ToolCallView | undefined {
  if (!isObj(v)) return undefined;
  const id = str(v.id);
  const name = str(v.name);
  if (!id || !name) return undefined;
  const kind = KINDS.find((k) => k === v.kind) ?? 'meta';
  const input = isObj(v.input) ? (cloneJson(v.input, 0) as Record<string, unknown>) : {};
  return { id, name, label: str(v.label) ?? name, title: str(v.title) ?? '', input, kind };
}

function strings(v: unknown): string[] | undefined {
  return Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : undefined;
}

function readDisplay(v: unknown): ToolResultView['display'] {
  if (!isObj(v)) return undefined;
  switch (v.type) {
    case 'diff': {
      const path = str(v.path), before = str(v.before), after = str(v.after);
      return path !== undefined && before !== undefined && after !== undefined ? { type: 'diff', path, before, after } : undefined;
    }
    case 'files': {
      const paths = strings(v.paths);
      return paths ? { type: 'files', paths } : undefined;
    }
    case 'text': {
      const text = str(v.text);
      return text !== undefined ? { type: 'text', text } : undefined;
    }
    case 'images': {
      if (!Array.isArray(v.images)) return undefined;
      return { type: 'images', images: v.images.filter(isDataImage) };
    }
    case 'code-run': {
      const language = v.language === 'python' || v.language === 'bash' ? v.language : undefined;
      const code = str(v.code), stdout = str(v.stdout) ?? '', stderr = str(v.stderr) ?? '';
      if (!language || code === undefined) return undefined;
      const images = Array.isArray(v.images) ? v.images.filter(isDataImage) : [];
      return images.length ? { type: 'code-run', language, code, stdout, stderr, images } : { type: 'code-run', language, code, stdout, stderr };
    }
    case 'search': {
      if (!Array.isArray(v.results)) return undefined;
      const results = v.results.flatMap((r) => (isObj(r) && isWebUrl(r.url) ? [{ title: str(r.title) ?? '', url: r.url, snippet: str(r.snippet) ?? '' }] : []));
      return { type: 'search', results };
    }
    case 'document': {
      const path = str(v.path), format = str(v.format);
      return path !== undefined && format !== undefined ? { type: 'document', path, format } : undefined;
    }
    default:
      return undefined;
  }
}

function readResult(v: unknown): ToolResultView | undefined {
  if (!isObj(v) || typeof v.ok !== 'boolean' || typeof v.content !== 'string') return undefined;
  const r: ToolResultView = { ok: v.ok, content: v.content, durationMs: num(v.durationMs) ?? 0 };
  const display = readDisplay(v.display);
  if (display) r.display = display;
  if (v.denied === true) r.denied = true;
  return r;
}

/** Werkzeugeintrag für die Anzeige; ungültige Einträge fallen weg (null) */
function readToolEntry(v: unknown, depth: number): ToolEntry | null {
  if (!isObj(v) || typeof v.id !== 'string' || !v.id) return null;
  const e: ToolEntry = { id: v.id };
  const call = readCallView(v.call);
  if (call) e.call = call;
  const result = readResult(v.result);
  if (result) e.result = result;
  const startedAt = num(v.startedAt);
  if (startedAt !== undefined) e.startedAt = startedAt;
  if (depth < 2 && isObj(v.sub) && typeof v.sub.description === 'string') {
    const tools = Array.isArray(v.sub.tools) ? v.sub.tools.map((t) => readToolEntry(t, depth + 1)).filter((t): t is ToolEntry => !!t) : [];
    e.sub = { description: v.sub.description, tools };
    if (typeof v.sub.text === 'string') e.sub.text = v.sub.text;
    if (v.sub.done === true) e.sub.done = true;
  }
  return e;
}
