import { InMemoryMemoryStore, MemoryCheckpointStore } from '@bh/agent-core';
import { createDocumentService } from '@bh/documents';
import { type GatewayClient, type GatewayConfig, profileFor, ScriptedModel } from '@bh/model-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkerEvent } from '../src/agent/protocol';
import { AgentRuntime } from '../src/agent/runtime';
import { MemoryKV } from '../src/agent/stores/kv';
import { SessionStore } from '../src/agent/stores/sessions';
import { AppController } from '../src/state/app';
import { newMarks } from '../src/ui/office/marks';
import { colName, selectionLabel } from '../src/ui/office/SheetsView';

const config: GatewayConfig = {
  user: { id: 'u1', name: 'Anna', roles: [] },
  models: [{ id: 'testmodell', label: 'Testmodell', profile: profileFor('testmodell') }],
  defaultModel: 'testmodell',
  instructions: {},
  policies: [],
  skills: [],
  mcpServers: [],
  features: { webSearch: false, webFetch: false, ocr: false, embeddings: false, mcp: false, knowledge: false },
};

describe('Vorschau als Live-Ansicht', () => {
  it('vergleicht mit der Fassung vor dem letzten Zug und zeigt kaputte Dateien nicht als Dokument', async () => {
    const documents = createDocumentService();
    const edit = (value: number) => ({ tools: [{ name: 'OfficeEdit', arguments: { path: 'z.xlsx', cells: [{ cell: 'A2', value }, { cell: 'A3', value: '=A2*2' }] } }] });
    const rt = new AgentRuntime({
      gateway: { track: async () => undefined } as unknown as GatewayClient,
      sessions: new SessionStore(new MemoryKV()),
      textCacheKV: new MemoryKV(),
      vectorsKV: new MemoryKV(),
      checkpoints: () => new MemoryCheckpointStore(),
      memory: new InMemoryMemoryStore(),
      modelFactory: () => new ScriptedModel([{ tools: [{ name: 'Read', arguments: { path: 'z.xlsx' } }] }, edit(5), 'Fertig.', edit(6), 'Fertig.']),
      documents,
      host: { requestPermission: async () => ({ decision: 'allow' }), askUser: async () => [], approvePlan: async () => ({ approved: true, mode: 'auto' }) },
      emit: () => undefined,
    });
    await rt.init({ config, settings: { defaultMode: 'ask', outputStyle: 'standard', modelId: '', planModelId: '', thinking: 'auto', personalInstructions: '', personalSkills: [], personalCommands: [], personalAgents: [], personalStyles: [], userRules: {}, knowledgeBases: [], assistants: [] }, pyodideURL: '', pdfWorkerSrc: '' });
    const file = await documents.create({ format: 'xlsx', sheets: [{ name: 'T', rows: [['Zahl'], [1]] }] });
    const word = await documents.create({ format: 'docx', markdown: 'Hallo' });
    const buf = (b: Uint8Array) => new Uint8Array(b).buffer;
    await rt.mountFolder({ id: 'f', name: 'O', kind: 'upload', files: [{ path: 'z.xlsx', data: buf(file), mtime: 0 }, { path: 'w.docx', data: buf(word), mtime: 0 }, { path: 'kaputt.pptx', data: buf(new Uint8Array([1, 2, 3])), mtime: 0 }] });
    const cells = async () => {
      const p = await rt.preview('z.xlsx');
      if (p.kind !== 'office' || p.view.type !== 'xlsx') throw new Error(p.kind);
      return p.view.sheets[0]!.rows.slice(0, 3).map((r) => [r.cells[0]!.text, !!r.cells[0]!.changed]);
    };
    await rt.send('Setze A2');
    expect(await cells()).toEqual([['Zahl', false], ['5', true], ['10', true]]);
    await rt.send('Noch mal');
    expect(await cells()).toEqual([['Zahl', false], ['6', true], ['12', true]]);

    const w = await rt.preview('w.docx');
    expect(w).toMatchObject({ kind: 'office', view: { type: 'docx' } });
    expect(w.kind === 'office' && w.data?.byteLength).toBe(word.length);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    // Rückfall auf die Textvorschau; deren Fehler zeigt die Oberfläche an
    expect(await rt.preview('kaputt.pptx').then((p) => p.kind, () => 'fehler')).not.toBe('office');
  });
});

