/**
 * Vertrag zwischen Clients (Web, Office-Add-in, Evals) und dem Gateway.
 * Das Gateway (apps/gateway) implementiert genau diese Endpunkte.
 */
import type { BrowserInput, BrowserInputResult, BrowserReply, BrowserTransferFile } from './server-browser.js';
import type { ModelProfile } from './types.js';

export interface GatewayUser {
  id: string;
  name: string;
  email?: string;
  department?: string;
  /** Gruppen aus der Anmeldung (z. B. OIDC-Claim "groups") */
  groups?: string[];
  roles: string[]; // z. B. ["admin"]
}

export interface PolicyRule {
  /** Glob auf relative Pfade, z. B. "Buchhaltung/**\/*.xlsx" */
  pattern: string;
  /** deny = nie, ask = immer nachfragen, allow = ohne Nachfrage (auch im Fragemodus) */
  action: 'deny' | 'ask' | 'allow';
  /** Betroffene Werkzeugarten; leer = alle */
  kinds?: ('read' | 'write' | 'destructive')[];
  reason?: string;
}

export interface SkillInfo {
  name: string;
  description: string;
  /** "company" = vom Gateway, "workspace" = aus dem Arbeitsordner, "personal" = vom Nutzer */
  source: 'company' | 'workspace' | 'personal';
}

export interface Skill extends SkillInfo {
  content: string;
  /** Zusätzliche Dateien des Skills (relativer Pfad → Inhalt) */
  files?: Record<string, string>;
}

// ───────────── Erweiterbarkeit (wie .claude/commands, agents, output-styles, hooks, settings) ─────────────

export type ExtensionSource = 'company' | 'workspace' | 'personal';

/** Eigener Slash-Befehl: Prompt-Vorlage mit $ARGUMENTS, $1, $2 … */
export interface CommandDef {
  name: string;
  description: string;
  argumentHint?: string;
  /** Modell-ID für diesen Befehl (optional) */
  model?: string;
  /** Werkzeuge, die der Befehl ohne Rückfrage nutzen darf, z. B. ["Read", "Grep"] */
  allowedTools?: string[];
  content: string;
  source: ExtensionSource;
}

/** Eigener Unteragent (wie .claude/agents/*.md) */
export interface AgentDef {
  name: string;
  description: string;
  /** Erlaubte Werkzeuge (Namen); leer/fehlend = alle außer Task/Ask/ExitPlanMode */
  tools?: string[];
  model?: string;
  /** Systemprompt des Unteragenten */
  prompt: string;
  source: ExtensionSource;
}

export interface OutputStyleDef {
  name: string;
  description: string;
  content: string;
  source: ExtensionSource;
}

export type HookEvent = 'PreToolUse' | 'PostToolUse' | 'UserPromptSubmit' | 'Stop' | 'SessionStart';

/**
 * Hook: Skript, das bei einem Ereignis in der Sandbox läuft. Eingabe als JSON auf stdin.
 * Exit-Code 0 = ok (stdout wird bei UserPromptSubmit/SessionStart als Kontext angehängt),
 * Exit-Code 2 = blockieren (stderr geht als Begründung an das Modell), sonst = Warnung.
 */
export interface HookDef {
  event: HookEvent;
  /** Regulärer Ausdruck auf den Werkzeugnamen (nur PreToolUse/PostToolUse), z. B. "Write|Edit" */
  matcher?: string;
  language: 'shell' | 'python';
  script: string;
  timeoutSeconds?: number;
  /** Herkunft für die Anzeige, z. B. "Firma" oder ".harness/einstellungen.json" */
  source?: string;
}

/** Berechtigungsregeln im Stil von Claude Code: "Werkzeug" oder "Werkzeug(Muster)", z. B. "Shell(ls *)", "Write(Berichte/**)" */
export interface PermissionRuleSet {
  allow?: string[];
  ask?: string[];
  deny?: string[];
}

export interface McpResourceInfo {
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
}

export interface McpPromptInfo {
  name: string;
  description?: string;
  arguments?: { name: string; description?: string; required?: boolean }[];
}

// ───────────── Assistenten (eigener Systemprompt, wie „Modelle“ in Open WebUI) ─────────────

