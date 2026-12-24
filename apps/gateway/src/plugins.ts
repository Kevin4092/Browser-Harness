/**
 * Plugins: eigener Servercode des Betreibers aus einem Ordner außerhalb des Quellcodes (BH_PLUGINS_DIR).
 * Ein Plugin kann Modelle anbieten, Seiten unter /plugins/<name>/ ausliefern und kleine Werte speichern.
 * Plugins sind vertrauenswürdiger Code mit allen Rechten des Gateways. Siehe docs/PLUGINS.md.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { profileFor, type GatewayUser, type ModelProfile } from '@bh/model-client';
import type { ModelEntry, ResolvedConfig } from './config.js';
import { errorBody, type AppEnv } from './context.js';

/** Version der Schnittstelle; steigt nur bei unverträglichen Änderungen */
export const PLUGIN_API = 1;

const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const KEY = /^[A-Za-z0-9_.:-]{1,64}$/;
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;
const MAX_VALUE = 64 * 1024;
const START_TIMEOUT_MS = 10_000;

export interface ModelRequest {
  /** Anfrage im OpenAI-Format (/chat/completions); "model" ist schon der Name beim Anbieter */
  body: Record<string, unknown>;
  user: GatewayUser;
  /** Abbruch durch den Nutzer oder Zeitüberschreitung: an fetch weiterreichen */
  signal: AbortSignal;
}

export interface PluginModel {
  id: string;
  label: string;
  /** Name beim Anbieter (Standard: id) */
  model?: string;
  profile?: Partial<ModelProfile>;
  /** Daten verlassen das Haus. Standard: true; die Bezeichnung bekommt dann den Zusatz "extern". */
  external?: boolean;
  /** Wer darf das Modell sehen und nutzen? Ohne Angabe: alle Angemeldeten */
  allowed?: (user: GatewayUser) => boolean;
  /** Führt die Anfrage aus und liefert eine Antwort im OpenAI-Format (JSON, SSE oder {"error":{"message"}}) */
  send: (request: ModelRequest) => Promise<Response>;
}

