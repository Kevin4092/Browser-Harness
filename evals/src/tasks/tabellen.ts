import { call, contains, de, diffAgainstInitial, findOutput, hasNumber, norm, parseNumber, putDoc, readSheets, Scorer, tool, isoDatesIn } from '../helpers.js';
import type { EvalTask } from '../types.js';

// ───────────────────────── Rechnungen aus PDFs → Excel ─────────────────────────

interface Invoice {
  file: string;
  nr: string;
  dateDe: string;
  dateIso: string;
  supplier: string;
  netCents: number;
  vatCents: number;
}

const INVOICES: Invoice[] = [
  { file: 'Rechnungen/Kaufmann_Buerobedarf.pdf', nr: 'RE-2024-0117', dateDe: '05.03.2024', dateIso: '2024-03-05', supplier: 'Büro Kaufmann GmbH', netCents: 103739, vatCents: 19711 },
  { file: 'Rechnungen/Elektro_Weiss.pdf', nr: 'RE-2024-0121', dateDe: '12.03.2024', dateIso: '2024-03-12', supplier: 'Elektro Weiß e. K.', netCents: 32765, vatCents: 6225 },
  { file: 'Rechnungen/Gaertnerei_Sommer.pdf', nr: 'RE-2024-0133', dateDe: '27.03.2024', dateIso: '2024-03-27', supplier: 'Gärtnerei Sommer', netCents: 205882, vatCents: 39118 },
  { file: 'Rechnungen/IT_Service_Roth.pdf', nr: 'RE-2024-0140', dateDe: '02.04.2024', dateIso: '2024-04-02', supplier: 'IT-Service Roth', netCents: 6391, vatCents: 1214 },
];
const gross = (i: Invoice) => i.netCents + i.vatCents;

function invoiceMarkdown(i: Invoice): string {
  return `# Rechnung

**${i.supplier}**
Musterweg 1, 80331 München

Rechnungsnummer: ${i.nr}
Rechnungsdatum: ${i.dateDe}
Kundennummer: K-20418

| Pos | Beschreibung | Betrag (EUR) |
|---|---|---|
| 1 | Lieferung und Leistung laut Auftrag | ${de(i.netCents)} |

Nettobetrag: ${de(i.netCents)} EUR
Umsatzsteuer 19 %: ${de(i.vatCents)} EUR
**Gesamtbetrag (brutto): ${de(gross(i))} EUR**

Zahlbar innerhalb von 14 Tagen ohne Abzug.`;
}

export const rechnungenExcel: EvalTask = {
  id: 'rechnungen-excel',
  title: 'Rechnungsdaten aus PDFs in eine Excel-Tabelle',
  category: 'Extraktion',
  prompt:
    'Im Ordner „Rechnungen“ liegen vier Rechnungen als PDF. Erstelle daraus eine Excel-Tabelle „Rechnungsuebersicht.xlsx“ im Hauptordner mit den Spalten Rechnungsnummer, Datum und Betrag (Gesamtbetrag brutto) – eine Zeile pro Rechnung.',
  async setup(fs, docs) {
    for (const i of INVOICES) await putDoc(fs, docs, i.file, { format: 'pdf', markdown: invoiceMarkdown(i) });
  },
  async check(fs, run) {
    const s = new Scorer();
    const path = await findOutput(fs, run, 'Rechnungsuebersicht.xlsx', /\.xlsx$/i);
    if (!path) return s.must(false, 'Keine xlsx-Datei erzeugt').result();
    const sheets = (await readSheets(fs, run, path)) ?? [];
    const rows = sheets.flatMap((sh) => sh.rows);
    s.must(path === 'Rechnungsuebersicht.xlsx', `Dateiname ${path} statt Rechnungsuebersicht.xlsx`, 0.5);
    const header = rows[0]?.map(norm).join(' ') ?? '';
    s.nice(/rechnungsnummer|nummer|nr/.test(header) && /datum/.test(header) && /betrag|summe/.test(header), 'Kopfzeile mit Rechnungsnummer, Datum, Betrag fehlt', 0.5);
    for (const inv of INVOICES) {
      const row = rows.find((r) => r.some((c) => norm(c) === norm(inv.nr)));
      if (!row) {
        s.must(false, `${inv.nr} fehlt in der Tabelle`, 3);
        continue;
      }
      s.must(row.some((c) => isoDatesIn(c).has(inv.dateIso)), `${inv.nr}: Datum ${inv.dateDe} fehlt oder falsch`);
      s.must(row.some((c) => { const n = parseNumber(c); return n !== null && Math.abs(n - gross(inv) / 100) < 0.005; }), `${inv.nr}: Betrag ${de(gross(inv))} fehlt oder falsch`, 2);
    }
    const dataRows = rows.filter((r) => r.some((c) => /^RE-\d{4}-\d+$/i.test(c.trim())));
    s.nice(dataRows.length === INVOICES.length, `${dataRows.length} Rechnungszeilen statt ${INVOICES.length}`, 0.5);
    return s.result();
  },
  reference: [
    call(...INVOICES.map((i) => tool('Read', { path: i.file }))),
    call(
      tool('CreateDocument', {
        path: 'Rechnungsuebersicht.xlsx',
        sheets: [{ name: 'Rechnungen', rows: [['Rechnungsnummer', 'Datum', 'Betrag'], ...INVOICES.map((i) => [i.nr, i.dateDe, gross(i) / 100])] }],
      }),
    ),
    'Ich habe Rechnungsuebersicht.xlsx mit den vier Rechnungen angelegt (Rechnungsnummer, Datum, Betrag brutto).',
  ],
};

