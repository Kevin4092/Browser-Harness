import { GatewayClient } from '@bh/model-client';
import { describe, expect, it } from 'vitest';
import { sealToken } from '../src/auth.js';
import { chunkText, rrf, waitForIndexing } from '../src/knowledge-search.js';
import { BASE, makeApp } from './helpers.js';

/** Fake-Embedding: "Auto" und "Fahrzeug" liegen auf derselben Achse, ohne gemeinsame Wörter. */
function fakeEmbeddings(mode: { fail: boolean } = { fail: false }) {
  const calls: string[][] = [];
  const fetchFn = (async (_u: any, init: any) => {
    if (mode.fail) return new Response('kaputt', { status: 500 });
    const input: string[] = JSON.parse(init.body).input;
    calls.push(input);
    const data = input.map((t, index) => ({
      index,
      embedding: [(t.match(/auto|fahrzeug/gi) ?? []).length, (t.match(/urlaub|ferien/gi) ?? []).length, (t.match(/kantine|essen/gi) ?? []).length, 0.01],
    }));
    return new Response(JSON.stringify({ data }));
  }) as typeof fetch;
  return { fetchFn, calls };
}

function setup(raw: Record<string, any> = {}, deps: Parameters<typeof makeApp>[1] = {}) {
  const m = makeApp(raw, deps);
  const make = (id: string, department = 'Buchhaltung') => {
    const cookie = `bh_session=${sealToken('x'.repeat(40), { user: { id, name: id, department, roles: [] }, exp: Date.now() + 3_600_000 })}`;
    const fetchImpl = ((u: any, init: any = {}) => m.fetchImpl(u, { ...init, headers: { ...(init.headers ?? {}), Cookie: cookie } })) as typeof fetch;
    return new GatewayClient({ baseUrl: BASE, fetchImpl });
  };
  return { ...m, anna: make('anna'), bernd: make('bernd') };
}

describe('Volltextsuche (FTS5)', () => {
  it('findet Wortformen, Präfixe, Umlautvarianten und Schlagworte', async () => {
    const { anna } = setup();
    const kb = await anna.createKnowledgeBase({ name: 'Recht', visibility: 'company' });
    const e = await anna.saveKnowledgeEntry(kb.id, { title: 'Mietvertrag', content: 'Die Kündigungsfristen betragen drei Monate.', tags: ['Immobilien'] });
    await anna.saveKnowledgeEntry(kb.id, { title: 'Reisekosten', content: 'Bahnfahrten zweiter Klasse.' });
    for (const q of ['Kündigungsfrist', 'kuendigungsfristen', 'KÜNDIG', 'Kündigungsfristen Monat', 'mietvertrag', 'immobilie']) {
      const r = (await anna.searchKnowledge(q)).results;
      expect(r.map((x) => x.entryId), q).toEqual([e.id]);
    }
    expect((await anna.searchKnowledge('Kündigungsfrist')).results[0]!.snippet).toContain('drei Monate');
    expect((await anna.searchKnowledge('Raumschiff')).results).toEqual([]);
  });

  it('Index wird bei Änderung und Löschen gepflegt', async () => {
    const { anna } = setup();
    const kb = await anna.createKnowledgeBase({ name: 'K', visibility: 'private' });
    const e = await anna.saveKnowledgeEntry(kb.id, { title: 'Alt', content: 'Zebrastreifen' });
    expect((await anna.searchKnowledge('zebra')).results).toHaveLength(1);
    await anna.saveKnowledgeEntry(kb.id, { title: 'Neu', content: 'Giraffe' }, e.id);
    expect((await anna.searchKnowledge('zebra')).results).toHaveLength(0);
    expect((await anna.searchKnowledge('giraffe')).results).toHaveLength(1);
    expect((await anna.knowledgeEntries(kb.id, 'giraf')).entries).toHaveLength(1);
    await anna.deleteKnowledgeEntry(kb.id, e.id);
    expect((await anna.searchKnowledge('giraffe')).results).toHaveLength(0);
  });

  it('fremde private Sammlungen erscheinen nie', async () => {
    const { anna, bernd } = setup();
    const priv = await anna.createKnowledgeBase({ name: 'Geheim', visibility: 'private' });
    await anna.saveKnowledgeEntry(priv.id, { title: 'Geheimprojekt Falke', content: 'Falke Details' });
    const shared = await anna.createKnowledgeBase({ name: 'Offen', visibility: 'company' });
    await anna.saveKnowledgeEntry(shared.id, { title: 'Falkenhorst', content: 'Öffentlicher Falke' });
    expect((await anna.searchKnowledge('Falke')).results).toHaveLength(2);
    const r = (await bernd.searchKnowledge('Falke')).results;
    expect(r.map((x) => x.baseName)).toEqual(['Offen']);
    expect((await bernd.searchKnowledge('Falke', { baseIds: [priv.id] })).results).toEqual([]);
  });
});

