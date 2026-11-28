import { InMemoryMemoryStore, MemoryCheckpointStore, newSessionState } from '@bh/agent-core';
import { type GatewayClient, type GatewayConfig, profileFor, ScriptedModel, type ScriptStep } from '@bh/model-client';
import { describe, expect, it } from 'vitest';
import type { RuntimeSettings } from '../src/agent/protocol';
import { AgentRuntime } from '../src/agent/runtime';
import { MemoryKV } from '../src/agent/stores/kv';
import { SessionStore } from '../src/agent/stores/sessions';
import { buildConversation, IDLE, sessionFromSnapshot, versionInfo } from '../src/state/conversation';
import { numberSources } from '../src/state/sources';
import { formatAttachments } from '../src/state/features/attachment-format';
import { cleanForSpeech } from '../src/ui/speech';
import { normalizeMath, splitSpecialBlocks } from '../src/ui/Markdown';

const config: GatewayConfig = {
  user: { id: 'u1', name: 'Anna', roles: [] },
  models: [{ id: 'testmodell', label: 'Testmodell', profile: profileFor('testmodell') }],
  defaultModel: 'testmodell',
  instructions: {},
  policies: [],
  skills: [],
  mcpServers: [],
  features: { webSearch: false, webFetch: false, ocr: false, embeddings: false, convert: false, mcp: false, knowledge: false },
};
const settings = (p: Partial<RuntimeSettings> = {}): RuntimeSettings => ({
  defaultMode: 'auto', outputStyle: 'standard', modelId: '', planModelId: '', thinking: 'auto', personalInstructions: '', personalSkills: [],
  personalCommands: [], personalAgents: [], personalStyles: [], userRules: {}, knowledgeBases: [], assistants: [], ...p,
});
const upload = (files: Record<string, string>) => Object.entries(files).map(([path, text]) => ({ path, data: new TextEncoder().encode(text).buffer as ArrayBuffer, mtime: 0 }));

function setup(steps: ScriptStep[], p: Partial<RuntimeSettings> = {}) {
  const model = new ScriptedModel(steps);
  const sessions = new SessionStore(new MemoryKV());
  const memory = new InMemoryMemoryStore();
  const rt = new AgentRuntime({
    gateway: { track: async () => undefined } as unknown as GatewayClient,
    sessions,
    textCacheKV: new MemoryKV(),
    vectorsKV: new MemoryKV(),
    checkpoints: () => new MemoryCheckpointStore(),
    memory,
    modelFactory: () => model,
    host: { async requestPermission() { return { decision: 'allow' }; }, async askUser(q) { return q.map(() => ['ok']); }, async approvePlan() { return { approved: true }; } },
    emit: () => undefined,
  });
  return { rt, model, sessions, init: () => rt.init({ config, settings: settings(p), pyodideURL: '', pdfWorkerSrc: '' }) };
}

describe('Versionen', () => {
  it('neu erzeugen mit Dateien zurücknehmen, bearbeiten und Version wechseln', async () => {
    const { rt, init } = setup([
      { tools: [{ name: 'Write', arguments: { path: 'neu.txt', content: 'eins' } }] },
      'Antwort A',
      { tools: [{ name: 'Write', arguments: { path: 'neu.txt', content: 'zwei' } }] },
      'Antwort B',
      'Antwort C',
    ]);
    await init();
    await rt.mountFolder({ id: 'f', name: 'O', kind: 'upload', files: upload({ 'a.txt': 'alt' }) });
    await rt.send('schreib a');
    expect(await rt.mount.readText('neu.txt')).toBe('eins');

    await rt.regenerate(0, true);
    expect(await rt.mount.readText('neu.txt')).toBe('zwei');
    let view = sessionFromSnapshot(rt.snapshot());
    expect(versionInfo(view).get(0)).toEqual({ current: 2, total: 2 });
    let conv = buildConversation(view, IDLE);
    expect(conv.find((c) => c.kind === 'user')).toMatchObject({ version: { current: 2, total: 2 } });
    expect(conv.filter((c) => c.kind === 'assistant' && c.lastOfTurn).map((c) => c.kind === 'assistant' && c.text)).toEqual(['Antwort B']);

    rt.switchVersion(0, 1);
    view = sessionFromSnapshot(rt.snapshot());
    expect(buildConversation(view, IDLE).some((c) => c.kind === 'assistant' && c.text === 'Antwort A')).toBe(true);
    expect(await rt.mount.readText('neu.txt')).toBe('zwei'); // Dateien bleiben

    await rt.editAndResend(0, 'nur eine Frage', false);
    view = sessionFromSnapshot(rt.snapshot());
    expect(versionInfo(view).get(0)).toEqual({ current: 3, total: 3 });
    conv = buildConversation(view, IDLE);
    expect(conv[0]).toMatchObject({ kind: 'user', text: 'nur eine Frage' });

    // Versionen werden gespeichert
    const saved = await rt.listSessions();
    expect(saved).toHaveLength(1);
  });
});

