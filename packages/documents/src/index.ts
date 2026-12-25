/**
 * @bh/documents — DocumentService: Dokumente lesen (PDF, Word, Excel, PowerPoint, ODF, E-Mail, Bilder)
 * und erzeugen (DOCX, PDF, XLSX, PPTX); PDF-Formulare und Vorlagen ausfüllen, PDF-Seiten umstellen, Archive.
 * Läuft im Web Worker (ohne DOM) und in Node.
 */
import type {
  CreateDocumentSpec, DocumentKind, DocumentService, ExtractedDocument, ExtractOptions, PdfFormField,
} from '@bh/agent-core';
import { extname } from '@bh/fs';
import { listZip, pack, unpack } from './archive.js';
import { createDocx } from './create-docx.js';
import { createPdf } from './create-pdf.js';
import { auditXlsx, createXlsx } from './create-xlsx.js';
import { changeDeck, createDeck } from './deck.js';
import { imageSize } from './office.js';
import { changedSlides, checkDeck } from './deck-check.js';
import { editDocx, editXlsx } from './edit-office.js';
import { editPptx } from './edit-pptx.js';
import { readInvoice } from './einvoice.js';
import { viewDocx } from './view-docx.js';
import { viewPptx } from './view-pptx.js';
import { viewXlsx } from './view-xlsx.js';
import { addPdfText } from './pdf-text.js';
import { detectKind, looksBinary } from './detect.js';
import { fillPdfForm, listPdfFormFields } from './forms.js';
import {
  extractDocx, extractEml, extractImage, extractLegacy, extractMsg, extractOdf, extractPlainText, extractPptx,
  extractSpreadsheet,
} from './office.js';
import { extractPdf, renderPdfPages, renderPdfSheet, setPdfWorkerSrc, setPdfjsLoader } from './pdf.js';
import { assemblePdf } from './pdf-pages.js';
import { hasCharts, sheetCopies } from './sheet-copies.js';
import { readTable } from './table.js';
import { docxPlaceholders, fillDocxTemplate, fillPdfTemplate } from './template.js';
import { errMsg } from './util.js';

export { setPdfWorkerSrc, setPdfjsLoader } from './pdf.js';
export { detectKind } from './detect.js';
export { htmlToMarkdown, htmlToText } from './html.js';
export { imageSize } from './office.js';
export { ICON_NAMES } from './icons.js';
export { DESIGN_CATALOG, DESIGN_NAMES, type DesignCatalogEntry } from './design.js';

export interface DocumentServiceOptions {
  /**
   * URL der pdf.js-Worker-Datei (`pdf.worker.mjs`). Im Browser nötig, in Node nicht.
   * Vite: `import url from 'pdfjs-dist/build/pdf.worker.min.mjs?url'`.
   */
  pdfWorkerSrc?: string;
  /** Eigener Lader für pdf.js (z. B. wenn der Bundler pdfjs-dist selbst auflöst). */
  loadPdfjs?: () => Promise<unknown>;
}

export function createDocumentService(options: DocumentServiceOptions = {}): DocumentService {
  if (options.pdfWorkerSrc) setPdfWorkerSrc(options.pdfWorkerSrc);
  if (options.loadPdfjs) setPdfjsLoader(options.loadPdfjs as () => Promise<never>);

  const detect = (path: string, head?: Uint8Array): DocumentKind => detectKind(path, head);

  async function extract(bytes: Uint8Array, path: string, opts: ExtractOptions = {}): Promise<ExtractedDocument> {
    const ext = extname(path);
    const kind = detectKind(path, bytes.subarray(0, 4096));
    try {
      switch (kind) {
        case 'text':
          return extractPlainText(bytes, ext, opts);
        case 'pdf':
          return await extractPdf(bytes, opts);
        case 'docx':
          return await extractDocx(bytes, opts);
        case 'xlsx':
          return extractSpreadsheet(bytes, opts);
        case 'pptx':
          return await extractPptx(bytes, opts);
        case 'odf':
          return await extractOdf(bytes, path, opts);
        case 'email':
          return ext === 'msg' ? extractMsg(bytes, opts) : await extractEml(bytes, opts);
        case 'image':
          return extractImage(bytes);
        case 'legacy-office':
          return extractLegacy(bytes, ext, opts);
        default:
          return {
            kind: 'binary',
            text: '',
            warnings: [`Dateityp „${ext || 'unbekannt'}“ kann nicht als Text gelesen werden${looksBinary(bytes.subarray(0, 4096)) ? ' (Binärdatei)' : ''}.`],
          };
      }
    } catch (e) {
      throw new Error(`„${path}“ konnte nicht gelesen werden: ${errMsg(e)}`);
    }
  }

  async function create(spec: CreateDocumentSpec): Promise<Uint8Array> {
    switch (spec.format) {
      case 'docx':
        return createDocx(spec.markdown, { title: spec.title, subtitle: spec.subtitle, letter: spec.letter, signatures: spec.signatures, design: spec.design, template: spec.template, images: spec.images });
      case 'pdf':
        return createPdf(spec.markdown, spec.title);
      case 'xlsx':
        return createXlsx(spec.sheets, spec.design);
      case 'pptx':
        return (await createDeck(spec)).bytes;
      default:
        throw new Error(`Unbekanntes Dokumentformat: ${(spec as { format: string }).format}`);
    }
  }

  return {
    detect,
    extract,
    renderPdfPages: (bytes, pages, scale) => renderPdfPages(bytes, pages, scale),
    renderPdfSheet,
    create,
    createDeck,
    auditXlsx,
    changeDeck,
    checkDeck,
    sheetCopies,
    hasCharts,
    imageSize,
    changedSlides,
    listPdfFormFields: (bytes: Uint8Array): Promise<PdfFormField[]> => listPdfFormFields(bytes),
    fillPdfForm: (bytes, values, flatten) => fillPdfForm(bytes, values, flatten),
    editOffice: (bytes, kind, spec) => (kind === 'docx' ? editDocx(bytes, spec) : kind === 'pptx' ? editPptx(bytes, spec) : editXlsx(bytes, spec)),
    assemblePdf,
    addPdfText,
    viewOffice: (bytes, kind, before) => (kind === 'docx' ? viewDocx(bytes, before) : kind === 'pptx' ? viewPptx(bytes, before) : viewXlsx(bytes, before)),
    readInvoice: (bytes, path) => readInvoice(bytes, path, async () => (await extractPdf(bytes)).text),
    readTable: async (bytes, path, sheet) => readTable(bytes, path, sheet),
    listPlaceholders: async (bytes, kind) => (kind === 'docx' ? docxPlaceholders(bytes) : (await listPdfFormFields(bytes)).map((f) => f.name)),
    fillTemplate: (bytes, kind, values) => (kind === 'docx' ? fillDocxTemplate(bytes, values) : fillPdfTemplate(bytes, values)),
    listArchive: listZip,
    unpack,
    pack,
  };
}
