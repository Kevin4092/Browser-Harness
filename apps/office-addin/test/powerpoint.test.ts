import { describe, expect, it } from 'vitest';
import { createMockHost, MockPowerPoint } from '../src/office/mock.js';
import { createHostTools } from '../src/tools/index.js';
import { run } from './helpers.js';

describe('PowerPoint-Werkzeuge', () => {
  it('liest, ergänzt und ersetzt', async () => {
    const host = createMockHost('powerpoint');
    const tools = createHostTools(host, 'Vorstellung.pptx');
    const r = await run(tools, 'PptRead');
    expect(r.content).toContain('--- Folie 1 ---');
    expect(r.content).toContain('Titel: Quartalsbericht');
    expect((await run(tools, 'PptRead', { slide: 9 })).content).toMatch(/gibt es nicht/);
    expect((await run(tools, 'PptAddSlide', { title: 'Dank', bullets: ['Fragen?'] })).content).toContain('Folie 3');
    expect((host.powerpoint as MockPowerPoint).deck[2]).toEqual({ title: 'Dank', bullets: ['Fragen?'] });
    expect((await run(tools, 'PptReplaceText', { find: 'Umsatz', replacement: 'Ertrag' })).content).toContain('1 Stelle');
  });
});
