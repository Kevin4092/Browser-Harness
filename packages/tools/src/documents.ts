import { type CreateDocumentSpec, errorResult, type OfficeEditResult, type OfficeEditSpec, type Tool, type ToolContext } from '@bh/agent-core';
import { basename, extname, normalizePath } from '@bh/fs';
import { formatSize } from './util.js';

interface CreateInput {
  path: string;
  format?: 'docx' | 'pdf' | 'xlsx' | 'pptx';
  title?: string;
  markdown?: string;
  sheets?: { name: string; rows: (string | number | boolean | null)[][] }[];
  slides?: { title: string; bullets?: string[]; notes?: string }[];
}

function formatOf(i: CreateInput): 'docx' | 'pdf' | 'xlsx' | 'pptx' | null {
  const f = (i.format ?? extname(i.path)) as string;
  return ['docx', 'pdf', 'xlsx', 'pptx'].includes(f) ? (f as 'docx') : null;
}

export const CreateDocumentTool: Tool<CreateInput> = {
  name: 'CreateDocument',
  label: 'Dokument erstellen',
  kind: 'write',
  description: `Erstellt ein neues Office-Dokument oder PDF.
- docx / pdf: aus markdown (Überschriften #, Absätze, **fett**, *kursiv*, Listen, Tabellen).
- xlsx: aus sheets (Liste von Blättern mit name und rows; erste Zeile = Spaltenüberschriften; Zahlen als Zahlen übergeben).
- pptx: aus slides (title, bullets, notes).
Format ergibt sich aus der Dateiendung oder format. Eine bestehende Datei wird ersetzt (vorher gesichert). Bestehende Word-/Excel-Dateien änderst du gezielt mit OfficeEdit.`,
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Zieldatei, z. B. "Berichte/Übersicht.docx"' },
      format: { type: 'string', enum: ['docx', 'pdf', 'xlsx', 'pptx'] },
      title: { type: 'string' },
      markdown: { type: 'string', description: 'Inhalt für docx/pdf' },
      sheets: {
        type: 'array',
        items: { type: 'object', properties: { name: { type: 'string' }, rows: { type: 'array', items: { type: 'array' } } }, required: ['name', 'rows'] },
      },
      slides: {
        type: 'array',
        items: {
          type: 'object',
          properties: { title: { type: 'string' }, bullets: { type: 'array', items: { type: 'string' } }, notes: { type: 'string' } },
          required: ['title'],
        },
      },
    },
    required: ['path'],
  },
  isEnabled: ({ services }) => !!services.documents,
  paths: (i) => [i.path],
  title: (i) => basename(i.path),
  validate(i) {
    const f = formatOf(i);
    if (!f) return 'Format unbekannt: Endung .docx, .pdf, .xlsx oder .pptx verwenden oder format angeben.';
    if ((f === 'docx' || f === 'pdf') && !i.markdown) return `Für ${f} ist markdown nötig.`;
    if (f === 'xlsx' && !i.sheets?.length) return 'Für xlsx sind sheets nötig.';
    if (f === 'pptx' && !i.slides?.length) return 'Für pptx sind slides nötig.';
    return null;
  },
  async preview(i, ctx) {
    const p = normalizePath(i.path);
    const exists = !!(await ctx.fs.stat(p));
    const f = formatOf(i)!;
    const summary =
      f === 'xlsx'
        ? i.sheets!.map((s) => `${s.name}: ${s.rows.length} Zeilen`).join(', ')
        : f === 'pptx'
          ? `${i.slides!.length} Folien`
          : (i.markdown ?? '').slice(0, 2000);
    return { type: 'binary', path: p, summary, exists };
  },
  async run(i, ctx) {
    const p = normalizePath(i.path);
    const f = formatOf(i)!;
    let spec: CreateDocumentSpec;
    if (f === 'xlsx') spec = { format: 'xlsx', sheets: i.sheets! };
    else if (f === 'pptx') spec = { format: 'pptx', slides: i.slides!, title: i.title };
    else spec = { format: f, markdown: i.markdown!, title: i.title };
    const bytes = await ctx.services.documents!.create(spec);
    const existed = !!(await ctx.fs.stat(p));
    await ctx.workspace.write(p, bytes);
    return { content: `${p} ${existed ? 'ersetzt' : 'erstellt'} (${formatSize(bytes.length)}).`, display: { type: 'document', path: p, format: f } };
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
  replacements?: { find: string; replace: string; all?: boolean }[];
  track_changes?: boolean;
  cells?: { cell: string; sheet?: string; value?: string | number | boolean | null }[];
}

function officeKind(path: string): 'docx' | 'xlsx' | null {
  const e = extname(path).toLowerCase();
  return e === 'docx' || e === 'docm' ? 'docx' : e === 'xlsx' || e === 'xlsm' ? 'xlsx' : null;
}

