import { createDocumentService } from '@bh/documents';
import { describe, expect, it } from 'vitest';
import { extractUpload } from '../src/agent/features/upload';

const documents = createDocumentService();
const buf = (bytes: Uint8Array): ArrayBuffer => bytes.slice().buffer;
const enc = (s: string) => buf(new TextEncoder().encode(s));

describe('extractUpload', () => {
  it('liest Textdateien', async () => {
    const r = await extractUpload({ documents }, { name: 'notiz.txt', data: enc('Hallo Welt\nZeile 2') });
    expect(r).toEqual({ text: 'Hallo Welt\nZeile 2', kind: 'text', truncated: false });
  });

  it('kürzt lange Texte auf 60 000 Zeichen', async () => {
    const r = await extractUpload({ documents }, { name: 'lang.md', data: enc('a'.repeat(70_000)) });
    expect(r.text).toHaveLength(60_000);
    expect(r.truncated).toBe(true);
  });

  it('liest Word-Dokumente', async () => {
    const docx = await documents.create({ format: 'docx', markdown: '# Angebot\n\nPreis: 100 Euro' });
    const r = await extractUpload({ documents }, { name: 'Angebot.docx', data: buf(docx) });
    expect(r.kind).toBe('docx');
    expect(r.text).toContain('Preis: 100 Euro');
    expect(r.truncated).toBe(false);
  });

  it('liest PDFs und nennt die Seitenzahl', async () => {
    const pdf = await documents.create({ format: 'pdf', markdown: '# Angebot\n\nPreis: 100 Euro' });
    const r = await extractUpload({ documents }, { name: 'Angebot.pdf', data: buf(pdf) });
    expect(r.kind).toBe('pdf');
    expect(r.text).toContain('Preis');
    expect(r.pages).toBeGreaterThanOrEqual(1);
  });

  it('lehnt unbekannte Binärdateien mit Grund ab', async () => {
    const bin = new Uint8Array(64).map((_, i) => (i % 7 === 0 ? 0 : i));
    await expect(extractUpload({ documents }, { name: 'daten.bin', data: buf(bin) })).rejects.toThrow(/daten\.bin.*kein Text/);
    await expect(extractUpload({}, { name: 'daten.bin', data: buf(bin) })).rejects.toThrow(/kein Text/);
  });

  it('lehnt leere und zu große Dateien ab', async () => {
    await expect(extractUpload({ documents }, { name: 'leer.txt', data: new ArrayBuffer(0) })).rejects.toThrow(/leer/);
    await expect(extractUpload({ documents }, { name: 'gross.txt', data: new ArrayBuffer(25 * 1024 * 1024 + 1) })).rejects.toThrow(/25 MB/);
  });

  it('meldet Scans ohne Textebene', async () => {
    const scan = { ...documents, extract: async () => ({ kind: 'pdf' as const, text: '  ', needsOcr: true, pageCount: 3 }) };
    const pdf = await documents.create({ format: 'pdf', markdown: 'x' });
    await expect(extractUpload({ documents: scan }, { name: 'Angebot.pdf', data: buf(pdf) })).rejects.toThrow('Aus Angebot.pdf lässt sich kein Text gewinnen (vermutlich ein Scan).');
  });

  it('Bilder über Texterkennung, sonst Ablehnung', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    let seen = '';
    const ocr = async (_b64: string, mime: string) => ((seen = mime), { text: 'Rechnung 42' });
    const r = await extractUpload({ documents, ocr }, { name: 'foto.png', data: buf(png) });
    expect(r).toEqual({ text: 'Rechnung 42', kind: 'image', truncated: false });
    expect(seen).toBe('image/png');
    await expect(extractUpload({ documents }, { name: 'foto.png', data: buf(png) })).rejects.toThrow(/Texterkennung/);
  });
});