describe('Hybridsuche mit Embeddings', () => {
  it('kombiniert FTS und Vektoren per RRF und findet Sinnverwandtes', async () => {
    const fake = fakeEmbeddings();
    const { anna, ctx } = setup({ embedding: { baseUrl: 'http://emb.test/v1', model: 'fake' } }, { fetch: fake.fetchFn });
    const kb = await anna.createKnowledgeBase({ name: 'Wissen', visibility: 'company' });
    const a = await anna.saveKnowledgeEntry(kb.id, { title: 'Fahrzeug-Leasing', content: 'Das Auto wird über die Firma geleast.' });
    const b = await anna.saveKnowledgeEntry(kb.id, { title: 'Fuhrpark', content: 'Jedes Fahrzeug braucht eine Versicherung.' });
    await anna.saveKnowledgeEntry(kb.id, { title: 'Kantine', content: 'Essen gibt es ab 12 Uhr.' });
    await waitForIndexing(ctx);
    expect(ctx.db.prepare('SELECT COUNT(*) AS n FROM kb_chunks').get()).toEqual({ n: 3 });

    const r = (await anna.searchKnowledge('Auto')).results;
    expect(r.map((x) => x.entryId)).toEqual([a.id, b.id]); // a in beiden Listen, b nur semantisch, Kantine gar nicht
    expect(r[0]!.score).toBeGreaterThan(r[1]!.score);
    expect(r[1]!.snippet).toContain('Versicherung');

    // Änderung: Vektoren werden neu berechnet
    await anna.saveKnowledgeEntry(kb.id, { title: 'Fuhrpark', content: 'Urlaub und Ferien.' }, b.id);
    await waitForIndexing(ctx);
    expect((await anna.searchKnowledge('Auto')).results.map((x) => x.entryId)).toEqual([a.id]);
    // Löschen entfernt Vektoren
    await anna.deleteKnowledgeEntry(kb.id, a.id);
    expect(ctx.db.prepare('SELECT COUNT(*) AS n FROM kb_chunks WHERE entry_id = ?').get(a.id)).toEqual({ n: 0 });
  });

  it('Rechte gelten auch für die Vektorsuche', async () => {
    const fake = fakeEmbeddings();
    const { anna, bernd, ctx } = setup({ embedding: { baseUrl: 'http://emb.test/v1', model: 'fake' } }, { fetch: fake.fetchFn });
    const priv = await anna.createKnowledgeBase({ name: 'Privat', visibility: 'private' });
    await anna.saveKnowledgeEntry(priv.id, { title: 'Dienstwagen', content: 'Fahrzeug und Auto' });
    await waitForIndexing(ctx);
    expect((await anna.searchKnowledge('Auto')).results).toHaveLength(1);
    expect((await bernd.searchKnowledge('Auto')).results).toEqual([]);
  });

  it('Fallback auf reine Volltextsuche, wenn der Embedding-Dienst ausfällt', async () => {
    const mode = { fail: false };
    const fake = fakeEmbeddings(mode);
    const { anna, ctx } = setup({ embedding: { baseUrl: 'http://emb.test/v1', model: 'fake' } }, { fetch: fake.fetchFn });
    const kb = await anna.createKnowledgeBase({ name: 'W', visibility: 'company' });
    await anna.saveKnowledgeEntry(kb.id, { title: 'Auto-Regeln', content: 'Auto Auto' });
    await waitForIndexing(ctx);
    mode.fail = true;
    const r = await anna.searchKnowledge('Auto');
    expect(r.results).toHaveLength(1); // kein Fehler, FTS liefert
    await anna.saveKnowledgeEntry(kb.id, { title: 'Zweiter', content: 'Auto Test' }); // Speichern klappt trotz Ausfall
    await waitForIndexing(ctx);
    expect(ctx.db.prepare('SELECT COUNT(*) AS n FROM kb_chunks').get()).toEqual({ n: 1 });
  });

  it('ohne Embedding-Konfiguration entstehen keine Vektoren', async () => {
    const { anna, ctx } = setup();
    const kb = await anna.createKnowledgeBase({ name: 'W', visibility: 'private' });
    await anna.saveKnowledgeEntry(kb.id, { title: 'A', content: 'Auto' });
    await waitForIndexing(ctx);
    expect(ctx.db.prepare('SELECT COUNT(*) AS n FROM kb_chunks').get()).toEqual({ n: 0 });
  });
});

describe('Bausteine', () => {
  it('zerlegt lange Texte in überlappende Abschnitte', () => {
    const text = 'Wort '.repeat(1500); // 7500 Zeichen
    const chunks = chunkText(text);
    expect(chunks.length).toBeGreaterThanOrEqual(5);
    expect(chunks.every((c) => c.len <= 1500)).toBe(true);
    for (let i = 1; i < chunks.length; i++) expect(chunks[i]!.start).toBeLessThan(chunks[i - 1]!.start + chunks[i - 1]!.len); // Überlappung
    const last = chunks[chunks.length - 1]!;
    expect(last.start + last.len).toBe(text.length);
    expect(chunkText('kurz')).toEqual([{ start: 0, len: 4 }]);
  });

  it('Reciprocal Rank Fusion mit k = 60', () => {
    const s = rrf([['a', 'b'], ['b', 'c']]);
    expect(s.get('b')).toBeCloseTo(1 / 62 + 1 / 61);
    expect(s.get('a')).toBeCloseTo(1 / 61);
    expect(s.get('c')).toBeCloseTo(1 / 62);
  });
});
