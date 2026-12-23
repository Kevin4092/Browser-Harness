import { type BrowserEvent, encodeEvent } from '@bh/model-client';
import { describe, expect, it } from 'vitest';
import { mergeBoxes } from '../src/state/office-changes';
import { type BrowserClient, type BrowserViewState, ServerBrowserView } from '../src/state/server-browser';

const tab = (url: string) => ({ id: 't1', title: '', url, loading: false, shared: true, canGoBack: false, canGoForward: false });
const state = (url: string): BrowserEvent => ({ type: 'state', tabs: [tab(url)], active: 't1', dialog: null, agentBusy: true, viewport: { width: 1280, height: 800 } });
const click: BrowserEvent = { type: 'pointer', action: 'click', tab: 't1', x: 5, y: 6, box: { x: 0, y: 0, width: 10, height: 12 } };

describe('Zeiger des Agenten', () => {
  it('zählt jede Bewegung und nimmt den Rahmen weg, sobald eine andere Seite offen ist', async () => {
    const seen: BrowserViewState[] = [];
    const events = [state('https://a.example/'), click, click, state('https://a.example/'), state('https://a.example/danke')];
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        for (const e of events) c.enqueue(encodeEvent(e));
        c.close();
      },
    });
    const client = { browserSession: async () => ({ id: 's' }), browserStream: async () => new Response(body), browserInput: async () => ({}) } as unknown as BrowserClient;
    const view = new ServerBrowserView({ client, changed: (s) => seen.push(s) });
    await view.refresh();
    await expect.poll(() => view.state.status).toBe('disconnected');
    const pointers = seen.map((s) => s.pointer).filter((p) => !!p);
    expect(pointers.slice(0, 3).map((p) => [p.n, !!p.box])).toEqual([[1, true], [2, true], [2, true]]);
    expect(view.state.pointer).toMatchObject({ x: 5, y: 6, box: undefined });
  });

  it('fasst untereinanderliegende Absätze zusammen, nebeneinanderliegende nicht', () => {
    const a = { x: 10, y: 10, width: 200, height: 20 };
    expect(mergeBoxes([{ ...a, y: 32 }, a])).toEqual([{ x: 10, y: 10, width: 200, height: 42 }]);
    expect(mergeBoxes([a, { ...a, x: 300 }])).toHaveLength(2);
    expect(mergeBoxes([a, { ...a, y: 90 }])).toHaveLength(2);
  });
});
