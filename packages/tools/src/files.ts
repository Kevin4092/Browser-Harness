import { type ChangePreview, errorResult, type Tool, type ToolContext, type ToolResult } from '@bh/agent-core';
import { basename, createMatcher, extname, type FileStat, glob, isInside, joinPath, normalizePath } from '@bh/fs';
import { renderNotebook } from './notebook.js';
import {
  adaptLineEndings,
  bytesToBase64,
  decodeWithInfo,
  DOCUMENT_KINDS,
  detectKind,
  encodeWithInfo,
  formatDate,
  formatSize,
  germanDate,
  loadDocument,
  mimeForImage,
  notFoundMessage,
  numberLines,
  parsePageRange,
  shortList,
} from './util.js';

const MAX_TEXT_BYTES = 20 * 1024 * 1024;

// ───────────────────────── Read ─────────────────────────

interface ReadInput {
  path: string;
  offset?: number;
  limit?: number;
  pages?: string;
  sheet?: string;
}

async function ocrImage(ctx: ToolContext, dataUrlOrB64: string, mime: string): Promise<string | null> {
  const gw = ctx.services.gateway;
  if (!gw) return null;
  const b64 = dataUrlOrB64.replace(/^data:[^,]+,/, '');
  try {
    const r = await gw.ocr(b64, mime, ctx.signal);
    return r.text;
  } catch {
    return null;
  }
}

