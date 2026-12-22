import { describe, expect, it } from 'vitest';
import { Document, Packer, Paragraph, HeadingLevel, TextRun } from 'docx';
import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import { createDocumentService, htmlToMarkdown } from '../src/index.js';
import { makePdf } from './helpers.js';

const svc = createDocumentService();
const enc = new TextEncoder();

describe('detect', () => {
  it('erkennt nach Endung', () => {
    expect(svc.detect('a/b.pdf')).toBe('pdf');
    expect(svc.detect('bericht.DOCX')).toBe('docx');
    expect(svc.detect('x.xlsx')).toBe('xlsx');
    expect(svc.detect('x.xls')).toBe('xlsx');
    expect(svc.detect('x.pptx')).toBe('pptx');
    expect(svc.detect('x.odt')).toBe('odf');
    expect(svc.detect('x.eml')).toBe('email');
    expect(svc.detect('x.msg')).toBe('email');
    expect(svc.detect('x.doc')).toBe('legacy-office');
    expect(svc.detect('x.png')).toBe('image');
    expect(svc.detect('notizen.txt')).toBe('text');
    expect(svc.detect('daten.csv')).toBe('text');
  });
  it('erkennt nach Magic Bytes', () => {
    expect(svc.detect('ohne-endung', enc.encode('%PDF-1.7\n'))).toBe('pdf');
    expect(svc.detect('foto', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('image');
    expect(svc.detect('alt.doc', new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))).toBe('legacy-office');
    expect(svc.detect('m.msg', new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))).toBe('email');
    expect(svc.detect('t.docx', new Uint8Array([0x50, 0x4b, 3, 4]))).toBe('docx');
  });
  it('unterscheidet Text und Binär per Null-Byte', () => {
    expect(svc.detect('daten.bin', new Uint8Array([1, 2, 0, 3]))).toBe('binary');
    expect(svc.detect('daten.dat', enc.encode('hallo welt'))).toBe('text');
  });
});

describe('Text', () => {
  it('liest CSV mit Umlauten in Windows-1252', async () => {
    // "Müller;Größe;Straße" in Windows-1252
    const bytes = new Uint8Array([0x4d, 0xfc, 0x6c, 0x6c, 0x65, 0x72, 0x3b, 0x47, 0x72, 0xf6, 0xdf, 0x65, 0x3b, 0x53, 0x74, 0x72, 0x61, 0xdf, 0x65]);
    const doc = await svc.extract(bytes, 'daten.csv');
    expect(doc.kind).toBe('text');
    expect(doc.text).toBe('Müller;Größe;Straße');
  });
  it('maxChars kürzt mit Hinweis', async () => {
    const doc = await svc.extract(enc.encode('a'.repeat(1000)), 'x.txt', { maxChars: 100 });
    expect(doc.text.startsWith('a'.repeat(100))).toBe(true);
    expect(doc.text).toContain('gekürzt');
    expect(doc.text).toContain('900');
  });
  it('html wird zu Text', async () => {
    const doc = await svc.extract(enc.encode('<html><head><title>T</title><style>p{}</style></head><body><h1>Hallo</h1><p>Welt &amp; mehr</p></body></html>'), 'a.html');
    expect(doc.text).toContain('# Hallo');
    expect(doc.text).toContain('Welt & mehr');
    expect(doc.text).not.toContain('p{}');
  });
});

