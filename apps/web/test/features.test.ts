import { InMemoryMemoryStore, MemoryCheckpointStore, type PermissionDecision, type PermissionRequest } from '@bh/agent-core';
import { type ChatRequest, type GatewayClient, type GatewayConfig, profileFor, ScriptedModel, type ScriptStep } from '@bh/model-client';
import { describe, expect, it } from 'vitest';
import type { RuntimeSettings, WorkerEvent } from '../src/agent/protocol';
import { AgentRuntime } from '../src/agent/runtime';
import { MemoryKV } from '../src/agent/stores/kv';
import { SessionStore } from '../src/agent/stores/sessions';
import { buildConversation, IDLE, sessionFromSnapshot } from '../src/state/conversation';
import { fileSuggestions, folderPaths } from '../src/ui/Composer';

const config: GatewayConfig = {
  user: { id: 'u1', name: 'Anna', roles: [] },
  models: [{ id: 'testmodell', label: 'Testmodell', profile: profileFor('testmodell') }],
  defaultModel: 'testmodell',
  instructions: {},
  policies: [],
  skills: [],
  mcpServers: [],
  features: { webSearch: false, webFetch: false, ocr: false, embeddings: false, convert: false, mcp: false, knowledge: false },
  permissions: { deny: ['Delete(Belege/**)'] },
};

const settings = (p: Partial<RuntimeSettings> = {}): RuntimeSettings => ({
  defaultMode: 'ask', outputStyle: 'standard', modelId: '', planModelId: '', thinking: 'auto', personalInstructions: '', personalSkills: [],
  personalCommands: [], personalAgents: [], personalStyles: [], userRules: {}, knowledgeBases: [], assistants: [], ...p,
});

const upload = (files: Record<string, string>) => Object.entries(files).map(([path, text]) => ({ path, data: new TextEncoder().encode(text).buffer as ArrayBuffer, mtime: 0 }));

function setup(steps: ScriptStep[], decide: (r: PermissionRequest) => PermissionDecision = () => ({ decision: 'allow' })) {
  const events: WorkerEvent[] = [];
  const asked: PermissionRequest[] = [];
  const model = new ScriptedModel(steps);
  const memory = new InMemoryMemoryStore();
  const rt = new AgentRuntime({
    gateway: { track: async () => undefined } as unknown as GatewayClient,
    sessions: new SessionStore(new MemoryKV()),
    textCacheKV: new MemoryKV(),
    vectorsKV: new MemoryKV(),
    checkpoints: () => new MemoryCheckpointStore(),
    memory,
    modelFactory: () => model,
    host: {
      async requestPermission(r) {
        asked.push(r);
        return decide(r);
      },
      async askUser(qs) {
        return qs.map(() => ['ok']);
      },
      async approvePlan() {
        return { approved: true, mode: 'auto' };
      },
    },
    emit: (e) => events.push(e),
  });
  return { rt, events, asked, model, memory };
}

