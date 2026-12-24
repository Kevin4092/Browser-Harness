import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { describe, expect, it, vi } from 'vitest';
import { isAllowed, readClaim, userFromClaims } from '../src/auth.js';
import { resolveProviders } from '../src/auth-config.js';
import { BASE, makeApp } from './helpers.js';

const ZITADEL = 'https://firma.zitadel.test';
const ROLES = 'urn:zitadel:iam:org:project:roles';
const META = 'urn:zitadel:iam:user:metadata';
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

interface IdpOptions {
  idToken?: Record<string, unknown>;
  userinfo?: Record<string, unknown>;
  /** Akzeptierte Client-Authentifizierung */
  accept?: 'basic' | 'post' | 'none';
  supported?: string[];
  secret?: string;
}

/** Zitadel-ähnlicher Anbieter: Profilangaben und Rollen nur im Userinfo-Endpunkt */
async function idp(o: IdpOptions = {}) {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  const state = { nonce: '', tokenCalls: [] as string[] };
  const fetchFn = (async (url: any, init?: any) => {
    const u = String(url);
    if (u.endsWith('/.well-known/openid-configuration')) {
      return Response.json({
        issuer: ZITADEL, authorization_endpoint: `${ZITADEL}/oauth/v2/authorize`, token_endpoint: `${ZITADEL}/oauth/v2/token`, jwks_uri: `${ZITADEL}/oauth/v2/keys`,
        userinfo_endpoint: `${ZITADEL}/oidc/v1/userinfo`, end_session_endpoint: `${ZITADEL}/oidc/v1/end_session`, token_endpoint_auth_methods_supported: o.supported ?? ['none', 'client_secret_basic', 'client_secret_post'],
      });
    }
    if (u.endsWith('/keys')) return Response.json({ keys: [jwk] });
    if (u.endsWith('/token')) {
      const form = new URLSearchParams(String(init.body));
      const basic = init.headers.Authorization as string | undefined;
      const method = basic ? 'basic' : form.has('client_secret') ? 'post' : 'none';
      state.tokenCalls.push(method);
      const secretOk = method === 'none' || (basic ? Buffer.from(basic.slice(6), 'base64').toString() === `harness:${new URLSearchParams([['', o.secret ?? 'geheim']]).toString().slice(1)}` : form.get('client_secret') === (o.secret ?? 'geheim'));
      if (method !== (o.accept ?? 'basic') || !secretOk) return Response.json({ error: 'invalid_client' }, { status: 400 });
      const id_token = await new SignJWT({ nonce: state.nonce, ...o.idToken })
        .setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuer(ZITADEL).setAudience(['harness', 'projekt']).setSubject('2811').setIssuedAt().setExpirationTime('5m').sign(privateKey);
      return Response.json({ id_token, access_token: 'at' });
    }
    if (u.endsWith('/userinfo')) return Response.json(o.userinfo ?? {});
    return new Response('?', { status: 404 });
  }) as typeof fetch;
  return { fetchFn, state };
}

const cookie = (res: Response, name: string) => res.headers.getSetCookie().find((c) => c.startsWith(name + '='))!.split(';')[0]!;

async function login(app: ReturnType<typeof makeApp>['app'], opts: { provider?: string; onNonce?: (n: string) => void; extra?: string } = {}) {
  const start = await app.request(`${BASE}/auth/login?returnTo=/x${opts.provider ? `&provider=${opts.provider}` : ''}`);
  expect(start.status).toBe(302);
  const loc = new URL(start.headers.get('location')!);
  opts.onNonce?.(loc.searchParams.get('nonce') ?? '');
  const res = await app.request(`${BASE}/auth/callback?code=c&state=${loc.searchParams.get('state')}${opts.extra ?? ''}`, { headers: { Cookie: cookie(start, 'bh_oidc') } });
  const me = async () => (await (await app.request(`${BASE}/api/me`, { headers: { Cookie: cookie(res, 'bh_session') } })).json()).user;
  return { loc, res, me };
}

const zitadelRaw = { type: 'zitadel', issuer: ZITADEL, clientId: 'harness', clientSecret: 'geheim', adminGroup: 'ki-admin' };
const zitadelUserinfo = {
  sub: '2811', name: 'Erika Muster', email: 'erika@firma.test', email_verified: true,
  [ROLES]: { 'ki-admin': { '1': 'firma.zitadel.test' }, 'ki-nutzer': { '1': 'firma.zitadel.test' } },
  [META]: { department: b64('Einkauf & Qualität') },
};