export interface PluginStorage {
  get(key: string): Promise<string | null>;
  /** secret: verschlüsselt ablegen (braucht BH_PLUGINS_KEY) */
  set(key: string, value: string, options?: { secret?: boolean }): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface PluginRequestInfo {
  user: GatewayUser;
  isAdmin: boolean;
  /** Pfad hinter /plugins/<name>, beginnt mit "/" */
  path: string;
}

export type PluginHandler = (request: Request, info: PluginRequestInfo) => Response | Promise<Response>;

export interface PluginApi {
  name: string;
  apiVersion: number;
  addModel(model: PluginModel): void;
  /** Seiten und Endpunkte unter /plugins/<name>/. access "admin" (Standard) oder "user" (alle Angemeldeten) */
  serve(handler: PluginHandler, options?: { access?: 'admin' | 'user' }): void;
  storage: PluginStorage;
  log(message: string): void;
}

export interface LoadedPlugin {
  name: string;
  version: string;
  models: ModelEntry[];
  handler?: PluginHandler;
  access: 'admin' | 'user';
}

// ───────────── Speicher ─────────────

interface Stored {
  v: string;
  secret?: boolean;
}

/** Eine JSON-Datei je Plugin; file = undefined hält die Werte nur im Arbeitsspeicher. */
export function createStorage(plugin: string, file: string | undefined, secretKey: string | undefined): PluginStorage {
  let memory: Record<string, Stored> = {};
  let queue: Promise<unknown> = Promise.resolve();
  const read = async (): Promise<Record<string, Stored>> => {
    if (!file) return memory;
    try {
      return JSON.parse(await fs.promises.readFile(file, 'utf8')) as Record<string, Stored>;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw new Error('Der Plugin-Speicher ist nicht lesbar.');
    }
  };
  const write = async (all: Record<string, Stored>) => {
    if (!file) {
      memory = all;
      return;
    }
    await fs.promises.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.neu`;
    await fs.promises.writeFile(tmp, JSON.stringify(all), { mode: 0o600 });
    await fs.promises.rename(tmp, file);
  };
  // Änderungen nacheinander, damit sich zwei nicht überschreiben
  const change = (edit: (all: Record<string, Stored>) => void): Promise<void> => {
    const next = queue.then(async () => {
      const all = await read();
      edit(all);
      await write(all);
    });
    queue = next.catch(() => undefined);
    return next;
  };
  const check = (key: string) => {
    if (!KEY.test(key)) throw new Error('Ungültiger Speicherschlüssel.');
  };
  const cipherKey = (): Buffer => {
    if (!secretKey || secretKey.length < 32) {
      throw new Error('Zum Speichern von Geheimnissen muss BH_PLUGINS_KEY (mindestens 32 Zeichen) gesetzt sein, z. B. aus "openssl rand -hex 32".');
    }
    return Buffer.from(crypto.hkdfSync('sha256', secretKey, 'browser-harness', 'plugin-speicher', 32));
  };
  // Plugin und Schlüsselname sind mit geprüft: Ein Wert lässt sich nicht an eine andere Stelle kopieren
  const aad = (key: string) => Buffer.from(`${plugin}\0${key}`);

  return {
    async get(key) {
      check(key);
      await queue;
      const entry = (await read())[key];
      if (!entry) return null;
      if (!entry.secret) return entry.v;
      const raw = Buffer.from(entry.v, 'base64');
      const k = cipherKey();
      try {
        const d = crypto.createDecipheriv('aes-256-gcm', k, raw.subarray(0, 12), { authTagLength: 16 });
        d.setAAD(aad(key));
        d.setAuthTag(raw.subarray(12, 28));
        return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
      } catch {
        throw new Error('Ein gespeichertes Geheimnis lässt sich nicht entschlüsseln (BH_PLUGINS_KEY geändert?). Bitte neu eintragen.');
      }
    },
    async set(key, value, options) {
      check(key);
      if (typeof value !== 'string' || Buffer.byteLength(value) > MAX_VALUE) throw new Error('Der Wert ist kein Text oder zu groß.');
      let v = value;
      if (options?.secret) {
        const iv = crypto.randomBytes(12);
        const c = crypto.createCipheriv('aes-256-gcm', cipherKey(), iv, { authTagLength: 16 });
        c.setAAD(aad(key));
        const data = Buffer.concat([c.update(value, 'utf8'), c.final()]);
        v = Buffer.concat([iv, c.getAuthTag(), data]).toString('base64');
      }
      await change((all) => {
        all[key] = { v, ...(options?.secret ? { secret: true } : {}) };
      });
    },
    async delete(key) {
      check(key);
      await change((all) => {
        delete all[key];
      });
    },
  };
}

// ───────────── Laden ─────────────

function modelEntry(m: PluginModel): ModelEntry {
  if (!m || !MODEL_ID.test(m.id ?? '')) throw new Error(`Ungültige Modell-ID ${JSON.stringify(m?.id)}.`);
  if (typeof m.send !== 'function') throw new Error(`Modell "${m.id}": "send" fehlt.`);
  const external = m.external !== false;
  let label = String(m.label || m.id);
  if (external && !/extern/i.test(label)) label += ' (extern)';
  return {
    id: m.id,
    label,
    upstreamModel: m.model ?? m.id,
    headers: {},
    profile: profileFor(m.id, { ...m.profile, label }),
    isTest: false,
    external,
    allowed: m.allowed,
    send: m.send,
  };
}

async function loadOne(folder: string, dataDir: string | undefined, secretKey: string | undefined): Promise<LoadedPlugin> {
  const manifest = JSON.parse(fs.readFileSync(path.join(folder, 'plugin.json'), 'utf8')) as Record<string, unknown>;
  const { name, version, apiVersion } = manifest;
  if (typeof name !== 'string' || !NAME.test(name)) throw new Error('plugin.json: "name" fehlt oder ist ungültig (a-z, 0-9, Bindestrich).');
  if (typeof version !== 'string' || !version) throw new Error('plugin.json: "version" fehlt.');
  if (apiVersion !== PLUGIN_API) throw new Error(`Braucht Schnittstellen-Version ${String(apiVersion)}, diese Version hat ${PLUGIN_API}.`);
  const main = path.resolve(folder, typeof manifest.main === 'string' ? manifest.main : 'index.mjs');
  if (!main.startsWith(folder + path.sep)) throw new Error('plugin.json: "main" muss im Ordner des Plugins liegen.');

  const plugin: LoadedPlugin = { name, version, models: [], access: 'admin' };
  const api: PluginApi = {
    name,
    apiVersion: PLUGIN_API,
    addModel: (m) => void plugin.models.push(modelEntry(m)),
    serve: (handler, options) => {
      plugin.handler = handler;
      plugin.access = options?.access === 'user' ? 'user' : 'admin';
    },
    storage: createStorage(name, dataDir && path.join(dataDir, `${name}.json`), secretKey),
    log: (message) => console.log(`[Plugin ${name}] ${message}`),
  };
  let timer: NodeJS.Timeout | undefined;
  const start = (async () => {
    const module = await import(pathToFileURL(main).href);
    if (typeof module.default !== 'function') throw new Error('Das Einstiegsmodul braucht "export default function".');
    await module.default(api);
  })();
  try {
    await Promise.race([
      start,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Start dauert länger als ${START_TIMEOUT_MS / 1000} Sekunden.`)), START_TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
  return plugin;
}

/**
 * Lädt alle Unterordner mit plugin.json aus BH_PLUGINS_DIR. Ohne die Einstellung passiert nichts.
 * Ein fehlerhaftes Plugin wird mit Meldung übersprungen, das Gateway startet trotzdem.
 */
