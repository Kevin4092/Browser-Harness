import { errorResult, type Tool, type ToolContext } from '@bh/agent-core';
import { basename, extname, normalizePath } from '@bh/fs';
import { formatSize, shortList } from './util.js';

interface PdfPagesInput {
  sources: { path: string; pages?: string; rotate?: number }[];
  output_path: string;
  split_every?: number;
  page_numbers?: boolean;
  stamp?: string;
  overwrite?: boolean;
}

const partPath = (out: string, n: number, total: number) => out.replace(/\.pdf$/i, `_${String(n).padStart(Math.max(2, String(total).length), '0')}.pdf`);

async function assemble(i: PdfPagesInput, ctx: ToolContext) {
  const sources = await Promise.all(
    i.sources.map(async (s) => ({ name: normalizePath(s.path), bytes: await ctx.fs.readFile(normalizePath(s.path)), pages: s.pages, rotate: s.rotate })),
  );
  const r = await ctx.services.documents!.assemblePdf!({ sources, pageNumbers: i.page_numbers, stamp: i.stamp, splitEvery: i.split_every });
  const out = normalizePath(i.output_path);
  return { ...r, paths: i.split_every ? r.files.map((_, n) => partPath(out, n + 1, r.files.length)) : [out] };
}

async function existing(ctx: ToolContext, paths: string[]): Promise<string[]> {
  const stats = await Promise.all(paths.map((p) => ctx.fs.stat(p)));
  return paths.filter((_, n) => stats[n]);
}

export const PdfPagesTool: Tool<PdfPagesInput> = {
  name: 'PdfPages',
  label: 'PDF-Seiten bearbeiten',
  kind: 'write',
  description: `Stellt aus PDFs und Fotos (JPG, PNG) ein neues PDF zusammen: zusammenführen, Seiten auswählen, löschen, umsortieren, drehen, aufteilen, nummerieren, stempeln.
- sources: Quellen in der gewünschten Reihenfolge. pages wählt Seiten: "1-3,5" oder "8-" (bis zum Ende); die Reihenfolge zählt. Seite 4 löschen = "1-3,5-". rotate dreht im Uhrzeigersinn (90, 180, 270). Dieselbe Datei darf mehrfach vorkommen, z. B. um nur einzelne Seiten zu drehen.
- split_every: 1 legt jede Seite als eigene Datei ab (Name_01.pdf, Name_02.pdf …).
- stamp: schräger Schriftzug auf jeder Seite, z. B. "ENTWURF". page_numbers: "Seite 1 von 5" unten.
- Die Quellen bleiben unverändert. Eine vorhandene Zieldatei wird nur mit overwrite: true ersetzt.`,
  parameters: {
    type: 'object',
    properties: {
      sources: {
        type: 'array',
        items: { type: 'object', properties: { path: { type: 'string' }, pages: { type: 'string' }, rotate: { type: 'integer' } }, required: ['path'] },
      },
      output_path: { type: 'string', description: 'Zieldatei, z. B. "Unterlagen/Gesamt.pdf"' },
      split_every: { type: 'integer' },
      page_numbers: { type: 'boolean' },
      stamp: { type: 'string' },
      overwrite: { type: 'boolean' },
    },
    required: ['sources', 'output_path'],
  },
  isEnabled: ({ services }) => !!services.documents?.assemblePdf,
  paths: (i) => [...(i.sources ?? []).map((s) => s.path), i.output_path],
  title: (i) => basename(i.output_path),
  async validate(i, ctx) {
    if (!i.sources.length) return 'sources ist leer.';
    if (extname(i.output_path) !== 'pdf') return 'output_path muss auf .pdf enden.';
    for (const s of i.sources) {
      if (typeof s?.path !== 'string') return 'Jede Quelle braucht path.';
      if ((await ctx.fs.stat(normalizePath(s.path)))?.kind !== 'file') return `Datei nicht gefunden: ${s.path}`;
    }
    const { paths } = await assemble(i, ctx);
    const there = i.overwrite ? [] : await existing(ctx, paths);
    return there.length ? `Gibt es schon: ${there.slice(0, 5).join(', ')}. Wähle einen anderen Namen oder setze overwrite: true, wenn der Nutzer das möchte.` : null;
  },
  async preview(i, ctx) {
    const { files, paths, warnings } = await assemble(i, ctx);
    const there = await existing(ctx, paths);
    const from = i.sources.map((s) => `${s.path}${s.pages ? `, Seiten ${s.pages}` : ''}${s.rotate ? `, ${s.rotate}° gedreht` : ''}`);
    const extras = [i.stamp && `Stempel „${i.stamp}“`, i.page_numbers && 'mit Seitenzahlen'].filter(Boolean);
    const summary = [`Aus:\n${shortList(from)}`, `Ergebnis:\n${shortList(files.map((f, n) => `${paths[n]} (${f.pages} ${f.pages === 1 ? 'Seite' : 'Seiten'})`))}`, extras.join(', '), there.length ? `Ersetzt: ${there.join(', ')}` : '', ...warnings];
    return { type: 'binary', path: paths[0]!, summary: summary.filter(Boolean).join('\n\n'), exists: there.length > 0 };
  },
  async run(i, ctx) {
    let r: Awaited<ReturnType<typeof assemble>>;
    try {
      r = await assemble(i, ctx);
    } catch (e) {
      return errorResult((e as Error).message);
    }
    for (const [n, f] of r.files.entries()) await ctx.workspace.write(r.paths[n]!, f.bytes, false);
    const lines = r.files.map((f, n) => `${r.paths[n]} (${f.pages} ${f.pages === 1 ? 'Seite' : 'Seiten'}, ${formatSize(f.bytes.length)})`);
    return {
      content: [`Erstellt:\n${shortList(lines, 50)}`, ...r.warnings].join('\n'),
      display: r.files.length === 1 ? { type: 'document', path: r.paths[0]!, format: 'pdf' } : { type: 'files', paths: r.paths },
    };
  },
};
