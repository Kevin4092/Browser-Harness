import { Document, Packer, Paragraph, TextRun } from 'docx';
import JSZip from 'jszip';
import { degrees, PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { createDocumentService } from '../src/index.js';
import { jpegOrientation, parsePageList } from '../src/pdf-pages.js';
import { makePdf } from './helpers.js';

const svc = createDocumentService();
const enc = (s: string) => new TextEncoder().encode(s);
const pageTexts = async (b: Uint8Array) => (await svc.extract(b, 'x.pdf')).pages!.map((p) => p.text.trim());
const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));

describe('PDF-Seiten', () => {
  it('versteht Seitenangaben und meldet Fehler', () => {
    expect(parsePageList('1-3,5,8-', 9)).toEqual([1, 2, 3, 5, 8, 9]);
    expect(parsePageList('3-1', 5)).toEqual([3, 2, 1]);
    expect(parsePageList('-2', 5)).toEqual([1, 2]);
    expect(parsePageList('', 2)).toEqual([1, 2]);
    expect(() => parsePageList('7', 5)).toThrow(/Seite 7 gibt es nicht/);
    expect(() => parsePageList('0', 5)).toThrow(/Seite 0/);
    expect(() => parsePageList('a', 5)).toThrow(/keine gültige Angabe/);
    expect(() => parsePageList(',', 5)).toThrow(/nichts ausgewählt/);
  });

  it('führt zusammen, sortiert um, wiederholt Seiten und nimmt Bilder auf', async () => {
    const a = await makePdf([['A1'], ['A2'], ['A3']]);
    const b = await makePdf([['B1']]);
    const r = await svc.assemblePdf!({ sources: [{ name: 'a.pdf', bytes: a, pages: '3,1,1' }, { name: 'b.pdf', bytes: b }, { name: 'c.png', bytes: png }] });
    expect(r.files[0]!.pages).toBe(5);
    expect((await pageTexts(r.files[0]!.bytes)).slice(0, 4)).toEqual(['A3', 'A1', 'A1', 'B1']);
  });

  it('dreht zusätzlich zur vorhandenen Drehung und beschriftet gedrehte Seiten', async () => {
    const src = await PDFDocument.load(await makePdf([['Quer'], ['Hoch']]));
    src.getPage(0).setRotation(degrees(270));
    const r = await svc.assemblePdf!({ sources: [{ name: 'a.pdf', bytes: await src.save(), rotate: 180 }], pageNumbers: true, stamp: 'ENTWURF ✓' });
    const out = await PDFDocument.load(r.files[0]!.bytes);
    expect(out.getPages().map((p) => p.getRotation().angle)).toEqual([90, 180]);
    const text = (await svc.extract(r.files[0]!.bytes, 'x.pdf')).text;
    expect(text).toContain('Seite 1 von 2');
    expect(text).toContain('Seite 2 von 2');
    await expect(svc.assemblePdf!({ sources: [{ name: 'a.pdf', bytes: await makePdf([['x']]), rotate: 45 }] })).rejects.toThrow(/90, 180 oder 270/);
  });

  it('teilt auf und behält Formularinhalte als festen Text', async () => {
    const form = await svc.fillPdfForm!(await makePdf([['Antrag'], ['Seite zwei'], ['Seite drei']], true), { Name: 'Erika Muster' });
    const r = await svc.assemblePdf!({ sources: [{ name: 'antrag.pdf', bytes: form }], splitEvery: 2 });
    expect(r.files.map((f) => f.pages)).toEqual([2, 1]);
    expect((await pageTexts(r.files[0]!.bytes))[0]).toContain('Erika Muster');
    expect(r.warnings.join()).toMatch(/nicht mehr ausfüllbar/);
    await expect(svc.assemblePdf!({ sources: [{ name: 'x.txt', bytes: enc('hallo') }] })).rejects.toThrow(/weder PDF noch/);
  });

  it('liest die Ausrichtung aus EXIF und verträgt abgeschnittene Dateien', () => {
    const tiff = [0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0];
    const app1 = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
    const jpg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0, app1.length + 2, ...app1, 0xff, 0xda, 0, 2]);
    expect(jpegOrientation(jpg)).toBe(6);
    for (let n = 0; n < jpg.length; n++) expect([1, 6]).toContain(jpegOrientation(jpg.slice(0, n)));
  });
});

