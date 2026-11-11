import { type CreateDocumentSpec, errorResult, type Tool } from '@bh/agent-core';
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
Format ergibt sich aus der Dateiendung oder format. Eine bestehende Datei wird ersetzt (vorher gesichert). Zum Ändern bestehender Office-Dateien mit Erhalt der Formatierung nutze Python.`,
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
