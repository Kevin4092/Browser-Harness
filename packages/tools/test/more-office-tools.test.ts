import { Agent, type AgentEvent, autoHost, MemoryTextCache } from '@bh/agent-core';
import { createDocumentService } from '@bh/documents';
import { MemoryFs } from '@bh/fs';
import { type ChatRequest, profileFor, ScriptedModel } from '@bh/model-client';
import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { buildIcs, createDefaultTools, parseAnswer, shiftDate } from '../src/index.js';

const documents = createDocumentService();
const profile = profileFor('testmodell');
type Call = { name: string; arguments: Record<string, unknown> };

/** calls = Aufrufe des Hauptagenten; answer = Antwort der Unteragenten */
async function run(fs: MemoryFs, calls: Call[], o: { answer?: (prompt: string) => string | Promise<string>; ocr?: (n: number) => string; officePdf?: (bytes: Uint8Array, name: string) => Promise<Uint8Array>; mode?: 'auto' | 'readonly'; onEvent?: (e: AgentEvent, a: Agent) => void } = {}) {
  let pages = 0;
  const docs = { ...documents, renderPdfPages: async (_b: Uint8Array, p: number[]) => p.map((page) => ({ page, dataUrl: 'data:image/png;base64,AAAA' })) };
  const gateway = o.ocr ? ({ ocr: async () => ({ text: o.ocr!(++pages) }) } as never) : undefined;
  const small = { chat: async (req: ChatRequest) => ({ message: { role: 'assistant' as const, content: await o.answer!(String(req.messages.at(-1)!.content)) }, finishReason: 'stop' as const }) };
  const events: AgentEvent[] = [];
  const agent: Agent = new Agent({
    model: new ScriptedModel(calls.map((c) => ({ tools: [c] }))), smallModel: o.answer ? { model: small as never, profile } : undefined, profile, fs, tools: createDefaultTools(), host: autoHost,
    services: { documents: docs, textCache: new MemoryTextCache(), gateway, officePdf: o.officePdf }, onEvent: (e) => { events.push(e); o.onEvent?.(e, agent); },
  });
  agent.setMode(o.mode ?? 'auto');
  await agent.send('los');
  return { events, results: agent.state.messages.filter((m) => m.role === 'tool').map((m) => String(m.content)) };
}
const text = async (fs: MemoryFs, p: string) => (await documents.extract(await fs.readFile(p), p)).text;
const visible = (fs: MemoryFs) => Object.keys(fs.snapshot()).filter((p) => !p.startsWith('.')).sort();

