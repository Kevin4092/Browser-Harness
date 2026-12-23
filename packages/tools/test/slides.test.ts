import { Agent, autoHost, MemoryTextCache, type OfficeTemplates, type Services } from '@bh/agent-core';
import { createDocumentService } from '@bh/documents';
import { MemoryFs } from '@bh/fs';
import { profileFor, ScriptedModel } from '@bh/model-client';
import { describe, expect, it } from 'vitest';
import { createDefaultTools, rangeText } from '../src/index.js';
import { parsePageList } from '../src/util.js';

const documents = createDocumentService();
type Call = { name: string; arguments: Record<string, unknown> };
const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));

async function run(fs: MemoryFs, calls: Call[], o: { vision?: boolean; services?: Partial<Services> } = {}) {
  const sheets: (number[] | undefined)[] = [];
  const docs = { ...documents, renderPdfSheet: async (_: Uint8Array, opts?: { pages?: number[] }) => (sheets.push(opts?.pages), { images: ['data:image/jpeg;base64,AAAA'], shown: opts?.pages ?? [1, 2], pageCount: 9 }) };
  const agent = new Agent({
    model: new ScriptedModel(calls.map((c) => ({ tools: [c] }))), profile: { ...profileFor('testmodell'), vision: o.vision ?? true }, fs, tools: createDefaultTools(), host: autoHost,
    services: { documents: docs, textCache: new MemoryTextCache(), officePdf: async () => new Uint8Array([1]), ...o.services }, onEvent: () => undefined,
  });
  agent.setMode('auto');
  await agent.send('los');
  const results = agent.state.messages.filter((m) => m.role === 'tool').map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)));
  return { results, sheets, all: JSON.stringify(agent.state.messages) };
}
const text = async (fs: MemoryFs, p: string) => (await documents.extract(await fs.readFile(p), p)).text;
const theme = async (fs: MemoryFs, p: string) => JSON.stringify(((await documents.viewOffice!(await fs.readFile(p), 'pptx')) as { slides: { background: string }[] }).slides.map((s) => s.background));
const DECK = { path: 'a.pptx', format: 'pptx', slides: [{ title: 'Start' }, { title: 'Zwei', bullets: ['a', 'b'] }, { title: 'Drei', bullets: ['c'] }] };

describe('Präsentationen: erstellen, ansehen, umbauen', () => {
  it('erstellt mit Gestaltung und Bild und zeigt dem Modell das Ergebnis', async () => {
    const fs = new MemoryFs('P');
    fs.writeSync('bild.png', PNG);
    const r = await run(fs, [
      { name: 'CreateDocument', arguments: { ...DECK, design: { name: 'nacht' }, slides: [...DECK.slides, { title: 'Bild', image: 'bild.png' }, { title: 'Frei', layout: 'free', elements: [{ x: 0, y: 0, w: 300, h: 300, image: 'bild.png' }] }] } },
      { name: 'CreateDocument', arguments: { ...DECK, path: 'b.pptx', slides: [{ title: 'X', image: 'fehlt.png' }] } },
    ]);
    expect(r.results[0]).toContain('Das Bild zeigt Folien 1–2 von 9');
    expect(r.all).toContain('data:image/jpeg;base64,AAAA');
    expect(r.results[1]).toContain('fehlt.png gibt es nicht');
    expect(await fs.stat('b.pptx')).toBeNull();
  });

  it('SlidesEdit ändert nur die genannten Folien, zeigt sie und holt sie im Editor nach vorn', async () => {
    const fs = new MemoryFs('P');
    const shown: unknown[] = [];
    const r = await run(
      fs,
      [
        { name: 'CreateDocument', arguments: DECK },
        { name: 'SlidesEdit', arguments: { path: 'a.pptx', replace: [{ slide: 3, title: 'Neu', bullets: ['z'] }], insert: [{ after: 1, title: 'Dazwischen', bullets: ['y'] }] } },
        { name: 'SlidesEdit', arguments: { path: 'a.pptx', delete: [9] } },
        { name: 'SlidesEdit', arguments: { path: 'a.pptx' } },
      ],
      { services: { liveOffice: { run: async () => null, showSlide: (...a) => void shown.push(a) } } },
    );
    expect(r.results[1]).toContain('Neu oder geändert: Folie 2, 4');
    expect(r.sheets.at(-1)).toEqual([2, 4]);
    expect(shown).toEqual([['a.pptx', 2]]);
    expect(await text(fs, 'a.pptx')).toMatch(/Start[\s\S]*Dazwischen[\s\S]*Zwei[\s\S]*Neu/);
    expect(r.results[2]).toContain('Folie 9 gibt es nicht');
    expect(r.results[3]).toContain('Gib an, was sich ändern soll');
  });

  it('sagt ehrlich, wenn niemand hingesehen hat', async () => {
    const fs = new MemoryFs('P');
    const blind = await run(fs, [{ name: 'CreateDocument', arguments: DECK }, { name: 'DocumentView', arguments: { path: 'a.pptx' } }], { vision: false });
    for (const x of blind.results) expect(x).toContain('Nicht angesehen (das Modell kann keine Bilder sehen)');
    const broken = await run(fs, [{ name: 'DocumentView', arguments: { path: 'a.pptx', pages: '2-3' } }], { services: { officePdf: async () => Promise.reject(new Error('Editor weg.')) } });
    expect(broken.results[0]).toContain('Nicht angesehen (Editor weg)');
    expect((await run(fs, [{ name: 'DocumentView', arguments: { path: 'a.pptx', pages: '2-3' } }])).sheets).toEqual([[2, 3]]);
  });

  it('liest und schreibt Seitenangaben', () => {
    expect(rangeText([1, 2, 3, 7, 9, 10])).toBe('1–3, 7, 9–10');
    expect(['3', '4,9', '1-3, 7', '2 5'].map((s) => parsePageList(s))).toEqual([[3], [4, 9], [1, 2, 3, 7], [2, 5]]);
    expect([parsePageList('alle'), parsePageList('4, x')]).toEqual([undefined, undefined]);
  });
});