describe('Tabellen als Datensätze', () => {
  it('formatiert Datum, Uhrzeit und Zahlen deutsch', async () => {
    const ws = XLSX.utils.aoa_to_sheet([['Name', 'Datum', 'Betrag', 'PLZ', 'Aktiv', 'Name']]);
    Object.assign(ws, {
      A2: { t: 's', v: 'Erika' },
      B2: { t: 'n', v: 46380, z: 'dd/mm/yyyy' },
      C2: { t: 'n', v: 1234.5, z: '#,##0.00 "€"' },
      D2: { t: 'n', v: 1067, z: '00000' },
      E2: { t: 'b', v: true },
      F2: { t: 's', v: 'zweite' },
      A4: { t: 's', v: 'Max' },
      C4: { t: 'n', v: 3.5 },
    });
    ws['!ref'] = 'A1:F4';
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Kunden');
    const bytes = new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
    const t = await svc.readTable!(bytes, 'k.xlsx', 'kunden');
    expect(t.rows).toEqual([
      { Name: 'Erika', Datum: '24.12.2026', Betrag: '1.234,50 €', PLZ: '01067', Aktiv: 'ja' },
      { Name: 'Max', Datum: '', Betrag: '3,5', PLZ: '', Aktiv: '' },
    ]);
    expect(t.warnings.join()).toMatch(/„Name“ kommt mehrfach vor/);
    await expect(svc.readTable!(bytes, 'k.xlsx', 'fehlt')).rejects.toThrow(/Vorhanden: Kunden/);
  });

  it('CSV: führende Nullen und deutsche Zahlen bleiben Text', async () => {
    const t = await svc.readTable!(enc('Name;PLZ;Betrag;Datum\nJörg;01067;1.234,50;01.02.2026\n'), 'k.csv');
    expect(t.rows).toEqual([{ Name: 'Jörg', PLZ: '01067', Betrag: '1.234,50', Datum: '01.02.2026' }]);
    await expect(svc.readTable!(enc('Name;PLZ\n'), 'k.csv')).rejects.toThrow(/keine Datensätze/);
  });
});

const run = (t: string, rPr = '') => `<w:r>${rPr}<w:t xml:space="preserve">${t}</w:t></w:r>`;
const field = (code: string, shown: string) =>
  `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${code} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run(shown, '<w:rPr><w:b/></w:rPr>')}<w:r><w:fldChar w:fldCharType="end"/></w:r>`;

/** Echte Word-Datei, deren Textkörper durch eigenes XML ersetzt ist */
async function template(body: string): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph('ERSATZ')] }] })));
  const xml = await zip.file('word/document.xml')!.async('string');
  zip.file('word/document.xml', xml.replace(/<w:p>.*ERSATZ.*?<\/w:p>/s, body));
  return zip.generateAsync({ type: 'uint8array' });
}
const docXml = async (b: Uint8Array) => (await JSZip.loadAsync(b)).file('word/document.xml')!.async('string');

describe('Vorlagen', () => {
  it('füllt Platzhalter über mehrere Runs und behält die Formatierung', async () => {
    const doc = new Document({
      sections: [{ children: [new Paragraph({ children: [new TextRun('Hallo {{Vor'), new TextRun({ text: 'name}}', bold: true }), new TextRun(' {{ Nachname }}, bis {{Datum}}!')] }), new Paragraph('Er sagte «Guten Tag».')] }],
    });
    const bytes = new Uint8Array(await Packer.toBuffer(doc));
    expect(await svc.listPlaceholders!(bytes, 'docx')).toEqual(expect.arrayContaining(['Vorname', 'Nachname', 'Datum']));
    // Eingesetzter Text, der selbst wie ein Platzhalter aussieht, wird nicht noch einmal ersetzt
    const r = await svc.fillTemplate!(bytes, 'docx', { vorname: '{{Nachname}}', NACHNAME: 'Müller & <Co>' });
    expect(r.missing).toEqual(['Datum']);
    const text = (await svc.extract(r.bytes, 'x.docx')).text.replace(/[\\*]/g, '');
    expect(text).toContain('Hallo {{Nachname}} Müller & <Co>, bis {{Datum}}!');
    expect(text).toContain('«Guten Tag»');
  });

  it('versteht Seriendruckfelder, Umbrüche und leere Adresszeilen', async () => {
    const bytes = await template(
      `<w:p><w:fldSimple w:instr=" MERGEFIELD Firma ">${run('«Firma»')}</w:fldSimple></w:p>` +
        `<w:p>${field('MERGEFIELD "Straße Nr" \\* MERGEFORMAT', '«Straße_Nr»')}</w:p>` +
        `<w:p>${run('{{Zusatz}}')}</w:p><w:p>${run('Ende')}</w:p>` +
        `<w:p>${field('PAGE', '1')}</w:p>`,
    );
    const r = await svc.fillTemplate!(bytes, 'docx', { Firma: 'ACME', Straße_Nr: 'Weg 1\nHinterhaus', Zusatz: '' });
    const xml = await docXml(r.bytes);
    expect(r.missing).toEqual([]);
    expect(xml).not.toContain('MERGEFIELD');
    expect(xml).toContain('PAGE');
    expect(xml).toMatch(/<w:b\/>.*Weg 1.*<w:br\/>.*Hinterhaus/s);
    expect(xml.match(/<w:p[ >]/g)).toHaveLength(4);
    expect(r.warnings).toEqual([]);
  });

  it('warnt bei Bedingungsfeldern und löst die Verbindung zur Datenquelle', async () => {
    const nested = `<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> IF </w:instrText></w:r>${field('MERGEFIELD Anrede', 'Frau')}<w:r><w:instrText> = "Frau" "e" "er" </w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p><w:p>${run('{{Name}}')}</w:p>`;
    const zip = await JSZip.loadAsync(await template(nested));
    const settings = await zip.file('word/settings.xml')!.async('string');
    zip.file('word/settings.xml', settings.replace('</w:settings>', '<w:mailMerge><w:query w:val="SELECT"/><w:dataSource r:id="rId1"/></w:mailMerge></w:settings>'));
    const r = await svc.fillTemplate!(await zip.generateAsync({ type: 'uint8array' }), 'docx', { Name: 'X', Anrede: 'Frau' });
    expect(r.warnings.join()).toMatch(/Bedingungsfelder/);
    expect(await docXml(r.bytes)).toContain('MERGEFIELD Anrede');
    expect(await (await JSZip.loadAsync(r.bytes)).file('word/settings.xml')!.async('string')).not.toContain('mailMerge');
  });

  it('füllt PDF-Formulare nach Feldnamen', async () => {
    const r = await svc.fillTemplate!(await makePdf([['Antrag']], true), 'pdf', { name: 'Erika', Land: 'Schweiz' });
    expect(r.missing).toEqual(expect.arrayContaining(['Zustimmung', 'Anrede']));
    const fields = await svc.listPdfFormFields!(r.bytes);
    expect(fields.find((f) => f.name === 'Name')!.value).toBe('Erika');
    expect(String(fields.find((f) => f.name === 'Land')!.value)).toBe('Schweiz');
    await expect(svc.fillTemplate!(await makePdf([['x']]), 'pdf', {})).rejects.toThrow(/keine ausfüllbaren/);
  });
});

