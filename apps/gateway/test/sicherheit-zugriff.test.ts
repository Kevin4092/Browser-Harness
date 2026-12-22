/** Anmeldung, Zusatzanbieter, Rücksprungziel, Entwicklungsmodus. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { safeReturnTo, sealToken, userFromClaims } from '../src/auth.js';
import { resolveProviders } from '../src/auth-config.js';
import { GATEWAY_DIR, resolveConfig } from '../src/config.js';
import { BASE, makeApp, post } from './helpers.js';

const SESSION = 'x'.repeat(40);
const provider = (n: string) => ({ type: 'oauth2', public: false, clientId: n, authorizationEndpoint: `https://${n}.example/a`, tokenEndpoint: `https://${n}.example/t`, userinfoEndpoint: `https://${n}.example/u` });

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-extern-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
};
write('ext/alle/befehle/firma.md', '---\ndescription: Firma\n---\nInterner Befehl');
write('ext/alle/assistenten/firma.md', '---\nname: Firmenhilfe\n---\nIntern');
write('ext/alle/rechte.json', JSON.stringify({ deny: ['Shell'] }));
write('ext/partner/erweiterung.json', JSON.stringify({ departments: ['partner:Buchhaltung'] }));
write('ext/partner/befehle/gast.md', '---\ndescription: Gast\n---\nFür Partner');
write('skills/intern/SKILL.md', '---\nname: intern\ndescription: Intern\n---\nGeheim');

function app(partner: Record<string, unknown> = {}) {
  const m = makeApp({
    auth: { mode: 'oidc', ...provider('haupt'), providers: [{ id: 'partner', ...provider('partner'), ...partner }] },
    extensionsDir: path.join(dir, 'ext'),
    skillsDir: path.join(dir, 'skills'),
    instructions: { company: 'Firmeninternes', departments: { Buchhaltung: 'Nur Buchhaltung' } },
    announcements: [{ text: 'Interne Meldung' }],
  });
  const login = (providerId: string, claims: Record<string, unknown>, roles: string[] = []) => {
    const cfg = m.config.auth.providers.find((p) => p.id === providerId)!;
    const user = userFromClaims(claims, cfg);
    user.roles.push(...roles);
    return { Cookie: `bh_session=${sealToken(SESSION, { user, provider: providerId, exp: Date.now() + 3_600_000 })}` };
  };
  const get = async (p: string, headers: Record<string, string>) => (await m.app.request(`${BASE}${p}`, { headers })).json() as Promise<any>;
  return { ...m, login, get };
}

async function scene(partner: Record<string, unknown> = {}) {
  const m = app(partner);
  const anna = m.login('haupt', { sub: 'a', name: 'Anna', department: 'Buchhaltung' }, ['admin']);
  const extern = m.login('partner', { sub: 'z', name: 'Zora', department: 'Buchhaltung' });
  await m.get('/api/me', anna);
  for (const [name, visibility] of [['Gehälter', 'department'], ['Handbuch', 'company']]) {
    expect((await post(m.app, '/api/knowledge', { name, visibility }, anna)).status).toBe(201);
  }
  expect((await post(m.app, '/api/assistants', { name: 'Firmenassistent', systemPrompt: 'x', visibility: 'company' }, anna)).status).toBe(201);
  expect((await post(m.app, '/api/assistants', { name: 'Abteilungsassistent', systemPrompt: 'x', visibility: 'department' }, anna)).status).toBe(201);
  return { ...m, anna, extern };
}

describe('Zusatzanbieter', () => {
  it('Abteilungen bekommen ein Präfix', () => {
    const [main, extra] = resolveProviders({ ...provider('haupt'), providers: [{ id: 'partner', ...provider('partner') }] }, {});
    expect(userFromClaims({ sub: '1', department: 'Buchhaltung' }, main!).department).toBe('Buchhaltung');
    expect(userFromClaims({ sub: '1', department: 'Buchhaltung' }, extra!).department).toBe('partner:Buchhaltung');
    expect(userFromClaims({ sub: '1' }, extra!).department).toBeUndefined();
  });

  it('ohne companyAccess: keine firmenweiten Inhalte', async () => {
    const s = await scene();
    expect((await s.get('/api/knowledge', s.extern)).bases).toEqual([]);
    expect((await s.get('/api/assistants', s.extern)).assistants).toEqual([]);
    expect((await s.get('/api/users', s.extern)).users).toEqual([]);
    const cfg = await s.get('/api/config', s.extern);
    expect(cfg.user.department).toBe('partner:Buchhaltung');
    expect(cfg.instructions).toEqual({});
    expect(cfg.announcements).toEqual([]);
    expect(cfg.skills).toEqual([]);
    expect(cfg.commands.map((c: any) => c.name)).toEqual(['gast']);
    // Einschränkungen gelten weiter
    expect(cfg.permissions).toEqual({ deny: ['Shell'] });
    for (const p of ['/api/skills/intern', '/api/commands/firma']) expect((await s.app.request(`${BASE}${p}`, { headers: s.extern })).status).toBe(404);
    expect((await post(s.app, '/api/knowledge', { name: 'x', visibility: 'company' }, s.extern)).status).toBe(403);
    expect((await post(s.app, '/api/knowledge', { name: 'eigene', visibility: 'department' }, s.extern)).status).toBe(201);
    // Firmennutzer sehen die Partner weiterhin im Verzeichnis, aber nicht deren Abteilungssammlung
    expect((await s.get('/api/users', s.anna)).users.map((u: any) => u.name)).toEqual(['Zora']);
    expect((await s.get('/api/knowledge', s.anna)).bases.map((b: any) => b.name)).toEqual(['Gehälter', 'Handbuch']);
  });

  it('mit companyAccess: firmenweite Inhalte, aber keine Firmenabteilung', async () => {
    const s = await scene({ companyAccess: true });
    expect((await s.get('/api/knowledge', s.extern)).bases.map((b: any) => b.name)).toEqual(['Handbuch']);
    const names = (await s.get('/api/assistants', s.extern)).assistants.map((a: any) => a.name);
    expect(names).toContain('Firmenassistent');
    expect(names).not.toContain('Abteilungsassistent');
    expect((await s.get('/api/users', s.extern)).users.map((u: any) => u.name)).toEqual(['Anna']);
    const cfg = await s.get('/api/config', s.extern);
    expect(cfg.instructions).toEqual({ company: 'Firmeninternes' });
    expect(cfg.announcements).toHaveLength(1);
  });

  it('entfernter Anbieter verliert den Zugang', async () => {
    const m = app();
    const alt = { Cookie: `bh_session=${sealToken(SESSION, { user: { id: 'weg:1', name: 'W', roles: [] }, provider: 'weg', exp: Date.now() + 3_600_000 })}` };
    expect((await m.app.request(`${BASE}/api/me`, { headers: alt })).status).toBe(401);
  });
});

describe('Rücksprungziel', () => {
  it('lehnt Steuerzeichen und Backslashes ab', () => {
    for (const bad of ['/\t/fremd.example', '/\n/fremd.example', '/a\\b', '/\x00', '/\t\\fremd.example']) expect(safeReturnTo(bad, 'https://ki.example')).toBe('/');
    expect(safeReturnTo('/a/b?c=%09#d', 'https://ki.example')).toBe('/a/b?c=%09#d');
  });
});

describe('Anmeldemodus', () => {
  const cfg = (env: Record<string, string>, raw: Record<string, any> = {}) => resolveConfig(raw, GATEWAY_DIR, { BH_SESSION_SECRET: SESSION, ...env });
  const oidc = { BH_OIDC_ISSUER: 'https://idp.example', BH_OIDC_CLIENT_ID: 'c' };

  it('nur "dev" oder "oidc"', () => {
    for (const v of ['oicd', 'OpenID', 'aus']) expect(() => cfg({ BH_AUTH_MODE: v })).toThrow(/Anmeldemodus/);
    expect(() => cfg({}, { auth: { mode: true } })).toThrow(/Anmeldemodus/);
    for (const v of ['OIDC', ' oidc ']) expect(cfg({ BH_AUTH_MODE: v, ...oidc }).auth.mode).toBe('oidc');
    expect(cfg({}).auth.mode).toBe('dev');
  });

  it('dev nur auf dem eigenen Rechner oder mit BH_DEV_OFFEN=1', () => {
    for (const host of ['127.0.0.1', 'localhost', '::1']) expect(cfg({ BH_HOST: host }).host).toBe(host);
    for (const host of ['0.0.0.0', '::', '192.0.2.5']) expect(() => cfg({ BH_HOST: host })).toThrow(/BH_DEV_OFFEN/);
    expect(cfg({ BH_HOST: '0.0.0.0', BH_DEV_OFFEN: '1' }).host).toBe('0.0.0.0');
  });
});

describe('Entwicklungsmodus gegen DNS-Rebinding', () => {
  it('nimmt nur bekannte Rechnernamen an', async () => {
    const m = makeApp({ publicUrl: 'http://dev.firma.example:8787', officeEditor: { url: 'http://office.example', gatewayUrl: 'http://gateway:8787', secret: 's'.repeat(40) } });
    const status = async (host: string) => (await m.app.request(`http://${host}/api/me`)).status;
    for (const host of ['localhost:5180', '127.0.0.1:8787', '[::1]:8787', 'ki.localhost', 'dev.firma.example:8787', 'gateway:8787']) expect(await status(host), host).toBe(200);
    for (const host of ['fremd.example', 'localhost.fremd.example', '192.0.2.5']) expect(await status(host), host).toBe(403);
    const res = await m.app.request(`${BASE}/api/me`, { headers: { Host: 'fremd.example' } });
    expect(res.status).toBe(403);
  });
});

describe('Nutzerwechsel im selben Browser', () => {
  it('lehnt Anfragen einer Seite ab, die für einen anderen Nutzer geöffnet wurde', async () => {
    const m = app();
    const bernd = m.login('haupt', { sub: 'bernd', name: 'Bernd' });
    const page = (id: string) => ({ ...bernd, 'X-BH-User': encodeURIComponent(id) });
    const { user } = await m.get('/api/me', bernd);

    // Annas alter Tab: Die Anfrage käme sonst in Bernds Konto an
    const put = (headers: Record<string, string>) =>
      m.app.request(`${BASE}/api/user-data/personal-instructions`, { method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ value: 'Annas Text' }) });
    const res = await put(page('Änna'));
    expect(res.status).toBe(409);
    expect((await res.json()).error.type).toBe('user_changed');
    expect((await m.get('/api/user-data/personal-instructions', bernd)).value ?? null).toBeNull();
    expect((await m.app.request(`${BASE}/v1/models`, { headers: page('Änna') })).status).toBe(409);

    // Die Seite kann nachsehen, wer angemeldet ist; Bernds eigene Seite und Aufrufe ohne Angabe gehen durch
    expect((await m.get('/api/me', page('Änna'))).user.id).toBe(user.id);
    expect((await put(page(user.id))).status).toBe(200);
    expect((await m.app.request(`${BASE}/v1/models`, { headers: bernd })).status).toBe(200);
  });
});