async function dryRun(i: OfficeEditInput, ctx: ToolContext): Promise<OfficeEditResult> {
  const p = normalizePath(i.path);
  const spec: OfficeEditSpec = { replacements: i.replacements, trackChanges: !!i.track_changes, cells: i.cells };
  return ctx.services.documents!.editOffice!(await ctx.fs.readFile(p), officeKind(p)!, spec);
}

/** Vorher/Nachher als Text für Vorschau und Verlauf */
function changeText(r: OfficeEditResult, kind: 'docx' | 'xlsx'): { before: string; after: string } {
  if (kind === 'xlsx') {
    return {
      before: r.changes.map((c) => `${c.where}: ${c.before || '(leer)'}`).join('\n'),
      after: r.changes.map((c) => `${c.where}: ${c.after || '(leer)'}`).join('\n'),
    };
  }
  return { before: r.changes.map((c) => c.before).join('\n\n'), after: r.changes.map((c) => c.after).join('\n\n') };
}

export const OfficeEditTool: Tool<OfficeEditInput> = {
  name: 'OfficeEdit',
  label: 'Word/Excel ändern',
  kind: 'write',
  description: `Ändert eine bestehende Word- (.docx) oder Excel-Datei (.xlsx) gezielt. Layout, Formatierung, Kopf-/Fußzeilen, Bilder und Formeln bleiben erhalten. Lies die Datei vorher mit Read.
- Word: replacements = [{find, replace, all?}]. find ist Text aus einem einzigen Absatz, genau wie Read ihn zeigt (ohne Markdown-Zeichen wie ** oder #). Er muss eindeutig sein – sonst mehr umgebenden Text angeben oder all: true. Der neue Text übernimmt die Formatierung der Fundstelle.
- track_changes: true markiert die Änderungen als Änderungsverfolgung, die man in Word annehmen oder ablehnen kann. Nutze das bei Verträgen und fremden Dokumenten oder wenn der Nutzer Änderungen nachvollziehen will.
- Excel: cells = [{cell: "B3", sheet?, value}]. value ist eine Zahl, Text, true/false oder null (leert die Zelle); eine Formel als Text mit "=" und englischen Funktionsnamen, z. B. "=SUM(B2:B9)". Ohne sheet gilt das erste Blatt. Das Zellformat bleibt.
- Neue Absätze, Tabellenzeilen, Diagramme oder PowerPoint: nutze Python (python-docx, openpyxl, python-pptx).`,
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Die .docx- oder .xlsx-Datei' },
      replacements: {
        type: 'array',
        description: 'Nur Word: zu ersetzende Textstellen',
        items: { type: 'object', properties: { find: { type: 'string' }, replace: { type: 'string' }, all: { type: 'boolean' } }, required: ['find', 'replace'] },
      },
      track_changes: { type: 'boolean', description: 'Nur Word: als Änderungsverfolgung markieren' },
      cells: {
        type: 'array',
        description: 'Nur Excel: zu setzende Zellen',
        items: { type: 'object', properties: { cell: { type: 'string' }, sheet: { type: 'string' }, value: { type: ['string', 'number', 'boolean', 'null'] } }, required: ['cell'] },
      },
    },
    required: ['path'],
  },
  isEnabled: ({ services }) => !!services.documents?.editOffice,
  paths: (i) => [i.path],
  title: (i) => basename(i.path),
  async validate(i, ctx) {
    const p = normalizePath(i.path);
    const kind = officeKind(p);
    if (!kind) return 'OfficeEdit kann nur .docx- und .xlsx-Dateien ändern. Für .doc/.xls/.pptx nutze Python, für Textdateien Edit.';
    if (kind === 'docx' && !i.replacements?.length) return 'Für Word-Dateien sind replacements nötig.';
    if (kind === 'xlsx' && !i.cells?.length) return 'Für Excel-Dateien sind cells nötig.';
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
    let r: OfficeEditResult;
    try {
      r = await dryRun(i, ctx);
    } catch (e) {
      return errorResult((e as Error).message);
    }
    await ctx.workspace.write(p, r.bytes);
    const what = kind === 'xlsx' ? `${r.changes.length} Zelle${r.changes.length === 1 ? '' : 'n'}` : `${r.changes.length} Absatz${r.changes.length === 1 ? '' : 'e'}`;
    const lines = r.changes.slice(0, 20).map((c) => `- ${c.where}: ${kind === 'xlsx' ? `${c.before || '(leer)'} → ${c.after || '(leer)'}` : c.after.slice(0, 200)}`);
    return {
      content: [`${p} geändert (${what}).`, ...lines, ...(r.changes.length > 20 ? [`… und ${r.changes.length - 20} weitere`] : []), ...r.warnings].join('\n'),
      display: { type: 'diff', path: p, ...changeText(r, kind) },
    };
  },
};