export const ReadTool: Tool<ReadInput> = {
  name: 'Read',
  label: 'Lesen',
  kind: 'read',
  description: `Liest eine Datei aus dem Arbeitsordner.
- Textdateien werden mit Zeilennummern ausgegeben (Format: Zeilennummer, Tab, Inhalt). Standard: bis zu 2000 Zeilen ab Zeile 1; mit offset/limit liest du Ausschnitte großer Dateien.
- PDF, Word (docx), Excel (xlsx/xls/ods/csv), PowerPoint (pptx), E-Mails (eml/msg) und OpenDocument werden in Text/Markdown umgewandelt. Bei PDF wählst du mit pages Seiten aus (z. B. "3-5"), bei Excel mit sheet ein Tabellenblatt.
- Bei ZIP-Archiven (.zip) wird der Inhalt aufgelistet.
- Jupyter-Notebooks (.ipynb) werden mit Zellen und Ausgaben gezeigt.
- Bilder werden dem Modell gezeigt (falls es Bilder sehen kann), sonst per Texterkennung (OCR) gelesen. Gescannte PDF-Seiten werden automatisch per OCR erkannt.
- Die Zeilennummern gehören nicht zum Inhalt — lass sie beim Bearbeiten (Edit) weg.
- Lies mehrere Dateien gleichzeitig, wenn du sie ohnehin brauchst.`,
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Pfad relativ zum Arbeitsordner' },
      offset: { type: 'integer', description: 'Startzeile (1-basiert)' },
      limit: { type: 'integer', description: 'Anzahl Zeilen' },
      pages: { type: 'string', description: 'Nur PDF/PowerPoint: Seitenbereich, z. B. "1-5" oder "3"' },
      sheet: { type: 'string', description: 'Nur Excel: Name des Tabellenblatts' },
    },
    required: ['path'],
  },
  paths: (i) => [i.path],
  title: (i) => `${basename(i.path)}${i.pages ? ` (Seiten ${i.pages})` : ''}${i.offset ? ` ab Zeile ${i.offset}` : ''}`,
  async run(input, ctx) {
    const path = normalizePath(input.path);
    const st = await ctx.fs.stat(path);
    if (!st) return errorResult(await notFoundMessage(ctx, path, 'Nutze Glob oder List, um den richtigen Pfad zu finden.'));
    if (st.kind === 'directory') return errorResult(`${path || '/'} ist ein Ordner. Nutze List, um den Inhalt zu sehen.`);
    const bytes = await ctx.fs.readFile(path);
    const kind = detectKind(ctx, path, bytes.subarray(0, 8192));
    ctx.workspace.markRead(st);

    if (extname(path) === 'ipynb') {
      try {
        const nb = JSON.parse(decodeWithInfo(bytes).text);
        const { text, images } = renderNotebook(nb);
        const shown = ctx.profile.vision ? images.slice(0, 6) : [];
        return { content: `${path} (Jupyter-Notebook, ${nb.cells?.length ?? 0} Zellen; bearbeiten mit NotebookEdit)\n\n${text}`, images: shown.length ? shown : undefined };
      } catch {
        /* als Text lesen */
      }
    }
    if (extname(path) === 'zip' && ctx.services.documents?.listArchive) {
      const entries = await ctx.services.documents.listArchive(bytes);
      return { content: `${path} (ZIP-Archiv, ${entries.length} Dateien; auspacken mit Unpack)\n\n${shortList(entries.map((e) => `${e.path} (${formatSize(e.size)})`), 300)}` };
    }
    const offset = Math.max(1, input.offset ?? 1);
    const limit = Math.max(1, Math.min(input.limit ?? 2000, 5000));

    if (kind === 'image') {
      const mime = mimeForImage(path);
      const dataUrl = `data:${mime};base64,${bytesToBase64(bytes)}`;
      if (ctx.profile.vision && bytes.length <= 8 * 1024 * 1024) {
        return { content: `Bild ${path} (${formatSize(st.size)}) wird angezeigt.`, images: [dataUrl], display: { type: 'images', images: [dataUrl] } };
      }
      const text = await ocrImage(ctx, dataUrl, mime);
      if (text !== null) return { content: `Texterkennung (OCR) für ${path}:\n\n${text || '(kein Text erkannt)'}`, display: { type: 'images', images: [dataUrl] } };
      return errorResult(`${path} ist ein Bild. Das Modell kann keine Bilder sehen und die Texterkennung ist nicht verfügbar.`);
    }

    if (DOCUMENT_KINDS.has(kind)) {
      const pages = parsePageRange(input.pages);
      const doc = await loadDocument(ctx, path, { pages, sheet: input.sheet });
      let text = doc.text;
      const notes: string[] = [];
      if (doc.pageCount) notes.push(`${doc.pageCount} ${kind === 'pptx' ? 'Folien' : 'Seiten'}`);
      if (doc.sheets?.length) notes.push(`Tabellenblätter: ${doc.sheets.map((s) => `${s.name} (${s.rows}×${s.cols})`).join(', ')}`);
      for (const w of doc.warnings ?? []) notes.push(w);
      if (doc.comments?.length) {
        notes.push(doc.comments.length === 1 ? '1 Kommentar am Ende' : `${doc.comments.length} Kommentare am Ende`);
        text += `\n\nKommentare im Dokument (gehören nicht zum Text):\n${doc.comments.map((c) => `- ${c.author}${c.date ? `, ${germanDate(c.date)}` : ''}${c.quote ? ` zu „${c.quote}“` : ''}: ${c.text}`).join('\n')}`;
      }

      // Gescannte Seiten: OCR bzw. Bilder
      const missing = (doc.pagesWithoutText ?? []).filter((p) => !pages || (p >= pages[0] && p <= pages[1]));
      const images: string[] = [];
      if (kind === 'pdf' && missing.length && ctx.services.documents?.renderPdfPages) {
        const todo = missing.slice(0, 10);
        try {
          const rendered = await ctx.services.documents.renderPdfPages(bytes, todo, 1.5);
          const ocrTexts: string[] = [];
          for (const r of rendered) {
            const t = await ocrImage(ctx, r.dataUrl, 'image/png');
            if (t !== null) ocrTexts.push(`--- Seite ${r.page} (OCR) ---\n${t}`);
            else if (ctx.profile.vision) images.push(r.dataUrl);
          }
          if (ocrTexts.length) text += `\n\n${ocrTexts.join('\n\n')}`;
          if (images.length) notes.push(`Seiten ${todo.join(', ')} sind gescannt und werden als Bild gezeigt.`);
          if (missing.length > todo.length) notes.push(`Weitere ${missing.length - todo.length} Seiten ohne Text — mit pages gezielt lesen.`);
        } catch (e) {
          notes.push(`Seiten ohne Textebene (${missing.join(', ')}) konnten nicht erkannt werden: ${(e as Error).message}`);
        }
      } else if (missing.length) {
        notes.push(`Seiten ohne Textebene (gescannt?): ${missing.join(', ')} — Texterkennung nicht verfügbar.`);
      }

      const lines = text.split('\n');
      const slice = lines.slice(offset - 1, offset - 1 + limit);
      const more = lines.length - (offset - 1 + slice.length);
      const head = `${path} (${kind.toUpperCase()}${notes.length ? `; ${notes.join('; ')}` : ''})`;
      return {
        content: `${head}\n${numberLines(slice, offset)}${more > 0 ? `\n\n…(${more} weitere Zeilen; mit offset=${offset + slice.length} weiterlesen)` : ''}`,
        images: images.length ? images : undefined,
        display: images.length ? { type: 'images', images } : undefined,
      };
    }

    if (kind === 'binary') {
      return errorResult(`${path} ist eine Binärdatei (${formatSize(st.size)}) und kann nicht als Text gelesen werden.`);
    }
    if (st.size > MAX_TEXT_BYTES && !input.offset) {
      return errorResult(`${path} ist sehr groß (${formatSize(st.size)}). Lies Ausschnitte mit offset/limit oder suche mit Grep.`);
    }
    const { text } = decodeWithInfo(bytes);
    const invoice = extname(path) === 'xml' && /CrossIndustryInvoice|ubl:schema:xsd:(Invoice|CreditNote)-2/.test(text.slice(0, 5000)) ? `${path} ist eine E-Rechnung. InvoiceRead zeigt sie lesbar an und prüft sie.\n` : '';
    if (!text.length) return { content: `${path} ist leer.` };
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
    if (offset > lines.length) return errorResult(`${path} hat nur ${lines.length} Zeilen.`);
    const slice = lines.slice(offset - 1, offset - 1 + limit);
    const more = lines.length - (offset - 1 + slice.length);
    return {
      content: `${invoice}${numberLines(slice, offset)}${more > 0 ? `\n\n…(${more} weitere Zeilen; mit offset=${offset + slice.length} weiterlesen)` : ''}`,
    };
  },
};

// ───────────────────────── Write ─────────────────────────

interface WriteInput {
  path: string;
  content: string;
}

