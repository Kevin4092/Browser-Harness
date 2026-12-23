import { describe, expect, it } from 'vitest';
import { MemoryFs } from '@bh/fs';
import { ScriptedModel, profileFor, type GatewayClient } from '@bh/model-client';
import { Agent, autoHost, type Services } from '@bh/agent-core';
import { createDocumentService } from '@bh/documents';
import { createDefaultTools } from '../src/index.js';

const profile = profileFor('testmodell');

async function run(fs: MemoryFs, steps: ConstructorParameters<typeof ScriptedModel>[0], services: Services = {}) {
  const model = new ScriptedModel(steps);
  const agent = new Agent({ model, profile, fs, tools: createDefaultTools(), host: autoHost, services: { documents: createDocumentService(), ...services } });
  await agent.send('los');
  return { model, results: agent.state.messages.filter((m) => m.role === 'tool').map((m) => String(m.content)) };
}

const nb = {
  nbformat: 4,
  nbformat_minor: 5,
  metadata: {},
  cells: [
    { cell_type: 'markdown', id: 'a1', source: ['# Auswertung\n'], metadata: {} },
    { cell_type: 'code', id: 'b2', source: ['x = 1 + 1\n', 'print(x)'], metadata: {}, outputs: [{ output_type: 'stream', name: 'stdout', text: ['2\n'] }], execution_count: 1 },
  ],
};

describe('Aufgabenliste', () => {
  it('versteht einen einzelnen Punkt als Änderung an der Liste', async () => {
    const todo = (args: Record<string, unknown>) => ({ tools: [{ name: 'Todo', arguments: args }] });
    const { results } = await run(new MemoryFs('P', {}), [
      todo({ todos: [{ content: 'Suchen', status: 'in_progress', activeForm: 'Suche' }, { content: 'Schreiben', status: 'pending' }] }),
      todo({ content: 'Suchen auf der Seite', status: 'completed', activeForm: 'Suche' }),
      todo({ content: 'Prüfen', status: 'pending' }),
      todo({ content: 'Prüfen' }),
      { text: 'fertig' },
    ]);
    expect(results.slice(0, 3).map((r) => /\d+\/\d+/.exec(r)?.[0])).toEqual(['0/2', '1/2', '1/3']);
    expect(results[3]).toContain('todos');
  });
});

describe('Notebooks', () => {
  it('liest Zellen mit Ausgaben und bearbeitet sie', async () => {
    const fs = new MemoryFs('P', { 'analyse.ipynb': JSON.stringify(nb) });
    const { results } = await run(fs, [
      { tools: [{ name: 'Read', arguments: { path: 'analyse.ipynb' } }] },
      { tools: [{ name: 'NotebookEdit', arguments: { path: 'analyse.ipynb', cell_number: 2, new_source: 'x = 2 * 21\nprint(x)' } }] },
      { tools: [{ name: 'NotebookEdit', arguments: { path: 'analyse.ipynb', cell_number: 2, new_source: 'Fazit: passt.', cell_type: 'markdown', edit_mode: 'insert' } }] },
    ]);
    expect(results[0]).toContain('Zelle 2 (code');
    expect(results[0]).toContain('[Ausgabe stdout]\n2');
    const saved = JSON.parse(await fs.readText('analyse.ipynb'));
    expect(saved.cells.length).toBe(3);
    expect(saved.cells[1].source.join('')).toBe('x = 2 * 21\nprint(x)');
    expect(saved.cells[1].outputs).toEqual([]);
    expect(saved.cells[2].cell_type).toBe('markdown');
  });
});

describe('Grep type', () => {
  it('filtert nach Dateiart', async () => {
    const docs = createDocumentService();
    const fs = new MemoryFs('P', { 'notiz.txt': 'Skonto 2 %', 'daten.csv': 'Skonto;3' });
    fs.writeSync('vertrag.docx', await docs.create({ format: 'docx', markdown: 'Skonto 2 % bei Zahlung in 10 Tagen' }));
    const { results } = await run(fs, [
      { tools: [{ name: 'Grep', arguments: { pattern: 'Skonto', type: 'word' } }] },
      { tools: [{ name: 'Grep', arguments: { pattern: 'Skonto', type: 'excel' } }] },
    ]);
    expect(results[0]).toBe('1 Datei mit Treffern:\nvertrag.docx');
    expect(results[1]).toBe('1 Datei mit Treffern:\ndaten.csv');
  });
});

describe('Web', () => {
  const gateway = {
    async webSearch() {
      return { results: [
        { title: 'A', url: 'https://www.bundesfinanzministerium.de/x', snippet: 'a' },
        { title: 'B', url: 'https://spam.example/y', snippet: 'b' },
      ] };
    },
    async webFetch(url: string) {
      return { url, title: 'Fristen', markdown: 'Die Frist beträgt 14 Tage. '.repeat(50), contentType: 'text/html', truncated: false };
    },
  } as unknown as GatewayClient;

  it('Domänenfilter und WebFetch mit Frage über das Modell', async () => {
    const { results, model } = await run(new MemoryFs('P'), [
      { tools: [{ name: 'WebSearch', arguments: { query: 'Frist', allowed_domains: ['bundesfinanzministerium.de'] } }] },
      { tools: [{ name: 'WebFetch', arguments: { url: 'https://www.bundesfinanzministerium.de/x', prompt: 'Wie lang ist die Frist?' } }] },
      'Die Frist beträgt 14 Tage.',
      'fertig',
    ], { gateway });
    expect(results[0]).toContain('bundesfinanzministerium');
    expect(results[0]).not.toContain('spam.example');
    expect(results[1]).toBe('Quelle: https://www.bundesfinanzministerium.de/x (Fristen)\n\nDie Frist beträgt 14 Tage.');
    // Auswertung lief als eigener, kurzer Modellaufruf ohne Werkzeuge
    expect(model.calls[2]!.tools).toBeUndefined();
    expect(String(model.calls[2]!.messages[1]!.content)).toContain('Wie lang ist die Frist?');
  });
});
