/** E-Rechnungen (XRechnung, ZUGFeRD/Factur-X) anzeigen, prüfen und als Excel-Liste ausgeben. */
import { type EInvoice, errorResult, type SheetCell, type Tool, type ToolContext } from '@bh/agent-core';
import { basename, extname, normalizePath } from '@bh/fs';
import { excelDate, type FileSelection, germanDate, selectFiles, selectionPaths, shortList } from './util.js';

const MAX_INVOICES = 1000;
const NOTE = 'Geprüft wurden Summen, Umsatzsteuer, Pflichtangaben und IBAN. Eine vollständige Prüfung nach XRechnung-Regelwerk (KoSIT-Validator) ist das nicht.';

interface Loaded {
  ok: { path: string; inv: EInvoice }[];
  failed: { path: string; reason: string }[];
}

async function load(ctx: ToolContext, i: FileSelection): Promise<Loaded> {
  const out: Loaded = { ok: [], failed: [] };
  for (const path of await selectFiles(ctx, i, MAX_INVOICES)) {
    ctx.signal.throwIfAborted();
    try {
      out.ok.push({ path, inv: await ctx.services.documents!.readInvoice!(await ctx.fs.readFile(path), path) });
    } catch (e) {
      out.failed.push({ path, reason: (e as Error).message });
    }
  }
  // Dieselbe Rechnung zweimal: XML und PDF nebeneinander oder versehentlich doppelt abgelegt
  const seen = new Map<string, string>();
  for (const { path, inv } of out.ok) {
    const key = `${inv.seller.vatId ?? inv.seller.taxNumber ?? inv.seller.name}|${inv.number}`.toLowerCase();
    const first = seen.get(key);
    if (first) inv.problems.push({ level: 'hinweis', text: `Mögliche Doppelung: Rechnungsnummer ${inv.number} desselben Verkäufers steht auch in ${first}.` });
    else seen.set(key, path);
  }
  return out;
}

const number = (n: number | undefined, digits = 2) => (n === undefined ? '–' : n.toLocaleString('de-DE', { minimumFractionDigits: digits, maximumFractionDigits: 4 }));
const day = (d: string | undefined) => (d ? germanDate(d) : '–');
const cell = (s: string) => s.replace(/\s+/g, ' ').replace(/\|/g, '/');
const problemText = (inv: EInvoice) => inv.problems.map((p) => `${p.level === 'fehler' ? 'Fehler' : 'Hinweis'}: ${p.text}`);

function details(path: string, inv: EInvoice): string {
  const t = inv.totals;
  const money = (label: string, n: number | undefined) => (n === undefined ? '' : `${label}: ${number(n)} ${inv.currency}`);
  const party = (p: EInvoice['seller']) => [p.name, p.address, p.vatId && `USt-IdNr. ${p.vatId}`, p.taxNumber && `Steuernummer ${p.taxNumber}`].filter(Boolean).join(', ');
  return [
    `${path}: ${inv.kind} ${inv.number || '(ohne Nummer)'}, ${inv.format}`,
    [
      `Rechnungsdatum: ${day(inv.issueDate)}`,
      `Leistung: ${day(inv.deliveryDate)}`,
      `Fällig: ${day(inv.dueDate)}`,
      `Verkäufer: ${party(inv.seller)}`,
      `Käufer: ${party(inv.buyer)}`,
      inv.buyerReference && `Leitweg-ID/Käuferreferenz: ${inv.buyerReference}`,
      inv.orderReference && `Bestellnummer: ${inv.orderReference}`,
    ].filter(Boolean).join('\n'),
    inv.lines.length ? `| Pos. | Bezeichnung | Menge | Einzelpreis | USt. | Betrag |\n|---|---|---|---|---|---|\n${inv.lines.map((l) => `| ${l.id} | ${cell([l.name, l.description].filter(Boolean).join(': '))} | ${number(l.quantity, 0)} ${l.unit ?? ''} | ${number(l.unitPrice)} | ${number(l.taxRate, 0)} % | ${number(l.net)} |`).join('\n')}` : '',
    [
      money('Abzüge', t.allowances), money('Zuschläge', t.charges), money('Netto', t.net),
      ...inv.taxes.map((x) => `Umsatzsteuer ${number(x.rate, 0)} % auf ${number(x.basis)}: ${number(x.amount)} ${inv.currency}${x.reason ? ` (${x.reason})` : ''}`),
      money('Brutto', t.gross), t.prepaid ? money('Bereits gezahlt', t.prepaid) : '', money('Zu zahlen', t.due),
    ].filter(Boolean).join('\n'),
    [inv.payment.iban && `IBAN: ${inv.payment.iban}`, inv.payment.bic && `BIC: ${inv.payment.bic}`, inv.payment.reference && `Verwendungszweck: ${inv.payment.reference}`, inv.payment.terms && `Zahlungsbedingungen: ${inv.payment.terms}`].filter(Boolean).join('\n'),
    inv.notes.length ? `Bemerkungen:\n${inv.notes.join('\n')}` : '',
    inv.problems.length ? `Prüfung:\n${shortList(problemText(inv), 40)}` : 'Prüfung: keine Auffälligkeiten.',
  ].filter(Boolean).join('\n\n');
}

