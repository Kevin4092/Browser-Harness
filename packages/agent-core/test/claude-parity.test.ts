import { describe, expect, it } from 'vitest';
import { MemoryFs } from '@bh/fs';
import { ScriptedModel, profileFor, type ChatRequest } from '@bh/model-client';
import { createDefaultTools } from '@bh/tools';
import { createShellService } from '@bh/sandbox';
import {
  Agent, autoHost, type AgentEvent, type HostCallbacks, ExtensionRegistry, staticExtensionSource, workspaceExtensionSource,
  expandCommand, parseRule, PermissionManager, exportMarkdown, forkState, parseQuickMemory, suggestRule, type Tool, WorkspaceTrust,
} from '../src/index.js';

const profile = profileFor('testmodell');
const tools = () => createDefaultTools({ webSearch: false, webFetch: false, knowledge: false, semanticSearch: false });
const toolResults = (a: Agent) => a.state.messages.filter((m) => m.role === 'tool').map((m) => String(m.content));

describe('Berechtigungsregeln', () => {
  it('parst und prüft Regeln wie Claude Code', () => {
    const pm = new PermissionManager('ask');
    pm.setRules('workspace', { allow: ['Shell(ls *)', 'Write(Berichte/**)', 'WebFetch(domain:example.com)'], deny: ['Read(Personal/**)'] });
    expect(pm.check('Shell', 'write', [], true, ['cmd:ls -la']).action).toBe('allow');
    expect(pm.check('Shell', 'write', [], true, ['cmd:rm -rf x']).action).toBe('ask');
    expect(pm.check('Write', 'write', ['Berichte/2026/q1.md']).action).toBe('allow');
    expect(pm.check('Write', 'write', ['Sonstiges/a.md']).action).toBe('ask');
    expect(pm.check('Read', 'read', ['Personal/gehalt.xlsx']).action).toBe('deny');
    expect(pm.check('WebFetch', 'read', [], false, ['domain:docs.example.com']).action).toBe('allow');
  });
  it('Firmenregeln haben Vorrang', () => {
    const pm = new PermissionManager('auto');
    pm.setRules('user', { allow: ['Delete'] });
    pm.setRules('company', { ask: ['Write(Verträge/**)'], deny: ['Delete(Belege/**)'] });
    expect(pm.check('Delete', 'destructive', ['Belege/x.pdf']).action).toBe('deny');
    expect(pm.check('Delete', 'destructive', ['tmp/x.txt']).action).toBe('allow');
    expect(pm.check('Write', 'write', ['Verträge/a.docx']).action).toBe('ask');
  });
  it('schlägt enge Regeln vor', () => {
    expect(suggestRule('Shell', ['cmd:python3 auswertung.py --x'])).toBe('Shell(python3 auswertung.py *)');
    expect(suggestRule('Edit', ['Berichte/q1.md'])).toBe('Edit(Berichte/**)');
    expect(parseRule('mcp__crm__*')!.tool('mcp__crm__kunde')).toBe(true);
  });
});

describe('Immer erlauben', () => {
  it('schreibt die Regel in .harness/einstellungen.json und fragt danach nicht mehr', async () => {
    let asked = 0;
    const trust = new WorkspaceTrust();
    const host: HostCallbacks = { ...autoHost, async requestPermission(req) { asked++; return { decision: 'allow_always', rule: req.suggestedRule!, scope: 'workspace' }; } };
    const fs = new MemoryFs('P');
    const model = new ScriptedModel([
      { tools: [{ name: 'Write', arguments: { path: 'Berichte/a.md', content: '1' } }] },
      { tools: [{ name: 'Write', arguments: { path: 'Berichte/b.md', content: '2' } }] },
      'ok',
    ]);
    const agent = new Agent({ model, profile, fs, tools: tools(), host, trust });
    agent.setMode('ask');
    await agent.send('schreib');
    expect(asked).toBe(1);
    expect(JSON.parse(await fs.readText('.harness/einstellungen.json'))).toEqual({ permissions: { allow: ['Write(Berichte/**)'] } });
    // neue Sitzung: Regel gilt weiter
    const agent2 = new Agent({ model: new ScriptedModel([{ tools: [{ name: 'Write', arguments: { path: 'Berichte/c.md', content: '3' } }] }, 'ok']), profile, fs, tools: tools(), host, trust });
    agent2.setMode('ask');
    await agent2.send('noch eine');
    expect(asked).toBe(1);
    expect(await fs.readText('Berichte/c.md')).toBe('3');
  });
});

