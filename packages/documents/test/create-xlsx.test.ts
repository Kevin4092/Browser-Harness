import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { describe, expect, it } from 'vitest';
import { auditXlsx, createXlsx } from '../src/create-xlsx.js';
import { createDocumentService } from '../src/index.js';

const read = (bytes: Uint8Array) => XLSX.read(bytes, { type: 'array', cellNF: true, sheetStubs: true });
const part = async (bytes: Uint8Array, path: string) => (await (await JSZip.loadAsync(bytes)).file(path)?.async('string')) ?? '';
const table = [
  ['Monat', 'Umsatz', 'Anteil', 'Jahr', 'Artikelnummer', 'Datum'],
  ['Januar', 1200.5, 0.25, 2026, 100234, '2026-01-31'],
  ['Februar', 3600, 0.75, 2026, 100235, '2026-02-28'],
  ['Summe', { f: 'SUM(B2:B3)' }, { f: 'SUM(C2:C3)' }],
];

describe('Excel erzeugen', () => {
  it('erkennt Zahlenformate aus Überschrift und Inhalt', async () => {
    const ws = read(await createXlsx([{ name: 'T', rows: table }])).Sheets['T']!;
    expect(ws['B2']!.z).toBe('#,##0.00 "€"');
    expect(ws['B4']).toMatchObject({ f: 'SUM(B2:B3)', v: 4800.5 });
    expect(ws['C2']!.z).toBe('0.0%');
    expect(ws['D2']!.w).toBe('2026');
    expect(ws['E2']!.w).toBe('100234');
    expect(ws['F2']).toMatchObject({ t: 'n', v: 46053 });
    expect(ws['F2']!.w).toBe('31.01.2026');
  });

  it('macht aus großen Werten unter „%“ keine Prozent', async () => {
    const ws = read(await createXlsx([{ name: 'T', rows: [['Ort', 'MwSt %'], ['Köln', 19]] }])).Sheets['T']!;
    expect(String(ws['B2']!.z)).not.toContain('%');
  });

  it('fixiert die Kopfzeile unter einem Titel, filtert ohne Summenzeile und richtet den Druck ein', async () => {
    const bytes = await createXlsx([{ name: 'T', rows: [['Übersicht'], [], ...table] }]);
    const xml = await part(bytes, 'xl/worksheets/sheet1.xml');
    expect(xml).toContain('ySplit="3"');
    expect(xml).toContain('<autoFilter ref="A3:F5"/>');
    expect(xml).toContain('showGridLines="0"');
    expect(xml).toContain('orientation="landscape" fitToWidth="1"');
    expect(await part(bytes, 'xl/styles.xml')).toContain('Montserrat');
  });

  it('zeigt Annahmen über der Tabelle als Eingaben statt als Überschrift', async () => {
    const rows = [['Handlungskosten', 0.25], ['Skonto', 0.025], ['Fracht', 12.5], ['Umsatzsteuer', { f: '19/100' }], [], ['Artikel', 'Einkaufspreis', 'Selbstkosten'], ['A', 48, { f: 'B7*(1+$B$1)' }]];
    const bytes = await createXlsx([{ name: 'T', rows }]);
    const ws = read(bytes).Sheets['T']!;
    expect([ws['B1']!.w, ws['B2']!.w, ws['B3']!.w, ws['B4']!.w]).toEqual(['25%', '2.5%', '12.50', '19%']);
    expect(ws['C7']!.v).toBe(60);
    const row = (await part(bytes, 'xl/worksheets/sheet1.xml')).match(/<row r="1"[^>]*>/)![0];
    expect(row).not.toContain('customHeight');
    // Mit Überschrift davor bleibt diese groß
    expect(await part(await createXlsx([{ name: 'T', rows: [['Kalkulation'], ...rows] }]), 'xl/worksheets/sheet1.xml')).toMatch(/<row r="1" ht="26"/);
  });

  it('zeichnet Diagramme ohne die Summenzeile und neben bzw. unter den Daten', async () => {
    const bytes = await createXlsx([{ name: 'T', rows: table, charts: [{ type: 'column', values: ['umsatz'] }, { type: 'pie', category: 'Monat', values: ['Anteil'] }] }]);
    const chart = await part(bytes, 'xl/charts/chart1.xml');
    expect(chart).toContain('$B$2:$B$3');
    expect(await part(bytes, 'xl/charts/chart2.xml')).toContain('<c:pieChart>');
    expect(await part(bytes, 'xl/worksheets/sheet1.xml')).toContain('<drawing r:id="rIdDrawing"/>');
    expect(await part(bytes, 'xl/drawings/_rels/drawing1.xml.rels')).toContain('chart2.xml');
    expect(await part(bytes, '[Content_Types].xml')).toContain('/xl/charts/chart2.xml');
    const rows = [...(await part(bytes, 'xl/drawings/drawing1.xml')).matchAll(/<xdr:row>(\d+)</g)].map((m) => Number(m[1]));
    for (const r of rows) expect(r).toBeGreaterThan(table.length - 1);
  });

  it('nimmt ohne Angabe alle Zahlenspalten außer Jahr, Nummer und Datum', async () => {
    const chart = await part(await createXlsx([{ name: 'T', rows: table, charts: [{ type: 'line' }] }]), 'xl/charts/chart1.xml');
    expect(chart.match(/<c:ser>/g)).toHaveLength(2);
  });

  it('beschriftet ein Diagramm über Datumswerte mit dem Datum', async () => {
    const chart = await part(await createXlsx([{ name: 'T', rows: table, charts: [{ type: 'line', category: 'Datum', values: ['Umsatz'] }] }]), 'xl/charts/chart1.xml');
    expect(chart).toContain('<c:v>31.01.2026</c:v>');
  });

  it('gestaltet mehrere Tabellen untereinander und ordnet jedem Diagramm die richtige zu', async () => {
    const rows = [
      ['Umsatz je Kunde'], ['Kunde', 'Umsatz', 'Aufträge'], ['Alster', 4551, 5], ['Förde', 4016.5, 5], ['Gesamt', 8567.5, 10],
      [], ['Umsatz je Status'], ['Status', 'Umsatz', 'Aufträge'], ['offen', 7000, 8], ['erledigt', 1567.5, 2], ['Gesamt', { f: 'SUM(B9:B10)' }, 10],
    ];
    const bytes = await createXlsx([{ name: 'A', rows, charts: [{ type: 'column', title: 'Umsatz je Kunde', values: ['Umsatz'] }, { type: 'pie', title: 'Umsatz je Status', values: ['Umsatz'] }, { type: 'bar', category: 'Status', values: ['Aufträge'] }] }]);
    const xml = await part(bytes, 'xl/worksheets/sheet1.xml');
    const style = (ref: string) => new RegExp(`<c r="${ref}"[^>]*? s="(\\d+)"`).exec(xml)?.[1];
    expect(style('A8')).toBe(style('A2'));
    expect(style('B11')).toBe(style('B5'));
    expect(style('A7')).toBe(style('A1'));
    // Zwei Tabellen: keine fixierte Kopfzeile und kein Filter, die nur für die erste stimmen
    expect(xml).not.toContain('<pane');
    expect(xml).not.toContain('<autoFilter');
    expect(await part(bytes, 'xl/charts/chart1.xml')).toContain('$A$3:$A$4');
    expect(await part(bytes, 'xl/charts/chart2.xml')).toContain('$A$9:$A$10');
    expect(await part(bytes, 'xl/charts/chart3.xml')).toContain('$C$9:$C$10');
    expect(read(bytes).Sheets['A']!['B11']!.v).toBe(8567.5);
  });

  it('hält Anmerkungen unter der Tabelle nicht für eine zweite', async () => {
    const xml = await part(await createXlsx([{ name: 'A', rows: [...table, [], ['Hinweis', 'Alle Werte netto'], ['Stand', 'heute']] }]), 'xl/worksheets/sheet1.xml');
    expect(xml).toContain('<pane');
  });

  it('nennt eine fehlende Spalte', async () => {
    await expect(createXlsx([{ name: 'T', rows: table, charts: [{ type: 'column', values: ['Gewinn'] }] }])).rejects.toThrow(/„Gewinn“ gibt es im Blatt „T“ nicht. Vorhanden: Monat/);
  });

  it('kommt mit leeren Blättern zurecht', async () => {
    const bytes = await createXlsx([]);
    expect(await part(bytes, 'xl/worksheets/sheet1.xml')).not.toContain('<cols');
    expect(read(bytes).SheetNames).toEqual(['Tabelle1']);
  });

  it('Kostenstellen sind Nummern, keine Beträge', async () => {
    const svc = createDocumentService();
    const b = await svc.create({ format: 'xlsx', sheets: [{ name: 'S', rows: [['Kostenstelle', 'Kosten'], [4100, 1983.4]] }] });
    expect((await svc.readTable!(b, 'x.xlsx')).rows[0]).toEqual({ Kostenstelle: '4100', Kosten: '1.983,40 €' });
  });

  it('erkennt Formel-Fehler (#DIV/0!) und vergessene Blattnamen in blattübergreifenden Formeln', () => {
    const warnings = auditXlsx([
      {
        name: 'Bilanz',
        rows: [
          ['Position', '2026', '2025'],
          ['Anlagevermögen', 3180000, 3050000],
          ['Eigenkapital', 2400000, 2150000],
          ['Rückstellungen', 380000, 340000],
          ['Bilanzsumme', { f: 'SUM(B2:B2)' }, { f: 'SUM(C2:C2)' }],
        ],
      },
      {
        name: 'Kennzahlen',
        rows: [
          ['Kennzahl', '2026', '2025'],
          ['Eigenkapitalquote', { f: 'Bilanz!B3/Bilanz!B5' }, { f: 'Bilanz!C3/C5' }],
          ['Anlagendeckung I', { f: '(Bilanz!B3+Bilanz!B4)/Bilanz!B2' }, { f: '(Bilanz!C3+C4)/Bilanz!C2' }],
        ],
      },
    ]);
    expect(warnings.some((w) => w.includes('Kennzahlen!C2') && w.includes('#DIV/0!') && w.includes('C5'))).toBe(true);
    expect(warnings.some((w) => w.includes('Kennzahlen!C3') && w.includes('C4') && w.includes('Bilanz!'))).toBe(true);
    // Unmaskierte Blattnamen mit Leerzeichen werden gemeldet
    const spaceWarn = auditXlsx([
      { name: 'Bilanz 2026', rows: [['Position', 'Wert'], ['EK', 100]] },
      { name: 'Kennzahlen', rows: [['Name', 'Wert'], ['EK', { f: 'Bilanz 2026!B2' }]] },
    ]);
    expect(spaceWarn[0]).toContain("'Bilanz 2026'");
    // Korrekte Formeln (auch Bereichsbezüge wie Bilanz!B2:B4) lösen keine Warnung aus
    expect(auditXlsx([
      { name: 'Bilanz', rows: [['Position', '2026'], ['A', 100], ['B', 200]] },
      { name: 'Summe', rows: [['Bezeichnung', 'Wert'], ['Gesamt', { f: 'SUM(Bilanz!B2:B3)' }]] },
    ])).toEqual([]);
  });

  it('gestaltet gegliederte Bilanzen mit Abschnittszeilen, Zwischensummen und Bilanzsummen ohne halben Filter', async () => {
    const bilanz = [
      ['Position', '31.12.2026', '31.12.2025'],
      ['AKTIVA', '', ''],
      ['Anlagevermögen', '', ''],
      ['Sachanlagen', 2850000, 2700000],
      ['Summe Anlagevermögen', { f: 'SUM(B4:B4)' }, { f: 'SUM(C4:C4)' }],
      ['Bilanzsumme Aktiva', { f: 'B5' }, { f: 'C5' }],
      ['', '', ''],
      ['PASSIVA', '', ''],
      ['Eigenkapital', 2400000, 2150000],
      ['Bilanzsumme Passiva', { f: 'B9' }, { f: 'C9' }],
    ];
    const bytes = await createXlsx([{ name: 'Bilanz', rows: bilanz }]);
    const xml = await part(bytes, 'xl/worksheets/sheet1.xml');
    const style = (ref: string) => new RegExp(`<c r="${ref}"[^>]*? s="(\\d+)"`).exec(xml)?.[1];
    expect(xml).not.toContain('<autoFilter');
    // AKTIVA und PASSIVA teilen denselben Abschnittskopf-Stil über alle Spalten
    expect(style('A2')).toBe(style('A8'));
    expect(style('B2')).toBe(style('A2'));
    // Beide Bilanzsummen bekommen den Gesamtsummen-Stil, Zwischensumme einen eigenen
    expect(style('B6')).toBe(style('B10'));
    expect(style('B5')).not.toBe(style('B6'));
  });

  it('formatiert Prozent-Kennzahlen zeilenweise und übernimmt gemischte Formate ins Diagramm', async () => {
    const rows = [
      ['Kennzahl', '31.12.2026', '31.12.2025'],
      ['Eigenkapitalquote', 0.4188, 0.4072],
      ['Eigenkapitalrentabilität', 0.1912, 0.1811],
      ['Anlagendeckungsgrad I', 0.8742, 0.8164],
      ['Verschuldungsgrad', 2.3875, 2.4558],
    ];
    const bytes = await createXlsx([{ name: 'Kennzahlen', rows, charts: [{ type: 'column', title: 'Kennzahlen', category: 'Kennzahl', values: ['31.12.2026', '31.12.2025'] }] }]);
    const ws = read(bytes).Sheets['Kennzahlen']!;
    expect(ws['B2']!.z).toBe('0.0%');
    expect(ws['B3']!.z).toBe('0.0%');
    expect(ws['B4']!.z).toBe('0.0%');
    expect(ws['B5']!.z).toBe('#,##0.00');
    const chart = await part(bytes, 'xl/charts/chart1.xml');
    // Gemischte Einheiten im Diagramm: eigene Datenbeschriftungen je Punkt
    expect(chart).toContain('<c:dLbl><c:idx val="0"/>');
    expect(chart).toContain('formatCode="0.0%"');
    expect(chart).toContain('formatCode="#,##0.00"');
  });

  it('zeichnet Diagramme auch aus Zellbereichen und Spaltenbuchstaben und meldet ungleiche Bereiche', async () => {
    const rows = [
      ['Position', '2026', '2025'],
      ['Anlagevermögen', '', ''],
      ['Immateriell', 180000, 200000],
      ['Sachanlagen', 2850000, 2700000],
      ['Finanzanlagen', 150000, 150000],
    ];
    const bytes = await createXlsx([{
      name: 'Bilanz',
      rows,
      charts: [
        { type: 'bar', title: 'Anlagevermögen', category: 'A3:A5', values: ['B3:B5', 'C3:C5'] },
        { type: 'column', title: 'Nach Buchstabe', category: 'A', values: ['B'] },
      ],
    }]);
    const chart1 = await part(bytes, 'xl/charts/chart1.xml');
    expect(chart1).toContain("'Bilanz'!$A$3:$A$5");
    expect(chart1).toContain("'Bilanz'!$B$3:$B$5");
    expect(chart1).toContain("'Bilanz'!$B$1");
    await expect(createXlsx([{
      name: 'Bilanz',
      rows,
      charts: [{ type: 'bar', title: 'Falsch', category: 'A3:A5', values: ['B3:B4'] }],
    }])).rejects.toThrow(/dieselben Zeilen umfassen/);
  });

  it('lässt schmalere Teiltabellen ohne überstehende Kopfzelle und zeigt große Kreisdiagramme in Prozent', async () => {
    const rows = [
      ['Vermögensstruktur', '2026', '2025'],
      ['Anlagevermögen', 3180000, 3050000],
      ['Umlaufvermögen', 2550000, 2230000],
      [],
      ['Kapitalstruktur 2026', 'Betrag'],
      ['Eigenkapital', 2400000],
      ['Rückstellungen', 380000],
      ['Fremdkapital', 2950000],
    ];
    const bytes = await createXlsx([{
      name: 'Diagramme',
      rows,
      charts: [
        { type: 'column', title: 'Vermögensstruktur', category: 'Vermögensstruktur', values: ['2026', '2025'] },
        { type: 'pie', title: 'Kapitalstruktur 2026', category: 'Kapitalstruktur 2026', values: ['Betrag'] },
      ],
    }]);
    const xml = await part(bytes, 'xl/worksheets/sheet1.xml');
    // Zweite Tabelle hat nur 2 Spalten: kein blauer Kopf in C5
    expect(xml).not.toContain('<c r="C5"');
    const pie = await part(bytes, 'xl/charts/chart2.xml');
    expect(pie).toContain('<c:showPercent val="1"/>');
    expect(pie).toContain('<c:showVal val="0"/>');
  });
});