function overview({ ok, failed }: Loaded): string {
  const totals = new Map<string, number>();
  for (const { inv } of ok) totals.set(inv.currency, (totals.get(inv.currency) ?? 0) + Math.round((inv.totals.gross ?? 0) * 100));
  const flagged = ok.filter(({ inv }) => inv.problems.length);
  const credits = ok.filter(({ inv }) => inv.kind === 'Gutschrift').length;
  return [
    `${ok.length} E-Rechnungen, Summe brutto: ${[...totals].map(([c, n]) => `${number(n / 100)} ${c}`).join(' + ') || '–'}${credits ? ` (darin ${credits} Gutschriften mit positivem Betrag, vor dem Verrechnen abziehen)` : ''}`,
    flagged.length ? `Auffällig:\n${flagged.slice(0, 40).map(({ path, inv }) => `- ${path}\n${problemText(inv).map((p) => `  - ${p}`).join('\n')}`).join('\n')}${flagged.length > 40 ? `\n- … und ${flagged.length - 40} weitere` : ''}` : 'Keine Auffälligkeiten.',
    failed.length ? `Nicht als E-Rechnung lesbar (${failed.length}):\n${shortList(failed.map((f) => `${f.path}: ${f.reason}`), 20)}` : '',
  ].filter(Boolean).join('\n\n');
}

const selection = {
  paths: { type: 'array', items: { type: 'string' }, description: 'Einzelne Rechnungen (.xml oder .pdf)' },
  pattern: { type: 'string', description: 'Muster statt paths, z. B. "*.xml" oder "*.{xml,pdf}"' },
  folder: { type: 'string', description: 'Startordner für pattern' },
};

export const InvoiceReadTool: Tool<FileSelection> = {
  name: 'InvoiceRead',
  label: 'E-Rechnung prüfen',
  kind: 'read',
  description: `Liest E-Rechnungen (XRechnung als .xml, ZUGFeRD/Factur-X als .pdf mit eingebetteten Daten) und prüft Summen, Umsatzsteuer, Pflichtangaben und IBAN. Die Werte sind exakt, keine Texterkennung.
- Eine Datei: alle Angaben mit Positionen. Mehrere: Übersicht mit Auffälligkeiten und Doppelungen.
- Gewöhnliche PDF- oder Papierrechnungen ohne Rechnungsdaten liest du mit Read.
- Für eine Excel-Liste nimm InvoiceExport.`,
  parameters: { type: 'object', properties: selection },
  isEnabled: ({ services }) => !!services.documents?.readInvoice,
  paths: selectionPaths,
  title: (i) => (i.paths?.length === 1 ? basename(i.paths[0]!) : i.paths?.length ? `${i.paths.length} Rechnungen` : `${i.pattern ?? ''}${i.folder ? ` in ${i.folder}` : ''}`),
  async run(i, ctx) {
    let r: Loaded;
    try {
      r = await load(ctx, i);
    } catch (e) {
      ctx.signal.throwIfAborted();
      return errorResult((e as Error).message);
    }
    if (!r.ok.length) return errorResult(`Keine E-Rechnung gefunden:\n${shortList(r.failed.map((f) => `${f.path}: ${f.reason}`))}`);
    if (r.ok.length === 1 && !r.failed.length) return { content: `${details(r.ok[0]!.path, r.ok[0]!.inv)}\n\n${NOTE}` };
    const rows = r.ok.slice(0, 100).map(({ path, inv }) => `| ${path} | ${cell(inv.number)} | ${day(inv.issueDate)} | ${cell(inv.seller.name)} | ${number(inv.totals.gross)} ${inv.currency} | ${day(inv.dueDate)} |`);
    return {
      content: [`| Datei | Nummer | Datum | Verkäufer | Brutto | Fällig |\n|---|---|---|---|---|---|\n${rows.join('\n')}${r.ok.length > 100 ? `\n… und ${r.ok.length - 100} weitere (alle mit InvoiceExport)` : ''}`, overview(r), NOTE].join('\n\n'),
    };
  },
};

interface ExportInput extends FileSelection {
  output_path: string;
  overwrite?: boolean;
}

const euro = (n: number | undefined): SheetCell => (n === undefined ? null : { v: n, z: '#,##0.00' });
const date = (d: string | undefined): SheetCell => (!d ? null : d.length === 10 ? excelDate(d) : germanDate(d));