async function checkWritableText(ctx: ToolContext, path: string, requireRead: boolean): Promise<string | null> {
  const st = await ctx.fs.stat(path);
  if (st?.kind === 'directory') return `${path} ist ein Ordner.`;
  const kind = detectKind(ctx, path, st ? (await ctx.fs.readFile(path)).subarray(0, 8192) : undefined);
  if (kind !== 'text' && (st || kind !== 'binary')) {
    if (DOCUMENT_KINDS.has(kind) || kind === 'image')
      return `${path} ist keine Textdatei (${kind}). Bestehende Word-/Excel-/PowerPoint-Dateien änderst du mit OfficeEdit, neue erstellt CreateDocument; für PDF nutze Python.`;
  }
  if (st && requireRead && !ctx.workspace.wasRead(path)) return `Lies ${path} zuerst mit Read, bevor du die Datei änderst.`;
  if (st) {
    const stale = await ctx.workspace.staleReason(path);
    if (stale) return stale;
  }
  return null;
}

export const WriteTool: Tool<WriteInput> = {
  name: 'Write',
  label: 'Schreiben',
  kind: 'write',
  description: `Schreibt eine Textdatei (legt sie an oder ersetzt sie vollständig). Fehlende Ordner werden angelegt.
- Eine bestehende Datei musst du vorher mit Read gelesen haben. Für kleine Änderungen an bestehenden Dateien nutze lieber Edit.
- Nur für Textformate (txt, md, csv, html, json …). Word/Excel/PowerPoint/PDF erstellst du mit CreateDocument.
- Erzeuge Dateien nur, wenn es für die Aufgabe nötig ist.`,
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Pfad relativ zum Arbeitsordner' },
      content: { type: 'string', description: 'Vollständiger neuer Inhalt' },
    },
    required: ['path', 'content'],
  },
  paths: (i) => [i.path],
  title: (i) => basename(i.path),
  validate: (i, ctx) => checkWritableText(ctx, normalizePath(i.path), true),
  async preview(i, ctx): Promise<ChangePreview> {
    const p = normalizePath(i.path);
    const st = await ctx.fs.stat(p);
    if (!st) return { type: 'create', path: p, content: i.content };
    return { type: 'diff', path: p, before: decodeWithInfo(await ctx.fs.readFile(p)).text.replace(/\r\n/g, '\n'), after: i.content };
  },
  async run(i, ctx) {
    const p = normalizePath(i.path);
    const st = await ctx.fs.stat(p);
    let before = '';
    let data: Uint8Array | string = i.content;
    if (st) {
      const { text, info } = decodeWithInfo(await ctx.fs.readFile(p));
      before = text.replace(/\r\n/g, '\n');
      data = encodeWithInfo(adaptLineEndings(i.content, info), info);
    }
    await ctx.workspace.write(p, data);
    const lines = i.content.split('\n').length;
    return {
      content: st ? `${p} wurde überschrieben (${lines} Zeilen).` : `${p} wurde angelegt (${lines} Zeilen).`,
      display: { type: 'diff', path: p, before, after: i.content },
    };
  },
};

// ───────────────────────── Edit / MultiEdit ─────────────────────────

interface EditOp {
  old_string: string;
  new_string: string;
  replace_all?: boolean;
}

function applyEdit(text: string, op: EditOp, path: string): { text: string; count: number } | { error: string } {
  if (op.old_string === op.new_string) return { error: 'old_string und new_string sind identisch — nichts zu ändern.' };
  if (op.old_string === '') {
    if (text.length) return { error: 'old_string ist leer. Leeres old_string ist nur zum Befüllen einer leeren Datei erlaubt.' };
    return { text: op.new_string, count: 1 };
  }
  let count = text.split(op.old_string).length - 1;
  let old = op.old_string;
  if (count === 0) {
    // Häufiger Fehler lokaler Modelle: Zeilennummern aus Read mitkopiert
    const stripped = old.replace(/^\s*\d+\t/gm, '');
    if (stripped !== old && text.includes(stripped)) {
      old = stripped;
      count = text.split(old).length - 1;
    }
  }
  if (count === 0) {
    const firstLine = op.old_string.split('\n')[0]!.trim();
    const hintLine = firstLine
      ? text
          .split('\n')
          .map((l, i) => ({ l, i }))
          .find(({ l }) => l.includes(firstLine.slice(0, Math.min(40, firstLine.length))))
      : undefined;
    return {
      error: `old_string wurde in ${path} nicht gefunden. Achte auf exakte Übereinstimmung inkl. Leerzeichen und Einrückung, ohne Zeilennummern.${
        hintLine ? ` Ähnliche Stelle in Zeile ${hintLine.i + 1}: "${hintLine.l.trim().slice(0, 120)}"` : ' Lies die Datei ggf. erneut.'
      }`,
    };
  }
  if (count > 1 && !op.replace_all) {
    return { error: `old_string kommt ${count}-mal in ${path} vor. Gib mehr umgebenden Text an, damit die Stelle eindeutig ist, oder setze replace_all: true.` };
  }
  const newStr = old === op.old_string ? op.new_string : op.new_string.replace(/^\s*\d+\t/gm, '');
  return { text: op.replace_all ? text.split(old).join(newStr) : text.replace(old, () => newStr), count: op.replace_all ? count : 1 };
}

