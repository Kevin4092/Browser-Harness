/** Word, Excel und PowerPoint als PDF speichern: umgewandelt wird im Office-Editor auf dem Server. */
import { errorResult, type Tool, type ToolContext } from '@bh/agent-core';
import { basename, dirname, extname, joinPath } from '@bh/fs';
import { type FileSelection, formatSize, selectFiles, selectionPaths, shortList } from './util.js';

const MAX_FILES = 100;
const KINDS = new Set(['docx', 'xlsx', 'pptx']);

interface PdfExportInput extends FileSelection {
  output_dir?: string;
  overwrite?: boolean;
}

interface Job {
  path: string;
  out: string;
  exists: boolean;
}

async function plan(i: PdfExportInput, ctx: ToolContext): Promise<{ jobs: Job[]; skipped: string[] }> {
  const jobs: Job[] = [];
  const skipped: string[] = [];
  for (const path of await selectFiles(ctx, i, MAX_FILES)) {
    if (!KINDS.has(extname(path))) {
      skipped.push(`${path}: keine .docx-, .xlsx- oder .pptx-Datei`);
      continue;
    }
    const out = joinPath(i.output_dir ?? dirname(path), basename(path).replace(/\.[^.]+$/, '.pdf'));
    jobs.push({ path, out, exists: !!(await ctx.fs.stat(out)) });
  }
  return { jobs, skipped };
}

export const PdfExportTool: Tool<PdfExportInput> = {
  name: 'PdfExport',
  label: 'Als PDF speichern',
  kind: 'write',
  description: `Speichert Word-, Excel- und PowerPoint-Dateien (.docx, .xlsx, .pptx) als PDF, mit Gestaltung, Bildern und Diagrammen wie im Original.
- Ergebnis: gleicher Name mit .pdf neben dem Original oder in output_dir. Das Original bleibt unverändert.
- Mehrere Dateien auf einmal mit paths oder pattern.
- Ein neues PDF aus Text erstellt CreateDocument.`,
  parameters: {
    type: 'object',
    properties: {
      paths: { type: 'array', items: { type: 'string' } },
      pattern: { type: 'string', description: 'Muster statt paths, z. B. "*.docx"' },
      folder: { type: 'string', description: 'Startordner für pattern' },
      output_dir: { type: 'string', description: 'Zielordner (Standard: neben dem Original)' },
      overwrite: { type: 'boolean', description: 'Vorhandene PDFs ersetzen' },
    },
  },
  isEnabled: ({ services }) => !!services.officePdf,
  paths: (i) => [...selectionPaths(i), ...(i.output_dir ? [i.output_dir] : [])],
  title: (i) => (i.paths?.length === 1 ? basename(i.paths[0]!) : i.paths?.length ? `${i.paths.length} Dateien` : `${i.pattern ?? ''}${i.folder ? ` in ${i.folder}` : ''}`),
  async validate(i, ctx) {
    const { jobs, skipped } = await plan(i, ctx);
    if (!jobs.length) return `Es gibt nichts umzuwandeln:\n${shortList(skipped)}`;
    if (new Set(jobs.map((j) => j.out.toLowerCase())).size < jobs.length) return 'Mehrere Dateien ergäben ein PDF mit demselben Namen. Wandle sie einzeln in verschiedene Ordner um (output_dir).';
    const there = i.overwrite ? [] : jobs.filter((j) => j.exists).map((j) => j.out);
    return there.length ? `Gibt es schon: ${there.slice(0, 5).join(', ')}. Wähle einen anderen Ordner oder setze overwrite: true, wenn der Nutzer das möchte.` : null;
  },
  async preview(i, ctx) {
    const { jobs, skipped } = await plan(i, ctx);
    const there = jobs.filter((j) => j.exists).length;
    return {
      type: 'text',
      text: [
        `Als PDF speichern:\n${shortList(jobs.map((j) => `${j.path} → ${j.out}`))}`,
        there ? (there === 1 ? 'Eine vorhandene Datei wird ersetzt.' : `${there} vorhandene Dateien werden ersetzt.`) : '',
        skipped.length ? `Übersprungen:\n${shortList(skipped)}` : '',
      ].filter(Boolean).join('\n\n'),
    };
  },
  async run(i, ctx) {
    const { jobs, skipped } = await plan(i, ctx);
    const done: string[] = [];
    const lines: string[] = [];
    const failed: string[] = [];
    for (const [n, j] of jobs.entries()) {
      ctx.signal.throwIfAborted();
      if (jobs.length > 1) ctx.emit({ type: 'status', text: `Speichert als PDF: ${n + 1} von ${jobs.length} …` });
      try {
        const pdf = await ctx.services.officePdf!(await ctx.fs.readFile(j.path), basename(j.path), ctx.signal);
        await ctx.workspace.write(j.out, pdf, false);
        done.push(j.out);
        lines.push(`${j.out} (${formatSize(pdf.length)})`);
      } catch (e) {
        ctx.signal.throwIfAborted();
        failed.push(`${j.path}: ${(e as Error).message}`);
        // Dienst nicht erreichbar: nicht jede weitere Datei vergeblich versuchen
        if (!done.length && failed.length >= 3) break;
      }
    }
    if (!done.length) return errorResult(`Es wurde kein PDF erstellt:\n${shortList(failed)}`);
    return {
      content: [
        `Als PDF gespeichert:\n${shortList(lines, 50)}`,
        failed.length ? `Nicht geklappt:\n${shortList(failed, 30)}` : '',
        skipped.length ? `Übersprungen:\n${shortList(skipped, 30)}` : '',
      ].filter(Boolean).join('\n\n'),
      display: { type: 'files', paths: done },
    };
  },
};