describe('Batch', () => {
  const setup = () => {
    const fs = new MemoryFs('P');
    for (const n of [1, 2, 3]) fs.writeSync(`V/v${n}.txt`, `Vertrag ${n}`);
    return fs;
  };
  const call: Call = { name: 'Batch', arguments: { pattern: '*.txt', folder: 'V', instruction: 'Nenne Partner und Ende.', columns: ['Partner', 'Ende', 'Miete'], output_path: 'Liste.xlsx' } };
  const nr = (p: string) => /Datei: V\/v(\d)/.exec(p)![1]!;

  it('eine Zeile je Datei mit echten Zahlen und Datumswerten; meldet Fortschritt', async () => {
    const fs = setup();
    const { results, events } = await run(fs, [call], { answer: (p) => `Hier:\n\`\`\`json\n{"partner": "Firma ${nr(p)}", "Ende": "2026-12-3${nr(p) === '1' ? 1 : 0}", "Miete": 1250.5}\n\`\`\`` });
    expect(results[0]).toContain('3 von 3 Dateien erledigt');
    const table = await documents.readTable!(await fs.readFile('Liste.xlsx'), 'Liste.xlsx');
    expect(table.headers).toEqual(['Datei', 'Partner', 'Ende', 'Miete', 'Fehler']);
    expect(table.rows[0]).toMatchObject({ Datei: 'V/v1.txt', Partner: 'Firma 1', Ende: '31.12.2026' });
    expect(events.filter((e) => e.type === 'subagent' && e.event.type === 'tool_end')).toHaveLength(3);
  });

  it('Fehler blockieren die übrigen nicht; derselbe Aufruf holt nur Offenes, Geändertes und Neues nach', async () => {
    const fs = setup();
    const seen: string[] = [];
    let broken = true;
    const answer = (p: string) => {
      seen.push(nr(p));
      return nr(p) === '2' && broken ? '{"fehler": "unleserlich"}' : `{"Partner": "F${nr(p)}", "Ende": null, "Miete": null}`;
    };
    const first = await run(fs, [call], { answer });
    expect(first.results[0]).toContain('2 von 3 Dateien erledigt');
    expect(first.results[0]).toContain('V/v2.txt: unleserlich');
    broken = false;
    seen.length = 0;
    fs.writeSync('V/v4.txt', 'neu');
    const second = await run(fs, [call], { answer });
    expect(seen.sort()).toEqual(['2', '4']);
    expect(second.results[0]).toContain('4 von 4 Dateien erledigt (2 davon schon vorher)');
  });

  it('Abbruch: Fertiges bleibt gespeichert, der nächste Lauf macht weiter', async () => {
    const fs = setup();
    const seen: string[] = [];
    let stop = true;
    const answer = async (p: string) => {
      seen.push(nr(p));
      if (stop && nr(p) !== '1') await new Promise((r) => setTimeout(r, 50));
      return `{"Partner": "F${nr(p)}"}`;
    };
    await run(fs, [call], { answer, onEvent: (e, a) => { if (e.type === 'subagent' && e.event.type === 'tool_end') a.abort(); } });
    expect(visible(fs)).not.toContain('Liste.xlsx');
    stop = false;
    seen.length = 0;
    const r = await run(fs, [call], { answer });
    expect(seen.sort()).toEqual(['2', '3']);
    expect(r.results[0]).toContain('3 von 3 Dateien erledigt (1 davon schon vorher)');
  });

  it('überschreibt keine fremde oder von Hand geänderte Tabelle', async () => {
    const fs = setup();
    const answer = () => '{"Partner": "x"}';
    fs.writeSync('Liste.xlsx', 'fremd');
    expect((await run(fs, [call], { answer })).results[0]).toContain('gibt es schon');
    await run(fs, [{ name: 'Batch', arguments: { ...call.arguments, overwrite: true } }], { answer });
    fs.writeSync('Liste.xlsx', 'von Hand geändert und länger');
    expect((await run(fs, [call], { answer })).results[0]).toContain('gibt es schon');
  });

  it('gibt nach fünf Fehlern ohne Erfolg auf und schreibt keine Tabelle', async () => {
    const fs = new MemoryFs('P');
    for (let n = 1; n <= 30; n++) fs.writeSync(`V/v${n}.txt`, 'x');
    let calls = 0;
    const { results } = await run(fs, [call], { answer: () => { calls++; return 'Kann ich nicht.'; } });
    expect(results[0]).toContain('Die ersten');
    expect(calls).toBeLessThan(10);
    expect(visible(fs)).not.toContain('Liste.xlsx');
  });

  it('nicht im Nur-Lese-Modus', async () => {
    expect((await run(setup(), [call], { answer: () => '{}', mode: 'readonly' })).results[0]).toContain('nicht verfügbar');
  });

  it('parseAnswer: Text drumherum, Listen, geschweifte Klammern im Text', () => {
    expect(parseAnswer('Erst {so}, dann {"A": ["x", "y"], "b": {"c": 1}} fertig', ['A', 'B'])).toEqual({ A: 'x, y', B: '{"c":1}' });
    expect(() => parseAnswer('{"X": 1}', ['A'])).toThrow('keines der gewünschten Felder');
    expect(() => parseAnswer('nichts', ['A'])).toThrow('Keine verwertbare Antwort');
  });
});

