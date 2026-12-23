import { AlignmentType, Document, Header, Packer, Paragraph, TextRun } from 'docx';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { describe, expect, it } from 'vitest';
import { createDocumentService } from '../src/index.js';
import { editDocx, editXlsx } from '../src/edit-office.js';

const svc = createDocumentService();

/** Vertrag mit fett/normal gemischtem Absatz (Text über mehrere Runs) und Kopfzeile */
async function makeContract(): Promise<Uint8Array> {
  const doc = new Document({
    sections: [
      {
        headers: { default: new Header({ children: [new Paragraph('Müller GmbH – Vertrag 2026')] }) },
        children: [
          new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: 'Rahmenvertrag', bold: true, size: 32 })] }),
          new Paragraph({ children: [new TextRun('Die Kündigungsfrist beträgt '), new TextRun({ text: 'drei', bold: true }), new TextRun(' Monate zum Quartalsende.')] }),
          new Paragraph('Zahlungsziel: 30 Tage.'),
          new Paragraph('Lieferung erfolgt frei Haus. Lieferung innerhalb von 5 Tagen.'),
        ],
      },
    ],
  });
  return new Uint8Array(await Packer.toBuffer(doc));
}

async function xml(bytes: Uint8Array, name: string): Promise<string> {
  return (await JSZip.loadAsync(bytes)).file(name)!.async('string');
}