describe('Vorlagen', () => {
  const setup = async () => {
    const pptx = await documents.create({ format: 'pptx', slides: [{ title: 'Muster' }], design: { name: 'nacht' } });
    const other = await documents.create({ format: 'pptx', slides: [{ title: 'Muster' }], design: { name: 'koralle' } });
    const templates: OfficeTemplates = {
      list: async () => [
        { id: '1', name: 'Firmenfolien', kind: 'pptx', standard: true },
        { id: '2', name: 'Messe', kind: 'pptx', standard: false },
      ],
      load: async (id) => (id === '1' ? pptx : other),
    };
    const fs = new MemoryFs('P');
    fs.writeSync('standard.pptx', pptx);
    fs.writeSync('messe.pptx', other);
    return { fs, services: { templates } };
  };

  it('nimmt für neue Präsentationen von selbst die zentrale Standardvorlage', async () => {
    const { fs, services } = await setup();
    const r = await run(fs, [
      { name: 'CreateDocument', arguments: DECK },
      { name: 'CreateDocument', arguments: { ...DECK, path: 'm.pptx', template: 'messe' } },
      { name: 'CreateDocument', arguments: { ...DECK, path: 'k.pptx', template: 'keine' } },
      { name: 'CreateDocument', arguments: { ...DECK, path: 'x.pptx', template: 'gibt es nicht' } },
    ], { services });
    expect(r.results[0]).toContain('Firmenfolien');
    expect(r.results[1]).toContain('Messe');
    expect(r.results[2]).not.toContain('Firmenfolien');
    expect(r.results[3]).toMatch(/Firmenfolien.*Messe/);
    const [a, m, k] = await Promise.all(['a.pptx', 'm.pptx', 'k.pptx'].map((p) => theme(fs, p)));
    expect(new Set([a, m, k]).size).toBe(3);
    expect(await text(fs, 'a.pptx')).not.toContain('Muster');
  });

  it('ein Ausfall des Vorlagenspeichers verhindert das Erstellen nicht', async () => {
    const fs = new MemoryFs('P');
    const services = { templates: { list: async () => Promise.reject(new Error('weg')), load: async () => new Uint8Array() } };
    await run(fs, [{ name: 'CreateDocument', arguments: DECK }], { services });
    expect(await fs.stat('a.pptx')).not.toBeNull();
  });

  it('stellt eine vorhandene Präsentation auf eine Vorlage aus dem Ordner um', async () => {
    const { fs, services } = await setup();
    const r = await run(fs, [{ name: 'CreateDocument', arguments: { ...DECK, template: 'keine' } }, { name: 'SlidesEdit', arguments: { path: 'a.pptx', template: 'messe.pptx' } }], { services });
    expect(r.results[1]).toContain('Folie 1–3');
    expect(await text(fs, 'a.pptx')).toContain('Zwei');
  });
});
