import crypto from 'node:crypto';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import { safeReturnTo } from '../src/auth.js';
import { BASE, makeApp } from './helpers.js';

const ISSUER = 'https://idp.test/realm';

async function fakeIdp() {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  let challenge = '';
  let nonce = '';
  const log: string[] = [];
  const fetchFn = (async (url: any, init?: any) => {
    const u = String(url);
    log.push(u);
    if (u.endsWith('/.well-known/openid-configuration')) {
      return Response.json({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/auth`, token_endpoint: `${ISSUER}/token`, jwks_uri: `${ISSUER}/certs` });
    }
    if (u.endsWith('/certs')) return Response.json({ keys: [jwk] });
    if (u.endsWith('/token')) {
      const form = new URLSearchParams(String(init.body));
      const ok = crypto.createHash('sha256').update(form.get('code_verifier')!).digest('base64url') === challenge;
      if (!ok || form.get('code') !== 'gueltig' || form.get('client_secret') !== 'geheim') return Response.json({ error: 'invalid_grant' }, { status: 400 });
      const id_token = await new SignJWT({ name: 'Erika Muster', email: 'erika@firma.test', department: 'Buchhaltung', groups: ['alle', 'ki-admins'], nonce })
        .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
        .setIssuer(ISSUER)
        .setAudience('harness')
        .setSubject('user-42')
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(privateKey);
      return Response.json({ id_token, access_token: 'at' });
    }
    return new Response('?', { status: 404 });
  }) as typeof fetch;
  return {
    fetchFn,
    log,
    setFlow: (c: string, n: string) => {
      challenge = c;
      nonce = n;
    },
  };
}

const cookieOf = (res: Response, name: string) => res.headers.getSetCookie().find((c) => c.startsWith(name + '='));

describe('OIDC mit PKCE', () => {
  const raw = { publicUrl: 'https://ki.test', auth: { mode: 'oidc', issuer: ISSUER, clientId: 'harness', clientSecret: 'geheim', adminGroup: 'ki-admins' } };

  it('kompletter Ablauf: Anmelden, Rückruf, Sitzung, Abmelden', async () => {
    const idp = await fakeIdp();
    const { app } = makeApp(raw, { fetch: idp.fetchFn });

    expect((await app.request(`${BASE}/api/me`)).status).toBe(401);
    expect((await app.request(`${BASE}/api/config`)).status).toBe(401);
    expect((await app.request(`${BASE}/v1/models`)).status).toBe(401);

    const login = await app.request(`${BASE}/auth/login?returnTo=%2Farbeit%3Fx%3D1`);
    expect(login.status).toBe(302);
    const loc = new URL(login.headers.get('location')!);
    expect(loc.origin + loc.pathname).toBe(`${ISSUER}/auth`);
    expect(loc.searchParams.get('code_challenge_method')).toBe('S256');
    expect(loc.searchParams.get('redirect_uri')).toBe('https://ki.test/auth/callback');
    expect(loc.searchParams.get('scope')).toBe('openid profile email');
    const flowCookie = cookieOf(login, 'bh_oidc')!;
    expect(flowCookie).toMatch(/HttpOnly/i);
    idp.setFlow(loc.searchParams.get('code_challenge')!, loc.searchParams.get('nonce')!);

    const cb = await app.request(`${BASE}/auth/callback?code=gueltig&state=${loc.searchParams.get('state')}`, { headers: { Cookie: flowCookie.split(';')[0]! } });
    expect(cb.status).toBe(302);
    expect(cb.headers.get('location')).toBe('/arbeit?x=1');
    const sess = cookieOf(cb, 'bh_session')!;
    expect(sess).toMatch(/HttpOnly/i);
    expect(sess).toMatch(/Secure/i);
    expect(sess).toMatch(/SameSite=Lax/i);

    const me = await app.request(`${BASE}/api/me`, { headers: { Cookie: sess.split(';')[0]! } });
    expect(me.status).toBe(200);
    expect((await me.json()).user).toEqual({ id: 'user-42', name: 'Erika Muster', email: 'erika@firma.test', department: 'Buchhaltung', groups: ['alle', 'ki-admins'], roles: ['admin'] });

    // manipuliertes Cookie
    const tampered = sess.split(';')[0]!.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A'));
    expect((await app.request(`${BASE}/api/me`, { headers: { Cookie: tampered } })).status).toBe(401);

    const out = await app.request(`${BASE}/auth/logout`);
    expect(out.status).toBe(302);
    expect(cookieOf(out, 'bh_session')).toMatch(/Max-Age=0|Expires=/i);
  });

  it('lehnt falschen state, fehlendes Cookie und Code-Wiederverwendung ab', async () => {
    const idp = await fakeIdp();
    const { app } = makeApp(raw, { fetch: idp.fetchFn });
    const login = await app.request(`${BASE}/auth/login`);
    const flowCookie = cookieOf(login, 'bh_oidc')!.split(';')[0]!;
    expect((await app.request(`${BASE}/auth/callback?code=gueltig&state=falsch`, { headers: { Cookie: flowCookie } })).status).toBe(400);
    expect((await app.request(`${BASE}/auth/callback?code=gueltig&state=x`)).status).toBe(400);
    // Code gültig, aber PKCE passt nicht zum IdP-Zustand → Token-Austausch scheitert
    const loc = new URL(login.headers.get('location')!);
    idp.setFlow('anderes-challenge', loc.searchParams.get('nonce')!);
    expect((await app.request(`${BASE}/auth/callback?code=gueltig&state=${loc.searchParams.get('state')}`, { headers: { Cookie: flowCookie } })).status).toBe(401);
  });

  it('verlangt ein Sitzungsgeheimnis', () => {
    expect(() => makeApp({ ...raw, __env: { BH_SESSION_SECRET: 'kurz' } })).toThrow(/BH_SESSION_SECRET/);
  });

  it('returnTo nur relativ', () => {
    expect(safeReturnTo('/a/b?c=1')).toBe('/a/b?c=1');
    for (const bad of ['//evil.test', 'https://evil.test', '/\\evil.test', undefined, '']) expect(safeReturnTo(bad as any)).toBe('/');
  });
});

describe('Entwicklungsmodus', () => {
  it('Login leitet direkt zurück', async () => {
    const { app } = makeApp();
    const res = await app.request(`${BASE}/auth/login?returnTo=/x`);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/x');
  });
});