/** Host, bei dem der Nutzer dem Ordner vertraut */
const trusting: HostCallbacks = { ...autoHost, trustWorkspace: async () => true };

describe('Hooks', () => {
  it('PreToolUse blockiert, PostToolUse meldet, UserPromptSubmit ergänzt Kontext', async () => {
    const fs = new MemoryFs('P', {
      '.harness/einstellungen.json': JSON.stringify({
        hooks: [
          { event: 'PreToolUse', matcher: 'Write', language: 'shell', script: 'if grep -q "geheim" ; then echo "Keine Geheimnisse schreiben" >&2; exit 2; fi' },
          { event: 'PostToolUse', matcher: 'Write|Edit', language: 'shell', script: 'echo "CSV geprüft"' },
          { event: 'UserPromptSubmit', language: 'shell', script: 'echo "Heute ist Inventur."' },
        ],
      }),
    });
    const model = new ScriptedModel([
      { tools: [{ name: 'Write', arguments: { path: 'a.txt', content: 'geheim' } }] },
      { tools: [{ name: 'Write', arguments: { path: 'b.csv', content: 'x;y' } }] },
      'fertig',
    ]);
    const events: AgentEvent[] = [];
    const agent = new Agent({ model, profile, fs, tools: tools(), host: trusting, services: { shell: createShellService() }, onEvent: (e) => events.push(e) });
    await agent.send('los');
    const r = toolResults(agent);
    expect(r[0]).toContain('Keine Geheimnisse schreiben');
    expect(await fs.stat('a.txt')).toBeNull();
    expect(r[1]).toContain('Hinweis eines Hooks: CSV geprüft');
    expect(String(model.calls[0]!.messages.at(-1)!.content)).toContain('Heute ist Inventur.');
    expect(events.filter((e) => e.type === 'hook').length).toBeGreaterThanOrEqual(3);
  });

  it('UserPromptSubmit sieht den getippten Text statt der Anhanginhalte; sonst wie bisher den Modelltext', async () => {
    const fs = new MemoryFs('P', {
      '.harness/einstellungen.json': JSON.stringify({ hooks: [{ event: 'UserPromptSubmit', language: 'shell', script: 'cat' }] }),
    });
    const model = new ScriptedModel(['ok', 'ok', 'ok']);
    const agent = new Agent({ model, profile, fs, tools: tools(), host: trusting, services: { shell: createShellService() } });
    const lastUser = () => String(agent.state.messages.filter((m) => m.role === 'user').at(-1)!.content);
    const hookPart = () => lastUser().split('<hinweise>')[1] ?? '';
    // mit Anhang: Hook bekommt nur den getippten Text
    await agent.send('Fasse zusammen.\n\n<anhang name="a.txt">\nGeheimer Vertragstext\n</anhang>', { display: 'Fasse zusammen.', hookPrompt: 'Fasse zusammen.' });
    expect(hookPart()).toContain('Fasse zusammen.');
    expect(hookPart()).not.toContain('Geheimer Vertragstext');
    // ohne Anhang: unverändert der Modelltext
    await agent.send('Schreib einen Brief');
    expect(hookPart()).toContain('Schreib einen Brief');
    // Befehl: Anzeige ist der Befehl, der Hook sieht weiterhin den ausgeschriebenen Auftrag
    await agent.send('Ausgeschriebener Auftrag für Meier', { display: '/brief Meier' });
    expect(hookPart()).toContain('Ausgeschriebener Auftrag für Meier');
  });

  it('Stop-Hook kann Weiterarbeit verlangen', async () => {
    const fs = new MemoryFs('P', {
      '.harness/einstellungen.json': JSON.stringify({ hooks: [{ event: 'Stop', language: 'shell', script: 'if ! ls fertig.txt >/dev/null 2>&1; then echo "fertig.txt fehlt noch" >&2; exit 2; fi' }] }),
    });
    const model = new ScriptedModel(['Erledigt.', { tools: [{ name: 'Write', arguments: { path: 'fertig.txt', content: 'ja' } }] }, 'Jetzt wirklich.']);
    const agent = new Agent({ model, profile, fs, tools: tools(), host: trusting, services: { shell: createShellService() } });
    await agent.send('los');
    expect(await fs.readText('fertig.txt')).toBe('ja');
    expect(agent.state.messages.some((m) => m.role === 'user' && String(m.content).includes('fertig.txt fehlt noch'))).toBe(true);
  });
});