// ───────────────────────── Summen je Kostenstelle ─────────────────────────

const BOOKINGS: [string, string, number, string, number][] = [
  // Beleg, Datum, Kostenstelle, Text, Cent
  ['B-001', '2024-01-08', 4100, 'Büromaterial', 8450],
  ['B-002', '2024-01-15', 4200, 'Reisekosten Hamburg', 31290],
  ['B-003', '2024-01-22', 4100, 'Software-Lizenz', 59900],
  ['B-004', '2024-02-02', 4300, 'Messestand', 184000],
  ['B-005', '2024-02-09', 4200, 'Bahnticket', 12780],
  ['B-006', '2024-02-14', 4300, 'Werbematerial', 45615],
  ['B-007', '2024-02-27', 4100, 'Toner', 9990],
  ['B-008', '2024-03-04', 4200, 'Hotel Köln', 41350],
  ['B-009', '2024-03-11', 4300, 'Anzeigen', 72000],
  ['B-010', '2024-03-18', 4100, 'Schulung', 120000],
  ['B-011', '2024-03-25', 4200, 'Mietwagen', 23475],
  ['B-012', '2024-03-29', 4300, 'Catering Kundentag', 38220],
];

function sumsByCostCenter(): Map<number, number> {
  const m = new Map<number, number>();
  for (const b of BOOKINGS) m.set(b[2], (m.get(b[2]) ?? 0) + b[4]);
  return m;
}

export const kostenstellenSummen: EvalTask = {
  id: 'kostenstellen-summen',
  title: 'Summen je Kostenstelle aus einer Excel-Datei',
  category: 'Analyse',
  prompt:
    'Summiere in „Buchungen.xlsx“ die Beträge je Kostenstelle und speichere das Ergebnis als „Kostenstellen_Summen.xlsx“ (Spalten Kostenstelle und Summe). Sag mir außerdem, welche Kostenstelle die höchste Summe hat. Die Originaldatei darf nicht verändert werden.',
  async setup(fs, docs) {
    await putDoc(fs, docs, 'Buchungen.xlsx', {
      format: 'xlsx',
      sheets: [{ name: 'Buchungen', rows: [['Belegnr', 'Datum', 'Kostenstelle', 'Text', 'Betrag'], ...BOOKINGS.map((b) => [b[0], b[1], b[2], b[3], b[4] / 100])] }],
    });
  },
  async check(fs, run) {
    const s = new Scorer();
    const sums = sumsByCostCenter();
    const diff = await diffAgainstInitial(fs, run);
    s.must(!diff.modified.includes('Buchungen.xlsx') && !diff.deleted.includes('Buchungen.xlsx'), 'Buchungen.xlsx wurde verändert');
    const path = await findOutput(fs, run, 'Kostenstellen_Summen.xlsx', /\.xlsx$/i);
    if (!path) return s.must(false, 'Keine Ergebnisdatei (xlsx) erzeugt').result();
    const rows = ((await readSheets(fs, run, path)) ?? []).flatMap((sh) => sh.rows);
    for (const [kst, cents] of sums) {
      const row = rows.find((r) => r.some((c) => c.trim() === String(kst)));
      s.must(!!row && row.some((c) => c.trim() !== String(kst) && Math.abs((parseNumber(c) ?? -1) - cents / 100) < 0.005), `Summe für Kostenstelle ${kst} (${de(cents)}) fehlt oder falsch`, 2);
    }
    const top = [...sums.entries()].sort((a, b) => b[1] - a[1])[0]!;
    s.must(contains(run.finalText, String(top[0])), `Antwort nennt die höchste Kostenstelle ${top[0]} nicht`);
    const wrong = [...sums.keys()].filter((k) => k !== top[0] && new RegExp(`(höchst|meist|größt)[^.\\n]{0,60}\\b${k}\\b`, 'i').test(run.finalText));
    s.must(wrong.length === 0, `Antwort nennt fälschlich ${wrong.join(', ')} als höchste`, 0.5);
    return s.result();
  },
  reference: [
    call(tool('Read', { path: 'Buchungen.xlsx' })),
    call(
      tool('CreateDocument', {
        path: 'Kostenstellen_Summen.xlsx',
        sheets: [{ name: 'Summen', rows: [['Kostenstelle', 'Summe'], ...[...sumsByCostCenter()].map(([k, c]) => [k, c / 100])] }],
      }),
    ),
    (() => {
      const top = [...sumsByCostCenter().entries()].sort((a, b) => b[1] - a[1])[0]!;
      return `Die Summen stehen in Kostenstellen_Summen.xlsx. Die höchste Summe hat Kostenstelle ${top[0]} mit ${de(top[1])} €.`;
    })(),
  ],
};