async function runEdits(ctx: ToolContext, path: string, ops: EditOp[], dryRun: boolean): Promise<{ before: string; after: string; bytes?: Uint8Array; count: number } | { error: string }> {
  const p = normalizePath(path);
  const st = await ctx.fs.stat(p);
  if (!st) {
    if (ops.length === 1 && ops[0]!.old_string === '') {
      return { before: '', after: ops[0]!.new_string, bytes: new TextEncoder().encode(ops[0]!.new_string), count: 1 };
    }
    return { error: await notFoundMessage(ctx, p, 'Zum Anlegen nutze Write.') };
  }
  const { text: raw, info } = decodeWithInfo(await ctx.fs.readFile(p));
  const before = raw.replace(/\r\n/g, '\n');
  let cur = before;
  let count = 0;
  for (const [idx, op] of ops.entries()) {
    const r = applyEdit(cur, { ...op, old_string: op.old_string.replace(/\r\n/g, '\n'), new_string: op.new_string.replace(/\r\n/g, '\n') }, p);
    if ('error' in r) return { error: ops.length > 1 ? `Änderung ${idx + 1}: ${r.error} (Keine der Änderungen wurde gespeichert.)` : r.error };
    cur = r.text;
    count += r.count;
  }
  if (dryRun) return { before, after: cur, count };
  return { before, after: cur, bytes: encodeWithInfo(adaptLineEndings(cur, info), info), count };
}

interface EditInput extends EditOp {
  path: string;
}

export const EditTool: Tool<EditInput> = {
  name: 'Edit',
  label: 'Bearbeiten',
  kind: 'write',
  description: `Ersetzt in einer Textdatei eine exakte Textstelle (old_string) durch neuen Text (new_string).
- Die Datei muss vorher mit Read gelesen worden sein.
- old_string muss exakt (inkl. Leerzeichen/Einrückung) und eindeutig vorkommen — ohne die Zeilennummern aus Read. Gib bei Bedarf umgebende Zeilen mit an.
- replace_all: true ersetzt alle Vorkommen (z. B. Umbenennungen).
- Für Word/Excel-Dateien nutze OfficeEdit.`,
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string' },
      old_string: { type: 'string', description: 'Exakt zu ersetzender Text' },
      new_string: { type: 'string', description: 'Neuer Text' },
      replace_all: { type: 'boolean', description: 'Alle Vorkommen ersetzen (Standard: false)' },
    },
    required: ['path', 'old_string', 'new_string'],
  },
  paths: (i) => [i.path],
  title: (i) => basename(i.path),
  async validate(i, ctx) {
    const p = normalizePath(i.path);
    if (!(await ctx.fs.stat(p)) && i.old_string === '') return null;
    const err = await checkWritableText(ctx, p, true);
    if (err) return err;
    const r = await runEdits(ctx, p, [i], true);
    return 'error' in r ? r.error : null;
  },
  async preview(i, ctx) {
    const r = await runEdits(ctx, i.path, [i], true);
    return 'error' in r ? null : { type: 'diff', path: normalizePath(i.path), before: r.before, after: r.after };
  },
  async run(i, ctx) {
    const p = normalizePath(i.path);
    const r = await runEdits(ctx, p, [i], false);
    if ('error' in r) return errorResult(r.error);
    await ctx.workspace.write(p, r.bytes!);
    return { content: `${p} geändert (${r.count} Stelle${r.count === 1 ? '' : 'n'}).`, display: { type: 'diff', path: p, before: r.before, after: r.after } };
  },
};

interface MultiEditInput {
  path: string;
  edits: EditOp[];
}

export const MultiEditTool: Tool<MultiEditInput> = {
  name: 'MultiEdit',
  label: 'Mehrfach bearbeiten',
  kind: 'write',
  description: `Mehrere Ersetzungen in einer Textdatei auf einmal (der Reihe nach, alles oder nichts). Gleiche Regeln wie Edit; jede Änderung wirkt auf das Ergebnis der vorherigen.`,
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string' },
      edits: {
        type: 'array',
        items: {
          type: 'object',
          properties: { old_string: { type: 'string' }, new_string: { type: 'string' }, replace_all: { type: 'boolean' } },
          required: ['old_string', 'new_string'],
        },
      },
    },
    required: ['path', 'edits'],
  },
  paths: (i) => [i.path],
  title: (i) => `${basename(i.path)} (${i.edits?.length ?? 0} Änderungen)`,
  async validate(i, ctx) {
    if (!Array.isArray(i.edits) || !i.edits.length) return 'edits darf nicht leer sein.';
    const err = await checkWritableText(ctx, normalizePath(i.path), true);
    if (err) return err;
    const r = await runEdits(ctx, i.path, i.edits, true);
    return 'error' in r ? r.error : null;
  },
  async preview(i, ctx) {
    const r = await runEdits(ctx, i.path, i.edits, true);
    return 'error' in r ? null : { type: 'diff', path: normalizePath(i.path), before: r.before, after: r.after };
  },
  async run(i, ctx) {
    const p = normalizePath(i.path);
    const r = await runEdits(ctx, p, i.edits, false);
    if ('error' in r) return errorResult(r.error);
    await ctx.workspace.write(p, r.bytes!);
    return { content: `${p} geändert (${i.edits.length} Änderungen, ${r.count} Stellen).`, display: { type: 'diff', path: p, before: r.before, after: r.after } };
  },
};

