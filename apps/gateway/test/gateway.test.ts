import { GatewayClient, GatewayError } from '@bh/model-client';
import { describe, expect, it } from 'vitest';
import { BASE, makeApp, post } from './helpers.js';

describe('Entwicklungsmodus und Konfiguration', () => {
  it('meldet automatisch den Entwickler an', async () => {
    const { fetchImpl } = makeApp();
    const gw = new GatewayClient({ baseUrl: BASE, fetchImpl });
    const me = await gw.me();
    expect(me).toMatchObject({ id: 'dev', name: 'Entwickler', roles: ['admin'] });
  });

  it('liefert /api/config gemäß Vertrag', async () => {
    const { fetchImpl } = makeApp({
      instructions: { company: 'Firma gilt.', departments: { Entwicklung: 'Abteilung gilt.', Buchhaltung: 'Nicht für dich.' } },
      policies: [{ pattern: 'a/**', action: 'deny' }],
      mcpServers: [{ name: 'wiki', description: 'Wiki', url: 'http://x.test/mcp' }],
    });
    const cfg = await new GatewayClient({ baseUrl: BASE, fetchImpl }).config();
    expect(cfg.defaultModel).toBe('testmodell');
    expect(cfg.models.map((m) => m.id)).toEqual(['testmodell']);
    expect(cfg.instructions).toEqual({ company: 'Firma gilt.', department: 'Abteilung gilt.' });
    expect(cfg.policies).toHaveLength(1);
    expect(cfg.mcpServers).toEqual([{ name: 'wiki', description: 'Wiki' }]);
    expect(cfg.features).toMatchObject({ webSearch: false, ocr: false, embeddings: false, mcp: true, knowledge: true, webFetch: true });
    expect(cfg.skills.map((s) => s.name)).toEqual(['excel-bericht', 'protokoll-erstellen', 'rechnungen-auswerten']);
  });

  it('Modelle: Testmodell bleibt neben echtem Upstream wählbar', async () => {
    const { fetchImpl } = makeApp({ models: [{ id: 'qwen4', baseUrl: 'http://gpu:8000/v1' }], defaultModel: 'qwen4' });
    const cfg = await new GatewayClient({ baseUrl: BASE, fetchImpl }).config();
    expect(cfg.models.map((m) => m.id)).toEqual(['qwen4', 'testmodell']);
    expect(cfg.defaultModel).toBe('qwen4');
    expect(cfg.models[0]!.profile.contextWindow).toBe(262_144);
  });

  it('Sicherheitsheader und CSP', async () => {
    const { app } = makeApp({ publicUrl: 'https://ki.test' });
    const res = await app.request(`${BASE}/healthz`);
    expect(res.status).toBe(200);
    const csp = res.headers.get('content-security-policy')!;
    expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval'");
    expect(csp).toContain("worker-src 'self' blob:");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("frame-src 'self' blob:");
    expect(res.headers.get('strict-transport-security')).toBeTruthy();
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('App-CSP erlaubt Inline-Styles, aber keine Inline-Skripte', async () => {
    const { app } = makeApp();
    const csp = (await app.request(`${BASE}/healthz`)).headers.get('content-security-policy')!;
    expect(csp).toContain("style-src 'self' 'unsafe-inline'");
    expect(csp).toMatch(/script-src 'self' 'wasm-unsafe-eval'(;|$)/);
    expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/);
    expect(csp).toContain("font-src 'self' data:");
    expect(csp).toContain("frame-ancestors 'none'");
  });

  it('/sandbox/html: eigene CSP, ohne Anmeldung, einbettbar nur vom eigenen Ursprung', async () => {
    const { app } = makeApp({ auth: { mode: 'oidc', issuer: 'https://i.test', clientId: 'c' } });
    const res = await app.request(`${BASE}/sandbox/html`);
    expect(res.status).toBe(200); // kein Cookie nötig
    expect(res.headers.get('content-type')).toContain('text/html');
    const csp = res.headers.get('content-security-policy')!;
    expect(csp).toBe("default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'");
    expect(csp).not.toMatch(/unsafe-eval|https:|'self'; /);
    expect(res.headers.get('x-frame-options')).toBe('SAMEORIGIN');
    const html = await res.text();
    expect(html).toContain("type: 'height'");
    expect(html).toContain("d.type !== 'render'");
    expect(html).toContain('document.write');
    // andere Routen behalten die strenge App-CSP
    expect((await app.request(`${BASE}/healthz`)).headers.get('content-security-policy')).toContain("default-src 'self'");
  });

  it('lehnt fremde Ursprünge bei schreibenden Anfragen ab', async () => {
    const { app } = makeApp();
    const res = await post(app, '/api/events', { type: 'x' }, { Origin: 'https://boese.example' });
    expect(res.status).toBe(403);
  });

  it('unbekannte API-Pfade liefern JSON-404', async () => {
    const { app } = makeApp();
    const res = await app.request(`${BASE}/api/gibt-es-nicht`);
    expect(res.status).toBe(404);
    expect((await res.json()).error.message).toBeTruthy();
  });
});

describe('Skills', () => {
  it('liefert Skill mit Zusatzdateien', async () => {
    const { fetchImpl } = makeApp();
    const gw = new GatewayClient({ baseUrl: BASE, fetchImpl });
    const s = await gw.skill('rechnungen-auswerten');
    expect(s.name).toBe('rechnungen-auswerten');
    expect(s.source).toBe('company');
    expect(s.description).toMatch(/Rechnungen/);
    expect(s.content).toContain('# Rechnungen auswerten');
    expect(s.content).not.toContain('---');
    expect(Object.keys(s.files ?? {})).toEqual(['vorlage-spalten.md']);
  });

  it('unbekannte und unsichere Namen sind 404', async () => {
    const { fetchImpl } = makeApp();
    const gw = new GatewayClient({ baseUrl: BASE, fetchImpl });
    await expect(gw.skill('gibt-es-nicht')).rejects.toMatchObject({ status: 404 });
    await expect(gw.skill('..')).rejects.toBeInstanceOf(GatewayError);
  });
});

describe('Nutzerdaten', () => {
  it('speichert, liest und löscht pro Nutzer', async () => {
    const { fetchImpl } = makeApp({ serviceTokens: [{ name: 'a', token: 'a'.repeat(20) }, { name: 'b', token: 'b'.repeat(20) }] });
    const a = new GatewayClient({ baseUrl: BASE, fetchImpl, token: 'a'.repeat(20) });
    const b = new GatewayClient({ baseUrl: BASE, fetchImpl, token: 'b'.repeat(20) });
    expect((await a.getUserData('gedaechtnis')).value).toBeNull();
    await a.putUserData('gedaechtnis', { notizen: ['Kaffee ohne Zucker'] });
    expect((await a.getUserData<any>('gedaechtnis')).value.notizen[0]).toBe('Kaffee ohne Zucker');
    expect((await b.getUserData('gedaechtnis')).value).toBeNull();
    await a.putUserData('gedaechtnis', null);
    expect((await a.getUserData('gedaechtnis')).value).toBeNull();
  });

  it('prüft Schlüssel und Größe', async () => {
    const { fetchImpl } = makeApp({ limits: { userDataBytes: 100 } });
    const gw = new GatewayClient({ baseUrl: BASE, fetchImpl });
    await expect(gw.putUserData('../x', 1)).rejects.toMatchObject({ status: 400 });
    await expect(gw.putUserData('ok', 'x'.repeat(500))).rejects.toMatchObject({ status: 413 });
  });
});

describe('Administration', () => {
  const tokens = [
    { name: 'dienst', token: 's'.repeat(20), roles: [] },
    { name: 'chef', token: 'c'.repeat(20), roles: ['admin'] },
  ];

  it('schützt Admin-Endpunkte', async () => {
    const { app } = makeApp({ serviceTokens: tokens });
    for (const path of ['/api/admin/stats', '/api/admin/config']) {
      const nein = await app.request(`${BASE}${path}`, { headers: { Authorization: `Bearer ${'s'.repeat(20)}` } });
      expect(nein.status).toBe(403);
      const ja = await app.request(`${BASE}${path}`, { headers: { Authorization: `Bearer ${'c'.repeat(20)}` } });
      expect(ja.status).toBe(200);
    }
    const falsch = await app.request(`${BASE}/api/me`, { headers: { Authorization: 'Bearer falsch' } });
    expect(falsch.status).toBe(401);
  });

  it('überschreibt Anweisungen und Richtlinien in SQLite', async () => {
    const { app, fetchImpl } = makeApp({ instructions: { company: 'alt' }, policies: [] });
    const put = await app.request(`${BASE}/api/admin/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ instructions: { company: 'neu', departments: { Entwicklung: 'Nur für uns' } }, policies: [{ pattern: 'x/**', action: 'ask', kinds: ['write'] }] }),
    });
    expect(put.status).toBe(200);
    const cfg = await new GatewayClient({ baseUrl: BASE, fetchImpl }).config();
    expect(cfg.instructions).toEqual({ company: 'neu', department: 'Nur für uns' });
    expect(cfg.policies).toEqual([{ pattern: 'x/**', action: 'ask', kinds: ['write'] }]);
    const bad = await app.request(`${BASE}/api/admin/config`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ policies: [{ pattern: 'x', action: 'vielleicht' }] }) });
    expect(bad.status).toBe(400);
  });

  it('Statistik ist aggregiert und ohne Personenbezug', async () => {
    const { app, fetchImpl } = makeApp();
    await (await post(app, '/v1/chat/completions', { messages: [{ role: 'user', content: 'hallo' }], stream: true })).text();
    await new GatewayClient({ baseUrl: BASE, fetchImpl }).track({ type: 'tool', tool: 'Read', ok: true, durationMs: 40 });
    await new GatewayClient({ baseUrl: BASE, fetchImpl }).track({ type: 'tool', tool: 'Read', ok: false, durationMs: 20 });
    const s = await (await app.request(`${BASE}/api/admin/stats`)).json();
    expect(s.totals.requests).toBe(1);
    expect(s.totals.activeUsers).toBe(1);
    expect(s.byTool).toEqual([{ tool: 'Read', count: 2, errors: 1, avgMs: 30 }]);
    expect(s.byDepartment).toHaveLength(1);
    expect(s.byDepartment[0].department).toMatch(/^Weitere/); // Gruppe unter 5 Personen wird nicht einzeln gezeigt
    const text = JSON.stringify(s);
    expect(text).not.toMatch(/Entwickler|userId|"dev"/);
  });

  it('Metriken im Prometheus-Format', async () => {
    const { app } = makeApp();
    await post(app, '/v1/chat/completions', { messages: [{ role: 'user', content: 'hallo' }] });
    const text = await (await app.request(`${BASE}/metrics`)).text();
    expect(text).toContain('# TYPE bh_chat_requests_total counter');
    expect(text).toContain('bh_chat_requests_total{model="testmodell",outcome="ok"} 1');
    expect(text).toContain('bh_chat_waiting 0');
  });
});

describe('Ereignisse', () => {
  it('nimmt nur kurze Namen an', async () => {
    const { app } = makeApp();
    expect((await post(app, '/api/events', { type: 'tool', tool: 'Read' })).status).toBe(204);
    expect((await post(app, '/api/events', { type: 'Datei: geheim.docx' })).status).toBe(400);
  });
});
