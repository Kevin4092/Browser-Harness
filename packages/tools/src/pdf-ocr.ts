/** Gescannte PDFs durchsuchbar machen: Seiten rendern, Texterkennung im Gateway, Text unsichtbar ins PDF legen. */
import { errorResult, type Tool, type ToolContext } from '@bh/agent-core';
import { basename, dirname, extname, joinPath, normalizePath } from '@bh/fs';
import { type FileSelection, formatSize, loadDocument, selectFiles, selectionPaths, shortList } from './util.js';

const MAX_FILES = 200;
const MAX_PAGES = 500;

interface PdfOcrInput extends FileSelection {
  output_dir?: string;
  overwrite?: boolean;
}

interface Scan {
  path: string;
  out: string;
  pages: number[];
  exists: boolean;
}

async function plan(i: PdfOcrInput, ctx: ToolContext): Promise<{ scans: Scan[]; skipped: string[] }> {
  const scans: Scan[] = [];
  const skipped: string[] = [];
  for (const path of await selectFiles(ctx, i, MAX_FILES)) {
    ctx.signal.throwIfAborted();
    if (extname(path) !== 'pdf') {
      skipped.push(`${path}: kein PDF`);
      continue;
    }
    // Eigene Ergebnisse eines früheren Laufs nicht erneut anfassen
    if (i.pattern && /_durchsuchbar\.pdf$/i.test(path)) continue;
    try {
      const pages = (await loadDocument(ctx, path)).pagesWithoutText ?? [];
      const out = i.output_dir ? joinPath(i.output_dir, basename(path)) : joinPath(dirname(path), basename(path).replace(/\.pdf$/i, '_durchsuchbar.pdf'));
      if (pages.length) scans.push({ path, out, pages, exists: !!(await ctx.fs.stat(out)) });
      else skipped.push(`${path}: hat schon Text`);
    } catch (e) {
      skipped.push(`${path}: ${(e as Error).message}`);
    }
  }
  return { scans, skipped };
}

const pageCount = (n: number) => (n === 1 ? '1 Seite' : `${n} Seiten`);