// ───────────────────────── List ─────────────────────────

interface ListInput {
  path?: string;
  depth?: number;
}

export const ListTool: Tool<ListInput> = {
  name: 'List',
  label: 'Ordner',
  kind: 'read',
  description: `Zeigt den Inhalt eines Ordners als Baum mit Größe und Änderungsdatum. path leer = Wurzel des Arbeitsordners. depth = Tiefe (Standard 2, max. 5).`,
  parameters: {
    type: 'object',
    properties: { path: { type: 'string', description: 'Ordner, Standard: Wurzel' }, depth: { type: 'integer', description: 'Tiefe 1–5' } },
  },
  paths: (i) => [i.path ?? ''],
  title: (i) => (i.path ? normalizePath(i.path) : 'Arbeitsordner'),
  async run(i, ctx) {
    const root = normalizePath(i.path ?? '');
    const st = await ctx.fs.stat(root);
    if (!st) return errorResult(`Ordner nicht gefunden: ${root || '/'}`);
    if (st.kind !== 'directory') return errorResult(`${root} ist eine Datei. Nutze Read.`);
    const depth = Math.max(1, Math.min(i.depth ?? 2, 5));
    const lines: string[] = [];
    let count = 0;
    const max = 400;
    let files = 0;
    let dirs = 0;
    const hidden = new Set(['node_modules', '.git', '.papierkorb', '.harness', '.DS_Store', 'Thumbs.db', 'desktop.ini', '__pycache__']);
    const walk = async (dir: string, level: number, indent: string) => {
      let entries: FileStat[];
      try {
        entries = await ctx.fs.list(dir);
      } catch {
        lines.push(`${indent}(nicht lesbar)`);
        return;
      }
      entries = entries.filter((e) => !hidden.has(e.name) && !e.name.startsWith('~$'));
      for (const e of entries) {
        if (count >= max) return;
        count++;
        if (e.kind === 'directory') {
          dirs++;
          lines.push(`${indent}${e.name}/`);
          if (level < depth) await walk(e.path, level + 1, indent + '  ');
        } else {
          files++;
          lines.push(`${indent}${e.name}  (${formatSize(e.size)}${e.mtime ? `, ${formatDate(e.mtime)}` : ''})`);
        }
      }
    };
    await walk(root, 1, '');
    if (!lines.length) return { content: `${root || 'Der Arbeitsordner'} ist leer.` };
    const truncated = count >= max ? `\n…(nach ${max} Einträgen abgeschnitten; gezielter mit path oder Glob suchen)` : '';
    return { content: `${root || ctx.fs.name}/ — ${dirs} Ordner, ${files} Dateien (Tiefe ${depth})\n${lines.join('\n')}${truncated}` };
  },
};

// ───────────────────────── Glob ─────────────────────────

interface GlobInput {
  pattern: string;
  path?: string;
}

export const GlobTool: Tool<GlobInput> = {
  name: 'Glob',
  label: 'Dateien finden',
  kind: 'read',
  description: `Findet Dateien per Muster, neueste zuerst. Beispiele: "*.pdf" (alle PDFs in allen Unterordnern), "Rechnungen/2026/**/*.xlsx", "**/*vertrag*". Groß-/Kleinschreibung egal. Mit path den Startordner einschränken.`,
  parameters: {
    type: 'object',
    properties: { pattern: { type: 'string' }, path: { type: 'string', description: 'Startordner' } },
    required: ['pattern'],
  },
  paths: (i) => [i.path ?? ''],
  title: (i) => `${i.pattern}${i.path ? ` in ${i.path}` : ''}`,
  async run(i, ctx) {
    const limit = 300;
    const found = await glob(ctx.fs, i.pattern, { path: i.path, signal: ctx.signal });
    if (!found.length) return { content: `Keine Dateien gefunden für "${i.pattern}"${i.path ? ` in ${i.path}` : ''}.` };
    const shown = found.slice(0, limit);
    return {
      content: `${found.length} Datei${found.length === 1 ? '' : 'en'}:\n${shown.map((f) => `${f.path}  (${formatSize(f.size)}, ${formatDate(f.mtime)})`).join('\n')}${
        found.length > limit ? `\n…(${found.length - limit} weitere; Muster eingrenzen)` : ''
      }`,
      display: { type: 'files', paths: shown.map((f) => f.path) },
    };
  },
};

// ───────────────────────── Grep ─────────────────────────

const GREP_TYPES: Record<string, string> = {
  pdf: '*.pdf',
  word: '*.{docx,doc,odt,rtf}',
  excel: '*.{xlsx,xlsm,xls,ods,csv,tsv}',
  powerpoint: '*.{pptx,ppt,odp}',
  mail: '*.{eml,msg}',
  text: '*.{txt,md,markdown,log}',
  daten: '*.{csv,tsv,json,jsonl,xml,yaml,yml}',
  web: '*.{html,htm,css,js}',
  code: '*.{py,js,ts,tsx,jsx,java,cs,c,h,cpp,go,rs,rb,php,sql,sh,ps1,bat,vb,vba}',
  notebook: '*.ipynb',
};