export async function loadPlugins(config: ResolvedConfig, env: NodeJS.ProcessEnv = process.env): Promise<LoadedPlugin[]> {
  if (!env.BH_PLUGINS_DIR) return [];
  const dir = path.resolve(env.BH_PLUGINS_DIR);
  let folders: string[];
  try {
    folders = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => !e.name.startsWith('.') && fs.existsSync(path.join(dir, e.name, 'plugin.json')))
      .map((e) => path.join(dir, e.name))
      .sort();
  } catch (e) {
    console.error(`Plugin-Ordner ${dir} ist nicht lesbar: ${(e as Error).message}`);
    return [];
  }
  const dataDir = env.BH_PLUGINS_DATA_DIR ? path.resolve(env.BH_PLUGINS_DATA_DIR) : config.dataDir === ':memory:' ? undefined : path.join(config.dataDir, 'plugins');
  const names = new Set<string>();
  const ids = new Set(config.models.map((m) => m.id));
  const loaded: LoadedPlugin[] = [];
  for (const folder of folders) {
    try {
      const plugin = await loadOne(folder, dataDir, env.BH_PLUGINS_KEY);
      if (names.has(plugin.name)) throw new Error(`Den Namen "${plugin.name}" gibt es schon.`);
      const own = new Set<string>();
      for (const m of plugin.models) {
        if (ids.has(m.id) || own.has(m.id)) throw new Error(`Die Modell-ID "${m.id}" ist schon vergeben.`);
        own.add(m.id);
      }
      own.forEach((id) => ids.add(id));
      names.add(plugin.name);
      loaded.push(plugin);
      console.log(`Plugin ${plugin.name} ${plugin.version} geladen (${plugin.models.length} Modelle).`);
    } catch (e) {
      console.error(`Plugin aus ${folder} übersprungen: ${(e as Error)?.message ?? e}`);
    }
  }
  return loaded;
}

// ───────────── Seiten ─────────────

/** Darf der Nutzer das Modell sehen und nutzen? Prüft Gruppen-/Abteilungsfreigabe und ggf. Plugin-Regel. */
export function modelAllowed(model: ModelEntry, user: GatewayUser | null): boolean {
  if (model.allowedGroups?.length) {
    if (!user) return false;
    if (!user.roles.includes('admin')) {
      const wanted = new Set(model.allowedGroups.map((g) => g.trim().toLowerCase()).filter(Boolean));
      const memberOf = [
        ...(user.groups ?? []),
        ...(user.department ? [user.department] : []),
      ].map((g) => g.trim().toLowerCase());
      if (!memberOf.some((g) => wanted.has(g))) return false;
    }
  }
  if (!model.allowed) return true;
  try {
    return !!user && model.allowed(user) === true;
  } catch {
    return false;
  }
}

/** /plugins/<name>/…: immer mit Anmeldung; Schreiben nur von der eigenen Seite. */
export function pluginRoutes(plugins: LoadedPlugin[], config: ResolvedConfig): Hono<AppEnv> {
  const r = new Hono<AppEnv>();
  const byName = new Map(plugins.filter((p) => p.handler).map((p) => [p.name, p]));
  const ownHost = new URL(config.publicUrl).host;
  const limit = bodyLimit({ maxSize: config.limits.jsonBodyBytes, onError: (c) => c.json(errorBody('Die Anfrage ist zu groß.'), 413) });

  r.all('/:name', (c) => {
    const name = c.req.param('name');
    return byName.has(name) ? c.redirect(`/plugins/${name}/`) : c.json(errorBody('Nicht gefunden.', 'not_found'), 404);
  });
  r.all('/:name/*', limit, async (c) => {
    const plugin = byName.get(c.req.param('name'));
    if (!plugin) return c.json(errorBody('Nicht gefunden.', 'not_found'), 404);
    const reading = c.req.method === 'GET' || c.req.method === 'HEAD';
    const user = c.get('user');
    const rest = new URL(c.req.url).pathname.slice(`/plugins/${plugin.name}`.length);
    if (!user) {
      if (reading && c.req.header('accept')?.includes('text/html')) return c.redirect(`/auth/login?returnTo=${encodeURIComponent(`/plugins/${plugin.name}/`)}`);
      return c.json(errorBody('Nicht angemeldet.', 'authentication_error'), 401);
    }
    const isAdmin = user.roles.includes('admin');
    if (plugin.access === 'admin' && !isAdmin) return c.json(errorBody('Nur für Administratoren.', 'forbidden'), 403);
    // Strenger als sonst: Ohne eigene Herkunft wird nichts geändert (außer mit Bearer-Token, das kein Browser mitschickt)
    if (!reading && !c.req.header('authorization')?.toLowerCase().startsWith('bearer ')) {
      let host = '';
      try {
        host = new URL(c.req.header('origin') ?? '').host;
      } catch {
        /* fehlt oder "null" */
      }
      if (!host || (host !== c.req.header('host') && host !== ownHost)) return c.json(errorBody('Anfrage von fremdem Ursprung abgelehnt.', 'forbidden'), 403);
    }
    try {
      const res = await plugin.handler!(c.req.raw, { user, isAdmin, path: rest });
      const out = new Response(res.body, res);
      if (!out.headers.has('Cache-Control')) out.headers.set('Cache-Control', 'no-store');
      return out;
    } catch (e) {
      console.error(`Fehler im Plugin ${plugin.name}:`, (e as Error)?.message);
      return c.json(errorBody('Fehler im Plugin.', 'internal_error'), 500);
    }
  });
  return r;
}
