/**
 * Konfiguration des Gateways.
 *
 * Quelle: JSON-Datei (Pfad über BH_CONFIG, sonst apps/gateway/config.json, falls vorhanden)
 * plus Umgebungsvariablen für Geheimnisse. In Zeichenketten der Datei wird `${NAME}` durch
 * die Umgebungsvariable NAME ersetzt, damit Schlüssel nicht in der Datei stehen müssen.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { profileFor, type Announcement, type HookDef, type ModelProfile, type PermissionRuleSet, type PolicyRule } from '@bh/model-client';

import { resolveProviders, type AuthProvider } from './auth-config.js';
import { validateHooks, validatePermissions } from './extensions.js';
import { validateAnnouncements } from './announcements.js';
import type { PluginModel } from './plugins.js';
import { resolveServerBrowser, type ServerBrowserConfig } from './server-browser/config.js';

const here = path.dirname(fileURLToPath(import.meta.url));
/** Ordner apps/gateway */
export const GATEWAY_DIR = path.resolve(here, '..');
/** Wurzel des Monorepos */
export const REPO_DIR = path.resolve(GATEWAY_DIR, '..', '..');

export const TEST_MODEL_ID = 'testmodell';

export interface ModelEntry {
  id: string;
  label: string;
  /** Upstream-Basis-URL (OpenAI-kompatibel, z. B. http://vllm:8000/v1); leer beim Testmodell */
  baseUrl?: string;
  apiKey?: string;
  /** Modellname gegenüber dem Upstream (Standard: id) */
  upstreamModel: string;
  headers: Record<string, string>;
  profile: ModelProfile;
  isTest: boolean;
  /** Gruppen oder Abteilungen, die dieses Modell nutzen dürfen; leer = alle */
  allowedGroups?: string[];
  /** Nur bei Modellen aus Plugins (plugins.ts) */
  external?: boolean;
  allowed?: PluginModel['allowed'];
  send?: PluginModel['send'];
}

export interface ServiceToken {
  name: string;
  token: string;
  roles: string[];
  department?: string;
  groups?: string[];
}

export interface McpServerConfig {
  name: string;
  description: string;
  url: string;
  headers: Record<string, string>;
}