describe('Calendar', () => {
  const d = (s: string) => new Date(`${s}T00:00:00Z`);
  const iso = (x: Date) => x.toISOString().slice(0, 10);

  it('rechnet Fristen mit Monatsenden richtig', () => {
    expect(iso(shiftDate(d('2026-12-31'), '-3 Monate'))).toBe('2026-09-30');
    expect(iso(shiftDate(d('2026-06-30'), '-3 Monate'))).toBe('2026-03-31');
    expect(iso(shiftDate(d('2028-02-29'), '-1 Jahr'))).toBe('2027-02-28');
    expect(iso(shiftDate(d('2026-02-28'), '+1 Monat'))).toBe('2026-03-28');
    expect(iso(shiftDate(d('2026-01-31'), '1 Monat'))).toBe('2026-02-28');
    expect(iso(shiftDate(d('2026-12-20'), '+14 Tage'))).toBe('2027-01-03');
    expect(iso(shiftDate(d('2026-08-15'), '− 6 Wochen'))).toBe('2026-07-04');
  });

  it('schreibt eine gültige Datei: ganztägig, Uhrzeit, Erinnerung, Wiederholung', () => {
    const { ics, lines } = buildIcs(
      [
        { title: 'Kündigung; Mietvertrag, Köln', start: '2026-12-31', offset: '-3 Monate', reminders: ['14 Tage', '1 Tag'], description: '§ 8 Abs. 2\nMietvertrag.pdf – '.repeat(4) },
        { title: 'Jour fixe', start: '2026-07-01T14:00', repeat: 'wöchentlich', until: '2026-12-31', reminders: ['30 Minuten'] },
        { title: 'Messe', start: '2026-05-04', end: '2026-05-06' },
      ],
      new Date('2026-01-02T03:04:05Z'), () => 'fest',
    );
    const rows = ics.split('\r\n');
    expect(rows.every((r) => new TextEncoder().encode(r).length <= 75)).toBe(true);
    expect(ics.replace(/\r\n /g, '')).toContain('SUMMARY:Kündigung\\; Mietvertrag\\, Köln\r\nDESCRIPTION:§ 8 Abs. 2\\nMietvertrag.pdf');
    expect(rows).toEqual(expect.arrayContaining(['DTSTART;VALUE=DATE:20260930', 'DTEND;VALUE=DATE:20261001', 'TRIGGER:-P13DT15H0M', 'TRIGGER:-P0DT15H0M', 'DTSTART;TZID=Europe/Berlin:20260701T140000', 'DTEND;TZID=Europe/Berlin:20260701T150000', 'RRULE:FREQ=WEEKLY;UNTIL=20261231T215959Z', 'TRIGGER:-P0DT0H30M', 'DTEND;VALUE=DATE:20260507', 'DTSTAMP:20260102T030405Z']));
    expect(lines[0]).toBe('Kündigung; Mietvertrag, Köln: Mittwoch, 30.09.2026; berechnet: Donnerstag, 31.12.2026 -3 Monate; Erinnerung 14 Tage und 1 Tag vorher');
  });

  it('Werkzeug: prüft Eingaben und überschreibt nicht still', async () => {
    const fs = new MemoryFs('P');
    const call = (o: object, extra = {}) => ({ name: 'Calendar', arguments: { events: [{ title: 'T', start: '2026-12-31', ...o }], output_path: 'f.ics', ...extra } });
    const { results } = await run(fs, [call({ start: '2026-02-30' }), call({ offset: 'bald' }), call({}), call({}), call({}, { overwrite: true })]);
    expect(results[0]).toContain('kein gültiges Datum');
    expect(results[1]).toContain('verstehe ich nicht');
    expect(results[2]).toContain('f.ics erstellt mit 1 Termin');
    expect(results[3]).toContain('gibt es schon');
    expect(results[4]).toContain('erstellt');
  });
});

