/**
 * PDF lesen (pdf.js) und Seiten rendern.
 *
 * Konfiguration:
 *  - Node: Legacy-Build von pdfjs-dist, Fake-Worker (pdf.js lädt den Worker-Code im selben Thread).
 *  - Browser (Web Worker): Standard-Build; die Web-App muss die Worker-Datei bereitstellen und die URL
 *    über `setPdfWorkerSrc()` oder `createDocumentService({ pdfWorkerSrc })` setzen.
 *    Vite: `import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'`.
 *    Ist kein Worker möglich, greift pdf.js selbst auf den Fake-Worker zurück (lädt dieselbe URL per import()).
 */
import type { ExtractedDocument, ExtractOptions } from '@bh/agent-core';
import { toDataUrlBase64, truncateText } from './util.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Pdfjs = any;

let pdfWorkerSrcGlobal: string | undefined;
let pdfjsPromise: Promise<Pdfjs> | undefined;
let customLoader: (() => Promise<Pdfjs>) | undefined;

/** Setzt die URL von `pdf.worker.mjs` (nur im Browser nötig). */
export function setPdfWorkerSrc(url: string): void {
  pdfWorkerSrcGlobal = url;
  if (pdfjsPromise) void pdfjsPromise.then((m) => applyWorkerSrc(m));
}

/** Eigener Lader für pdf.js (z. B. wenn der Bundler pdfjs-dist anders einbindet). */
export function setPdfjsLoader(loader: () => Promise<Pdfjs>): void {
  customLoader = loader;
  pdfjsPromise = undefined;
}

function isNode(): boolean {
  const p = (globalThis as { process?: { versions?: { node?: string } } }).process;
  return !!p?.versions?.node && typeof (globalThis as { window?: unknown }).window === 'undefined' &&
    typeof (globalThis as { WorkerGlobalScope?: unknown }).WorkerGlobalScope === 'undefined';
}

function applyWorkerSrc(m: Pdfjs): void {
  if (pdfWorkerSrcGlobal && m.GlobalWorkerOptions) m.GlobalWorkerOptions.workerSrc = pdfWorkerSrcGlobal;
}

async function loadPdfjs(): Promise<Pdfjs> {
  if (!pdfjsPromise) {
    pdfjsPromise = (async () => {
      const m: Pdfjs = customLoader
        ? await customLoader()
        : isNode()
          ? await import('pdfjs-dist/legacy/build/pdf.mjs')
          : await import('pdfjs-dist');
      applyWorkerSrc(m);
      return m;
    })();
    pdfjsPromise.catch(() => {
      pdfjsPromise = undefined;
    });
  }
  return pdfjsPromise;
}

async function openPdf(bytes: Uint8Array, extra: Record<string, unknown> = {}) {
  const pdfjs = await loadPdfjs();
  const params: Record<string, unknown> = {
    // pdf.js übernimmt (und „verbraucht“) den Puffer → Kopie
    data: new Uint8Array(bytes),
    isEvalSupported: false,
    useSystemFonts: false,
    verbosity: 0,
    // Im Worker und in Node gibt es kein document.fonts: Schriften als Umrisse zeichnen, sonst kämen Ersatzschrift und Kästchen
    ...(typeof document === 'undefined' ? { disableFontFace: true } : {}),
    ...extra,
  };
  const task = pdfjs.getDocument(params);
  try {
    return await task.promise;
  } catch (e) {
    const name = (e as { name?: string })?.name;
    if (name === 'PasswordException') throw new Error('Das PDF ist passwortgeschützt und kann nicht gelesen werden.');
    if (name === 'InvalidPDFException') throw new Error('Die Datei ist kein gültiges PDF oder beschädigt.');
    throw e;
  }
}

interface TextItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
  hasEOL?: boolean;
}