describe('Archive', () => {
  it('entpackt sicher: kein Ausbruch, keine Programme, alte Umlaute lesbar', async () => {
    const zip = new JSZip();
    zip.file('Ordner/Bericht.txt', 'ok');
    zip.file('../../böse.txt', 'x');
    zip.file('setup.EXE', 'MZ');
    zip.file('__MACOSX/._a', 'x');
    zip.file('Frage?.txt', 'y');
    const r = await svc.unpack!(await zip.generateAsync({ type: 'uint8array' }), 'a.zip');
    expect(r.files.map((f) => f.path).sort()).toEqual(['Frage_.txt', 'Ordner/Bericht.txt']);
    expect(r.skipped.map((s) => s.reason).sort()).toEqual(['Pfad zeigt aus dem Zielordner heraus', 'ausführbare Datei']);

    // Windows schreibt Namen in CP850 (ü = 0x81) und ohne UTF-8-Kennung
    const old = await new JSZip().file('Pr_fung.txt', 'z').generateAsync({ type: 'uint8array' });
    old.forEach((c, i) => c === 0x5f && old[i - 1] === 0x72 && (old[i] = 0x81));
    expect((await svc.unpack!(old, 'alt.zip')).files.map((f) => f.path)).toEqual(['Prüfung.txt']);
  });

  it('meldet verschlüsselte und kaputte Archive verständlich', async () => {
    const plain = await new JSZip().file('a.txt', 'x').generateAsync({ type: 'uint8array' });
    const locked = plain.slice();
    for (let i = 0; i + 4 < locked.length; i++) {
      if (locked[i] !== 0x50 || locked[i + 1] !== 0x4b) continue;
      if (locked[i + 2] === 3 && locked[i + 3] === 4) locked[i + 6]! |= 1;
      if (locked[i + 2] === 1 && locked[i + 3] === 2) locked[i + 8]! |= 1;
    }
    await expect(svc.unpack!(locked, 'a.zip')).rejects.toThrow(/Kennwort/);
    await expect(svc.unpack!(enc('kein zip'), 'a.zip')).rejects.toThrow(/kein lesbares ZIP/);
  });

  it('packen und auflisten passen zusammen', async () => {
    const bytes = await svc.pack!([{ path: 'Ä/ü.txt', bytes: enc('hallo') }, { path: 'b.txt', bytes: enc('') }]);
    expect(await svc.listArchive!(bytes)).toEqual([{ path: 'Ä/ü.txt', size: 5 }, { path: 'b.txt', size: 0 }]);
    expect(new TextDecoder().decode((await svc.unpack!(bytes, 'x.zip')).files[0]!.bytes)).toBe('hallo');
  });

  it('holt Anhänge aus E-Mails, ohne eingebettete Logos', async () => {
    const eml = [
      'From: a@x.test', 'To: b@x.test', 'Subject: Rechnung', 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary="M"', '',
      '--M', 'Content-Type: multipart/related; boundary="R"', '', '--R', 'Content-Type: text/html', '', '<img src="cid:logo">',
      '--R', 'Content-Type: image/png; name="logo.png"', 'Content-ID: <logo>', 'Content-Disposition: inline; filename="logo.png"', 'Content-Transfer-Encoding: base64', '', Buffer.from(png).toString('base64'), '--R--',
      '--M', 'Content-Type: text/csv; name="../werte.csv"', 'Content-Disposition: attachment; filename="../werte.csv"', '', 'a;b', '--M--', '',
    ].join('\r\n');
    const r = await svc.unpack!(enc(eml), 'mail.eml');
    expect(r.files.map((f) => f.path)).toEqual(['.._werte.csv']);
    expect(r.skipped).toEqual([{ name: 'logo.png', reason: 'im Text eingebettetes Bild' }]);
  });
});
