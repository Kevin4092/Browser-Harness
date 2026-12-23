import { type AgentEvent, InMemoryMemoryStore, MemoryCheckpointStore, type PermissionRequest } from '@bh/agent-core';
import { createDocumentService } from '@bh/documents';
import { type GatewayClient, type GatewayConfig, profileFor, ScriptedModel, type ScriptStep } from '@bh/model-client';
import { describe, expect, it } from 'vitest';
import type { WorkerEvent } from '../src/agent/protocol';
import { AgentRuntime } from '../src/agent/runtime';
import { MemoryKV } from '../src/agent/stores/kv';
import { SessionStore } from '../src/agent/stores/sessions';
import { buildConversation, IDLE, reduceAgentEvent, sessionFromSnapshot } from '../src/state/conversation';
import { computeDiff } from '../src/state/diff';
import { bundleReads, describeTool } from '../src/state/tool-describe';

const config: GatewayConfig = {
  user: { id: 'u1', name: 'Anna Beispiel', department: 'Vertrieb', roles: [] },
  models: [{ id: 'testmodell', label: 'Testmodell', profile: profileFor('testmodell') }],
  defaultModel: 'testmodell',
  instructions: { company: 'Firma Beispiel GmbH' },
  policies: [],
  skills: [],
  mcpServers: [],
  features: { webSearch: false, webFetch: false, ocr: false, embeddings: false, mcp: false, knowledge: false },
};

function setup(steps: ScriptStep[], answer: (r: PermissionRequest) => 'allow' | 'deny' = () => 'allow') {
  const events: WorkerEvent[] = [];
  const asked: PermissionRequest[] = [];
  const stores = new Map<string, MemoryCheckpointStore>();
  const model = new ScriptedModel(steps);
  const rt = new AgentRuntime({
    gateway: { track: async () => undefined } as unknown as GatewayClient,
    sessions: new SessionStore(new MemoryKV()),
    textCacheKV: new MemoryKV(),
    vectorsKV: new MemoryKV(),
    checkpoints: (id) => stores.get(id) ?? stores.set(id, new MemoryCheckpointStore()).get(id)!,
    memory: new InMemoryMemoryStore(),
    modelFactory: () => model,
    host: {
      async requestPermission(r) {
        asked.push(r);
        return { decision: answer(r) };
      },
      async askUser(qs) {
        return qs.map((q) => [q.options[0]!.label]);
      },
      async approvePlan() {
        return { approved: true, mode: 'auto' };
      },
    },
    emit: (e) => events.push(e),
  });
  return { rt, events, asked, model };
}

const upload = (files: Record<string, string>) =>
  Object.entries(files).map(([path, text]) => ({ path, data: new TextEncoder().encode(text).buffer as ArrayBuffer, mtime: 0 }));