export interface AssistantDef {
  id: string;
  name: string;
  description: string;
  /** Phosphor-Iconname (z. B. "Scales", "Calculator") oder ein einzelnes Zeichen */
  icon?: string;
  /** Eigener Systemprompt (Rolle, Ton, Vorgehen) */
  systemPrompt: string;
  /** Fest verknüpfte Wissenssammlungen (IDs) — der Assistent sucht dort zuerst */
  knowledgeBases?: string[];
  /** Erlaubte Werkzeuge; leer/fehlend = alle */
  tools?: string[];
  /** Startvorschläge auf dem leeren Chat */
  starters?: string[];
  /** Ausgabestil */
  outputStyle?: string;
  source: ExtensionSource;
  /** Nur bei Gateway-Assistenten: Sichtbarkeit und eigene Rolle */
  visibility?: 'private' | 'department' | 'company';
  owner?: { id: string; name: string };
  editable?: boolean;
}

export interface Announcement {
  id: string;
  text: string;
  level: 'info' | 'warnung' | 'wichtig';
  /** Ende der Anzeige (ms seit 1970), optional */
  until?: number;
  /** darf weggeklickt werden (Standard ja) */
  dismissible?: boolean;
}

export interface ImageResult {
  /** base64-PNG/JPEG */
  data: string;
  mimeType: string;
  revisedPrompt?: string;
}

export interface McpServerInfo {
  name: string;
  description: string;
}