describe('Mitlaufen', () => {
  let app: AppController;
  let wide = true;
  const send = (event: object) => (app as unknown as { onWorkerEvent(e: WorkerEvent): void }).onWorkerEvent({ type: 'agent', event } as WorkerEvent);
  const start = (name: string, path: string) => send({ type: 'tool_start', call: { id: `${name}${path}`, name, input: { path }, title: name } });
  const shown = () => app.state.previewPath;
  beforeEach(() => {
    wide = true;
    vi.stubGlobal('matchMedia', () => ({ matches: wide, addEventListener: () => undefined }));
    app = new AppController();
    (app as unknown as { set(p: object): void }).set({ view: 'work' });
    send({ type: 'turn_start', turn: 0 });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('zeigt beim Lesen nur die erste, beim Ändern jede Office-Datei', () => {
    start('Read', 'a.txt');
    expect(shown()).toBeNull();
    start('Read', './a.docx');
    start('Read', 'b.docx');
    expect(shown()).toBe('a.docx');
    start('OfficeEdit', 'b.docx');
    expect(shown()).toBe('b.docx');
    expect(app.state.side).toEqual({ open: true, tab: 'preview' });
  });

  it('bleibt bis zum nächsten Zug zu, wenn man den Bereich schließt', () => {
    start('OfficeEdit', 'a.docx');
    app.setSide({ open: false });
    send({ type: 'turn_start', turn: 1 });
    start('OfficeEdit', 'b.docx');
    expect(app.state.side.open).toBe(false);
    send({ type: 'turn_start', turn: 0 });
    start('OfficeEdit', 'b.docx');
    expect(shown()).toBe('b.docx');
  });

  describe('neue und geänderte Dateien', () => {
    const files = (paths: string[]) => (app as unknown as { onWorkerEvent(e: WorkerEvent): void }).onWorkerEvent({ type: 'files_changed', paths });
    let folder: string[];
    beforeEach(() => {
      vi.useFakeTimers();
      folder = ['alt.xlsx', 'neu.xlsx'];
      vi.spyOn(app as unknown as { call(m: string): Promise<unknown> }, 'call').mockImplementation(async (m) => (m === 'listFiles' ? { paths: folder } : []));
      const s = app as unknown as { set(p: object): void };
      s.set({ fileIndex: ['alt.xlsx'], live: { ...app.state.live, running: true } });
    });
    afterEach(() => vi.useRealTimers());

    it('öffnet eine neue Datei, egal welches Werkzeug sie schreibt und auch wenn man den Reiter gewechselt hat', async () => {
      app.setSide({ tab: 'changes' });
      start('Shell', 'x');
      files(['neu.xlsx']);
      files(['neu.xlsx']);
      await vi.advanceTimersByTimeAsync(400);
      expect(shown()).toBe('neu.xlsx');
      expect(app.state.side.tab).toBe('preview');
    });

    it('holt bei einer vorhandenen Datei niemanden vom gewählten Reiter weg', async () => {
      app.setSide({ tab: 'changes' });
      start('Python', 'x');
      files(['alt.xlsx']);
      await vi.advanceTimersByTimeAsync(400);
      expect(app.state.side.tab).toBe('changes');
    });

    it('lässt einen geschlossenen Bereich zu und zeigt keine Zwischendatei, die schon wieder weg ist', async () => {
      folder = ['alt.xlsx'];
      start('Python', 'x');
      files(['neu.xlsx']);
      await vi.advanceTimersByTimeAsync(400);
      expect(shown()).toBeNull();
      folder = ['alt.xlsx', 'neu.xlsx'];
      app.setSide({ open: false });
      files(['neu.xlsx']);
      await vi.advanceTimersByTimeAsync(400);
      expect(app.state.side.open).toBe(false);
    });
  });

  describe('Sitzungswechsel', () => {
    let calls: string[];
    const snap = () => ({ state: { ...app.state.session, id: 'neu', messages: [], turns: [], todos: [] }, tools: {}, folders: [], running: false });
    beforeEach(() => {
      calls = [];
      const inner = app as unknown as { call(m: string): Promise<unknown>; set(p: object): void };
      vi.spyOn(inner, 'call').mockImplementation(async (m) => (calls.push(m), m.endsWith('Session') ? snap() : []));
      vi.spyOn(app.officeEditors, 'flush').mockImplementation(async (close) => void calls.push(close ? 'schließen' : 'sichern'));
      vi.spyOn(app.serverBrowser, 'closeTabs').mockImplementation(async () => (calls.push('Seiten zu'), 0));
      inner.set({ live: { ...app.state.live, running: false }, config: { ...config, features: { ...config.features, serverBrowser: true } } });
      app.openPreview('a.docx');
    });

    it('sichert offene Dokumente, dann schließen Vorschau und Browser', async () => {
      await app.newSession();
      expect(calls).toEqual(['sichern', 'newSession', 'Seiten zu', 'schließen']);
      expect(app.state).toMatchObject({ previewPath: null, side: { open: true, tab: 'todos' } });
      app.openPreview('a.docx');
      app.setSide({ tab: 'browser' });
      await app.loadSession('andere');
      expect(app.state).toMatchObject({ previewPath: null, side: { open: true, tab: 'todos' } });
    });

    it('bleibt offen, wenn der Wechsel scheitert oder man vor der ersten Nachricht einen Assistenten wählt', async () => {
      await app.newSession({ assistantId: 'x' });
      expect(shown()).toBe('a.docx');
      vi.spyOn(app as unknown as { call(m: string): Promise<unknown> }, 'call').mockRejectedValue(new Error('nein'));
      await app.newSession();
      expect(shown()).toBe('a.docx');
    });
  });

  it('springt auf schmalen Bildschirmen nicht auf', () => {
    wide = false;
    start('OfficeEdit', 'a.docx');
    expect(shown()).toBeNull();
  });
});

it('Bereichsnamen und neue Markierungen', () => {
  expect([0, 25, 26, 701, 702].map(colName)).toEqual(['A', 'Z', 'AA', 'ZZ', 'AAA']);
  expect(selectionLabel({ r1: 5, c1: 3, r2: 2, c2: 1 })).toBe('B2:D5');
  expect(selectionLabel({ r1: 1, c1: 0, r2: 1, c2: 0 })).toBe('A1');
  expect(newMarks(new Set(['a']), ['a', 'b'])).toEqual(['b']);
});
