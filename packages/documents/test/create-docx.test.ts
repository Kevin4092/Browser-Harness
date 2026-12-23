import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { addressLines, createDocx } from '../src/create-docx.js';
import { createDocumentService } from '../src/index.js';

const svc = createDocumentService();
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const part = async (bytes: Uint8Array, path: string) => (await (await JSZip.loadAsync(bytes)).file(path)?.async('string')) ?? '';
/** 2000 × 1000 Pixel; für das Einfügen zählt nur der Kopf */
const PNG = new Uint8Array(32);
PNG.set([0x89, 0x50, 0x4e, 0x47]);
new DataView(PNG.buffer).setUint32(16, 2000);
new DataView(PNG.buffer).setUint32(20, 1000);

async function template(): Promise<Uint8Array> {
  const zip = new JSZip();
  const style = (id: string, name: string) => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/></w:style>`;
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml"/></Types>');
  zip.file('word/styles.xml', `<w:styles xmlns:w="${W}">${style('Standard', 'Normal')}${style('berschrift1', 'heading 1')}<w:style w:type="table" w:styleId="Hausraster"><w:name w:val="Table Grid"/></w:style></w:styles>`);
  zip.file('word/document.xml', `<w:document xmlns:w="${W}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="rId7"/></w:sectPr></w:pPr></w:p><w:p><w:r><w:t>Beispieltext</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:left="2000" w:right="1000"/></w:sectPr></w:body></w:document>`);
  return zip.generateAsync({ type: 'uint8array' });
}

const docs = createDocumentService();

