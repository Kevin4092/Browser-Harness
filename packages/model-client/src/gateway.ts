/**
 * Vertrag zwischen Clients (Web, Office-Add-in, Evals) und dem Gateway.
 * Das Gateway (apps/gateway) implementiert genau diese Endpunkte.
 */
import type { ModelProfile } from './types.js';

export interface GatewayUser {
  id: string;
  name: string;
  email?: string;
  department?: string;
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

export interface McpServerInfo {
  name: string;
  description: string;
}

export interface McpToolInfo {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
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
  features: { webSearch: boolean; webFetch: boolean; ocr: boolean; embeddings: boolean; convert: boolean; mcp: boolean };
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

export interface ConvertResult {
  data: string; // base64
  filename: string;
  mimeType: string;
}

export class GatewayError extends Error {
  constructor(
    message: string,
    public status: number,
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
  constructor(private opts: GatewayClientOptions = {}) {}

  get baseUrl(): string {
    return (this.opts.baseUrl ?? '').replace(/\/$/, '');
  }

  authHeaders(): Record<string, string> {
    return this.opts.token ? { Authorization: `Bearer ${this.opts.token}` } : {};
  }

  private async request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const f = this.opts.fetchImpl ?? fetch;
    const res = await f(`${this.baseUrl}${path}`, {
      method,
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...this.authHeaders() },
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
    if (!res.ok) throw new GatewayError(data?.error?.message ?? data?.error ?? (text.slice(0, 300) || res.statusText), res.status);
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

  webSearch(query: string, limit = 8, signal?: AbortSignal): Promise<{ results: WebSearchResult[] }> {
    return this.request('POST', '/api/tools/web-search', { query, limit }, signal);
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

  convert(data: string, filename: string, to: string, signal?: AbortSignal): Promise<ConvertResult> {
    return this.request('POST', '/api/tools/convert', { data, filename, to }, signal);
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

  /** Persönliche Daten (Gedächtnis, Einstellungen) serverseitig ablegen */
  getUserData<T = unknown>(key: string): Promise<{ value: T | null }> {
    return this.request('GET', `/api/user-data/${encodeURIComponent(key)}`);
  }

  putUserData(key: string, value: unknown): Promise<{ ok: true }> {
    return this.request('PUT', `/api/user-data/${encodeURIComponent(key)}`, { value });
  }

  /** Nutzungsereignis (nur Metadaten, keine Inhalte) */
  track(event: { type: string; tool?: string; ok?: boolean; durationMs?: number }): Promise<void> {
    return this.request<void>('POST', '/api/events', event).catch(() => undefined);
  }
}
