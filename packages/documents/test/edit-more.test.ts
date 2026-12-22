import JSZip from 'jszip';
import { PDFDocument, degrees } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { createDocumentService } from '../src/index.js';

const docs = createDocumentService();
const part = async (b: Uint8Array, name: string) => (await JSZip.loadAsync(b)).file(name)!.async('string');

describe('Word-Kommentare', () => {
  const make = () => docs.create({ format: 'docx', markdown: '# Vertrag\n\nDie Frist beträgt **drei Monate** zum Jahresende.\n\nGerichtsstand ist Köln.' });

  it('hängt Kommentare an die genaue Stelle, auch über Formatgrenzen; der Text bleibt gleich', async () => {
    const before = await make();
    const r = await docs.editOffice!(before, 'docx', { comments: [{ find: 'beträgt drei Mon', text: 'Zu lang?\nBitte prüfen.' }, { find: 'Gerichtsstand ist Köln.', text: 'Besser <Bonn> & Umgebung' }], author: 'Rechts Abteilung' });
    const doc = await docs.extract(r.bytes, 'v.docx');
    expect(doc.text).toBe((await docs.extract(before, 'v.docx')).text);
    expect(doc.comments).toEqual([
      { author: 'Rechts Abteilung', date: expect.any(String), quote: 'beträgt drei Mon', text: 'Zu lang?\nBitte prüfen.' },
      { author: 'Rechts Abteilung', date: expect.any(String), quote: 'Gerichtsstand ist Köln.', text: 'Besser <Bonn> & Umgebung' },
    ]);
    expect((await part(r.bytes, '[Content_Types].xml')).match(/PartName="\/word\/comments\.xml"/g)).toHaveLength(1);
    expect((await part(r.bytes, 'word/_rels/document.xml.rels')).match(/relationships\/comments"/g)).toHaveLength(1);
  });

  it('ergänzt vorhandene Kommentare mit neuer Nummer', async () => {
    const a = await docs.editOffice!(await make(), 'docx', { comments: [{ find: 'Jahresende', text: 'eins' }] });
    const b = await docs.editOffice!(a.bytes, 'docx', { comments: [{ find: 'Jahresende', text: 'zwei' }] });
    expect((await docs.extract(b.bytes, 'v.docx')).comments!.map((c) => [c.quote, c.text])).toEqual([['Jahresende', 'eins'], ['Jahresende', 'zwei']]);
    const ids = [...(await part(b.bytes, 'word/comments.xml')).matchAll(/<w:comment [^>]*w:id="(\d+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(2);
  });

  it('zusammen mit Ersetzungen und Änderungsverfolgung', async () => {
    const r = await docs.editOffice!(await make(), 'docx', { trackChanges: true, replacements: [{ find: 'Köln', replace: 'Bonn' }], comments: [{ find: 'ist Bonn', text: 'geändert' }] });
    expect((await docs.extract(r.bytes, 'v.docx')).comments).toMatchObject([{ quote: 'ist Bonn', text: 'geändert' }]);
  });

  it('unbekannte oder mehrdeutige Stelle ist ein Fehler', async () => {
    await expect(docs.editOffice!(await make(), 'docx', { comments: [{ find: 'gibt es nicht', text: 'x' }] })).rejects.toThrow('steht nicht im Text');
    await expect(docs.editOffice!(await make(), 'docx', { comments: [{ find: 'e', text: 'x' }] })).rejects.toThrow('mal vor');
  });
});

describe('PowerPoint ändern', () => {
  const make = () => docs.create({ format: 'pptx', slides: [{ title: 'Umsatz 2025', bullets: ['Ziel 2025 erreicht', 'Köln wächst'], notes: 'Zahlen 2025 nennen' }, { title: 'Ausblick', bullets: ['Köln bleibt'] }] });
  const text = async (b: Uint8Array) => (await docs.extract(b, 'p.pptx')).text;

  it('ersetzt auf Folien und in Notizen, alles andere bleibt', async () => {
    const before = await make();
    const r = await docs.editOffice!(before, 'pptx', { replacements: [{ find: '2025', replace: '2026', all: true }] });
    expect(await text(r.bytes)).toBe((await text(before)).replaceAll('2025', '2026'));
    expect(r.changes.map((c) => c.where)).toEqual(expect.arrayContaining(['Folie 1', 'Folie 1 (Notizen)']));
    const strip = (x: string) => x.replace(/<a:t>[^<]*<\/a:t>/g, '').replace(/<([\w:]+)((?:\s[^<>]*)?)><\/\1>/g, '<$1$2/>').replace(/\s*\/>/g, '/>');
    expect(strip(await part(r.bytes, 'ppt/slides/slide1.xml'))).toBe(strip(await part(before, 'ppt/slides/slide1.xml')));
  });

  it('nur eine Folie; mehrdeutig und unbekannt sind Fehler', async () => {
    const r = await docs.editOffice!(await make(), 'pptx', { replacements: [{ find: 'Köln', replace: 'Bonn', slide: 2 }] });
    expect(await text(r.bytes)).toMatch(/Köln wächst[\s\S]*Bonn bleibt/);
    await expect(docs.editOffice!(await make(), 'pptx', { replacements: [{ find: 'Köln', replace: 'Bonn' }] })).rejects.toThrow('2-mal vor (Folie 1, 2)');
    await expect(docs.editOffice!(await make(), 'pptx', { replacements: [{ find: 'Mars', replace: 'x' }] })).rejects.toThrow('steht nicht in der Präsentation');
    await expect(docs.editOffice!(await make(), 'pptx', { replacements: [{ find: 'Köln', replace: 'x', slide: 9 }] })).rejects.toThrow('Folie 9 gibt es nicht');
  });

  it('Text über mehrere Runs verteilt, Formatierung der ersten bleibt; warnt bei viel längerem Text', async () => {
    const zip = await JSZip.loadAsync(await make());
    const xml = await zip.file('ppt/slides/slide2.xml')!.async('string');
    const p = '<a:p><a:r><a:rPr b="1"/><a:t>Köln </a:t></a:r><a:r><a:t>blei</a:t></a:r><a:r><a:t>bt groß</a:t></a:r></a:p>';
    zip.file('ppt/slides/slide2.xml', xml.replace(/<a:p>(?:(?!<\/a:p>).)*Köln bleibt.*?<\/a:p>/s, p));
    const r = await docs.editOffice!(await zip.generateAsync({ type: 'uint8array' }), 'pptx', { replacements: [{ find: 'Köln bleibt', replace: 'Bonn & Umgebung bleiben auch weiterhin' }] });
    expect(await part(r.bytes, 'ppt/slides/slide2.xml')).toMatch(/<a:rPr b="1"\/><a:t>Bonn &amp; Umgebung bleiben auch weiterhin<\/a:t><\/a:r><a:r><a:t\s*(?:\/>|><\/a:t>)<\/a:r><a:r><a:t> groß<\/a:t>/);
    expect(r.warnings).toEqual([expect.stringContaining('Folie 2')]);
  });
});

describe('Textebene für Scans', () => {
  it('macht Seiten durchsuchbar, auch gedrehte; Zeilenfolge bleibt', async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage([595, 842]);
    pdf.addPage([595, 842]).setRotation(degrees(90));
    const scan = await pdf.save();
    expect((await docs.extract(scan, 's.pdf')).pagesWithoutText).toEqual([1, 2]);
    const r = await docs.addPdfText!(scan, [{ page: 1, text: '# Mietvertrag\n\nÜbergabe am **1. März** für 1.250,00 €\nZeile drei' }, { page: 2, text: 'Anlage zum Vertrag mit Köln\nzweite Zeile 你好' }]);
    const doc = await docs.extract(r.bytes, 's.pdf');
    expect(doc.pagesWithoutText).toEqual([]);
    expect(doc.pages![0]!.text.split('\n').filter(Boolean)).toEqual(['Mietvertrag', 'Übergabe am 1. März für 1.250,00 €', 'Zeile drei']);
    expect(doc.pages![1]!.text).toContain('Anlage zum Vertrag mit Köln');
  });
});