describe('AgentRuntime', () => {
  it('liest, ändert mit Rückfrage, meldet Änderungen und spult zurück', async () => {
    const { rt, events, asked } = setup([
      { tools: [{ name: 'Read', arguments: { path: 'notiz.txt' } }] },
      { tools: [{ name: 'Edit', arguments: { path: 'notiz.txt', old_string: 'Dienstag', new_string: 'Mittwoch' } }] },
      'Erledigt.',
    ]);
    await rt.init({ config, settings: { defaultMode: 'ask', outputStyle: 'standard', modelId: '', personalInstructions: '', personalSkills: [], personalCommands: [], personalAgents: [], personalStyles: [], userRules: {}, thinking: 'auto', planModelId: '', knowledgeBases: [], assistants: [] }, pyodideURL: '', pdfWorkerSrc: '' });
    const folders = await rt.mountFolder({ id: 'f1', name: 'Kunden', kind: 'upload', files: upload({ 'notiz.txt': 'Termin am Dienstag\n', 'Protokolle/a.md': '# A' }) });
    expect(folders).toEqual([{ id: 'f1', name: 'Kunden', kind: 'upload', readOnly: false }]);
    expect((await rt.listDir('')).map((f) => f.name)).toEqual(['Protokolle', 'notiz.txt']);
    expect((await rt.listFiles()).paths.sort()).toEqual(['Protokolle/a.md', 'notiz.txt']);

    await rt.send('Ändere Dienstag in Mittwoch');
    expect(asked.map((a) => a.preview?.type)).toEqual(['diff']);
    expect(new TextDecoder().decode(await rt.readFile('notiz.txt'))).toBe('Termin am Mittwoch\n');
    expect(events.some((e) => e.type === 'files_changed' && e.paths.includes('notiz.txt'))).toBe(true);
    expect(events.some((e) => e.type === 'sessions' && e.sessions.length === 1)).toBe(true);

    const changes = await rt.sessionChanges();
    expect(changes).toEqual([expect.objectContaining({ path: 'notiz.txt', change: 'modified', before: 'Termin am Dienstag\n', after: 'Termin am Mittwoch\n' })]);
    expect(await rt.rewindPreview(0)).toEqual({ paths: ['notiz.txt'], conversationExact: true });

    // Werkzeuganzeigen sind gespeichert und erscheinen in der Sitzung
    const snap = rt.snapshot();
    const edit = Object.values(snap.tools).find((t) => t.call?.name === 'Edit');
    expect(edit?.result?.display?.type).toBe('diff');

    const r = await rt.rewind(0, true, true);
    expect(r.restored).toEqual(['notiz.txt']);
    expect(new TextDecoder().decode(await rt.readFile('notiz.txt'))).toBe('Termin am Dienstag\n');
    expect(r.session.state.messages).toEqual([]);
    expect(r.session.tools).toEqual({});
  });

  it('Ablehnen schreibt nichts; Sitzungen laden und Vorschau', async () => {
    const { rt } = setup([{ tools: [{ name: 'Write', arguments: { path: 'neu.md', content: '# Neu' } }] }, 'Gut, dann nicht.'], () => 'deny');
    await rt.init({ config, settings: { defaultMode: 'ask', outputStyle: 'kurz', modelId: '', personalInstructions: 'Immer duzen.', personalSkills: [], personalCommands: [], personalAgents: [], personalStyles: [], userRules: {}, thinking: 'auto', planModelId: '', knowledgeBases: [], assistants: [] }, pyodideURL: '', pdfWorkerSrc: '' });
    await rt.mountFolder({ id: 'f1', name: 'Ordner', kind: 'upload', files: upload({ 'liesmich.md': '# Hallo\n\nText' }) });
    const sys = await rt.current.buildSystemPrompt();
    expect(sys).toContain('Firma Beispiel GmbH');
    expect(sys).toContain('Immer duzen.');
    expect(sys).toContain('Antworte so kurz wie möglich');

    await rt.send('Leg neu.md an');
    expect(await rt.mount.stat('neu.md')).toBeNull();
    const id = rt.current.state.id;

    const fresh = await rt.newSession();
    expect(fresh.state.messages).toEqual([]);
    const loaded = await rt.loadSession(id);
    expect(loaded.state.messages.length).toBeGreaterThan(2);
    expect(loaded.folders).toEqual([{ id: 'f1', name: 'Ordner', kind: 'upload' }]);

    expect(await rt.preview('liesmich.md')).toMatchObject({ kind: 'markdown', text: '# Hallo\n\nText' });
    expect(await rt.preview('fehlt.txt')).toEqual({ kind: 'missing', path: 'fehlt.txt' });
    expect((await rt.extractText('liesmich.md')).text).toContain('Hallo');

    await rt.deleteSession(id);
    expect(await rt.listSessions()).toEqual([]);
  });

  it('zeigt Textänderungen von Office-Dateien im Änderungsreiter und lädt weitere PDF-Seiten', async () => {
    const docs = createDocumentService();
    const rendered: number[][] = [];
    const customDocs = {
      ...docs,
      renderPdfPages: async (_bytes: Uint8Array, pages: number[]) => {
        rendered.push(pages);
        return pages.map((page) => ({ page, dataUrl: `data:image/png;base64,${page}` }));
      },
    };
    const docx1 = await docs.create({ format: 'docx', markdown: 'Preis alt: 100 €' });
    const docx2 = await docs.create({ format: 'docx', markdown: 'Preis neu: 120 €' });
    const pdf = await docs.create({ format: 'pdf', markdown: 'Seite 1' });
    const events: WorkerEvent[] = [];
    const stores = new Map<string, MemoryCheckpointStore>();
    const rt = new AgentRuntime({
      gateway: { track: async () => undefined } as unknown as GatewayClient,
      sessions: new SessionStore(new MemoryKV()),
      textCacheKV: new MemoryKV(),
      vectorsKV: new MemoryKV(),
      checkpoints: (id) => stores.get(id) ?? stores.set(id, new MemoryCheckpointStore()).get(id)!,
      memory: new InMemoryMemoryStore(),
      documents: customDocs,
      modelFactory: () => new ScriptedModel([]),
      host: { requestPermission: async () => ({ decision: 'allow' }), askUser: async () => [], approvePlan: async () => ({ approved: true }) },
      emit: (e) => events.push(e),
    });
    await rt.init({ config, settings: { defaultMode: 'auto', outputStyle: 'standard', modelId: '', personalInstructions: '', personalSkills: [], personalCommands: [], personalAgents: [], personalStyles: [], userRules: {}, thinking: 'auto', planModelId: '', knowledgeBases: [], assistants: [] }, pyodideURL: '', pdfWorkerSrc: '' });
    await rt.mountFolder({
      id: 'f1',
      name: 'Büro',
      kind: 'upload',
      files: [
        { path: 'angebot.docx', data: docx1.slice().buffer as ArrayBuffer, mtime: 0 },
        { path: 'bericht.pdf', data: pdf.slice().buffer as ArrayBuffer, mtime: 0 },
      ],
    });
    await rt.current.workspace.write('angebot.docx', docx2);
    const changes = await rt.sessionChanges(true);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ path: 'angebot.docx', change: 'modified', binary: false });
    expect(changes[0]!.before).toContain('Preis alt: 100 €');
    expect(changes[0]!.after).toContain('Preis neu: 120 €');

    const more = await rt.previewPdfPages('bericht.pdf', 6, 20);
    expect(rendered).toEqual([[6, 7, 8, 9, 10, 11, 12, 13, 14, 15]]);
    expect(more).toHaveLength(10);
    expect(more[0]!.page).toBe(6);
    expect(more.at(-1)!.page).toBe(15);
  });
});

