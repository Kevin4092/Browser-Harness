/** Die Browser-Werkzeuge gegen einen falschen Dienst: Rückfragen, Modi und Aufrufe */
import { describe, expect, it } from 'vitest';
import { Agent, autoHost, type BrowserService, type HostCallbacks, type PermissionRequest } from '@bh/agent-core';
import { MemoryFs } from '@bh/fs';
import { type BrowserTable, profileFor, ScriptedModel } from '@bh/model-client';
import { parseNumber, typedColumn } from '../src/browser-table.js';
import { createDefaultTools } from '../src/index.js';

type Mode = 'ask' | 'auto' | 'plan' | 'readonly';
type Decision = Awaited<ReturnType<HostCallbacks['requestPermission']>>;

function setup(steps: ConstructorParameters<typeof ScriptedModel>[0], opts: { mode?: Mode; decision?: Decision; risky?: boolean; host?: HostCallbacks; table?: BrowserTable } = {}) {
  const calls: [string, any][] = [];
  const asked: PermissionRequest[] = [];
  const service: BrowserService = {
    check: async (req) => {
      calls.push(['check', req]);
      return { page: 'Tab t1: „Formular“', element: 'Knopf „Speichern“', ...(opts.risky ? { confirm: { ticket: 'T-1', reason: 'Die Beschriftung klingt nach Speichern.' } } : {}) };
    },
    open: async (req) => (calls.push(['open', req]), { content: 'geöffnet' }),
    read: async (req) => (calls.push(['read', req]), { content: '<webseite>Inhalt</webseite>' }),
    act: async (req) => (calls.push(['act', req]), { content: 'geklickt' }),
    write: async (req) => (calls.push(['write', req]), { content: 'geschrieben' }),
    fill: async (req) => (calls.push(['fill', req]), { content: 'ausgefüllt' }),
    collect: async (req) => (calls.push(['collect', req]), opts.table ? { content: '', table: opts.table } : { content: 'keine Tabelle', isError: true }),
    download: async (req) => (calls.push(['download', req]), { content: 'heruntergeladen', download: { filename: 'bericht.csv', mime: 'text/csv', data: btoa('A;B\n1;2\n'), size: 8 } }),
    upload: async (req) => (calls.push(['upload', req]), { content: `eingesetzt: ${req.files.map((f) => f.name).join(', ')}` }),
  };
  const host: HostCallbacks = opts.host ?? { ...autoHost, requestPermission: async (req) => (asked.push(req), opts.decision ?? { decision: 'allow' }) };
  const model = new ScriptedModel(steps);
  const fs = new MemoryFs('P', {});
  const agent = new Agent({ model, profile: { ...profileFor('testmodell'), vision: false }, fs, tools: createDefaultTools({ webSearch: false, webFetch: false, knowledge: false, semanticSearch: false, serverBrowser: true }), host, services: { browser: service, documents: {} as never }, onEvent: () => undefined });
  agent.setMode(opts.mode ?? 'auto');
  const results = () => agent.state.messages.filter((m) => m.role === 'tool').map((m) => String(m.content));
  return { agent, fs, calls, asked, results, ops: () => calls.map((c) => c[0]), model };
}

const click = { tools: [{ name: 'BrowserAct', arguments: { action: 'click', ref: 'e1' } }] };

