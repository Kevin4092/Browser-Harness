import { OpenAIClient, type ChatMessage, type ChatResponse, type StreamEvent } from '@bh/model-client';
import { describe, expect, it } from 'vitest';
import { planReply } from '../src/testmodel.js';
import { ALL_TOOLS, BASE, makeApp, tool } from './helpers.js';

function client(opts: Parameters<typeof makeApp>[0] = {}) {
  const { fetchImpl, app } = makeApp(opts);
  return { app, model: new OpenAIClient({ baseUrl: `${BASE}/v1`, model: 'testmodell', fetchImpl, maxRetries: 0 }) };
}

async function ask(model: OpenAIClient, messages: ChatMessage[], tools = ALL_TOOLS, extra: object = {}) {
  const events: StreamEvent[] = [];
  const res = await model.chat({ messages, tools, ...extra }, (e) => events.push(e));
  return { res, events };
}

/** Führt einen Ablauf mit fest vorgegebenen Werkzeugergebnissen aus und liefert alle Aufrufe + Schlusstext. */
async function run(model: OpenAIClient, user: string, results: Record<string, string>, tools = ALL_TOOLS) {
  const messages: ChatMessage[] = [{ role: 'user', content: user }];
  const calls: { name: string; args: any }[] = [];
  for (let i = 0; i < 6; i++) {
    const { res } = await ask(model, messages, tools);
    messages.push(res.message);
    if (!res.message.tool_calls?.length) return { calls, text: String(res.message.content ?? ''), messages };
    for (const c of res.message.tool_calls) {
      calls.push({ name: c.function.name, args: JSON.parse(c.function.arguments) });
      messages.push({ role: 'tool', tool_call_id: c.id, content: results[c.function.name] ?? 'ok' });
    }
  }
  throw new Error('Zu viele Runden');
}