interface GrepInput {
  type?: string;
  pattern: string;
  path?: string;
  glob?: string;
  output_mode?: 'content' | 'files_with_matches' | 'count';
  ignore_case?: boolean;
  context?: number;
  before?: number;
  after?: number;
  multiline?: boolean;
  head_limit?: number;
  documents?: boolean;
}

export const GrepTool: Tool<GrepInput> = {
  name: 'Grep',
  label: 'Suchen',
  kind: 'read',
  description: `Durchsucht Dateiinhalte mit einem regulären Ausdruck (JavaScript-Syntax). Durchsucht auch PDF, Word, Excel, PowerPoint und E-Mails (documents: false schaltet das ab).
- output_mode: "files_with_matches" (Standard, nur Dateinamen), "content" (Trefferzeilen mit Zeilennummer), "count" (Anzahl je Datei).
- glob filtert Dateien, z. B. "*.docx"; type filtert nach Dateiart: ${Object.keys(GREP_TYPES).join(', ')}. ignore_case: true für Groß-/Kleinschreibung egal.
- context/before/after: Zeilen um Treffer (nur bei content). multiline: Muster über Zeilengrenzen.
- Sonderzeichen wie . ( ) [ ] ? * + mit \\ maskieren, wenn sie wörtlich gemeint sind.`,
  parameters: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: 'Regulärer Ausdruck' },
      path: { type: 'string', description: 'Ordner oder Datei' },
      glob: { type: 'string', description: 'Dateifilter, z. B. "*.pdf"' },
      type: { type: 'string', enum: Object.keys(GREP_TYPES), description: 'Dateiart' },
      output_mode: { type: 'string', enum: ['content', 'files_with_matches', 'count'] },
      ignore_case: { type: 'boolean' },
      context: { type: 'integer' },
      before: { type: 'integer' },
      after: { type: 'integer' },
      multiline: { type: 'boolean' },
      head_limit: { type: 'integer', description: 'Maximale Anzahl Ergebniszeilen/Dateien' },
      documents: { type: 'boolean', description: 'Auch Office-Dokumente und PDFs durchsuchen (Standard: true)' },
    },
    required: ['pattern'],
  },
  paths: (i) => [i.path ?? ''],
  title: (i) => `"${i.pattern}"${i.path ? ` in ${i.path}` : ''}${i.glob ? ` (${i.glob})` : ''}`,
  validate(i) {
    try {
      new RegExp(i.pattern, i.multiline ? 'gs' : 'g');
      return null;
    } catch (e) {
      return `Ungültiger regulärer Ausdruck: ${(e as Error).message}`;
    }
  },
  async run(i, ctx) {
    const mode = i.output_mode ?? 'files_with_matches';
    const flags = `g${i.ignore_case ? 'i' : ''}${i.multiline ? 's' : ''}m`;
    const re = new RegExp(i.pattern, flags);
    const headLimit = i.head_limit ?? (mode === 'content' ? 300 : 200);
    const before = i.before ?? i.context ?? 0;
    const after = i.after ?? i.context ?? 0;
    const includeDocs = i.documents !== false && !!ctx.services.documents;
    const globMatcher = i.glob ? createMatcher(i.glob) : null;
    const typeMatcher = i.type && GREP_TYPES[i.type] ? createMatcher(GREP_TYPES[i.type]!) : null;
    const fileMatcher = globMatcher || typeMatcher ? (p: string) => (!globMatcher || globMatcher(p)) && (!typeMatcher || typeMatcher(p)) : null;

    const root = normalizePath(i.path ?? '');
    const rootStat = await ctx.fs.stat(root);
    if (!rootStat) return errorResult(`Nicht gefunden: ${root || '/'}`);
    const candidates: FileStat[] = [];
    if (rootStat.kind === 'file') candidates.push(rootStat);
    else for await (const f of ctx.fs.walk(root, { signal: ctx.signal })) candidates.push(f);

    const results: { file: FileStat; lines: string[]; count: number }[] = [];
    let docsExtracted = 0;
    const maxDocs = 400;
    let skippedDocs = 0;
    let totalLines = 0;
    for (const f of candidates) {
      if (ctx.signal.aborted) break;
      if (fileMatcher) {
        const rel = root && rootStat.kind === 'directory' ? f.path.slice(root.length + 1) : f.path;
        if (!fileMatcher(rel)) continue;
      }
      if (f.size > 50 * 1024 * 1024) continue;
      let text: string | null = null;
      const ext = extname(f.path);
      const kind = detectKind(ctx, f.path);
      if (kind === 'text' || (kind === 'binary' && f.size < MAX_TEXT_BYTES && !['zip', 'exe', 'dll', 'iso', 'mp4', 'mp3', 'wav'].includes(ext))) {
        const bytes = await ctx.fs.readFile(f.path).catch(() => null);
        if (!bytes || (kind === 'binary' && bytes.subarray(0, 8000).includes(0))) continue;
        text = decodeWithInfo(bytes).text.replace(/\r\n/g, '\n');
      } else if (includeDocs && DOCUMENT_KINDS.has(kind)) {
        if (docsExtracted >= maxDocs) {
          skippedDocs++;
          continue;
        }
        docsExtracted++;
        text = await loadDocument(ctx, f.path)
          .then((d) => d.text)
          .catch(() => null);
      }
      if (!text) continue;

      re.lastIndex = 0;
      if (mode === 'files_with_matches') {
        if (re.test(text)) results.push({ file: f, lines: [], count: 1 });
        if (results.length >= headLimit) break;
        continue;
      }
      const lines = text.split('\n');
      const matchedLines = new Set<number>();
      let count = 0;
      if (i.multiline) {
        for (const m of text.matchAll(re)) {
          count++;
          const startLine = text.slice(0, m.index).split('\n').length - 1;
          const endLine = startLine + m[0].split('\n').length - 1;
          for (let l = startLine; l <= endLine; l++) matchedLines.add(l);
          if (m[0] === '') re.lastIndex++;
        }
      } else {
        lines.forEach((l, idx) => {
          re.lastIndex = 0;
          if (re.test(l)) {
            matchedLines.add(idx);
            count++;
          }
        });
      }
      if (!count) continue;
      if (mode === 'count') {
        results.push({ file: f, lines: [], count });
        continue;
      }
      const out: string[] = [];
      const show = new Set<number>();
      for (const l of matchedLines) for (let k = Math.max(0, l - before); k <= Math.min(lines.length - 1, l + after); k++) show.add(k);
      let prev = -2;
      for (const k of [...show].sort((a, b) => a - b)) {
        if (prev >= 0 && k > prev + 1) out.push('--');
        const line = lines[k]!.length > 500 ? lines[k]!.slice(0, 500) + '…' : lines[k]!;
        out.push(`${f.path}:${k + 1}${matchedLines.has(k) ? ':' : '-'}${line}`);
        prev = k;
      }
      results.push({ file: f, lines: out, count });
      totalLines += out.length;
      if (totalLines >= headLimit) break;
    }

    const notes: string[] = [];
    if (skippedDocs) notes.push(`${skippedDocs} weitere Dokumente nicht durchsucht (Grenze ${maxDocs}); Suche mit path/glob eingrenzen oder SemanticSearch nutzen.`);
    if (!results.length) return { content: `Keine Treffer für /${i.pattern}/${notes.length ? `\n${notes.join('\n')}` : ''}` };
    let body: string;
    if (mode === 'files_with_matches') {
      results.sort((a, b) => b.file.mtime - a.file.mtime);
      body = `${results.length} Datei${results.length === 1 ? '' : 'en'} mit Treffern:\n${results.map((r) => r.file.path).join('\n')}`;
    } else if (mode === 'count') {
      body = results.map((r) => `${r.file.path}: ${r.count}`).join('\n') + `\nGesamt: ${results.reduce((s, r) => s + r.count, 0)} Treffer in ${results.length} Dateien`;
    } else {
      const all = results.flatMap((r) => r.lines);
      body = all.slice(0, headLimit).join('\n') + (all.length > headLimit || totalLines >= headLimit ? `\n…(auf ${headLimit} Zeilen begrenzt)` : '');
    }
    return { content: `${body}${notes.length ? `\n\n${notes.join('\n')}` : ''}`, display: { type: 'files', paths: results.map((r) => r.file.path) } };
  },
};