export interface ResolvedConfig {
  host: string;
  port: number;
  publicUrl: string;
  /** Ordner für die SQLite-Datei; ":memory:" für Tests */
  dataDir: string;
  /** PostgreSQL statt SQLite; fehlt = SQLite in dataDir. Enthält Zugangsdaten: nie ausgeben. */
  database?: { url: string; schema?: string; poolMax: number };
  logRequests: boolean;
  sessionSecret: string;
  sessionHours: number;
  auth: {
    mode: 'dev' | 'oidc';
    /** Leer im Entwicklungsmodus; bei mehreren zeigt /auth/login eine Auswahl */
    providers: AuthProvider[];
  };
  serviceTokens: ServiceToken[];
  models: ModelEntry[];
  defaultModel: string;
  smallModel?: string;
  instructions: {
    company?: string;
    companyFile?: string;
    departments: Record<string, string>;
    departmentFiles: Record<string, string>;
  };
  policies: PolicyRule[];
  skillsDir: string;
  extensionsDir: string;
  /** Firmenweite Berechtigungsregeln und Hooks (gelten für alle) */
  permissions: PermissionRuleSet;
  hooks: HookDef[];
  planModel?: string;
  mcpServers: McpServerConfig[];
  searxngUrl?: string;
  embedding?: { baseUrl: string; apiKey?: string; model: string; headers: Record<string, string> };
  ocr?: {
    adapter: 'openai-vision' | 'http';
    baseUrl?: string;
    apiKey?: string;
    model?: string;
    prompt: string;
    url?: string;
    headers: Record<string, string>;
  };
  images?: { baseUrl: string; apiKey?: string; model: string; size: string; tokenCost: number; headers: Record<string, string> };
  stt?: { baseUrl: string; apiKey?: string; model: string; headers: Record<string, string> };
  tts?: { baseUrl: string; apiKey?: string; model: string; voice: string; headers: Record<string, string> };
  /** Modelle und Dienste dürfen in der Verwaltung geändert werden; false = nur diese Datei gilt */
  editServices: boolean;
  announcements: Announcement[];
  /**
   * Office-Editor (Euro-Office Document Server): url aus Sicht des Browsers, internalUrl aus Sicht des Gateways,
   * gatewayUrl = Adresse des Gateways aus Sicht des Editors
   */
  officeEditor?: { url: string; internalUrl: string; gatewayUrl: string; secret: string };
  /** Browser auf dem Server neben dem Chat; fehlt = Funktion aus */
  serverBrowser?: ServerBrowserConfig;
  webFetch: { allowlist: string[]; blocklist: string[]; maxBytes: number; timeoutMs: number; maxRedirects: number };
  quotas: {
    /** 0 = unbegrenzt */
    tokensPerDayPerUser: number;
    maxConcurrent: number;
    maxConcurrentPerUser: number;
    maxQueue: number;
    /** Höchstens so viele wartende Anfragen je Nutzer */
    maxQueuePerUser: number;
    maxWaitMs: number;
    /** Höchstens so viele Plätze für Hintergrundanfragen aller Nutzer zusammen */
    maxConcurrentBackground: number;
  };
  /** Zwischenspeicher und Mindestabstand der ausgehenden Websuchen */
  webSearch: { cacheMinutes: number; minIntervalMs: number };
  /** Tiefe Recherche: gleichzeitige Modellanfragen je Lauf (1 oder 2) */
  research: { parallel: number };
  limits: { chatBodyBytes: number; jsonBodyBytes: number; fileBodyBytes: number; userDataBytes: number; /** Office-Editor: Dokumente im Arbeitsspeicher, alle zusammen */ officeHeldBytes: number };
  static: { webDir: string; officeDir: string; /** Hausschriften (ttf/otf) */ fontsDir: string; pyodideDir: string };
  cors: { origins: string[] };
  security: { officeScriptSrc: string[] };
  stats: { minGroupSize: number; retentionDays: number };
  /**
   * Rückmeldungen: eingereichte Fälle verfallen nach so vielen Tagen (Zähler folgen stats.retentionDays).
   * casesEnabled: Fälle (Frage und Antwort) dürfen eingereicht werden; Vorgabe aus, das anonyme Zählen bleibt an.
   */
  feedback: { caseRetentionDays: number; casesEnabled: boolean };
  testModel: { enabled: boolean; chunkDelayMs: number };
  upstreamTimeoutMs: number;
}

type Raw = Record<string, any>;

function expandEnv(value: unknown, env: NodeJS.ProcessEnv): unknown {
  if (typeof value === 'string') return value.replace(/\$\{([A-Za-z0-9_]+)\}/g, (_m, n: string) => env[n] ?? '');
  if (Array.isArray(value)) return value.map((v) => expandEnv(v, env));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, expandEnv(v, env)]));
  }
  return value;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function strList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim()) : [];
}

function strMap(v: unknown): Record<string, string> {
  if (!v || typeof v !== 'object') return {};
  return Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === 'string')) as Record<string, string>;
}

const svc = (v: any): boolean => !!v && typeof v === 'object' && !!str(v.baseUrl);

function resolvePath(base: string, p: unknown, fallback: string): string {
  const s = str(p);
  return s ? path.resolve(base, s) : fallback;
}

export type ModelSettings = Pick<ResolvedConfig, 'models' | 'defaultModel' | 'smallModel' | 'planModel'> & { testEnabled: boolean };

