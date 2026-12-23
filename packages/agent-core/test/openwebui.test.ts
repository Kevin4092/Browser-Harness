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

describe('Festgefahrene Modelle', () => {
  it('sperrt ein Werkzeug, das immer mit derselben Meldung scheitert, bis zur nächsten Nachricht', async () => {
    let runs = 0;
    const broken = { ...tools().find((t) => t.name === 'Read')!, name: 'Kaputt', kind: 'read' as const, isReadOnly: true, description: '', inputSchema: { type: 'object', properties: {} }, validate: undefined, title: () => 'x', paths: undefined, permission: undefined, run: async () => (runs++, { content: `Fehler in Zeile ${runs}: gibt es nicht`, isError: true }) };
    const again = (n: number) => ({ tools: [{ name: 'Kaputt', arguments: { path: `versuch ${n}` } }] });
    const model = new ScriptedModel([...Array.from({ length: 9 }, (_, i) => again(i)), 'ging nicht', again(99), 'Ende']);
    const agent = new Agent({ model, profile, fs: new MemoryFs('P'), tools: [broken as never], host: autoHost });
    await agent.send('los');
    expect(runs).toBe(6);
    const results = agent.state.messages.filter((m) => m.role === 'tool').map((m) => String(m.content));
    expect(results[1]).not.toContain('Hinweis');
    expect(results[2]).toContain('Dieselbe Meldung kam jetzt 3-mal');
    expect(results[8]).toContain('gesperrt');
    await agent.send('noch einmal');
    expect(runs).toBe(7);
  });

  it('bremst auch Aufrufe, die gelingen, aber immer dasselbe liefern', async () => {
    let runs = 0;
    const same = { ...tools().find((t) => t.name === 'Read')!, name: 'Gleich', kind: 'read' as const, isReadOnly: true, description: '', inputSchema: { type: 'object', properties: {} }, validate: undefined, title: () => 'x', paths: undefined, permission: undefined, run: async () => (runs++, { content: 'Eine Seite, auf der das Gesuchte leider nicht zu finden ist.' }) };
    const model = new ScriptedModel([...Array.from({ length: 13 }, (_, i) => ({ tools: [{ name: 'Gleich', arguments: { path: `versuch ${i}` } }] })), 'nicht gefunden']);
    const agent = new Agent({ model, profile, fs: new MemoryFs('P'), tools: [same as never], host: autoHost });
    await agent.send('los');
    const results = agent.state.messages.filter((m) => m.role === 'tool').map((m) => String(m.content));
    expect(results[1]).not.toContain('Hinweis');
    expect(results[2]).toContain('zum 3. Mal unverändert');
    expect(results[5]).toContain('Nicht noch einmal');
    expect(results.at(-1)).toContain('gesperrt');
    expect(runs).toBeLessThan(13);
  });

  it('bremst schreibende Werkzeuge, die nichts bewirken, und lässt das Modell nachdenken', async () => {
    let runs = 0;
    const make = (r: () => object) => ({ ...tools().find((t) => t.name === 'Read')!, name: 'Skript', kind: 'write' as const, description: '', parameters: { type: 'object', properties: {} }, validate: undefined, preview: undefined, title: () => 'x', paths: undefined, run: async () => (runs++, r()) });
    const run = async (tool: object, args: (n: number) => Record<string, unknown>, calls: number) => {
      const thinking: unknown[] = [];
      runs = 0;
      const model = new ScriptedModel([...Array.from({ length: calls }, (_, i) => ({ tools: [{ name: 'Skript', arguments: args(i) }] })), 'Ende']);
      const spy = { chat: (r: never, cb: never) => (thinking.push((r as { thinking?: unknown }).thinking), model.chat(r, cb)) };
      const agent = new Agent({ model: spy as never, profile, fs: new MemoryFs('P'), tools: [tool as never], host: autoHost, mode: 'auto' } as never);
      agent.setMode?.('auto' as never);
      await agent.send('los');
      return { thinking, results: agent.state.messages.filter((m) => m.role === 'tool').map((m) => String(m.content)) };
    };
    // Immer neue Skripte, die nichts ändern
    const idle = await run(make(() => ({ content: 'ok', unchanged: true })), (i) => ({ code: `versuch ${i}` }), 14);
    expect(idle.results[1]).toBe('ok');
    expect(idle.results[2]).toContain('zum 3. Mal unverändert');
    expect(idle.results[5]).toContain('Nicht noch einmal');
    expect(idle.results.at(-1)).toContain('gesperrt');
    expect(idle.thinking[2]).not.toBe(true);
    expect(idle.thinking[3]).toBe(true);
    // Verschiedene Änderungen mit derselben Meldung sind normale Arbeit
    const busy = await run(make(() => ({ content: 'gespeichert' })), (i) => ({ code: `zeile ${i}` }), 14);
    expect(busy.results.every((r) => r === 'gespeichert')).toBe(true);
    expect(runs).toBe(14);
    // Dieselbe Änderung immer wieder, nur mit anderem Anzeigetext, dagegen nicht
    const again = await run(make(() => ({ content: 'gespeichert' })), (i) => ({ code: 'gleich', description: `Versuch ${i}` }), 7);
    expect(again.results[2]).toContain('zum 3. Mal unverändert');
    expect(again.results[5]).toContain('gespeichert');
    expect(again.results[5]).toContain('Nicht noch einmal');
  });

  it('fragt ohne Denkprozess nach, wenn das Modell nur gedacht hat, bis die Länge aufgebraucht war', async () => {
    const thinking: unknown[] = [];
    const cut = { message: { role: 'assistant' as const, content: null }, finishReason: 'length' as const };
    const script = [cut, { message: { role: 'assistant' as const, content: 'Hier ist die Antwort.' }, finishReason: 'stop' as const }, cut, cut];
    const model = { chat: async (r: { thinking?: unknown }) => (thinking.push(r.thinking), script.shift()!) };
    const agent = new Agent({ model: model as never, profile, fs: new MemoryFs('P'), tools: tools(), host: autoHost });
    await agent.send('Frage');
    expect(texts(agent)).toEqual(['Hier ist die Antwort.']);
    expect(thinking[1]).toBe(false);
    expect(thinking[0]).not.toBe(false);
    await agent.send('Frage 2');
    expect(texts(agent).at(-1)).toContain('Längenbegrenzung');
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
