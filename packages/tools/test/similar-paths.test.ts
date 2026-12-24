import { describe, expect, it } from 'vitest';
import { MemoryFs } from '@bh/fs';
import { ScriptedModel, profileFor } from '@bh/model-client';
import { Agent, autoHost } from '@bh/agent-core';
import { createDefaultTools } from '../src/index.js';

const profile = profileFor('testmodell');

async function run(fs: MemoryFs, steps: ConstructorParameters<typeof ScriptedModel>[0]) {
  const agent = new Agent({ model: new ScriptedModel(steps), profile, fs, tools: createDefaultTools(), host: autoHost });
  agent.setMode('auto');
  await agent.send('los');
  return agent.state.messages.filter((m) => m.role === 'tool').map((m) => String(m.content));
}

describe('Pfadvorschläge bei fehlender Datei', () => {
  it('schlägt Dateien in Unterordnern, mit Umlauten oder anderer Schreibweise vor', async () => {
    const fs = new MemoryFs('P', {
      'Rechnungen/Rechnung_2026-01.txt': 'Betrag: 120 EUR',
      'Protokolle/Protokoll_März.md': 'Teilnehmer: A, B',
      'notiz.txt': 'Kurznotiz',
    });

    const results = await run(fs, [
      {
        tools: [
          { name: 'Read', arguments: { path: 'Rechnung 2026-01.txt' } },
          { name: 'Read', arguments: { path: 'Protokoll_Maerz.md' } },
          { name: 'Edit', arguments: { path: 'notiz.md', old_string: 'alt', new_string: 'neu' } },
        ],
      },
    ]);

    expect(results[0]).toContain('Ähnliche Dateien im Ordner');
    expect(results[0]).toContain('Rechnungen/Rechnung_2026-01.txt');
    expect(results[1]).toContain('Protokolle/Protokoll_März.md');
    expect(results[2]).toContain('notiz.txt');
  });

  it('bleibt beim allgemeinen Hinweis, wenn keine Datei passt', async () => {
    const fs = new MemoryFs('P', { 'Rechnungen/2026.txt': 'ok' });
    const results = await run(fs, [
      { tools: [{ name: 'Read', arguments: { path: 'komplett_unbekannt.xyz' } }] },
    ]);
    expect(results[0]).toContain('Datei nicht gefunden: komplett_unbekannt.xyz');
    expect(results[0]).toContain('Nutze Glob oder List');
  });
});
