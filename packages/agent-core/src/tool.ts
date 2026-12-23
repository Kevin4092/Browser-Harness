import type { FileSystem } from '@bh/fs';
import type { ContentPart, JsonSchema, ModelProfile, ToolSpec } from '@bh/model-client';
import type { Services } from './services.js';
import type { Workspace } from './workspace.js';
import type { PermissionCheck, PermissionMode } from './permissions.js';
import type { AgentEvent, HostCallbacks, TodoItem } from './events.js';

/** lesend: ohne Rückfrage · schreibend: ändert Dateien · zerstörend: löscht/überschreibt unwiederbringlich · meta: Steuerung */
export type ToolKind = 'read' | 'write' | 'destructive' | 'meta';

/** Vorschau einer Änderung für die Berechtigungsabfrage */
export type ChangePreview =
  | { type: 'diff'; path: string; before: string; after: string }
  | { type: 'create'; path: string; content: string }
  | { type: 'binary'; path: string; summary: string; exists: boolean }
  | { type: 'delete'; paths: string[] }
  | { type: 'move'; from: string; to: string }
  | { type: 'code'; language: 'python' | 'bash' | 'javascript'; code: string; description?: string }
  | { type: 'text'; text: string };

export interface ToolResult {
  /** Text für das Modell */
  content: string;
  /** Bilder für das Modell (werden als Nutzer-Nachricht angehängt, wenn das Modell Bilder kann) */
  images?: string[];
  isError?: boolean;
  /** Ein schreibendes Werkzeug lief, hat aber nichts verändert */
  unchanged?: boolean;
  /** Strukturierte Daten für die Oberfläche (Diff, Tabelle, Bilder …) */
  display?: ToolDisplay;
}

export type ToolDisplay =
  | { type: 'diff'; path: string; before: string; after: string }
  | { type: 'files'; paths: string[] }
  | { type: 'text'; text: string }
  | { type: 'images'; images: string[] }
  | { type: 'code-run'; language: 'python' | 'bash'; code: string; stdout: string; stderr: string; images?: string[] }
  | { type: 'search'; results: { title: string; url: string; snippet: string }[] }
  | { type: 'document'; path: string; format: string }
  /** laufende Tiefe Recherche; ref passt zur Hintergrundaufgabe */
  | { type: 'research'; ref: string; question: string; queries: string[] };