describe('PDF', () => {
  it('extrahiert Text pro Seite, Seitenmarken, Metadaten', async () => {
    const bytes = await makePdf([['Rechnung Nr. 4711', 'Betrag: 1.234,56 EUR zahlbar bis Ende des Monats'], ['Zweite Seite mit genügend Text für die Erkennung']]);
    const doc = await svc.extract(bytes, 'r.pdf');
    expect(doc.kind).toBe('pdf');
    expect(doc.pageCount).toBe(2);
    expect(doc.text).toContain('--- Seite 1 ---');
    expect(doc.text).toContain('--- Seite 2 ---');
    expect(doc.text).toContain('Rechnung Nr. 4711');
    expect(doc.text).toContain('Betrag: 1.234,56 EUR');
    expect(doc.pages![0].text.split('\n')[0]).toBe('Rechnung Nr. 4711');
    expect(doc.needsOcr).toBe(false);
    expect(doc.metadata?.['Titel']).toBe('Testdokument');
    expect(doc.metadata?.['Autor']).toBe('Erika Mustermann');
  });
  it('Seitenbereich und leere Seiten (OCR)', async () => {
    const bytes = await makePdf([['Seite eins hat ausreichend Text hier'], [], ['Seite drei hat ebenfalls genug Text']]);
    const all = await svc.extract(bytes, 'a.pdf');
    expect(all.pagesWithoutText).toEqual([2]);
    expect(all.needsOcr).toBe(true);
    const part = await svc.extract(bytes, 'a.pdf', { pages: [3, 3] });
    expect(part.pages).toHaveLength(1);
    expect(part.pageCount).toBe(3);
    expect(part.text).toContain('Seite drei');
    expect(part.text).not.toContain('Seite eins');
  });
  it('renderPdfPages wirft in Node eine klare Meldung', async () => {
    const bytes = await makePdf([['x']]);
    if (typeof OffscreenCanvas === 'undefined') await expect(svc.renderPdfPages!(bytes, [1])).rejects.toThrow(/Browser/);
  });
  it('Formular: auslesen, füllen, flatten', async () => {
    const bytes = await makePdf([['Formular']], true);
    const fields = await svc.listPdfFormFields(bytes);
    expect(fields.map((f) => [f.name, f.type])).toEqual([
      ['Name', 'text'], ['Zustimmung', 'checkbox'], ['Anrede', 'radio'], ['Land', 'dropdown'],
    ]);
    expect(fields.find((f) => f.name === 'Land')!.options).toEqual(['Deutschland', 'Österreich', 'Schweiz']);
    const filled = await svc.fillPdfForm(bytes, { Name: 'Max Müller', Zustimmung: true, Anrede: 'Herr', Land: 'Österreich' });
    const after = await svc.listPdfFormFields(filled);
    expect(after.find((f) => f.name === 'Name')!.value).toBe('Max Müller');
    expect(after.find((f) => f.name === 'Zustimmung')!.value).toBe(true);
    expect(after.find((f) => f.name === 'Anrede')!.value).toBe('Herr');
    expect(after.find((f) => f.name === 'Land')!.value).toBe('Österreich');
    await expect(svc.fillPdfForm(bytes, { Gibtsnicht: 'x' })).rejects.toThrow(/existiert nicht/);
    const flat = await svc.fillPdfForm(bytes, { Name: 'Max' }, true);
    expect(await svc.listPdfFormFields(flat)).toHaveLength(0);
  });
});

describe('DOCX', () => {
  it('liest von docx erzeugte Datei (Überschriften, Liste, Tabelle)', async () => {
    const doc = new Document({
      sections: [{
        children: [
          new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun('Jahresbericht')] }),
          new Paragraph({ children: [new TextRun('Normal und '), new TextRun({ text: 'fett', bold: true })] }),
        ],
      }],
    });
    const bytes = new Uint8Array(await Packer.toArrayBuffer(doc));
    const r = await svc.extract(bytes, 'b.docx');
    expect(r.kind).toBe('docx');
    expect(r.text).toContain('# Jahresbericht');
    expect(r.text).toContain('Normal und **fett**');
  });
  it('Rundreise create → extract', async () => {
    const md = [
      '# Titel', '', 'Ein Absatz mit **fett** und *kursiv* sowie Umlauten äöüß €.', '',
      '## Liste', '', '- Eins', '- Zwei', '  - Unterpunkt', '', '1. Erstens', '2. Zweitens', '',
      '| Name | Wert |', '|---|---|', '| Alpha | 1 |', '| Beta | 2 |', '', '```', 'code();', '```',
    ].join('\n');
    const bytes = await svc.create({ format: 'docx', markdown: md, title: 'Dokumenttitel' });
    const r = await svc.extract(bytes, 'x.docx');
    expect(r.text).toContain('Dokumenttitel');
    expect(r.text).toContain('# Titel');
    expect(r.text).toContain('**fett**');
    expect(r.text).toContain('*kursiv*');
    expect(r.text).toContain('äöüß €');
    expect(r.text).toContain('## Liste');
    expect(r.text).toMatch(/- Eins\n- Zwei/);
    expect(r.text).toContain('1. Erstens');
    expect(r.text).toContain('| Name | Wert |');
    expect(r.text).toContain('| Alpha | 1 |');
    expect(r.text).toContain('code();');
  });
});

describe('PDF erzeugen', () => {
  it('Rundreise mit Umlauten, Listen, Tabelle, Seitenzahlen, unbekannten Zeichen', async () => {
    const long = Array.from({ length: 120 }, (_, i) => `Zeile ${i + 1} mit Text`).join('\n\n');
    const md = `# Bericht\n\nÜbergrößen: äöüß € – „Anführung“ 日本\n\n- Punkt A\n- Punkt B\n\n1. Eins\n2. Zwei\n\n| Spalte | Wert |\n|---|---|\n| X | 42 |\n\n${long}`;
    const bytes = await svc.create({ format: 'pdf', markdown: md, title: 'Mein PDF' });
    const doc = await svc.extract(bytes, 'x.pdf');
    expect(doc.pageCount!).toBeGreaterThan(1);
    expect(doc.text).toContain('Bericht');
    expect(doc.text).toContain('äöüß €');
    expect(doc.text).toContain('Punkt A');
    expect(doc.text).toContain('42');
    expect(doc.text).toContain('Seite 1 / ');
    expect(doc.metadata?.['Titel']).toBe('Mein PDF');
    expect((await PDFDocument.load(bytes)).getPageCount()).toBe(doc.pageCount);
  });
});