/** Modelle samt Auswahl; auch für die Einstellungen aus der Verwaltung (services.ts) */
export function resolveModels(raw: Raw): ModelSettings {
  const models: ModelEntry[] = [];
  for (const m of Array.isArray(raw.models) ? (raw.models as Raw[]) : []) {
    const id = str(m.id);
    if (!id) throw new Error('Jedes Modell in der Konfiguration braucht eine "id".');
    if (id === TEST_MODEL_ID) continue;
    const profile = profileFor(id, { ...(m.profile ?? {}), ...(str(m.label) ? { label: str(m.label)! } : {}) });
    const allowedGroups = strList(m.allowedGroups);
    models.push({
      id,
      label: profile.label,
      baseUrl: str(m.baseUrl)?.replace(/\/$/, ''),
      apiKey: str(m.apiKey),
      upstreamModel: str(m.model) ?? str(m.upstreamModel) ?? id,
      headers: strMap(m.headers),
      profile,
      isTest: false,
      ...(allowedGroups.length ? { allowedGroups } : {}),
    });
  }
  const testEnabled = raw.testModel?.enabled !== false;
  if (testEnabled || models.length === 0) {
    const profile = profileFor(TEST_MODEL_ID, raw.testModel?.profile);
    models.push({ id: TEST_MODEL_ID, label: profile.label, upstreamModel: TEST_MODEL_ID, headers: {}, profile, isTest: true });
  }
  const known = (v: unknown): string | undefined => models.find((m) => m.id === str(v))?.id;
  return { models, defaultModel: known(raw.defaultModel) ?? models[0]!.id, smallModel: known(raw.smallModel), planModel: known(raw.planModel), testEnabled };
}

export type ServiceSettings = Pick<ResolvedConfig, 'embedding' | 'ocr' | 'images' | 'stt' | 'tts' | 'searxngUrl' | 'mcpServers'>;

/** Zusatzdienste; auch für die Einstellungen aus der Verwaltung (services.ts) */
export function resolveServices(raw: Raw): ServiceSettings {
  const ocrRaw: Raw | undefined = raw.ocr && typeof raw.ocr === 'object' ? raw.ocr : undefined;
  return {
    mcpServers: (Array.isArray(raw.mcpServers) ? (raw.mcpServers as Raw[]) : [])
      .filter((s) => str(s.name) && str(s.url))
      .map((s) => ({ name: str(s.name)!, description: str(s.description) ?? '', url: str(s.url)!, headers: strMap(s.headers) })),
    searxngUrl: str(raw.searxngUrl)?.replace(/\/$/, ''),
    embedding:
      svc(raw.embedding)
        ? { baseUrl: str(raw.embedding.baseUrl)!.replace(/\/$/, ''), apiKey: str(raw.embedding.apiKey), model: str(raw.embedding.model) ?? 'embedding', headers: strMap(raw.embedding.headers) }
        : undefined,
    ocr:
      ocrRaw && (str(ocrRaw.baseUrl) || str(ocrRaw.url))
        ? {
            adapter: ocrRaw.adapter === 'http' ? 'http' : 'openai-vision',
            baseUrl: str(ocrRaw.baseUrl)?.replace(/\/$/, ''),
            apiKey: str(ocrRaw.apiKey),
            model: str(ocrRaw.model),
            prompt:
              str(ocrRaw.prompt) ??
              'Lies den gesamten Text im Bild und gib ihn originalgetreu wieder, in natürlicher Lesereihenfolge. Tabellen als Markdown-Tabelle. Keine Erklärungen, nur der Text.',
            url: str(ocrRaw.url),
            headers: strMap(ocrRaw.headers),
          }
        : undefined,
    images: svc(raw.images) ? { baseUrl: str(raw.images.baseUrl)!.replace(/\/$/, ''), apiKey: str(raw.images.apiKey), model: str(raw.images.model) ?? 'image', size: str(raw.images.size) ?? '1024x1024', tokenCost: num(raw.images.tokenCost, 1000), headers: strMap(raw.images.headers) } : undefined,
    stt: svc(raw.stt) ? { baseUrl: str(raw.stt.baseUrl)!.replace(/\/$/, ''), apiKey: str(raw.stt.apiKey), model: str(raw.stt.model) ?? 'whisper-1', headers: strMap(raw.stt.headers) } : undefined,
    tts: svc(raw.tts) ? { baseUrl: str(raw.tts.baseUrl)!.replace(/\/$/, ''), apiKey: str(raw.tts.apiKey), model: str(raw.tts.model) ?? 'tts-1', voice: str(raw.tts.voice) ?? 'alloy', headers: strMap(raw.tts.headers) } : undefined,
  };
}

