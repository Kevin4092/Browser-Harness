import { OpenAIClient, type StreamEvent } from '@bh/model-client';
import { describe, expect, it } from 'vitest';
import { PriorityLimiter, QueueFullError } from '../src/queue.js';
import { BASE, makeApp } from './helpers.js';

describe('PriorityLimiter', () => {
  const opts = { max: 1, maxPerUser: 5, maxQueue: 3, maxWaitMs: 0 };

  it('bedient interaktive Anfragen vor Hintergrundanfragen', async () => {
    const l = new PriorityLimiter(opts);
    const first = l.tryAcquire('u')!;
    const order: string[] = [];
    const positions: Record<string, number[]> = { bg: [], ia: [] };
    const bg = l.acquire('u', 'background', { onPosition: (n) => positions.bg!.push(n) }).then((x) => (order.push('bg'), x));
    const ia = l.acquire('u', 'interactive', { onPosition: (n) => positions.ia!.push(n) }).then((x) => (order.push('ia'), x));
    expect(l.stats()).toEqual({ active: 1, waiting: 2 });
    expect(positions.bg).toEqual([1, 2]);
    expect(positions.ia).toEqual([1]);
    first.release();
    (await ia).release();
    (await bg).release();
    expect(order).toEqual(['ia', 'bg']);
    expect(l.stats()).toEqual({ active: 0, waiting: 0 });
  });

  it('begrenzt die Warteschlange und erlaubt Abbruch', async () => {
    const l = new PriorityLimiter({ ...opts, maxQueue: 1 });
    l.tryAcquire('u');
    const ac = new AbortController();
    const w = l.acquire('u', 'interactive', { signal: ac.signal });
    await expect(l.acquire('u', 'interactive')).rejects.toBeInstanceOf(QueueFullError);
    ac.abort();
    await expect(w).rejects.toThrow();
    expect(l.stats().waiting).toBe(0);
  });

  it('begrenzt gleichzeitige Anfragen je Nutzer, andere Nutzer überholen', async () => {
    const l = new PriorityLimiter({ max: 3, maxPerUser: 1, maxQueue: 10, maxWaitMs: 0 });
    const a1 = l.tryAcquire('a')!;
    expect(l.tryAcquire('a')).toBeNull();
    const a2 = l.acquire('a', 'interactive');
    const b = l.tryAcquire('b');
    expect(b).not.toBeNull();
    a1.release();
    (await a2).release();
  });

  it('Zeitlimit in der Warteschlange', async () => {
    const l = new PriorityLimiter({ ...opts, maxWaitMs: 20 });
    l.tryAcquire('u');
    await expect(l.acquire('u', 'interactive')).rejects.toThrow(/Zeitüberschreitung/);
  });
});

describe('Warteschlange über HTTP', () => {
  it('meldet die Position per SSE und bevorzugt interaktive Anfragen', async () => {
    const { fetchImpl, ctx } = makeApp({ quotas: { maxConcurrent: 1, maxConcurrentPerUser: 10 }, testModel: { chunkDelayMs: 4 } });
    await ctx.db.bereit(); // PostgreSQL legt erst das Schema an; das soll nicht in die Wartezeiten fallen
    const mk = () => new OpenAIClient({ baseUrl: `${BASE}/v1`, model: 'testmodell', fetchImpl, maxRetries: 0 });
    const msgs = [{ role: 'user' as const, content: 'hallo' }];
    const done: string[] = [];
    const queued: Record<string, number[]> = { A: [], B: [], C: [] };
    const start = (name: string, priority: 'interactive' | 'background') =>
      mk()
        .chat({ messages: msgs, priority }, (e: StreamEvent) => e.type === 'queued' && queued[name]!.push(e.position))
        .then(() => done.push(name));

    const a = start('A', 'interactive');
    await new Promise((r) => setTimeout(r, 30));
    const b = start('B', 'background');
    await new Promise((r) => setTimeout(r, 30));
    const c = start('C', 'interactive');
    await Promise.all([a, b, c]);

    expect(done).toEqual(['A', 'C', 'B']);
    expect(queued.A).toEqual([]);
    expect(queued.B![0]).toBe(1);
    expect(queued.B).toContain(2); // C hat sich davorgesetzt
    expect(queued.C![0]).toBe(1);
  });
});
