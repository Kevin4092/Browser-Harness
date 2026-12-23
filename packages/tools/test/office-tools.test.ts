import { Agent, autoHost, MemoryTextCache, UrlBook } from '@bh/agent-core';
import { createDocumentService } from '@bh/documents';
import { MemoryFs } from '@bh/fs';
import { profileFor, ScriptedModel } from '@bh/model-client';
import { describe, expect, it } from 'vitest';
import { compareTexts, createDefaultTools, withoutPageFurniture } from '../src/index.js';
import { CreateDocumentTool, OfficeEditTool } from '../src/documents.js';
import { claimsToCheck, editCheck, textsIn, unreadSources } from '../src/office-look.js';
import { unknownField } from '../src/util.js';

const documents = createDocumentService();
type Call = { name: string; arguments: Record<string, unknown> };

async function run(fs: MemoryFs, calls: Call[], mode: 'auto' | 'readonly' = 'auto') {
  const agent = new Agent({ model: new ScriptedModel(calls.map((c) => ({ tools: [c] }))), profile: profileFor('testmodell'), fs, tools: createDefaultTools(), host: autoHost, services: { documents, textCache: new MemoryTextCache() } });
  agent.setMode(mode);
  await agent.send('los');
  return { agent, results: agent.state.messages.filter((m) => m.role === 'tool').map((m) => String(m.content)) };
}
const docx = (markdown: string) => documents.create({ format: 'docx', markdown });
const pdf = (markdown: string) => documents.create({ format: 'pdf', markdown });
const text = async (fs: MemoryFs, p: string) => (await documents.extract(await fs.readFile(p), p)).text;
const files = (fs: MemoryFs) => Object.keys(fs.snapshot()).filter((p) => !p.startsWith('.')).sort();

