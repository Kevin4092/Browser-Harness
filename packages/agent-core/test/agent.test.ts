import { describe, expect, it } from 'vitest';
import { MemoryFs } from '@bh/fs';
import { ScriptedModel, profileFor } from '@bh/model-client';
import { createDefaultTools } from '@bh/tools';
import { Agent, autoHost, type AgentEvent, type HostCallbacks, InMemoryMemoryStore, parseSlashCommand, SkillRegistry, staticSkillSource, Workspace } from '../src/index.js';

const profile = profileFor('testmodell');

function setup(files: Record<string, string>, steps: ConstructorParameters<typeof ScriptedModel>[0], host: HostCallbacks = autoHost, mode: 'ask' | 'auto' | 'plan' | 'readonly' = 'auto') {
  const fs = new MemoryFs('Projekt', files);
  const model = new ScriptedModel(steps);
  const events: AgentEvent[] = [];
  const agent = new Agent({ model, profile, fs, tools: createDefaultTools({ webSearch: false, webFetch: false, knowledge: false, semanticSearch: false }), host, onEvent: (e) => events.push(e), memory: new InMemoryMemoryStore() });
  agent.setMode(mode);
  return { fs, model, agent, events };
}

describe('Agent-Schleife', () => {
  it('liest, bearbeitet und antwortet', async () => {
    const { fs, agent, model, events } = setup({ 'notiz.txt': 'Hallo Welt\nZeile 2\n' }, [
      { tools: [{ name: 'Read', arguments: { path: 'notiz.txt' } }] },
      { tools: [{ name: 'Edit', arguments: { path: 'notiz.txt', old_string: 'Welt', new_string: 'Firma' } }] },
      'Erledigt.',
    ]);
    await agent.send('Ersetze Welt durch Firma');
    expect(await fs.readText('notiz.txt')).toBe('Hallo Firma\nZeile 2\n');
    const toolMsgs = agent.state.messages.filter((m) => m.role === 'tool');
    expect(toolMsgs[0]!.content).toContain('1\tHallo Welt');
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'completed' });
    // Systemprompt + Werkzeuge wurden mitgeschickt
    expect(model.calls[0]!.messages[0]!.role).toBe('system');
    expect(model.calls[0]!.tools!.some((t) => t.function.name === 'Edit')).toBe(true);
  });

  it('fragt bei einer leeren Antwort einmal neu an und meldet sich, wenn sie leer bleibt', async () => {
    const once = setup({}, ['', 'Da bin ich.']);
    await once.agent.send('Hallo');
    expect(once.agent.state.messages.at(-1)!.content).toBe('Da bin ich.');
    const twice = setup({}, ['', '', 'zu spät']);
    await twice.agent.send('Hallo');
    expect(twice.model.calls).toHaveLength(2);
    expect(String(twice.agent.state.messages.at(-1)!.content)).toContain('keine Antwort geliefert');
  });

  it('verlangt Lesen vor dem Bearbeiten', async () => {
    const { fs, agent } = setup({ 'a.txt': 'x' }, [{ tools: [{ name: 'Edit', arguments: { path: 'a.txt', old_string: 'x', new_string: 'y' } }] }, 'ok']);
    await agent.send('ändern');
    expect(await fs.readText('a.txt')).toBe('x');
    expect(String(agent.state.messages.find((m) => m.role === 'tool')!.content)).toMatch(/zuerst mit Read/);
  });

  it('fragt im Fragemodus und respektiert Ablehnung', async () => {
    const asked: string[] = [];
    const host: HostCallbacks = {
      ...autoHost,
      async requestPermission(req) {
        asked.push(`${req.toolName}:${req.preview?.type}`);
        return { decision: 'deny', feedback: 'lieber nicht' };
      },
    };
    const { fs, agent } = setup({}, [{ tools: [{ name: 'Write', arguments: { path: 'neu.txt', content: 'x' } }] }, 'ok'], host, 'ask');
    await agent.send('schreib');
    expect(asked).toEqual(['Write:create']);
    expect(await fs.stat('neu.txt')).toBeNull();
    expect(String(agent.state.messages.find((m) => m.role === 'tool')!.content)).toContain('lieber nicht');
  });

  it('"Für diese Sitzung erlauben" fragt danach nicht mehr', async () => {
    let n = 0;
    const host: HostCallbacks = { ...autoHost, async requestPermission() { n++; return { decision: 'allow_session' }; } };
    const { fs, agent } = setup({}, [
      { tools: [{ name: 'Write', arguments: { path: 'a.txt', content: '1' } }] },
      { tools: [{ name: 'Write', arguments: { path: 'b.txt', content: '2' } }] },
      'ok',
    ], host, 'ask');
    await agent.send('zwei Dateien');
    expect(n).toBe(1);
    expect(await fs.readText('b.txt')).toBe('2');
  });

  it('Löschen fragt auch im Automodus und landet im Papierkorb', async () => {
    let asked = 0;
    const host: HostCallbacks = { ...autoHost, async requestPermission() { asked++; return { decision: 'allow' }; } };
    const { fs, agent } = setup({ 'alt.txt': 'weg' }, [{ tools: [{ name: 'Delete', arguments: { paths: ['alt.txt'] } }] }, 'ok'], host, 'auto');
    await agent.send('lösche alt.txt');
    expect(asked).toBe(1);
    expect(await fs.stat('alt.txt')).toBeNull();
    const trashed = Object.keys(fs.snapshot()).find((p) => p.startsWith('.papierkorb/'));
    expect(trashed).toMatch(/alt\.txt$/);
  });

  it('Planmodus: nur Lesewerkzeuge, nach Freigabe Umsetzung', async () => {
    const host: HostCallbacks = { ...autoHost, async approvePlan() { return { approved: true, mode: 'auto' }; } };
    const { fs, agent, model } = setup({ 'a.txt': 'x' }, [
      { tools: [{ name: 'Write', arguments: { path: 'b.txt', content: 'y' } }] },
      { tools: [{ name: 'ExitPlanMode', arguments: { plan: '1. b.txt anlegen' } }] },
      { tools: [{ name: 'Write', arguments: { path: 'b.txt', content: 'y' } }] },
      'fertig',
    ], host, 'plan');
    await agent.send('plane');
    const firstTools = model.calls[0]!.tools!.map((t) => t.function.name);
    expect(firstTools).toContain('ExitPlanMode');
    expect(firstTools).not.toContain('Write');
    expect(agent.state.mode).toBe('auto');
    expect(await fs.readText('b.txt')).toBe('y');
    expect(model.calls[2]!.tools!.map((t) => t.function.name)).not.toContain('ExitPlanMode');
  });

  it('Zurückspulen stellt Dateien und Verlauf wieder her', async () => {
    const { fs, agent } = setup({ 'a.txt': 'eins\n' }, [
      { tools: [{ name: 'Read', arguments: { path: 'a.txt' } }] },
      { tools: [{ name: 'Write', arguments: { path: 'a.txt', content: 'zwei\n' } }, { name: 'Write', arguments: { path: 'neu.txt', content: 'n' } }] },
      'ok',
      { tools: [{ name: 'Read', arguments: { path: 'a.txt' } }] },
      { tools: [{ name: 'Edit', arguments: { path: 'a.txt', old_string: 'zwei', new_string: 'drei' } }] },
      'ok2',
    ]);
    await agent.send('erster Auftrag');
    await agent.send('zweiter Auftrag');
    expect(await fs.readText('a.txt')).toBe('drei\n');
    await agent.rewind(1);
    expect(await fs.readText('a.txt')).toBe('zwei\n');
    expect(agent.state.turns.length).toBe(1);
    await agent.rewind(0);
    expect(await fs.readText('a.txt')).toBe('eins\n');
    expect(await fs.stat('neu.txt')).toBeNull();
    expect(agent.state.messages.length).toBe(0);
  });

  it('meldet unbekannte Werkzeuge und kaputte Argumente an das Modell zurück', async () => {
    const { agent } = setup({}, [
      (req) => ({ role: 'assistant', content: null, tool_calls: [{ id: 'x1', type: 'function', function: { name: 'Fliegen', arguments: '{}' } }, { id: 'x2', type: 'function', function: { name: 'Read', arguments: '{kaputt' } }] }),
      'ok',
    ]);
    await agent.send('los');
    const tools = agent.state.messages.filter((m) => m.role === 'tool').map((m) => String(m.content));
    expect(tools[0]).toMatch(/Unbekanntes Werkzeug/);
    expect(tools[1]).toMatch(/kein gültiges JSON/);
  });

  it('Abbruch hinterlässt gültigen Verlauf', async () => {
    let agentRef: Agent;
    const host: HostCallbacks = {
      ...autoHost,
      async requestPermission() {
        agentRef.abort();
        return { decision: 'allow' };
      },
    };
    const { agent, events } = setup({}, [{ tools: [{ name: 'Write', arguments: { path: 'a.txt', content: '1' } }, { name: 'Write', arguments: { path: 'b.txt', content: '2' } }] }], host, 'ask');
    agentRef = agent;
    await agent.send('los');
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'aborted' });
    const assistant = agent.state.messages.find((m) => m.tool_calls)!;
    const answered = agent.state.messages.filter((m) => m.role === 'tool').map((m) => m.tool_call_id);
    expect(answered.sort()).toEqual(assistant.tool_calls!.map((c) => c.id).sort());
  });

  it('Unteragent recherchiert und berichtet', async () => {
    const { agent, events } = setup({ 'x.txt': 'geheim 42' }, [
      { tools: [{ name: 'Task', arguments: { description: 'Zahl finden', prompt: 'Finde die Zahl in x.txt' } }] },
      // Unteragent:
      { tools: [{ name: 'Grep', arguments: { pattern: '\\d+', output_mode: 'content' } }] },
      'Die Zahl ist 42 (x.txt:1).',
      // Hauptagent:
      'Laut Unteragent: 42.',
    ]);
    await agent.send('Welche Zahl steht drin?');
    const toolResult = String(agent.state.messages.find((m) => m.role === 'tool')!.content);
    expect(toolResult).toBe('Die Zahl ist 42 (x.txt:1).');
    expect(events.some((e) => e.type === 'subagent' && e.event.type === 'tool_start')).toBe(true);
  });

  it('komprimiert bei vollem Kontext', async () => {
    const small = { ...profile, contextWindow: 2000, maxOutputTokens: 100 };
    const fs = new MemoryFs('P', { 'gross.txt': 'Eine Zeile mit Text\n'.repeat(400) });
    const model = new ScriptedModel([
      { tools: [{ name: 'Read', arguments: { path: 'gross.txt' } }] },
      'ZUSAMMENFASSUNG: gross.txt gelesen',
      'weiter',
    ]);
    const events: AgentEvent[] = [];
    const agent = new Agent({ model, profile: small, fs, tools: createDefaultTools(), host: autoHost, onEvent: (e) => events.push(e) });
    await agent.send('lies');
    expect(events.some((e) => e.type === 'compaction')).toBe(true);
    expect(String(agent.state.messages[0]!.content)).toContain('ZUSAMMENFASSUNG');
    expect(agent.state.messages.at(-1)!.content).toBe('weiter');
  });

  it('Systemprompt enthält Ordneranweisungen, Skills und Gedächtnis', async () => {
    const fs = new MemoryFs('P', { 'ANWEISUNGEN.md': 'Immer Sie-Form verwenden.' });
    const memory = new InMemoryMemoryStore();
    await memory.save({ name: 'stil', description: 'mag kurze Antworten', content: 'kurz' });
    const skills = new SkillRegistry([staticSkillSource([{ name: 'protokoll', description: 'Protokolle schreiben', source: 'company', content: '...' }])]);
    await skills.refresh();
    const agent = new Agent({ model: new ScriptedModel([]), profile, fs, tools: createDefaultTools(), host: autoHost, memory, skills, context: { company: 'Firma X GmbH' } });
    const sys = await agent.buildSystemPrompt();
    expect(sys).toContain('Immer Sie-Form');
    expect(sys).toContain('protokoll: Protokolle schreiben');
    expect(sys).toContain('stil: mag kurze Antworten');
    expect(sys).toContain('Firma X GmbH');
    expect(sys.indexOf('Firma X')).toBeLessThan(sys.indexOf('Immer Sie-Form'));
  });

  it('Richtlinie verbietet Pfade', async () => {
    const fs = new MemoryFs('P', { 'Personal/gehalt.xlsx': 'x', 'ok.txt': 'y' });
    const agent = new Agent({
      model: new ScriptedModel([{ tools: [{ name: 'Read', arguments: { path: 'Personal/gehalt.xlsx' } }] }, 'ok']),
      profile, fs, tools: createDefaultTools(), host: autoHost,
      policies: [{ pattern: 'Personal/**', action: 'deny', reason: 'Personalakten sind gesperrt' }],
    });
    await agent.send('lies das gehalt');
    expect(String(agent.state.messages.find((m) => m.role === 'tool')!.content)).toContain('Personalakten sind gesperrt');
  });
});

describe('Slash-Befehle', () => {
  it('erkennt eingebaute Befehle und Skills', () => {
    expect(parseSlashCommand('/clear')).toEqual({ kind: 'builtin', name: 'neu', args: '' });
    expect(parseSlashCommand('/komprimieren nur Zahlen behalten')).toEqual({ kind: 'builtin', name: 'komprimieren', args: 'nur Zahlen behalten' });
    expect(parseSlashCommand('/protokoll Sitzung vom Montag', [{ name: 'protokoll', description: '', source: 'company' }])).toEqual({ kind: 'skill', skill: 'protokoll', args: 'Sitzung vom Montag' });
    expect(parseSlashCommand('kein befehl')).toBeNull();
  });
});

describe('Workspace', () => {
  it('erkennt Änderungen von außen seit dem Lesen', async () => {
    const fs = new MemoryFs('P', { 'a.txt': '1' });
    const ws = new Workspace(fs);
    ws.markRead((await fs.stat('a.txt'))!);
    await new Promise((r) => setTimeout(r, 5));
    fs.writeSync('a.txt', '22');
    expect(await ws.staleReason('a.txt')).toMatch(/verändert/);
  });
});
