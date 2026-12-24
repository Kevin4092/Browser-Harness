/**
 * Datei für eine Wissenssammlung vollständig lesen (Worker). Anders als beim Anhängen wird nichts gekürzt, und Seiten ohne
 * Text gehen einzeln durch die Texterkennung. Fehler tragen einen Text für den Nutzer (Du-Form).
 */
import { KNOWLEDGE_FILE_LIMITS as LIMITS, type ReadDocument } from '../../state/features/knowledge-files';
import { decodeText, imageMime, looksBinary, toBase64, type UploadDeps } from './upload';

export interface ReadOptions {
  signal?: AbortSignal;
  /** Fortschritt der Texterkennung */
  onPage?: (done: number, total: number) => void;
}

const MB = 1024 * 1024;
const NO_OCR = 'auf diesem Server ist keine Texterkennung eingerichtet';

/** „3, 5–8 und 12“ */
export function pageList(pages: number[]): string {
  const runs: [number, number][] = [];
  for (const p of pages) {
    const last = runs[runs.length - 1];
    if (last && last[1] === p - 1) last[1] = p;
    else runs.push([p, p]);
  }
  const shown = runs.slice(0, 6).map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`));
  return runs.length > 6 ? `${shown.join(', ')} …` : shown.length > 1 ? `${shown.slice(0, -1).join(', ')} und ${shown.at(-1)}` : shown.join('');
}

export async function readKnowledgeFile(deps: UploadDeps, arg: { name: string; data: ArrayBuffer }, opts: ReadOptions = {}): Promise<ReadDocument> {
  const { name } = arg;
  const bytes = new Uint8Array(arg.data);
  if (!bytes.length) throw new Error('Die Datei ist leer.');
  if (bytes.length > LIMITS.maxBytes) throw new Error(`Die Datei ist zu groß (höchstens ${LIMITS.maxBytes / MB} MB).`);
  const docs = deps.documents;
  const head = bytes.subarray(0, 4096);
  const kind = docs ? docs.detect(name, head) : looksBinary(bytes) ? 'binary' : 'text';

  const checked = (doc: ReadDocument): ReadDocument => {
    const chars = doc.sections.reduce((n, s) => n + s.text.length, 0);
    if (!doc.sections.some((s) => s.text.trim())) throw new Error('In der Datei steht kein Text.');
    if (chars > LIMITS.maxChars) throw new Error('Die Datei enthält zu viel Text. Teile sie auf und lade die Teile einzeln hoch.');
    return doc;
  };

  if (kind === 'text') {
    if (/\.rtf$/i.test(name)) throw new Error('RTF kann ich nicht lesen. Speichere die Datei als Word-Dokument.');
    // Der Dokumentdienst macht aus HTML lesbaren Text
    const text = (docs ? (await docs.extract(bytes, name)).text : decodeText(bytes)).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    const csv = /\.(csv|tsv)$/i.test(name) ? text.slice(0, text.indexOf('\n')) : '';
    return checked({ kind, sections: [{ text }], notes: [], ...(csv ? { head: csv } : {}), ...(/\.(csv|tsv|json|jsonl|xml|log)$/i.test(name) ? { verbatim: true } : {}) });
  }

  if (kind === 'image') {
    if (!deps.ocr) throw new Error(`Das ist ein Bild, und ${NO_OCR}.`);
    const { text } = await deps.ocr(toBase64(bytes), imageMime(name, head), opts.signal);
    if (!text.trim()) throw new Error('Auf dem Bild ist kein Text zu erkennen.');
    return checked({ kind, sections: [{ text }], notes: [] });
  }

  if (!docs || kind === 'binary') throw new Error('Dieses Dateiformat kann ich nicht lesen.');

  const doc = await docs.extract(bytes, name, { maxRows: LIMITS.maxRows });
  opts.signal?.throwIfAborted();
  const notes: string[] = [];
  if (kind === 'xlsx' && /^… weitere \d+ Zeilen/m.test(doc.text)) notes.push(`Je Tabellenblatt sind nur die ersten ${LIMITS.maxRows.toLocaleString('de-DE')} Zeilen dabei.`);
  if (kind === 'legacy-office') notes.push('Altes Office-Format, der Text ist nur grob gelesen.');
  if (!doc.pages) return checked({ kind, sections: [{ text: doc.text }], notes });

  const sections = doc.pages.map((p) => ({ ...p }));
  const missing = kind === 'pdf' ? (doc.pagesWithoutText ?? []) : [];
  if (missing.length) {
    const open = await recognize(deps, bytes, sections, missing, opts);
    if (open.length) notes.push(open.length === 1 ? `Seite ${open[0]} ist ohne Text.` : `Ohne Text: Seite ${pageList(open)}.`);
  }
  return checked({ kind, unit: kind === 'pdf' ? 'Seite' : 'Folie', sections, notes });
}

/** Texterkennung für die genannten Seiten; trägt den Text in `sections` ein und liefert die Seiten, die leer geblieben sind */
async function recognize(deps: UploadDeps, bytes: Uint8Array, sections: { page: number; text: string }[], missing: number[], opts: ReadOptions): Promise<number[]> {
  const scanned = missing.length === sections.length;
  const render = deps.documents?.renderPdfPages;
  if (!deps.ocr || !render) {
    if (scanned) throw new Error(`Das PDF ist ein Scan, und ${NO_OCR}.`);
    return missing;
  }
  const byPage = new Map(sections.map((s) => [s.page, s]));
  const todo = missing.slice(0, LIMITS.maxOcrPages);
  const open = missing.slice(LIMITS.maxOcrPages);
  let answered = 0;
  let lastError = '';
  for (const [i, page] of todo.entries()) {
    opts.signal?.throwIfAborted();
    opts.onPage?.(i + 1, todo.length);
    try {
      const [image] = await render(bytes, [page], 2);
      const { text } = await deps.ocr(image!.dataUrl.replace(/^data:[^,]+,/, ''), 'image/png', opts.signal);
      answered++;
      const section = byPage.get(page)!;
      if (text.trim().length > section.text.trim().length) section.text = text;
      else if (!section.text.trim()) open.push(page);
    } catch (e) {
      opts.signal?.throwIfAborted();
      lastError = (e as Error).message;
      open.push(page);
    }
    // Dienst nicht erreichbar: nicht hunderte Seiten vergeblich versuchen
    if (!answered && i >= 2) break;
  }
  if (!answered && lastError) {
    if (scanned) throw new Error(`Das PDF ist ein Scan, und die Texterkennung funktioniert gerade nicht: ${lastError}`);
    return missing;
  }
  return open.sort((a, b) => a - b);
}