describe('Einsteuern', () => {
  it('Nachricht während der Arbeit fließt beim nächsten Schritt ein', async () => {
    let agentRef!: Agent;
    const model = new ScriptedModel([
      () => {
        agentRef.steer('Bitte nur Kleinbuchstaben!');
        return { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'List', arguments: '{}' } }] };
      },
      (req: ChatRequest) => ({ role: 'assistant', content: String(req.messages.at(-1)!.content) }),
    ]);
    agentRef = new Agent({ model, profile, fs: new MemoryFs('P', { 'a.txt': 'x' }), tools: tools(), host: autoHost });
    await agentRef.send('los');
    const steered = agentRef.state.messages.find((m) => m.steered);
    expect(steered?.content).toBe('Bitte nur Kleinbuchstaben!');
    expect(agentRef.state.messages.at(-1)!.content).toBe('Bitte nur Kleinbuchstaben!');
  });
});

describe('Denkmodus', () => {
  it('auto schaltet bei "denk gründlich nach" ein, aus bleibt aus', async () => {
    const model = new ScriptedModel(['a', 'b', 'c']);
    const agent = new Agent({ model, profile, fs: new MemoryFs('P'), tools: tools(), host: autoHost });
    await agent.send('Was ist 2+2?');
    await agent.send('Denk gründlich nach: welche Variante ist besser?');
    agent.setThinking('off');
    await agent.send('Denk gründlich nach!');
    expect(model.calls.map((c) => c.thinking)).toEqual([undefined, true, false]);
  });
});

describe('Eigene Befehle, Agenten, Ausgabestile', () => {
  it('lädt Ordner-Erweiterungen (auch .claude/) und setzt Argumente ein', async () => {
    const fs = new MemoryFs('P', {
      '.harness/befehle/brief.md': '---\ndescription: Brief schreiben\nargument-hint: <Empfänger> <Thema>\n---\nSchreibe einen Brief an $1 zum Thema $2. Alles: $ARGUMENTS',
      '.claude/agents/pruefer.md': '---\nname: pruefer\ndescription: prüft Texte\ntools: Read, Grep\n---\nDu bist ein strenger Korrekturleser.',
      '.harness/stile/knapp.md': '---\ndescription: sehr knapp\n---\nAntworte in maximal drei Sätzen.',
    });
    const reg = new ExtensionRegistry([workspaceExtensionSource(fs)]);
    await reg.refresh();
    const cmd = reg.command('brief')!;
    expect(cmd.argumentHint).toBe('<Empfänger> <Thema>');
    expect(expandCommand(cmd, 'Meier "neue Preise"')).toBe('Schreibe einen Brief an Meier zum Thema neue Preise. Alles: Meier "neue Preise"');
    expect(reg.agent('pruefer')!.tools).toEqual(['Read', 'Grep']);
    expect(reg.style('knapp')!.content).toContain('drei Sätzen');
  });

  it('Task mit eigenem Agenten nutzt dessen Rolle und Werkzeuge; eigener Stil im Systemprompt', async () => {
    const fs = new MemoryFs('P', { 'text.txt': 'Das ist ein Tset.' });
    const reg = new ExtensionRegistry([
      staticExtensionSource({
        agents: [{ name: 'korrekturleser', description: 'findet Fehler', tools: ['Read', 'Grep'], prompt: 'Du findest Tippfehler.', source: 'company' }],
        styles: [{ name: 'knapp', description: '', content: 'Maximal drei Sätze.', source: 'company' }],
      }),
    ]);
    await reg.refresh();
    const model = new ScriptedModel([
      { tools: [{ name: 'Task', arguments: { description: 'Fehler finden', prompt: 'Prüfe text.txt', agent: 'korrekturleser' } }] },
      { tools: [{ name: 'Read', arguments: { path: 'text.txt' } }] },
      'Fehler: "Tset" → "Test".',
      'Ein Tippfehler gefunden.',
    ]);
    const agent = new Agent({ model, profile, fs, tools: tools(), host: autoHost, extensions: reg, context: { outputStyle: 'knapp' } });
    await agent.send('prüf den text');
    const mainSystem = String(model.calls[0]!.messages[0]!.content);
    expect(mainSystem).toContain('korrekturleser: findet Fehler');
    expect(mainSystem).toContain('Maximal drei Sätze.');
    const subCall = model.calls[1]!;
    expect(String(subCall.messages[0]!.content)).toContain('Du findest Tippfehler.');
    expect(subCall.tools!.map((t) => t.function.name).sort()).toEqual(['Grep', 'Read']);
    expect(toolResults(agent)[0]).toBe('Fehler: "Tset" → "Test".');
  });
});