/** Wandelt die rohe Konfiguration in die geprüfte, vollständige Form um. */
export function resolveConfig(rawIn: Raw = {}, baseDir: string = GATEWAY_DIR, envIn: NodeJS.ProcessEnv = process.env): ResolvedConfig {
  const env = envIn;
  const raw = expandEnv(rawIn, env) as Raw;

  const port = Number(env.BH_PORT) || num(raw.port, 8787);
  const publicUrl = (env.BH_PUBLIC_URL || str(raw.publicUrl) || `http://localhost:${port}`).replace(/\/$/, '');
  const authRaw: Raw = raw.auth ?? {};
  const mode = authMode(env.BH_AUTH_MODE || authRaw.mode);

  const sessionSecret = env.BH_SESSION_SECRET || str(raw.sessionSecret) || '';
  if (mode === 'oidc' && sessionSecret.length < 32) {
    throw new Error('Für die OIDC-Anmeldung muss BH_SESSION_SECRET (mindestens 32 Zeichen) gesetzt sein, z. B. mit `openssl rand -hex 32`.');
  }

  const { models, defaultModel, smallModel, planModel, testEnabled } = resolveModels(raw);
  const q: Raw = raw.quotas ?? {};
  const l: Raw = raw.limits ?? {};
  const wf: Raw = raw.webFetch ?? {};
  const st: Raw = raw.static ?? {};

  const cfg: ResolvedConfig = {
    host: env.BH_HOST || str(raw.host) || (mode === 'oidc' ? '0.0.0.0' : '127.0.0.1'),
    port,
    publicUrl,
    dataDir: env.BH_DATA_DIR ? path.resolve(env.BH_DATA_DIR) : str(raw.dataDir) === ':memory:' ? ':memory:' : resolvePath(baseDir, raw.dataDir, path.join(GATEWAY_DIR, 'data')),
    database: resolveDatabase(raw.database, env),
    logRequests: raw.logRequests !== false,
    sessionSecret,
    sessionHours: num(authRaw.sessionHours, 8),
    auth: {
      mode,
      providers: mode === 'oidc' ? resolveProviders(authRaw, env) : [],
    },
    serviceTokens: (Array.isArray(raw.serviceTokens) ? (raw.serviceTokens as Raw[]) : [])
      .filter((t) => str(t.token) && str(t.token)!.length >= 16)
      .map((t) => {
        const groups = strList(t.groups);
        return { name: str(t.name) ?? 'dienst', token: str(t.token)!, roles: strList(t.roles), department: str(t.department), ...(groups.length ? { groups } : {}) };
      }),
    models,
    defaultModel,
    smallModel,
    instructions: {
      company: str(raw.instructions?.company),
      companyFile: raw.instructions?.companyFile ? resolvePath(baseDir, raw.instructions.companyFile, '') : undefined,
      departments: strMap(raw.instructions?.departments),
      departmentFiles: Object.fromEntries(Object.entries(strMap(raw.instructions?.departmentFiles)).map(([k, v]) => [k, path.resolve(baseDir, v)])),
    },
    policies: Array.isArray(raw.policies) ? (raw.policies as PolicyRule[]) : [],
    skillsDir: resolvePath(baseDir, raw.skillsDir, path.join(GATEWAY_DIR, 'skills')),
    extensionsDir: resolvePath(baseDir, raw.extensionsDir, path.join(GATEWAY_DIR, 'extensions')),
    permissions: validatePermissions(raw.permissions),
    hooks: validateHooks(raw.hooks, 'Firma'),
    planModel,
    ...resolveServices({ ...raw, searxngUrl: env.BH_SEARXNG_URL || raw.searxngUrl }),
    editServices: raw.editServices !== false,
    announcements: validateAnnouncements(raw.announcements) ?? [],
    officeEditor: resolveOfficeEditor(raw.officeEditor, publicUrl, env),
    serverBrowser: resolveServerBrowser(raw.serverBrowser, env),
    webFetch: {
      allowlist: strList(wf.allowlist),
      blocklist: strList(wf.blocklist),
      maxBytes: num(wf.maxBytes, 5 * 1024 * 1024),
      timeoutMs: num(wf.timeoutMs, 15_000),
      maxRedirects: num(wf.maxRedirects, 5),
    },
    quotas: {
      tokensPerDayPerUser: num(q.tokensPerDayPerUser, 0),
      maxConcurrent: Math.max(1, num(q.maxConcurrent, 8)),
      maxConcurrentPerUser: Math.max(1, num(q.maxConcurrentPerUser, 4)),
      maxQueue: Math.max(0, num(q.maxQueue, 200)),
      maxQueuePerUser: Math.max(1, num(q.maxQueuePerUser, 20)),
      maxWaitMs: num(q.maxWaitMs, 10 * 60_000),
      maxConcurrentBackground: Math.min(Math.max(1, num(q.maxConcurrent, 8)), Math.max(1, Math.floor(num(q.maxConcurrentBackground, Math.max(1, num(q.maxConcurrent, 8)) / 2)))),
    },
    webSearch: { cacheMinutes: Math.max(0, num(raw.webSearch?.cacheMinutes, 10)), minIntervalMs: Math.max(0, num(raw.webSearch?.minIntervalMs, 1500)) },
    research: { parallel: Math.min(2, Math.max(1, Math.floor(num(raw.research?.parallel, 1)))) },
    limits: {
      chatBodyBytes: num(l.chatBodyBytes, 32 * 1024 * 1024),
      jsonBodyBytes: num(l.jsonBodyBytes, 2 * 1024 * 1024),
      fileBodyBytes: num(l.fileBodyBytes, 40 * 1024 * 1024),
      userDataBytes: num(l.userDataBytes, 1024 * 1024),
      officeHeldBytes: num(l.officeHeldBytes, 512 * 1024 * 1024),
    },
    static: {
      webDir: resolvePath(baseDir, st.webDir, path.join(REPO_DIR, 'apps', 'web', 'dist')),
      officeDir: resolvePath(baseDir, st.officeDir, path.join(REPO_DIR, 'apps', 'office-addin', 'dist')),
      fontsDir: resolvePath(baseDir, env.BH_FONTS_DIR || st.fontsDir, path.join(REPO_DIR, 'deploy', 'schriften')),
      pyodideDir: resolvePath(baseDir, env.BH_PYODIDE_DIR || st.pyodideDir, path.join(REPO_DIR, 'packages', 'sandbox', 'pyodide')),
    },
    cors: { origins: strList(raw.cors?.origins) },
    security: { officeScriptSrc: raw.security?.officeScriptSrc ? strList(raw.security.officeScriptSrc) : ['https://appsforoffice.microsoft.com'] },
    stats: { minGroupSize: num(raw.stats?.minGroupSize, 5), retentionDays: num(raw.stats?.retentionDays, 400) },
    feedback: { caseRetentionDays: Math.max(1, Math.round(num(raw.feedback?.caseRetentionDays, 180))), casesEnabled: raw.feedback?.casesEnabled === true },
    testModel: { enabled: testEnabled, chunkDelayMs: num(raw.testModel?.chunkDelayMs, 25) },
    upstreamTimeoutMs: num(raw.upstreamTimeoutMs, 120_000),
  };
  // Im Entwicklungsmodus ist jeder Administrator: außerhalb des eigenen Rechners nur ausdrücklich
  if (mode === 'dev' && !isLoopbackHost(cfg.host) && env.BH_DEV_OFFEN !== '1') {
    throw new Error(
      `Der Entwicklungsmodus meldet jeden ohne Passwort als Administrator an und startet deshalb nicht auf "${cfg.host}". Richte die Anmeldung ein (BH_AUTH_MODE=oidc) oder nutze 127.0.0.1. Nur wenn wirklich jeder im Netz Zugriff haben darf: BH_DEV_OFFEN=1.`,
    );
  }
  return cfg;
}

