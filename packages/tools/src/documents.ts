import { type CreateDocumentSpec, type DesignChoice, errorResult, type LetterSpec, type OfficeEditResult, type OfficeEditSpec, type SheetChart, type SheetCell, type SlideSpec, type Tool, type ToolContext } from '@bh/agent-core';
import type { JsonSchema } from '@bh/model-client';
import { editScript, readScriptResult, wrapScript } from './office-live.js';
import { basename, extname, normalizePath } from '@bh/fs';
import { claimsToCheck, editCheck, lookAt, REVIEW, textsIn, unreadSources } from './office-look.js';
import { typedColumn } from './browser-table.js';
import { otherTemplates, deckReport, DESIGN_SCHEMA, findTemplate, loadImages, slideImages, SLIDE_HELP, SLIDE_PROPERTIES } from './slides.js';
import { formatSize, unknownField } from './util.js';

interface CreateInput {
  path: string;
  format?: 'docx' | 'pdf' | 'xlsx' | 'pptx';
  title?: string;
  subtitle?: string;
  letter?: LetterSpec;
  signatures?: string[];
  markdown?: string;
  sheets?: { name: string; rows?: (string | number | boolean | null)[][]; source?: string; charts?: SheetChart[] }[];
  slides?: SlideSpec[];
  design?: DesignChoice;
  template?: string;
  footer?: string;
}

/** Bilder im Markdown: ![Beschreibung](pfad) */
const markdownImages = (md: string): string[] => [...md.matchAll(/!\[[^\]]*\]\(\s*<?([^)>\s]+(?: [^)>"]+)?)>?(?:\s+"[^"]*")?\s*\)/g)].map((m) => m[1]!).filter((p) => !/^[a-z]+:/i.test(p));

