/**
 * Anmeldung: OIDC (Authorization Code Flow mit PKCE), signiertes Sitzungscookie,
 * Bearer-Service-Tokens und der Entwicklungsmodus.
 */
import crypto from 'node:crypto';
import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from 'jose';
import type { GatewayUser } from '@bh/model-client';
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
export function safeReturnTo(v: string | undefined | null): string {
  if (!v || !v.startsWith('/') || v.startsWith('//') || v.startsWith('/\\') || /[\r\n]/.test(v)) return '/';
  return v;
}

interface OidcMeta {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  userinfo_endpoint?: string;
  end_session_endpoint?: string;
}

class OidcClient {
  private meta?: { at: number; value: OidcMeta };
  private jwks?: { at: number; keys: JSONWebKeySet };

  constructor(private ctx: Ctx) {}

  private get cfg() {
    return this.ctx.config.auth;
  }

  async discover(): Promise<OidcMeta> {
    if (this.meta && Date.now() - this.meta.at < 3_600_000) return this.meta.value;
    const res = await this.ctx.fetch(`${this.cfg.issuer}/.well-known/openid-configuration`);
    if (!res.ok) throw new Error(`OIDC-Discovery fehlgeschlagen (${res.status})`);
    const value = (await res.json()) as OidcMeta;
    if (!value.authorization_endpoint || !value.token_endpoint || !value.jwks_uri) throw new Error('OIDC-Discovery unvollständig');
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

  async verifyIdToken(idToken: string, nonce: string): Promise<Record<string, any>> {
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
    return payload as Record<string, any>;
  }

  async exchange(code: string, verifier: string, redirectUri: string): Promise<{ id_token: string; access_token?: string }> {
    const meta = await this.discover();
    const form = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      client_id: this.cfg.clientId,
      code_verifier: verifier,
    });
    if (this.cfg.clientSecret) form.set('client_secret', this.cfg.clientSecret);
    const res = await this.ctx.fetch(meta.token_endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: form,
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok || !data.id_token) throw new Error(`Token-Austausch fehlgeschlagen (${res.status}${data.error ? ': ' + data.error : ''})`);
    return data;
  }

  async userinfo(accessToken: string): Promise<Record<string, any>> {
    const meta = await this.discover();
    if (!meta.userinfo_endpoint) return {};
    const res = await this.ctx.fetch(meta.userinfo_endpoint, { headers: { Authorization: `Bearer ${accessToken}` } });
    return res.ok ? ((await res.json().catch(() => ({}))) as Record<string, any>) : {};
  }
}

function claimList(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String);
  if (typeof v === 'string') return v.split(/[,\s]+/).filter(Boolean);
  return [];
}

export function userFromClaims(claims: Record<string, any>, cfg: Ctx['config']['auth']): GatewayUser {
  const groups = claimList(claims[cfg.groupsClaim]);
  const dept = claims[cfg.departmentClaim];
  const roles: string[] = [];
  if (cfg.adminGroup && groups.includes(cfg.adminGroup)) roles.push('admin');
  return {
    id: String(claims.sub),
    name: String(claims.name ?? claims.preferred_username ?? claims.email ?? claims.sub),
    email: typeof claims.email === 'string' ? claims.email : undefined,
    department: Array.isArray(dept) ? String(dept[0] ?? '') || undefined : typeof dept === 'string' && dept ? dept : undefined,
    roles,
  };
}

/** Ermittelt den Nutzer einer Anfrage (Bearer-Token, Cookie oder Entwicklungsmodus). */
export function resolveUser(ctx: Ctx, c: { req: { header(n: string): string | undefined } }, cookie: string | undefined): GatewayUser | null {
  const authz = c.req.header('authorization');
  if (authz?.toLowerCase().startsWith('bearer ')) {
    const token = authz.slice(7).trim();
    for (const t of ctx.config.serviceTokens) {
      if (safeEqual(t.token, token)) {
        return { id: `service:${t.name}`, name: t.name, department: t.department ?? 'Dienste', roles: ['service', ...t.roles] };
      }
    }
    return null;
  }
  const sess = openToken<{ user: GatewayUser; exp: number }>(ctx.config.sessionSecret, cookie);
  if (sess?.user) return sess.user;
  if (ctx.config.auth.mode === 'dev') return DEV_USER;
  return null;
}