describe('Temporärer Chat und Assistent', () => {
  it('temporär: nichts gespeichert, kein Gedächtnis-Werkzeug', async () => {
    const { rt, init, model } = setup(['Hallo']);
    await init();
    await rt.newSession(undefined, true);
    await rt.send('geheim');
    expect(await rt.listSessions()).toEqual([]);
    expect(model.calls[0]!.tools!.map((t) => t.function.name)).not.toContain('Memory');
    expect(rt.snapshot().temporary).toBe(true);
    await rt.newSession();
    expect(rt.snapshot().temporary).toBeUndefined();
  });

  it('Assistent setzt Systemprompt, Werkzeuge und Ausgabestil', async () => {
    const { rt, init, model } = setup(['ok'], {
      assistants: [{ id: 'a1', name: 'Vertragsprüfer', description: '', systemPrompt: 'Du prüfst Verträge streng.', tools: ['Read', 'Grep'], outputStyle: 'kurz', source: 'personal' }],
    });
    await init();
    rt.setAssistant('a1');
    await rt.send('prüf das');
    const sys = String(model.calls[0]!.messages[0]!.content);
    expect(sys).toContain('Du prüfst Verträge streng.');
    expect(sys).toContain('Antworte so kurz wie möglich');
    const tools = model.calls[0]!.tools!.map((t) => t.function.name);
    expect(tools).toContain('Read');
    expect(tools).not.toContain('Write');
    expect(rt.current.state.assistantId).toBe('a1');
  });
});

describe('Sitzungen organisieren', () => {
  it('anheften, archivieren, Ordner, Volltextsuche', async () => {
    const store = new SessionStore(new MemoryKV());
    const mk = (title: string, text: string, answer: string) => {
      const s = newSessionState('m');
      s.title = title;
      s.messages.push({ role: 'user', content: text }, { role: 'assistant', content: answer });
      return s;
    };
    const a = mk('Angebot', 'Schreib ein Angebot', 'Die Kündigungsfrist beträgt drei Monate.');
    const b = mk('Urlaub', 'Plane den Urlaub', 'Gern.');
    await store.save({ state: a, tools: {}, folders: [] });
    await store.save({ state: b, tools: {}, folders: [] });
    let list = await store.updateMeta(a.id, { pinned: true });
    expect(list.find((m) => m.id === a.id)!.pinned).toBe(true);
    const folders = await store.saveFolder({ name: 'Vertrieb' });
    list = await store.updateMeta(b.id, { folderId: folders[0]!.id, archived: true });
    expect(list.find((m) => m.id === b.id)).toMatchObject({ folderId: folders[0]!.id, archived: true });
    // erneutes Speichern behält die Organisation
    a.updated = Date.now();
    list = await store.save({ state: a, tools: {}, folders: [] });
    expect(list.find((m) => m.id === a.id)!.pinned).toBe(true);
    const hits = await store.search('kündigungsfrist');
    expect(hits.map((h) => h.id)).toEqual([a.id]);
    expect(hits[0]!.snippet).toContain('Kündigungsfrist');
    const r = await store.deleteFolder(folders[0]!.id);
    expect(r.folders).toEqual([]);
    expect(r.sessions.find((m) => m.id === b.id)!.folderId).toBeUndefined();
  });
});

describe('Darstellung', () => {
  it('Quellen gemeinsam nummeriert, Zitate ergänzen', () => {
    const s = numberSources([{ kind: 'file', ref: 'Verträge/a.pdf', label: 'a.pdf · Seiten 2', locator: 'Seiten 2' }], 'Siehe [[Verträge/a.pdf#Seite 3]] und [[https://example.org/x]].');
    expect(s.map((x) => x.ref)).toEqual(['Verträge/a.pdf', 'https://example.org/x']);
  });

  it('Formeln, Sonderblöcke, Vorlesetext', () => {
    expect(normalizeMath('a \\(x^2\\) b `\\(nicht\\)`')).toBe('a $x^2$ b `\\(nicht\\)`');
    expect(normalizeMath('\\[a+b\\]')).toContain('$$\na+b\n$$');
    const seg = splitSpecialBlocks('Text\n```mermaid\ngraph LR\nA-->B\n```\nmehr\n```html\n<b>x</b>\n```\n```js\nx\n```');
    expect(seg.map((x) => x.kind)).toEqual(['md', 'mermaid', 'md', 'html', 'md']);
    expect(cleanForSpeech('# Titel\n**fett** und `code` [[a.txt]]\n```py\nx\n```')).toBe('Titel fett und code (Codeblock ausgelassen)');
  });
});

describe('Anhänge beim Bearbeiten', () => {
  it('editAndResend nimmt die Anhang-Blöcke der alten Fassung mit', async () => {
    const { rt, init, model } = setup(['Antwort A', 'Antwort B']);
    await init();
    const content = formatAttachments('Fass zusammen.', [{ name: 'Angebot.pdf', kind: 'pdf', text: 'Preis 100', truncated: false }]);
    await rt.send(content, { display: 'Fass zusammen.' });
    let conv = buildConversation(sessionFromSnapshot(rt.snapshot()), IDLE);
    expect(conv[0]).toMatchObject({ kind: 'user', text: 'Fass zusammen.', attachments: [{ name: 'Angebot.pdf', kind: 'pdf' }] });

    await rt.editAndResend(0, 'Nur den Preis, bitte.', false);
    const last = model.calls.at(-1)!.messages.filter((m) => m.role === 'user').at(-1)!;
    expect(String(last.content)).toContain('<anhang name="Angebot.pdf"');
    expect(String(last.content).startsWith('Nur den Preis, bitte.')).toBe(true);
    conv = buildConversation(sessionFromSnapshot(rt.snapshot()), IDLE);
    expect(conv[0]).toMatchObject({ kind: 'user', text: 'Nur den Preis, bitte.', attachments: [{ name: 'Angebot.pdf', kind: 'pdf' }] });
  });
});