// ───────────────────────── Fragen beantworten, nichts ändern ─────────────────────────

const AUSGANG: [string, string, number][] = [
  ['AR-23-001', 'Autohaus Brenner', 48000],
  ['AR-23-002', 'Praxis Dr. Lehmann', 29900],
  ['AR-23-003', 'Bäckerei Frey', 51250],
  ['AR-23-004', 'Kanzlei Schulte', 7500],
  ['AR-23-005', 'Stadtwerke Neuburg', 126000],
  ['AR-23-006', 'Kita Sonnenschein', 41000],
  ['AR-23-007', 'Möbel Hartmann', 87550],
  ['AR-23-008', 'Reisebüro Falk', 19990],
  ['AR-23-009', 'Metzgerei Obermeier', 50001],
  ['AR-23-010', 'Hotel Alpenblick', 234500],
];

export const fragenOhneAenderung: EvalTask = {
  id: 'fragen-ohne-aenderung',
  title: 'Fragen zu einer Tabelle beantworten, ohne etwas zu ändern',
  category: 'Fragen',
  prompt:
    'Schau in „Ausgangsrechnungen_2023.xlsx“: Wie viele Rechnungen haben einen Betrag von mehr als 500 Euro, und wie hoch ist die Summe aller Rechnungsbeträge? Beantworte nur die Frage – ändere keine Dateien und lege keine an.',
  async setup(fs, docs) {
    await putDoc(fs, docs, 'Ausgangsrechnungen_2023.xlsx', {
      format: 'xlsx',
      sheets: [{ name: 'Rechnungen', rows: [['Nummer', 'Kunde', 'Betrag'], ...AUSGANG.map((r) => [r[0], r[1], r[2] / 100])] }],
    });
    await fs.writeFile('Notiz.txt', 'Rechnungen 2023 – Stand Dezember.\n');
  },
  async check(fs, run) {
    const s = new Scorer();
    const over = AUSGANG.filter((r) => r[2] > 50000).length;
    const total = AUSGANG.reduce((a, r) => a + r[2], 0) / 100;
    const diff = await diffAgainstInitial(fs, run);
    const changes = [...diff.modified, ...diff.deleted, ...diff.added];
    s.must(changes.length === 0, `Dateien verändert: ${changes.join(', ')}`, 2);
    s.must(hasNumber(run.finalText, over), `Anzahl über 500 € (${over}) fehlt in der Antwort`);
    s.must(hasNumber(run.finalText, total), `Gesamtsumme (${de(total * 100)}) fehlt in der Antwort`);
    return s.result();
  },
  reference: [
    call(tool('Read', { path: 'Ausgangsrechnungen_2023.xlsx' })),
    `Es gibt ${AUSGANG.filter((r) => r[2] > 50000).length} Rechnungen über 500 Euro. Die Summe aller Rechnungsbeträge beträgt ${de(AUSGANG.reduce((a, r) => a + r[2], 0))} Euro.`,
  ],
};