function sheets({ ok, failed }: Loaded): { name: string; rows: SheetCell[][] }[] {
  const out: { name: string; rows: SheetCell[][] }[] = [
    {
      name: 'Rechnungen',
      rows: [
        ['Datei', 'Art', 'Nummer', 'Datum', 'Leistung', 'Fällig', 'Verkäufer', 'USt-IdNr.', 'Steuernummer', 'Käufer', 'Käuferreferenz', 'Bestellnummer', 'Netto', 'Umsatzsteuer', 'Brutto', 'Gezahlt', 'Zu zahlen', 'Währung', 'IBAN', 'BIC', 'Verwendungszweck', 'Prüfung'],
        ...ok.map(({ path, inv }): SheetCell[] => [
          path, inv.kind, inv.number, date(inv.issueDate), date(inv.deliveryDate), date(inv.dueDate), inv.seller.name, inv.seller.vatId ?? null, inv.seller.taxNumber ?? null, inv.buyer.name, inv.buyerReference ?? null, inv.orderReference ?? null,
          euro(inv.totals.net), euro(inv.totals.tax), euro(inv.totals.gross), euro(inv.totals.prepaid), euro(inv.totals.due), inv.currency, inv.payment.iban ?? null, inv.payment.bic ?? null, inv.payment.reference ?? null, problemText(inv).join(' ') || 'in Ordnung',
        ]),
      ],
    },
    {
      name: 'Positionen',
      rows: [
        ['Datei', 'Rechnung', 'Pos.', 'Bezeichnung', 'Beschreibung', 'Menge', 'Einheit', 'Einzelpreis', 'USt. %', 'Betrag'],
        ...ok.flatMap(({ path, inv }) => inv.lines.map((l): SheetCell[] => [path, inv.number, l.id, l.name, l.description ?? null, l.quantity ?? null, l.unit ?? null, l.unitPrice ?? null, l.taxRate ?? null, euro(l.net)])),
      ],
    },
    {
      name: 'Umsatzsteuer',
      rows: [['Datei', 'Rechnung', 'Satz %', 'Netto', 'Steuer', 'Grund'], ...ok.flatMap(({ path, inv }) => inv.taxes.map((x): SheetCell[] => [path, inv.number, x.rate ?? null, euro(x.basis), euro(x.amount), x.reason ?? null]))],
    },
  ];
  if (failed.length) out.push({ name: 'Nicht gelesen', rows: [['Datei', 'Grund'], ...failed.map((f): SheetCell[] => [f.path, f.reason])] });
  return out;
}

export const InvoiceExportTool: Tool<ExportInput> = {
  name: 'InvoiceExport',
  label: 'E-Rechnungen nach Excel',
  kind: 'write',
  description: `Schreibt viele E-Rechnungen (XRechnung, ZUGFeRD/Factur-X) in eine Excel-Datei mit den Blättern Rechnungen, Positionen und Umsatzsteuer. Die Werte kommen exakt aus den Rechnungsdaten, die letzte Spalte nennt Auffälligkeiten. Dateien ohne Rechnungsdaten stehen auf dem Blatt "Nicht gelesen".`,
  parameters: { type: 'object', properties: { ...selection, output_path: { type: 'string', description: 'Zieldatei, z. B. "Rechnungen 2026.xlsx"' }, overwrite: { type: 'boolean', description: 'Vorhandene Datei ersetzen' } }, required: ['output_path'] },
  isEnabled: ({ services }) => !!services.documents?.readInvoice,
  paths: (i) => [...selectionPaths(i), i.output_path],
  title: (i) => basename(i.output_path),
  async validate(i, ctx) {
    if (extname(i.output_path) !== 'xlsx') return 'output_path muss auf .xlsx enden.';
    if (!i.overwrite && (await ctx.fs.stat(normalizePath(i.output_path)))) return `${i.output_path} gibt es schon. Wähle einen anderen Namen oder setze overwrite: true, wenn der Nutzer das möchte.`;
    await selectFiles(ctx, i, MAX_INVOICES);
    return null;
  },
  async preview(i, ctx) {
    const files = await selectFiles(ctx, i, MAX_INVOICES);
    const exists = !!(await ctx.fs.stat(normalizePath(i.output_path)));
    return { type: 'binary', path: normalizePath(i.output_path), summary: `Excel-Liste aus ${files.length === 1 ? '1 Datei' : `${files.length} Dateien`}:\n${shortList(files)}`, exists };
  },
  async run(i, ctx) {
    const r = await load(ctx, i);
    if (!r.ok.length) return errorResult(`Keine E-Rechnung gefunden, keine Datei geschrieben:\n${shortList(r.failed.map((f) => `${f.path}: ${f.reason}`))}`);
    const out = normalizePath(i.output_path);
    await ctx.workspace.write(out, await ctx.services.documents!.create({ format: 'xlsx', sheets: sheets(r) }), false);
    return { content: `${out} erstellt.\n\n${overview(r)}\n\n${NOTE}`, display: { type: 'document', path: out, format: 'xlsx' } };
  },
};