export const PdfOcrTool: Tool<PdfOcrInput> = {
  name: 'PdfOcr',
  label: 'Scan durchsuchbar machen',
  kind: 'write',
  description: `Macht gescannte PDFs durchsuchbar: erkennt den Text und legt ihn unsichtbar in eine Kopie des PDFs. Das Aussehen bleibt gleich, Suchen und Kopieren funktioniert danach in jedem PDF-Programm.
- Ergebnis: Name_durchsuchbar.pdf neben dem Original oder derselbe Name in output_dir. Das Original bleibt unverändert.
- Seiten mit vorhandenem Text und PDFs ohne Scans werden übersprungen.
- Die Texterkennung liefert keine Positionen: Beim Suchen stimmt die Seite, die Markierung liegt nur ungefähr richtig. Sag das dem Nutzer.
- Nur um einen Scan zu lesen, genügt Read.`,
  parameters: {
    type: 'object',
    properties: {
      paths: { type: 'array', items: { type: 'string' } },
      pattern: { type: 'string', description: 'Muster statt paths, z. B. "*.pdf"' },
      folder: { type: 'string', description: 'Startordner für pattern' },
      output_dir: { type: 'string', description: 'Zielordner (Standard: neben dem Original)' },
      overwrite: { type: 'boolean', description: 'Vorhandene Dateien ersetzen' },
    },
  },
  isEnabled: ({ services }) => !!services.documents?.addPdfText && !!services.documents.renderPdfPages && !!services.gateway,
  paths: (i) => [...selectionPaths(i), ...(i.output_dir ? [i.output_dir] : [])],
  title: (i) => (i.paths?.length === 1 ? basename(i.paths[0]!) : i.paths?.length ? `${i.paths.length} PDFs` : `${i.pattern ?? ''}${i.folder ? ` in ${i.folder}` : ''}`),
  async validate(i, ctx) {
    const { scans, skipped } = await plan(i, ctx);
    if (!scans.length) return `Es gibt nichts zu erkennen:\n${shortList(skipped)}`;
    const total = scans.reduce((n, s) => n + s.pages.length, 0);
    if (total > MAX_PAGES) return `Das wären ${total} Seiten (höchstens ${MAX_PAGES} auf einmal). Grenze die Auswahl ein.`;
    if (scans.some((s) => s.out.toLowerCase() === s.path.toLowerCase())) return 'output_dir ist der Ordner der Originale. Wähle einen anderen Ordner oder lass output_dir weg.';
    if (new Set(scans.map((s) => s.out.toLowerCase())).size < scans.length) return 'Mehrere PDFs haben denselben Namen und würden sich in output_dir überschreiben. Lass output_dir weg.';
    const there = i.overwrite ? [] : scans.filter((s) => s.exists).map((s) => s.out);
    return there.length ? `Gibt es schon: ${there.slice(0, 5).join(', ')}. Wähle einen anderen Ordner oder setze overwrite: true, wenn der Nutzer das möchte.` : null;
  },
  async preview(i, ctx) {
    const { scans, skipped } = await plan(i, ctx);
    const there = scans.filter((s) => s.exists).length;
    return {
      type: 'text',
      text: [
        `Texterkennung für:\n${shortList(scans.map((s) => `${s.path} (${pageCount(s.pages.length)}) → ${s.out}`))}`,
        there ? (there === 1 ? 'Eine vorhandene Datei wird ersetzt.' : `${there} vorhandene Dateien werden ersetzt.`) : '',
        skipped.length ? `Übersprungen:\n${shortList(skipped)}` : '',
      ].filter(Boolean).join('\n\n'),
    };
  },
  async run(i, ctx) {
    const docs = ctx.services.documents!;
    const { scans, skipped } = await plan(i, ctx);
    const total = scans.reduce((n, s) => n + s.pages.length, 0);
    const done: string[] = [];
    const lines: string[] = [];
    const failed: string[] = [];
    let count = 0;
    let recognized = 0;
    let lastError = '';
    for (const s of scans) {
      const bytes = await ctx.fs.readFile(s.path);
      const texts: { page: number; text: string }[] = [];
      const open: number[] = [];
      for (const page of s.pages) {
        ctx.signal.throwIfAborted();
        ctx.emit({ type: 'status', text: `Erkennt Text: Seite ${++count} von ${total} …` });
        try {
          const [image] = await docs.renderPdfPages!(bytes, [page], 2);
          const text = (await ctx.services.gateway!.ocr(image!.dataUrl.replace(/^data:[^,]+,/, ''), 'image/png', ctx.signal)).text;
          recognized++;
          if (text.trim()) texts.push({ page, text });
          else open.push(page);
        } catch (e) {
          ctx.signal.throwIfAborted();
          lastError = (e as Error).message;
          open.push(page);
        }
        // Dienst nicht eingerichtet oder nicht erreichbar: nicht hunderte Seiten vergeblich versuchen
        if (!recognized && count >= 3) return errorResult(`Die Texterkennung funktioniert gerade nicht: ${lastError}`);
      }
      if (!texts.length) {
        failed.push(`${s.path}: ${lastError || 'kein Text erkannt'}`);
        continue;
      }
      try {
        const r = await docs.addPdfText!(bytes, texts);
        await ctx.workspace.write(s.out, r.bytes, false);
        done.push(s.out);
        lines.push([`${s.out} (${pageCount(texts.length)} erkannt, ${formatSize(r.bytes.length)})`, open.length ? `ohne Text geblieben: Seite ${open.join(', ')}` : '', ...r.warnings].filter(Boolean).join('; '));
      } catch (e) {
        failed.push(`${s.path}: ${(e as Error).message}`);
      }
    }
    return {
      content: [
        done.length ? `Durchsuchbar gemacht:\n${shortList(lines, 50)}` : 'Keine Datei erstellt.',
        failed.length ? `Nicht geklappt:\n${shortList(failed, 30)}` : '',
        skipped.length ? `Übersprungen:\n${shortList(skipped, 30)}` : '',
        done.length ? 'Erkannter Text kann Lesefehler enthalten. Die Fundstelle stimmt auf die Seite genau, die Markierung liegt nur ungefähr richtig.' : '',
      ].filter(Boolean).join('\n\n'),
      isError: !done.length,
      display: { type: 'files', paths: done },
    };
  },
};