describe('Neue Funktionen der Laufzeit', () => {
  it('eigener persönlicher Befehl: Vorlage, Anzeige, erlaubte Werkzeuge', async () => {
    const { rt, model, asked } = setup([{ tools: [{ name: 'Write', arguments: { path: 'protokoll.md', content: '# P' } }] }, 'fertig']);
    await rt.init({
      config,
      settings: settings({ personalCommands: [{ name: 'protokoll', description: 'Protokoll', content: 'Schreib ein Protokoll zu $ARGUMENTS.', allowedTools: ['Write'], source: 'personal' }] }),
      pyodideURL: '',
      pdfWorkerSrc: '',
    });
    await rt.mountFolder({ id: 'f', name: 'O', kind: 'upload', files: upload({ 'a.txt': 'x' }) });
    expect(rt.extensionsInfo().commands.map((c) => c.name)).toContain('protokoll');
    await rt.runCommand('protokoll', 'Teamrunde');
    const user = model.calls[0]!.messages.find((m) => m.role === 'user')!;
    expect(String(user.content)).toContain('Schreib ein Protokoll zu Teamrunde.');
    expect(rt.current.state.messages[0]!.display).toBe('/protokoll Teamrunde');
    expect(asked).toHaveLength(0); // Write ohne Rückfrage dank allowed-tools
    const conv = buildConversation(sessionFromSnapshot(rt.snapshot()), IDLE);
    expect(conv[0]).toMatchObject({ kind: 'user', text: '/protokoll Teamrunde' });
  });

  it('„Immer erlauben“ im Ordner schreibt .harness/einstellungen.json und fragt danach nicht mehr', async () => {
    const { rt, asked, events } = setup(
      [
        { tools: [{ name: 'Write', arguments: { path: 'Berichte/a.md', content: '1' } }] },
        'ok',
        { tools: [{ name: 'Write', arguments: { path: 'Berichte/b.md', content: '2' } }] },
        'ok',
      ],
      (r) => ({ decision: 'allow_always', rule: r.suggestedRule ?? r.toolName, scope: 'workspace' }),
    );
    await rt.init({ config, settings: settings(), pyodideURL: '', pdfWorkerSrc: '' });
    await rt.mountFolder({ id: 'f', name: 'O', kind: 'upload', files: upload({ 'Berichte/alt.md': 'x' }) });
    await rt.send('schreib a');
    expect(asked.map((a) => a.suggestedRule)).toEqual(['Write(Berichte/**)']);
    const json = JSON.parse(await rt.mount.readText('.harness/einstellungen.json'));
    expect(json.permissions.allow).toEqual(['Write(Berichte/**)']);
    expect(events.some((e) => e.type === 'agent' && e.event.type === 'rules_changed')).toBe(true);
    await rt.send('schreib b');
    expect(asked).toHaveLength(1);
    expect(await rt.mount.readText('Berichte/b.md')).toBe('2');

    // Übersicht und Entfernen über /rechte
    let o = await rt.overview();
    expect(o.rules.workspace.allow).toEqual(['Write(Berichte/**)']);
    expect(o.rules.company.deny).toEqual(['Delete(Belege/**)']);
    o = await rt.editRule('workspace', 'allow', 'Write(Berichte/**)', true);
    expect(o.rules.workspace.allow).toEqual([]);
    o = await rt.editRule('user', 'allow', 'Read', false);
    expect(o.rules.user.allow).toEqual(['Read']);
  });

  it('Einsteuern während der Arbeit fließt beim nächsten Schritt ein', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const seen: ChatRequest[] = [];
    const { rt } = setup([
      async (req) => {
        seen.push(req);
        await gate;
        return { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'List', arguments: '{}' } }] };
      },
      (req) => {
        seen.push(req);
        return { role: 'assistant', content: 'Verstanden, nehme 2025.' };
      },
    ]);
    await rt.init({ config, settings: settings({ defaultMode: 'auto' }), pyodideURL: '', pdfWorkerSrc: '' });
    await rt.mountFolder({ id: 'f', name: 'O', kind: 'upload', files: upload({ 'a.txt': 'x' }) });
    const p = rt.send('werte aus');
    await new Promise((r) => setTimeout(r, 10));
    expect(rt.steer('nimm lieber 2025')).toBe(true);
    release();
    await p;
    const steered = rt.current.state.messages.find((m) => m.steered);
    expect(steered?.content).toBe('nimm lieber 2025');
    expect(seen[1]!.messages.some((m) => m.role === 'user' && m.content === 'nimm lieber 2025')).toBe(true);
    expect(rt.steer('zu spät')).toBe(false);
    const conv = buildConversation(sessionFromSnapshot(rt.snapshot()), IDLE);
    expect(conv.find((c) => c.kind === 'user' && c.steered)).toBeTruthy();
  });

  it('#-Notiz, Export, Abzweigen', async () => {
    const { rt, memory } = setup(['Antwort eins', 'Antwort zwei']);
    await rt.init({ config, settings: settings(), pyodideURL: '', pdfWorkerSrc: '' });
    expect(await rt.quickMemory('# Berichte immer mit Quellenangabe')).toMatchObject({ description: 'Berichte immer mit Quellenangabe' });
    expect((await memory.list()).map((m) => m.content)).toEqual(['Berichte immer mit Quellenangabe']);
    expect(await rt.quickMemory('kein hash')).toBeNull();

    await rt.send('Frage eins');
    await rt.send('Frage zwei');
    const md = await rt.exportMarkdown();
    expect(md).toContain('## Nutzer');
    expect(md).toContain('Antwort zwei');
    const firstId = rt.current.state.id;
    await rt.newSession();
    expect(await rt.exportMarkdown()).not.toContain('Antwort zwei');
    expect(await rt.exportMarkdown(firstId)).toContain('Antwort zwei');
    await expect(rt.exportMarkdown('gibt-es-nicht')).rejects.toThrow('gibt es nicht mehr');
    await rt.loadSession(firstId);

    const oldId = rt.current.state.id;
    const fork = await rt.fork(1);
    expect(fork.state.id).not.toBe(oldId);
    expect(fork.state.messages.map((m) => m.content)).toEqual(['Frage eins', 'Antwort eins']);
    expect((await rt.listSessions()).length).toBe(2);
  });

  it('Kontextaufteilung und Denkmodus', async () => {
    const { rt, model } = setup(['ok']);
    await rt.init({ config, settings: settings(), pyodideURL: '', pdfWorkerSrc: '' });
    const b = await rt.contextBreakdown();
    expect(b.parts.map((p) => p.label)).toContain('Systemprompt');
    expect(b.total).toBeGreaterThan(0);
    rt.setThinking('on');
    await rt.send('hallo');
    expect(model.calls[0]!.thinking).toBe(true);
  });
});

describe('@-Vorschläge', () => {
  it('enthalten Ordner', () => {
    const paths = ['Angebote/a.docx', 'Angebote/2026/b.pdf', 'notiz.txt'];
    expect(folderPaths(paths).sort()).toEqual(['Angebote/', 'Angebote/2026/']);
    const s = fileSuggestions([...paths, ...folderPaths(paths)], 'ange');
    expect(s[0]).toMatchObject({ value: 'Angebote/', label: 'Angebote/' });
  });
});