describe('PdfOcr', () => {
  const scan = async (n: number) => {
    const pdf = await PDFDocument.create();
    for (let k = 0; k < n; k++) pdf.addPage();
    return pdf.save();
  };

  it('legt eine durchsuchbare Kopie an, überspringt PDFs mit Text, Original bleibt', async () => {
    const fs = new MemoryFs('P');
    const original = await scan(2);
    fs.writeSync('S/a.pdf', original);
    fs.writeSync('S/b.pdf', await documents.create({ format: 'pdf', markdown: 'Dieses PDF enthält schon genug Text zum Suchen.' }));
    const call = { name: 'PdfOcr', arguments: { pattern: '*.pdf' } };
    const { results } = await run(fs, [call, call], { ocr: (n) => `Erkannter Text der Seite ${n} im Scan` });
    expect(results[0]).toContain('S/a_durchsuchbar.pdf (2 Seiten erkannt');
    expect(results[0]).toContain('S/b.pdf: hat schon Text');
    expect(results[1]).toContain('gibt es schon'.replace('g', 'G'));
    expect(await text(fs, 'S/a_durchsuchbar.pdf')).toContain('Erkannter Text der Seite 2');
    expect(await fs.readFile('S/a.pdf')).toEqual(original);
  });

  it('Texterkennung nicht erreichbar: klare Meldung nach wenigen Seiten', async () => {
    const fs = new MemoryFs('P');
    fs.writeSync('a.pdf', await scan(20));
    let tries = 0;
    const { results } = await run(fs, [{ name: 'PdfOcr', arguments: { paths: ['a.pdf'] } }], { ocr: () => { tries++; throw new Error('OCR ist nicht eingerichtet'); } });
    expect(results[0]).toContain('OCR ist nicht eingerichtet');
    expect(tries).toBe(3);
    expect(visible(fs)).toEqual(['a.pdf']);
  });
});

describe('E-Rechnungen', () => {
  const xml = (nr: string, gross = '119.00') => `<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" xmlns:c="urn:c"><c:ID>${nr}</c:ID><c:IssueDate>2026-03-02</c:IssueDate><c:InvoiceTypeCode>380</c:InvoiceTypeCode><c:DocumentCurrencyCode>EUR</c:DocumentCurrencyCode>
<c:AccountingSupplierParty><c:Party><c:PartyName><c:Name>Alpha</c:Name></c:PartyName><c:PostalAddress><c:CityName>Köln</c:CityName></c:PostalAddress><c:PartyTaxScheme><c:CompanyID>DE1</c:CompanyID><c:TaxScheme><c:ID>VAT</c:ID></c:TaxScheme></c:PartyTaxScheme></c:Party></c:AccountingSupplierParty>
<c:AccountingCustomerParty><c:Party><c:PartyName><c:Name>Beta</c:Name></c:PartyName><c:PostalAddress><c:CityName>Bonn</c:CityName></c:PostalAddress></c:Party></c:AccountingCustomerParty><c:Delivery><c:ActualDeliveryDate>2026-03-01</c:ActualDeliveryDate></c:Delivery>
<c:TaxTotal><c:TaxAmount currencyID="EUR">19.00</c:TaxAmount><c:TaxSubtotal><c:TaxableAmount>100.00</c:TaxableAmount><c:TaxAmount>19.00</c:TaxAmount><c:TaxCategory><c:ID>S</c:ID><c:Percent>19</c:Percent></c:TaxCategory></c:TaxSubtotal></c:TaxTotal>
<c:LegalMonetaryTotal><c:LineExtensionAmount>100.00</c:LineExtensionAmount><c:TaxExclusiveAmount>100.00</c:TaxExclusiveAmount><c:TaxInclusiveAmount>${gross}</c:TaxInclusiveAmount><c:PayableAmount>${gross}</c:PayableAmount></c:LegalMonetaryTotal>
<c:InvoiceLine><c:ID>1</c:ID><c:InvoicedQuantity unitCode="H87">2</c:InvoicedQuantity><c:LineExtensionAmount>100.00</c:LineExtensionAmount><c:Item><c:Name>Stuhl</c:Name></c:Item><c:Price><c:PriceAmount>50</c:PriceAmount></c:Price></c:InvoiceLine></Invoice>`;

  it('eine Datei ausführlich, mehrere als Übersicht mit Doppelungen; Read weist darauf hin', async () => {
    const fs = new MemoryFs('P');
    fs.writeSync('R/1.xml', xml('A-1'));
    fs.writeSync('R/2.xml', xml('A-1'));
    fs.writeSync('R/3.xml', '<x/>');
    const { results } = await run(fs, [{ name: 'InvoiceRead', arguments: { paths: ['R/1.xml'] } }, { name: 'InvoiceRead', arguments: { pattern: '*.xml' } }, { name: 'Read', arguments: { path: 'R/1.xml' } }]);
    expect(results[0]).toContain('| 1 | Stuhl | 2 H87 | 50,00 |');
    expect(results[0]).toContain('Prüfung: keine Auffälligkeiten.');
    expect(results[1]).toContain('Summe brutto: 238,00 EUR');
    expect(results[1]).toContain('steht auch in R/1.xml');
    expect(results[1]).toContain('Nicht als E-Rechnung lesbar (1)');
    expect(results[2]).toContain('InvoiceRead');
  });

  it('Excel-Liste mit exakten Werten', async () => {
    const fs = new MemoryFs('P');
    fs.writeSync('1.xml', xml('0017'));
    fs.writeSync('2.xml', xml('18', '120.00'));
    const { results } = await run(fs, [{ name: 'InvoiceExport', arguments: { pattern: '*.xml', output_path: 'L.xlsx' } }]);
    expect(results[0]).toContain('L.xlsx erstellt');
    const t = await documents.readTable!(await fs.readFile('L.xlsx'), 'L.xlsx');
    expect(t.rows[0]).toMatchObject({ Nummer: '0017', Datum: '02.03.2026', Brutto: '119,00', Prüfung: 'in Ordnung' });
    expect(t.rows[1]!['Prüfung']).toContain('Bruttobetrag stimmt nicht');
    expect(await text(fs, 'L.xlsx')).toContain('Stuhl');
  });
});

