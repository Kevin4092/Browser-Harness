/** Eingaben, die das Gateway nicht blockieren oder überlasten dürfen. */
import { describe, expect, it, vi } from 'vitest';
import { sealToken } from '../src/auth.js';
import { convertHtml } from '../src/html-pool.js';
import { findHit, searchTerms } from '../src/knowledge-search.js';
import { installProcessGuards } from '../src/process-guards.js';
import { PriorityLimiter } from '../src/queue.js';
import { SearchGate } from '../src/search-gate.js';
import { detectIntent } from '../src/testmodel.js';
import { BASE, makeApp, post } from './helpers.js';

const took = async (fn: () => unknown) => {
  const t = performance.now();
  await fn();
  return performance.now() - t;
};

describe('Wissenssuche', () => {
  it('begrenzt Länge und Wortzahl der Anfrage', () => {
    const many = Array.from({ length: 30 }, (_, i) => `wort${i}`).join(' ');
    expect(searchTerms(many)).toHaveLength(20);
    expect(findHit('abc wort25', many.replace(/wort2 /, ''))).toBe(-1);
    expect(findHit('treffer', 'x '.repeat(300) + 'treffer')).toBe(-1);
    expect(findHit('ein Treffer', 'zz zz zz treffer')).toBe(4);
  });

  it('eine riesige Anfrage blockiert nicht', async () => {
    const { app } = makeApp();
    const kb: any = await (await post(app, '/api/knowledge', { name: 'k', visibility: 'private' })).json();
    for (let i = 0; i < 5; i++) await post(app, `/api/knowledge/${kb.id}/entries`, { title: 'treffer', content: 'a '.repeat(99_000) + 'treffer' });
    const ms = await took(async () => expect((await post(app, '/api/knowledge/search', { query: 'aq '.repeat(4000) + 'treffer' })).status).toBe(200));
    expect(ms).toBeLessThan(3000);
  });

  it('das Testmodell hängt nicht an langen Leerraumketten', async () => {
    expect(await took(() => detectIntent('führe' + ' '.repeat(3000) + 'x'))).toBeLessThan(1000);
  });
});

describe('HTML-Umwandlung', () => {
  it('tiefe Schachtelung bleibt schnell und läuft nicht auf dem Hauptthread', async () => {
    const html = Buffer.from('<div>'.repeat(3000) + 'x'.repeat(300));
    const { app } = makeApp({}, { fetchPage: async (url) => ({ url, status: 200, contentType: 'text/html', body: html, truncated: false }) });
    let ticks = 0;
    const timer = setInterval(() => ticks++, 10);
    const ms = await took(async () => expect((await post(app, '/api/tools/web-fetch', { url: 'https://seite.example/' })).status).toBe(200));
    clearInterval(timer);
    expect(ms).toBeLessThan(5000);
    expect(ticks).toBeGreaterThan(1);
  });

  it('bricht nach dem Zeitlimit mit verständlicher Meldung ab, danach geht es weiter', async () => {
    const big = '<div><p>abc, def.</p></div>'.repeat(50_000);
    await expect(Promise.all([1, 2, 3].map(() => convertHtml(big, 'https://x.example/', { timeoutMs: 20 })))).rejects.toThrow(/nicht rechtzeitig/);
    expect((await convertHtml('<p>Kurz</p>', 'https://x.example/')).markdown).toBe('Kurz');
  });
});

describe('Kontingent und Warteschlange', () => {
  it('prüft das Tageskontingent nach dem Warten erneut', async () => {
    const { app } = makeApp({ quotas: { tokensPerDayPerUser: 10, maxConcurrentPerUser: 1 }, testModel: { chunkDelayMs: 1 } });
    const all = await Promise.all(Array.from({ length: 6 }, async () => (await post(app, '/v1/chat/completions', { stream: true, messages: [{ role: 'user', content: 'Hallo' }] })).text()));
    expect(all.filter((t) => t.includes('"choices"'))).toHaveLength(1);
    expect(all.filter((t) => t.includes('quota_exceeded'))).toHaveLength(5);
  });

  it('begrenzt die Wartenden je Nutzer', async () => {
    const l = new PriorityLimiter({ max: 1, maxPerUser: 1, maxQueue: 100, maxWaitMs: 0, maxQueuePerUser: 2 });
    const first = l.tryAcquire('a')!;
    const waiting = [l.acquire('a', 'interactive'), l.acquire('a', 'interactive')];
    await expect(l.acquire('a', 'interactive')).rejects.toThrow(/Warteschlange/);
    const other = l.acquire('b', 'interactive');
    expect(l.stats().waiting).toBe(3);
    first.release();
    for (const w of [...waiting, other]) (await w).release();
    expect(makeApp().config.quotas.maxQueuePerUser).toBe(20);
  });
});

