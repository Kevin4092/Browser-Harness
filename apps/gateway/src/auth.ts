/**
 * Anmeldung: OIDC und OAuth 2.0 (Authorization Code Flow mit PKCE) mit einem oder mehreren Anbietern,
 * signiertes Sitzungscookie, Bearer-Service-Tokens und der Entwicklungsmodus.
 */
import crypto from 'node:crypto';
import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from 'jose';
import type { GatewayUser } from '@bh/model-client';
import { ZITADEL_METADATA, type AuthProvider } from './auth-config.js';
import { accessDeniedPage, chooserPage } from './auth-pages.js';
import type { AppEnv, Ctx } from './context.js';
import { errorBody } from './context.js';

const SESSION_COOKIE = 'bh_session';
const FLOW_COOKIE = 'bh_oidc';

const DEV_USER: GatewayUser = { id: 'dev', name: 'Entwickler', email: 'entwickler@example.test', department: 'Entwicklung', roles: ['admin'] };

function b64url(buf: Buffer | string): string {
  return Buffer.from(buf).toString('base64url');
}

function sign(secret: string, payload: string): string {
  return crypto.createHmac('sha256', secret).update(payload).digest('base64url');
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** Signiert ein JSON-Objekt als `payload.signatur`. */
export function sealToken(secret: string, data: unknown): string {
  const p = b64url(JSON.stringify(data));
  return `${p}.${sign(secret, p)}`;
}

export function openToken<T>(secret: string, token: string | undefined): T | null {
  if (!token) return null;
  const i = token.lastIndexOf('.');
  if (i < 0) return null;
  const p = token.slice(0, i);
  if (!safeEqual(sign(secret, p), token.slice(i + 1))) return null;
  try {
    const data = JSON.parse(Buffer.from(p, 'base64url').toString('utf8')) as T & { exp?: number };
    if (typeof data.exp === 'number' && data.exp < Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}

/** Nur relative Pfade innerhalb dieses Ursprungs als Rücksprungziel zulassen. */
export function safeReturnTo(v: string | undefined | null, origin = 'http://localhost'): string {
  // Browser werfen Tabs und Zeilenumbrüche still weg und lesen "\" als "/": "/<Tab>/fremd" wäre sonst ein fremder Rechner
  if (!v || !v.startsWith('/') || v.startsWith('//') || /[\u0000-\u001f\u007f\\]/.test(v)) return '/';
  try {
    const base = new URL(origin).origin;
    return new URL(v, base).origin === base ? v : '/';
  } catch {
    return '/';
  }
}

/** Rolle für Nutzer von Zusatzanbietern ohne "companyAccess": keine firmenweiten Inhalte */
export const EXTERN_ROLE = 'extern';
export const hasCompanyAccess = (u: GatewayUser): boolean => !u.roles.includes(EXTERN_ROLE);

/** Abteilungen von Zusatzanbietern bekommen ein Präfix, damit sie nie mit Firmenabteilungen zusammenfallen. */
const providerDepartment = (cfg: AuthProvider, dept: string): string => (cfg.prefixed && !dept.startsWith(`${cfg.id}:`) ? `${cfg.id}:${dept}` : dept);

interface ProviderMeta {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  userinfo_endpoint?: string;
  end_session_endpoint?: string;
  token_endpoint_auth_methods_supported?: string[];
}

type Claims = Record<string, any>;

/** Kodierung nach RFC 6749 (Abschnitt 2.3.1) für client_secret_basic */
const formEncode = (v: string) => new URLSearchParams([['', v]]).toString().slice(1);

class ProviderClient {
  private meta?: { at: number; value: ProviderMeta };
  private jwks?: { at: number; keys: JSONWebKeySet };

  constructor(
    private ctx: Ctx,
    readonly cfg: AuthProvider,
  ) {}

  /** Liefert der Anbieter ein ID-Token? Sonst zählt allein der Userinfo-Endpunkt. */
  get isOidc(): boolean {
    return this.cfg.type === 'oidc' || this.cfg.type === 'zitadel';
  }

  async discover(): Promise<ProviderMeta> {
    if (this.meta && Date.now() - this.meta.at < 3_600_000) return this.meta.value;
    let value: ProviderMeta;
    if (this.isOidc) {
      const res = await this.ctx.fetch(`${this.cfg.issuer}/.well-known/openid-configuration`);
      if (!res.ok) throw new Error(`OIDC-Discovery fehlgeschlagen (${res.status})`);
      value = (await res.json()) as ProviderMeta;
      if (!value.authorization_endpoint || !value.token_endpoint || !value.jwks_uri) throw new Error('OIDC-Discovery unvollständig');
    } else {
      value = { issuer: '', authorization_endpoint: this.cfg.authorizationEndpoint!, token_endpoint: this.cfg.tokenEndpoint!, jwks_uri: '', userinfo_endpoint: this.cfg.userinfoEndpoint };
    }
    this.meta = { at: Date.now(), value };
    return value;
  }

  private async keys(force = false): Promise<JSONWebKeySet> {
    if (!force && this.jwks && Date.now() - this.jwks.at < 600_000) return this.jwks.keys;
    const meta = await this.discover();
    const res = await this.ctx.fetch(meta.jwks_uri);
    if (!res.ok) throw new Error(`JWKS konnte nicht geladen werden (${res.status})`);
    const keys = (await res.json()) as JSONWebKeySet;
    this.jwks = { at: Date.now(), keys };
    return keys;
  }

  private async verifyIdToken(idToken: string, nonce: string): Promise<Claims> {
    const meta = await this.discover();
    const opts = { issuer: meta.issuer, audience: this.cfg.clientId, clockTolerance: 60 };
    let payload;
    try {
      ({ payload } = await jwtVerify(idToken, createLocalJWKSet(await this.keys()), opts));
    } catch (e: any) {
      // Schlüsselrotation: einmal mit frisch geladenen Schlüsseln wiederholen
      if (e?.code !== 'ERR_JWKS_NO_MATCHING_KEY') throw e;
      ({ payload } = await jwtVerify(idToken, createLocalJWKSet(await this.keys(true)), opts));
    }
    if (payload.nonce !== nonce) throw new Error('Nonce stimmt nicht überein');
    return payload as Claims;
  }

  /** Reihenfolge, in der die Client-Authentifizierung versucht wird */
  private authMethods(meta: ProviderMeta): ('basic' | 'post' | 'none')[] {
    if (!this.cfg.clientSecret || this.cfg.clientAuth === 'none') return ['none'];
    if (this.cfg.clientAuth !== 'auto') return [this.cfg.clientAuth];
    const supported = meta.token_endpoint_auth_methods_supported;
    if (!supported) return ['post', 'basic'];
    const both = (['post', 'basic'] as const).filter((m) => supported.includes(`client_secret_${m}`));
    return both.length ? both : ['post', 'basic'];
  }

  private async exchange(code: string, verifier: string, redirectUri: string): Promise<{ id_token?: string; access_token?: string }> {
    const meta = await this.discover();
    const { clientId, clientSecret } = this.cfg;
    let failure = '';
    for (const method of this.authMethods(meta)) {
      const form = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier });
      const headers: Record<string, string> = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' };
      if (method === 'basic') headers.Authorization = `Basic ${Buffer.from(`${formEncode(clientId)}:${formEncode(clientSecret!)}`).toString('base64')}`;
      else form.set('client_id', clientId);
      if (method === 'post') form.set('client_secret', clientSecret!);
      const res = await this.ctx.fetch(meta.token_endpoint, { method: 'POST', headers, body: form });
      const data: any = await res.json().catch(() => ({}));
      if (res.ok && !data.error && (this.isOidc ? data.id_token : data.access_token)) return data;
      failure = `Token-Austausch fehlgeschlagen (${res.status}${data.error ? ': ' + data.error : ''}, Client-Authentifizierung "${method}")`;
      // Nur bei abgelehnter Client-Authentifizierung die andere Variante versuchen
      if (data.error !== 'invalid_client' && res.status !== 401) break;
    }
    throw new Error(failure);
  }

  private async getJson(url: string, accessToken: string): Promise<any> {
    const res = await this.ctx.fetch(url, { headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json', 'User-Agent': 'browser-harness-gateway' } });
    return res.ok ? await res.json().catch(() => null) : null;
  }

  private async userinfo(accessToken: string): Promise<Claims> {
    const { userinfo_endpoint: url } = await this.discover();
    if (!url) return {};
    const info = await this.getJson(url, accessToken);
    if (!info || typeof info !== 'object' || Array.isArray(info)) return {};
    if (this.cfg.type !== 'github') return info;
    // GitHub: bestätigte Adresse und Organisationen stehen an eigenen Endpunkten
    const [emails, orgs] = await Promise.all([this.getJson(`${url}/emails`, accessToken), this.getJson(`${url}/orgs`, accessToken)]);
    const mail = Array.isArray(emails) ? emails.find((m) => m?.primary && m?.verified) : undefined;
    return {
      ...info,
      email: mail?.email,
      email_verified: !!mail,
      groups: Array.isArray(orgs) ? orgs.map((o) => String(o?.login)) : [],
    };
  }

  /** Tauscht den Code ein und liefert die geprüften Angaben zum Nutzer. */
  async claims(code: string, verifier: string, nonce: string, redirectUri: string): Promise<Claims> {
    const tokens = await this.exchange(code, verifier, redirectUri);
    if (!this.isOidc) return this.userinfo(tokens.access_token!);
    let claims = await this.verifyIdToken(tokens.id_token!, nonce);
    // Viele Anbieter lassen Name, E-Mail, Gruppen oder Abteilung im ID-Token weg
    const incomplete = ['name', 'email', this.cfg.groupsClaim, this.cfg.departmentClaim].some((n) => readClaim(claims, n) === undefined);
    if (tokens.access_token && incomplete) {
      const info = await this.userinfo(tokens.access_token);
      // OIDC Core 5.3.2: Angaben zu einem anderen Nutzer dürfen nicht verwendet werden
      if (info.sub === claims.sub) claims = { ...info, ...claims };
    }
    return this.cfg.type === 'zitadel' ? decodeZitadelMetadata(claims) : claims;
  }
}

/** Zitadel liefert Metadaten Base64-kodiert. */
function decodeZitadelMetadata(claims: Claims): Claims {
  const raw = claims[ZITADEL_METADATA];
  if (!raw || typeof raw !== 'object') return claims;
  const entries = (Array.isArray(raw) ? raw : [raw]).flatMap((o) => Object.entries(o ?? {}));
  return { ...claims, [ZITADEL_METADATA]: Object.fromEntries(entries.map(([k, v]) => [k, Buffer.from(String(v), 'base64').toString('utf8')])) };
}

/** Liest einen Claim. Zuerst zählt der wörtliche Name, sonst der Punkt als Pfad (z. B. "realm_access.roles"). */
export function readClaim(claims: Claims, name: string): unknown {
  if (!claims || typeof claims !== 'object') return undefined;
  if (Object.hasOwn(claims, name)) return claims[name] ?? undefined;
  for (let i = name.lastIndexOf('.'); i > 0; i = name.lastIndexOf('.', i - 1)) {
    const head = name.slice(0, i);
    if (Object.hasOwn(claims, head)) return readClaim(claims[head], name.slice(i + 1));
  }
  return undefined;
}

function claimList(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String);
  if (typeof v === 'string') return v.split(/[,\s]+/).filter(Boolean);
  // Zitadel: { "rolle": { "<Organisation>": "<Domain>" } }
  if (v && typeof v === 'object') return Object.keys(v);
  return [];
}

export function userFromClaims(claims: Claims, cfg: AuthProvider): GatewayUser {
  const id = readClaim(claims, cfg.type === 'oauth2' || cfg.type === 'github' ? cfg.idClaim : 'sub');
  if ((typeof id !== 'string' && typeof id !== 'number') || id === '') throw new Error('Der Anbieter liefert keine Nutzerkennung');
  const groups = claimList(readClaim(claims, cfg.groupsClaim));
  const dept = readClaim(claims, cfg.departmentClaim);
  const roles: string[] = [];
  if (cfg.adminGroup && groups.includes(cfg.adminGroup)) roles.push('admin');
  const department = Array.isArray(dept) ? String(dept[0] ?? '') : typeof dept === 'string' ? dept : '';
  const cleanGroups = [...new Set(groups.map((g) => g.trim()).filter(Boolean))].slice(0, 50);
  return {
    id: cfg.prefixed ? `${cfg.id}:${id}` : String(id),
    name: String(claims.name ?? claims.preferred_username ?? claims.login ?? claims.email ?? id),
    email: typeof claims.email === 'string' ? claims.email : undefined,
    department: department ? providerDepartment(cfg, department) : undefined,
    ...(cleanGroups.length ? { groups: cleanGroups } : {}),
    roles,
  };
}

/** Darf sich der Nutzer anmelden? Ohne Listen gilt: jeder, den der Anbieter kennt. */
export function isAllowed(claims: Claims, cfg: AuthProvider): boolean {
  if (!cfg.allowedGroups.length && !cfg.allowedDomains.length && !cfg.allowedUsers.length) return true;
  if (claimList(readClaim(claims, cfg.groupsClaim)).some((g) => cfg.allowedGroups.includes(g))) return true;
  const id = readClaim(claims, cfg.type === 'oauth2' || cfg.type === 'github' ? cfg.idClaim : 'sub');
  if (id !== undefined && cfg.allowedUsers.includes(String(id).toLowerCase())) return true;
  // Unbestätigte Adressen kann sich jeder ausdenken. Fehlt die Angabe, vertrauen wir nur dem firmeneigenen Anbieter.
  const v = claims.email_verified;
  const verified = v === true || v === 'true' || (v === undefined && !cfg.isPublic);
  if (!verified || typeof claims.email !== 'string') return false;
  const email = claims.email.toLowerCase();
  return cfg.allowedUsers.includes(email) || cfg.allowedDomains.includes(email.slice(email.lastIndexOf('@') + 1));
}

/** Ermittelt den Nutzer einer Anfrage (Bearer-Token, Cookie oder Entwicklungsmodus). */
export function resolveUser(ctx: Ctx, c: { req: { header(n: string): string | undefined } }, cookie: string | undefined): GatewayUser | null {
  const authz = c.req.header('authorization');
  if (authz?.toLowerCase().startsWith('bearer ')) {
    const token = authz.slice(7).trim();
    for (const t of ctx.config.serviceTokens) {
      if (safeEqual(t.token, token)) {
        return { id: `service:${t.name}`, name: t.name, department: t.department ?? 'Dienste', ...(t.groups?.length ? { groups: t.groups } : {}), roles: ['service', ...t.roles] };
      }
    }
    return null;
  }
  const sess = openToken<{ user: GatewayUser; exp: number; provider?: string }>(ctx.config.sessionSecret, cookie);
  if (sess?.user) {
    if (ctx.config.auth.mode === 'dev' || !sess.provider) return sess.user;
    // Rechte nach der aktuellen Konfiguration; entfernte Anbieter verlieren den Zugang sofort
    const p = ctx.config.auth.providers.find((x) => x.id === sess.provider);
    if (!p) return null;
    const u = sess.user;
    return {
      ...u,
      ...(u.department ? { department: providerDepartment(p, u.department) } : {}),
      roles: p.companyAccess ? u.roles : [...u.roles, EXTERN_ROLE],
    };
  }
  if (ctx.config.auth.mode === 'dev') return DEV_USER;
  return null;
}

export function authRoutes(ctx: Ctx): Hono<AppEnv> {
  const r = new Hono<AppEnv>();
  const cfg = ctx.config;
  const secure = cfg.publicUrl.startsWith('https://');
  const clients = new Map(cfg.auth.providers.map((p) => [p.id, new ProviderClient(ctx, p)]));
  const only = clients.size === 1 ? [...clients.values()][0] : undefined;
  const redirectUri = `${cfg.publicUrl}/auth/callback`;

  r.get('/login', async (c) => {
    const returnTo = safeReturnTo(c.req.query('returnTo'), cfg.publicUrl);
    if (!clients.size) return c.redirect(returnTo);
    const wanted = c.req.query('provider');
    const client = wanted ? clients.get(wanted) : only;
    if (!client) return c.html(chooserPage(cfg.auth.providers, returnTo));
    try {
      const meta = await client.discover();
      const verifier = b64url(crypto.randomBytes(48));
      const state = b64url(crypto.randomBytes(24));
      const nonce = b64url(crypto.randomBytes(24));
      const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
      const url = new URL(meta.authorization_endpoint);
      for (const [k, v] of Object.entries({
        response_type: 'code',
        client_id: client.cfg.clientId,
        redirect_uri: redirectUri,
        ...(client.cfg.scopes.length ? { scope: client.cfg.scopes.join(' ') } : {}),
        state,
        ...(client.isOidc ? { nonce } : {}),
        code_challenge: challenge,
        code_challenge_method: 'S256',
      })) {
        url.searchParams.set(k, v);
      }
      setCookie(c, FLOW_COOKIE, sealToken(cfg.sessionSecret, { provider: client.cfg.id, state, nonce, verifier, returnTo, exp: Date.now() + 10 * 60_000 }), {
        httpOnly: true,
        secure,
        sameSite: 'Lax',
        path: '/auth',
        maxAge: 600,
      });
      return c.redirect(url.toString());
    } catch (e) {
      console.error(`Anmeldung über ${client.cfg.id} nicht möglich:`, (e as Error).message);
      return c.json(errorBody('Der Anmeldedienst ist nicht erreichbar.'), 502);
    }
  });

  r.get('/callback', async (c) => {
    if (!clients.size) return c.redirect('/');
    const flow = openToken<{ provider: string; state: string; nonce: string; verifier: string; returnTo: string }>(cfg.sessionSecret, getCookie(c, FLOW_COOKIE));
    deleteCookie(c, FLOW_COOKIE, { path: '/auth' });
    const err = c.req.query('error');
    if (err) return c.json(errorBody(`Anmeldung abgelehnt: ${err}`), 400);
    const code = c.req.query('code');
    const state = c.req.query('state');
    const client = flow && clients.get(flow.provider);
    if (!flow || !client || !code || !state || !safeEqual(flow.state, state)) {
      return c.json(errorBody('Ungültiger oder abgelaufener Anmeldevorgang. Bitte erneut anmelden.'), 400);
    }
    try {
      // RFC 9207: Die Antwort muss vom gewählten Anbieter stammen
      const iss = c.req.query('iss');
      if (iss && client.isOidc && iss !== (await client.discover()).issuer) throw new Error('Antwort stammt von einem anderen Anbieter');
      const claims = await client.claims(code, flow.verifier, flow.nonce, redirectUri);
      const user = userFromClaims(claims, client.cfg);
      if (!isAllowed(claims, client.cfg)) {
        console.warn(`Anmeldung über ${client.cfg.id} abgewiesen: Konto ist nicht freigegeben.`);
        return c.html(accessDeniedPage(client.cfg.label), 403);
      }
      const exp = Date.now() + cfg.sessionHours * 3_600_000;
      setCookie(c, SESSION_COOKIE, sealToken(cfg.sessionSecret, { user, exp, provider: client.cfg.id }), {
        httpOnly: true,
        secure,
        sameSite: 'Lax',
        path: '/',
        maxAge: cfg.sessionHours * 3600,
      });
      return c.redirect(safeReturnTo(flow.returnTo, cfg.publicUrl));
    } catch (e) {
      console.error(`Rückruf von ${client.cfg.id} fehlgeschlagen:`, (e as Error).message);
      return c.json(errorBody('Die Anmeldung konnte nicht abgeschlossen werden.'), 401);
    }
  });

  r.get('/logout', async (c) => {
    const sess = openToken<{ provider?: string }>(cfg.sessionSecret, getCookie(c, SESSION_COOKIE));
    deleteCookie(c, SESSION_COOKIE, { path: '/', secure });
    const client = (sess?.provider && clients.get(sess.provider)) || only;
    if (client) {
      try {
        const meta = await client.discover();
        if (meta.end_session_endpoint) {
          const u = new URL(meta.end_session_endpoint);
          u.searchParams.set('client_id', client.cfg.clientId);
          u.searchParams.set('post_logout_redirect_uri', cfg.publicUrl + '/');
          return c.redirect(u.toString());
        }
      } catch {
        /* dann eben nur lokal abmelden */
      }
    }
    return c.redirect('/');
  });

  return r;
}

export { SESSION_COOKIE };
