import { InMemoryMemoryStore, MemoryCheckpointStore, type ResearchPlanRequest } from '@bh/agent-core';
import { type ChatRequest, type GatewayClient, type GatewayConfig, profileFor, ScriptedModel } from '@bh/model-client';
import { describe, expect, it } from 'vitest';
import type { WorkerEvent } from '../src/agent/protocol';
import { AgentRuntime, researchCall } from '../src/agent/runtime';
import { MemoryKV } from '../src/agent/stores/kv';
import { SessionStore } from '../src/agent/stores/sessions';

const config: GatewayConfig = {
  user: { id: 'u1', name: 'Anna Beispiel', department: 'Vertrieb', roles: [] },
  models: [{ id: 'testmodell', label: 'Testmodell', profile: profileFor('testmodell') }],
  defaultModel: 'testmodell',
  instructions: {},
  policies: [],
  skills: [],
  mcpServers: [],
  features: { webSearch: true, webFetch: true, ocr: false, embeddings: false, convert: false, mcp: false, knowledge: false },
  research: { parallel: 1 },
};

const settings = { defaultMode: 'ask', outputStyle: 'standard', modelId: '', personalInstructions: '', personalSkills: [], personalCommands: [], personalAgents: [], personalStyles: [], userRules: {}, thinking: 'auto', planModelId: '', knowledgeBases: [], assistants: [] } as const;

const reply = async (req: ChatRequest) => {
  const t = String(req.messages.at(-1)!.content);
  const content = t.startsWith('Plane')
    ? '{"teilfragen":["Ab wann?"],"suchanfragen":["frist"],"quellen":["web"]}'
    : t.startsWith('Sammle')
      ? '{"fakten":[{"quelle":1,"teilfrage":1,"aussage":"Die Frist endet 2027.","zitat":"Die Frist endet 2027."}]}'
      : t.startsWith('Schreibe den Bericht')
        ? '{"kurzantwort":[{"text":"Die Frist endet 2027.","belege":[1]}],"abschnitte":[]}'
        : t.startsWith('Prüfe streng')
          ? '{"urteile":[{"nr":1,"urteil":"belegt"}]}'
          : '{"offen":[],"suchanfragen":[]}';
  return { role: 'assistant' as const, content };
};

function setup(hold?: Promise<void>) {
  const events: WorkerEvent[] = [];
  const plans: ResearchPlanRequest[] = [];
  const stores = new Map<string, MemoryCheckpointStore>();
  const sessions = new SessionStore(new MemoryKV());
  const model = new ScriptedModel(Array.from({ length: 20 }, () => reply));
  const gateway = {
    track: async () => undefined,
    async webSearch() {
      await hold;
      return { results: [{ url: 'https://amt.example/frist', title: 'Frist', snippet: 'Frist' }] };
    },
    async webFetch(url: string) {
      return { url, title: 'Frist', markdown: 'Die Frist endet 2027.', contentType: 'text/html', truncated: false };
    },
  } as unknown as GatewayClient;
  const rt = new AgentRuntime({
    gateway,
    sessions,
    textCacheKV: new MemoryKV(),
    vectorsKV: new MemoryKV(),
    checkpoints: (id) => stores.get(id) ?? stores.set(id, new MemoryCheckpointStore()).get(id)!,
    memory: new InMemoryMemoryStore(),
    modelFactory: () => model,
    host: {
      async requestPermission() {
        return { decision: 'allow' };
      },
      async askUser() {
        return [];
      },
      async approvePlan() {
        return { approved: true, mode: 'auto' };
      },
      async approveResearch(req) {
        plans.push(req);
        return { approved: true, plan: req.plan };
      },
    },
    emit: (e) => events.push(e),
  });
  const last = () => String(rt.snapshot().state.messages.at(-1)?.content ?? '');
  return { rt, events, plans, model, sessions, last };
}

const init = (rt: AgentRuntime) => rt.init({ config, settings: { ...settings } as never, pyodideURL: '', pdfWorkerSrc: '' });

describe('/recherche', () => {
  it('versteht Gründlichkeit und Fortsetzen', () => {
    expect(researchCall('Was gilt?')).toEqual({ name: 'Research', input: { question: 'Was gilt?' } });
    expect(researchCall('gründlich: Was gilt?')).toEqual({ name: 'Research', input: { question: 'Was gilt?', depth: 'gründlich' } });
    expect(researchCall('weiter')).toEqual({ name: 'Research', input: { resume: true } });
  });

  it('läuft im Hintergrund ohne Ordner und stellt das Ergebnis in den Chat', async () => {
    const t = setup();
    await init(t.rt);
    await t.rt.research('kurz: Wann endet die Frist?');
    expect(t.plans[0]!.plan.depth).toBe('kurz');
    expect(t.plans[0]!.plan.output).toBe('');
    await expect.poll(t.last).toContain('Recherche fertig');
    expect(t.last()).toContain('amt.example/frist');
    // nur Aufträge der Recherche, kein Aufruf des Chats
    expect(t.model.calls.every((c) => !c.tools?.length)).toBe(true);
    expect(t.events.some((e) => e.type === 'agent' && e.event.type === 'jobs' && e.event.jobs.some((j) => j.kind === 'recherche' && j.progress))).toBe(true);
  });

  it('geplante Aufgabe mit /recherche läuft ohne Rückfrage direkt durch', async () => {
    const t = setup();
    await init(t.rt);
    await t.rt.send('/recherche Wann endet die Frist?', { unattended: true });
    expect(t.plans).toEqual([]);
    expect(t.last()).toContain('Recherche fertig');
    expect(t.model.calls.every((c) => !c.tools?.length)).toBe(true);
  });

  it('legt das Ergebnis in die Sitzung, die gefragt hat, auch wenn inzwischen eine andere offen ist', async () => {
    let release!: () => void;
    const t = setup(new Promise<void>((r) => (release = r)));
    await init(t.rt);
    await t.rt.research('Wann endet die Frist?');
    const first = t.rt.snapshot().state.id;
    await t.rt.newSession();
    release();
    await expect.poll(async () => String((await t.sessions.get(first))?.state.messages.at(-1)?.content)).toContain('Recherche fertig');
    expect(t.rt.snapshot().state.id).not.toBe(first);
    expect(t.rt.snapshot().state.messages).toEqual([]);
  });

  it('sperrt den Ordnerwechsel, solange eine Aufgabe im Hintergrund läuft', async () => {
    let release!: () => void;
    const t = setup(new Promise<void>((r) => (release = r)));
    await init(t.rt);
    await t.rt.mountFolder({ id: 'a', name: 'A', kind: 'demo' });
    await t.rt.research('Wann endet die Frist?');
    await expect(t.rt.mountFolder({ id: 'b', name: 'B', kind: 'demo' })).rejects.toThrow(/Hintergrund/);
    await expect(t.rt.unmountFolder('a')).rejects.toThrow(/Hintergrund/);
    release();
    await expect.poll(() => String(t.rt.snapshot().state.messages.at(-1)?.content)).toContain('Recherche fertig');
    expect(await t.rt.unmountFolder('a')).toEqual([]);
  });
});
