/** Erzeugt die Hono-App (ohne Port), damit sie in Tests mit app.request(...) benutzt werden kann. */
import { Hono, type MiddlewareHandler } from 'hono';
import { cors } from 'hono/cors';
import { bodyLimit } from 'hono/body-limit';
import { getCookie } from 'hono/cookie';
import type { GatewayConfig } from '@bh/model-client';
import { activeExtensions, loadExtensions, mergePermissions, uniqueByName } from './extensions.js';
import { activeAnnouncements, adminRoutes, effectiveInstructions, effectivePolicies } from './admin.js';
import { authRoutes, hasCompanyAccess, resolveUser, SESSION_COOKIE } from './auth.js';
import { chatRoutes } from './chat.js';
import { loadConfig, type ResolvedConfig } from './config.js';
import { errorBody, type AppEnv, type Ctx } from './context.js';
import { openDb, recordEvent } from './db.js';
import { knowledgeRoutes, touchUser, userDirectoryRoute } from './knowledge.js';
import { assistantRoutes, listAssistants } from './assistants.js';
import { feedbackAdminRoutes, feedbackRoutes } from './feedback.js';
import { usageRoutes } from './usage.js';
import { imagesAvailable, mediaRoutes, sttAvailable, ttsAvailable } from './media.js';
import { mcpRoutes } from './mcp.js';
import { Metrics } from './metrics.js';
import { fetchPublic } from './netguard.js';
import { fontRoutes } from './fonts.js';
import { officeEditorRoutes } from './office-editor.js';
import { serverBrowserRoutes } from './server-browser/routes.js';
import { modelAllowed, pluginRoutes, type LoadedPlugin } from './plugins.js';
import { PriorityLimiter } from './queue.js';
import { serviceRoutes, Services } from './services.js';
import { listSkills, loadSkill } from './skills.js';
import { SANDBOX_CSP, SANDBOX_HTML } from './sandbox-page.js';
import { serveFile } from './static.js';
import { listTemplates, templateAdminRoutes, templateRoutes } from './templates.js';
import { toolRoutes } from './tools.js';

export const VERSION = '0.1.0';

/** Höchstzahl verschiedener Werkzeug- und Ereignisnamen; weitere zählen als "andere" */
const MAX_EVENT_TOOLS = 200;
const MAX_EVENT_TYPES = 50;

export interface AppOptions {
  config?: ResolvedConfig;
  /** Ersatz für ausgehende HTTP-Aufrufe (Tests) */
  fetch?: typeof fetch;
  fetchPage?: Ctx['fetchPage'];
  /** Geladene Plugins (loadPlugins) */
  plugins?: LoadedPlugin[];
}

function csp(officeScriptSrc: string[] | null, editor?: string): string {
  const script = ["'self'", "'wasm-unsafe-eval'", ...(officeScriptSrc ?? []), ...(editor ? [editor] : [])].join(' ');
  return [
    "default-src 'self'",
    `script-src ${script}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "worker-src 'self' blob:",
    `frame-src 'self' blob:${editor ? ` ${editor}` : ''}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    // Das Office-Add-in wird von Office in einem Rahmen eingebettet.
    ...(officeScriptSrc ? [] : ["frame-ancestors 'none'"]),
  ].join('; ');
}