/** Rekonstruiert Zeilen aus pdf.js-Textelementen anhand der y-Koordinate. */
export function itemsToLines(items: TextItem[]): string {
  const real = items.filter((i) => typeof i.str === 'string' && i.transform);
  if (real.length === 0) return '';
  type Line = { y: number; h: number; parts: { x: number; w: number; s: string }[] };
  const lines: Line[] = [];
  for (const it of real) {
    if (it.str === '') continue;
    const x = it.transform[4];
    const y = it.transform[5];
    const h = Math.abs(it.height) || Math.abs(it.transform[3]) || 10;
    // passende Zeile suchen (jüngste zuerst, da Inhalt meist in Lesereihenfolge kommt)
    let line: Line | undefined;
    for (let k = lines.length - 1; k >= Math.max(0, lines.length - 6); k--) {
      if (Math.abs(lines[k].y - y) <= Math.max(2, Math.min(lines[k].h, h) * 0.45)) {
        line = lines[k];
        break;
      }
    }
    if (!line) {
      line = { y, h, parts: [] };
      lines.push(line);
    }
    line.parts.push({ x, w: it.width, s: it.str });
  }
  // von oben nach unten (y wächst nach oben)
  lines.sort((a, b) => b.y - a.y);
  const out: string[] = [];
  let prevY: number | undefined;
  let prevH = 10;
  for (const l of lines) {
    l.parts.sort((a, b) => a.x - b.x);
    let s = '';
    let endX: number | undefined;
    for (const p of l.parts) {
      if (endX !== undefined) {
        const gap = p.x - endX;
        const charW = l.h * 0.3;
        if (gap > charW * 4) s += '\t';
        else if (gap > charW * 0.6 && !s.endsWith(' ') && !p.s.startsWith(' ')) s += ' ';
      }
      s += p.s;
      endX = p.x + p.w;
    }
    s = s.replace(/[  ]+$/g, '');
    if (!s.trim()) continue;
    if (prevY !== undefined && prevY - l.y > prevH * 1.9) out.push('');
    out.push(s);
    prevY = l.y;
    prevH = l.h;
  }
  return out.join('\n');
}

/** Im PDF eingebettete Rechnungsdaten (ZUGFeRD, Factur-X, XRechnung) */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function embeddedInvoice(doc: any): Promise<Uint8Array | undefined> {
  const files = (await doc.getAttachments().catch(() => null)) as Map<string, { filename?: string }> | null;
  const id = [...(files ?? [])].find(([, f]) => /^(factur-x|zugferd-invoice|xrechnung)\.xml$/i.test(f.filename ?? ''))?.[0];
  return id === undefined ? undefined : ((await doc.getAttachmentContent(id).catch(() => null)) ?? undefined);
}

export async function pdfInvoiceXml(bytes: Uint8Array): Promise<Uint8Array | undefined> {
  const doc = await openPdf(bytes);
  try {
    return await embeddedInvoice(doc);
  } finally {
    void doc.destroy?.();
  }
}

const MIN_TEXT_CHARS = 20;