export interface ToolContext {
  fs: FileSystem;
  workspace: Workspace;
  services: Services;
  profile: ModelProfile;
  mode: PermissionMode;
  signal: AbortSignal;
  host: HostCallbacks;
  /** ID des laufenden Werkzeugaufrufs */
  callId: string;
  emit(event: AgentEvent): void;
  /** Todo-Liste der Sitzung */
  todos: { get(): TodoItem[]; set(items: TodoItem[]): void };
  /** Modus wechseln (z. B. nach Planfreigabe) */
  setMode(mode: PermissionMode): void;
  /** Startet einen Unteragenten und liefert dessen Abschlussbericht */
  spawnSubagent?(opts: SubagentOptions): Promise<string>;
  /** true, wenn dieser Agent selbst ein Unteragent ist */
  isSubagent: boolean;
  /** Skills laden */
  skills?: import('./skills.js').SkillRegistry;
  memory?: import('./memory.js').MemoryStore;
  /** Eigene Befehle, Agenten, Ausgabestile */
  extensions?: import('./extensions.js').ExtensionRegistry;
  /** Hintergrundaufgaben (Python/Shell mit run_in_background) */
  jobs: import('./jobs.js').JobManager;
  /** Kurze Modellauswertung (z. B. WebFetch mit prompt); nutzt das kleine Modell */
  askModel?(instruction: string, content: string): Promise<string>;
  /** Wie askModel, aber mit eigenem Systemprompt und eigenem Abbruchsignal (für Abläufe im Hintergrund); small = kleines Modell */
  complete?(system: string, prompt: string, opts: { signal: AbortSignal; maxTokens?: number; small?: boolean }): Promise<string>;
  /**
   * Prüft, ob ein anderes Werkzeug mit dieser Eingabe laufen dürfte (Verfügbarkeit, PreToolUse-Hooks,
   * Richtlinien, Regeln, Modus), ohne es auszuführen. Für Werkzeuge, die intern suchen, lesen oder schreiben.
   */
  gate?(name: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<PermissionCheck>;
  /** Was der Nutzer in diesem Gespräch selbst getippt hat (ohne Anhänge und Hinweise) */
  userText?(): string;
  /** Webadressen, die vom Nutzer, aus einer Suche oder von einer gelesenen Seite stammen – nicht vom Modell zusammengesetzt */
  urls?: { add(urls: string[]): void; known(url: string): boolean; /** wirklich gelesen, nicht nur gefunden */ read(urls: string[]): void; unread(urls: string[]): string[] };
  /** Kennung der Sitzung */
  sessionId?: string;
  /** Der Lauf hat ohne Nutzer begonnen (geplante Aufgabe) */
  unattended?: boolean;
  /** Zurückgestellte Werkzeuge (ToolSearch) */
  deferred: { list(): Tool[]; activate(names: string[]): void };
}

export interface SubagentOptions {
  description: string;
  prompt: string;
  /** Name eines eigenen Agenten (.harness/agenten, Gateway) */
  agent?: string;
  /** "recherche" = nur Lesewerkzeuge, "allgemein" = alle Werkzeuge (Schreiben mit Rückfrage wie beim Hauptagenten) */
  type: 'recherche' | 'allgemein';
  /** Einzelschritte nicht an die Oberfläche melden (Batch zeigt stattdessen eine Zeile je Datei) */
  silent?: boolean;
}

export interface Tool<I = any> {
  name: string;
  /** Kurzer Anzeigename für die Oberfläche */
  label: string;
  description: string;
  parameters: JsonSchema;
  kind: ToolKind;
  /**
   * Kann im Nur-Lese-/Planmodus laufen (z. B. Shell/Python mit schreibgeschütztem Dateisystem).
   * Dann wird keine Erlaubnis abgefragt und das Werkzeug erhält `ctx.mode` zur Entscheidung.
   */
  readOnlyCapable?: boolean;
  /** Nur anbieten, wenn true (z. B. abhängig von verfügbaren Diensten) */
  isEnabled?(ctx: { services: Services; profile: ModelProfile; isSubagent: boolean }): boolean;
  /** Pfade, die das Werkzeug berührt (für Richtlinien und Berechtigungen) */
  paths?(input: I): string[];
  /** Weitere Regelziele, z. B. "cmd:ls -la" (Shell) oder "domain:example.com" (WebFetch) */
  targets?(input: I): string[];
  /** Erst über ToolSearch laden (spart Kontext bei vielen MCP-Werkzeugen) */
  deferred?: boolean;
  /** Art je nach Eingabe, z. B. Scrollen im Browser = lesend; ersetzt dann `kind` bei der Berechtigung */
  kindFor?(input: I): ToolKind;
  /**
   * Zustimmung, die kein Modus, keine Regel und keine Dauerfreigabe ersetzt (z. B. Absenden im Browser).
   * Liefert den Grund oder null. Ohne Nutzer (geplante Aufgabe, Unteragent) wird dann abgelehnt.
   */
  mustConfirm?(input: I, ctx: ToolContext): Promise<string | null>;
  /**
   * Grund, bei genau dieser Eingabe nachzufragen, obwohl die Art des Werkzeugs es nicht verlangt (z. B. unbekannte
   * Webadresse). Anders als bei mustConfirm genügt eine Regel oder Freigabe.
   */
  askReason?(input: I, ctx: ToolContext): string | null;
  /** Einzeiler für Verlauf und Rückfrage, z. B. "Bearbeite bericht.md" */
  title(input: I): string;
  /** Prüft Eingaben vor der Berechtigungsabfrage; Fehlertext oder null */
  validate?(input: I, ctx: ToolContext): Promise<string | null> | string | null;
  /** Vorschau der Änderung für die Rückfrage */
  preview?(input: I, ctx: ToolContext): Promise<ChangePreview | null>;
  run(input: I, ctx: ToolContext): Promise<ToolResult>;
}

export function toToolSpec(tool: Tool): ToolSpec {
  return { type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.parameters } };
}

export function textResult(content: string, display?: ToolDisplay): ToolResult {
  return { content, display };
}

export function errorResult(content: string): ToolResult {
  return { content, isError: true };
}

/** Wandelt ein Werkzeugergebnis in Nachrichteninhalt um */
export function imagesToParts(images: string[]): ContentPart[] {
  return images.map((url) => ({ type: 'image_url', image_url: { url } }));
}

/**
 * Lokale Modelle schicken verschachtelte Listen gern als Text, oft mit kleinen Fehlern (Komma zu viel, Klammer am Ende
 * vergessen, Zeilenumbruch im Text). undefined = nicht zu retten.
 */
export function looseJson(text: string): unknown {
  const attempt = (s: string) => {
    try {
      return { v: JSON.parse(s) as unknown };
    } catch {
      return null;
    }
  };
  const direct = attempt(text);
  if (direct) return direct.v;
  let out = '';
  let quoted = false;
  const open: string[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '\\') {
        out += c + (text[++i] ?? '');
        continue;
      }
      if (c === '"') {
        // Anführungszeichen mitten im Satz: Ein echtes Ende steht vor , : } ] oder dem Textende
        if (/^\s*([,:}\]]|$)/.test(text.slice(i + 1, i + 20))) quoted = false;
        else {
          out += '\\"';
          continue;
        }
      }
      out += c === '\n' ? '\\n' : c === '\r' ? '' : c === '\t' ? '\\t' : c;
      continue;
    }
    if (c === '"') quoted = true;
    else if (c === '{' || c === '[') open.push(c === '{' ? '}' : ']');
    else if (c === '}' || c === ']') {
      out = out.replace(/,\s*$/, '');
      // fehlende innere Klammern ergänzen, überzählige weglassen
      if (!open.includes(c)) continue;
      while (open.at(-1) !== c) out += open.pop();
      open.pop();
    }
    out += c;
  }
  if (quoted) out += '"';
  return attempt(out.replace(/,\s*$/, '') + open.reverse().join(''))?.v;
}