export interface McpToolInfo {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/** Zentral hochgeladene Word-/PowerPoint-Vorlage */
export interface OfficeTemplate {
  id: string;
  name: string;
  kind: 'docx' | 'pptx';
  description?: string;
  /** wird ohne weitere Angabe verwendet */
  standard: boolean;
  size: number;
  updated: number;
}

export interface GatewayConfig {
  user: GatewayUser;
  models: { id: string; label: string; profile: ModelProfile }[];
  defaultModel: string;
  /** Kleineres/schnelleres Modell für Unteragenten und Zusammenfassungen (optional) */
  smallModel?: string;
  instructions: { company?: string; department?: string };
  policies: PolicyRule[];
  skills: SkillInfo[];
  mcpServers: McpServerInfo[];
  features: {
    webSearch: boolean;
    webFetch: boolean;
    ocr: boolean;
    embeddings: boolean;
    mcp: boolean;
    knowledge: boolean;
    /** Bildgenerierung angebunden */
    images?: boolean;
    /** Spracheingabe (Whisper o. ä.) */
    stt?: boolean;
    /** Vorlesen über einen Sprachdienst des Servers (sonst lokale Browserstimmen) */
    tts?: boolean;
    /** Rückmeldung: Fälle (Frage und Antwort) dürfen eingereicht werden (feedback.casesEnabled) */
    feedbackCases?: boolean;
    /** Office-Editor (Euro-Office) neben dem Chat */
    officeEditor?: boolean;
    /** Browser auf dem Server neben dem Chat */
    serverBrowser?: boolean;
  };
  /** Ankündigungen für alle Nutzer (Banner) */
  announcements?: Announcement[];
  /** Firmen-/Abteilungsassistenten (vollständig, da klein) */
  assistants?: AssistantDef[];
  /** Zentrale Office-Vorlagen (ohne Bytes; diese über officeTemplate(id)) */
  templates?: OfficeTemplate[];
  /** Eigene Befehle, Agenten, Ausgabestile der Firma/Abteilung (Inhalte per /api/commands/:name usw.) */
  commands?: { name: string; description: string; argumentHint?: string }[];
  agents?: { name: string; description: string }[];
  outputStyles?: { name: string; description: string }[];
  /** Firmen-Hooks (verbindlich, gelten zusätzlich zu Ordner-Hooks) */
  hooks?: HookDef[];
  /** Firmen-Berechtigungsregeln (deny/ask haben Vorrang vor Nutzer- und Ordnerregeln) */
  permissions?: PermissionRuleSet;
  /** Modell für den Planmodus (z. B. größeres Modell), optional */
  planModel?: string;
  /** Embedding-Modell; mit einem anderen berechnete Vektoren sind nicht vergleichbar */
  embeddingModel?: string;
  /** Tiefe Recherche: gleichzeitige Modellanfragen je Lauf */
  research?: { parallel: number };
  /** Domains, die WebFetch abrufen darf (leer = alle öffentlichen) */
  fetchAllowlist?: string[];
}

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface WebFetchResult {
  url: string;
  title: string;
  markdown: string;
  contentType: string;
  truncated: boolean;
  /** Nur bei PDFs: der Inhalt als Base64; markdown ist dann leer */
  data?: string;
}

export interface OcrResult {
  text: string;
  pages: { page: number; text: string }[];
}

export interface EmbedResult {
  embeddings: number[][];
  model: string;
  dimensions: number;
}

// ───────────── Wissenssammlungen (geteiltes Wissen) ─────────────

export type KnowledgeVisibility = 'private' | 'shared' | 'department' | 'company';
export type KnowledgeRole = 'owner' | 'editor' | 'reader';

export interface KnowledgeMember {
  userId: string;
  name?: string;
  role: 'editor' | 'reader';
}

export interface KnowledgeBase {
  id: string;
  name: string;
  description: string;
  owner: { id: string; name: string };
  /** private = nur Besitzer · shared = Besitzer + members · department = ganze Abteilung (+ members) · company = alle (+ members) */
  visibility: KnowledgeVisibility;
  /** Abteilung bei visibility "department" */
  department?: string;
  /** Bei department/company: dürfen alle schreiben oder nur lesen? */
  defaultRole: 'reader' | 'editor';
  members: KnowledgeMember[];
  /** Rolle des anfragenden Nutzers */
  myRole: KnowledgeRole;
  entryCount: number;
  updated: number;
}

export interface KnowledgeEntrySummary {
  id: string;
  baseId: string;
  title: string;
  tags: string[];
  snippet: string;
  author: { id: string; name: string };
  updated: number;
}

/** Herkunft der Einträge aus einer hochgeladenen Datei; der Dateiname folgt */
export const UPLOADED_SOURCE = 'Hochgeladene Datei: ';

export function uploadedFileName(source: string | undefined): string | null {
  return source?.startsWith(UPLOADED_SOURCE) ? source.slice(UPLOADED_SOURCE.length) : null;
}

/** Hochgeladene Datei in einer Sammlung */
export interface KnowledgeFile {
  name: string;
  /** Zahl der Einträge */
  entries: number;
  updated: number;
}

export interface KnowledgeEntry extends Omit<KnowledgeEntrySummary, 'snippet'> {
  content: string;
  /** Herkunft, z. B. "Datei: Verträge/Rahmenvertrag.pdf" */
  source?: string;
  created: number;
}

export interface KnowledgeSearchResult {
  baseId: string;
  baseName: string;
  entryId: string;
  title: string;
  snippet: string;
  score: number;
}

export interface DirectoryUser {
  id: string;
  name: string;
  department?: string;
}

/** Eigener Tagesverbrauch (GET /api/me/usage); limit = 0 heißt unbegrenzt */
export interface OwnUsage {
  /** Tag nach Serverzeit, JJJJ-MM-TT */
  day: string;
  limit: number;
  used: number;
  /** null bei unbegrenztem Kontingent */
  remaining: number | null;
  /** Beginn des nächsten Tages (ISO-Zeitpunkt, Serverzeit) */
  resetsAt: string;
}

export type FeedbackReason = 'falsch' | 'unvollstaendig' | 'missverstanden' | 'datei' | 'langsam' | 'sonstiges';

export interface FeedbackBody {
  rating: 'up' | 'down';
  reason?: FeedbackReason;
  model: string;
  /** Nur mit Häkchen: Frage wie getippt, Antworttext, Namen der benutzten Werkzeuge */
  case?: { question: string; answer: string; tools: string[] };
  /** Nachgereichter Fall zu einer schon gezählten Wertung (zählt nicht noch einmal) */
  followUp?: true;
}

export type FeedbackCaseStatus = 'neu' | 'uebernommen' | 'verworfen';

/** Freiwillig eingereichter Fall (nur für Administratoren, ohne Personenbezug) */
export interface FeedbackCase {
  id: string;
  day: string;
  model: string;
  rating: 'up' | 'down';
  reason: FeedbackReason | null;
  question: string;
  answer: string;
  tools: string[];
  status: FeedbackCaseStatus;
}

/** Summen der Rückmeldungen (nur Zähler) */
export interface FeedbackSummary {
  days: number;
  rows: { model: string; rating: 'up' | 'down'; reason: FeedbackReason | null; count: number }[];
}

export class GatewayError extends Error {
  constructor(
    message: string,
    public status: number,
    /** Art des Fehlers laut Gateway, z. B. "file_exists" */
    public type?: string,
  ) {
    super(message);
    this.name = 'GatewayError';
  }
}

export interface GatewayClientOptions {
  /** Basis-URL, Standard "" (gleicher Ursprung) */
  baseUrl?: string;
  /** Für Evals/Server: Bearer-Token statt Cookie */
  token?: string;
  fetchImpl?: typeof fetch;
}

export class GatewayClient {
  private userId = '';
  /** Das Gateway hat eine Anfrage abgelehnt, weil inzwischen jemand anderes angemeldet ist */
  onUserChanged?: () => void;