// ───────────────────────── Move / Delete / Mkdir ─────────────────────────

interface MoveInput {
  from: string;
  to: string;
}

async function resolveMoveTarget(ctx: ToolContext, from: string, to: string): Promise<string> {
  const t = normalizePath(to);
  const st = await ctx.fs.stat(t);
  if (st?.kind === 'directory') return joinPath(t, basename(from));
  return t;
}

export const MoveTool: Tool<MoveInput> = {
  name: 'Move',
  label: 'Verschieben',
  kind: 'write',
  description: `Verschiebt oder benennt eine Datei bzw. einen Ordner um. Ist "to" ein vorhandener Ordner, wird hineinverschoben. Überschreibt nichts.`,
  parameters: {
    type: 'object',
    properties: { from: { type: 'string' }, to: { type: 'string' } },
    required: ['from', 'to'],
  },
  paths: (i) => [i.from, i.to],
  title: (i) => `${i.from} → ${i.to}`,
  async validate(i, ctx) {
    const from = normalizePath(i.from);
    if (!(await ctx.fs.stat(from))) return notFoundMessage(ctx, from, 'Nutze Glob oder List, um den richtigen Pfad zu finden.');
    const target = await resolveMoveTarget(ctx, i.from, i.to);
    if (await ctx.fs.stat(target)) return `Ziel existiert bereits: ${target}. Wähle einen anderen Namen.`;
    return null;
  },
  async preview(i, ctx) {
    return { type: 'move', from: normalizePath(i.from), to: await resolveMoveTarget(ctx, i.from, i.to) };
  },
  async run(i, ctx) {
    const from = normalizePath(i.from);
    const to = await resolveMoveTarget(ctx, from, i.to);
    await ctx.workspace.move(from, to);
    return { content: `${from} → ${to}`, display: { type: 'files', paths: [to] } };
  },
};

const MAX_COPY_BYTES = 500 * 1024 * 1024;