describe('Browser-Werkzeuge', () => {
  it('sind ohne eingerichteten Browser nicht da', () => {
    expect(createDefaultTools({ webSearch: false, webFetch: false, knowledge: false, semanticSearch: false }).filter((t) => t.name.startsWith('Browser'))).toEqual([]);
  });

  it('liest und bedient Harmloses im automatischen Modus ohne Rückfrage', async () => {
    const t = setup([{ tools: [{ name: 'BrowserRead', arguments: { tab: 't2' } }] }, click, 'fertig']);
    await t.agent.send('los');
    expect(t.asked).toEqual([]);
    expect(t.ops()).toEqual(['read', 'check', 'act']);
    expect(t.calls[2]![1]).toMatchObject({ action: 'click', ref: 'e1', ticket: undefined });
    expect(t.results()).toEqual(['<webseite>Inhalt</webseite>', 'geklickt']);
  });

  it('fragt bei Kritischem immer, auch automatisch und trotz Freigabe für die Sitzung', async () => {
    const t = setup([click, click, 'fertig'], { risky: true, decision: { decision: 'allow_session' } });
    await t.agent.send('speichern');
    expect(t.asked).toHaveLength(2);
    expect(t.asked[0]).toMatchObject({ always: true, reason: 'Die Beschriftung klingt nach Speichern.' });
    expect(t.asked[0]!.suggestedRule).toBeUndefined();
    expect(JSON.stringify(t.asked[0]!.preview)).toContain('Speichern');
    // Der Nutzer liest die Beschriftung, nicht die Kennung
    expect(t.asked[0]!.title).toContain('Speichern');
    expect(t.asked[0]!.title).not.toContain('e1');
    expect(t.calls.filter((c) => c[0] === 'act')[0]![1].ticket).toBe('T-1');
  });

  it('führt nach einer Ablehnung nichts aus', async () => {
    const t = setup([click, 'gut'], { risky: true, decision: { decision: 'deny' } });
    await t.agent.send('speichern');
    expect(t.ops()).not.toContain('act');
  });

  it('lehnt Kritisches ohne Nutzer ab (geplante Aufgabe)', async () => {
    const t = setup([click, 'gut'], { risky: true });
    await t.agent.send('speichern', { unattended: true });
    expect(t.asked).toEqual([]);
    expect(t.ops()).not.toContain('act');
    expect(t.results()[0]).toContain('muss der Nutzer zustimmen');
    // Auch ein Host ohne Oberfläche stimmt dem nicht zu
    const auto = setup([click, 'gut'], { risky: true, host: autoHost });
    await auto.agent.send('speichern');
    expect(auto.ops()).not.toContain('act');
  });

  it('fragt im Modus „Nachfragen“ vor Änderungen, nicht vor Lesen und Scrollen', async () => {
    const t = setup([{ tools: [{ name: 'BrowserRead', arguments: {} }] }, { tools: [{ name: 'BrowserAct', arguments: { action: 'scroll' } }] }, { tools: [{ name: 'BrowserWrite', arguments: { ref: 'e2', markdown: '# Hallo' } }] }, 'fertig'], { mode: 'ask' });
    await t.agent.send('los');
    expect(t.asked.map((a) => a.toolName)).toEqual(['BrowserWrite']);
    expect(JSON.stringify(t.asked[0]!.preview)).toContain('# Hallo');
    expect(t.calls.at(-1)![1]).toMatchObject({ ref: 'e2', mode: 'cursor' });
  });

  it('erlaubt im Planmodus nur Lesen und Scrollen', async () => {
    const t = setup([{ tools: [{ name: 'BrowserRead', arguments: {} }] }, click, { tools: [{ name: 'BrowserWrite', arguments: { ref: 'e2', markdown: 'x' } }] }, { tools: [{ name: 'BrowserAct', arguments: { action: 'scroll' } }] }, 'fertig'], { mode: 'plan' });
    await t.agent.send('los');
    expect(t.calls.filter((c) => c[0] === 'write')).toEqual([]);
    expect(t.calls.filter((c) => c[0] === 'act').map((c) => c[1].action)).toEqual(['scroll']);
  });

  it('fragt für ein ganzes Formular einmal und zeigt dabei alle Werte', async () => {
    const t = setup([{ tools: [{ name: 'BrowserFill', arguments: { fields: [{ ref: 'e1', value: 'Kiel' }, { ref: 'e2', value: true }] } }] }, 'fertig'], { mode: 'ask' });
    await t.agent.send('los');
    expect(t.asked.map((a) => a.toolName)).toEqual(['BrowserFill']);
    expect(t.calls.at(-1)).toEqual(['fill', { fields: [{ ref: 'e1', value: 'Kiel' }, { ref: 'e2', value: 'ja' }], tab: undefined }]);
  });

  it('speichert eine Tabelle als CSV, ohne dass Inhalte zu Formeln werden', async () => {
    const table = { title: 'Aufträge', lang: 'de', head: ['Nr.', 'Kunde', 'Betrag'], rows: [['1', '=1+1', '1.000,50 €'], ['2', 'A; B', '20,00 €']], pages: 2 };
    const t = setup([{ tools: [{ name: 'BrowserTable', arguments: { path: 'a.csv', next: 'Weiter' } }] }, 'fertig'], { table });
    await t.agent.send('los');
    expect(t.calls).toEqual([['collect', { next: 'Weiter', table: undefined, tab: undefined }]]);
    expect(t.results()[0]).toContain('2 Zeilen von 2 Seiten');
    expect(t.results()[0]).toContain('Summe Betrag: 1.020,50 €');
    expect(await t.fs.readText('a.csv')).toContain(`1;"'=1+1";1000,5\r\n2;"A; B";20`);
  });

  it('zeigt Bilder nur Modellen, die sehen können', async () => {
    const t = setup([{ tools: [{ name: 'BrowserRead', arguments: { what: 'image' } }] }, 'fertig']);
    await t.agent.send('los');
    expect(t.results()[0]).toContain('keine Bilder sehen');
    expect(t.ops()).toEqual([]);
  });

  it('lädt eine Datei per BrowserDownload in den Arbeitsordner herunter', async () => {
    const t = setup([{ tools: [{ name: 'BrowserDownload', arguments: { ref: 'e7', path: 'Downloads/' } }] }, 'fertig']);
    await t.agent.send('herunterladen');
    expect(t.ops()).toEqual(['check', 'download']);
    expect(await t.fs.readText('Downloads/bericht.csv')).toBe('A;B\n1;2\n');
    expect(t.results()[0]).toContain('Downloads/bericht.csv aus dem Browser gespeichert');
  });

  it('fragt bei BrowserUpload immer nach und übergibt Base64-Dateien aus dem Arbeitsordner', async () => {
    const t = setup([{ tools: [{ name: 'BrowserUpload', arguments: { ref: 'e9', path: 'brief.txt' } }] }, 'fertig'], { risky: true });
    await t.fs.writeFile('brief.txt', 'Hallo Portal');
    await t.agent.send('hochladen');
    expect(t.asked).toHaveLength(1);
    expect(t.asked[0]!.always).toBe(true);
    expect(t.asked[0]!.toolName).toBe('BrowserUpload');
    const up = t.calls.find((c) => c[0] === 'upload');
    expect(up).toBeTruthy();
    expect(up![1].ticket).toBe('T-1');
    expect(up![1].files).toHaveLength(1);
    expect(up![1].files[0].name).toBe('brief.txt');
    expect(atob(up![1].files[0].data)).toBe('Hallo Portal');
  });

  it('lehnt BrowserUpload im automatischen Modus ohne Nutzer ab', async () => {
    const t = setup([{ tools: [{ name: 'BrowserUpload', arguments: { ref: 'e9', path: 'brief.txt' } }] }, 'fertig'], { risky: true });
    await t.fs.writeFile('brief.txt', 'Geheim');
    await t.agent.send('hochladen', { unattended: true });
    expect(t.ops()).not.toContain('upload');
    expect(t.results()[0]).toContain('muss der Nutzer zustimmen');
  });
});