/**
 * Ein falsch gesetztes Anführungszeichen, und die folgenden Felder stecken mit im Text des ersten:
 * {"slides": "[…]\", \"footer\": \"x\"}"}. Trennt den Wert vom Rest.
 */
function spilled(text: string): { value: unknown; rest: Record<string, unknown> } | null {
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '\\') i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === '[' || c === '{') depth++;
    else if ((c === ']' || c === '}') && --depth === 0) {
      const tail = /^\s*"?\s*,\s*(?="\w+"\s*:)/.exec(text.slice(i + 1));
      if (!tail) return null;
      const value = looseJson(text.slice(0, i + 1));
      const rest = looseJson(`{${text.slice(i + 1 + tail[0].length)}`);
      return value && rest && typeof rest === 'object' ? { value, rest: rest as Record<string, unknown> } : null;
    }
  }
  return null;
}

/** Listen und Objekte, die als Text kamen, auch innerhalb der Felder auspacken */
function unpack(schema: JsonSchema, v: unknown): unknown {
  const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
  if (typeof v === 'string' && !types.includes('string') && /^\s*[[{]/.test(v)) {
    const parsed = looseJson(v);
    if (types.includes(Array.isArray(parsed) ? 'array' : 'object') && parsed && typeof parsed === 'object') v = parsed;
  }
  if (Array.isArray(v)) return schema.items ? v.map((x) => unpack(schema.items!, x)) : v;
  if (v && typeof v === 'object' && schema.properties) {
    const o = v as Record<string, unknown>;
    for (const [k, s] of Object.entries(schema.properties)) {
      const text = o[k];
      if (typeof text !== 'string' || !/^\s*[[{]/.test(text) || [s.type].flat().includes('string')) continue;
      const parts = spilled(text);
      if (!parts || !Object.keys(parts.rest).every((n) => n in schema.properties!)) continue;
      o[k] = parts.value;
      for (const [n, x] of Object.entries(parts.rest)) o[n] ??= x;
    }
    for (const [k, s] of Object.entries(schema.properties)) if (k in o) o[k] = unpack(s, o[k]);
  }
  return v;
}

/** Prüft Pflichtfelder und Grundtypen nach dem JSON-Schema (bewusst einfach) */
export function validateAgainstSchema(schema: JsonSchema, input: Record<string, unknown>): string | null {
  unpack(schema, input);
  // Statt der Liste kam nur ein einzelner Eintrag: {content, status} statt {todos: [{content, status}]}
  const list = schema.required?.length === 1 ? schema.required[0]! : '';
  const item = schema.properties?.[list]?.items;
  if (item?.properties && item.required?.length && input[list] === undefined && item.required.every((k) => input[k] !== undefined) && Object.keys(input).every((k) => k in item.properties! && !(k in schema.properties!))) {
    const one = { ...input };
    for (const k of Object.keys(input)) delete input[k];
    input[list] = [one];
  }
  for (const key of schema.required ?? []) {
    if (input[key] === undefined || input[key] === null) return `Pflichtparameter "${key}" fehlt.`;
  }
  for (const [key, prop] of Object.entries(schema.properties ?? {})) {
    const v = input[key];
    if (v === undefined || v === null) continue;
    const types = Array.isArray(prop.type) ? prop.type : prop.type ? [prop.type] : [];
    if (!types.length) continue;
    const actual = Array.isArray(v) ? 'array' : typeof v === 'number' ? (Number.isInteger(v) ? 'integer' : 'number') : typeof v;
    const ok = types.some((t) => t === actual || (t === 'number' && actual === 'integer'));
    if (!ok) {
      // tolerant: Zahlen als String
      if ((types.includes('integer') || types.includes('number')) && typeof v === 'string' && v.trim() !== '' && !isNaN(Number(v))) {
        input[key] = Number(v);
        continue;
      }
      if (types.includes('boolean') && (v === 'true' || v === 'false')) {
        input[key] = v === 'true';
        continue;
      }
      if (types.includes('array') && typeof v === 'string') {
        // Ein einzelner Text ist eine Liste mit einem Eintrag, außer die Liste soll Objekte enthalten
        const items = prop.items?.type;
        if (!items || items === 'string' || (Array.isArray(items) && items.includes('string'))) {
          input[key] = [v];
          continue;
        }
        return `Parameter "${key}" kam als Text an und ist kein gültiges JSON. Übergib eine echte Liste, nicht einen Text mit JSON darin.`;
      }
      return `Parameter "${key}" hat den falschen Typ (erwartet ${types.join('/')}, erhalten ${actual}).`;
    }
    if (prop.enum && !prop.enum.includes(v)) return `Parameter "${key}" muss einer von ${prop.enum.map((e) => JSON.stringify(e)).join(', ')} sein.`;
  }
  return null;
}
