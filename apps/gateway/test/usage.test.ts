import { GatewayClient } from '@bh/model-client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sealToken } from '../src/auth.js';
import { dayKey, recordUsage } from '../src/db.js';
import { BASE, makeApp, post } from './helpers.js';

const LIMIT = 2_000_000;
const SERVICE_TOKEN = 's'.repeat(20);

function setup(raw: Record<string, any> = { quotas: { tokensPerDayPerUser: LIMIT } }) {
  const m = makeApp(raw);
  const cookie = (id: string, roles: string[] = []) =>
    `bh_session=${sealToken('x'.repeat(40), { user: { id, name: id, department: 'Buchhaltung', roles }, exp: Date.now() + 3_600_000 })}`;
  const get = (id: string, path = '/api/me/usage', roles: string[] = []) => m.app.request(`${BASE}${path}`, { headers: { Cookie: cookie(id, roles) } });
  const use = (userId: string, promptTokens: number, completionTokens = 0) =>
    recordUsage(m.ctx.db, { userId, department: 'Buchhaltung', model: 'm', promptTokens, completionTokens });
  return { ...m, cookie, get, use };
}

describe('GET /api/me/usage', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('nennt den eigenen Verbrauch von heute', async () => {
    const { get, use } = setup();
    await use('anna', 700_000, 50_000);
    await use('anna', 10_000);
    const res = await get('anna');
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    // genau diese Felder: kein Verlauf, keine Aufschlüsselung, keine Angaben zu anderen
    expect(Object.keys(body).sort()).toEqual(['day', 'limit', 'remaining', 'resetsAt', 'used']);
    expect(body).toMatchObject({ day: dayKey(), limit: LIMIT, used: 760_000, remaining: LIMIT - 760_000 });
  });

  it('zeigt nie den Wert anderer, auch nicht auf Nachfrage oder für Administratoren', async () => {
    const { app, get, use, cookie } = setup();
    await use('anna', 100);
    await use('bernd', 5_000);
    for (const path of ['/api/me/usage?user=bernd', '/api/me/usage?userId=bernd', '/api/me/usage?id=bernd&day=2020-01-01']) {
      expect(await (await get('anna', path)).json()).toMatchObject({ used: 100, day: dayKey() });
    }
    const header = await app.request(`${BASE}/api/me/usage`, { headers: { Cookie: cookie('anna'), 'X-User-Id': 'bernd' } });
    expect(await header.json()).toMatchObject({ used: 100 });
    expect((await get('anna', '/api/me/usage/bernd')).status).toBe(404);
    expect(await (await get('chef', '/api/me/usage?user=bernd', ['admin'])).json()).toMatchObject({ used: 0 });
  });

  it('zählt nur den heutigen Tag', async () => {
    const { ctx, get, use } = setup();
    await ctx.db.run('INSERT INTO usage(day,user_id,model,department,requests,prompt_tokens,completion_tokens) VALUES(?,?,?,?,1,?,0)', '2020-01-01', 'anna', 'm', 'Buchhaltung', 999);
    await use('anna', 1);
    expect(await (await get('anna')).json()).toMatchObject({ used: 1 });
  });

  it('bleibt bei 0 stehen, wenn mehr verbraucht wurde als erlaubt', async () => {
    const { get, use } = setup({ quotas: { tokensPerDayPerUser: 100 } });
    await use('anna', 150);
    expect(await (await get('anna')).json()).toMatchObject({ limit: 100, used: 150, remaining: 0 });
  });

  it('limit = 0 heißt unbegrenzt', async () => {
    const { get, use } = setup({});
    await use('anna', 42);
    expect(await (await get('anna')).json()).toMatchObject({ limit: 0, used: 42, remaining: null });
  });

  it('Rolle service ist vom Kontingent ausgenommen', async () => {
    const { app, use } = setup({ quotas: { tokensPerDayPerUser: 100 }, serviceTokens: [{ name: 'bot', token: SERVICE_TOKEN }] });
    await use('service:bot', 500);
    const res = await app.request(`${BASE}/api/me/usage`, { headers: { Authorization: `Bearer ${SERVICE_TOKEN}` } });
    expect(await res.json()).toMatchObject({ limit: 0, used: 500, remaining: null });
  });

  it('ohne Anmeldung 401', async () => {
    // Ohne OIDC (dev) gilt jede Anfrage als Entwicklungsnutzer
    const { app, use } = setup({ auth: { mode: 'oidc', issuer: 'https://idp.test', clientId: 'bh' }, quotas: { tokensPerDayPerUser: LIMIT } });
    await use('anna', 100);
    expect((await app.request(`${BASE}/api/me/usage`)).status).toBe(401);
    expect((await app.request(`${BASE}/api/me/usage`, { headers: { Cookie: 'bh_session=gefaelscht' } })).status).toBe(401);
  });

  it('resetsAt ist der nächste Tagesbeginn nach Serverzeit', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 31, 23, 30));
    const { get } = setup();
    expect(await (await get('anna')).json()).toMatchObject({ day: '2026-12-31', resetsAt: new Date(2027, 0, 1).toISOString() });
  });

  it('passt zum Client und zählt eine Chat-Anfrage mit', async () => {
    const { app, fetchImpl, cookie } = setup();
    const client = new GatewayClient({
      baseUrl: BASE,
      fetchImpl: ((u: any, init: any = {}) => fetchImpl(u, { ...init, headers: { ...(init.headers ?? {}), Cookie: cookie('anna') } })) as typeof fetch,
    });
    expect((await client.ownUsage()).used).toBe(0);
    const model = ((await (await app.request(`${BASE}/v1/models`, { headers: { Cookie: cookie('anna') } })).json()) as any).data[0].id;
    const chat = await post(app, '/v1/chat/completions', { model, messages: [{ role: 'user', content: 'Hallo' }] }, { Cookie: cookie('anna') });
    expect(chat.status).toBe(200);
    await chat.text();
    const after = await client.ownUsage();
    expect(after.used).toBeGreaterThan(0);
    expect(after.remaining).toBe(LIMIT - after.used);
  });
});