export async function extractPdf(bytes: Uint8Array, options: ExtractOptions = {}): Promise<ExtractedDocument> {
  const doc = await openPdf(bytes);
  try {
    const pageCount: number = doc.numPages;
    const warnings: string[] = [];
    let from = 1;
    let to = pageCount;
    if (options.pages) {
      from = Math.max(1, Math.min(pageCount, Math.floor(options.pages[0])));
      to = Math.max(from, Math.min(pageCount, Math.floor(options.pages[1])));
      if (options.pages[0] > pageCount) warnings.push(`Das PDF hat nur ${pageCount} Seiten; angefragt war Seite ${options.pages[0]}.`);
    }
    const pages: { page: number; text: string }[] = [];
    const pagesWithoutText: number[] = [];
    let total = 0;
    const cap = options.maxChars !== undefined ? options.maxChars + 1000 : Infinity;
    let stoppedAt: number | undefined;
    for (let p = from; p <= to; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      const text = itemsToLines(content.items as TextItem[]);
      page.cleanup?.();
      pages.push({ page: p, text });
      if (text.replace(/\s/g, '').length < MIN_TEXT_CHARS) pagesWithoutText.push(p);
      total += text.length + 20;
      if (total > cap) {
        stoppedAt = p;
        break;
      }
    }
    let metadata: Record<string, string | number> = {};
    try {
      const meta = await doc.getMetadata();
      const info = (meta?.info ?? {}) as Record<string, unknown>;
      const map: [string, string][] = [
        ['Title', 'Titel'], ['Author', 'Autor'], ['Subject', 'Betreff'], ['Keywords', 'Stichwörter'],
        ['Creator', 'Erstellt mit'], ['Producer', 'PDF-Erzeuger'], ['CreationDate', 'Erstellt'], ['ModDate', 'Geändert'],
      ];
      for (const [k, label] of map) {
        const v = info[k];
        if (typeof v === 'string' && v.trim()) metadata[label] = v.trim();
      }
      metadata['Seiten'] = pageCount;
    } catch {
      metadata = { Seiten: pageCount };
    }
    const out = pages.map((p) => `--- Seite ${p.page} ---\n${p.text}`).join('\n\n');
    const { text } = truncateText(out, options.maxChars);
    if (from === 1 && (await embeddedInvoice(doc))) warnings.push('Enthält eine E-Rechnung (ZUGFeRD/Factur-X). InvoiceRead liest die exakten Werte aus.');
    const needsOcr = pagesWithoutText.length > 0;
    if (needsOcr) {
      warnings.push(
        pagesWithoutText.length === pages.length
          ? 'Das PDF enthält keine Textebene (vermutlich ein Scan). OCR nötig.'
          : `Seiten ohne Textebene (OCR nötig): ${pagesWithoutText.join(', ')}.`,
      );
    }
    if (stoppedAt !== undefined && stoppedAt < to) {
      warnings.push(`Extraktion nach Seite ${stoppedAt} abgebrochen (maxChars erreicht); das PDF hat ${pageCount} Seiten.`);
    }
    return {
      kind: 'pdf',
      text,
      pages,
      pageCount,
      needsOcr,
      pagesWithoutText,
      metadata,
      ...(warnings.length ? { warnings } : {}),
    };
  } finally {
    void doc.destroy?.();
  }
}

/** Canvas-Fabrik auf Basis von OffscreenCanvas (kein DOM nötig). */
class OffscreenCanvasFactory {
  constructor(_opts?: unknown) {}
  create(width: number, height: number) {
    const canvas = new OffscreenCanvas(Math.max(1, width), Math.max(1, height));
    return { canvas, context: canvas.getContext('2d') };
  }
  reset(cc: { canvas: OffscreenCanvas }, width: number, height: number) {
    cc.canvas.width = Math.max(1, width);
    cc.canvas.height = Math.max(1, height);
  }
  destroy(cc: { canvas: OffscreenCanvas | null; context: unknown }) {
    if (cc.canvas) {
      cc.canvas.width = 0;
      cc.canvas.height = 0;
    }
    cc.canvas = null;
    cc.context = null;
  }
  getNoAlphaContext(canvas: OffscreenCanvas) {
    return canvas.getContext('2d', { alpha: false });
  }
}

