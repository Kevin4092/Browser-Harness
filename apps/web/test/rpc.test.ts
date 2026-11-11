import { describe, expect, it } from 'vitest';
import { type CallContext, RpcPeer, type RpcEndpoint } from '../src/agent/rpc';

/** Zwei verbundene Endpunkte wie Hauptthread ↔ Worker (asynchron, strukturiert geklont) */
function pair(): [RpcEndpoint, RpcEndpoint] {
  const make = () => {
    const listeners = new Set<(e: MessageEvent) => void>();
    return {
      listeners,
      ep: {
        postMessage: (_m: unknown) => {},
        addEventListener: (_t: 'message', l: (e: MessageEvent) => void) => listeners.add(l),
        removeEventListener: (_t: 'message', l: (e: MessageEvent) => void) => listeners.delete(l),
      } as RpcEndpoint,
    };
  };
  const a = make();
  const b = make();
  const deliver = (to: Set<(e: MessageEvent) => void>) => (m: unknown) => {
    const data = structuredClone(m);
    setTimeout(() => to.forEach((l) => l({ data } as MessageEvent)), 0);
  };
  a.ep.postMessage = deliver(b.listeners);
  b.ep.postMessage = deliver(a.listeners);
  return [a.ep, b.ep];
}

interface WorkerSide {
  add(arg: { a: number; b: number }): number;
  fail(arg: Record<string, never>): void;
  slow(arg: { ms: number }): Promise<string>;
}
interface UiSide {
  ask(arg: { question: string }, ctx: CallContext): Promise<string>;
}

describe('RpcPeer', () => {
  it('ruft Methoden mit Antwort auf', async () => {
    const [ui, worker] = pair();
    new RpcPeer<WorkerSide, UiSide>(worker, { add: ({ a, b }) => a + b });
    const client = new RpcPeer<UiSide, WorkerSide>(ui);
    expect(await client.call('add', { a: 2, b: 3 })).toBe(5);
  });

  it('überträgt Fehler mit Meldung', async () => {
    const [ui, worker] = pair();
    new RpcPeer<WorkerSide, UiSide>(worker, {
      fail: () => {
        throw new Error('Der Agent arbeitet noch.');
      },
    });
    const client = new RpcPeer<UiSide, WorkerSide>(ui);
    await expect(client.call('fail', {})).rejects.toThrow('Der Agent arbeitet noch.');
  });

  it('meldet unbekannte Methoden', async () => {
    const [ui, worker] = pair();
    new RpcPeer<WorkerSide, UiSide>(worker, {});
    const client = new RpcPeer<UiSide, WorkerSide>(ui);
    await expect(client.call('add', { a: 1, b: 1 })).rejects.toThrow(/Unbekannte Methode/);
  });

  it('Rückfrage vom Worker an die Oberfläche wartet auf die Antwort', async () => {
    const [ui, worker] = pair();
    const asked: string[] = [];
    new RpcPeer<UiSide, WorkerSide>(ui, {
      ask: async ({ question }) => {
        asked.push(question);
        await new Promise((r) => setTimeout(r, 20));
        return 'Erlaubt';
      },
    });
    const w = new RpcPeer<WorkerSide, UiSide>(worker);
    expect(await w.call('ask', { question: 'Darf ich?' })).toBe('Erlaubt');
    expect(asked).toEqual(['Darf ich?']);
  });

  it('Abbruch zieht die Rückfrage zurück (Signal auf der Gegenseite)', async () => {
    const [ui, worker] = pair();
    let aborted = false;
    let started!: () => void;
    const startedP = new Promise<void>((r) => (started = r));
    const uiPeer = new RpcPeer<UiSide, WorkerSide>(ui, {
      ask: (_a, ctx) =>
        new Promise<string>((_, reject) => {
          started();
          ctx.signal.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('weg'));
          });
        }),
    });
    const w = new RpcPeer<WorkerSide, UiSide>(worker);
    const ctl = new AbortController();
    const p = w.call('ask', { question: 'Darf ich löschen?' }, { signal: ctl.signal });
    await startedP;
    expect(uiPeer.openIncoming).toBe(1);
    ctl.abort();
    await expect(p).rejects.toThrow(/Abgebrochen/);
    await new Promise((r) => setTimeout(r, 10));
    expect(aborted).toBe(true);
    expect(uiPeer.openIncoming).toBe(0);
  });

  it('Ereignisse ohne Antwort', async () => {
    const [ui, worker] = pair();
    const w = new RpcPeer<WorkerSide, UiSide, { type: string; n: number }>(worker);
    const client = new RpcPeer<UiSide, WorkerSide, never, { type: string; n: number }>(ui);
    const got: number[] = [];
    client.onEvent((e) => got.push(e.n));
    w.emit({ type: 'x', n: 1 });
    w.emit({ type: 'x', n: 2 });
    await new Promise((r) => setTimeout(r, 10));
    expect(got).toEqual([1, 2]);
  });

  it('Zeitlimit und Schließen beenden offene Aufrufe', async () => {
    const [ui, worker] = pair();
    new RpcPeer<WorkerSide, UiSide>(worker, { slow: ({ ms }) => new Promise((r) => setTimeout(() => r('ok'), ms)) });
    const client = new RpcPeer<UiSide, WorkerSide>(ui);
    await expect(client.call('slow', { ms: 200 }, { timeoutMs: 20 })).rejects.toThrow(/Zeitüberschreitung/);
    const p = client.call('slow', { ms: 200 });
    client.close();
    await expect(p).rejects.toThrow(/geschlossen/);
    await expect(client.call('add', { a: 1, b: 2 })).rejects.toThrow(/geschlossen/);
  });
});