describe('Gesprächsdarstellung', () => {
  it('baut Elemente aus Ereignissen: Nutzer, Text, gebündelte Werkzeuge, Streaming', async () => {
    const { rt, events } = setup([
      { text: 'Ich sehe nach.', tools: [{ name: 'Read', arguments: { path: 'a.txt' } }, { name: 'Read', arguments: { path: 'b.txt' } }] },
      'Beide gelesen.',
    ]);
    await rt.init({ config, settings: { defaultMode: 'auto', outputStyle: 'standard', modelId: '', personalInstructions: '', personalSkills: [], personalCommands: [], personalAgents: [], personalStyles: [], userRules: {}, thinking: 'auto', planModelId: '', knowledgeBases: [], assistants: [] }, pyodideURL: '', pdfWorkerSrc: '' });
    await rt.mountFolder({ id: 'f', name: 'O', kind: 'upload', files: upload({ 'a.txt': 'A', 'b.txt': 'B' }) });
    const start = sessionFromSnapshot(rt.snapshot());
    events.length = 0;
    await rt.send('Lies beide Dateien');

    // Oberfläche: nur aus den Agent-Ereignissen nachbauen
    let session = start;
    let live = { ...IDLE, running: true };
    for (const e of events) if (e.type === 'agent') ({ session, live } = reduceAgentEvent(session, live, e.event as AgentEvent));
    const items = buildConversation(session, live);
    expect(items.map((i) => i.kind)).toEqual(['user', 'assistant', 'tools', 'assistant']);
    const tools = items[2]!;
    expect(tools.kind === 'tools' && tools.entries.length).toBe(2);
    if (tools.kind === 'tools') {
      const rows = bundleReads(tools.entries);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.kind).toBe('reads');
    }
    expect(session.turns).toHaveLength(1);
    expect(live.running).toBe(false);

    // Streaming erscheint als eigenes Element am Ende
    const streaming = reduceAgentEvent(session, { ...IDLE, running: true }, { type: 'text', delta: 'Moment …' });
    expect(buildConversation(streaming.session, streaming.live).at(-1)).toMatchObject({ kind: 'assistant', streaming: true, text: 'Moment …' });
  });

  it('Werkzeugzeilen in Klartext', () => {
    const d = describeTool({ id: '1', call: { id: '1', name: 'Grep', label: 'Suchen', title: '', input: { pattern: 'Kündigungsfrist' }, kind: 'read' }, result: { ok: true, content: '', durationMs: 5, display: { type: 'files', paths: ['a', 'b', 'c'] } } });
    expect(d).toEqual({ icon: 'search', verb: 'Sucht nach', object: 'Kündigungsfrist', suffix: 'in 3 Dateien gefunden' });
    expect(describeTool({ id: '2', call: { id: '2', name: 'Edit', label: '', title: '', input: { path: 'Berichte/bericht.md' }, kind: 'write' } })).toMatchObject({ verb: 'Ändert', object: 'bericht.md' });
    expect(describeTool({ id: '3', call: { id: '3', name: 'Delete', label: '', title: '', input: { paths: ['x', 'y'] }, kind: 'destructive' } })).toMatchObject({ object: '2 Einträge', suffix: 'in den Papierkorb' });
  });

  it('Diff im Stil „Änderungen nachverfolgen“', () => {
    const before = Array.from({ length: 30 }, (_, i) => `Zeile ${i + 1}`).join('\n') + '\n';
    const after = before.replace('Zeile 15', 'Zeile fünfzehn');
    const d = computeDiff(before, after);
    expect(d.identical).toBe(false);
    const change = d.blocks.find((b) => b.kind === 'change');
    expect(change?.kind === 'change' && change.segments.filter((s) => s.type !== 'same').map((s) => `${s.type}:${s.text}`)).toEqual(['del:15', 'ins:fünfzehn']);
    expect(d.blocks.filter((b) => b.kind === 'collapsed').map((b) => b.kind === 'collapsed' && b.count)).toEqual([12, 13]);
    expect(computeDiff('gleich', 'gleich').identical).toBe(true);
  });
});
