import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { resolveConfig, GATEWAY_DIR } from '../src/config.js';
import { sealToken, SESSION_COOKIE } from '../src/auth.js';
import { createStorage, loadPlugins, PLUGIN_API } from '../src/plugins.js';
import { BASE, makeApp, post } from './helpers.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-plugins-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
const KEY = 'k'.repeat(40);

function plugin(dir: string, name: string, code: string, manifest: Record<string, unknown> = {}) {
  fs.mkdirSync(path.join(dir, name), { recursive: true });
  fs.writeFileSync(path.join(dir, name, 'plugin.json'), JSON.stringify({ name, version: '1.0.0', apiVersion: PLUGIN_API, ...manifest }));
  fs.writeFileSync(path.join(dir, name, 'index.mjs'), code);
}

const DEMO = `export default (api) => {
  api.serve(async (request, { user, path }) => new Response(user.id + ' ' + path + ' ' + (await request.text())));
  api.addModel({ id: 'fern', label: 'Fern', model: 'fern-1', async send({ body }) {
    if (body.messages[0].content === 'fehler') return Response.json({ error: { message: 'Kein Schlüssel.' } }, { status: 403 });
    return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: body.model } }] }) + '\\n\\ndata: [DONE]\\n\\n');
  } });
  api.addModel({ id: 'nur-admin', label: 'Chefsache (extern)', allowed: (u) => u.roles.includes('admin'), send: async () => Response.json({}) });
};`;

async function load(dir: string) {
  return loadPlugins(resolveConfig({ dataDir: ':memory:' }, GATEWAY_DIR, {}), { BH_PLUGINS_DIR: dir, BH_PLUGINS_KEY: KEY });
}

async function setup() {
  const dir = fs.mkdtempSync(path.join(root, 'p-'));
  plugin(dir, 'demo', DEMO);
  const plugins = await load(dir);
  const secret = 'x'.repeat(40);
  const env = { BH_AUTH_MODE: 'oidc', BH_OIDC_ISSUER: 'https://id.test', BH_OIDC_CLIENT_ID: 'a', BH_OIDC_CLIENT_SECRET: 'b' };
  const t = makeApp({ publicUrl: BASE, __env: env }, { plugins });
  const cookie = (roles: string[]) => `${SESSION_COOKIE}=${sealToken(secret, { user: { id: roles[0] ?? 'u', name: 'N', roles }, exp: Date.now() + 60_000 })}`;
  return { ...t, admin: { cookie: cookie(['admin']) }, user: { cookie: cookie([]) } };
}