describe('Websuche', () => {
  const gate = () => new SearchGate<number>({ cacheMs: 0, minIntervalMs: 1500, now: () => 0, sleep: async () => undefined });
  const load = async () => ({ value: 1, cache: false });

  it('interaktive Suchen warten nicht beliebig lange', async () => {
    const g = gate();
    const all = await Promise.allSettled(Array.from({ length: 100 }, (_, i) => g.run(`q${i}`, false, undefined, load)));
    expect(all.filter((r) => r.status === 'fulfilled')).toHaveLength(61); // 15 s bei 250 ms Abstand
  });

  it('begrenzt gleichzeitige Suchen je Nutzer', async () => {
    const g = gate();
    const all = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => g.run(`q${i}`, false, undefined, load, 'anna')));
    expect(all.filter((r) => r.status === 'fulfilled')).toHaveLength(5);
    await expect(g.run('neu', false, undefined, load, 'anna')).resolves.toBe(1);
  });
});

describe('Office-Editor', () => {
  const cookie = { Cookie: `bh_session=${sealToken('x'.repeat(40), { user: { id: 'anna', name: 'Anna', roles: [] }, exp: Date.now() + 48 * 3_600_000 })}` };
  const office = { url: 'https://office.example', secret: 's'.repeat(40) };
  const create = (app: ReturnType<typeof makeApp>['app'], size: number) =>
    app.request(`${BASE}/api/office-editor?name=a.docx`, { method: 'POST', headers: cookie, body: new Uint8Array(size) });

  it('hält insgesamt nur begrenzt viele Bytes', async () => {
    const { app, config } = makeApp({ officeEditor: office, limits: { officeHeldBytes: 1000 } });
    expect((await create(app, 600)).status).toBe(200);
    expect((await create(app, 600)).status).toBe(503);
    expect((await create(app, 400)).status).toBe(200);
    expect(config.limits.officeHeldBytes).toBe(1000);
    expect(makeApp().config.limits.officeHeldBytes).toBe(512 * 1024 * 1024);
  });

  it('räumt auch ohne neue Anfrage auf', async () => {
    vi.useFakeTimers();
    try {
      const { app } = makeApp({ officeEditor: office });
      const { id } = (await (await create(app, 10)).json()) as { id: string };
      await vi.advanceTimersByTimeAsync(13 * 3_600_000);
      // Die Sitzung ist weg, ohne dass ein neues Dokument angelegt wurde
      expect((await app.request(`${BASE}/api/office-editor/${id}/save`, { method: 'POST', headers: cookie })).status).toBe(404);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Ereignisse, Bilder, Statistik', () => {
  it('Werkzeugnamen: Muster und Höchstzahl, der Rest heißt "andere"', async () => {
    const { app, ctx } = makeApp();
    for (const tool of ['mit.punkt', 'x'.repeat(65), ...Array.from({ length: 205 }, (_, i) => `w${i}`)]) {
      expect((await post(app, '/api/events', { type: 'tool', tool })).status).toBe(204);
    }
    const rows = ctx.db.prepare('SELECT tool, SUM(count) AS n FROM events_daily GROUP BY tool').all() as { tool: string; n: number }[];
    expect(rows).toHaveLength(201);
    expect(rows.find((r) => r.tool === 'andere')!.n).toBe(7);
  });

  it('Bildgröße höchstens 2048×2048', async () => {
    let size = '';
    const { app } = makeApp({ images: { baseUrl: 'http://bild.example/v1' } }, {
      fetch: (async (_u: any, init: any) => {
        size = JSON.parse(init.body).size;
        return Response.json({ data: [{ b64_json: 'AAAA' }] });
      }) as typeof fetch,
    });
    await post(app, '/api/tools/image', { prompt: 'x', size: '9999x512' });
    expect(size).toBe('2048x512');
  });
});

describe('Netz im Prozess', () => {
  it('Ablehnung: weiterlaufen; Ausnahme: beenden', () => {
    const handlers: Record<string, (e: unknown) => void> = {};
    const target = { on: (n: string, f: (e: unknown) => void) => void (handlers[n] = f) } as any;
    const fatal = vi.fn();
    const log = vi.fn();
    installProcessGuards(target, fatal, log);
    handlers.unhandledRejection!(new Error('a'));
    expect(fatal).not.toHaveBeenCalled();
    handlers.uncaughtException!(new Error('b'));
    expect(fatal).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledTimes(2);
  });
});