export function authRoutes(ctx: Ctx): Hono<AppEnv> {
  const r = new Hono<AppEnv>();
  const cfg = ctx.config;
  const secure = cfg.publicUrl.startsWith('https://');
  const oidc = cfg.auth.mode === 'oidc' ? new OidcClient(ctx) : null;
  const redirectUri = `${cfg.publicUrl}/auth/callback`;

  r.get('/login', async (c) => {
    const returnTo = safeReturnTo(c.req.query('returnTo'));
    if (!oidc) return c.redirect(returnTo);
    try {
      const meta = await oidc.discover();
      const verifier = b64url(crypto.randomBytes(48));
      const state = b64url(crypto.randomBytes(24));
      const nonce = b64url(crypto.randomBytes(24));
      const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
      const url = new URL(meta.authorization_endpoint);
      for (const [k, v] of Object.entries({
        response_type: 'code',
        client_id: cfg.auth.clientId,
        redirect_uri: redirectUri,
        scope: cfg.auth.scopes.join(' '),
        state,
        nonce,
        code_challenge: challenge,
        code_challenge_method: 'S256',
      })) {
        url.searchParams.set(k, v);
      }
      setCookie(c, FLOW_COOKIE, sealToken(cfg.sessionSecret, { state, nonce, verifier, returnTo, exp: Date.now() + 10 * 60_000 }), {
        httpOnly: true,
        secure,
        sameSite: 'Lax',
        path: '/auth',
        maxAge: 600,
      });
      return c.redirect(url.toString());
    } catch (e) {
      console.error('OIDC-Anmeldung nicht möglich:', (e as Error).message);
      return c.json(errorBody('Der Anmeldedienst ist nicht erreichbar.'), 502);
    }
  });

  r.get('/callback', async (c) => {
    if (!oidc) return c.redirect('/');
    const flow = openToken<{ state: string; nonce: string; verifier: string; returnTo: string }>(cfg.sessionSecret, getCookie(c, FLOW_COOKIE));
    deleteCookie(c, FLOW_COOKIE, { path: '/auth' });
    const err = c.req.query('error');
    if (err) return c.json(errorBody(`Anmeldung abgelehnt: ${err}`), 400);
    const code = c.req.query('code');
    const state = c.req.query('state');
    if (!flow || !code || !state || !safeEqual(flow.state, state)) {
      return c.json(errorBody('Ungültiger oder abgelaufener Anmeldevorgang. Bitte erneut anmelden.'), 400);
    }
    try {
      const tokens = await oidc.exchange(code, flow.verifier, redirectUri);
      let claims = await oidc.verifyIdToken(tokens.id_token, flow.nonce);
      // Fehlen Gruppen/Abteilung im ID-Token, aus dem Userinfo-Endpunkt ergänzen
      if (tokens.access_token && (claims[cfg.auth.groupsClaim] === undefined || claims[cfg.auth.departmentClaim] === undefined)) {
        claims = { ...(await oidc.userinfo(tokens.access_token)), ...claims };
      }
      const user = userFromClaims(claims, cfg.auth);
      const exp = Date.now() + cfg.sessionHours * 3_600_000;
      setCookie(c, SESSION_COOKIE, sealToken(cfg.sessionSecret, { user, exp }), {
        httpOnly: true,
        secure,
        sameSite: 'Lax',
        path: '/',
        maxAge: cfg.sessionHours * 3600,
      });
      return c.redirect(safeReturnTo(flow.returnTo));
    } catch (e) {
      console.error('OIDC-Rückruf fehlgeschlagen:', (e as Error).message);
      return c.json(errorBody('Die Anmeldung konnte nicht abgeschlossen werden.'), 401);
    }
  });

  r.get('/logout', async (c) => {
    deleteCookie(c, SESSION_COOKIE, { path: '/', secure });
    if (oidc) {
      try {
        const meta = await oidc.discover();
        if (meta.end_session_endpoint) {
          const u = new URL(meta.end_session_endpoint);
          u.searchParams.set('client_id', cfg.auth.clientId);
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