describe('Testmodell über OpenAIClient', () => {
  it('streamt Text mit usage und erklärt sich selbst', async () => {
    const { model } = client();
    const { res, events } = await ask(model, [{ role: 'user', content: 'Hallo!' }]);
    expect(res.finishReason).toBe('stop');
    expect(String(res.message.content)).toContain('Testmodell');
    expect(events.filter((e) => e.type === 'text').length).toBeGreaterThan(10); // in kleinen Stücken
    expect(res.usage!.total_tokens).toBeGreaterThan(0);
  });

  it('ruft List mit Werkzeug-Delta auf', async () => {
    const { model } = client();
    const { res, events } = await ask(model, [{ role: 'user', content: 'liste die Dateien' }]);
    expect(res.finishReason).toBe('tool_calls');
    expect(res.message.tool_calls![0]!.function.name).toBe('List');
    expect(JSON.parse(res.message.tool_calls![0]!.function.arguments)).toEqual({ path: '.' });
    expect(events.some((e) => e.type === 'tool_call' && e.name === 'List')).toBe(true);
  });

  it('ruft nur angebotene Werkzeuge auf', async () => {
    const { model } = client();
    const { res } = await ask(model, [{ role: 'user', content: 'lösche x.txt' }], [tool('Read')]);
    expect(res.message.tool_calls).toBeUndefined();
    expect(String(res.message.content)).toContain('Delete');
  });

  it('Denkblock nur bei aktiviertem Denkmodus', async () => {
    const { model } = client();
    const { res } = await ask(model, [{ role: 'user', content: 'liste die Dateien' }], ALL_TOOLS, { thinking: true });
    expect(res.message.reasoning).toBeTruthy();
    expect(String(res.message.content)).not.toContain('<think>');
  });

  it('mehrstufig: ersetzen = Read, dann Edit, dann Zusammenfassung', async () => {
    const { model } = client();
    const out = await run(model, 'ersetze "alt" durch "neu" in notiz.txt', { Read: '1\tDas ist alt.\n2\tZweite Zeile', Edit: 'Datei geändert' });
    expect(out.calls.map((c) => c.name)).toEqual(['Read', 'Edit']);
    expect(out.calls[0]!.args).toEqual({ path: 'notiz.txt' });
    expect(out.calls[1]!.args).toEqual({ path: 'notiz.txt', old_string: 'alt', new_string: 'neu' });
    expect(out.text).toMatch(/Fertig/);
  });

  it('Word und Excel: Read, dann OfficeEdit', async () => {
    const { model } = client();
    const tools = [...ALL_TOOLS, tool('OfficeEdit')];
    const w = await run(model, 'ersetze "drei" durch "sechs" in Vertrag.docx mit Änderungsverfolgung', { Read: 'Frist drei Monate', OfficeEdit: 'Geändert' }, tools);
    expect(w.calls.map((c) => c.name)).toEqual(['Read', 'OfficeEdit']);
    expect(w.calls[1]!.args).toEqual({ path: 'Vertrag.docx', replacements: [{ find: 'drei', replace: 'sechs' }], track_changes: true });
    expect(w.text).toMatch(/Fertig/);
    const x = await run(model, 'setze B2 auf 1500 in Umsatz.xlsx', { Read: 'Tabelle', OfficeEdit: 'Geändert' }, tools);
    expect(x.calls[1]!.args).toEqual({ path: 'Umsatz.xlsx', cells: [{ cell: 'B2', value: 1500 }] });
  });

  it('Bürowerkzeuge: ein Aufruf, dann Zusammenfassung', async () => {
    const { model } = client();
    const cases: [string, string, any][] = [
      ['vergleiche alt.docx mit neu.docx', 'Compare', { old_path: 'alt.docx', new_path: 'neu.docx' }],
      ['führe a.pdf, b.pdf und c.pdf zusammen in d.pdf', 'PdfPages', { sources: [{ path: 'a.pdf' }, { path: 'b.pdf' }, { path: 'c.pdf' }], output_path: 'd.pdf' }],
      ['serienbrief v.docx mit k.xlsx in Briefe', 'MailMerge', { template: 'v.docx', data: 'k.xlsx', output_dir: 'Briefe' }],
      ['entpacke x.zip', 'Unpack', { paths: ['x.zip'] }],
      ['prüfe e-rechnung r.xml', 'InvoiceRead', { paths: ['r.xml'] }],
      ['e-rechnungen *.xml in liste.xlsx', 'InvoiceExport', { pattern: '*.xml', output_path: 'liste.xlsx' }],
      ['mach scan.pdf durchsuchbar', 'PdfOcr', { paths: ['scan.pdf'] }],
      ['termin Kündigung am 2026-09-30 in f.ics', 'Calendar', { events: [{ title: 'Kündigung', start: '2026-09-30', reminders: ['1 Tag'] }], output_path: 'f.ics' }],
      ['stapel *.txt in liste.xlsx: Fasse zusammen', 'Batch', { pattern: '*.txt', output_path: 'liste.xlsx', instruction: 'Fasse zusammen' }],
    ];
    for (const [text, name, args] of cases) {
      const out = await run(model, text, { [name]: 'Erledigt' }, [...ALL_TOOLS, tool(name)]);
      expect(out.calls).toEqual([{ name, args }]);
      expect(out.text).toContain('Erledigt');
    }
  });

  it('bei Lesefehler kein Edit, sondern Erklärung', async () => {
    const { model } = client();
    const out = await run(model, 'ersetze alt durch neu in weg.txt', { Read: 'Fehler: Datei nicht gefunden' });
    expect(out.calls.map((c) => c.name)).toEqual(['Read']);
    expect(out.text).toMatch(/nicht geklappt/);
  });

  it('erkennt die Befehle aus der Aufgabenstellung', async () => {
    const { model } = client();
    const cases: [string, string, any][] = [
      ['suche nach "Rechnung"', 'Grep', { pattern: 'Rechnung', output_mode: 'content' }],
      ['finde *.pdf', 'Glob', { pattern: '**/*.pdf' }],
      ['lies datei.txt', 'Read', { path: 'datei.txt' }],
      ['erstelle notiz.txt mit Hallo', 'Write', { path: 'notiz.txt', content: 'Hallo' }],
      ['lösche x.txt', 'Delete', { paths: ['x.txt'] }],
      ['lösche a.txt und b.txt', 'Delete', { paths: ['a.txt', 'b.txt'] }],
      ['python: print(1+1)', 'Python', { code: 'print(1+1)', description: 'Python-Code ausführen' }],
      ['shell: ls -la', 'Shell', { command: 'ls -la', description: 'Befehl ausführen' }],
      ['websuche Wetter Hamburg', 'WebSearch', { query: 'Wetter Hamburg' }],
    ];
    for (const [text, name, args] of cases) {
      const { res } = await ask(model, [{ role: 'user', content: text }]);
      expect(res.message.tool_calls?.[0]?.function.name, text).toBe(name);
      expect(JSON.parse(res.message.tool_calls![0]!.function.arguments), text).toEqual(args);
    }
  });

  it('Todo, Ask, CreateDocument, Task', async () => {
    const { model } = client();
    const todo = await ask(model, [{ role: 'user', content: 'plane Umzug: Kisten packen, Möbel abbauen und Transporter mieten' }]);
    const t = JSON.parse(todo.res.message.tool_calls![0]!.function.arguments);
    expect(todo.res.message.tool_calls![0]!.function.name).toBe('Todo');
    expect(t.todos.map((x: any) => x.content)).toEqual(['Kisten packen', 'Möbel abbauen', 'Transporter mieten']);
    expect(t.todos[0].status).toBe('in_progress');

    const ask1 = await ask(model, [{ role: 'user', content: 'frag mich ob ich Tee oder Kaffee möchte' }]);
    const a = JSON.parse(ask1.res.message.tool_calls![0]!.function.arguments);
    expect(a.questions[0].options.map((o: any) => o.label)).toEqual(['Tee', 'Kaffee']);
    expect(a.questions[0]).toMatchObject({ header: expect.any(String), multiSelect: false });

    const doc = await ask(model, [{ role: 'user', content: 'erstelle bericht.docx mit Quartalsübersicht' }]);
    const d = JSON.parse(doc.res.message.tool_calls![0]!.function.arguments);
    expect(doc.res.message.tool_calls![0]!.function.name).toBe('CreateDocument');
    expect(d).toMatchObject({ path: 'bericht.docx', format: 'docx' });
    expect(d.markdown).toContain('Quartalsübersicht');

    const task = await ask(model, [{ role: 'user', content: 'unteragent: Fasse die Dateien zusammen' }]);
    expect(task.res.message.tool_calls![0]!.function.name).toBe('Task');
  });

  it('Agent, Werkzeugsuche und Hintergrundaufgaben', async () => {
    const { model } = client();
    const a = await ask(model, [{ role: 'user', content: 'agent korrekturleser: prüfe bericht.txt' }]);
    expect(a.res.message.tool_calls![0]!.function.name).toBe('Task');
    expect(JSON.parse(a.res.message.tool_calls![0]!.function.arguments)).toMatchObject({ agent: 'korrekturleser', prompt: 'prüfe bericht.txt' });
    const ts = await ask(model, [{ role: 'user', content: 'werkzeugsuche Excel' }], [...ALL_TOOLS, tool('ToolSearch')]);
    expect(ts.res.message.tool_calls![0]!.function.name).toBe('ToolSearch');
    expect(JSON.parse(ts.res.message.tool_calls![0]!.function.arguments)).toEqual({ query: 'Excel' });
    const bg = await ask(model, [{ role: 'user', content: 'im hintergrund python: print(1)' }]);
    expect(JSON.parse(bg.res.message.tool_calls![0]!.function.arguments)).toEqual({ code: 'print(1)', description: 'Python-Code ausführen', run_in_background: true });
    const bs = await ask(model, [{ role: 'user', content: 'im hintergrund shell: sleep 5' }]);
    expect(JSON.parse(bs.res.message.tool_calls![0]!.function.arguments)).toMatchObject({ command: 'sleep 5', run_in_background: true });
    const none = await ask(model, [{ role: 'user', content: 'werkzeugsuche Excel' }]);
    expect(none.res.message.tool_calls).toBeUndefined(); // ToolSearch nicht angeboten
  });

  it('Bildauftrag und Quellenangabe', async () => {
    const { model } = client();
    const img = await ask(model, [{ role: 'user', content: 'male ein bild von einem Hund am Strand' }], [...ALL_TOOLS, tool('GenerateImage')]);
    expect(img.res.message.tool_calls![0]!.function.name).toBe('GenerateImage');
    expect(JSON.parse(img.res.message.tool_calls![0]!.function.arguments)).toEqual({ prompt: 'einem Hund am Strand', path: 'bild.png' });
    const img2 = await ask(model, [{ role: 'user', content: 'Erstelle ein Bild von Bergen' }], [tool('GenerateImage')]);
    expect(JSON.parse(img2.res.message.tool_calls![0]!.function.arguments).prompt).toBe('Bergen');
    expect((await ask(model, [{ role: 'user', content: 'male ein bild von x' }])).res.message.tool_calls).toBeUndefined(); // nicht angeboten
    const out = await run(model, 'lies notiz.txt', { Read: 'Erste Zeile\nZweite' });
    expect(out.text).toContain('[[notiz.txt]]');
  });

  it('Planmodus: nur Lesewerkzeuge + ExitPlanMode → ExitPlanMode', async () => {
    const { model } = client();
    const { res } = await ask(model, [{ role: 'user', content: 'Räume den Ordner auf' }], ['List', 'Read', 'Glob', 'Grep', 'ExitPlanMode'].map(tool));
    expect(res.message.tool_calls![0]!.function.name).toBe('ExitPlanMode');
    expect(JSON.parse(res.message.tool_calls![0]!.function.arguments).plan).toContain('Räume den Ordner auf');
  });

  it('fasst Werkzeugergebnisse auf Deutsch zusammen', async () => {
    const { model } = client();
    const out = await run(model, 'liste die Dateien', { List: 'a.txt\nb.txt\nordner/' });
    expect(out.calls).toHaveLength(1);
    expect(out.text).toContain('3 Einträge');
    expect(out.text).toContain('a.txt');
  });

  it('Nutzernachricht mit Systemhinweis wird bereinigt', () => {
    const r = planReply([{ role: 'user', content: 'liste die Dateien\n<system-reminder>Heute ist Dienstag</system-reminder>' }], new Set(['List']));
    expect(r.calls?.[0]?.name).toBe('List');
  });

  it('nicht-streamende Anfrage liefert chat.completion', async () => {
    const { app } = client();
    const res = await app.request(`${BASE}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'testmodell', messages: [{ role: 'user', content: 'lies a.txt' }], tools: [tool('Read')] }),
    });
    const j = await res.json();
    expect(j.choices[0].finish_reason).toBe('tool_calls');
    expect(j.choices[0].message.tool_calls[0].function.name).toBe('Read');
  });

  it('unbekanntes Modell → 404, Tageskontingent → 403', async () => {
    const { app } = makeApp({ quotas: { tokensPerDayPerUser: 1 } });
    const body = (model?: string) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, messages: [{ role: 'user', content: 'hi' }] }) });
    expect((await app.request(`${BASE}/v1/chat/completions`, body('gibtsnicht'))).status).toBe(404);
    expect((await app.request(`${BASE}/v1/chat/completions`, body())).status).toBe(200);
    const second = await app.request(`${BASE}/v1/chat/completions`, body());
    expect(second.status).toBe(403);
    expect((await second.json()).error.code).toBe('quota_exceeded');
  });

  it('GET /v1/models', async () => {
    const { app } = client();
    const j = await (await app.request(`${BASE}/v1/models`)).json();
    expect(j.data[0].id).toBe('testmodell');
  });
});

export type { ChatResponse };