/** Dateien unter einem Pfad (Datei selbst oder Ordnerinhalt ohne Papierkorb) */
export async function filesUnder(ctx: ToolContext, path: string): Promise<{ files: FileStat[]; dirs: string[] }> {
  const st = await ctx.fs.stat(path);
  if (!st) throw new Error(`Nicht gefunden: ${path}`);
  if (st.kind === 'file') return { files: [st], dirs: [] };
  const files: FileStat[] = [];
  const dirs: string[] = [];
  for await (const e of ctx.fs.walk(path, { includeDirectories: true, signal: ctx.signal, ignoreNames: [ctx.workspace.trashDir, 'Thumbs.db', 'desktop.ini', '.DS_Store'] })) {
    if (e.kind === 'file') files.push(e);
    else dirs.push(e.path);
  }
  ctx.signal.throwIfAborted();
  if (files.reduce((n, f) => n + f.size, 0) > MAX_COPY_BYTES) throw new Error(`${path || 'Der Ordner'} ist größer als ${formatSize(MAX_COPY_BYTES)}.`);
  return { files, dirs };
}

export const CopyTool: Tool<MoveInput> = {
  name: 'Copy',
  label: 'Kopieren',
  kind: 'write',
  description: `Kopiert eine Datei oder einen Ordner samt Inhalt, z. B. eine Vorlage vor dem Ausfüllen. Ist "to" ein vorhandener Ordner, wird hineinkopiert. Überschreibt nichts.`,
  parameters: {
    type: 'object',
    properties: { from: { type: 'string' }, to: { type: 'string' } },
    required: ['from', 'to'],
  },
  paths: (i) => [i.from, i.to],
  title: (i) => `${i.from} → ${i.to}`,
  async validate(i, ctx) {
    const from = normalizePath(i.from);
    const st = from ? await ctx.fs.stat(from) : null;
    if (!st) return notFoundMessage(ctx, from || i.from, 'Nutze Glob oder List, um den richtigen Pfad zu finden.');
    const target = await resolveMoveTarget(ctx, from, i.to);
    if (st.kind === 'directory' && isInside(target, from)) return 'Ein Ordner kann nicht in sich selbst kopiert werden.';
    if (await ctx.fs.stat(target)) return `Ziel existiert bereits: ${target}. Wähle einen anderen Namen.`;
    return null;
  },
  async preview(i, ctx) {
    return { type: 'text', text: `Kopie: ${normalizePath(i.from)} → ${await resolveMoveTarget(ctx, i.from, i.to)}` };
  },
  async run(i, ctx) {
    const from = normalizePath(i.from);
    const to = await resolveMoveTarget(ctx, from, i.to);
    const { files, dirs } = await filesUnder(ctx, from);
    const target = (p: string) => (p === from ? to : joinPath(to, p.slice(from.length + 1)));
    if ((await ctx.fs.stat(from))!.kind === 'directory') await ctx.workspace.mkdir(to);
    for (const d of dirs) await ctx.workspace.mkdir(target(d));
    for (const f of files) {
      ctx.signal.throwIfAborted();
      await ctx.workspace.write(target(f.path), await ctx.fs.readFile(f.path), ctx.workspace.wasRead(f.path));
    }
    return { content: `${from} → ${to} kopiert${files.length === 1 ? '' : ` (${files.length} Dateien)`}.`, display: { type: 'files', paths: files.map((f) => target(f.path)) } };
  },
};

interface DeleteInput {
  paths: string[];
}

export const DeleteTool: Tool<DeleteInput> = {
  name: 'Delete',
  label: 'Löschen',
  kind: 'destructive',
  description: `Verschiebt Dateien oder Ordner in den Papierkorb (.papierkorb im Arbeitsordner). Der Nutzer wird immer gefragt. Nur auf ausdrücklichen Wunsch verwenden.`,
  parameters: {
    type: 'object',
    properties: { paths: { type: 'array', items: { type: 'string' } } },
    required: ['paths'],
  },
  paths: (i) => i.paths ?? [],
  title: (i) => (i.paths?.length === 1 ? i.paths[0]! : `${i.paths?.length ?? 0} Einträge`),
  async validate(i, ctx) {
    if (!i.paths?.length) return 'paths ist leer.';
    for (const p of i.paths) {
      const n = normalizePath(p);
      if (n === '') return 'Der Arbeitsordner selbst kann nicht gelöscht werden.';
      if (!(await ctx.fs.stat(n))) return notFoundMessage(ctx, n, 'Nutze Glob oder List, um den richtigen Pfad zu finden.');
    }
    return null;
  },
  async preview(i) {
    return { type: 'delete', paths: i.paths.map((p) => normalizePath(p)) };
  },
  async run(i, ctx) {
    const moved = await ctx.workspace.trash(i.paths);
    return { content: `In den Papierkorb verschoben:\n${moved.map((m) => `${m.from} → ${m.to}`).join('\n')}` };
  },
};

export const MkdirTool: Tool<{ path: string }> = {
  name: 'Mkdir',
  label: 'Ordner anlegen',
  kind: 'write',
  description: 'Legt einen Ordner an (inklusive fehlender Elternordner).',
  parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  paths: (i) => [i.path],
  title: (i) => normalizePath(i.path),
  async run(i, ctx) {
    const p = normalizePath(i.path);
    const st = await ctx.fs.stat(p);
    if (st?.kind === 'file') return errorResult(`${p} ist eine Datei.`);
    if (st) return { content: `${p} existiert bereits.` };
    await ctx.workspace.mkdir(p);
    return { content: `Ordner ${p} angelegt.` };
  },
};

export type { ToolResult };