describe('Zitadel', () => {
  it('liest Rollen, Profil und Abteilung aus dem Userinfo-Endpunkt', async () => {
    const z = await idp({ userinfo: zitadelUserinfo });
    const { app } = makeApp({ publicUrl: 'https://ki.test', auth: { mode: 'oidc', ...zitadelRaw } }, { fetch: z.fetchFn });
    const r = await login(app, { onNonce: (n) => (z.state.nonce = n) });
    expect(r.loc.searchParams.get('scope')).toBe(`openid profile email ${META} urn:zitadel:iam:org:project:role:ki-admin`);
    expect(r.res.headers.get('location')).toBe('/x');
    expect(await r.me()).toEqual({ id: '2811', name: 'Erika Muster', email: 'erika@firma.test', department: 'Einkauf & Qualität', groups: ['ki-admin', 'ki-nutzer'], roles: ['admin'] });

    const out = await app.request(`${BASE}/auth/logout`, { headers: { Cookie: cookie(r.res, 'bh_session') } });
    expect(out.headers.get('location')).toMatch(/^https:\/\/firma\.zitadel\.test\/oidc\/v1\/end_session\?client_id=harness&/);
  });

  it('wechselt von Post zu Basic, beachtet clientAuth und kommt ohne Geheimnis aus', async () => {
    const run = async (auth: Record<string, unknown>, o: IdpOptions) => {
      const z = await idp({ userinfo: zitadelUserinfo, ...o });
      const { app } = makeApp({ auth: { mode: 'oidc', ...zitadelRaw, ...auth } }, { fetch: z.fetchFn });
      const r = await login(app, { onNonce: (n) => (z.state.nonce = n) });
      return [r.res.status, z.state.tokenCalls];
    };
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await run({ clientSecret: 'a b+c:ü%' }, { accept: 'basic', secret: 'a b+c:ü%' })).toEqual([302, ['post', 'basic']]);
    expect(await run({}, { accept: 'basic', supported: ['client_secret_basic'] })).toEqual([302, ['basic']]);
    expect(await run({ clientAuth: 'post' }, { accept: 'basic' })).toEqual([401, ['post']]);
    expect(await run({ clientSecret: undefined }, { accept: 'none' })).toEqual([302, ['none']]);
    err.mockRestore();
  });

  it('verwirft Userinfo zu einem anderen Nutzer und Antworten eines anderen Anbieters', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const z = await idp({ userinfo: { ...zitadelUserinfo, sub: 'fremd' } });
    const { app } = makeApp({ auth: { mode: 'oidc', ...zitadelRaw } }, { fetch: z.fetchFn });
    const r = await login(app, { onNonce: (n) => (z.state.nonce = n) });
    expect(await r.me()).toEqual({ id: '2811', name: '2811', roles: [] });
    expect((await login(app, { onNonce: (n) => (z.state.nonce = n), extra: '&iss=https%3A%2F%2Fevil.test' })).res.status).toBe(401);
    err.mockRestore();
  });

  it('lässt nur freigegebene Rollen hinein', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const z = await idp({ userinfo: zitadelUserinfo });
    const mk = (allowedGroups: string[]) => makeApp({ auth: { mode: 'oidc', ...zitadelRaw, allowedGroups } }, { fetch: z.fetchFn }).app;
    const no = await login(mk(['vertrieb']), { onNonce: (n) => (z.state.nonce = n) });
    expect(no.res.status).toBe(403);
    expect(no.res.headers.getSetCookie().some((c) => c.startsWith('bh_session='))).toBe(false);
    expect(await no.res.text()).toContain('nicht freigegeben');
    expect((await login(mk(['ki-nutzer']), { onNonce: (n) => (z.state.nonce = n) })).res.status).toBe(302);
    warn.mockRestore();
  });
});

describe('Mehrere Anbieter und GitHub', () => {
  const github = (over: Record<string, unknown> = {}, orgs: unknown = [{ login: 'firma' }]) =>
    (async (url: any) => {
      const u = String(url);
      if (u === 'https://github.com/login/oauth/access_token') return Response.json({ access_token: 'gho', ...over });
      if (u === 'https://api.github.com/user') return Response.json({ id: 77, login: 'erika', name: null, email: 'falsch@firma.test' });
      if (u.endsWith('/user/emails')) return Response.json([{ email: 'alt@x.test', primary: false, verified: true }, { email: 'erika@privat.test', primary: true, verified: true }]);
      if (u.endsWith('/user/orgs')) return Response.json(orgs);
      return new Response('?', { status: 404 });
    }) as typeof fetch;
  const auth = {
    mode: 'oidc', ...zitadelRaw, label: 'Firmenkonto <Zitadel>',
    providers: [{ id: 'github', type: 'github', clientId: 'gh', clientSecret: 's', allowedGroups: ['firma'] }],
  };

  it('zeigt eine Auswahl und schützt vor eingeschleustem HTML', async () => {
    const { app } = makeApp({ auth }, { fetch: github() });
    const res = await app.request(`${BASE}/auth/login?returnTo=${encodeURIComponent('/a?b="><script>')}`);
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).toContain('provider=haupt');
    expect(html).toContain('provider=github');
    expect(html).toContain('Firmenkonto &#60;Zitadel&#62;');
    expect(html).not.toContain('<script');
  });

  it('GitHub: Kennung mit Präfix, bestätigte Adresse, Organisation als Gruppe', async () => {
    const { app } = makeApp({ auth }, { fetch: github() });
    const r = await login(app, { provider: 'github' });
    expect(r.loc.origin).toBe('https://github.com');
    expect(r.loc.searchParams.has('nonce')).toBe(false);
    expect(await r.me()).toEqual({ id: 'github:77', name: 'erika', email: 'erika@privat.test', groups: ['firma'], roles: ['extern'] }); // Zusatzanbieter ohne companyAccess
    expect((await app.request(`${BASE}/auth/logout`, { headers: { Cookie: cookie(r.res, 'bh_session') } })).headers.get('location')).toBe('/');
  });

  it('GitHub: fremde Organisation und Fehler mit Status 200 werden abgewiesen', async () => {
    const mute = [vi.spyOn(console, 'warn'), vi.spyOn(console, 'error')].map((s) => s.mockImplementation(() => {}));
    expect((await login(makeApp({ auth }, { fetch: github({}, [{ login: 'andere' }]) }).app, { provider: 'github' })).res.status).toBe(403);
    expect((await login(makeApp({ auth }, { fetch: github({ access_token: undefined, error: 'bad_verification_code' }) }).app, { provider: 'github' })).res.status).toBe(401);
    mute.forEach((s) => s.mockRestore());
  });
});

