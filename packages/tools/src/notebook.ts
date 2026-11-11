import { errorResult, type Tool } from '@bh/agent-core';
import { basename, normalizePath } from '@bh/fs';

interface Cell {
  cell_type: 'code' | 'markdown' | 'raw';
  source: string | string[];
  outputs?: any[];
  execution_count?: number | null;
  metadata?: Record<string, unknown>;
  id?: string;
}

interface Notebook {
  cells: Cell[];
  metadata?: Record<string, unknown>;
  nbformat?: number;
  nbformat_minor?: number;
}

const src = (s: string | string[]) => (Array.isArray(s) ? s.join('') : s ?? '');
const toSource = (s: string) => s.split(/(?<=\n)/);

/** Notebook als Text für das Modell (Zellen mit Nummer, Typ, Quelle, Ausgaben) */
export function renderNotebook(nb: Notebook, maxOutput = 2000): { text: string; images: string[] } {
  const images: string[] = [];
  const parts = nb.cells.map((c, i) => {
    let out = `### Zelle ${i + 1} (${c.cell_type}${c.id ? `, id ${c.id}` : ''})\n${c.cell_type === 'code' ? '```python\n' : ''}${src(c.source)}${c.cell_type === 'code' ? '\n```' : ''}`;
    for (const o of c.outputs ?? []) {
      if (o.output_type === 'stream') out += `\n[Ausgabe ${o.name}]\n${src(o.text).slice(0, maxOutput)}`;
      else if (o.output_type === 'error') out += `\n[Fehler] ${o.ename}: ${o.evalue}`;
      else if (o.data) {
        if (o.data['text/plain']) out += `\n[Ergebnis]\n${src(o.data['text/plain']).slice(0, maxOutput)}`;
        if (o.data['image/png']) images.push(`data:image/png;base64,${src(o.data['image/png']).replace(/\s/g, '')}`);
      }
    }
    return out;
  });
  return { text: parts.join('\n\n'), images };
}

interface EditInput {
  path: string;
  cell_number?: number;
  cell_id?: string;
  new_source?: string;
  cell_type?: 'code' | 'markdown';
  edit_mode?: 'replace' | 'insert' | 'delete';
}

async function load(path: string, ctx: Parameters<Tool['run']>[1]): Promise<Notebook> {
  const nb = JSON.parse(await ctx.fs.readText(path)) as Notebook;
  if (!Array.isArray(nb.cells)) throw new Error('Kein gültiges Notebook (cells fehlt).');
  return nb;
}

function findIndex(nb: Notebook, i: EditInput): number {
  if (i.cell_id) return nb.cells.findIndex((c) => c.id === i.cell_id);
  return (i.cell_number ?? 0) - 1;
}

export const NotebookEditTool: Tool<EditInput> = {
  name: 'NotebookEdit',
  label: 'Notebook bearbeiten',
  kind: 'write',
  description: `Bearbeitet eine Zelle eines Jupyter-Notebooks (.ipynb). Zelle über cell_number (1-basiert, wie in Read) oder cell_id. edit_mode: replace (Standard), insert (neue Zelle nach der angegebenen; cell_number 0 = am Anfang), delete. Ausgaben der geänderten Zelle werden geleert.`,
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string' },
      cell_number: { type: 'integer' },
      cell_id: { type: 'string' },
      new_source: { type: 'string' },
      cell_type: { type: 'string', enum: ['code', 'markdown'] },
      edit_mode: { type: 'string', enum: ['replace', 'insert', 'delete'] },
    },
    required: ['path'],
  },
  paths: (i) => [i.path],
  title: (i) => `${basename(i.path)} · Zelle ${i.cell_id ?? i.cell_number ?? '?'}`,
  async validate(i, ctx) {
    const p = normalizePath(i.path);
    if (!p.toLowerCase().endsWith('.ipynb')) return 'Nur für .ipynb-Dateien.';
    if (!ctx.workspace.wasRead(p)) return `Lies ${p} zuerst mit Read.`;
    const nb = await load(p, ctx).catch((e) => e as Error);
    if (nb instanceof Error) return nb.message;
    const mode = i.edit_mode ?? 'replace';
    const idx = findIndex(nb, i);
    if (mode === 'insert' ? idx < -1 || idx >= nb.cells.length : idx < 0 || idx >= nb.cells.length) return `Zelle nicht gefunden (Notebook hat ${nb.cells.length} Zellen).`;
    if (mode !== 'delete' && i.new_source === undefined) return 'new_source fehlt.';
    return null;
  },
  async preview(i, ctx) {
    const nb = await load(normalizePath(i.path), ctx);
    const idx = findIndex(nb, i);
    const before = i.edit_mode === 'insert' ? '' : src(nb.cells[idx]?.source ?? '');
    const after = i.edit_mode === 'delete' ? '' : (i.new_source ?? '');
    return { type: 'diff', path: `${normalizePath(i.path)} (Zelle ${idx + 1})`, before, after };
  },
  async run(i, ctx) {
    const p = normalizePath(i.path);
    const nb = await load(p, ctx);
    const mode = i.edit_mode ?? 'replace';
    const idx = findIndex(nb, i);
    let msg: string;
    if (mode === 'delete') {
      nb.cells.splice(idx, 1);
      msg = `Zelle ${idx + 1} gelöscht.`;
    } else if (mode === 'insert') {
      const type = i.cell_type ?? 'code';
      const cell: Cell = { cell_type: type, source: toSource(i.new_source!), metadata: {} };
      if (type === 'code') Object.assign(cell, { outputs: [], execution_count: null });
      if ((nb.nbformat ?? 4) >= 4 && (nb.nbformat_minor ?? 0) >= 5) cell.id = Math.random().toString(36).slice(2, 10);
      nb.cells.splice(idx + 1, 0, cell);
      msg = `Neue ${type}-Zelle als Nr. ${idx + 2} eingefügt.`;
    } else {
      const c = nb.cells[idx]!;
      c.source = toSource(i.new_source!);
      if (i.cell_type && i.cell_type !== c.cell_type) c.cell_type = i.cell_type;
      if (c.cell_type === 'code') {
        c.outputs = [];
        c.execution_count = null;
      } else {
        delete c.outputs;
        delete c.execution_count;
      }
      msg = `Zelle ${idx + 1} ersetzt.`;
    }
    await ctx.workspace.write(p, JSON.stringify(nb, null, 1) + '\n');
    return { content: `${p}: ${msg}` };
  },
};

export { errorResult };