/** BH_DATABASE_URL geht vor "database.url". Die Meldungen nennen den Wert nie. */
function resolveDatabase(raw: Raw | undefined, env: NodeJS.ProcessEnv): ResolvedConfig['database'] {
  const url = str(env.BH_DATABASE_URL) ?? str(raw?.url);
  if (!url) {
    // Ein leer aufgelöstes ${…} darf nicht still auf eine leere SQLite-Datei umschalten
    if (raw && 'url' in raw) throw new Error('"database.url" ist leer. Setz die Umgebungsvariable oder entferne den Eintrag "database" (dann SQLite).');
    return undefined;
  }
  let protocol = '';
  try {
    protocol = new URL(url).protocol;
  } catch {
    /* gleich unten abgelehnt */
  }
  if (protocol !== 'postgres:' && protocol !== 'postgresql:') {
    throw new Error('Die Datenbankadresse (BH_DATABASE_URL bzw. "database.url") muss mit postgres:// beginnen; Sonderzeichen im Passwort gehören URL-kodiert.');
  }
  return { url, schema: str(env.BH_DATABASE_SCHEMA) ?? str(raw?.schema), poolMax: Math.max(2, Math.floor(num(raw?.poolMax, 10))) };
}

/** Nur "dev" oder "oidc"; ein Tippfehler darf nie still die Anmeldung abschalten. */
function authMode(v: unknown): 'dev' | 'oidc' {
  if (v === undefined || v === null || v === '') return 'dev';
  const s = typeof v === 'string' ? v.trim().toLowerCase() : v;
  if (s === 'dev' || s === 'oidc') return s;
  throw new Error(`Unbekannter Anmeldemodus ${JSON.stringify(v)}: BH_AUTH_MODE bzw. "auth.mode" muss "dev" oder "oidc" sein.`);
}