/** Formel statt Text. Formeln, die andere Programme starten oder Daten nach außen schicken könnten, bleiben Text. */
const isFormulaText = (v: unknown): v is string => typeof v === 'string' && /^=[^=\s]/.test(v) && !/\||\bWEBSERVICE\s*\(/i.test(v);
const GERMAN_FORMULA = /;|\b(SUMME|MITTELWERT|WENN|WENNFEHLER|ANZAHL2?|SVERWEIS|RUNDEN|SUMMEWENNS?|ZÄHLENWENNS?|HEUTE|UND|ODER)\s*\(/iu;

function formatOf(i: CreateInput): 'docx' | 'pdf' | 'xlsx' | 'pptx' | null {
  const f = (i.format ?? extname(i.path)) as string;
  return ['docx', 'pdf', 'xlsx', 'pptx'].includes(f) ? (f as 'docx') : null;
}

/** Tag, Monat und Jahr als Vergleichswert: „23. Dezember 2026“ und „23.12.2026“ sind dasselbe Datum */
function dayOf(text: string): string {
  const months = ['jan', 'feb', 'mär', 'apr', 'mai', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dez'];
  const m = /(\d{1,2})\.\s*(\d{1,2}\.|\p{L}+)\s*(\d{4})/u.exec(text);
  if (!m) return text.trim();
  const month = parseInt(m[2]!, 10) || months.indexOf(m[2]!.slice(0, 3).toLowerCase()) + 1;
  return `${Number(m[1])}.${month}.${m[3]}`;
}

/** Ohne Datum gilt heute; Einträge dürfen auch mehrzeilige Texte sein. Das Datum steht nur einmal im Brief */
export function letterOf(l: CreateInput['letter']): LetterSpec | undefined {
  if (!l || typeof l !== 'object') return undefined;
  const list = (v: unknown) => (Array.isArray(v) ? v : v ? [v] : []).flatMap((x) => String(x).split('\n'));
  const value = (x: string) => /^\s*(?:(?:angebots|brief)?datum|date)\s*:?\s+(.*\d.*)$/i.exec(x)?.[1]?.trim();
  const details = list(l.details);
  const date = l.date || details.map(value).find(Boolean) || new Date().toLocaleDateString('de-DE', { day: 'numeric', month: 'long', year: 'numeric' });
  return { ...l, from: list(l.from), to: list(l.to), details: details.filter((x) => { const v = value(x); return !v || dayOf(v) !== dayOf(date); }), date };
}

/** Zeilen eines Blatts: angegebene, und dahinter die Tabelle aus einer Datei mit erkannten Zahlen und Daten */
async function sheetRows(ctx: ToolContext, s: NonNullable<CreateInput['sheets']>[number]): Promise<SheetCell[][]> {
  const own: SheetCell[][] = (s.rows ?? []).map((r) => r.map((v) => (isFormulaText(v) ? { f: v.slice(1) } : v)));
  if (!s.source) return own;
  const p = normalizePath(s.source);
  const t = await ctx.services.documents!.readTable!(await ctx.fs.readFile(p), p);
  const columns = t.headers.map((h) => typedColumn(h, t.rows.map((r) => r[h] ?? ''), false));
  return [...own, ...(own.length ? [[]] : []), t.headers, ...t.rows.map((_, y) => columns.map((c) => c.cells[y] ?? null))];
}

const CHART_SCHEMA = {
  type: 'object',
  properties: { type: { type: 'string', enum: ['column', 'bar', 'line', 'area', 'pie', 'doughnut'] }, title: { type: 'string' }, category: { type: 'string', description: 'Überschrift der Bezeichnungsspalte (oder Zellbereich wie "A4:A6")' }, values: { type: 'array', items: { type: 'string' }, description: 'Überschriften der Wertespalten (oder gleich lange Zellbereiche wie ["B4:B6", "C4:C6"])' }, stacked: { type: 'boolean' } },
  required: ['type'],
};
const SHEETS_SCHEMA = {
  type: 'array',
  items: {
    type: 'object',
    properties: {
      name: { type: 'string' },
      rows: { type: 'array', items: { type: 'array' } },
      source: { type: 'string', description: 'statt rows: vorhandene Datei (.csv, .xlsx), deren Tabelle das Blatt füllt, z. B. Rohdaten' },
      charts: {
        type: 'array',
        items: CHART_SCHEMA,
      },
    },
    required: ['name'],
  },
};

const sheetError = (sheets: NonNullable<CreateInput['sheets']>): string | null => {
  const empty = sheets.find((s) => !s.source && !Array.isArray(s.rows));
  if (empty) return `Das Blatt „${empty.name}“ braucht rows oder source.`;
  const german = sheets.flatMap((s) => (s.rows ?? []).flat()).find((v) => isFormulaText(v) && GERMAN_FORMULA.test(v.replace(/"[^"]*"/g, '')));
  return german ? `Die Formel ${String(german).slice(0, 80)} braucht englische Funktionsnamen (z. B. SUM statt SUMME) und Kommas als Trennzeichen.` : null;
};
const sheetInputs = (ctx: ToolContext, sheets: NonNullable<CreateInput['sheets']>) => Promise.all(sheets.map(async (s) => ({ name: s.name, charts: s.charts, rows: await sheetRows(ctx, s) })));

/** Mehrere Absätze untereinander, sonst hält das Modell sie für einen einzigen und liest zur Kontrolle nach */
const paragraphs = (text: string): string => {
  const lines = text.split('\n').filter((l) => l.trim());
  return lines.length > 1 ? `${lines.length} Absätze\n${lines.slice(0, 12).map((l) => `    ${l.replace(/^#{1,6} (.*)/, '$1 (Überschrift)').slice(0, 200)}`).join('\n')}` : text.replace(/\n/g, ' ').slice(0, 300);
};

export const CreateDocumentTool: Tool<CreateInput> = {
  name: 'CreateDocument',
  label: 'Dokument erstellen',
  kind: 'write',
  description: `Erstellt ein neues Office-Dokument oder PDF, fertig gestaltet, und zeigt dir danach das Ergebnis als Bild.
- docx / pdf: aus markdown (Überschriften ab #, Absätze, **fett**, *kursiv*, Listen, Tabellen; in docx auch Bilder aus dem Ordner: ![Unterschrift](pfad)). title und subtitle stehen oben, wiederhole sie nicht im Text.
  Briefe, Angebote, Rechnungen, Mahnungen (docx): letter statt title und subtitle; markdown beginnt dann mit der Anrede und endet mit Grußformel und Name. Den Briefkopf setzt die App, fehlende Anschriften markiert sie als [Platzhalter]. Positionen und Summen gehören in EINE Tabelle, Summen als letzte Zeilen, Gesamtbetrag **fett**. Nur Rechnungen und Mahnungen bitten um Zahlung und nennen die Bankverbindung, ohne Angabe als [IBAN]; ein Angebot nie.
  Verträge, Protokolle, Abnahmen (docx): signatures = ["Nordlicht IT GmbH", "Förde Marine GmbH"] setzt ans Ende Linien für Ort, Datum und Unterschrift; schreib sie nicht selbst.
  Erfinde nichts: keine Gründe, Zusagen, Ursachen, Kunden, Nummern oder Kontaktdaten, die weder der Nutzer noch die Dateien nennen. Was fehlt, schreibst du als [Platzhalter] und sagst es dem Nutzer.
- xlsx: aus sheets (Blätter mit name und rows; erste Zeile = Spaltenüberschriften; Zahlen als Zahlen, Anteile als 0.21, Datum als "2026-01-31"; Formeln als Text mit "=", englischen Funktionsnamen, Komma als Trennzeichen und Punkt in Zahlen, z. B. "=SUM(B2:B9)*1.19"; bei Bezügen auf ein anderes Blatt den Blattnamen vor JEDE Zelle schreiben, z. B. "=(Bilanz!C19+Bilanz!C20)/Bilanz!C7"). Mehrere Tabellen auf einem Blatt: Leerzeile, Titelzeile, Überschriften, Daten. charts zeichnet Diagramme aus Spaltenüberschriften (category, values) oder gleich langen Zellbereichen derselben Zeilen (z. B. "A4:A6", ["B4:B6","C4:C6"]); bei gegliederten Tabellen wie Bilanz/GuV mit Zwischensummen liegen Diagrammdaten sauber in kleinen Auswertungstabellen (z. B. auf einem Blatt „Kennzahlen“ oder „Diagramme“). Vorhandene Daten (.csv, .xlsx) tippst du nie ab: source nennt die Datei, die App übernimmt alle Zeilen. Auswertungen daraus rechnest du als Formel auf dieses Blatt, z. B. "=SUMIFS(Rohdaten!D2:D35,Rohdaten!B2:B35,A3)"; dafür brauchst du kein Python. Änderbare Sätze (Zuschläge, Steuer) stehen einmal in eigenen Zellen. Handelskalkulation: Einkaufspreis + Handlungskosten = Selbstkosten, + Gewinn = Barverkaufspreis; Skonto und Rabatt für Kunden im Hundert, also geteilt durch (1 − Satz), danach Umsatzsteuer; den Betrag als Differenz beider Preise rechnen, damit die Zeile aufgeht.
- pptx: aus slides. Plane die ganze Präsentation und übergib alle Folien in einem Aufruf.
Gestaltung: Gibt es eine zentrale Vorlage der Firma, wird sie von selbst verwendet. template nimmt eine andere (Pfad im Ordner oder Name einer zentralen); "keine" nur, wenn der Nutzer ausdrücklich eine andere Gestaltung will, dann gilt design. Vorhandene Dateien musst du dir für die Gestaltung nicht ansehen.
Eine bestehende Datei wird ersetzt (vorher gesichert). Zum Ändern: SlidesEdit für Folien, OfficeEdit für Text und Zellen.
${SLIDE_HELP}`,
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Zieldatei, z. B. "Berichte/Übersicht.docx"' },
      format: { type: 'string', enum: ['docx', 'pdf', 'xlsx', 'pptx'], description: 'ergibt sich sonst aus der Endung' },
      title: { type: 'string', description: 'Titel des Dokuments; bei pptx nicht zusätzlich zu einer Titelfolie' },
      subtitle: { type: 'string', description: 'Nur docx' },
      markdown: { type: 'string', description: 'Inhalt für docx/pdf' },
      letter: {
        type: 'object',
        description: 'Briefkopf für docx',
        properties: {
          from: { type: 'array', items: { type: 'string' }, description: 'Absender, je Zeile ein Eintrag' },
          to: { type: 'array', items: { type: 'string' }, description: 'Empfänger: Firma, "z. H. …", Straße, PLZ Ort' },
          date: { type: 'string', description: 'sonst heute' },
          details: { type: 'array', items: { type: 'string' }, description: 'z. B. "Angebotsnummer: A-17"' },
          subject: { type: 'string', description: 'Betreff ohne das Wort „Betreff“' },
        },
      },
      signatures: { type: 'array', items: { type: 'string' }, description: 'Nur docx: wer unterschreibt' },
      sheets: SHEETS_SCHEMA,
      slides: { type: 'array', items: { type: 'object', properties: SLIDE_PROPERTIES, required: ['title'] } },
      template: { type: 'string', description: 'Vorlage für docx/pptx: Name einer zentralen Vorlage (nennt der Nutzer eine, genau diesen Namen), Pfad oder "keine"' },
      design: DESIGN_SCHEMA,
      footer: { type: 'string', description: 'Nur pptx: Text der Fußzeile' },
    },
    required: ['path'],
  },
  isEnabled: ({ services }) => !!services.documents,
  paths: (i) => [i.path, ...(i.sheets ?? []).flatMap((s) => (s.source ? [s.source] : [])), ...slideImages(i.slides), ...markdownImages(i.markdown ?? '')],
  title: (i) => basename(i.path),
  validate(i) {
    const f = formatOf(i);
    if (!f) return 'Format unbekannt: Endung .docx, .pdf, .xlsx oder .pptx verwenden oder format angeben.';
    if ((f === 'docx' || f === 'pdf') && !i.markdown) return `Für ${f} ist markdown nötig.`;
    if (f === 'xlsx' && !i.sheets?.length) return 'Für xlsx sind sheets nötig.';
    const wrong = f === 'xlsx' && sheetError(i.sheets!);
    if (wrong) return wrong;
    if (f === 'pptx' && !i.slides?.length) return 'Für pptx sind slides nötig.';
    return null;
  },
  async preview(i, ctx) {
    const p = normalizePath(i.path);
    const exists = !!(await ctx.fs.stat(p));
    const f = formatOf(i)!;
    const summary =
      f === 'xlsx'
        ? i.sheets!.map((s) => `${s.name}: ${s.source ? `Tabelle aus ${s.source}` : `${s.rows!.length} Zeilen`}`).join(', ')
        : f === 'pptx'
          ? `${i.slides!.length} Folien:\n${i.slides!.map((x, n) => `${n + 1}. ${x.title}`).join('\n')}`
          : (i.markdown ?? '').slice(0, 2000);
    return { type: 'binary', path: p, summary, exists };
  },
  async run(i, ctx) {
    const p = normalizePath(i.path);
    const f = formatOf(i)!;
    const docs = ctx.services.documents!;
    const notes: string[] = [];
    // Nur melden: Ablehnen hieße, das ganze Dokument noch einmal schreiben zu lassen
    const unknown = unknownField({ ...i, description: undefined }, CreateDocumentTool.parameters);
    if (unknown) notes.push(`Hinweis: ${unknown} Es wurde übergangen; ergänze den Inhalt bei Bedarf gezielt.`);
    let spec: CreateDocumentSpec;
    try {
      const template = f === 'docx' || f === 'pptx' ? await findTemplate(ctx, f, i.template, true) : undefined;
      if (template) notes.push(`Gestaltet nach der ${template.central ? 'zentralen ' : ''}Vorlage „${template.name}“.${i.design ? ` design wurde deshalb nicht angewendet.${template.central ? await otherTemplates(ctx, f as 'docx' | 'pptx', template.name) : ''}` : ''}`);
      const chosenDesign = i.design ?? ctx.services.defaultDesign?.();
      const look = template ? { template: template.bytes } : { design: chosenDesign };
      if (f === 'xlsx') spec = { format: 'xlsx', design: chosenDesign, sheets: await sheetInputs(ctx, i.sheets!) };
      else if (f === 'pptx') spec = { format: 'pptx', slides: i.slides!, title: i.title, footer: i.footer, ...look, images: await loadImages(ctx, slideImages(i.slides)) };
      else if (f === 'docx') spec = { format: 'docx', markdown: i.markdown!, title: i.title, subtitle: i.subtitle, letter: letterOf(i.letter), signatures: i.signatures, ...look, images: await loadImages(ctx, markdownImages(i.markdown!)) };
      else spec = { format: 'pdf', markdown: i.markdown!, title: i.title };
    } catch (e) {
      return errorResult((e as Error).message);
    }
    const deck = spec.format === 'pptx' && docs.createDeck ? await docs.createDeck(spec) : undefined;
    const bytes = deck?.bytes ?? (await docs.create(spec));
    if (spec.format === 'xlsx' && docs.auditXlsx) {
      const issues = docs.auditXlsx(spec.sheets);
      if (issues.length) notes.push(`Achtung, Formeln prüfen und mit OfficeEdit (cells) korrigieren:\n${issues.map((w) => `- ${w}`).join('\n')}`);
    }
    const outside = i.markdown ?? textsIn(i.slides);
    const existed = !!(await ctx.fs.stat(p));
    await ctx.workspace.write(p, bytes);
    const report = f === 'pptx' ? await deckReport(ctx, p, bytes, deck?.warnings ?? []) : await lookAt(ctx, p, bytes, { max: 2 }).then((l) => ({ content: l.images ? `${l.text}\nSieh genau hin: Text vollständig und lesbar, nichts abgeschnitten oder doppelt, Tabellen und Abstände sauber? ${REVIEW} Einzelheiten besserst du mit ${ctx.services.liveOffice ? 'OfficeScript' : 'OfficeEdit'} nach, statt alles neu zu erstellen.` : l.text, images: l.images }));
    return {
      content: [`${p} ${existed ? 'ersetzt' : 'erstellt'} (${deck ? `${deck.changed.length} Folien, ` : ''}${formatSize(bytes.length)}).`, ...notes, report.content, ...(f === 'xlsx' ? [] : [unreadSources(ctx, outside), await claimsToCheck(ctx, outside)])].filter(Boolean).join('\n'),
      images: report.images,
      display: { type: 'document', path: p, format: f },
    };
  },
};

export const PdfFormFieldsTool: Tool<{ path: string }> = {
  name: 'PdfFormFields',
  label: 'PDF-Formularfelder',
  kind: 'read',
  description: 'Listet die ausfüllbaren Felder eines PDF-Formulars (Name, Typ, aktueller Wert, Auswahlmöglichkeiten).',
  parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  isEnabled: ({ services }) => !!services.documents,
  paths: (i) => [i.path],
  title: (i) => basename(i.path),
  async run(i, ctx) {
    const fields = await ctx.services.documents!.listPdfFormFields(await ctx.fs.readFile(normalizePath(i.path)));
    if (!fields.length) return { content: 'Das PDF enthält keine ausfüllbaren Formularfelder.' };
    return {
      content: fields
        .map((f) => `- ${f.name} (${f.type})${f.value !== undefined && f.value !== '' ? ` = ${JSON.stringify(f.value)}` : ''}${f.options?.length ? ` Optionen: ${f.options.join(' | ')}` : ''}`)
        .join('\n'),
    };
  },
};

export const PdfFormFillTool: Tool<{ path: string; values: Record<string, string | boolean>; output_path?: string; flatten?: boolean }> = {
  name: 'PdfFormFill',
  label: 'PDF-Formular ausfüllen',
  kind: 'write',
  description: 'Füllt ein PDF-Formular aus (Feldnamen aus PdfFormFields). Ohne output_path wird "<Name>_ausgefüllt.pdf" daneben gespeichert. flatten: true macht die Felder unveränderlich.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string' },
      values: { type: 'object', description: 'Feldname → Wert (Text oder true/false)' },
      output_path: { type: 'string' },
      flatten: { type: 'boolean' },
    },
    required: ['path', 'values'],
  },
  isEnabled: ({ services }) => !!services.documents,
  paths: (i) => [i.path, i.output_path ?? i.path.replace(/\.pdf$/i, '_ausgefüllt.pdf')],
  title: (i) => basename(i.path),
  async run(i, ctx) {
    const src = normalizePath(i.path);
    const out = normalizePath(i.output_path ?? src.replace(/\.pdf$/i, '_ausgefüllt.pdf'));
    if (!i.values || typeof i.values !== 'object') return errorResult('values fehlt.');
    const bytes = await ctx.services.documents!.fillPdfForm(await ctx.fs.readFile(src), i.values, i.flatten);
    await ctx.workspace.write(out, bytes);
    return { content: `${Object.keys(i.values).length} Felder ausgefüllt → ${out}`, display: { type: 'document', path: out, format: 'pdf' } };
  },
};

interface OfficeEditInput {
  path: string;
  replacements?: { find: string; replace: string; all?: boolean; slide?: number }[];
  comments?: { find: string; text: string }[];
  track_changes?: boolean;
  cells?: { cell: string; sheet?: string; value?: string | number | boolean | null }[];
  table?: string | string[][];
  table_number?: number;
  insert_rows?: OfficeEditSpec['insertRows'];
  insert_columns?: OfficeEditSpec['insertColumns'];
  delete?: OfficeEditSpec['remove'];
  sort?: OfficeEditSpec['sort'];
  add_sheets?: CreateInput['sheets'];
  add_charts?: OfficeEditSpec['addCharts'];
}

const gridOps = (i: OfficeEditInput) => !!(i.insert_rows?.length || i.insert_columns?.length || i.delete?.length || i.sort?.length || i.add_sheets?.length || i.add_charts?.length);

type OfficeKind = 'docx' | 'xlsx' | 'pptx';

function officeKind(path: string): OfficeKind | null {
  const kind = extname(path).toLowerCase().replace(/m$/, 'x');
  return kind === 'docx' || kind === 'xlsx' || kind === 'pptx' ? kind : null;
}

async function dryRun(i: OfficeEditInput, ctx: ToolContext): Promise<OfficeEditResult> {
  const p = normalizePath(i.path);
  const spec: OfficeEditSpec = { replacements: i.replacements, comments: i.comments, trackChanges: !!i.track_changes, cells: i.cells, ...(i.table?.length ? { table: { rows: i.table, number: i.table_number } } : {}), insertRows: i.insert_rows, insertColumns: i.insert_columns, remove: i.delete, sort: i.sort, addCharts: i.add_charts, ...(i.add_sheets?.length ? { addSheets: await sheetInputs(ctx, i.add_sheets) } : {}) };
  return ctx.services.documents!.editOffice!(await ctx.fs.readFile(p), officeKind(p)!, spec);
}

/** Vorher/Nachher als Text für Vorschau und Verlauf */
function changeText(r: OfficeEditResult, kind: OfficeKind): { before: string; after: string } {
  if (kind !== 'docx') {
    return {
      before: r.changes.map((c) => `${c.where}: ${c.before || '(leer)'}`).join('\n'),
      after: r.changes.map((c) => `${c.where}: ${c.after || '(leer)'}`).join('\n'),
    };
  }
  return { before: r.changes.map((c) => c.before).join('\n\n'), after: r.changes.map((c) => c.after).join('\n\n') };
}

/** cells darf auch formula nennen */
let EDIT_SCHEMA: JsonSchema;

export const OfficeEditTool: Tool<OfficeEditInput> = {
  name: 'OfficeEdit',
  label: 'Office-Datei ändern',
  kind: 'write',
  description: `Ändert eine bestehende Word- (.docx), Excel- (.xlsx) oder PowerPoint-Datei (.pptx) gezielt. Layout, Formatierung, Kopf-/Fußzeilen, Bilder und Formeln bleiben erhalten. Lies die Datei vorher mit Read.
- Word: replacements = [{find, replace, all?}]. find ist Text genau wie Read ihn zeigt, ein Stück aus einem Absatz oder mehrere ganze Absätze hintereinander. Er muss eindeutig sein – sonst mehr umgebenden Text angeben oder all: true. Der neue Text übernimmt die Formatierung der Fundstelle. Neue Absätze und Überschriften gehen gleich mit: Zeilenumbruch in replace = eigener Absatz, „## “ davor = Überschrift, „- “ = Aufzählung, z. B. replace: "## Kurzfassung\\nDer Absatz selbst." (find ist dann nur der Absatz; Überschriften, die schon da sind, bleiben stehen)
- Word-Tabellen: Willst du Zeilen oder Spalten hinzufügen oder streichen oder mehrere Zellen ändern, gib in table die GANZE Tabelle als Markdown an, so wie sie danach aussehen soll. Die App gleicht ab, was neu ist, wegfällt oder sich ändert; Gestaltung und Breiten bleiben. Denk dabei an Nummern, Summen und Steuer.
- Word-Kommentare: comments = [{find, text}] hängt eine Anmerkung an die Textstelle find, der Text selbst bleibt unverändert. Nutze das, wenn der Nutzer Hinweise, Rückfragen oder eine Durchsicht möchte. Lässt sich mit replacements kombinieren; find bezieht sich dann auf den neuen Text.
- track_changes: true markiert die Änderungen als Änderungsverfolgung, die man in Word annehmen oder ablehnen kann. Nutze das bei Verträgen und fremden Dokumenten oder wenn der Nutzer Änderungen nachvollziehen will.
- Excel: cells = [{cell: "B3", sheet?, value}]. value ist eine Zahl, Text, true/false oder null (leert die Zelle); eine Formel als Text mit "=" und englischen Funktionsnamen, z. B. "=SUM(B2:B9)". Ohne sheet gilt das erste Blatt. Das Zellformat bleibt.
- Excel-Zeilen und -Spalten: insert_rows = [{after: "Monitore", values: ["Drucker", 12000, 11000]}] fügt nach der Zeile mit „Monitore“ ein (after/before: Text in der Zeile oder Zeilennummer; ohne beides vor der Summenzeile). insert_columns = [{after: "Gesamt", title: "Anteil", formula: "=F2/$F$7", number: "0.0%"}]: formula steht für die erste Datenzeile und wird nach unten ausgefüllt; oder values mit einem Wert je Datenzeile. delete = [{row: "Zubehör"}, {column: "Q1"}]. sort = [{by: "Umsatz", descending: true}] ordnet die Datenzeilen, Kopf und Summe bleiben stehen; setz dafür keine Zellen von Hand. Alle Formeln, Summen, Farben und Diagramme passen sich von selbst an.
- Neues Excel-Blatt oder Diagramm: add_sheets = [{name, rows, charts}] wie bei CreateDocument, Formeln dürfen auf vorhandene Blätter zeigen, z. B. rows: [["Region","Umsatz"],["Nord","=SUMIFS(Kunden!$B$2:$B$9,Kunden!$C$2:$C$9,A2)"],["Summe","=SUM(B2:B2)"]], charts: [{type: "column", title: "Umsatz je Region"}]. add_charts = [{sheet, type, title, category, values}] setzt ein Diagramm zu einer vorhandenen Tabelle.
- PowerPoint: replacements wie bei Word, auch in Tabellen und Notizen. slide begrenzt auf eine Folie, z. B. {find: "2025", replace: "2026", slide: 3}. Der neue Text sollte ähnlich lang sein, damit er ins Textfeld passt.
- Folien neu, umbauen oder umgestalten: SlidesEdit. Neue Word-Tabellen, Schrift und Farben: OfficeScript, falls vorhanden, sonst Python (python-docx, openpyxl).`,
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Die .docx-, .xlsx- oder .pptx-Datei' },
      replacements: {
        type: 'array',
        description: 'Word und PowerPoint: zu ersetzende Textstellen',
        items: { type: 'object', properties: { find: { type: 'string' }, replace: { type: 'string' }, all: { type: 'boolean' }, slide: { type: 'integer', description: 'Nur PowerPoint: Foliennummer' } }, required: ['find', 'replace'] },
      },
      comments: {
        type: 'array',
        description: 'Nur Word: Kommentare an Textstellen',
        items: { type: 'object', properties: { find: { type: 'string' }, text: { type: 'string' } }, required: ['find', 'text'] },
      },
      track_changes: { type: 'boolean', description: 'Nur Word: als Änderungsverfolgung markieren' },
      cells: {
        type: 'array',
        description: 'Nur Excel: zu setzende Zellen',
        items: { type: 'object', properties: { cell: { type: 'string' }, sheet: { type: 'string' }, value: { type: ['string', 'number', 'boolean', 'null'] } }, required: ['cell'] },
      },
      table: { type: 'string', description: 'Nur Word: die ganze Tabelle als Markdown, wie sie danach aussehen soll, mit Kopfzeile und allen Zeilen' },
      table_number: { type: 'integer', description: 'Nur Word: die wievielte Tabelle (ab 1), falls mehrere ähnlich sind' },
      insert_rows: {
        type: 'array',
        description: 'Nur Excel: neue Zeilen',
        items: { type: 'object', properties: { sheet: { type: 'string' }, after: { type: ['string', 'number'], description: 'Text oder Nummer der Zeile davor' }, before: { type: ['string', 'number'] }, values: { type: 'array', items: { type: ['string', 'number', 'boolean', 'null'] }, description: 'Werte von links nach rechts; berechnete Spalten füllen sich selbst' } }, required: ['values'] },
      },
      insert_columns: {
        type: 'array',
        description: 'Nur Excel: neue Spalten',
        items: { type: 'object', properties: { sheet: { type: 'string' }, after: { type: 'string', description: 'Überschrift oder Buchstabe der Spalte davor; ohne Angabe ganz rechts' }, before: { type: 'string' }, title: { type: 'string', description: 'Überschrift' }, formula: { type: 'string', description: 'Formel für die erste Datenzeile' }, values: { type: 'array', items: { type: ['string', 'number', 'boolean', 'null'] } }, number: { type: 'string', description: 'Zahlenformat, z. B. 0.0% oder #,##0 €' } }, required: ['title'] },
      },
      delete: {
        type: 'array',
        description: 'Nur Excel: Zeilen oder Spalten löschen',
        items: { type: 'object', properties: { sheet: { type: 'string' }, row: { type: ['string', 'number'], description: 'Text oder Nummer der Zeile' }, column: { type: 'string', description: 'Überschrift oder Buchstabe' } } },
      },
      sort: { type: 'array', description: 'Nur Excel: Datenzeilen sortieren, nach Überschrift oder Buchstabe der Spalte; geschieht nach dem Einfügen und Löschen', items: { type: 'object', properties: { by: { type: 'string' }, descending: { type: 'boolean' }, sheet: { type: 'string' } }, required: ['by'] } },
      add_sheets: { ...SHEETS_SCHEMA, description: 'Nur Excel: neue Blätter, wie sheets bei CreateDocument' },
      add_charts: { type: 'array', description: 'Nur Excel: Diagramme zu vorhandenen Tabellen', items: { ...CHART_SCHEMA, properties: { sheet: { type: 'string' }, ...CHART_SCHEMA.properties } } },
    },
    required: ['path'],
  },
  isEnabled: ({ services }) => !!services.documents?.editOffice,
  paths: (i) => [i.path, ...(i.add_sheets ?? []).flatMap((s) => (s.source ? [s.source] : []))],
  title: (i) => basename(i.path),
  async validate(i, ctx) {
    const p = normalizePath(i.path);
    const kind = officeKind(p);
    if (!kind) return 'OfficeEdit kann nur .docx-, .xlsx- und .pptx-Dateien ändern. Für .doc/.xls/.ppt nutze Python, für Textdateien Edit.';
    const unknown = unknownField({ ...i, description: undefined }, EDIT_SCHEMA);
    if (unknown) return unknown;
    // Ohne value würde die Zelle still geleert
    const empty = i.cells?.find((c) => c.value === undefined && (c as { formula?: string }).formula === undefined);
    if (empty) return `Die Zelle ${empty.cell ?? ''} braucht value (null leert sie).`;
    const half = i.replacements?.find((r) => typeof r.find !== 'string' || typeof r.replace !== 'string');
    if (half) return 'Jeder Eintrag in replacements braucht find und replace.';
    if (kind === 'docx' && gridOps(i)) return 'insert_rows, insert_columns, delete, sort, add_sheets und add_charts gibt es nur bei Excel. Für eine Word-Tabelle gib in table die ganze Tabelle als Markdown an, so wie sie danach aussehen soll.';
    if (kind !== 'docx' && i.table?.length) return kind === 'xlsx' ? 'table gibt es nur bei Word. Für Excel nimm cells, insert_rows, insert_columns oder delete.' : 'table gibt es nur bei Word. Tabellen auf Folien änderst du mit SlidesEdit.';
    if (kind === 'docx' && !i.replacements?.length && !i.comments?.length && !i.table?.length) return 'Für Word-Dateien sind replacements, comments oder table nötig.';
    if (kind === 'pptx' && !i.replacements?.length) return 'Für PowerPoint-Dateien sind replacements nötig.';
    if (kind !== 'docx' && (i.comments?.length || i.track_changes)) return 'Kommentare und Änderungsverfolgung gibt es nur bei Word-Dateien.';
    if (kind === 'xlsx' && !i.cells?.length && !gridOps(i)) return 'Für Excel-Dateien ist mindestens eines nötig: cells, insert_rows, insert_columns, delete, sort, add_sheets, add_charts.';
    const wrong = i.add_sheets?.length && sheetError(i.add_sheets);
    if (wrong) return wrong;
    const st = await ctx.fs.stat(p);
    if (!st) return `${p} gibt es nicht. Neue Dokumente erstellt CreateDocument.`;
    if (!ctx.workspace.wasRead(p)) return `Lies ${p} zuerst mit Read, bevor du die Datei änderst.`;
    const stale = await ctx.workspace.staleReason(p);
    if (stale) return stale;
    try {
      await dryRun(i, ctx);
      return null;
    } catch (e) {
      return (e as Error).message;
    }
  },
  async preview(i, ctx) {
    const p = normalizePath(i.path);
    const r = await dryRun(i, ctx);
    return { type: 'diff', path: p, ...changeText(r, officeKind(p)!) };
  },
  async run(i, ctx) {
    const p = normalizePath(i.path);
    const kind = officeKind(p)!;
    const original = kind !== 'xlsx' ? await ctx.fs.readFile(p) : null;
    let r: OfficeEditResult;
    try {
      r = await dryRun(i, ctx);
    } catch (e) {
      return errorResult((e as Error).message);
    }
    // Ist die Datei im Editor offen (oder soll sie es sein), dort ändern: der Nutzer sieht es und kann es zurücknehmen
    const whole = !!i.table?.length || gridOps(i);
    const script = ctx.services.liveOffice && !p.endsWith('m') && !whole ? editScript(kind, { replacements: i.replacements, comments: i.comments, trackChanges: !!i.track_changes, cells: i.cells }) : null;
    const live = script ? await ctx.services.liveOffice!.run(p, wrapScript(script, kind), { open: !ctx.isSubagent }) : null;
    const usedLive = !!(live?.bytes && !readScriptResult(live.result).error);
    if (!usedLive) await ctx.workspace.write(p, r.bytes);
    const finalBytes = usedLive ? live!.bytes! : r.bytes;
    const slide = kind === 'pptx' && /^Folie (\d+)/.exec(r.changes[0]?.where ?? '')?.[1];
    if (slide) ctx.services.liveOffice?.showSlide?.(p, Number(slide));
    const check = original && r.changes.length
      ? await editCheck(
          ctx,
          (await ctx.services.documents!.extract(original, p, { maxChars: 400_000 }).catch(() => ({ text: '' }))).text,
          (await ctx.services.documents!.extract(finalBytes, p, { maxChars: 400_000 }).catch(() => ({ text: '' }))).text,
        )
      : [];
    if (whole) return {
      content: [`${p} geändert und gespeichert:`, ...r.changes.slice(0, 20).map((c) => `- ${c.where}${c.before && c.after ? `: ${c.before} → ${c.after}` : c.after ? `: ${c.after}` : ''}`), ...r.warnings.map((w) => (w.startsWith('Rechenprobe') ? `Achtung, ${w}` : w)), ...(r.grid ? [`So steht die Tabelle jetzt da${kind === 'xlsx' ? ' (Zeilennummer: Werte, Formeln sind ausgerechnet)' : ''}:`, r.grid.slice(0, 6000)] : []), ...check].join('\n'),
      display: { type: 'diff', path: p, ...changeText(r, kind) },
    };
    const what = kind === 'xlsx' ? `${r.changes.length} Zelle${r.changes.length === 1 ? '' : 'n'}` : r.changes.length === 1 ? '1 Stelle' : `${r.changes.length} Stellen`;
    const lines = r.changes.slice(0, 20).map((c) => `- ${c.where}: ${kind === 'xlsx' ? `${c.before || '(leer)'} → ${c.after || '(leer)'}` : paragraphs(c.after)}`);
    // Auf Folien ist der Platz knapp: die geänderten gleich mitzeigen, das erspart dem Modell einen Umweg
    const shown = kind === 'pptx' ? [...new Set(r.changes.map((c) => Number(/^Folie (\d+)/.exec(c.where)?.[1])).filter(Boolean))].slice(0, 4) : [];
    const look = shown.length ? await lookAt(ctx, p, finalBytes, { pages: shown }) : undefined;
    const warnings = look?.images ? [...r.warnings.filter((w) => !w.startsWith('Deutlich längerer Text')), `${look.text}\nPasst der Text überall, bist du fertig.`] : r.warnings;
    return {
      ...(look?.images ? { images: look.images } : {}),
      content: [`${p} geändert (${what}).`, ...lines, ...(r.changes.length > 20 ? [`… und ${r.changes.length - 20} weitere`] : []), ...warnings, ...check].join('\n'),
      display: { type: 'diff', path: p, ...changeText(r, kind) },
    };
  },
};

const cellsSchema = OfficeEditTool.parameters.properties!.cells!;
EDIT_SCHEMA = { ...OfficeEditTool.parameters, properties: { ...OfficeEditTool.parameters.properties, cells: { ...cellsSchema, items: { ...cellsSchema.items, properties: { ...cellsSchema.items!.properties, formula: { type: 'string' } } } } } };