describe('Anweisungen in Unterordnern und Importe', () => {
  it('lädt Unterordner-Anweisungen beim ersten Zugriff und löst @-Importe auf', async () => {
    const fs = new MemoryFs('P', {
      'ANWEISUNGEN.md': 'Allgemein. Siehe @regeln/namen.md',
      'regeln/namen.md': 'Dateinamen immer klein schreiben.',
      'Einkauf/ANWEISUNGEN.md': 'Im Einkauf: Beträge netto angeben.',
      'Einkauf/a.txt': 'x',
      'Einkauf/b.txt': 'y',
    });
    const model = new ScriptedModel([
      { tools: [{ name: 'Read', arguments: { path: 'Einkauf/a.txt' } }] },
      { tools: [{ name: 'Read', arguments: { path: 'Einkauf/b.txt' } }] },
      'ok',
    ]);
    const agent = new Agent({ model, profile, fs, tools: tools(), host: autoHost });
    await agent.send('lies');
    expect(String(model.calls[0]!.messages[0]!.content)).toContain('Dateinamen immer klein schreiben.');
    const r = toolResults(agent);
    expect(r[0]).toContain('Beträge netto angeben');
    expect(r[1]).not.toContain('Beträge netto angeben');
  });
});

describe('ToolSearch', () => {
  it('stellt viele MCP-Werkzeuge zurück und lädt sie bei Bedarf', async () => {
    const mcp: Tool[] = Array.from({ length: 15 }, (_, i) => ({
      name: `mcp__crm__tool${i}`, label: `t${i}`, kind: 'read' as const, description: i === 7 ? 'Kunde nach Kundennummer suchen' : `Werkzeug ${i}`,
      parameters: { type: 'object', properties: { nr: { type: 'string' } } }, title: () => `t${i}`,
      async run() { return { content: `Ergebnis ${i}` }; },
    }));
    const model = new ScriptedModel([
      { tools: [{ name: 'ToolSearch', arguments: { query: 'Kunde suchen' } }] },
      { tools: [{ name: 'mcp__crm__tool7', arguments: { nr: '42' } }] },
      'ok',
    ]);
    const agent = new Agent({ model, profile, fs: new MemoryFs('P'), tools: [...tools(), ...mcp], host: autoHost });
    await agent.send('Kunde 42?');
    const first = model.calls[0]!.tools!.map((t) => t.function.name);
    expect(first).toContain('ToolSearch');
    expect(first).not.toContain('mcp__crm__tool7');
    expect(String(model.calls[0]!.messages[0]!.content)).toContain('mcp__crm__tool7');
    expect(model.calls[1]!.tools!.map((t) => t.function.name)).toContain('mcp__crm__tool7');
    expect(toolResults(agent)[1]).toBe('Ergebnis 7');
  });

  it('stellt Spezialwerkzeuge mit deferSpecialists zurück, nennt ihr Label und lädt sie nach', async () => {
    const deferredSet = createDefaultTools({ webSearch: false, webFetch: false, knowledge: false, semanticSearch: false, deferSpecialists: true });
    const model = new ScriptedModel([
      { tools: [{ name: 'ToolSearch', arguments: { query: 'select:Calendar,Compare' } }] },
      'fertig',
    ]);
    const agent = new Agent({ model, profile, fs: new MemoryFs('P'), tools: deferredSet, host: autoHost });
    await agent.send('Erstelle Termine');
    const firstNames = model.calls[0]!.tools!.map((t) => t.function.name);
    expect(firstNames).toContain('ToolSearch');
    expect(firstNames).toContain('Read');
    expect(firstNames).not.toContain('Calendar');
    expect(firstNames).not.toContain('Compare');
    const sys = String(model.calls[0]!.messages[0]!.content);
    expect(sys).toContain('- Calendar (');
    expect(sys).toContain('- Compare (');
    const secondNames = model.calls[1]!.tools!.map((t) => t.function.name);
    expect(secondNames).toContain('Calendar');
    expect(secondNames).toContain('Compare');
  });

  it('lädt Werkzeuge eines gewählten Assistenten sofort ohne Zurückstellen', async () => {
    const deferredSet = createDefaultTools({ webSearch: false, webFetch: false, knowledge: false, semanticSearch: false, deferSpecialists: true });
    const model = new ScriptedModel(['bereit']);
    const agent = new Agent({
      model,
      profile,
      fs: new MemoryFs('P'),
      tools: deferredSet,
      host: autoHost,
      context: { assistant: { name: 'Vergleicher', systemPrompt: 'Vergleiche Dokumente.', tools: ['Read', 'Compare'] } },
    });
    await agent.send('Vergleiche');
    const firstNames = model.calls[0]!.tools!.map((t) => t.function.name);
    expect(firstNames).toContain('Compare');
    expect(firstNames).not.toContain('ToolSearch');
  });
});

