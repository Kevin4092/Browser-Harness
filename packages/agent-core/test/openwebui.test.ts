import { describe, expect, it } from 'vitest';
import { MemoryFs } from '@bh/fs';
import { ScriptedModel, profileFor, type GatewayClient } from '@bh/model-client';
import { createDefaultTools } from '@bh/tools';
import { Agent, autoHost, parseCitations, sourcesForTurn } from '../src/index.js';

const profile = profileFor('testmodell');
const tools = () => createDefaultTools({ webSearch: false, webFetch: false, knowledge: false, semanticSearch: false });
const texts = (a: Agent) => a.state.messages.filter((m) => m.role === 'assistant' && typeof m.content === 'string').map((m) => m.content);

describe('Antwort neu erzeugen und Nachricht bearbeiten', () => {
  it('erzeugt neu, bearbeitet und wechselt zwischen Versionen', async () => {
    const model = new ScriptedModel(['Antwort A', 'Antwort B', 'Zweite Frage beantwortet', 'Antwort C auf bearbeitete Frage']);
    const agent = new Agent({ model, profile, fs: new MemoryFs('P'), tools: tools(), host: autoHost });
    await agent.send('Frage 1');
    await agent.regenerate();
    expect(texts(agent)).toEqual(['Antwort B']);
    expect(agent.versionInfo()).toEqual([{ turn: 0, current: 2, total: 2 }]);
    await agent.send('Frage 2');
    await agent.editAndResend(0, 'Frage 1 (bearbeitet)');
    expect(agent.state.messages.map((m) => m.content)).toEqual(['Frage 1 (bearbeitet)', 'Antwort C auf bearbeitete Frage']);
    expect(agent.versionInfo()).toEqual([{ turn: 0, current: 3, total: 3 }]);
    // zurück zu Version 2: inklusive der späteren Frage 2
    agent.switchVersion(0, 2);
    expect(agent.state.messages.map((m) => m.content)).toEqual(['Frage 1', 'Antwort B', 'Frage 2', 'Zweite Frage beantwortet']);
    agent.switchVersion(0, 1);
    expect(texts(agent)).toEqual(['Antwort A']);
    agent.switchVersion(0, 3);
    expect(texts(agent)).toEqual(['Antwort C auf bearbeitete Frage']);
    expect(agent.versionInfo()[0]).toEqual({ turn: 0, current: 3, total: 3 });
  });

  it('nimmt beim Neuerzeugen auf Wunsch die Dateiänderungen zurück', async () => {
    const fs = new MemoryFs('P', { 'a.txt': 'alt' });
    const model = new ScriptedModel([
      { tools: [{ name: 'Read', arguments: { path: 'a.txt' } }] },
      { tools: [{ name: 'Write', arguments: { path: 'a.txt', content: 'neu 1' } }] },
      'fertig 1',
      'nur Text diesmal',
    ]);
    const agent = new Agent({ model, profile, fs, tools: tools(), host: autoHost });
    await agent.send('ändere a.txt');
    expect(await fs.readText('a.txt')).toBe('neu 1');
    await agent.regenerate(0, { revertFiles: true });
    expect(await fs.readText('a.txt')).toBe('alt');
    expect(texts(agent)).toEqual(['nur Text diesmal']);
  });
});

describe('Quellenangaben', () => {
  it('ermittelt benutzte Quellen aus den Werkzeugaufrufen und liest Zitate aus dem Text', async () => {
    const fs = new MemoryFs('P', { 'Verträge/rahmen.txt': 'Kündigungsfrist 3 Monate', 'b.txt': 'Kündigungsfrist 6 Wochen' });
    const model = new ScriptedModel([
      { tools: [{ name: 'Grep', arguments: { pattern: 'Kündigungsfrist', output_mode: 'content' } }, { name: 'Read', arguments: { path: 'Verträge/rahmen.txt', offset: 1 } }] },
      'Laut [[Verträge/rahmen.txt#Zeile 1]] gilt eine Frist von 3 Monaten.',
    ]);
    const agent = new Agent({ model, profile, fs, tools: tools(), host: autoHost });
    await agent.send('Welche Fristen gibt es?');
    expect(String(model.calls[0]!.messages[0]!.content)).toContain('# Quellen');
    const src = sourcesForTurn(agent.state, 0).map((s) => s.label).sort();
    expect(src).toEqual(['b.txt', 'rahmen.txt', 'rahmen.txt · ab Zeile 1']);
    const cites = parseCitations(String(agent.state.messages.at(-1)!.content));
    expect(cites[0]!.source).toEqual({ kind: 'file', ref: 'Verträge/rahmen.txt', label: 'rahmen.txt · Zeile 1', locator: 'Zeile 1' });
    expect(parseCitations('siehe [[wissen:kb1/e2]] und [[https://example.com/a]]').map((c) => c.source.kind)).toEqual(['knowledge', 'web']);
  });
});

describe('Assistenten', () => {
  it('eigener Systemprompt, verknüpftes Wissen und Werkzeugauswahl', async () => {
    const model = new ScriptedModel(['ok']);
    const agent = new Agent({
      model, profile, fs: new MemoryFs('P'), tools: tools(), host: autoHost,
      context: { assistant: { name: 'Vertragsprüfer', systemPrompt: 'Du prüfst Verträge streng.', knowledgeBases: [{ id: 'kb1', name: 'Vertragswissen' }], tools: ['Read', 'Grep'] } },
    });
    await agent.send('Hallo');
    const sys = String(model.calls[0]!.messages[0]!.content);
    expect(sys).toContain('# Assistent: Vertragsprüfer');
    expect(sys).toContain('Vertragswissen (kb1)');
    expect(model.calls[0]!.tools!.map((t) => t.function.name).sort()).toEqual(['Ask', 'Grep', 'Read', 'Todo']);
  });
});

describe('Bildgenerierung', () => {
  it('speichert das Bild im Ordner ohne vorhandene Dateien zu überschreiben', async () => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const gateway = { async generateImage() { return { data: png, mimeType: 'image/png', revisedPrompt: 'a blue square' }; } } as unknown as GatewayClient;
    const fs = new MemoryFs('P', { 'bild.png': 'alt' });
    const model = new ScriptedModel([{ tools: [{ name: 'GenerateImage', arguments: { prompt: 'blaues Quadrat' } }] }, 'fertig']);
    const agent = new Agent({ model, profile, fs, tools: createDefaultTools({ images: true }), host: autoHost, services: { gateway } });
    await agent.send('mal was');
    expect(String(agent.state.messages.find((m) => m.role === 'tool')!.content)).toContain('bild-2.png');
    expect((await fs.readFile('bild-2.png'))[1]).toBe(0x50); // "P" aus PNG-Signatur
    expect(await fs.readText('bild.png')).toBe('alt');
  });
});