export function createApp(opts: AppOptions = {}): { app: Hono<AppEnv>; ctx: Ctx; services: Services; close(): Promise<void> } {
  const base = opts.config ?? loadConfig();
  const plugins = opts.plugins ?? [];
  // Eigene Kopie: Modelle und Dienste ändern sich im Betrieb (services.ts)
  const config = { ...base };
  const metrics = new Metrics();
  const limiter = new PriorityLimiter({
    max: config.quotas.maxConcurrent,
    maxPerUser: config.quotas.maxConcurrentPerUser,
    maxQueue: config.quotas.maxQueue,
    maxQueuePerUser: config.quotas.maxQueuePerUser,
    maxWaitMs: config.quotas.maxWaitMs,
    maxBackground: config.quotas.maxConcurrentBackground,
  });
  const ctx: Ctx = {
    config,
    db: openDb(config.dataDir, config.database),
    limiter,
    metrics,
    fetch: opts.fetch ?? fetch,
    fetchPage: opts.fetchPage ?? fetchPublic,
  };
  // Modelle aus Plugins kommen hinten an: Standard-, Klein- und Planmodell bleiben die eingestellten
  const services = new Services(ctx, plugins.flatMap((p) => p.models));
  setTimeout(() => void services.start().catch((e) => console.error('Vektoren konnten nicht geprüft werden:', (e as Error).message)), 500).unref();
  const startedAt = Date.now();
  const seenUsers = new Map<string, string>();
  metrics.gauge('bh_chat_active', 'Aktuell laufende Modellanfragen', () => limiter.stats().active);
  metrics.gauge('bh_chat_waiting', 'Wartende Modellanfragen', () => limiter.stats().waiting);
  metrics.gauge('bh_chat_active_background', 'Davon Hintergrundanfragen (Unteragenten, Recherche)', () => limiter.backgroundActive());
  metrics.gauge('bh_uptime_seconds', 'Laufzeit des Gateways', () => Math.round((Date.now() - startedAt) / 1000));

  const app = new Hono<AppEnv>();
  const https = config.publicUrl.startsWith('https://');
  const ownHost = new URL(config.publicUrl).host;
  const editorOrigin = config.officeEditor && new URL(config.officeEditor.url).origin;
  const pluginCsp = `default-src 'none'; script-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self' ${editorOrigin ?? ''} ${config.cors.origins.join(' ')}`;
  const officeEditor = officeEditorRoutes(ctx);
  const serverBrowser = serverBrowserRoutes(ctx);

  // Zugriffsprotokoll (nur Methode, Pfad ohne Query, Status, Dauer) und Metriken
  app.use('*', async (c, next) => {
    const t0 = Date.now();
    await next();
    const path = new URL(c.req.url).pathname;
    metrics.inc('bh_http_requests_total', 'HTTP-Anfragen', { route: c.req.routePath, method: c.req.method, status: String(c.res.status) });
    if (config.logRequests && path !== '/healthz') console.log(`${c.req.method} ${path} ${c.res.status} ${Date.now() - t0}ms`);
  });

  // Sicherheitsheader
  app.use('*', async (c, next) => {
    await next();
    const pathname = new URL(c.req.url).pathname;
    const office = pathname.startsWith('/office/');
    const sandbox = pathname === '/sandbox/html';
    const plugin = pathname.startsWith('/office-editor/plugin/');
    const h = c.res.headers;
    h.set('Content-Security-Policy', sandbox ? SANDBOX_CSP : plugin ? pluginCsp : csp(office ? config.security.officeScriptSrc : null, office ? undefined : editorOrigin));
    h.set('X-Content-Type-Options', 'nosniff');
    h.set('Referrer-Policy', 'same-origin');
    if (sandbox) h.set('X-DNS-Prefetch-Control', 'off');
    h.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    if (sandbox) h.set('X-Frame-Options', 'SAMEORIGIN');
    else if (!office && !plugin) h.set('X-Frame-Options', 'DENY');
    if (https) h.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  });

  // CORS standardmäßig aus
  if (config.cors.origins.length) {
    const corsMw = cors({ origin: config.cors.origins, credentials: true, allowHeaders: ['Content-Type', 'Authorization', 'X-BH-Priority', 'X-BH-User'] });
    app.use('/api/*', corsMw);
    app.use('/v1/*', corsMw);
  }

  // Entwicklungsmodus: nur bekannte Rechnernamen annehmen. Sonst könnte eine fremde Webseite ihren Namen auf
  // 127.0.0.1 umbiegen (DNS-Rebinding) und als Administrator zugreifen.
  if (config.auth.mode === 'dev') {
    const known = new Set(['localhost', '127.0.0.1', '[::1]', new URL(config.publicUrl).hostname]);
    // Unter diesem Namen ruft der Office-Editor das Gateway auf (im Docker-Netz z. B. "gateway")
    if (config.officeEditor) known.add(new URL(config.officeEditor.gatewayUrl).hostname);
    app.use('*', async (c, next) => {
      let host = '';
      try {
        host = new URL(`http://${c.req.header('host') ?? new URL(c.req.url).host}`).hostname;
      } catch {
        /* ungültig */
      }
      if (!known.has(host) && !host.endsWith('.localhost')) {
        return c.json(errorBody('Unbekannter Rechnername. Im Entwicklungsmodus ist das Gateway nur unter localhost und der konfigurierten publicUrl erreichbar.', 'forbidden'), 403);
      }
      await next();
    });
  }

  // Anmeldung ermitteln; Schutz vor fremden Ursprüngen bei schreibenden Anfragen
  app.use('*', async (c, next) => {
    const user = resolveUser(ctx, c, getCookie(c, SESSION_COOKIE));
    c.set('user', user);
    if (user) await touchUser(ctx, seenUsers, user);
    if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
      const origin = c.req.header('origin');
      if (origin) {
        let host = '';
        try {
          host = new URL(origin).host;
        } catch {
          /* ungültig */
        }
        if (host !== c.req.header('host') && host !== ownHost && !config.cors.origins.includes(origin)) {
          return c.json(errorBody('Anfrage von fremdem Ursprung abgelehnt.', 'forbidden'), 403);
        }
      }
    }
    await next();
  });

  app.use('/api/*', async (c, next) => {
    if (!c.get('user') && new URL(c.req.url).pathname !== '/api/me') {
      return c.json(errorBody('Nicht angemeldet.', 'authentication_error'), 401);
    }
    await next();
  });
  app.use('/v1/*', async (c, next) => {
    if (!c.get('user')) return c.json(errorBody('Nicht angemeldet.', 'authentication_error'), 401);
    await next();
  });
  // Die Web-App nennt den Nutzer, für den sie geöffnet wurde. Hat sich im selben Browser inzwischen jemand anderes
  // angemeldet, gehört die Anfrage nicht zu seinem Konto. /api/me bleibt offen, damit die Seite den Wechsel erkennt.
  const sameUser: MiddlewareHandler<AppEnv> = async (c, next) => {
    const page = c.req.header('x-bh-user');
    if (page && page !== encodeURIComponent(c.get('user')?.id ?? '') && new URL(c.req.url).pathname !== '/api/me') {
      return c.json(errorBody('In diesem Browser ist inzwischen jemand anderes angemeldet. Bitte die Seite neu laden.', 'user_changed'), 409);
    }
    await next();
  };
  app.use('/api/*', sameUser);
  app.use('/v1/*', sameUser);

  // Einstellungen aus der Verwaltung gelten sofort, auch wenn eine andere Instanz sie gespeichert hat
  const current: MiddlewareHandler<AppEnv> = async (_c, next) => {
    await services.fresh();
    await next();
  };
  app.use('/api/*', current);
  app.use('/v1/*', current);

  // ---- Öffentlich
  app.get('/healthz', async (c) => {
    // Vor dem Zeitlimit der Container-Prüfung (5 s) antworten, auch wenn die Datenbank hängt
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([ctx.db.get('SELECT 1'), new Promise((_r, reject) => (timer = setTimeout(() => reject(new Error('Zeitüberschreitung')), 3000)))]);
      return c.json({ status: 'ok', version: VERSION });
    } catch {
      return c.json({ status: 'fehler', meldung: 'Datenbank nicht erreichbar' }, 503);
    } finally {
      clearTimeout(timer);
    }
  });
  // Abmelden beendet auch den Browser auf dem Server samt Cookies
  app.use('/auth/logout', async (c, next) => {
    const user = c.get('user');
    if (user) await serverBrowser.browser?.endUser(user.id);
    await next();
  });
  app.route('/auth', authRoutes(ctx));

  app.get('/metrics', (c) => {
    const u = c.get('user');
    if (!u || !(u.roles.includes('admin') || u.roles.includes('metrics'))) return c.json(errorBody('Nicht erlaubt.', 'forbidden'), 403);
    return c.body(metrics.render(), 200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8' });
  });

  // ---- API
  app.get('/api/me', (c) => {
    const user = c.get('user');
    return user ? c.json({ user }) : c.json(errorBody('Nicht angemeldet.', 'authentication_error'), 401);
  });

  app.get('/api/config', async (c) => {
    const user = c.get('user')!;
    const ins = await effectiveInstructions(ctx);
    // Nutzer ohne Firmenzugriff: keine firmenweiten Inhalte. Regeln und Hooks gelten trotzdem für alle.
    const company = hasCompanyAccess(user);
    const allExts = loadExtensions(config.extensionsDir);
    const exts = activeExtensions(allExts, user.department, company);
    const rules = activeExtensions(allExts, user.department);
    const commands = uniqueByName(exts.flatMap((x) => x.commands)).map((x) => ({ name: x.name, description: x.description, ...(x.argumentHint ? { argumentHint: x.argumentHint } : {}) }));
    const agents = uniqueByName(exts.flatMap((x) => x.agents)).map((x) => ({ name: x.name, description: x.description }));
    const outputStyles = uniqueByName(exts.flatMap((x) => x.styles)).map((x) => ({ name: x.name, description: x.description }));
    const hooks = [...config.hooks, ...rules.flatMap((x) => x.hooks)];
    const permissions = mergePermissions(config.permissions, ...rules.map((x) => x.permissions));
    const extSkills = exts.flatMap((x) => listSkills(x.skillsDir));
    const allowedModels = config.models.filter((m) => modelAllowed(m, user));
    const allowedIds = new Set(allowedModels.map((m) => m.id));
    const body: GatewayConfig = {
      user,
      models: allowedModels.map((m) => ({ id: m.id, label: m.label, profile: m.profile })),
      defaultModel: allowedIds.has(config.defaultModel) ? config.defaultModel : (allowedModels[0]?.id ?? config.defaultModel),
      ...(config.smallModel && allowedIds.has(config.smallModel) ? { smallModel: config.smallModel } : {}),
      instructions: { ...(company && ins.company ? { company: ins.company } : {}), ...(user.department && ins.departments[user.department] ? { department: ins.departments[user.department] } : {}) },
      policies: await effectivePolicies(ctx),
      skills: uniqueByName([...(company ? listSkills(config.skillsDir) : []), ...extSkills]),
      announcements: company ? await activeAnnouncements(ctx) : [],
      assistants: await listAssistants(ctx, user),
      templates: await listTemplates(ctx, user),
      commands,
      agents,
      outputStyles,
      ...(hooks.length ? { hooks } : {}),
      ...(Object.keys(permissions).length ? { permissions } : {}),
      ...(config.planModel && allowedIds.has(config.planModel) ? { planModel: config.planModel } : {}),
      mcpServers: config.mcpServers.map((s) => ({ name: s.name, description: s.description })),
      features: { webSearch: !!config.searxngUrl, webFetch: true, ocr: !!config.ocr, embeddings: !!config.embedding, mcp: config.mcpServers.length > 0, knowledge: true, images: imagesAvailable(config), stt: sttAvailable(config), tts: ttsAvailable(config), feedbackCases: config.feedback.casesEnabled, officeEditor: !!config.officeEditor, serverBrowser: !!config.serverBrowser },
      ...(config.webFetch.allowlist.length ? { fetchAllowlist: config.webFetch.allowlist } : {}),
      ...(config.embedding ? { embeddingModel: config.embedding.model } : {}),
      research: { parallel: config.research.parallel },
    };
    return c.json(body);
  });

  app.get('/api/skills/:name', (c) => {
    const name = c.req.param('name');
    const user = c.get('user')!;
    let skill = hasCompanyAccess(user) ? loadSkill(config.skillsDir, name) : null;
    if (!skill) {
      for (const x of activeExtensions(loadExtensions(config.extensionsDir), user.department, hasCompanyAccess(user))) {
        skill = loadSkill(x.skillsDir, name);
        if (skill) break;
      }
    }
    return skill ? c.json(skill) : c.json(errorBody('Skill nicht gefunden.'), 404);
  });

  // Befehle, Agenten und Ausgabestile aus den Erweiterungen, die für die Abteilung des Nutzers gelten
  const extItem = (pick: 'commands' | 'agents' | 'styles') => (c: any) => {
    const name = c.req.param('name');
    const user = c.get('user')!;
    const found = activeExtensions(loadExtensions(config.extensionsDir), user.department, hasCompanyAccess(user))
      .flatMap((x) => x[pick] as { name: string }[])
      .find((i) => i.name === name);
    return found ? c.json(found) : c.json(errorBody('Nicht gefunden.'), 404);
  };
  app.get('/api/commands/:name', extItem('commands'));
  app.get('/api/agents/:name', extItem('agents'));
  app.get('/api/output-styles/:name', extItem('styles'));

  app.route('/api/office-editor', officeEditor.api);
  app.route('/api/browser', serverBrowser.api);
  app.route('/api/tools', toolRoutes(ctx));
  app.route('/api/tools', mediaRoutes(ctx));
  app.route('/api/assistants', assistantRoutes(ctx));
  app.route('/api/mcp', mcpRoutes(ctx));
  const admin = adminRoutes(ctx);
  admin.route('/services', serviceRoutes(ctx, services));
  app.route('/api/admin', admin);
  // nach /api/admin, damit dessen Rollenprüfung zuerst greift
  app.route('/api/admin/feedback', feedbackAdminRoutes(ctx));
  app.route('/api/admin/templates', templateAdminRoutes(ctx));
  app.route('/api/templates', templateRoutes(ctx));
  app.route('/api/me/usage', usageRoutes(ctx));
  app.route('/api/feedback', feedbackRoutes(ctx));
  app.route('/api/knowledge', knowledgeRoutes(ctx));
  app.route('/api/users', userDirectoryRoute(ctx));
  app.route('/v1', chatRoutes(ctx));

  // Nutzerdaten (Gedächtnis, Einstellungen), pro Nutzer getrennt
  const keyOk = (k: string) => /^[A-Za-z0-9_.:-]{1,64}$/.test(k);
  app.get('/api/user-data/:key', async (c) => {
    const key = c.req.param('key');
    if (!keyOk(key)) return c.json(errorBody('Ungültiger Schlüssel.'), 400);
    const row = await ctx.db.get<{ value: string }>('SELECT value FROM user_data WHERE user_id = ? AND key = ?', c.get('user')!.id, key);
    return c.json({ value: row ? JSON.parse(row.value) : null });
  });
  app.put('/api/user-data/:key', bodyLimit({ maxSize: config.limits.userDataBytes + 4096, onError: (c) => c.json(errorBody('Die Daten sind zu groß.'), 413) }), async (c) => {
    const key = c.req.param('key');
    if (!keyOk(key)) return c.json(errorBody('Ungültiger Schlüssel.'), 400);
    const uid = c.get('user')!.id;
    let body: any;
    try {
      body = await c.req.json();
    } catch {
      return c.json(errorBody('Ungültiges JSON.'), 400);
    }
    if (!body || !('value' in body)) return c.json(errorBody('"value" fehlt.'), 400);
    if (body.value === null) {
      await ctx.db.run('DELETE FROM user_data WHERE user_id = ? AND key = ?', uid, key);
      return c.json({ ok: true });
    }
    const text = JSON.stringify(body.value);
    if (Buffer.byteLength(text) > config.limits.userDataBytes) return c.json(errorBody(`Die Daten sind zu groß (höchstens ${Math.round(config.limits.userDataBytes / 1024)} KB je Schlüssel).`), 413);
    // Zählen und Schreiben als Einheit, sonst käme man mit gleichzeitigen Anfragen über die Grenze
    const gespeichert = await ctx.db.tx(async (t) => {
      const { n } = (await t.get<{ n: number }>('SELECT COUNT(*) AS n FROM user_data WHERE user_id = ? AND key <> ?', uid, key))!;
      if (n >= 200) return false;
      await t.run(
        'INSERT INTO user_data(user_id,key,value,updated) VALUES(?,?,?,?) ON CONFLICT(user_id,key) DO UPDATE SET value=excluded.value, updated=excluded.updated',
        uid,
        key,
        text,
        Date.now(),
      );
      return true;
    }, `user-data:${uid}`);
    if (!gespeichert) return c.json(errorBody('Zu viele gespeicherte Schlüssel (höchstens 200).'), 413);
    return c.json({ ok: true });
  });

  // Nutzungsereignisse: nur Metadaten, ohne Personenbezug gespeichert.
  // Die Namen kommen vom Client: Muster und Höchstzahl, damit Datenbank und Metriken nicht beliebig wachsen.
  const bounded = (column: 'tool' | 'type', max: number, pattern: RegExp) => {
    const seen = new Set<string>();
    // Bei mehreren Instanzen vor jedem neuen Namen nachsehen, was die anderen schon gezählt haben
    let geladen = false;
    return async (v: string): Promise<string> => {
      if (!pattern.test(v)) return 'andere';
      if (!geladen || (ctx.db.art === 'postgres' && !seen.has(v) && seen.size < max)) {
        for (const r of await ctx.db.all<{ v: string }>(`SELECT DISTINCT ${column} AS v FROM events_daily WHERE ${column} <> 'andere' LIMIT ?`, max)) seen.add(r.v);
        geladen = true;
      }
      if (!seen.has(v) && seen.size >= max) return 'andere';
      seen.add(v);
      return v;
    };
  };
  const toolName = bounded('tool', MAX_EVENT_TOOLS, /^[A-Za-z0-9_-]{1,64}$/);
  const typeName = bounded('type', MAX_EVENT_TYPES, /^[\w.-]{1,40}$/);
  app.post('/api/events', bodyLimit({ maxSize: 4096, onError: (c) => c.json(errorBody('Zu groß.'), 413) }), async (c) => {
    let b: any;
    try {
      b = await c.req.json();
    } catch {
      return c.json(errorBody('Ungültiges JSON.'), 400);
    }
    const name = /^[\w.-]{1,40}$/;
    if (typeof b?.type !== 'string' || !name.test(b.type) || (b.tool !== undefined && typeof b.tool !== 'string')) {
      return c.json(errorBody('"type" (und optional "tool") muss ein kurzer Name sein.'), 400);
    }
    const tool = b.tool ? await toolName(b.tool) : undefined;
    await recordEvent(ctx.db, { type: await typeName(b.type), tool, ok: b.ok !== false, durationMs: typeof b.durationMs === 'number' ? b.durationMs : 0 });
    if (tool) metrics.inc('bh_tool_events_total', 'Werkzeugaufrufe der Clients', { tool, ok: String(b.ok !== false) });
    return c.body(null, 204);
  });

  // ---- Vorschau-Sandbox (öffentlich, ohne Cookie-Zwang)
  app.get('/sandbox/html', (c) => c.body(SANDBOX_HTML, 200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' }));

  // ---- Office-Editor: Abruf und Rückmeldung (signiert) sowie das Plugin
  app.route('/office-editor', officeEditor.open);
  app.route('/schriften', fontRoutes(ctx));
  if (plugins.length) app.route('/plugins', pluginRoutes(plugins, config));

  // ---- Statische Dateien
  app.get('/office', (c) => c.redirect('/office/'));
  app.get('/office/*', (c) => serveFile(c, config.static.officeDir, new URL(c.req.url).pathname.slice('/office'.length), { spaFallback: true }) ?? c.text('Nicht gefunden', 404));
  app.get('/pyodide/*', (c) => {
    const rest = new URL(c.req.url).pathname.slice('/pyodide'.length);
    // Eigener Ordner zuerst, sonst die mit der Web-App gebauten Dateien (apps/web/dist/pyodide)
    return serveFile(c, config.static.pyodideDir, rest) ?? serveFile(c, config.static.webDir, '/pyodide' + rest) ?? c.text('Nicht gefunden', 404);
  });
  app.get('*', (c) => {
    const p = new URL(c.req.url).pathname;
    if (/^\/(api|v1|auth)(\/|$)/.test(p)) return c.notFound();
    return serveFile(c, config.static.webDir, p, { spaFallback: true }) ?? c.text(config.static.webDir ? 'Die Web-App ist nicht gebaut (apps/web/dist fehlt). In der Entwicklung läuft sie über Vite auf Port 5180.' : 'Nicht gefunden', 404);
  });

  app.notFound((c) => {
    const p = new URL(c.req.url).pathname;
    return /^\/(api|v1|auth)(\/|$)/.test(p) ? c.json(errorBody('Nicht gefunden.', 'not_found'), 404) : c.text('Nicht gefunden', 404);
  });
  app.onError((err, c) => {
    if ('getResponse' in err && typeof (err as any).getResponse === 'function') return (err as any).getResponse();
    console.error('Interner Fehler:', err.message);
    return c.json(errorBody('Interner Fehler.', 'internal_error'), 500);
  });

  return { app, ctx, services, close: async () => void (await serverBrowser.browser?.close()) };
}