describe('OfficeEdit erweitert', () => {
  it('PowerPoint und Word-Kommentare; Read zeigt die Kommentare', async () => {
    const fs = new MemoryFs('P');
    fs.writeSync('p.pptx', await documents.create({ format: 'pptx', slides: [{ title: 'Stand 2025' }] }));
    fs.writeSync('v.docx', await documents.create({ format: 'docx', markdown: 'Die Frist beträgt drei Monate.' }));
    const { results } = await run(fs, [
      { name: 'Read', arguments: { path: 'p.pptx' } },
      { name: 'OfficeEdit', arguments: { path: 'p.pptx', replacements: [{ find: '2025', replace: '2026' }] } },
      { name: 'OfficeEdit', arguments: { path: 'p.pptx', replacements: [{ find: '2026', replace: '2027' }], comments: [{ find: 'Stand', text: 'x' }] } },
      { name: 'Read', arguments: { path: 'v.docx' } },
      { name: 'OfficeEdit', arguments: { path: 'v.docx', comments: [{ find: 'drei Monate', text: 'Üblich sind vier Wochen.' }] } },
      { name: 'Read', arguments: { path: 'v.docx' } },
    ]);
    expect(await text(fs, 'p.pptx')).toContain('Stand 2026');
    expect(results[2]).toContain('nur bei Word');
    expect(results[5]).toMatch(/zu „drei Monate“: Üblich sind vier Wochen\./);
  });

  it('baut Tabellen in Word und Excel um und zeigt sie danach', async () => {
    const fs = new MemoryFs('P');
    fs.writeSync('a.docx', await documents.create({ format: 'docx', markdown: '| Artikel | Betrag |\n|---|---|\n| Stift | 4,00 € |\n| Summe | 4,00 € |' }));
    fs.writeSync('b.xlsx', await documents.create({ format: 'xlsx', sheets: [{ name: 'Plan', rows: [['Produkt', 'Umsatz'], ['A', 1], ['B', 2], ['Summe', { f: 'SUM(B2:B3)' }]] }] }));
    const { results } = await run(fs, [
      { name: 'Read', arguments: { path: 'a.docx' } },
      { name: 'Read', arguments: { path: 'b.xlsx' } },
      { name: 'OfficeEdit', arguments: { path: 'a.docx', table: '| Artikel | Betrag |\n|---|---|\n| Stift | 4,00 € |\n| Block | 3,00 € |\n| Summe | 6,00 € |' } },
      { name: 'OfficeEdit', arguments: { path: 'b.xlsx', insert_rows: [{ after: 'A', values: ['C', 5] }] } },
      { name: 'OfficeEdit', arguments: { path: 'a.docx', insert_rows: [{ values: ['x'] }] } },
    ]);
    expect(results[2]).toMatch(/Zeile „Block“ eingefügt[\s\S]*Achtung, Rechenprobe „Summe“: Es müssten 7,00[\s\S]*\| Block \| 3,00 € \|/);
    expect(results[3]).toMatch(/3: C \| 5\n4: B \| 2\n5: Summe \| 8/);
    expect(results[4]).toContain('gib in table die ganze Tabelle');
  });
});

