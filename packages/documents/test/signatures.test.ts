import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { createDocumentService } from '../src/index.js';

const docs = createDocumentService();
const xmlOf = async (b: Uint8Array) => (await JSZip.loadAsync(b)).file('word/document.xml')!.async('string');

describe('Unterschriften', () => {
  it('setzt je zwei nebeneinander und ersetzt selbst gebastelte Zeilen', async () => {
    const b = await docs.create({ format: 'docx', title: 'Vertrag', markdown: '## § 1\n\nText.\n\n&nbsp;\n\nOrt, Datum: ________\n\n__________   __________\n\nNord GmbH', signatures: ['Nord GmbH', 'Süd [Name]', 'Zeuge'] });
    const xml = await xmlOf(b);
    expect(xml).not.toContain('____');
    expect(xml).not.toContain('nbsp');
    expect([...xml.matchAll(/<w:t [^>]*>([^<]*)/g)].map((m) => m[1]).filter(Boolean)).toEqual(['Vertrag', '§ 1', 'Text.', 'Ort, Datum', 'Ort, Datum', 'Nord GmbH', 'Süd ', '[Name]', 'Ort, Datum', 'Zeuge']);
    expect(xml.match(/<w:tr>/g)).toHaveLength(8);
    expect((await docs.viewOffice!(b, 'docx')).type).toBe('docx');
  });

  it('löst HTML-Zeichen auf, außer im Code', async () => {
    const xml = await xmlOf(await docs.create({ format: 'docx', markdown: 'A&nbsp;B &amp; C &ndash; D &foo; `&nbsp;`' }));
    expect(xml).toContain('A\u00a0B &amp; C – D &amp;foo;');
  });
});