describe('Word gezielt ändern', () => {
  it('ersetzt Text über mehrere Runs und behält deren Formatierung', async () => {
    const r = await editDocx(await makeContract(), { replacements: [{ find: 'beträgt drei Monate', replace: 'beträgt sechs Monate' }] });
    expect(r.changes).toHaveLength(1);
    expect(r.changes[0]!.before).toContain('drei Monate');
    expect(r.changes[0]!.after).toBe('Die Kündigungsfrist beträgt sechs Monate zum Quartalsende.');
    const text = (await svc.extract(r.bytes, 'v.docx')).text;
    expect(text).toContain('beträgt **sechs** Monate');
    expect(text).not.toContain('drei');
    // Überschrift unverändert zentriert und fett
    const doc = await xml(r.bytes, 'word/document.xml');
    expect(doc).toContain('w:jc w:val="center"');
    expect(doc).not.toMatch(/xmlns:w="[^"]*"[^>]*xmlns:w=/);
  });

  it('setzt **fett** im neuen Text als Formatierung und lässt den Rest normal', async () => {
    const bytes = await svc.create({ format: 'docx', markdown: '## Option 1\n\nText.\n\n**Vorteile:**\n\n- Volle Sicherheit.\n- Planbar.\n\n**Empfohlen.** Danach geht es weiter wie bisher.' });
    const read = async (b: Uint8Array) => (await svc.extract(b, 'v.docx')).text;
    const a = await editDocx(bytes, { replacements: [{ find: '**Vorteile:**\n- Volle Sicherheit.\n- Planbar.', replace: '**Vorteile:** Volle Sicherheit; planbar.' }] });
    expect(await read(a.bytes)).toMatch(/\*\*Vorteile:\*\* Volle Sicherheit; planbar\.\n/);
    expect(await read(a.bytes)).not.toMatch(/^\s*[-•]/m);
    // Ein Stück mitten im Satz und mehrere Absätze am Stück
    const b = await editDocx(a.bytes, { replacements: [{ find: 'geht es weiter', replace: 'geht es **zügig** weiter' }, { find: 'Text.', replace: 'Erstens **A** und\n- **Punkt**: b' }] });
    const text = await read(b.bytes);
    expect(text).toContain('**Empfohlen.** Danach geht es **zügig** weiter wie bisher.');
    expect(text).toContain('Erstens **A** und');
    expect(text).toMatch(/- \*\*Punkt\*\*: b/);
    expect(await xml(b.bytes, 'word/document.xml')).not.toMatch(/[\uE000-\uE003]|\*\*/);
    // Ohne Auszeichnung bleibt fett, was fett war
    const c = await editDocx(bytes, { replacements: [{ find: 'Empfohlen. Danach geht es weiter wie bisher.', replace: 'Empfohlen. Danach geht es schneller weiter.' }] });
    expect(await read(c.bytes)).toContain('**Empfohlen.** Danach geht es schneller weiter.');
    // Ganz neuer Satz: das überwiegende Aussehen, nicht das des ersten Worts
    const d = await editDocx(bytes, { replacements: [{ find: 'Empfohlen. Danach geht es weiter wie bisher.', replace: 'Hier steht nun etwas völlig anderes.' }] });
    expect(await read(d.bytes)).toMatch(/\nHier steht nun etwas völlig anderes\./);
  });

  it('ändert auch die Kopfzeile', async () => {
    const r = await editDocx(await makeContract(), { replacements: [{ find: 'Vertrag 2026', replace: 'Vertrag 2027' }] });
    expect(r.changes[0]!.where).toMatch(/Kopfzeile/);
    expect(await xml(r.bytes, 'word/header1.xml')).toContain('Vertrag 2027');
  });

  it('meldet fehlenden und mehrdeutigen Text', async () => {
    const bytes = await makeContract();
    await expect(editDocx(bytes, { replacements: [{ find: 'gibt es nicht', replace: 'x' }] })).rejects.toThrow(/steht nicht im Dokument/);
    await expect(editDocx(bytes, { replacements: [{ find: 'Lieferung', replace: 'Versand' }] })).rejects.toThrow(/2-mal/);
    const all = await editDocx(bytes, { replacements: [{ find: 'Lieferung', replace: 'Versand', all: true }] });
    expect(all.changes[0]!.after).toBe('Versand erfolgt frei Haus. Versand innerhalb von 5 Tagen.');
  });

  it('verzeiht Markdown-Zeichen aus Read', async () => {
    const r = await editDocx(await makeContract(), { replacements: [{ find: '**Rahmenvertrag**', replace: 'Liefervertrag' }] });
    expect(r.changes[0]!.after).toBe('Liefervertrag');
  });

  it('markiert Änderungen auf Wunsch als Änderungsverfolgung', async () => {
    const r = await editDocx(await makeContract(), { replacements: [{ find: 'drei', replace: 'sechs' }, { find: '30 Tage', replace: '14 Tage' }], trackChanges: true, author: 'Test' });
    const doc = await xml(r.bytes, 'word/document.xml');
    expect(doc).toMatch(/<w:del [^>]*w:author="Test"[^>]*>.*<w:delText[^>]*>drei<\/w:delText>/s);
    expect(doc).toMatch(/<w:ins [^>]*>.*<w:t[^>]*>sechs<\/w:t>/s);
    // eingefügter Text übernimmt die Fettung
    expect(doc).toMatch(/<w:ins [^>]*><w:r><w:rPr><w:b\/>/);
    expect(r.changes.map((c) => c.after)).toEqual(['Die Kündigungsfrist beträgt sechs Monate zum Quartalsende.', 'Zahlungsziel: 14 Tage.']);
    // eindeutige IDs
    const ids = [...doc.matchAll(/<w:(?:ins|del) w:id="(\d+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBe(4);
  });

  it('über den DocumentService', async () => {
    const r = await svc.editOffice!(await makeContract(), 'docx', { replacements: [{ find: '30 Tage', replace: '45 Tage' }] });
    expect((await svc.extract(r.bytes, 'x.docx')).text).toContain('45 Tage');
  });
});

/** Arbeitsmappe mit Formel und einem formatierten Feld (Stil s="1") */
async function makeBook(): Promise<Uint8Array> {
  const bytes = await svc.create({ format: 'xlsx', sheets: [{ name: 'Umsatz', rows: [['Monat', 'Betrag'], ['Januar', 100], ['Februar', 200]] }, { name: 'Notizen', rows: [['x']] }] });
  const zip = await JSZip.loadAsync(bytes);
  let sheet = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
  sheet = sheet.replace(/<c r="B2"(?: s="\d+")?([^>]*)>/, '<c r="B2" s="1"$1>').replace(/<\/sheetData>/, '<row r="4"><c r="B4"><f>SUM(B2:B3)</f><v>300</v></c></row></sheetData>');
  zip.file('xl/worksheets/sheet1.xml', sheet);
  zip.file('xl/calcChain.xml', '<?xml version="1.0"?><calcChain xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><c r="B4" i="1"/></calcChain>');
  return zip.generateAsync({ type: 'uint8array' });
}

describe('Excel gezielt ändern', () => {
  it('setzt Werte, behält das Zellformat und lässt Excel neu rechnen', async () => {
    const r = await editXlsx(await makeBook(), { cells: [{ cell: 'B2', value: 150 }, { cell: 'A5', value: 'Summe neu' }, { cell: 'B5', value: '=B4*2' }, { cell: 'Notizen!C3', value: true }] });
    expect(r.changes.map((c) => [c.where, c.before, c.after])).toEqual([
      ['Umsatz!B2', '100', '150'],
      ['Umsatz!A5', '', 'Summe neu'],
      ['Umsatz!B5', '', '=B4*2'],
      ['Notizen!C3', '', 'WAHR'],
    ]);
    const sheet = await xml(r.bytes, 'xl/worksheets/sheet1.xml');
    expect(sheet).toMatch(/<c r="B2" s="1"[^>]*><v>150<\/v><\/c>/);
    expect(sheet).not.toMatch(/xmlns="[^"]*"[^>]*><row[^>]*xmlns=/);
    const wb = await xml(r.bytes, 'xl/workbook.xml');
    expect(wb).toContain('fullCalcOnLoad="1"');
    const zip = await JSZip.loadAsync(r.bytes);
    expect(zip.file('xl/calcChain.xml')).toBeNull();
    expect(r.warnings.join(' ')).toMatch(/neu/);
    // mit SheetJS lesbar
    const book = XLSX.read(r.bytes, { type: 'array', sheetStubs: true });
    expect(book.Sheets.Umsatz!.B2.v).toBe(150);
    expect(book.Sheets.Umsatz!.A5.v).toBe('Summe neu');
    expect(book.Sheets.Umsatz!.B5.f).toBe('B4*2');
    expect(book.Sheets.Notizen!.C3.v).toBe(true);
    // Zellreihenfolge in Zeile 5 stimmt (A vor B)
    expect(sheet.indexOf('r="A5"')).toBeLessThan(sheet.indexOf('r="B5"'));
  });

  it('nimmt Zahlen als Text an und warnt bei deutschen Funktionsnamen', async () => {
    const r = await editXlsx(await makeBook(), { cells: [{ cell: 'b3', value: '250' }, { cell: 'C2', formula: '=SUMME(B2:B3)' }] });
    expect(r.changes[0]).toMatchObject({ where: 'Umsatz!B3', after: '250' });
    expect(XLSX.read(r.bytes, { type: 'array' }).Sheets.Umsatz!.B3.v).toBe(250);
    expect(r.warnings.join(' ')).toMatch(/englische Funktionsnamen/);
  });

  it('meldet falsche Zellen und Blätter', async () => {
    const bytes = await makeBook();
    await expect(editXlsx(bytes, { cells: [{ cell: 'Zelle1', value: 1 }] })).rejects.toThrow(/keine Zelladresse/);
    await expect(editXlsx(bytes, { cells: [{ cell: 'A1', sheet: 'Gibtsnicht', value: 1 }] })).rejects.toThrow(/Umsatz, Notizen/);
  });
});
