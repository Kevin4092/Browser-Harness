/**
 * Modelle und Dienste aus der Verwaltung. Was dort gespeichert ist, geht bereichsweise vor der Konfigurationsdatei und
 * gilt sofort, auch in weiteren Instanzen an derselben Datenbank. Die Bereiche liegen als ein Eintrag in der Tabelle kv,
 * Schlüssel darin verschlüsselt. Anders als in der Datei werden ${NAME}-Platzhalter hier nicht ersetzt: Sonst ließen sich
 * über die Verwaltung Umgebungsvariablen des Servers auslesen.
 */
import crypto from 'node:crypto';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
  SERVICE_NAMES,
  type GatewayUser,
  type McpInput,
  type ModelDiscovery,
  type ModelProfile,
  type ModelsInput,
  type ServiceName,
  type ServiceSection,
  type ServiceSetting,
  type ServicesView,
  type ServiceTest,
  type WithKey,
} from '@bh/model-client';
import { chatRoutes } from './chat.js';
import { resolveModels, resolveServices, TEST_MODEL_ID, type ModelEntry, type ResolvedConfig } from './config.js';
import { errorBody, type AppEnv, type Ctx } from './context.js';
import { kvGet, kvSet } from './db.js';
import { backfillVectors, syncVectorModel, vectorProgress } from './knowledge-search.js';
import { mcpRoutes } from './mcp.js';
import { dummyPng, dummyWav, mediaRoutes } from './media.js';
import { HttpError } from './netguard.js';
import { toolRoutes } from './tools.js';

const KEY = 'services';
/** So lange dürfen andere Instanzen den alten Stand benutzen */
const REFRESH_MS = 3000;
const SECTIONS: readonly ServiceSection[] = ['models', ...SERVICE_NAMES, 'mcp'];
/** Name des Bereichs in der Konfigurationsdatei */
const FILE_KEY = { embedding: 'embedding', search: 'searxngUrl', ocr: 'ocr', stt: 'stt', tts: 'tts', images: 'images', mcp: 'mcpServers' } as const;

/** Wie in der Konfigurationsdatei, nur apiKey und headers sind versiegelt */
type Raw = Record<string, any>;
type Overrides = Partial<Record<ServiceSection, any>>;
type Settings = Pick<ResolvedConfig, 'models' | 'defaultModel' | 'smallModel' | 'planModel' | 'testModel' | 'embedding' | 'ocr' | 'images' | 'stt' | 'tts' | 'searxngUrl' | 'mcpServers'>;

const pick = (c: ResolvedConfig): Settings => ({
  models: c.models,
  defaultModel: c.defaultModel,
  smallModel: c.smallModel,
  planModel: c.planModel,
  testModel: c.testModel,
  embedding: c.embedding,
  ocr: c.ocr,
  images: c.images,
  stt: c.stt,
  tts: c.tts,
  searxngUrl: c.searxngUrl,
  mcpServers: c.mcpServers,
});

// ───────────── Prüfen der Eingaben ─────────────

const bad = (message: string): HttpError => new HttpError(400, message);

function text(v: unknown, what: string, max: number, required = true): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s && required) throw bad(`${what} fehlt.`);
  if (s.length > max || /[\0\r\n]/.test(s)) throw bad(`${what} ist ungültig oder zu lang.`);
  return s;
}

function number(v: unknown, what: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw bad(`${what} muss zwischen ${min.toLocaleString('de-DE')} und ${max.toLocaleString('de-DE')} liegen.`);
  return v;
}

/** Oft wird die Adresse der Funktion statt der Basis eingetragen */
const ENDPOINTS = /\/(chat\/completions|completions|embeddings|models|images\/generations|audio\/(transcriptions|speech)|search)\/?$/;

