import { describe, expect, it } from 'vitest';
import { Agent, autoHost, type BrowserService, type Services } from '@bh/agent-core';
import { createDocumentService } from '@bh/documents';
import { MemoryFs } from '@bh/fs';
import { type GatewayClient, profileFor, ScriptedModel } from '@bh/model-client';
import { createDefaultTools } from '../src/index.js';

type Steps = ConstructorParameters<typeof ScriptedModel>[0];
const hit = { title: 'Fahrplan', url: 'https://bahn.example/plan', snippet: 'Züge' };
const page = (markdown: string) => ({ url: hit.url, title: 'Fahrplan', markdown, contentType: 'text/html', truncated: false });

async function run(gateway: Partial<GatewayClient>, steps: Steps, browser = true, documents: unknown = {}) {
  const model = new ScriptedModel(steps);
  const services = { gateway, documents, ...(browser ? { browser: {} as BrowserService } : {}) } as unknown as Services;
  const agent = new Agent({ model, profile: profileFor('testmodell'), fs: new MemoryFs('P'), tools: createDefaultTools({ serverBrowser: true }), host: autoHost, services });
  await agent.send('Schau auf bahn.example nach');
  return { system: String(model.calls[0]!.messages[0]!.content), results: agent.state.messages.filter((m) => m.role === 'tool').map((m) => String(m.content)) };
}
const search: Steps = [{ tools: [{ name: 'WebSearch', arguments: { query: 'Zug' } }] }, 'fertig'];
const fetchIt = (prompt?: string): Steps[number] => ({ tools: [{ name: 'WebFetch', arguments: { url: hit.url, ...(prompt ? { prompt } : {}) } }] });

describe('Wenn die Suche nicht weiterhilft, geht es im Browser weiter', () => {
  it('nennt den Browser bei leerer und bei gestörter Suche', async () => {
    const empty = await run({ webSearch: async () => ({ results: [] }) }, search);
    expect(empty.results[0]).toMatch(/Keine Ergebnisse[\s\S]*BrowserOpen/);
    const down = await run({ webSearch: async () => Promise.reject(new Error('Status 502')) }, search);
    expect(down.results[0]).toMatch(/Status 502[\s\S]*BrowserOpen/);
  });

  it('nennt den Browser, wenn der Abruf scheitert, leer ist oder die Antwort fehlt', async () => {
    const link = `BrowserOpen ("${hit.url}")`;
    expect((await run({ webFetch: async () => Promise.reject(new Error('Status 403')) }, [fetchIt(), 'fertig'])).results[0]).toContain(link);
    expect((await run({ webFetch: async () => page('') }, [fetchIt(), 'fertig'])).results[0]).toContain(link);
    expect((await run({ webFetch: async () => page('Bitte JavaScript einschalten') }, [fetchIt(), 'fertig'])).results[0]).toContain(link);
    const long = page('Impressum und Kontakt. '.repeat(50));
    expect((await run({ webFetch: async () => long }, [fetchIt('Wann?'), 'NICHT AUF DER SEITE. Nur Impressum.', 'fertig'])).results[0]).toContain(link);
    expect((await run({ webFetch: async () => long }, [fetchIt('Wann?'), 'Um 6:03 Uhr.', 'fertig'])).results[0]).not.toContain('BrowserOpen');
  });

  it('liest PDFs aus dem Netz und schickt dafür niemanden in den Browser', async () => {
    const docs = createDocumentService();
    const pdf = async (markdown: string) => ({ ...page(''), url: 'https://amt.example/s%C3%A4tze.pdf', title: '', contentType: 'application/pdf', data: Buffer.from(await docs.create({ format: 'pdf', markdown })).toString('base64') });
    const text = await pdf('# Reisekosten\n\nDie Pauschale beträgt 28 Euro für volle Tage.');
    const ok = (await run({ webFetch: async () => text }, [fetchIt(), 'fertig'], true, docs)).results[0]!;
    expect(ok).toContain('28 Euro');
    expect(ok).toContain('# sätze.pdf');
    expect(ok).not.toContain('BrowserOpen');
    const missing = (await run({ webFetch: async () => text }, [fetchIt('Kilometergeld?'), 'NICHT AUF DER SEITE. Nur Tagessätze.', 'fertig'], true, docs)).results[0]!;
    expect(missing).toContain('andere Quelle');
    expect(missing).not.toContain('BrowserOpen');
    const empty = await pdf('');
    const scan = (await run({ webFetch: async () => empty }, [fetchIt(), 'fertig'], true, docs)).results[0]!;
    expect(scan).toContain('Scan');
    expect(scan).not.toContain('BrowserOpen');
  });

  it('erklärt die Reihenfolge nur, wenn es den Browser gibt', async () => {
    expect((await run({}, ['fertig'])).system).toContain('# Im Internet nachschauen');
    const without = await run({ webSearch: async () => ({ results: [] }) }, search, false);
    expect(without.system).not.toContain('# Im Internet nachschauen');
    expect(without.results[0]).toBe('Keine Ergebnisse für "Zug".');
  });
});
