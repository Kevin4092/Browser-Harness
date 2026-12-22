import { GatewayClient } from '@bh/model-client';
import { describe, expect, it } from 'vitest';
import { resolveConfig, GATEWAY_DIR } from '../src/config.js';
import { PriorityLimiter, type Lease } from '../src/queue.js';
import { SearchGate, unresponsiveEngines } from '../src/search-gate.js';
import { BASE, makeApp } from './helpers.js';

const opts = { maxPerUser: 10, maxQueue: 20, maxWaitMs: 0 };

describe('Grenze für Hintergrundanfragen', () => {
  it('belegt nie mehr als maxBackground Plätze, der Chat bekommt den Rest', async () => {
    const l = new PriorityLimiter({ ...opts, max: 4, maxBackground: 2 });
    const a = l.tryAcquire('a', 'background')!;
    const b = l.tryAcquire('b', 'background')!;
    expect(l.tryAcquire('c', 'background')).toBeNull();
    let third: Lease | undefined;
    const waiting = l.acquire('c', 'background').then((x) => (third = x));
    // ein wartender Hintergrundauftrag blockiert keine interaktiven
    const chat = l.tryAcquire('d')!;
    const chat2 = await l.acquire('e', 'interactive');
    expect(third).toBeUndefined();
    expect(l.stats()).toEqual({ active: 4, waiting: 1 });
    expect(l.backgroundActive()).toBe(2);
    // ein freier Platz reicht nicht, solange die Hintergrundgrenze erreicht ist
    chat.release();
    expect(third).toBeUndefined();
    a.release();
    await waiting;
    expect(l.backgroundActive()).toBe(2);
    b.release();
    chat2.release();
    third!.release();
    expect(l.stats()).toEqual({ active: 0, waiting: 0 });
    expect(l.backgroundActive()).toBe(0);
  });

  it('interaktiv geht vor; Hintergrund verhungert nicht, sobald Platz ist', async () => {
    const l = new PriorityLimiter({ ...opts, max: 2, maxBackground: 1 });
    const first = l.tryAcquire('a', 'background')!;
    const second = l.tryAcquire('a')!;
    const order: string[] = [];
    const bg = l.acquire('b', 'background').then((x) => (order.push('bg'), x));
    const ia = l.acquire('c', 'interactive').then((x) => (order.push('ia'), x));
    second.release();
    const chat = await ia;
    expect(order).toEqual(['ia']);
    first.release();
    (await bg).release();
    chat.release();
    expect(order).toEqual(['ia', 'bg']);
  });

  it('max = 1: Hintergrund darf den einen Platz nutzen, wartender Chat kommt zuerst dran', async () => {
    const l = new PriorityLimiter({ ...opts, max: 1, maxBackground: 1 });
    const bg1 = l.tryAcquire('a', 'background')!;
    const order: string[] = [];
    const bg2 = l.acquire('a', 'background').then((x) => (order.push('bg'), x));
    const ia = l.acquire('b', 'interactive').then((x) => (order.push('ia'), x));
    bg1.release();
    (await ia).release();
    (await bg2).release();
    expect(order).toEqual(['ia', 'bg']);
  });

  it('Standard: halbe Platzzahl, mindestens 1', () => {
    const of = (maxConcurrent: number, maxConcurrentBackground?: number) =>
      resolveConfig({ dataDir: ':memory:', quotas: { maxConcurrent, maxConcurrentBackground } }, GATEWAY_DIR, { BH_SESSION_SECRET: 'x'.repeat(40) }).quotas.maxConcurrentBackground;
    expect([of(8), of(5), of(1), of(4, 3), of(4, 9)]).toEqual([4, 2, 1, 3, 4]);
  });
});

describe('SearchGate', () => {
  const clock = () => {
    let now = 1000;
    const slept: number[] = [];
    return { now: () => now, sleep: async (ms: number) => void slept.push(ms), slept, tick: (ms: number) => (now += ms) };
  };

  it('hält gleiche Anfragen kurz fest und lädt gleichzeitig nur einmal', async () => {
    const c = clock();
    const gate = new SearchGate<number>({ cacheMs: 10_000, minIntervalMs: 0, ...c });
    let loads = 0;
    const load = async () => ({ value: ++loads, cache: true });
    expect(await Promise.all([gate.run('q', true, undefined, load), gate.run('q', true, undefined, load)])).toEqual([1, 1]);
    expect(await gate.run('q', false, undefined, load)).toBe(1);
    c.tick(10_001);
    expect(await gate.run('q', false, undefined, load)).toBe(2);
    await gate.run('leer', false, undefined, async () => ({ value: 0, cache: false }));
    expect(await gate.run('leer', false, undefined, async () => ({ value: 7, cache: false }))).toBe(7);
  });

  it('hält Abstand zwischen Hintergrundsuchen; Interaktives wartet nie dahinter', async () => {
    const c = clock();
    const gate = new SearchGate<number>({ cacheMs: 0, minIntervalMs: 1500, ...c });
    const load = async () => ({ value: 1, cache: false });
    await gate.run('a', true, undefined, load);
    await gate.run('b', true, undefined, load);
    await gate.run('c', true, undefined, load);
    expect(c.slept).toEqual([1500, 3000]);
    c.slept.length = 0;
    await gate.run('d', false, undefined, load);
    expect(c.slept).toEqual([]);
    await expect(
      (async () => {
        for (let i = 0; i < 100; i++) await gate.run(`x${i}`, true, undefined, load);
      })(),
    ).rejects.toThrow(/sehr viele Websuchen/);
  });

  it('liest die ausgefallenen Suchdienste', () => {
    expect(unresponsiveEngines([['google', 'Suspended: too many requests'], ['brave', '']])).toEqual(['google (Suspended: too many requests)', 'brave']);
    expect(unresponsiveEngines(undefined)).toEqual([]);
  });

  it('Route: gibt Ausfälle weiter und fragt dieselbe Suche nur einmal an', async () => {
    let calls = 0;
    const m = makeApp(
      { searxngUrl: 'http://searx.test:8080', webSearch: { minIntervalMs: 0 } },
      { fetch: (async () => (calls++, new Response(JSON.stringify({ results: [{ title: 'T', url: 'https://example.org/', content: 's' }], unresponsive_engines: [['google', 'gesperrt']] })))) as typeof fetch },
    );
    const gw = new GatewayClient({ baseUrl: BASE, fetchImpl: m.fetchImpl });
    const a = await gw.webSearch('wetter', 5, undefined, { background: true });
    const b = await gw.webSearch('wetter', 5);
    expect(a.unresponsive).toEqual(['google (gesperrt)']);
    expect(b.results).toHaveLength(1);
    expect(calls).toBe(1);
  });
});