function address(v: unknown, base = true): string {
  const s = text(v, 'Die Adresse', 500);
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw bad('Die Adresse ist ungültig. Beispiel: http://server:8000/v1');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw bad('Die Adresse muss mit http:// oder https:// beginnen.');
  if (u.username || u.password) throw bad('Zugangsdaten gehören nicht in die Adresse, sondern in das Feld „Schlüssel“.');
  if (!base) return s;
  return s.replace(/[?#].*$/, '').replace(ENDPOINTS, '').replace(/\/+$/, '');
}

const origin = (url: string | undefined): string => {
  try {
    return new URL(url ?? '').origin;
  } catch {
    return '';
  }
};

interface Secrets {
  apiKey?: string;
  headers: Record<string, string>;
}

/**
 * Schlüssel und Kopfzeilen für einen geänderten Eintrag. Ein gespeicherter Schlüssel geht nur an den Server, für den er
 * eingetragen wurde: Sonst könnte ihn jemand mit einer eigenen Adresse abfangen.
 */
function keepSecrets(input: { apiKey?: unknown }, url: string, old: (Secrets & { url?: string }) | undefined): Secrets {
  if (input.apiKey !== undefined && (typeof input.apiKey !== 'string' || input.apiKey.length > 4000 || /[\0\r\n]/.test(input.apiKey))) throw bad('Der Schlüssel ist ungültig.');
  const same = !!old && origin(old.url) === origin(url);
  const headers = same ? old.headers : {};
  if (input.apiKey !== undefined) return { apiKey: input.apiKey.trim() || undefined, headers };
  if (old && !same && (old.apiKey || Object.keys(old.headers).length)) throw new HttpError(409, 'Die Adresse zeigt auf einen anderen Server. Bitte den Schlüssel neu eintragen oder entfernen.');
  return { apiKey: same ? old.apiKey : undefined, headers };
}

const isAuth = (name: string): boolean => name.toLowerCase() === 'authorization';

export class Services {
  private readonly file: Settings;
  private readonly plugins: ModelEntry[];
  private readonly sealKey: Buffer | undefined;
  private overrides: Overrides = {};
  /** Zuletzt angewandter Stand aus der Datenbank */
  private applied: string | undefined;
  private checked = 0;
  private loading: Promise<void> | undefined;

  constructor(
    private ctx: Ctx,
    plugins: ModelEntry[],
  ) {
    this.file = pick(ctx.config);
    this.plugins = plugins;
    const secret = ctx.config.sessionSecret;
    this.sealKey = secret ? Buffer.from(crypto.hkdfSync('sha256', secret, 'browser-harness', 'dienste', 32)) : undefined;
    this.apply({});
  }

  // ───────────── Laden und Anwenden ─────────────

  /** Vor jeder Anfrage: beim ersten Mal laden, danach höchstens alle paar Sekunden nachsehen */
  async fresh(): Promise<void> {
    if (!this.ctx.config.editServices || Date.now() - this.checked < REFRESH_MS) return;
    if (this.applied === undefined) return this.load();
    await this.load().catch((e) => console.error('Einstellungen der Dienste konnten nicht nachgeladen werden:', (e as Error).message));
  }

  load(): Promise<void> {
    this.loading ??= this.read().finally(() => (this.loading = undefined));
    return this.loading;
  }

  private async read(): Promise<void> {
    if (!this.ctx.config.editServices) return;
    const o = (await kvGet<Overrides>(this.ctx.db, KEY)) ?? {};
    this.checked = Date.now();
    const stand = JSON.stringify(o);
    if (stand === this.applied) return;
    const first = this.applied === undefined;
    this.applied = stand;
    this.overrides = o;
    this.apply(o);
    // Beim Start übernimmt das start()
    if (!first) await syncVectorModel(this.ctx);
  }

  /** Nach dem Start: Vektoren zum eingestellten Modell prüfen und fehlende nachziehen */
  async start(): Promise<void> {
    await this.load();
    await syncVectorModel(this.ctx);
    backfillVectors(this.ctx);
  }

  private apply(o: Overrides): void {
    const next: Settings = { ...this.file, models: [...this.file.models, ...this.plugins] };
    if (o.models) {
      const m = resolveModels({ ...o.models, models: (o.models.models as Raw[]).map((x) => this.open(`models/${x.id}`, x)) });
      const own = new Set(m.models.map((x) => x.id));
      next.models = [...m.models, ...this.plugins.filter((p) => !own.has(p.id))];
      next.defaultModel = this.known(next.models, o.models.defaultModel) ?? m.defaultModel;
      next.smallModel = this.known(next.models, o.models.smallModel);
      next.planModel = this.known(next.models, o.models.planModel);
      next.testModel = { ...this.file.testModel, enabled: m.testEnabled };
    }
    const raw: Raw = {};
    for (const name of SERVICE_NAMES) if (o[name] !== undefined) raw[FILE_KEY[name]] = name === 'search' ? o.search?.baseUrl : o[name] && this.open(name, o[name]);
    if (o.mcp) raw.mcpServers = (o.mcp as Raw[]).map((x) => this.open(`mcp/${x.name}`, x));
    const parsed: Raw = resolveServices(raw);
    for (const section of [...SERVICE_NAMES, 'mcp'] as const) if (o[section] !== undefined) (next as Raw)[FILE_KEY[section]] = parsed[FILE_KEY[section]];
    Object.assign(this.ctx.config, next);
  }

  private known(models: ModelEntry[], id: unknown): string | undefined {
    return models.find((m) => m.id === id)?.id;
  }

  // ───────────── Versiegeln ─────────────

  private seal(place: string, s: Secrets): Raw {
    const value = JSON.stringify(s);
    if (!s.apiKey && !Object.keys(s.headers).length) return {};
    // Ohne Sitzungsgeheimnis (nur im Entwicklungsmodus) gibt es nichts, womit sich verschlüsseln ließe
    if (!this.sealKey) return { secret: { plain: value } };
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', this.sealKey, iv, { authTagLength: 16 });
    c.setAAD(Buffer.from(place));
    const data = Buffer.concat([c.update(value, 'utf8'), c.final()]);
    return { secret: { enc: Buffer.concat([iv, c.getAuthTag(), data]).toString('base64') } };
  }

  private open(place: string, entry: Raw): Raw {
    const { secret, ...rest } = entry;
    if (!secret) return rest;
    try {
      if (typeof secret.plain === 'string') return { ...rest, ...JSON.parse(secret.plain) };
      const raw = Buffer.from(secret.enc, 'base64');
      const d = crypto.createDecipheriv('aes-256-gcm', this.sealKey!, raw.subarray(0, 12), { authTagLength: 16 });
      d.setAAD(Buffer.from(place));
      d.setAuthTag(raw.subarray(12, 28));
      return { ...rest, ...JSON.parse(Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8')) };
    } catch {
      console.error(`Der Schlüssel für ${place} lässt sich nicht entschlüsseln (BH_SESSION_SECRET geändert?). Bitte in der Verwaltung neu eintragen.`);
      return rest;
    }
  }

  // ───────────── Anzeigen ─────────────

  async view(): Promise<ServicesView> {
    const c = this.ctx.config;
    const source = (s: ServiceSection) => (this.overrides[s] === undefined ? 'file' : 'ui') as 'file' | 'ui';
    const services = Object.fromEntries(
      SERVICE_NAMES.map((name) => {
        const cur = this.current(name);
        return [name, { source: source(name), value: cur ? { ...cur.shown, hasKey: !!cur.apiKey } : null }];
      }),
    ) as ServicesView['services'];
    const plugin = new Set(this.plugins.map((p) => p.id));
    return {
      editable: c.editServices,
      models: {
        source: source('models'),
        list: c.models
          .filter((m) => !m.isTest && !plugin.has(m.id))
          .map((m) => ({
            id: m.id,
            label: m.label,
            baseUrl: m.baseUrl ?? '',
            model: m.upstreamModel,
            contextWindow: m.profile.contextWindow,
            maxOutputTokens: m.profile.maxOutputTokens,
            vision: m.profile.vision,
            thinking: m.profile.thinking,
            temperature: m.profile.temperature,
            topP: m.profile.topP,
            textToolCalls: m.profile.textToolCalls,
            ...(m.allowedGroups?.length ? { allowedGroups: m.allowedGroups } : {}),
            hasKey: !!m.apiKey,
          })),
        plugins: this.plugins.map((p) => ({ id: p.id, label: p.label })),
        defaultModel: c.defaultModel,
        smallModel: c.smallModel,
        planModel: c.planModel,
        testModel: c.testModel.enabled,
      },
      services,
      mcp: { source: source('mcp'), list: c.mcpServers.map((s) => ({ name: s.name, description: s.description, url: s.url, hasKey: Object.keys(s.headers).some(isAuth) })) },
      vectors: c.embedding ? await vectorProgress(this.ctx) : null,
    };
  }

  /** Eingestellter Dienst mit Geheimnissen, nur für den Server */
  private current(name: ServiceName): (Secrets & { url: string; shown: ServiceSetting; extra: Raw }) | undefined {
    const c = this.ctx.config;
    if (name === 'search') return c.searxngUrl ? { url: c.searxngUrl, headers: {}, shown: { baseUrl: c.searxngUrl }, extra: {} } : undefined;
    if (name === 'ocr') {
      const o = c.ocr;
      if (!o) return undefined;
      const url = (o.adapter === 'http' ? o.url : o.baseUrl) ?? '';
      return { url, apiKey: o.apiKey, headers: o.headers, shown: { baseUrl: url, model: o.model, adapter: o.adapter }, extra: { prompt: o.prompt } };
    }
    const s: Raw | undefined = c[name];
    if (!s) return undefined;
    return {
      url: s.baseUrl,
      apiKey: s.apiKey,
      headers: s.headers,
      shown: { baseUrl: s.baseUrl, model: s.model, ...(name === 'tts' ? { voice: s.voice } : {}), ...(name === 'images' ? { size: s.size } : {}) },
      extra: name === 'images' ? { tokenCost: s.tokenCost } : {},
    };
  }

  // ───────────── Eingaben in die Form der Konfigurationsdatei bringen ─────────────

  /** Klartext; versiegelt wird erst beim Speichern */
  private modelRaw(m: WithKey<ModelsInput['list'][number]>): Raw & Secrets {
    const old = this.ctx.config.models.find((x) => x.id === m?.id && !x.isTest && !x.send);
    const id = text(m?.id, 'Die Kennung des Modells', 100);
    if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(id) || id === TEST_MODEL_ID || this.plugins.some((p) => p.id === id)) throw bad(`Die Kennung „${id}“ ist ungültig oder schon vergeben.`);
    const label = text(m.label, 'Der Name', 80);
    const baseUrl = address(m.baseUrl);
    const contextWindow = Math.round(number(m.contextWindow, 'Das Kontextfenster', 1024, 10_000_000));
    const profile: Partial<ModelProfile> = {
      charsPerToken: old?.profile.charsPerToken,
      contextWindow,
      maxOutputTokens: Math.round(number(m.maxOutputTokens, 'Die Länge der Antwort', 64, contextWindow)),
      vision: m.vision === true,
      thinking: m.thinking === true,
      temperature: number(m.temperature, 'Die Temperatur', 0, 2),
      topP: m.topP === undefined || m.topP === null ? undefined : number(m.topP, 'Top-P', 0, 1),
      textToolCalls: m.textToolCalls === true || undefined,
    };
    const allowedGroups = Array.isArray(m.allowedGroups)
      ? [...new Set(m.allowedGroups.map((g) => text(g, 'Gruppenname', 80, false)).filter(Boolean))].slice(0, 30)
      : undefined;
    return {
      id,
      label,
      baseUrl,
      model: text(m.model, 'Der Modellname', 200),
      profile,
      ...(allowedGroups?.length ? { allowedGroups } : {}),
      ...keepSecrets(m, baseUrl, old && { url: old.baseUrl, apiKey: old.apiKey, headers: old.headers }),
    };
  }

  private serviceRaw(name: ServiceName, v: WithKey<ServiceSetting>): Raw & Secrets {
    const cur = this.current(name);
    const http = name === 'ocr' && v?.adapter === 'http';
    const url = address(v?.baseUrl, !http);
    const secrets = name === 'search' ? { headers: {} } : keepSecrets(v, url, cur);
    if (name === 'search') return { baseUrl: url, ...secrets };
    return {
      ...cur?.extra,
      ...(http ? { url } : { baseUrl: url }),
      ...(name === 'ocr' ? { adapter: http ? 'http' : 'openai-vision' } : {}),
      ...(http ? {} : { model: text(v.model, 'Der Modellname', 200) }),
      ...(name === 'tts' ? { voice: text(v.voice, 'Die Stimme', 64) } : {}),
      ...(name === 'images' ? { size: this.size(v.size) } : {}),
      ...secrets,
    };
  }

  private size(v: unknown): string {
    const s = text(v, 'Die Bildgröße', 9);
    if (!/^\d{3,4}x\d{3,4}$/.test(s)) throw bad('Die Bildgröße braucht die Form 1024x1024.');
    return s;
  }

  private mcpRaw(s: McpInput): Raw & Secrets {
    const old = this.ctx.config.mcpServers.find((x) => x.name === (s?.was ?? s?.name));
    const name = text(s?.name, 'Der Name', 40);
    if (name !== old?.name && !/^[\p{L}\p{N}_-]+$/u.test(name)) throw bad('Der Name darf nur Buchstaben, Ziffern, - und _ enthalten.');
    const url = address(s.url, false);
    // Der Schlüssel steckt hier in der Kopfzeile Authorization
    const { apiKey, headers } = keepSecrets(s, url, old && { url: old.url, headers: old.headers });
    const rest = s.apiKey === undefined ? headers : Object.fromEntries(Object.entries(headers).filter(([k]) => !isAuth(k)));
    return { name, description: text(s.description, 'Die Beschreibung', 500, false), url, headers: apiKey ? { ...rest, Authorization: `Bearer ${apiKey}` } : rest };
  }

  private sealed(place: string, raw: Raw & Secrets): Raw {
    const { apiKey, headers, ...rest } = raw;
    return { ...rest, ...this.seal(place, { apiKey, headers }) };
  }

  // ───────────── Speichern ─────────────

  private async store(section: ServiceSection, value: unknown): Promise<void> {
    await this.ctx.db.tx(async (t) => {
      const all = (await kvGet<Overrides>(t, KEY)) ?? {};
      if (value === undefined) delete all[section];
      else all[section] = value;
      await kvSet(t, KEY, all);
    }, KEY);
    await this.loading?.catch(() => undefined);
    await this.load();
  }

  async saveModels(input: ModelsInput): Promise<void> {
    if (!input || !Array.isArray(input.list) || input.list.length > 100) throw bad('Die Liste der Modelle fehlt.');
    const list = input.list.map((m) => this.modelRaw(m));
    const twice = list.find((m, i) => list.findIndex((x) => x.id === m.id) !== i);
    if (twice) throw bad(`Das Modell „${twice.id}“ steht doppelt in der Liste.`);
    const id = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
    await this.store('models', {
      models: list.map((m) => this.sealed(`models/${m.id}`, m)),
      testModel: { enabled: input.testModel === true },
      defaultModel: id(input.defaultModel),
      smallModel: id(input.smallModel),
      planModel: id(input.planModel),
    });
  }

  /** null schaltet den Dienst ab, auch wenn er in der Konfigurationsdatei steht */
  async saveService(name: ServiceName, value: WithKey<ServiceSetting> | null): Promise<void> {
    await this.store(name, value === null ? null : this.sealed(name, this.serviceRaw(name, value)));
  }

  async saveMcp(list: McpInput[]): Promise<void> {
    if (!Array.isArray(list) || list.length > 50) throw bad('Die Liste der MCP-Server fehlt.');
    const raw = list.map((s) => this.mcpRaw(s));
    const twice = raw.find((m, i) => raw.findIndex((x) => x.name === m.name) !== i);
    if (twice) throw bad(`Den Namen „${twice.name}“ gibt es schon.`);
    await this.store('mcp', raw.map((s) => this.sealed(`mcp/${s.name}`, s)));
  }

  /** Bereich wieder aus der Konfigurationsdatei nehmen */
  reset(section: ServiceSection): Promise<void> {
    return this.store(section, undefined);
  }

  // ───────────── Verbindung testen ─────────────

  /** Schickt eine echte Anfrage über denselben Weg wie im Betrieb, aber mit den Werten aus dem Formular */
  async test(section: ServiceSection, input: any, user: GatewayUser): Promise<ServiceTest> {
    const patch: Partial<ResolvedConfig> = {};
    let routes: (ctx: Ctx) => Hono<AppEnv>;
    let path: string;
    let body: Raw = {};
    let done: (r: any) => string | Error;
    if (section === 'models') {
      const m = resolveModels({ models: [this.modelRaw(input)], testModel: { enabled: false } }).models[0]!;
      return this.testModel(m, user);
    }
    if (section === 'mcp') {
      const s = this.mcpRaw(input);
      patch.mcpServers = resolveServices({ mcpServers: [s] }).mcpServers;
      routes = mcpRoutes;
      path = `/${encodeURIComponent(s.name)}/tools/list`;
      done = (r) => `Verbindung steht, ${r.tools.length} Werkzeuge.`;
    } else {
      const raw = this.serviceRaw(section, input);
      Object.assign(patch, { [FILE_KEY[section]]: (resolveServices({ [FILE_KEY[section]]: section === 'search' ? raw.baseUrl : raw }) as Raw)[FILE_KEY[section]] });
      const image = { data: dummyPng().toString('base64'), mimeType: 'image/png' };
      const jobs: Record<ServiceName, [typeof routes, string, Raw, typeof done]> = {
        embedding: [toolRoutes, '/embed', { input: ['Kündigungsfrist im Mietvertrag'] }, (r) => (r.dimensions > 0 ? `Verbindung steht, Vektoren mit ${r.dimensions} Werten.` : new Error('Der Dienst antwortet, liefert aber keine Vektoren. Ist es ein Embedding-Modell?'))],
        search: [toolRoutes, '/web-search', { query: 'Wetter', limit: 3 }, (r) => (r.results.length ? 'Verbindung steht, die Suche liefert Treffer.' : new Error('Der Dienst antwortet, findet aber nichts. Bitte die Suchmaschinen in SearXNG prüfen.'))],
        ocr: [toolRoutes, '/ocr', image, () => 'Verbindung steht, ein Testbild wurde gelesen.'],
        stt: [mediaRoutes, '/transcribe', { data: dummyWav().toString('base64'), mimeType: 'audio/wav' }, () => 'Verbindung steht, eine Testaufnahme wurde verarbeitet.'],
        tts: [mediaRoutes, '/speech', { text: 'Test' }, (r) => (r.data ? 'Verbindung steht, eine Sprachprobe wurde erzeugt.' : new Error('Der Dienst antwortet, liefert aber keinen Ton.'))],
        images: [mediaRoutes, '/image', { prompt: 'Ein grauer Kreis auf weißem Grund' }, () => 'Verbindung steht, ein Testbild wurde erzeugt.'],
      };
      [routes, path, body, done] = jobs[section];
    }
    const r = await this.probe(patch, routes, path, body, user);
    if (r.error) return { ok: false, message: r.error };
    const out = done(r.json);
    return out instanceof Error ? { ok: false, message: out.message } : { ok: true, message: out };
  }

  private async testModel(m: ModelEntry, user: GatewayUser): Promise<ServiceTest> {
    const patch = { models: [m], defaultModel: m.id };
    const body = {
      model: m.id,
      max_tokens: Math.min(1024, m.profile.maxOutputTokens),
      temperature: 0,
      messages: [{ role: 'user', content: 'Rufe das Werkzeug „bestaetigen“ mit ok = true auf. Antworte sonst nichts.' }],
    };
    const tools = [{ type: 'function', function: { name: 'bestaetigen', description: 'Bestätigt den Test', parameters: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] } } }];
    const r = await this.probe(patch, chatRoutes, '/chat/completions', { ...body, tools }, user);
    if (!r.error) {
      const msg = r.json.choices?.[0]?.message;
      if (msg?.tool_calls?.length) return { ok: true, message: 'Verbindung steht, Werkzeugaufrufe funktionieren.' };
      if (/<tool_call>|bestaetigen/.test(String(msg?.content ?? ''))) {
        return m.profile.textToolCalls
          ? { ok: true, message: 'Verbindung steht, Werkzeugaufrufe kommen als Text.' }
          : { ok: false, message: 'Das Modell antwortet, liefert Werkzeugaufrufe aber nur als Text. Richte am Modellserver den passenden Tool-Parser ein oder schalte „Werkzeugaufrufe als Text“ ein.' };
      }
      return { ok: false, message: 'Das Modell antwortet, ruft aber kein Werkzeug auf. Ohne Werkzeugaufrufe kann es nicht mit Dateien arbeiten.' };
    }
    // Manche Server lehnen die ganze Anfrage ab, wenn Werkzeugaufrufe nicht eingerichtet sind
    const plain = await this.probe(patch, chatRoutes, '/chat/completions', body, user);
    return { ok: false, message: plain.error ?? `Das Modell antwortet, aber der Server lehnt Werkzeuge ab. ${r.error}` };
  }

  private async probe(patch: Partial<ResolvedConfig>, routes: (ctx: Ctx) => Hono<AppEnv>, path: string, body: Raw, user: GatewayUser): Promise<{ json?: any; error?: string }> {
    const { ctx } = this;
    let trouble: string | undefined;
    const watched = (async (url: any, init?: any) => {
      try {
        const res = await ctx.fetch(url, init);
        trouble = res.ok ? undefined : await this.refusal(res.clone());
        return res;
      } catch (e) {
        trouble = this.unreachable(String(url), e);
        throw e;
      }
    }) as typeof fetch;
    const config = { ...ctx.config, testModel: { ...ctx.config.testModel, enabled: false }, quotas: { ...ctx.config.quotas, tokensPerDayPerUser: 0 }, ...patch };
    const app = new Hono<AppEnv>();
    app.use('*', async (c, next) => {
      c.set('user', user);
      await next();
    });
    app.route('/', routes({ ...ctx, config, fetch: watched }));
    const res = await app.request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const json: any = await res.json().catch(() => null);
    if (res.ok && json) return { json };
    return { error: trouble ?? json?.error?.message ?? 'Die Antwort des Dienstes ist unverständlich.' };
  }

  private async refusal(res: Response): Promise<string> {
    const raw = (await res.text().catch(() => '')).slice(0, 20_000);
    let detail = '';
    try {
      const j = JSON.parse(raw);
      const m = j?.error?.message ?? j?.error ?? j?.message ?? j?.detail;
      if (typeof m === 'string') detail = ` Meldung: ${m.replace(/\s+/g, ' ').slice(0, 200)}`;
    } catch {
      /* kein JSON, z. B. eine HTML-Fehlerseite */
    }
    if (res.status === 401 || res.status === 403) return `Der Server lehnt den Zugriff ab (${res.status}). Stimmt der Schlüssel?${detail}`;
    if (res.status === 404) return `Der Server kennt die Adresse oder das Modell nicht (404).${detail}`;
    return `Der Server antwortet mit Status ${res.status}.${detail}`;
  }

  private unreachable(url: string, e: unknown): string {
    const err = e as { name?: string; code?: string; cause?: { code?: string; message?: string } };
    const code = err.cause?.code ?? err.code ?? '';
    const host = origin(url).replace(/^https?:\/\//, '');
    if (err.name === 'TimeoutError' || err.name === 'AbortError' || /TIMEOUT|TIMEDOUT/.test(code)) return `${host} antwortet nicht rechtzeitig.`;
    if (code === 'ECONNREFUSED') return `${host} nimmt keine Verbindung an. Läuft der Dienst, und stimmt der Port?`;
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return `Der Rechnername in „${host}“ ist nicht bekannt.`;
    if (/CERT|SSL|TLS|SELF_SIGNED|UNABLE_TO/.test(code)) return `Dem Zertifikat von ${host} wird nicht vertraut (${code}).`;
    return `${host} ist nicht erreichbar${code ? ` (${code})` : ''}.`;
  }

  /** Fragt den Server nach seinen Modellen; probiert auch die Adresse mit /v1 */
  async discover(input: { baseUrl?: unknown; apiKey?: string; id?: string; section?: ServiceSection }): Promise<ModelDiscovery> {
    const base = address(input?.baseUrl);
    const model = this.ctx.config.models.find((m) => m.id === input.id && !m.isTest && !m.send);
    const service = SERVICE_NAMES.find((n) => n === input.section);
    const old = model ? { url: model.baseUrl, apiKey: model.apiKey, headers: model.headers } : service && this.current(service);
    const secrets = keepSecrets(input, base, old);
    let error = '';
    for (const baseUrl of /\/v\d+$/.test(base) ? [base] : [base, `${base}/v1`]) {
      let res: Response;
      try {
        res = await this.ctx.fetch(`${baseUrl}/models`, { headers: { Accept: 'application/json', ...(secrets.apiKey ? { Authorization: `Bearer ${secrets.apiKey}` } : {}), ...secrets.headers }, signal: AbortSignal.timeout(10_000) });
      } catch (e) {
        throw new HttpError(502, this.unreachable(baseUrl, e));
      }
      const list = res.ok ? ((await res.clone().json().catch(() => null)) as any)?.data : undefined;
      if (Array.isArray(list)) {
        const models = list
          .filter((m) => typeof m?.id === 'string')
          .slice(0, 500)
          .map((m) => {
            const window = [m.max_model_len, m.context_length, m.context_window, m.meta?.n_ctx].find((n) => typeof n === 'number' && n >= 1024);
            return { id: String(m.id).slice(0, 200), ...(window ? { contextWindow: Math.round(window) } : {}) };
          });
        return { baseUrl, models };
      }
      error ||= res.ok ? 'Unter dieser Adresse gibt es keine Modelliste.' : await this.refusal(res);
    }
    throw new HttpError(502, error);
  }
}

/** /api/admin/services: Die Rolle prüft adminRoutes */
export function serviceRoutes(ctx: Ctx, services: Services): Hono<AppEnv> {
  const r = new Hono<AppEnv>();
  const section = (v: string): ServiceSection => {
    const s = SECTIONS.find((x) => x === v);
    if (!s) throw new HttpError(404, 'Diesen Dienst gibt es nicht.');
    return s;
  };
  r.onError((e, c) => {
    if (e instanceof HttpError) return c.json(errorBody(e.message), e.status as 400);
    console.error('Verwaltung der Dienste:', (e as Error).message);
    return c.json(errorBody('Das hat nicht geklappt. Näheres steht im Protokoll des Gateways.'), 500);
  });
  r.use('*', bodyLimit({ maxSize: 512 * 1024, onError: (c) => c.json(errorBody('Die Anfrage ist zu groß.'), 413) }));
  r.use('*', async (c, next) => {
    if (c.req.method !== 'GET' && !ctx.config.editServices) throw new HttpError(403, 'Die Dienste werden auf diesem Server nur in der Konfigurationsdatei geändert.');
    await next();
  });
  const body = async (c: any): Promise<any> => {
    const b = await c.req.json().catch(() => undefined);
    if (b === undefined) throw bad('Ungültiges JSON.');
    return b;
  };

  r.get('/', async (c) => c.json(await services.view()));
  r.post('/discover', async (c) => c.json(await services.discover((await body(c)) ?? {})));
  r.post('/vectors', async (c) => {
    if (!ctx.config.embedding) throw bad('Es ist kein Embedding-Modell eingerichtet.');
    await syncVectorModel(ctx, true);
    return c.json(await services.view());
  });
  r.post('/:section/test', async (c) => c.json(await services.test(section(c.req.param('section')), await body(c), c.get('user')!)));
  r.put('/:section', async (c) => {
    const s = section(c.req.param('section'));
    const b = await body(c);
    if (s === 'models') await services.saveModels(b);
    else if (s === 'mcp') await services.saveMcp(b?.list);
    else await services.saveService(s, b?.value ?? null);
    return c.json(await services.view());
  });
  r.delete('/:section', async (c) => {
    await services.reset(section(c.req.param('section')));
    return c.json(await services.view());
  });
  return r;
}