describe('Word erzeugen', () => {
  it('nutzt Formatvorlagen statt Direktformatierung und zählt Seiten', async () => {
    const bytes = await createDocx('# Kapitel\n\nText\n\n- Punkt\n\n> Zitat', { title: 'Bericht', subtitle: 'Stand heute' });
    const doc = await part(bytes, 'word/document.xml');
    for (const id of ['Title', 'Subtitle', 'Heading1', 'ListBullet', 'Quote']) expect(doc).toContain(`<w:pStyle w:val="${id}"/>`);
    expect(doc).not.toContain('<w:color ');
    expect(await part(bytes, 'word/styles.xml')).toContain('Montserrat');
    expect(await part(bytes, 'word/footer1.xml')).toMatch(/PAGE[\s\S]*NUMPAGES/);
    expect((await svc.extract(bytes, 'a.docx')).text).toContain('# Kapitel');
  });

  it('wiederholt den Titel nicht als erste Überschrift', async () => {
    const bytes = await createDocx('# Bericht\n\nText', { title: 'Bericht' });
    expect((await svc.extract(bytes, 'a.docx')).text.match(/Bericht/g)).toHaveLength(1);
  });

  it('richtet Zahlenspalten rechts aus und wiederholt die Kopfzeile', async () => {
    const doc = await part(await createDocx('| Ort | Umsatz |\n|---|---|\n| Köln | 1.200,50 € |\n| Bonn | 800 € |'), 'word/document.xml');
    expect(doc).toContain('<w:tblHeader/>');
    expect(doc.match(/w:jc w:val="right"/g)).toHaveLength(3);
  });

  it('bleibt bei dunklem Design auf weißem Papier mit dunkler Schrift', async () => {
    const styles = await part(await createDocx('# A', { design: { name: 'nacht' } }), 'word/styles.xml');
    expect(styles).not.toContain('F4F7FB');
    expect(styles).not.toContain('38BDF8');
  });

  it('bettet Bilder ein, begrenzt auf die Satzbreite, mit Unterschrift', async () => {
    const bytes = await createDocx('![Verlauf](bild.png)', { images: { 'bild.png': PNG } });
    const zip = await JSZip.loadAsync(bytes);
    expect(zip.file('word/media/bh-bild1.png')).not.toBeNull();
    const doc = await part(bytes, 'word/document.xml');
    const [, cx, cy] = /<wp:extent cx="(\d+)" cy="(\d+)"/.exec(doc)!.map(Number);
    expect(cx).toBeLessThanOrEqual(9298 * 635);
    expect(cx! / cy!).toBeCloseTo(2, 2);
    expect(doc).toContain('<w:pStyle w:val="Caption"/>');
  });

  it('lässt fehlende Bilder als Text stehen und lehnt andere Formate ab', async () => {
    expect((await svc.extract(await createDocx('![Logo](logo.png)'), 'a.docx')).text).toContain('logo.png');
    await expect(createDocx('![x](a.gif)', { images: { 'a.gif': new TextEncoder().encode('GIF89a-----') } })).rejects.toThrow(/PNG und JPEG/);
  });

  it('füllt eine Vorlage: ihre Formate und Ränder bleiben, der Beispieltext geht', async () => {
    const bytes = await createDocx('# Kapitel\n\n1. Eins\n\n| A | B |\n|---|---|\n| 1 | 2 |', { title: 'Angebot', template: await template() });
    const doc = await part(bytes, 'word/document.xml');
    expect(doc).not.toContain('Beispieltext');
    expect(doc).toContain('<w:pStyle w:val="berschrift1"/>');
    expect(doc).toContain('<w:tblStyle w:val="Hausraster"/>');
    expect(doc).toContain('w:left="2000"');
    // Kopfzeile aus dem früheren Abschnitt wandert in den letzten
    expect(doc).toContain('headerReference');
    expect(await part(bytes, '[Content_Types].xml')).not.toContain('template.main');
    expect(await part(bytes, 'word/styles.xml')).toContain('w:styleId="Title"');
    expect((await svc.extract(bytes, 'a.docx')).text).toContain('1. Eins');
  });

  it('setzt den Kopf eines Geschäftsbriefs und markiert, was fehlt', async () => {
    const body = 'Sehr geehrte Frau Winter,\n\nanbei das Angebot.\n\nMit freundlichen Grüßen\nHansen GmbH\n[Name]';
    const doc = await part(await createDocx(body, { title: 'Angebot', letter: { from: ['Hansen GmbH', 'Hafenstr. 3', '20457 Hamburg', 'Tel. 040 1234'], to: ['Sonnenkorn GmbH', 'z. H. Frau Winter'], date: '1. Dezember 2026', subject: 'Betreff: Kassen' } }), 'word/document.xml');
    const lines = [...doc.matchAll(/<w:p>.*?<\/w:p>/g)].map((m) => m[0].replace(/<w:br\/>/g, '⏎').replace(/<[^>]+>/g, ''));
    expect(lines.slice(0, 12)).toEqual(['Hansen GmbH', 'Hafenstr. 3', '20457 Hamburg', 'Tel. 040 1234', 'Sonnenkorn GmbH', 'z. H. Frau Winter', '[Straße und Hausnummer]', '[PLZ Ort]', '1. Dezember 2026', 'Kassen', 'Sehr geehrte Frau Winter,', 'anbei das Angebot.']);
    expect(lines[12]).toBe('Mit freundlichen Grüßen⏎Hansen GmbH⏎[Name]');
    expect(doc.match(/w:highlight/g)).toHaveLength(3);
    expect(addressLines(['A GmbH', '10115 Berlin'], 'x')).toEqual(['A GmbH', '[Straße und Hausnummer]', '10115 Berlin']);
    expect(addressLines(undefined, 'Empfänger')).toEqual(['[Empfänger]', '[Straße und Hausnummer]', '[PLZ Ort]']);
  });

  it('behält kurze Zeilen und verbindet umbrochenen Fließtext', async () => {
    const long = 'Dieser Satz ist so lang, dass ihn ein Editor von selbst am Zeilenende umbrochen hat';
    const doc = await part(await createDocx(`Zeile eins\nZeile zwei<br>drei\n\n${long}\nund hier weitergeht.`), 'word/document.xml');
    expect(doc.match(/<w:br\/>/g)).toHaveLength(2);
    expect(doc.replace(/<[^>]+>/g, '')).toContain(`${long} und hier`);
  });

  it('gibt jeder Spalte Platz für ihr längstes Wort', async () => {
    const doc = await part(await createDocx(`| Pos. | Leistung | Menge | Gesamtpreis |\n|---|---|---|---|\n| 1 | ${'sehr lange Beschreibung '.repeat(5)} | 3 | 5,00 € |`), 'word/document.xml');
    const widths = [...doc.matchAll(/gridCol w:w="(\d+)"/g)].map((m) => Number(m[1]));
    expect(widths[2]).toBeGreaterThan(1000);
    expect(widths[3]).toBeGreaterThan(1700);
  });

  it('meldet eine unbrauchbare Vorlage', async () => {
    await expect(createDocx('x', { template: new Uint8Array([1, 2, 3]) })).rejects.toThrow(/keine Word-Datei/);
  });

  it('ergänzt in Briefen fehlende Anrede und Grußformel, aber nie doppelt', async () => {
    const text = async (markdown: string) => (await docs.extract(await docs.create({ format: 'docx', markdown, letter: { to: ['Muster GmbH'], subject: 'Angebot' } }), 'x.docx')).text;
    const bare = await text('vielen Dank für Ihr Interesse.');
    expect(bare).toMatch(/Sehr geehrte Damen und Herren,[\s\S]*vielen Dank[\s\S]*Mit freundlichen Grüßen[\s\S]*\[Name\]/);
    const full = await text('Guten Tag Frau Kurz,\n\nanbei das Angebot.\n\nViele Grüße\n\nMia Kern');
    expect(full).not.toMatch(/Sehr geehrte|Mit freundlichen|\[Name\]/);
  });
});
