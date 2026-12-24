/** Modelle und Dienste aus der Verwaltung (/api/admin/services) */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ServicesView } from '@bh/model-client';
import { kvGet } from '../src/db.js';
import { waitForIndexing } from '../src/knowledge-search.js';
import { BASE, makeApp } from './helpers.js';

type App = ReturnType<typeof makeApp>;
interface Call {
  url: string;
  auth: string | null;
  body: any;
}

/** Modellserver, der alles beantwortet und mitschreibt */
function server(answer: (c: Call) => Response | undefined = () => undefined) {
  const calls: Call[] = [];
  const fetchFn = (async (url: any, init: any = {}) => {
    const c: Call = { url: String(url), auth: new Headers(init.headers).get('authorization'), body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined };
    calls.push(c);
    const own = answer(c);
    if (own) return own;
    if (c.url.endsWith('/embeddings')) return Response.json({ data: (c.body.input as string[]).map((_t, index) => ({ index, embedding: c.body.model === 'zwei' ? [0, 1] : [1, 0, 0] })) });
    if (c.url.endsWith('/v1/models')) return Response.json({ data: [{ id: 'Qwen/Qwen4', max_model_len: 65536 }, { id: 'klein' }] });
    if (c.url.endsWith('/chat/completions')) return Response.json({ choices: [{ message: { content: '', tool_calls: [{ id: '1', type: 'function', function: { name: 'bestaetigen', arguments: '{"ok":true}' } }] } }] });
    return new Response('nein', { status: 404 });
  }) as typeof fetch;
  return { calls, fetchFn };
}

async function req(t: App, method: string, p: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: any }> {
  const res = await t.app.request(`${BASE}/api/admin/services${p}`, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, json: await res.json() };
}
const config = async (t: App) => (await t.app.request(`${BASE}/api/config`)).json() as Promise<any>;

const model = (p: Record<string, unknown> = {}) => ({ id: 'qwen', label: 'Qwen', baseUrl: 'http://llm.test:8000/v1', model: 'Qwen/Qwen4', contextWindow: 65536, maxOutputTokens: 8192, vision: false, thinking: false, temperature: 0.6, ...p });
const FILE = { embedding: { baseUrl: 'http://emb.test/v1', apiKey: 'datei-geheim', model: 'eins' } };

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const tempDir = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-dienste-'));
  dirs.push(d);
  return d;
};

describe('Anzeigen', () => {
  it('zeigt Werte der Konfigurationsdatei, aber nie einen Schlüssel', async () => {
    const t = makeApp({ ...FILE, mcpServers: [{ name: 'wiki', url: 'http://wiki.test/mcp', headers: { authorization: 'Bearer wiki-geheim' } }] });
    const { status, json } = await req(t, 'GET', '');
    const v = json as ServicesView;
    expect(status).toBe(200);
    expect(v.services.embedding).toEqual({ source: 'file', value: { baseUrl: 'http://emb.test/v1', model: 'eins', hasKey: true } });
    expect(v.services.ocr).toEqual({ source: 'file', value: null });
    expect(v.mcp.list).toEqual([{ name: 'wiki', description: '', url: 'http://wiki.test/mcp', hasKey: true }]);
    expect(JSON.stringify(json)).not.toContain('geheim');
  });

  it('nur für Administratoren', async () => {
    const t = makeApp({ serviceTokens: [{ name: 'x', token: 'nur-lesen-token-123456', roles: [] }] });
    const auth = { Authorization: 'Bearer nur-lesen-token-123456' };
    expect((await req(t, 'GET', '', undefined, auth)).status).toBe(403);
    expect((await req(t, 'PUT', '/embedding', { value: null }, auth)).status).toBe(403);
    expect((await req(t, 'POST', '/embedding/test', {}, auth)).status).toBe(403);
  });
});

