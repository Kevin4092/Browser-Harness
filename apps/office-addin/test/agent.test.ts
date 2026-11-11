import { describe, expect, it } from 'vitest';
import { autoHost, type AgentEvent, type HostCallbacks, type PermissionRequest } from '@bh/agent-core';
import { profileFor, ScriptedModel } from '@bh/model-client';
import { createAssistant, createAssistantTools } from '../src/agent/create.js';
import { buildHostContext } from '../src/agent/hostContext.js';
import { createMockHost, MockExcel, MockMail, MockWord } from '../src/office/mock.js';

const profile = profileFor('testmodell');

async function setup(kind: 'word' | 'excel' | 'outlook', steps: ConstructorParameters<typeof ScriptedModel>[0], callbacks: HostCallbacks = autoHost) {
  const host = createMockHost(kind);
  const model = new ScriptedModel(steps);
  const events: AgentEvent[] = [];
  const agent = await createAssistant({ host, docName: await host.documentName(), model, profile, callbacks, onEvent: (e) => events.push(e) });
  return { host, model, agent, events };
}

describe('Agent im Aufgabenbereich', () => {
  it('bietet Host-Werkzeuge plus ausgewählte Standardwerkzeuge, aber keine Dateiwerkzeuge', () => {
    const names = createAssistantTools(createMockHost('word'), 'A.docx', { webSearch: true, webFetch: true, knowledge: true } as any).map((t) => t.name);
    for (const n of ['WordRead', 'WordReplace', 'Todo', 'Ask', 'Skill', 'Memory', 'WebSearch', 'WebFetch', 'KnowledgeSearch', 'Task']) expect(names).toContain(n);
    for (const n of ['Read', 'Write', 'Edit', 'Shell', 'Python', 'Delete']) expect(names).not.toContain(n);
  });

  it('beschreibt Host und Dokument im Systemprompt', async () => {
    const { model, agent } = await setup('word', ['ok']);
    await agent.send('Hallo');
    const system = String(model.calls[0]!.messages[0]!.content);
    expect(system).toContain('# Umgebung');
    expect(system).toContain('Du arbeitest im Word-Dokument „Angebot.docx“');
    expect(buildHostContext('outlook', 'Betreff', { mailMode: 'read' })).toContain('nichts senden');
  });

  it('liest und ersetzt im Fragemodus erst nach Erlaubnis', async () => {
    const asked: PermissionRequest[] = [];
    const callbacks: HostCallbacks = {
      ...autoHost,
      async requestPermission(req) {
        asked.push(req);
        return { decision: 'allow' };
      },
    };
    const { host, agent, events } = await setup(
      'word',
      [
        { tools: [{ name: 'WordRead', arguments: {} }] },
        { tools: [{ name: 'WordReplace', arguments: { find: 'Euro', replacement: 'EUR' } }] },
        'Erledigt.',
      ],
      callbacks,
    );
    expect(agent.permissions.mode).toBe('ask');
    await agent.send('Ersetze Euro durch EUR');
    expect(asked.map((a) => a.toolName)).toEqual(['WordReplace']);
    expect(asked[0]!.preview?.type).toBe('diff');
    expect((host.word as MockWord).texts().join(' ')).toContain('18.450 EUR netto');
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'completed' });
  });

  it('ändert nichts, wenn der Nutzer ablehnt', async () => {
    const callbacks: HostCallbacks = { ...autoHost, async requestPermission() { return { decision: 'deny', feedback: 'lieber nicht' }; } };
    const { host, agent } = await setup('word', [{ tools: [{ name: 'WordReplace', arguments: { find: 'Euro', replacement: 'EUR' } }] }, 'ok'], callbacks);
    await agent.send('ändern');
    expect((host.word as MockWord).texts().join(' ')).toContain('Euro');
    expect((host.word as MockWord).tracking).toBe('Off');
    expect(String(agent.state.messages.find((m) => m.role === 'tool')!.content)).toContain('lieber nicht');
  });

  it('blendet schreibende Werkzeuge im Nur-Lese-Modus aus', async () => {
    const { model, agent } = await setup('excel', ['ok']);
    agent.setMode('readonly');
    await agent.send('Hallo');
    const offered = model.calls[0]!.tools!.map((t) => t.function.name);
    expect(offered).toContain('ExcelRead');
    expect(offered).not.toContain('ExcelWrite');
  });

  it('schreibt in Excel im Automodus ohne Rückfrage', async () => {
    let asked = 0;
    const callbacks: HostCallbacks = { ...autoHost, async requestPermission() { asked++; return { decision: 'allow' }; } };
    const { host, agent } = await setup('excel', [{ tools: [{ name: 'ExcelWrite', arguments: { range: 'A6', values: [['Summe', '=SUM(B2:B4)']] } }] }, 'ok'], callbacks);
    agent.setMode('auto');
    await agent.send('Summe');
    expect(asked).toBe(0);
    expect((host.excel as MockExcel).cell('Umsatz', 'B6')).toBe('=SUM(B2:B4)');
  });

  it('entwirft in Outlook eine Antwort, ohne zu senden', async () => {
    const { host, agent } = await setup('outlook', [
      { tools: [{ name: 'MailRead', arguments: {} }] },
      { tools: [{ name: 'MailDraftReply', arguments: { body: 'Gern, Frau Winter.' } }] },
      'Der Entwurf ist offen.',
    ]);
    agent.setMode('auto');
    await agent.send('Antwort entwerfen');
    expect((host.mail as MockMail).displayed).toEqual([{ body: 'Gern, Frau Winter.', all: false }]);
  });
});