describe('Anbieter prüfen', () => {
  const one = (raw: Record<string, unknown>) => resolveProviders(raw, {})[0]!;
  const oauth = { type: 'oauth2', clientId: 'x', authorizationEndpoint: 'https://a.test/a', tokenEndpoint: 'https://a.test/t', userinfoEndpoint: 'https://a.test/u' };

  it('meldet unvollständige und zu offene Konfigurationen', () => {
    expect(() => resolveProviders({}, {})).toThrow(/auth\.issuer/);
    expect(() => one({ issuer: 'https://i.test', clientId: 'x', type: 'saml' })).toThrow(/unbekannter "type"/);
    expect(() => one({ type: 'github', clientId: 'x' })).toThrow(/jeder ein Konto/);
    expect(() => one({ issuer: 'https://accounts.google.com', clientId: 'x' })).toThrow(/jeder ein Konto/);
    expect(() => one(oauth)).toThrow(/"public": false/);
    expect(one({ ...oauth, public: false }).isPublic).toBe(false);
    expect(() => one({ type: 'oauth2', clientId: 'x' })).toThrow(/tokenEndpoint/);
    const p = { type: 'github', clientId: 'x', allowedUsers: ['1'] };
    for (const id of ['service', 'dev', 'haupt', 'Groß', '']) expect(() => resolveProviders({ providers: [{ ...p, id }] }, {})).toThrow(/"id"/);
    expect(() => resolveProviders({ providers: [{ ...p, id: 'a' }, { ...p, id: 'a' }] }, {})).toThrow(/doppelt/);
  });

  it('Umgebungsvariablen gelten für den Hauptanbieter', () => {
    expect(resolveProviders({}, { BH_OIDC_TYPE: 'zitadel', BH_OIDC_ISSUER: `${ZITADEL}/`, BH_OIDC_CLIENT_ID: 'c' })[0]).toMatchObject({ id: 'haupt', type: 'zitadel', issuer: ZITADEL, groupsClaim: ROLES, prefixed: false });
  });

  it('Claims: wörtlicher Name vor Pfad', () => {
    expect(readClaim({ realm_access: { roles: ['a'] } }, 'realm_access.roles')).toEqual(['a']);
    expect(readClaim({ 'https://firma.test/rollen': ['b'] }, 'https://firma.test/rollen')).toEqual(['b']);
    expect(readClaim({ a: 'text' }, 'a.b')).toBeUndefined();
    expect(readClaim({}, 'constructor')).toBeUndefined();
    expect(() => userFromClaims({}, one({ ...oauth, public: false }))).toThrow(/Nutzerkennung/);
  });

  it('E-Mail zählt nur bestätigt; ohne Angabe nur beim firmeneigenen Anbieter', () => {
    const own = one({ issuer: 'https://i.test', clientId: 'x', allowedDomains: ['@Firma.test'], allowedUsers: ['Gast@extern.test'] });
    const google = one({ issuer: 'https://accounts.google.com', clientId: 'x', allowedDomains: ['firma.test'] });
    expect(isAllowed({ sub: '1', email: 'a@FIRMA.test' }, own)).toBe(true);
    expect(isAllowed({ sub: '1', email: 'gast@extern.test' }, own)).toBe(true);
    expect(isAllowed({ sub: '1', email: 'a@firma.test', email_verified: false }, own)).toBe(false);
    expect(isAllowed({ sub: '1', email: 'a@firma.test.evil.test' }, own)).toBe(false);
    expect(isAllowed({ sub: '1', email: 'a@firma.test' }, google)).toBe(false);
    expect(isAllowed({ sub: '1', email: 'a@firma.test', email_verified: true }, google)).toBe(true);
  });
});
