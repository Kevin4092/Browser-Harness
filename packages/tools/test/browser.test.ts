/** Die Browser-Werkzeuge gegen einen falschen Dienst: Rückfragen, Modi und Aufrufe */
import { describe, expect, it } from 'vitest';
import { Agent, autoHost, type BrowserService, type HostCallbacks, type PermissionRequest } from '@bh/agent-core';
import { MemoryFs } from '@bh/fs';
import { profileFor, ScriptedModel } from '@bh/model-client';
import { createDefaultTools } from '../src/index.js';

type Mode = 'ask' | 'auto' | 'plan' | 'readonly';
type Decision = Awaited<ReturnType<HostCallbacks['requestPermission']>>;

function setup(steps: ConstructorParameters<typeof ScriptedModel>[0], opts: { mode?: Mode; decision?: Decision; risky?: boolean; host?: HostCallbacks } = {}) {
  const calls: [string, any][] = [];
  const asked: PermissionRequest[] = [];
  const service: BrowserService = {
    check: async (req) => {
      calls.push(['check', req]);
      return { page: 'Tab t1: „Formular“', element: 'Knopf „Speichern“', ...(opts.risky ? { confirm: { ticket: 'T-1', reason: 'Die Beschriftung klingt nach Speichern.' } } : {}) };
    },
    open: async (req) => (calls.push(['open', req]), { content: 'geöffnet' }),
    read: async (req) => (calls.push(['read', req]), { content: '<webseite>Inhalt</webseite>' }),
    act: async (req) => (calls.push(['act', req]), { content: 'geklickt' }),
    write: async (req) => (calls.push(['write', req]), { content: 'geschrieben' }),
  };
  const host: HostCallbacks = opts.host ?? { ...autoHost, requestPermission: async (req) => (asked.push(req), opts.decision ?? { decision: 'allow' }) };
  const model = new ScriptedModel(steps);
  const agent = new Agent({ model, profile: profileFor('testmodell'), fs: new MemoryFs('P', {}), tools: createDefaultTools({ webSearch: false, webFetch: false, knowledge: false, semanticSearch: false, serverBrowser: true }), host, services: { browser: service }, onEvent: () => undefined });
  agent.setMode(opts.mode ?? 'auto');
  const results = () => agent.state.messages.filter((m) => m.role === 'tool').map((m) => String(m.content));
  return { agent, calls, asked, results, ops: () => calls.map((c) => c[0]), model };
}

const click = { tools: [{ name: 'BrowserAct', arguments: { action: 'click', ref: 'e1' } }] };

describe('Browser-Werkzeuge', () => {
  it('sind ohne eingerichteten Browser nicht da', () => {
    expect(createDefaultTools({ webSearch: false, webFetch: false, knowledge: false, semanticSearch: false }).filter((t) => t.name.startsWith('Browser'))).toEqual([]);
  });

  it('liest und bedient Harmloses im automatischen Modus ohne Rückfrage', async () => {
    const t = setup([{ tools: [{ name: 'BrowserRead', arguments: { tab: 't2' } }] }, click, 'fertig']);
    await t.agent.send('los');
    expect(t.asked).toEqual([]);
    expect(t.ops()).toEqual(['read', 'check', 'act']);
    expect(t.calls[2]![1]).toMatchObject({ action: 'click', ref: 'e1', ticket: undefined });
    expect(t.results()).toEqual(['<webseite>Inhalt</webseite>', 'geklickt']);
  });

  it('fragt bei Kritischem immer, auch automatisch und trotz Freigabe für die Sitzung', async () => {
    const t = setup([click, click, 'fertig'], { risky: true, decision: { decision: 'allow_session' } });
    await t.agent.send('speichern');
    expect(t.asked).toHaveLength(2);
    expect(t.asked[0]).toMatchObject({ always: true, reason: 'Die Beschriftung klingt nach Speichern.' });
    expect(t.asked[0]!.suggestedRule).toBeUndefined();
    expect(JSON.stringify(t.asked[0]!.preview)).toContain('Speichern');
    // Der Nutzer liest die Beschriftung, nicht die Kennung
    expect(t.asked[0]!.title).toContain('Speichern');
    expect(t.asked[0]!.title).not.toContain('e1');
    expect(t.calls.filter((c) => c[0] === 'act')[0]![1].ticket).toBe('T-1');
  });

  it('führt nach einer Ablehnung nichts aus', async () => {
    const t = setup([click, 'gut'], { risky: true, decision: { decision: 'deny' } });
    await t.agent.send('speichern');
    expect(t.ops()).not.toContain('act');
  });

  it('lehnt Kritisches ohne Nutzer ab (geplante Aufgabe)', async () => {
    const t = setup([click, 'gut'], { risky: true });
    await t.agent.send('speichern', { unattended: true });
    expect(t.asked).toEqual([]);
    expect(t.ops()).not.toContain('act');
    expect(t.results()[0]).toContain('muss der Nutzer zustimmen');
    // Auch ein Host ohne Oberfläche stimmt dem nicht zu
    const auto = setup([click, 'gut'], { risky: true, host: autoHost });
    await auto.agent.send('speichern');
    expect(auto.ops()).not.toContain('act');
  });

  it('fragt im Modus „Nachfragen“ vor Änderungen, nicht vor Lesen und Scrollen', async () => {
    const t = setup([{ tools: [{ name: 'BrowserRead', arguments: {} }] }, { tools: [{ name: 'BrowserAct', arguments: { action: 'scroll' } }] }, { tools: [{ name: 'BrowserWrite', arguments: { ref: 'e2', markdown: '# Hallo' } }] }, 'fertig'], { mode: 'ask' });
    await t.agent.send('los');
    expect(t.asked.map((a) => a.toolName)).toEqual(['BrowserWrite']);
    expect(JSON.stringify(t.asked[0]!.preview)).toContain('# Hallo');
    expect(t.calls.at(-1)![1]).toMatchObject({ ref: 'e2', mode: 'cursor' });
  });

  it('erlaubt im Planmodus nur Lesen und Scrollen', async () => {
    const t = setup([{ tools: [{ name: 'BrowserRead', arguments: {} }] }, click, { tools: [{ name: 'BrowserWrite', arguments: { ref: 'e2', markdown: 'x' } }] }, { tools: [{ name: 'BrowserAct', arguments: { action: 'scroll' } }] }, 'fertig'], { mode: 'plan' });
    await t.agent.send('los');
    expect(t.calls.filter((c) => c[0] === 'write')).toEqual([]);
    expect(t.calls.filter((c) => c[0] === 'act').map((c) => c[1].action)).toEqual(['scroll']);
  });
});