describe('Compare', () => {
  it('Word gegen Word: nennt Vorher, Nachher und die Überschrift', async () => {
    const fs = new MemoryFs('P');
    fs.writeSync('v1.docx', await docx('# Vertrag\n\n## Fristen\n\nDie Frist beträgt drei Monate.\n\nZahlung in 30 Tagen.'));
    fs.writeSync('v2.docx', await docx('# Vertrag\n\n## Fristen\n\nDie Frist beträgt sechs Monate.\n\nZahlung in 30 Tagen.\n\nGerichtsstand ist Köln.'));
    const { results } = await run(fs, [{ name: 'Compare', arguments: { old_path: 'v1.docx', new_path: 'v2.docx' } }, { name: 'Compare', arguments: { old_path: 'v1.docx', new_path: 'v1.docx' } }], 'readonly');
    expect(results[0]).toMatch(/^2 Unterschiede .*1 geändert, 1 neu, 0 entfallen/);
    expect(results[0]).toContain('1. Geändert (Fristen)\n   Vorher: Die Frist beträgt drei Monate.\n   Nachher: Die Frist beträgt sechs Monate.');
    expect(results[0]).toContain('Gerichtsstand ist Köln.');
    expect(results[1]).toMatch(/^Kein Unterschied/);
  });

  it('Word gegen PDF: anderer Zeilenumbruch ist kein Unterschied', async () => {
    const md = '# Vertrag\n\nDer Auftragnehmer erbringt die vereinbarten Leistungen im Rechenzentrum des Auftraggebers und dokumentiert sie monatlich in einem Bericht. Die Vergütung beträgt 1.200 Euro.';
    const fs = new MemoryFs('P');
    fs.writeSync('a.docx', await docx(md));
    fs.writeSync('b.pdf', await pdf(md));
    fs.writeSync('c.pdf', await pdf(md.replace('1.200', '1.500')));
    const { results } = await run(fs, [{ name: 'Compare', arguments: { old_path: 'a.docx', new_path: 'b.pdf' } }, { name: 'Compare', arguments: { old_path: 'a.docx', new_path: 'c.pdf' } }]);
    expect(results[0]).toMatch(/^Kein Unterschied/);
    expect(results[1]).toMatch(/^1 Unterschied von/);
    expect(results[1]).toContain('1.500 Euro');
    expect(results[1]).toMatch(/nicht verglichen \(„Seite 1/);
  });

  it('Excel: eine eingefügte Zeile verschiebt den Rest nicht; auch jenseits von 500 Zeilen', async () => {
    const rows = [['Name', 'Wert'], ...Array.from({ length: 700 }, (_, i) => [`K${i}`, i])];
    const fs = new MemoryFs('P');
    fs.writeSync('a.xlsx', await documents.create({ format: 'xlsx', sheets: [{ name: 'Daten', rows }] }));
    const next = rows.map((r) => (r[0] === 'K650' ? ['K650', -1] : r));
    next.splice(3, 0, ['Neu', 5]);
    fs.writeSync('b.xlsx', await documents.create({ format: 'xlsx', sheets: [{ name: 'Daten', rows: next }] }));
    const { results } = await run(fs, [{ name: 'Compare', arguments: { old_path: 'a.xlsx', new_path: 'b.xlsx' } }]);
    expect(results[0]).toMatch(/^2 Unterschiede .*1 geändert, 1 neu/);
    expect(results[0]).toMatch(/Nachher: K650 \| -1/);
  });

  it('lässt Seitenzahlen und wiederkehrende Kopfzeilen weg, sonst nichts', () => {
    const pages = ['ACME Vertrag\nDer Satz geht\n1', 'ACME Vertrag\nhier weiter.\n2', 'ACME Vertrag\nSumme:\n1.200 Euro\n3'];
    expect(withoutPageFurniture(pages)).toEqual({ text: 'Der Satz geht\nhier weiter.\nSumme:\n1.200 Euro', dropped: ['ACME Vertrag', '1', '2', '3'] });
    expect(withoutPageFurniture(['Nur eine Seite\nInhalt']).dropped).toEqual([]);
  });

  it('gleicht nur Leerraum an, nicht den Inhalt', () => {
    const d = (a: string, b: string) => compareTexts({ kind: 'text', text: a }, { kind: 'text', text: b })!.changes;
    expect(d('a  b\n\nc', 'a b\nc')).toEqual([]);
    expect(d('x\ny', 'y')).toEqual([{ where: '', before: 'x', after: '' }]);
  });
});

describe('PdfPages', () => {
  it('führt zusammen, überschreibt nicht ungefragt und lässt sich zurückspulen', async () => {
    const fs = new MemoryFs('P');
    fs.writeSync('a.pdf', await pdf('Anfang'));
    fs.writeSync('b.pdf', await pdf('Schluss'));
    const args = { sources: [{ path: 'b.pdf' }, { path: 'a.pdf' }], output_path: 'neu/c.pdf' };
    const { agent, results } = await run(fs, [
      { name: 'PdfPages', arguments: args },
      { name: 'PdfPages', arguments: args },
      { name: 'PdfPages', arguments: { ...args, split_every: 1 } },
      { name: 'PdfPages', arguments: { ...args, sources: [{ path: 'a.pdf', pages: '4' }], output_path: 'd.pdf' } },
    ]);
    expect(results[0]).toMatch(/neu\/c\.pdf \(2 Seiten/);
    expect(await text(fs, 'neu/c.pdf')).toMatch(/Schluss[\s\S]*Anfang/);
    expect(results[1]).toMatch(/Gibt es schon: neu\/c\.pdf/);
    expect(results[3]).toMatch(/„a\.pdf“: Seite 4 gibt es nicht/);
    expect(files(fs)).toEqual(['a.pdf', 'b.pdf', 'neu/c.pdf', 'neu/c_01.pdf', 'neu/c_02.pdf']);
    await agent.rewind(0);
    expect(files(fs)).toEqual(['a.pdf', 'b.pdf']);
  });
});

describe('MailMerge', () => {
  const setup = async () => {
    const fs = new MemoryFs('P', { 'gäste.csv': 'Vorname;Nachname;Ort\nErika;Muster;Köln\nMax;Muster;Bonn\nA/B;C:D;\n' });
    fs.writeSync('einladung.docx', await docx('Hallo {{Name}} aus {{Ort}},\n\nam {{Datum}} geht es los.'));
    return fs;
  };
  const base = { template: 'einladung.docx', data: 'gäste.csv', output_dir: 'Briefe' };
  const values = { Datum: '1. März 2026', Name: '{{Vorname}} {{Nachname}}' };

  it('erstellt je Datensatz ein Dokument mit sicherem, eindeutigem Namen', async () => {
    const fs = await setup();
    const { results } = await run(fs, [{ name: 'MailMerge', arguments: { ...base, values, filename: 'Einladung_{{Nachname}}' } }]);
    expect(results[0]).toMatch(/^3 von 3 Dokumenten erstellt/);
    expect(results[0]).toMatch(/Leere Felder in Datensatz 3/);
    expect(files(fs).filter((f) => f.startsWith('Briefe/'))).toEqual(['Briefe/Einladung_C_D.docx', 'Briefe/Einladung_Muster (2).docx', 'Briefe/Einladung_Muster.docx']);
    expect(await text(fs, 'Briefe/Einladung_Muster (2).docx')).toContain('Hallo Max Muster aus Bonn');
    expect(await text(fs, 'einladung.docx')).toContain('{{Ort}}');
  });

  it('erklärt fehlende Spalten, überschreibt nicht und kann eine Probe', async () => {
    const fs = await setup();
    const { results } = await run(fs, [
      { name: 'MailMerge', arguments: base },
      { name: 'MailMerge', arguments: { ...base, values, rows: '2' } },
      { name: 'MailMerge', arguments: { ...base, values } },
      { name: 'MailMerge', arguments: { ...base, values, rows: '9' } },
      { name: 'MailMerge', arguments: { ...base, values, output_dir: '', filename: 'einladung' } },
    ]);
    expect(results[0]).toMatch(/fehlt eine Spalte: Name, Datum\. Vorhandene Spalten: Vorname, Nachname, Ort/);
    expect(results[1]).toMatch(/^1 von 1 Dokumenten erstellt:\n- Briefe\/einladung_2\.docx/);
    expect(results[2]).toMatch(/1 Dateien gibt es schon, z\. B\. Briefe\/einladung_2\.docx/);
    expect(results[3]).toMatch(/Datensätze 1 bis 3/);
    expect(results[4]).toMatch(/würde die Vorlage/);
  });
});

describe('Vorschau', () => {
  it('Serienbrief: zeigt Spaltennamen der Vorlage und warnt vor dem Ersetzen', async () => {
    const fs = new MemoryFs('P', { 'k.csv': 'Preis netto;Leer\n0,12;\n', 'aus/v_1.docx': 'alt' });
    fs.writeSync('v.docx', await docx('Kostet {{Preis netto}} {{Leer}}'));
    const tool = createDefaultTools().find((t) => t.name === 'MailMerge')!;
    const ctx = { fs, services: { documents }, signal: new AbortController().signal } as never;
    const p = await tool.preview!({ template: 'v.docx', data: 'k.csv', output_dir: 'aus', overwrite: true }, ctx);
    expect(p).toEqual({
      type: 'text',
      text: '1 Dokument aus v.docx:\n- aus/v_1.docx\n\nWerte im ersten Dokument:\nPreis netto: 0,12\n\nEine vorhandene Datei wird ersetzt.\n\nLeere Felder in Datensatz 1.',
    });
  });
});

describe('Unpack, Zip und Copy', () => {
  it('packt, listet, entpackt ohne zu überschreiben; danach ist Read nötig', async () => {
    const fs = new MemoryFs('P', { 'Akte/a.txt': 'eins', 'Akte/Sub/b.txt': 'zwei', 'a.txt': 'andere' });
    const { results } = await run(fs, [
      { name: 'Zip', arguments: { paths: ['Akte', 'Akte/a.txt', 'a.txt'], output_path: 'akte.zip' } },
      { name: 'Zip', arguments: { paths: ['Akte'], output_path: 'akte.zip' } },
      { name: 'Read', arguments: { path: 'akte.zip' } },
      { name: 'Unpack', arguments: { paths: ['akte.zip'] } },
      { name: 'Unpack', arguments: { paths: ['akte.zip'], to: '' } },
      { name: 'Edit', arguments: { path: 'akte (2).txt', old_string: 'x', new_string: 'y' } },
      { name: 'Edit', arguments: { path: 'akte/a.txt', old_string: 'andere', new_string: 'neu' } },
      { name: 'Unpack', arguments: { paths: ['a.txt'] } },
    ]);
    expect(results[0]).toMatch(/akte\.zip erstellt \(3 Dateien/);
    expect(results[1]).toMatch(/Gibt es schon/);
    expect(results[2]).toMatch(/ZIP-Archiv, 3 Dateien/);
    expect(results[2]).toContain('Akte/Sub/b.txt');
    expect(results[3]).toMatch(/^3 Dateien entpackt/);
    expect(results[4]).toContain('a (2).txt');
    expect(await fs.readText('a.txt')).toBe('andere');
    expect(await fs.readText('Akte/a.txt')).toBe('eins');
    expect(await fs.readText('Akte/a (2).txt')).toBe('eins');
    expect(results[6]).toMatch(/zuerst mit Read/);
    expect(results[7]).toMatch(/nur bei \.zip/);
  });

  it('kopiert Dateien und Ordner, aber nicht in sich selbst', async () => {
    const fs = new MemoryFs('P', { 'V/a.txt': 'eins', 'V/U/b.txt': 'zwei', 'Ziel/x.txt': '' });
    const { agent, results } = await run(fs, [
      { name: 'Copy', arguments: { from: 'V', to: 'Ziel' } },
      { name: 'Copy', arguments: { from: 'V', to: 'V/U/Neu' } },
      { name: 'Copy', arguments: { from: 'V/a.txt', to: 'Ziel/x.txt' } },
      { name: 'Copy', arguments: { from: 'V/a.txt', to: 'V/c.txt' } },
    ]);
    expect(results[0]).toMatch(/V → Ziel\/V kopiert \(2 Dateien\)/);
    expect(results[1]).toMatch(/nicht in sich selbst/);
    expect(results[2]).toMatch(/existiert bereits/);
    expect(files(fs)).toEqual(['V/U/b.txt', 'V/a.txt', 'V/c.txt', 'Ziel/V/U/b.txt', 'Ziel/V/a.txt', 'Ziel/x.txt'].sort());
    await agent.rewind(0);
    expect(files(fs)).toEqual(['V/U/b.txt', 'V/a.txt', 'Ziel/x.txt'].sort());
  });

  it('schreibt im Nur-Lese-Modus nicht', async () => {
    const fs = new MemoryFs('P', { 'a.txt': 'x' });
    await run(fs, [{ name: 'Copy', arguments: { from: 'a.txt', to: 'b.txt' } }, { name: 'Zip', arguments: { paths: ['a.txt'], output_path: 'a.zip' } }], 'readonly');
    expect(files(fs)).toEqual(['a.txt']);
  });
});

describe('Unbekannte Felder', () => {
  it('werden gemeldet statt still übergangen', async () => {
    expect(unknownField({ cells: [{ cell: 'A1', val: 1 }] }, OfficeEditTool.parameters)).toContain('cells[0].val');
    expect(unknownField({ sheets: [{ name: 'A', rows: [], column_widths: [1] }] }, CreateDocumentTool.parameters)).toContain('column_widths');
    expect(unknownField({ slides: [{ title: 'x', elements: [{ x: 1, width: 5 }] }] }, CreateDocumentTool.parameters)).toContain('slides[0].elements[0].width');
    expect(unknownField({ path: 'a.xlsx', cells: [{ cell: 'A1', value: null }] }, OfficeEditTool.parameters)).toBeNull();
    // Neue Dokumente entstehen trotzdem, mit Hinweis; an vorhandenen wird nichts Falsches geändert
    const fs = new MemoryFs('P', {});
    const { results } = await run(fs, [
      { name: 'CreateDocument', arguments: { path: 'n.xlsx', sheets: [{ name: 'A', rows: [['Zahl'], [7]], column_widths: [9] }] } },
      { name: 'OfficeEdit', arguments: { path: 'n.xlsx', cells: [{ cell: 'A2' }] } },
    ]);
    expect(results[0]).toContain('n.xlsx erstellt');
    expect(results[0]).toContain('column_widths');
    expect(results[1]).toContain('braucht value');
    expect(await text(fs, 'n.xlsx')).toContain('7');
  });
});

describe('Aussagen zum Nachschlagen', () => {
  const ctx = (gateway?: unknown, askModel?: () => Promise<string>) => ({ services: { gateway }, askModel, signal: new AbortController().signal }) as never;
  const lines = (r: string) => r.split('\n').slice(1);

  it('legt Behauptungen über Verfügbares einzeln vor, eigene Zahlen nicht', async () => {
    const md = '## Option C\n\nFür Produkt A stehen Updates bis Juli 2029 zur Verfügung. Für **Produkt B** gibt es kein Programm.\n\n| Produkt C | hat keine Verlängerung |\n\nDer Umsatz stieg um 4 %. Wir empfehlen Option B.';
    expect(lines(await claimsToCheck(ctx({}), md))).toEqual(['- „Für Produkt A stehen Updates bis Juli 2029 zur Verfügung.“', '- „Für Produkt B gibt es kein Programm.“', '- „Produkt C | hat keine Verlängerung“']);
    expect(await claimsToCheck(ctx({}), textsIn([{ title: 'Lage', bullets: ['Das Modell ist nicht mehr erhältlich'] }]))).toContain('nicht mehr erhältlich');
  });

  it('lässt sie bei Dokumenten mit Quellen vom Modell heraussuchen und kommt ohne dessen Hilfe aus', async () => {
    const md = 'Nur für Produkt A läuft eine Verlängerung.\n\nQuelle: https://example.com';
    expect(lines(await claimsToCheck(ctx({}, async () => '1. „Nur für Produkt A läuft eine Verlängerung.“\n- Produkt B hat kein Programm'), md))).toEqual(['- „Nur für Produkt A läuft eine Verlängerung.“', '- „Produkt B hat kein Programm“']);
    for (const t of [md, 'Bei uns gibt es keine Reklamationen.']) expect(await claimsToCheck(ctx({}, async () => 'KEINE'), t)).toBe('');
    expect(await claimsToCheck(ctx({}, () => Promise.reject(new Error('weg'))), 'Für Produkt B gibt es kein Programm.')).toContain('Produkt B');
  });

  it('nennt Quellen, die nur in der Trefferliste standen', () => {
    const urls = new UrlBook();
    const md = 'Siehe https://firma.example/start\n\n## Quellen\n\n- A: https://www.a.example/en-us/seite/\n- B: https://b.example/x';
    const open = () => lines(unreadSources({ urls } as never, md));
    expect(open()).toEqual([]);
    urls.read(['https://a.example/de-de/seite?wt=1']);
    expect(open()).toEqual(['- https://b.example/x']);
    urls.read(['https://b.example/x#teil']);
    expect(open()).toEqual([]);
  });

  it('schweigt ohne solche Aussagen und ohne Internet', async () => {
    let asked = 0;
    expect(await claimsToCheck(ctx({}, async () => { asked++; return 'x'; }), 'Der Umsatz stieg um 4 %.')).toBe('');
    expect(asked).toBe(0);
    expect(await claimsToCheck(ctx(), 'Es gibt kein Programm für Produkt B.')).toBe('');
  });

  it('prüft auch bei späteren Änderungen nur neu hinzugekommene Aussagen und Quellen', async () => {
    const urls = new UrlBook();
    urls.read(['https://gelesen.example/ok']);
    const before = '## Lage\n\nAltbestand ohne Verlängerung.\n\n## Quellen\n\n- https://alt.example/vorher';
    const sameOnly = before + '\n\nUmsatz stieg um 5 %.';
    const checkCtx = { services: { gateway: {} }, urls, signal: new AbortController().signal } as never;
    expect(await editCheck(checkCtx, before, sameOnly)).toEqual([]);
    const withNew = before + '\n\nFür Produkt D gibt es kein Programm.\n- https://neu.example/ungelesen';
    const hints = await editCheck(checkCtx, before, withNew);
    expect(hints.join('\n')).toContain('https://neu.example/ungelesen');
    expect(hints.join('\n')).not.toContain('https://alt.example/vorher');
    expect(hints.join('\n')).toContain('Produkt D');
    expect(hints.join('\n')).not.toContain('Altbestand');
  });
});