export async function renderPdfPages(
  bytes: Uint8Array,
  pages: number[],
  scale = 1.5,
): Promise<{ page: number; dataUrl: string }[]> {
  if (typeof OffscreenCanvas === 'undefined') {
    throw new Error('Seiten rendern ist nur im Browser verfügbar (OffscreenCanvas fehlt in dieser Umgebung).');
  }
  const doc = await openPdf(bytes, { CanvasFactory: OffscreenCanvasFactory, isOffscreenCanvasSupported: true });
  const result: { page: number; dataUrl: string }[] = [];
  try {
    for (const n of pages) {
      if (n < 1 || n > doc.numPages) throw new Error(`Seite ${n} existiert nicht (das PDF hat ${doc.numPages} Seiten).`);
      const page = await doc.getPage(n);
      const viewport = page.getViewport({ scale });
      const canvas = new OffscreenCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) throw new Error('Canvas-Kontext konnte nicht erzeugt werden.');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, canvas, viewport }).promise;
      const blob = await canvas.convertToBlob({ type: 'image/png' });
      const buf = new Uint8Array(await blob.arrayBuffer());
      result.push({ page: n, dataUrl: `data:image/png;base64,${toDataUrlBase64(buf)}` });
      page.cleanup?.();
    }
  } finally {
    void doc.destroy?.();
  }
  return result;
}

/** Je Bild höchstens so breit: genug zum Lesen, ohne viele Bild-Token zu kosten */
const SHEET_WIDTH = 1280;

/** Seiten als nummerierte Übersicht zum Ansehen: zwei nebeneinander, eine einzelne in voller Breite */
export async function renderPdfSheet(bytes: Uint8Array, opts: { pages?: number[]; max?: number } = {}): Promise<{ images: string[]; shown: number[]; pageCount: number }> {
  if (typeof OffscreenCanvas === 'undefined') throw new Error('Seiten ansehen geht nur im Browser.');
  const doc = await openPdf(bytes, { CanvasFactory: OffscreenCanvasFactory, isOffscreenCanvasSupported: true });
  try {
    const wanted = [...new Set(opts.pages?.length ? opts.pages : Array.from({ length: doc.numPages }, (_, i) => i + 1))].filter((n) => n >= 1 && n <= doc.numPages);
    const images: string[] = [];
    const shown: number[] = [];
    for (let i = 0; i < wanted.length && images.length < (opts.max ?? 3); ) {
      const first = (await doc.getPage(wanted[i]!)).getViewport({ scale: 1 });
      const wide = first.width > first.height;
      const batch = wanted.slice(i, i + (wide ? 6 : 2));
      i += batch.length;
      const cols = batch.length === 1 ? 1 : 2;
      const gap = 8;
      const cell = cols === 1 ? (wide ? SHEET_WIDTH : 900) : (SHEET_WIDTH - gap) / 2;
      const cellH = Math.ceil((cell * first.height) / first.width);
      const rows = Math.ceil(batch.length / cols);
      const sheet = new OffscreenCanvas(Math.ceil(cols * cell + (cols - 1) * gap), rows * cellH + (rows - 1) * gap);
      const ctx = sheet.getContext('2d', { alpha: false })!;
      ctx.fillStyle = '#808080';
      ctx.fillRect(0, 0, sheet.width, sheet.height);
      for (const [k, n] of batch.entries()) {
        const page = await doc.getPage(n);
        const size = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: Math.min(cell / size.width, cellH / size.height) });
        const canvas = new OffscreenCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
        const c = canvas.getContext('2d', { alpha: false })!;
        c.fillStyle = '#ffffff';
        c.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: c, canvas, viewport }).promise;
        const [x, y] = [(k % cols) * (cell + gap), Math.floor(k / cols) * (cellH + gap)];
        ctx.drawImage(canvas, x, y);
        // Nummer in die Ecke, damit das Modell die Seiten auseinanderhält
        if (wanted.length > 1) {
          ctx.fillStyle = '#000000';
          ctx.fillRect(x, y, 34, 24);
          ctx.fillStyle = '#ffffff';
          ctx.font = 'bold 16px sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText(String(n), x + 17, y + 18);
        }
        shown.push(n);
        page.cleanup?.();
      }
      const blob = await sheet.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
      images.push(`data:image/jpeg;base64,${toDataUrlBase64(new Uint8Array(await blob.arrayBuffer()))}`);
    }
    return { images, shown, pageCount: doc.numPages };
  } finally {
    void doc.destroy?.();
  }
}