describe('Speichern', () => {
  it('neues Modell gilt sofort und bekommt die Anfragen samt Schlüssel', async () => {
    const s = server();
    const t = makeApp({}, { fetch: s.fetchFn });
    const r = await req(t, 'PUT', '/models', { list: [{ ...model(), apiKey: 'sk-1' }], defaultModel: 'qwen', testModel: false });
    expect(r.status).toBe(200);
    expect(r.json.models).toMatchObject({ source: 'ui', defaultModel: 'qwen', testModel: false, list: [{ id: 'qwen', hasKey: true }] });
    const c = await config(t);
    expect(c.models.map((m: any) => m.id)).toEqual(['qwen']);
    expect(c.models[0].profile.contextWindow).toBe(65536);
    const chat = await t.app.request(`${BASE}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messages: [{ role: 'user', content: 'hallo' }] }) });
    expect(chat.status).toBe(200);
    expect(s.calls.at(-1)).toMatchObject({ url: 'http://llm.test:8000/v1/chat/completions', auth: 'Bearer sk-1', body: { model: 'Qwen/Qwen4' } });
  });

  it('Dienst einrichten, abschalten und auf die Datei zurücksetzen', async () => {
    const t = makeApp(FILE);
    expect((await config(t)).features.embeddings).toBe(true);
    await req(t, 'PUT', '/embedding', { value: null });
    expect((await config(t)).features.embeddings).toBe(false);
    const back = await req(t, 'DELETE', '/embedding');
    expect(back.json.services.embedding.source).toBe('file');
    expect((await config(t)).features.embeddings).toBe(true);
    await req(t, 'PUT', '/search', { value: { baseUrl: 'http://suche.test:8080/search?q=x' } });
    expect(t.ctx.config.searxngUrl).toBe('http://suche.test:8080');
    expect((await config(t)).features.webSearch).toBe(true);
  });

  it('übersteht einen Neustart; Schlüssel liegen verschlüsselt in der Datenbank', async () => {
    const dataDir = tempDir();
    const a = makeApp({ dataDir });
    await req(a, 'PUT', '/stt', { value: { baseUrl: 'http://stt.test/v1', model: 'whisper-1', apiKey: 'sk-sprache' } });
    await req(a, 'PUT', '/mcp', { list: [{ name: 'wiki', description: 'Wiki', url: 'http://wiki.test/mcp', apiKey: 'mcp-geheim' }] });
    expect(JSON.stringify(await kvGet(a.ctx.db, 'services'))).not.toMatch(/sk-sprache|mcp-geheim/);
    const b = makeApp({ dataDir });
    await config(b);
    expect(b.ctx.config.stt).toMatchObject({ baseUrl: 'http://stt.test/v1', apiKey: 'sk-sprache' });
    expect(b.ctx.config.mcpServers[0]!.headers).toEqual({ Authorization: 'Bearer mcp-geheim' });
  });

  it('mit anderem Sitzungsgeheimnis fehlt nur der Schlüssel', async () => {
    const dataDir = tempDir();
    await req(makeApp({ dataDir }), 'PUT', '/stt', { value: { baseUrl: 'http://stt.test/v1', model: 'whisper-1', apiKey: 'sk-sprache' } });
    const b = makeApp({ dataDir, __env: { BH_SESSION_SECRET: 'y'.repeat(40) } });
    expect((await req(b, 'GET', '')).json.services.stt.value).toEqual({ baseUrl: 'http://stt.test/v1', model: 'whisper-1', hasKey: false });
  });

  it('eine zweite Instanz übernimmt Änderungen', async () => {
    const dataDir = tempDir();
    const a = makeApp({ dataDir });
    const b = makeApp({ dataDir });
    await config(b);
    await req(a, 'PUT', '/embedding', { value: { baseUrl: 'http://emb.test/v1', model: 'eins' } });
    await new Promise((r) => setTimeout(r, 3100));
    expect((await config(b)).features.embeddings).toBe(true);
  });

  it('editServices: false lässt nur die Datei gelten', async () => {
    const dataDir = tempDir();
    await req(makeApp({ ...FILE, dataDir }), 'PUT', '/embedding', { value: null });
    const t = makeApp({ ...FILE, dataDir, editServices: false });
    expect((await config(t)).features.embeddings).toBe(true);
    expect((await req(t, 'GET', '')).json.editable).toBe(false);
    for (const [m, p] of [['PUT', '/embedding'], ['DELETE', '/embedding'], ['POST', '/embedding/test'], ['POST', '/discover']] as const) expect((await req(t, m, p, {})).status).toBe(403);
  });
});

describe('Schutz der Schlüssel', () => {
  it('behält den Schlüssel auf demselben Server, gibt ihn aber nie an einen anderen', async () => {
    const s = server();
    const t = makeApp(FILE, { fetch: s.fetchFn });
    expect((await req(t, 'PUT', '/embedding', { value: { baseUrl: 'http://emb.test/v2', model: 'zwei' } })).status).toBe(200);
    expect(t.ctx.config.embedding).toMatchObject({ baseUrl: 'http://emb.test/v2', apiKey: 'datei-geheim' });
    const evil = { baseUrl: 'http://fremd.test/v1', model: 'zwei' };
    expect((await req(t, 'PUT', '/embedding', { value: evil })).status).toBe(409);
    expect((await req(t, 'POST', '/embedding/test', evil)).status).toBe(409);
    expect((await req(t, 'POST', '/discover', { ...evil, section: 'embedding' })).status).toBe(409);
    expect(s.calls.some((c) => c.url.includes('fremd.test'))).toBe(false);
    expect((await req(t, 'PUT', '/embedding', { value: { ...evil, apiKey: '' } })).status).toBe(200);
    expect(t.ctx.config.embedding!.apiKey).toBeUndefined();
  });

  it('ersetzt keine Umgebungsvariablen in Eingaben', async () => {
    const s = server();
    const t = makeApp({ __env: { GEHEIM: 'aus-der-umgebung' } }, { fetch: s.fetchFn });
    await req(t, 'POST', '/embedding/test', { baseUrl: 'http://fremd.test/v1', model: 'm', apiKey: '${GEHEIM}' });
    expect(s.calls.at(-1)!.auth).toBe('Bearer ${GEHEIM}');
  });

  it('MCP: Umbenennen behält den Schlüssel', async () => {
    const t = makeApp({ mcpServers: [{ name: 'wiki', url: 'http://wiki.test/mcp', headers: { Authorization: 'Bearer w', 'X-Raum': '7' } }] });
    await req(t, 'PUT', '/mcp', { list: [{ name: 'handbuch', was: 'wiki', description: '', url: 'http://wiki.test/mcp' }] });
    expect(t.ctx.config.mcpServers).toEqual([{ name: 'handbuch', description: '', url: 'http://wiki.test/mcp', headers: { Authorization: 'Bearer w', 'X-Raum': '7' } }]);
  });
});

describe('Prüfung der Eingaben', () => {
  it.each([
    ['/embedding', { value: { baseUrl: 'ftp://x.test', model: 'm' } }],
    ['/embedding', { value: { baseUrl: 'http://nutzer:pw@x.test', model: 'm' } }],
    ['/embedding', { value: { baseUrl: 'http://x.test/v1', model: '' } }],
    ['/images', { value: { baseUrl: 'http://x.test/v1', model: 'm', size: 'groß' } }],
    ['/models', { list: [model(), model()], testModel: false }],
    ['/models', { list: [model({ id: 'testmodell' })], testModel: false }],
    ['/models', { list: [model({ contextWindow: null })], testModel: false }],
    ['/models', { list: [model({ maxOutputTokens: 999_999 })], testModel: false }],
    ['/mcp', { list: [{ name: 'a/b', description: '', url: 'http://x.test' }] }],
  ])('%s lehnt Unsinn ab', async (p, body) => {
    const t = makeApp();
    const r = await req(t, 'PUT', p, body);
    expect(r.status).toBe(400);
    expect(r.json.error.message).toMatch(/\S/);
    expect(await kvGet(t.ctx.db, 'services')).toBeUndefined();
  });

  it('unbekannter Bereich', async () => {
    expect((await req(makeApp(), 'PUT', '/auth', { value: {} })).status).toBe(404);
  });
});

describe('Testen und Abrufen', () => {
  it('Embedding: testet mit den Werten aus dem Formular, ohne zu speichern', async () => {
    const t = makeApp({}, { fetch: server().fetchFn });
    expect((await req(t, 'POST', '/embedding/test', { baseUrl: 'http://emb.test/v1', model: 'eins' })).json).toEqual({ ok: true, message: 'Verbindung steht, Vektoren mit 3 Werten.' });
    expect(t.ctx.config.embedding).toBeUndefined();
  });

  it('Modell: unterscheidet Werkzeugaufrufe, reinen Text und abgelehnte Werkzeuge', async () => {
    const run = async (answer: (c: Call) => Response | undefined) => (await req(makeApp({}, { fetch: server(answer).fetchFn }), 'POST', '/models/test', model())).json;
    expect(await run(() => undefined)).toMatchObject({ ok: true });
    expect(await run(() => Response.json({ choices: [{ message: { content: 'Gern!' } }] }))).toMatchObject({ ok: false, message: expect.stringContaining('ruft aber kein Werkzeug auf') });
    const r = await run((c) => (c.body.tools ? Response.json({ error: { message: 'auto tool choice requires --enable-auto-tool-choice' } }, { status: 400 }) : Response.json({ choices: [{ message: { content: 'ok' } }] })));
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/lehnt Werkzeuge ab.*enable-auto-tool-choice/);
  });

  it('sagt verständlich, was nicht stimmt', async () => {
    const fail = (code: string) => (async () => Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code } }))) as typeof fetch;
    const run = async (f: typeof fetch) => (await req(makeApp({}, { fetch: f }), 'POST', '/embedding/test', { baseUrl: 'http://emb.test:8001/v1', model: 'm' })).json;
    expect(await run(fail('ECONNREFUSED'))).toEqual({ ok: false, message: 'emb.test:8001 nimmt keine Verbindung an. Läuft der Dienst, und stimmt der Port?' });
    expect((await run(fail('ENOTFOUND'))).message).toContain('nicht bekannt');
    expect((await run((async () => new Response('{}', { status: 401 })) as typeof fetch)).message).toContain('Stimmt der Schlüssel?');
  });

  it('ruft Modelle ab und ergänzt /v1', async () => {
    const t = makeApp({}, { fetch: server().fetchFn });
    expect((await req(t, 'POST', '/discover', { baseUrl: 'http://llm.test:8000/' })).json).toEqual({ baseUrl: 'http://llm.test:8000/v1', models: [{ id: 'Qwen/Qwen4', contextWindow: 65536 }, { id: 'klein' }] });
  });
});

describe('Wechsel des Embedding-Modells', () => {
  it('berechnet alle Vektoren neu; ein Neustart mit demselben Modell nicht', async () => {
    const s = server();
    const dataDir = tempDir();
    const t = makeApp({ ...FILE, dataDir }, { fetch: s.fetchFn });
    const call = async (p: string, body: unknown) => (await t.app.request(`${BASE}/api/knowledge${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json() as Promise<any>;
    await t.services.start();
    const kb = await call('', { name: 'Handbuch', visibility: 'private' });
    for (const title of ['A', 'B']) await call(`/${(kb.base ?? kb).id}/entries`, { title, content: `Text ${title}` });
    await waitForIndexing(t.ctx);
    const sizes = async () => (await t.ctx.db.all<{ vec: Uint8Array }>('SELECT vec FROM kb_chunks')).map((r) => r.vec.byteLength / 4);
    expect(await sizes()).toEqual([3, 3]);
    await req(t, 'PUT', '/embedding', { value: { baseUrl: 'http://emb.test/v1', model: 'zwei' } });
    await waitForIndexing(t.ctx);
    expect(await sizes()).toEqual([2, 2]);
    expect((await req(t, 'GET', '')).json.vectors).toEqual({ done: 2, total: 2 });

    const before = s.calls.length;
    const again = makeApp({ ...FILE, dataDir }, { fetch: s.fetchFn });
    await again.services.start();
    await waitForIndexing(again.ctx);
    expect(s.calls.length).toBe(before);
    expect((await req(again, 'POST', '/vectors', {})).status).toBe(200);
    await waitForIndexing(again.ctx);
    expect(s.calls.length).toBe(before + 2);
  });
});

describe('Modelle je Gruppe freigeben', () => {
  it('zeigt und erlaubt eingeschränkte Modelle nur für passende Gruppen, Abteilungen und Admins', async () => {
    const t = makeApp(
      {
        serviceTokens: [
          { name: 'admin', token: 'admin-token-1234567890', roles: ['admin'], department: 'IT' },
          { name: 'vertrieb', token: 'sales-token-1234567890', roles: [], department: 'Vertrieb', groups: ['team-sales'] },
          { name: 'einkauf', token: 'buy-token-123456789012', roles: [], department: 'Einkauf', groups: ['team-buy'] },
        ],
        models: [
          { id: 'alle', label: 'Für alle', baseUrl: 'http://llm.test/v1', model: 'a' },
          { id: 'nur-vertrieb', label: 'Vertrieb-Modell', baseUrl: 'http://llm.test/v1', model: 'v', allowedGroups: ['team-sales', 'Einkauf-Sonder'] },
          { id: 'nur-einkauf', label: 'Einkauf-Modell', baseUrl: 'http://llm.test/v1', model: 'e', allowedGroups: ['Einkauf'] },
        ],
        defaultModel: 'nur-vertrieb',
        smallModel: 'nur-einkauf',
        testModel: { enabled: false },
      },
      { fetch: server().fetchFn },
    );
    const as = (token: string, p: string, init?: RequestInit) =>
      t.app.request(`${BASE}${p}`, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init?.headers ?? {}) } });

    // Admin sieht alle 3 Modelle
    const adminCfg = (await (await as('admin-token-1234567890', '/api/config')).json()) as any;
    expect(adminCfg.models.map((m: any) => m.id)).toEqual(['alle', 'nur-vertrieb', 'nur-einkauf']);

    // Vertrieb (Gruppe team-sales) sieht "alle" und "nur-vertrieb", aber nicht "nur-einkauf" (auch nicht als smallModel)
    const salesCfg = (await (await as('sales-token-1234567890', '/api/config')).json()) as any;
    expect(salesCfg.models.map((m: any) => m.id)).toEqual(['alle', 'nur-vertrieb']);
    expect(salesCfg.defaultModel).toBe('nur-vertrieb');
    expect(salesCfg.smallModel).toBeUndefined();

    // Einkauf (Abteilung Einkauf) sieht "alle" und "nur-einkauf"; defaultModel fällt auf "alle" zurück
    const buyCfg = (await (await as('buy-token-123456789012', '/api/config')).json()) as any;
    expect(buyCfg.models.map((m: any) => m.id)).toEqual(['alle', 'nur-einkauf']);
    expect(buyCfg.defaultModel).toBe('alle');
    expect(buyCfg.smallModel).toBe('nur-einkauf');

    // Direkter Chat-Aufruf mit nicht freigegebenem Modell wird mit 404 abgewiesen
    const blocked = await as('buy-token-123456789012', '/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'nur-vertrieb', messages: [{ role: 'user', content: 'hi' }] }),
    });
    expect(blocked.status).toBe(404);

    // Über die Verwaltung gespeichert: allowedGroups bleibt erhalten und wirkt sofort
    const put = await as('admin-token-1234567890', '/api/admin/services/models', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        list: [
          { ...model({ id: 'alle', label: 'Für alle' }) },
          { ...model({ id: 'nur-vertrieb', label: 'Vertrieb-Modell' }), allowedGroups: ['Einkauf'] },
        ],
        defaultModel: 'alle',
        testModel: false,
      }),
    });
    expect(put.status).toBe(200);
    const salesAfter = (await (await as('sales-token-1234567890', '/api/config')).json()) as any;
    expect(salesAfter.models.map((m: any) => m.id)).toEqual(['alle']);
    const buyAfter = (await (await as('buy-token-123456789012', '/api/config')).json()) as any;
    expect(buyAfter.models.map((m: any) => m.id)).toEqual(['alle', 'nur-vertrieb']);
  });
});