  constructor(private opts: GatewayClientOptions = {}) {}

  get baseUrl(): string {
    return (this.opts.baseUrl ?? '').replace(/\/$/, '');
  }

  /**
   * Nutzer, zu dem diese Seite gehört. Alle Tabs eines Browsers teilen sich das Anmelde-Cookie: Meldet sich in einem
   * anderen Tab jemand anderes an, lehnt das Gateway Anfragen dieser Seite ab, statt sie dem falschen Konto zuzuordnen.
   */
  setUser(id: string): void {
    this.userId = id;
  }

  /** Kopfzeilen für jede Anfrage an das Gateway */
  authHeaders(): Record<string, string> {
    return {
      ...(this.opts.token ? { Authorization: `Bearer ${this.opts.token}` } : {}),
      ...(this.userId ? { 'X-BH-User': encodeURIComponent(this.userId) } : {}),
    };
  }

  private failure(message: string, status: number, data: unknown): GatewayError {
    const type = (data as any)?.error?.type;
    if (status === 409 && type === 'user_changed') this.onUserChanged?.();
    return new GatewayError(message, status, typeof type === 'string' ? type : undefined);
  }

  private async request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal, headers: Record<string, string> = {}): Promise<T> {
    const f = this.opts.fetchImpl ?? fetch;
    const res = await f(`${this.baseUrl}${path}`, {
      method,
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers, ...this.authHeaders() },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      credentials: 'include',
      signal,
    });
    const text = await res.text();
    let data: any = undefined;
    try {
      data = text ? JSON.parse(text) : undefined;
    } catch {
      data = text;
    }
    if (!res.ok) throw this.failure(data?.error?.message ?? data?.error ?? (text.slice(0, 300) || res.statusText), res.status, data);
    return data as T;
  }

  /** Liefert null, wenn nicht angemeldet. */
  async me(): Promise<GatewayUser | null> {
    try {
      return (await this.request<{ user: GatewayUser }>('GET', '/api/me')).user;
    } catch (e) {
      if (e instanceof GatewayError && e.status === 401) return null;
      throw e;
    }
  }

  loginUrl(returnTo = '/'): string {
    return `${this.baseUrl}/auth/login?returnTo=${encodeURIComponent(returnTo)}`;
  }

  logoutUrl(): string {
    return `${this.baseUrl}/auth/logout`;
  }

  config(): Promise<GatewayConfig> {
    return this.request('GET', '/api/config');
  }

  skill(name: string): Promise<Skill> {
    return this.request('GET', `/api/skills/${encodeURIComponent(name)}`);
  }

  /** unresponsive = Suchdienste, die nicht geantwortet haben; background = hinter interaktive Suchen zurückstellen */
  webSearch(query: string, limit = 8, signal?: AbortSignal, opts: { background?: boolean } = {}): Promise<{ results: WebSearchResult[]; unresponsive?: string[] }> {
    return this.request('POST', '/api/tools/web-search', { query, limit }, signal, opts.background ? { 'X-BH-Priority': 'background' } : {});
  }

  webFetch(url: string, maxChars = 50_000, signal?: AbortSignal): Promise<WebFetchResult> {
    return this.request('POST', '/api/tools/web-fetch', { url, maxChars }, signal);
  }

  ocr(data: string, mimeType: string, signal?: AbortSignal): Promise<OcrResult> {
    return this.request('POST', '/api/tools/ocr', { data, mimeType }, signal);
  }

  embed(input: string[], signal?: AbortSignal): Promise<EmbedResult> {
    return this.request('POST', '/api/tools/embed', { input }, signal);
  }

  /** Dokument an den Office-Editor geben; liefert die Einstellungen für DocsAPI.DocEditor */
  async officeOpen(bytes: Uint8Array, name: string, dark = false): Promise<{ id: string; script: string; config: Record<string, unknown> }> {
    const res = await this.officeRequest('POST', `?name=${encodeURIComponent(name)}${dark ? '&dark=1' : ''}`, bytes);
    return res.json();
  }

  /** Aktuellen Stand holen; null = nichts geändert */
  async officeSave(id: string): Promise<Uint8Array | null> {
    const res = await this.officeRequest('POST', `/${id}/save`);
    return res.status === 204 ? null : new Uint8Array(await res.arrayBuffer());
  }

  /** Word, Excel oder PowerPoint in PDF umwandeln */
  async officePdf(bytes: Uint8Array, name: string, signal?: AbortSignal): Promise<Uint8Array> {
    const res = await this.officeRequest('POST', `/pdf?name=${encodeURIComponent(name)}`, bytes, signal);
    return new Uint8Array(await res.arrayBuffer());
  }

  async officeClose(id: string): Promise<void> {
    await this.officeRequest('DELETE', `/${id}`);
  }

  // ───────────── Browser auf dem Server ─────────────

  private async browserFetch(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<Response> {
    const f = this.opts.fetchImpl ?? fetch;
    const res = await f(`${this.baseUrl}/api/browser${path}`, {
      method,
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...this.authHeaders() },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      credentials: 'include',
      signal,
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => null)) as any;
      throw this.failure(data?.error?.message ?? res.statusText, res.status, data);
    }
    return res;
  }

  /** Eigene Sitzung anlegen bzw. die laufende zurückbekommen */
  async browserOpenSession(width: number, height: number): Promise<{ id: string }> {
    return (await this.browserFetch('POST', '/session', { width, height })).json();
  }

  /** Kennung der laufenden Sitzung oder null */
  async browserSession(): Promise<{ id: string | null }> {
    return (await this.browserFetch('GET', '/session')).json();
  }

  async browserEndSession(id: string): Promise<void> {
    await this.browserFetch('DELETE', `/session/${encodeURIComponent(id)}`);
  }

  /** Lang laufender Strom mit Bildern und Zuständen (Rahmenformat in server-browser.ts) */
  browserStream(id: string, signal: AbortSignal): Promise<Response> {
    return this.browserFetch('GET', `/session/${encodeURIComponent(id)}/stream`, undefined, signal);
  }

  async browserInput(id: string, events: BrowserInput[]): Promise<BrowserInputResult> {
    return (await this.browserFetch('POST', `/session/${encodeURIComponent(id)}/input`, { events })).json();
  }

  /** Heruntergeladene Datei aus einer Browser-Sitzung abholen */
  async browserDownload(id: string, downloadId: string): Promise<ArrayBuffer> {
    return (await this.browserFetch('GET', `/session/${encodeURIComponent(id)}/download/${encodeURIComponent(downloadId)}`)).arrayBuffer();
  }

  /** Vom Nutzer gewählte Dateien in die offene Dateiauswahl der Browser-Sitzung übergeben */
  async browserUpload(id: string, files: BrowserTransferFile[]): Promise<{ names: string[] }> {
    return (await this.browserFetch('POST', `/session/${encodeURIComponent(id)}/upload`, { files })).json();
  }

  /** Aufrufe für die Werkzeuge des Agenten */
  async browserAgent<T = BrowserReply>(op: 'open' | 'read' | 'check' | 'act' | 'write' | 'fill' | 'collect' | 'download' | 'upload', body: unknown, signal?: AbortSignal): Promise<T> {
    return (await this.browserFetch('POST', `/agent/${op}`, body, signal)).json() as Promise<T>;
  }

  private async officeRequest(method: string, path: string, body?: Uint8Array, signal?: AbortSignal): Promise<Response> {
    const f = this.opts.fetchImpl ?? fetch;
    const res = await f(`${this.baseUrl}/api/office-editor${path}`, { method, headers: this.authHeaders(), body: body as BodyInit | undefined, credentials: 'include', signal });
    if (!res.ok) {
      const data = (await res.json().catch(() => null)) as any;
      throw this.failure(data?.error?.message ?? res.statusText, res.status, data);
    }
    return res;
  }

  mcpTools(server: string, signal?: AbortSignal): Promise<{ tools: McpToolInfo[] }> {
    return this.request('POST', `/api/mcp/${encodeURIComponent(server)}/tools/list`, {}, signal);
  }

  mcpCall(
    server: string,
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<{ content: { type: string; text?: string; data?: string; mimeType?: string }[]; isError?: boolean }> {
    return this.request('POST', `/api/mcp/${encodeURIComponent(server)}/tools/call`, { name, arguments: args }, signal);
  }

  command(name: string): Promise<CommandDef> {
    return this.request('GET', `/api/commands/${encodeURIComponent(name)}`);
  }

  agentDef(name: string): Promise<AgentDef> {
    return this.request('GET', `/api/agents/${encodeURIComponent(name)}`);
  }

  outputStyle(name: string): Promise<OutputStyleDef> {
    return this.request('GET', `/api/output-styles/${encodeURIComponent(name)}`);
  }

  mcpResources(server: string, signal?: AbortSignal): Promise<{ resources: McpResourceInfo[] }> {
    return this.request('POST', `/api/mcp/${encodeURIComponent(server)}/resources/list`, {}, signal);
  }

  mcpReadResource(server: string, uri: string, signal?: AbortSignal): Promise<{ contents: { uri: string; mimeType?: string; text?: string; blob?: string }[] }> {
    return this.request('POST', `/api/mcp/${encodeURIComponent(server)}/resources/read`, { uri }, signal);
  }

  mcpPrompts(server: string, signal?: AbortSignal): Promise<{ prompts: McpPromptInfo[] }> {
    return this.request('POST', `/api/mcp/${encodeURIComponent(server)}/prompts/list`, {}, signal);
  }

  mcpGetPrompt(
    server: string,
    name: string,
    args: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<{ description?: string; messages: { role: 'user' | 'assistant'; content: { type: string; text?: string } }[] }> {
    return this.request('POST', `/api/mcp/${encodeURIComponent(server)}/prompts/get`, { name, arguments: args }, signal);
  }

  // ───────────── Assistenten (geteilte, auf dem Gateway gespeicherte) ─────────────

  /** Alle für den Nutzer sichtbaren Assistenten: eigene, Abteilung, Firma (inkl. Erweiterungen) */
  assistantList(): Promise<{ assistants: AssistantDef[] }> {
    return this.request('GET', '/api/assistants');
  }

  saveAssistant(a: Omit<AssistantDef, 'source' | 'owner' | 'editable' | 'id'> & { id?: string }): Promise<AssistantDef> {
    return a.id ? this.request('PUT', `/api/assistants/${encodeURIComponent(a.id)}`, a) : this.request('POST', '/api/assistants', a);
  }

  deleteAssistant(id: string): Promise<{ ok: true }> {
    return this.request('DELETE', `/api/assistants/${encodeURIComponent(id)}`);
  }

  // ───────────── Ankündigungen (Admin) ─────────────

  setAnnouncements(announcements: Announcement[]): Promise<{ ok: true }> {
    return this.request('PUT', '/api/admin/announcements', { announcements });
  }

  // ───────────── Office-Vorlagen ─────────────

  officeTemplates(signal?: AbortSignal): Promise<{ templates: OfficeTemplate[] }> {
    return this.request('GET', '/api/templates', undefined, signal);
  }

  /** Die Datei, wie sie hochgeladen wurde (auch .dotx/.potx) */
  async officeTemplate(id: string, signal?: AbortSignal): Promise<Uint8Array> {
    const f = this.opts.fetchImpl ?? fetch;
    const res = await f(`${this.baseUrl}/api/templates/${encodeURIComponent(id)}/file`, { headers: this.authHeaders(), credentials: 'include', signal });
    if (!res.ok) {
      const data = (await res.json().catch(() => null)) as any;
      throw this.failure(data?.error?.message ?? res.statusText, res.status, data);
    }
    return new Uint8Array(await res.arrayBuffer());
  }

  /** Verwaltung: name = Dateiname mit Endung; gleicher Name und gleiche Art ersetzen die Datei */
  async uploadOfficeTemplate(name: string, bytes: Uint8Array): Promise<OfficeTemplate> {
    const f = this.opts.fetchImpl ?? fetch;
    const res = await f(`${this.baseUrl}/api/admin/templates?name=${encodeURIComponent(name)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', ...this.authHeaders() },
      body: bytes as BodyInit,
      credentials: 'include',
    });
    const data = (await res.json().catch(() => null)) as any;
    if (!res.ok) throw this.failure(data?.error?.message ?? res.statusText, res.status, data);
    return data as OfficeTemplate;
  }

  updateOfficeTemplate(id: string, patch: { name?: string; description?: string; standard?: boolean }): Promise<OfficeTemplate> {
    return this.request('PATCH', `/api/admin/templates/${encodeURIComponent(id)}`, patch);
  }

  deleteOfficeTemplate(id: string): Promise<{ ok: true }> {
    return this.request('DELETE', `/api/admin/templates/${encodeURIComponent(id)}`);
  }

  // ───────────── Bilder und Sprache ─────────────

  generateImage(prompt: string, opts: { size?: string; signal?: AbortSignal } = {}): Promise<ImageResult> {
    return this.request('POST', '/api/tools/image', { prompt, size: opts.size }, opts.signal);
  }

  /** Audio (base64, z. B. audio/webm) → Text */
  transcribe(data: string, mimeType: string, language = 'de', signal?: AbortSignal): Promise<{ text: string }> {
    return this.request('POST', '/api/tools/transcribe', { data, mimeType, language }, signal);
  }

  /** Text → Audio (base64) */
  speech(text: string, opts: { voice?: string; signal?: AbortSignal } = {}): Promise<{ data: string; mimeType: string }> {
    return this.request('POST', '/api/tools/speech', { text, voice: opts.voice }, opts.signal);
  }

  /** Persönliche Daten (Gedächtnis, Einstellungen) serverseitig ablegen */
  getUserData<T = unknown>(key: string): Promise<{ value: T | null }> {
    return this.request('GET', `/api/user-data/${encodeURIComponent(key)}`);
  }

  putUserData(key: string, value: unknown): Promise<{ ok: true }> {
    return this.request('PUT', `/api/user-data/${encodeURIComponent(key)}`, { value });
  }

  // ───────────── Wissenssammlungen ─────────────

  knowledgeBases(): Promise<{ bases: KnowledgeBase[] }> {
    return this.request('GET', '/api/knowledge');
  }

  createKnowledgeBase(input: {
    name: string;
    description?: string;
    visibility: KnowledgeVisibility;
    defaultRole?: 'reader' | 'editor';
    members?: KnowledgeMember[];
  }): Promise<KnowledgeBase> {
    return this.request('POST', '/api/knowledge', input);
  }

  updateKnowledgeBase(
    id: string,
    input: Partial<{ name: string; description: string; visibility: KnowledgeVisibility; defaultRole: 'reader' | 'editor'; members: KnowledgeMember[] }>,
  ): Promise<KnowledgeBase> {
    return this.request('PATCH', `/api/knowledge/${encodeURIComponent(id)}`, input);
  }

  deleteKnowledgeBase(id: string): Promise<{ ok: true }> {
    return this.request('DELETE', `/api/knowledge/${encodeURIComponent(id)}`);
  }

  knowledgeEntries(baseId: string, q?: string): Promise<{ entries: KnowledgeEntrySummary[] }> {
    return this.request('GET', `/api/knowledge/${encodeURIComponent(baseId)}/entries${q ? `?q=${encodeURIComponent(q)}` : ''}`);
  }

  knowledgeEntry(baseId: string, entryId: string): Promise<KnowledgeEntry> {
    return this.request('GET', `/api/knowledge/${encodeURIComponent(baseId)}/entries/${encodeURIComponent(entryId)}`);
  }

  saveKnowledgeEntry(
    baseId: string,
    input: { title: string; content: string; tags?: string[]; source?: string },
    entryId?: string,
  ): Promise<KnowledgeEntry> {
    return entryId
      ? this.request('PUT', `/api/knowledge/${encodeURIComponent(baseId)}/entries/${encodeURIComponent(entryId)}`, input)
      : this.request('POST', `/api/knowledge/${encodeURIComponent(baseId)}/entries`, input);
  }

  deleteKnowledgeEntry(baseId: string, entryId: string): Promise<{ ok: true }> {
    return this.request('DELETE', `/api/knowledge/${encodeURIComponent(baseId)}/entries/${encodeURIComponent(entryId)}`);
  }

  /** Hochgeladene Dateien einer Sammlung */
  knowledgeFiles(baseId: string): Promise<{ files: KnowledgeFile[] }> {
    return this.request('GET', `/api/knowledge/${encodeURIComponent(baseId)}/files`);
  }

  /** Alle Einträge einer Datei auf einmal speichern. Gibt es sie schon, antwortet das Gateway ohne `replace` mit 409 (file_exists). */
  saveKnowledgeFile(baseId: string, input: { name: string; entries: { title: string; content: string }[]; replace?: boolean }, signal?: AbortSignal): Promise<KnowledgeFile> {
    return this.request('PUT', `/api/knowledge/${encodeURIComponent(baseId)}/files`, input, signal);
  }

  deleteKnowledgeFile(baseId: string, name: string): Promise<{ ok: true }> {
    return this.request('DELETE', `/api/knowledge/${encodeURIComponent(baseId)}/files?name=${encodeURIComponent(name)}`);
  }

  searchKnowledge(query: string, opts: { baseIds?: string[]; limit?: number } = {}, signal?: AbortSignal): Promise<{ results: KnowledgeSearchResult[] }> {
    return this.request('POST', '/api/knowledge/search', { query, ...opts }, signal);
  }

  /** Kollegen suchen (zum Teilen); kennt alle Nutzer, die sich schon einmal angemeldet haben */
  searchUsers(q: string): Promise<{ users: DirectoryUser[] }> {
    return this.request('GET', `/api/users?q=${encodeURIComponent(q)}`);
  }

  /** Eigener Verbrauch von heute (nur der eigene Wert, nie fremde) */
  ownUsage(): Promise<OwnUsage> {
    return this.request('GET', '/api/me/usage');
  }

  /** Rückmeldung zu einer Antwort; ohne case nur Zähler. caseStored: false, wenn der Fall nicht gespeichert wurde (abgeschaltet, Obergrenze) */
  async feedback(body: FeedbackBody): Promise<{ caseStored?: boolean }> {
    const res = await this.request<{ caseStored?: boolean } | undefined>('POST', '/api/feedback', body);
    return res && typeof res === 'object' ? res : {};
  }

  /** Verwaltung: Summen der Rückmeldungen */
  feedbackSummary(days?: number): Promise<FeedbackSummary> {
    return this.request('GET', `/api/admin/feedback/summary${days ? `?days=${days}` : ''}`);
  }

  /** Verwaltung: eingereichte Fälle */
  feedbackCases(): Promise<{ cases: FeedbackCase[] }> {
    return this.request('GET', '/api/admin/feedback/cases');
  }

  updateFeedbackCase(id: string, status: FeedbackCaseStatus): Promise<{ ok: true }> {
    return this.request('PATCH', `/api/admin/feedback/cases/${encodeURIComponent(id)}`, { status });
  }

  deleteFeedbackCase(id: string): Promise<{ ok: true }> {
    return this.request('DELETE', `/api/admin/feedback/cases/${encodeURIComponent(id)}`);
  }

  /** Nutzungsereignis (nur Metadaten, keine Inhalte) */
  track(event: { type: string; tool?: string; ok?: boolean; durationMs?: number }): Promise<void> {
    return this.request<void>('POST', '/api/events', event).catch(() => undefined);
  }
}