describe('PdfExport', () => {
  const setup = () => {
    const fs = new MemoryFs('P');
    for (const n of ['a.docx', 'b.xlsx', 'c.pptx', 'notiz.txt']) fs.writeSync(`A/${n}`, n);
    return fs;
  };
  const officePdf = async (bytes: Uint8Array, name: string) => {
    if (name === 'b.xlsx') throw new Error('Kennwort');
    return new TextEncoder().encode(`PDF aus ${new TextDecoder().decode(bytes)}`);
  };

  it('legt PDFs neben die Originale; was nicht klappt, steht im Ergebnis', async () => {
    const fs = setup();
    const { results } = await run(fs, [{ name: 'PdfExport', arguments: { pattern: '*', folder: 'A' } }], { officePdf });
    expect(visible(fs)).toEqual(['A/a.docx', 'A/a.pdf', 'A/b.xlsx', 'A/c.pdf', 'A/c.pptx', 'A/notiz.txt']);
    expect(await fs.readText('A/a.pdf')).toBe('PDF aus a.docx');
    expect(results[0]).toContain('A/b.xlsx: Kennwort');
    expect(results[0]).toContain('A/notiz.txt: keine');
  });

  it('überschreibt nur auf Wunsch und fehlt ohne Office-Editor', async () => {
    const fs = setup();
    fs.writeSync('A/a.pdf', 'alt');
    const args = { paths: ['A/a.docx'] };
    const { results } = await run(fs, [{ name: 'PdfExport', arguments: args }, { name: 'PdfExport', arguments: { ...args, overwrite: true } }], { officePdf });
    expect(results[0]).toContain('Gibt es schon: A/a.pdf');
    expect(await fs.readText('A/a.pdf')).toBe('PDF aus a.docx');
    fs.writeSync('A/a.pdf', 'alt');
    await run(fs, [{ name: 'PdfExport', arguments: { ...args, overwrite: true } }]);
    expect(await fs.readText('A/a.pdf')).toBe('alt');
  });
});

describe('CreateDocument mit vorhandenen Daten', () => {
  it('übernimmt ein Blatt aus einer Datei und rechnet mit Formeln darauf', async () => {
    const fs = new MemoryFs('P');
    fs.writeSync('roh.csv', 'Nr.;Kunde;Datum;Betrag\r\n001;Alster;01.09.2026;1.000,50 €\r\n002;Förde;02.09.2026;20,00 €\r\n003;Alster;03.09.2026;5,00 €\r\n');
    const sheets = [{ name: 'Auswertung', rows: [['Kunde', 'Umsatz'], ['Alster', '=SUMIFS(Rohdaten!D:D,Rohdaten!B:B,A2)'], ['Förde', '=SUMIFS(Rohdaten!D:D,Rohdaten!B:B,A3)']] }, { name: 'Rohdaten', source: 'roh.csv' }];
    const { results } = await run(fs, [{ name: 'CreateDocument', arguments: { path: 'a.xlsx', sheets } }]);
    expect(results[0]).toContain('a.xlsx erstellt');
    const bytes = await fs.readFile('a.xlsx');
    expect((await documents.readTable!(bytes, 'a.xlsx')).rows).toEqual([{ Kunde: 'Alster', Umsatz: '1.005,50 €' }, { Kunde: 'Förde', Umsatz: '20,00 €' }]);
    // Nummern mit führenden Nullen bleiben, Daten werden echte Daten
    expect((await documents.readTable!(bytes, 'a.xlsx', 'Rohdaten')).rows[0]).toEqual({ 'Nr.': '001', Kunde: 'Alster', Datum: '01.09.2026', Betrag: '1.000,50 €' });
  });

  it('sagt, was fehlt, wenn ein Blatt weder Zeilen noch Quelle hat', async () => {
    const { results } = await run(new MemoryFs('P'), [{ name: 'CreateDocument', arguments: { path: 'a.xlsx', sheets: [{ name: 'Leer' }] } }]);
    expect(results[0]).toContain('braucht rows oder source');
  });
});