describe('XLSX', () => {
  it('liest Blätter, Formeln, Zeilen-/Spaltenbezug', async () => {
    const ws = XLSX.utils.aoa_to_sheet([['Name', 'Menge', 'Preis'], ['Äpfel', 3, 1.5], ['Birnen', 4, 2]]);
    ws['D2'] = { t: 'n', f: 'B2*C2', v: 4.5 };
    const ws2 = XLSX.utils.aoa_to_sheet([['Nur', 'Blatt 2']]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Lager');
    XLSX.utils.book_append_sheet(wb, ws2, 'Zweites');
    ws['!ref'] = 'A1:D3';
    const bytes = new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
    const r = await svc.extract(bytes, 't.xlsx');
    expect(r.kind).toBe('xlsx');
    expect(r.sheets).toEqual([{ name: 'Lager', rows: 3, cols: 4 }, { name: 'Zweites', rows: 1, cols: 2 }]);
    expect(r.text).toContain('| Zeile | A | B | C | D |');
    expect(r.text).toContain('| 2 | Äpfel | 3 | 1.5 | 4.5 (=B2*C2) |');
    const only = await svc.extract(bytes, 't.xlsx', { sheet: 'Zweites' });
    expect(only.text).toContain('Blatt 2');
    expect(only.text).not.toContain('Äpfel');
  });
  it('begrenzt große Blätter', async () => {
    const rows = Array.from({ length: 700 }, (_, i) => [i, `z${i}`]);
    const bytes = await svc.create({ format: 'xlsx', sheets: [{ name: 'Groß', rows }] });
    const r = await svc.extract(bytes, 'g.xlsx');
    expect(r.sheets![0].rows).toBe(700);
    expect(r.text).toContain('weitere 200 Zeilen');
    expect(r.text).toContain('| 500 |');
    expect(r.text).not.toContain('| 501 |');
  });
  it('Rundreise create → extract, Zahlen bleiben Zahlen', async () => {
    const bytes = await svc.create({
      format: 'xlsx',
      sheets: [{ name: 'Umsatz', rows: [['Monat', 'Betrag', 'Bezahlt'], ['Januar', 1234.5, true], ['März', null, false]] }],
    });
    const wb = XLSX.read(bytes, { type: 'array' });
    expect(wb.Sheets['Umsatz']['B2'].t).toBe('n');
    expect(wb.Sheets['Umsatz']['C2'].t).toBe('b');
    const r = await svc.extract(bytes, 'u.xlsx');
    expect(r.text).toContain('Januar');
    expect(r.text).toContain('1234.5');
    expect(r.text).toContain('März');
  });
  it('schreibt Formeln mit Ergebnis, Text mit „=“ bleibt Text', async () => {
    const bytes = await svc.create({
      format: 'xlsx',
      sheets: [
        { name: 'Preise', rows: [['Netto', 'Brutto'], [100, { f: 'A2*1.19' }], [50, { f: 'ROUND(A3*1.19,2)' }], ['Summe', { f: 'SUM(B2:B3)' }]] },
        { name: 'Rest', rows: [[{ f: 'Preise!B4' }, { f: '1/0' }, { f: 'XLOOKUP(1,A1:A1,A1:A1)' }, '=1+1']] },
      ],
    });
    expect((await svc.extract(bytes, 'f.xlsx')).text).toContain('=XLOOKUP(1,A1:A1,A1:A1)');
    const wb = XLSX.read(bytes, { type: 'array', sheetStubs: true });
    expect(wb.Sheets['Preise']['B4']).toMatchObject({ t: 'n', f: 'SUM(B2:B3)', v: 178.5 });
    expect(wb.Sheets['Rest']['A1']).toMatchObject({ v: 178.5 });
    expect(wb.Sheets['Rest']['B1']).toMatchObject({ t: 'e', f: '1/0', w: '#DIV/0!' });
    expect(wb.Sheets['Rest']['C1'].f).toBe('XLOOKUP(1,A1:A1,A1:A1)');
    expect(wb.Sheets['Rest']['D1']).toMatchObject({ t: 's', v: '=1+1' });
    expect(wb.Sheets['Rest']['D1'].f).toBeUndefined();
  });
});

describe('PPTX', () => {
  it('Rundreise create → extract mit Notizen', async () => {
    const bytes = await svc.create({
      format: 'pptx',
      title: 'Quartalsbericht',
      slides: [
        { title: 'Ergebnisse', bullets: ['Umsatz +12 %', 'Kosten & Risiken <stabil>'], notes: 'Hier die Zahlen erläutern' },
        { title: 'Ausblick', bullets: ['Neue Märkte'] },
      ],
    });
    const zip = await JSZip.loadAsync(bytes);
    for (const p of ['[Content_Types].xml', '_rels/.rels', 'ppt/presentation.xml', 'ppt/slideMasters/slideMaster1.xml', 'ppt/slideLayouts/slideLayout1.xml', 'ppt/theme/theme1.xml', 'ppt/slides/slide3.xml', 'ppt/notesSlides/notesSlide1.xml']) {
      expect(zip.file(p), p).toBeTruthy();
    }
    const r = await svc.extract(bytes, 'p.pptx');
    expect(r.kind).toBe('pptx');
    expect(r.pageCount).toBe(3);
    expect(r.pages![0].text).toContain('Quartalsbericht');
    expect(r.pages![1].text).toContain('# Ergebnisse');
    expect(r.pages![1].text).toContain('- Umsatz +12 %');
    expect(r.pages![1].text).toContain('Kosten & Risiken <stabil>');
    expect(r.pages![1].text).toContain('Notizen: Hier die Zahlen erläutern');
    expect(r.text).toContain('--- Folie 3 ---');
    const part = await svc.extract(bytes, 'p.pptx', { pages: [3, 3] });
    expect(part.pages).toHaveLength(1);
    expect(part.text).toContain('Neue Märkte');
  });
});

describe('E-Mail, Bilder, alte Formate, ODF', () => {
  it('liest .eml', async () => {
    const eml = [
      'From: =?UTF-8?Q?Max_M=C3=BCller?= <max@example.com>', 'To: anna@example.com', 'Date: Mon, 10 Nov 2025 10:00:00 +0100',
      'Subject: =?UTF-8?Q?Gr=C3=BC=C3=9Fe?=', 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary="b1"', '',
      '--b1', 'Content-Type: text/plain; charset=utf-8', '', 'Hallo Anna, anbei die Datei.', '',
      '--b1', 'Content-Type: application/pdf; name="r.pdf"', 'Content-Disposition: attachment; filename="r.pdf"',
      'Content-Transfer-Encoding: base64', '', 'JVBERi0xLjQK', '--b1--', '',
    ].join('\r\n');
    const r = await svc.extract(enc.encode(eml), 'm.eml');
    expect(r.kind).toBe('email');
    expect(r.text).toContain('Von: Max Müller <max@example.com>');
    expect(r.text).toContain('An: anna@example.com');
    expect(r.text).toContain('Betreff: Grüße');
    expect(r.text).toContain('Hallo Anna');
    expect(r.text).toContain('r.pdf');
  });
  it('Bild: Maße aus PNG-Header', async () => {
    const png = new Uint8Array(33);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 1, 0, 0, 0, 0, 200]);
    const r = await svc.extract(png, 'foto.png');
    expect(r.kind).toBe('image');
    expect(r.text).toBe('');
    expect(r.needsOcr).toBe(true);
    expect(r.metadata).toMatchObject({ Breite: 256, Höhe: 200 });
  });
  it('altes .doc: Warnung', async () => {
    const b = new Uint8Array(600);
    b.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    b.set(enc.encode('Dies ist ein längerer Beispielsatz im Dokument.'), 100);
    const r = await svc.extract(b, 'alt.doc');
    expect(r.kind).toBe('legacy-office');
    expect(r.warnings![0]).toContain('DOCX');
    expect(r.text).toContain('Beispielsatz');
  });
  it('ODT: content.xml', async () => {
    const zip = new JSZip();
    zip.file('mimetype', 'application/vnd.oasis.opendocument.text');
    zip.file('content.xml', '<?xml version="1.0"?><office:document-content xmlns:office="o" xmlns:text="t"><office:body><office:text><text:h text:outline-level="1">Überschrift</text:h><text:p>Absatz&amp;Text<text:s text:c="2"/>Ende</text:p></office:text></office:body></office:document-content>');
    const r = await svc.extract(await zip.generateAsync({ type: 'uint8array' }), 'a.odt');
    expect(r.kind).toBe('odf');
    expect(r.text).toContain('# Überschrift');
    expect(r.text).toContain('Absatz&Text  Ende');
  });
  it('htmlToMarkdown: Tabelle und Liste', () => {
    const md = htmlToMarkdown('<h2>H</h2><ul><li>a</li><li>b<ul><li>c</li></ul></li></ul><table><tr><td>K</td><td>V</td></tr><tr><td>1</td><td>2</td></tr></table>');
    expect(md).toContain('## H');
    expect(md).toContain('- a\n- b\n  - c');
    expect(md).toContain('| K | V |\n| --- | --- |\n| 1 | 2 |');
  });
});