describe('Plugins', () => {
  it('ohne BH_PLUGINS_DIR: nichts geladen, kein eigener Pfad', async () => {
    const config = resolveConfig({}, GATEWAY_DIR, {});
    expect(await loadPlugins(config, {})).toEqual([]);
    const t = makeApp();
    expect(t.ctx.config.models).toEqual(t.config.models);
  });

  it('überspringt fehlerhafte Plugins mit Meldung', async () => {
    const dir = fs.mkdtempSync(path.join(root, 'p-'));
    plugin(dir, 'gut', 'export default () => {};');
    plugin(dir, 'syntax', 'export default (');
    plugin(dir, 'wirft', 'export default () => { throw new Error("kaputt"); };');
    plugin(dir, 'alt', 'export default () => {};', { apiVersion: 99 });
    plugin(dir, 'draussen', 'export default () => {};', { main: '../gut/index.mjs' });
    plugin(dir, 'doppelt', `export default (api) => api.addModel({ id: 'testmodell', label: 'x', send() {} });`);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect((await load(dir)).map((p) => p.name)).toEqual(['gut']);
    expect(errors).toHaveBeenCalledTimes(5);
    errors.mockRestore();
  });

  it('Modelle: extern gekennzeichnet, nie Standard, nur für Berechtigte', async () => {
    const t = await setup();
    const config = async (h: Record<string, string>) => (await (await t.app.request(`${BASE}/api/config`, { headers: h })).json()) as any;
    const admin = await config(t.admin);
    expect(admin.models.map((m: any) => m.label)).toEqual([expect.any(String), 'Fern (extern)', 'Chefsache (extern)']);
    expect(admin.defaultModel).toBe('testmodell');
    expect((await config(t.user)).models.map((m: any) => m.id)).toEqual(['testmodell', 'fern']);
    const list = (await (await t.app.request(`${BASE}/v1/models`, { headers: t.user })).json()) as any;
    expect(list.data.map((m: any) => m.id)).toEqual(['testmodell', 'fern']);
    expect((await post(t.app, '/v1/chat/completions', { model: 'nur-admin', messages: [] }, t.user)).status).toBe(404);
  });

  it('Chat läuft über send, Fehlermeldungen kommen an', async () => {
    const t = await setup();
    const ask = (content: string) => post(t.app, '/v1/chat/completions', { model: 'fern', stream: true, messages: [{ role: 'user', content }] }, t.user);
    expect(await (await ask('hallo')).text()).toContain('"content":"fern-1"');
    const res = await ask('fehler');
    expect(res.status).toBe(403);
    expect(await res.text()).toContain('Kein Schlüssel.');
  });

  it('Seiten: Anmeldung, Adminrolle, Herkunft, Kopfzeilen, Größe', async () => {
    const t = await setup();
    const url = `${BASE}/plugins/demo/`;
    expect((await t.app.request(url)).status).toBe(401);
    const html = await t.app.request(url, { headers: { accept: 'text/html' } });
    expect(html.headers.get('location')).toBe('/auth/login?returnTo=%2Fplugins%2Fdemo%2F');
    expect((await t.app.request(url, { headers: t.user })).status).toBe(403);
    const ok = await t.app.request(url, { headers: t.admin });
    expect(await ok.text()).toBe('admin / ');
    expect(ok.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(ok.headers.get('x-frame-options')).toBe('DENY');
    const send = (headers: Record<string, string>, body = 'a') => t.app.request(url, { method: 'POST', headers: { ...t.admin, ...headers }, body });
    expect((await send({})).status).toBe(403);
    expect((await send({ origin: 'https://boese.test' })).status).toBe(403);
    expect((await send({ origin: 'null' })).status).toBe(403);
    expect((await send({ origin: BASE })).status).toBe(200);
    expect((await send({ origin: BASE }, 'x'.repeat(3 * 1024 * 1024))).status).toBe(413);
    expect((await t.app.request(`${BASE}/plugins/fehlt/`, { headers: t.admin })).status).toBe(404);
    expect((await t.app.request(`${BASE}/plugins/demo`, { headers: t.admin })).headers.get('location')).toBe('/plugins/demo/');
  });

  it('Speicher: verschlüsselt, an Ort und Schlüssel gebunden', async () => {
    const file = path.join(root, 'speicher', 'a.json');
    const s = createStorage('a', file, KEY);
    await Promise.all([s.set('k', 'streng-geheim', { secret: true }), s.set('offen', 'sichtbar')]);
    const raw = fs.readFileSync(file, 'utf8');
    expect(raw).not.toContain('streng-geheim');
    expect(raw).toContain('sichtbar');
    expect(fs.statSync(file).mode & 0o077).toBe(0);
    expect(await createStorage('a', file, KEY).get('k')).toBe('streng-geheim');
    await expect(createStorage('a', file, 'z'.repeat(40)).get('k')).rejects.toThrow('entschlüsseln');
    await expect(createStorage('b', file, KEY).get('k')).rejects.toThrow('entschlüsseln');
    await expect(createStorage('a', file, undefined).set('n', 'x', { secret: true })).rejects.toThrow('BH_PLUGINS_KEY');
    await s.delete('k');
    expect(await s.get('k')).toBeNull();
  });
});