export function isLoopbackHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h.endsWith('.localhost') || h === '::1' || /^127(\.\d{1,3}){3}$/.test(h);
}

function resolveOfficeEditor(raw: Raw | undefined, publicUrl: string, env: NodeJS.ProcessEnv): ResolvedConfig['officeEditor'] {
  const url = (env.BH_OFFICE_URL || str(raw?.url))?.replace(/\/$/, '');
  if (!url) return undefined;
  const secret = env.BH_OFFICE_JWT_SECRET || str(raw?.secret) || '';
  if (secret.length < 32) throw new Error('Office-Editor: Das gemeinsame Geheimnis (BH_OFFICE_JWT_SECRET) braucht mindestens 32 Zeichen, z. B. aus "openssl rand -hex 32".');
  const clean = (v: string | undefined, fallback: string) => (v || fallback).replace(/\/$/, '');
  return { url, secret, internalUrl: clean(env.BH_OFFICE_INTERNAL_URL || str(raw?.internalUrl), url), gatewayUrl: clean(env.BH_OFFICE_GATEWAY_URL || str(raw?.gatewayUrl), publicUrl) };
}

/** Lädt die Konfiguration aus BH_CONFIG bzw. apps/gateway/config.json (falls vorhanden). */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): ResolvedConfig {
  const file = env.BH_CONFIG ? path.resolve(env.BH_CONFIG) : path.join(GATEWAY_DIR, 'config.json');
  let raw: Raw = {};
  if (fs.existsSync(file)) {
    try {
      raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      throw new Error(`Konfigurationsdatei ${file} ist kein gültiges JSON: ${(e as Error).message}`);
    }
  } else if (env.BH_CONFIG) {
    throw new Error(`Konfigurationsdatei ${file} nicht gefunden.`);
  }
  return resolveConfig(raw, path.dirname(file), env);
}

/** Liest eine Anweisungsdatei; fehlende Datei = kein Text. */
export function readTextFile(file: string | undefined): string | undefined {
  if (!file) return undefined;
  try {
    const t = fs.readFileSync(file, 'utf8').trim();
    return t || undefined;
  } catch {
    return undefined;
  }
}