describe('Hintergrundaufgaben', () => {
  it('Shell im Hintergrund, Ausgabe abholen', async () => {
    const fs = new MemoryFs('P', { 'a.txt': 'eins\nzwei\n' });
    const model = new ScriptedModel([
      { tools: [{ name: 'Shell', arguments: { command: 'wc -l a.txt', run_in_background: true } }] },
      { tools: [{ name: 'JobOutput', arguments: { id: 'job_1', wait_seconds: 5 } }] },
      'ok',
    ]);
    const agent = new Agent({ model, profile, fs, tools: tools(), host: autoHost, services: { shell: createShellService() } });
    await agent.send('zähl');
    const r = toolResults(agent);
    expect(r[0]).toContain('job_1 gestartet');
    expect(r[1]).toMatch(/job_1 .*fertig/);
    expect(r[1]).toContain('2');
  });
});

describe('Sitzungswerkzeuge', () => {
  it('Export, Abzweigen, #-Notiz, Kontextaufteilung', async () => {
    const model = new ScriptedModel([{ tools: [{ name: 'List', arguments: {} }] }, 'Erste Antwort', 'Zweite Antwort']);
    const agent = new Agent({ model, profile, fs: new MemoryFs('P', { 'a.txt': 'x' }), tools: tools(), host: autoHost });
    await agent.send('Erste Frage');
    await agent.send('Zweite Frage');
    const md = exportMarkdown(agent.state);
    expect(md).toContain('## Nutzer');
    expect(md).toContain('Zweite Antwort');
    expect(md).toContain('**List**');
    const fork = forkState(agent.state, 1);
    expect(fork.id).not.toBe(agent.state.id);
    expect(fork.messages.map((m) => m.content)).not.toContain('Zweite Frage');
    expect(fork.turns.length).toBe(1);
    expect(parseQuickMemory('# Ich heiße Uta und arbeite im Einkauf')).toMatchObject({ name: 'ich-heiße-uta-und-arbeite', content: 'Ich heiße Uta und arbeite im Einkauf' });
    expect(parseQuickMemory('## Überschrift')).toBeNull();
    const ctx = await agent.contextBreakdown();
    expect(ctx.parts.map((p) => p.label)).toContain('Gespräch');
    expect(ctx.total).toBeGreaterThan(0);
  });
});