describe('Werte aus Webtabellen', () => {
  it('erkennt deutsche und englische Zahlen, Prozente und Daten', () => {
    expect(parseNumber('1.145,50 €', false)).toEqual({ value: 1145.5, unit: '€', decimals: 2 });
    expect(parseNumber('-3,5 %', false)).toMatchObject({ value: -3.5, unit: '%' });
    expect(parseNumber('$1,145.50', true)).toMatchObject({ value: 1145.5, unit: '$' });
    for (const text of ['1.14', '0431 5550', '12.10.2026', 'A-17', '1,2,3']) expect(parseNumber(text, false), text).toBeNull();
    expect(typedColumn('Datum', ['01.09.2026', ''], false)).toEqual({ kind: 'date', cells: ['2026-09-01', ''] });
    expect(typedColumn('Quote', ['12,5 %'], false).cells).toEqual([{ v: 0.125, z: '0.0%' }]);
  });

  it('lässt Nummern, gemischte Währungen und unklare Spalten als Text', () => {
    expect(typedColumn('Kundennummer', ['1001', '1002'], false).kind).toBe('text');
    expect(typedColumn('Betrag', ['1 €', '1 $'], false).kind).toBe('text');
    expect(typedColumn('Menge', ['1', 'ca. 2'], false).kind).toBe('text');
    expect(typedColumn('Datum', ['31.02.2026'], false).kind).toBe('text');
  });
});
