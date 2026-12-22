/**
 * Vorlagen füllen: Word mit {{Platzhaltern}} oder Seriendruckfeldern (MERGEFIELD, «Name») und PDF-Formulare.
 * Wie in edit-office.ts wird direkt das XML geändert, damit Layout und Formatierung erhalten bleiben.
 */
import { fieldKey, type TemplateResult } from '@bh/agent-core';
import JSZip from 'jszip';
import { byTag, childEls, type El, firstChild, paragraphText, parse, segments, serialize, setText, W, WORD_PARTS } from './edit-office.js';
import { fillPdfForm, listPdfFormFields } from './forms.js';

const PLACEHOLDER = /\{\{\s*([^{}]+?)\s*\}\}|«\s*([^«»]+?)\s*»/g;

/** Name eines Seriendruckfelds aus dem Feldcode */
function mergeName(instr: string): string | undefined {
  const m = /^\s*MERGEFIELD\s+(?:"([^"]+)"|(\S+))/i.exec(instr);
  return m?.[1] ?? m?.[2];
}

function textRun(doc: Document, like: El | undefined, text: string): El {
  const r = doc.createElementNS(W, 'w:r') as El;
  const rPr = like && firstChild(like, W, 'rPr');
  if (rPr) r.appendChild(rPr.cloneNode(true));
  const t = doc.createElementNS(W, 'w:t') as El;
  setText(doc, t, text);
  r.appendChild(t);
  return r;
}

/** Wandelt Seriendruckfelder in {{Platzhalter}} um. Verschachtelte Felder (z. B. IF) bleiben unangetastet. */
function unwrapMergeFields(doc: Document): { nested: boolean } {
  let nested = false;
  for (const f of byTag(doc, W, 'fldSimple')) {
    const name = mergeName(f.getAttributeNS(W, 'instr') ?? '');
    if (name) f.parentNode!.replaceChild(textRun(doc, byTag(f, W, 'r')[0], `{{${name}}}`), f);
  }
  for (const p of byTag(doc, W, 'p')) {
    let runs: El[] = [];
    let depth = 0;
    let deep = false;
    let instr = '';
    for (const r of childEls(p).filter((c) => c.namespaceURI === W && c.localName === 'r')) {
      const type = byTag(r, W, 'fldChar')[0]?.getAttributeNS(W, 'fldCharType');
      if (type === 'begin') {
        if (depth++ === 0) {
          runs = [];
          instr = '';
          deep = false;
        } else deep = true;
      }
      if (!depth) continue;
      runs.push(r);
      instr += byTag(r, W, 'instrText').map((t) => t.textContent ?? '').join('');
      if (type !== 'end' || --depth) continue;
      if (deep) {
        nested ||= /MERGEFIELD/i.test(instr);
        continue;
      }
      const name = mergeName(instr);
      if (!name) continue;
      // Formatierung des angezeigten Feldergebnisses übernehmen
      const shown = runs.find((x) => byTag(x, W, 't').length) ?? runs[0];
      p.insertBefore(textRun(doc, shown, `{{${name}}}`), runs[0]!);
      for (const x of runs) p.removeChild(x);
    }
  }
  return { nested };
}

interface Part {
  name: string;
  doc: Document;
}

async function openTemplate(bytes: Uint8Array): Promise<{ zip: JSZip; parts: Part[]; nested: boolean }> {
  const zip = await JSZip.loadAsync(bytes);
  const names = Object.keys(zip.files).filter((n) => WORD_PARTS.test(n));
  if (!names.includes('word/document.xml')) throw new Error('Das ist keine gültige Word-Datei (word/document.xml fehlt).');
  let nested = false;
  const parts: Part[] = [];
  for (const name of names) {
    const doc = parse(await zip.file(name)!.async('string'));
    nested = unwrapMergeFields(doc).nested || nested;
    parts.push({ name, doc });
  }
  return { zip, parts, nested };
}

/** {{…}} muss gefüllt werden; «…» kann auch ein gewöhnliches Zitat sein und zählt nur, wenn es einen Wert gibt. */
export async function docxPlaceholders(bytes: Uint8Array): Promise<string[]> {
  const { parts } = await openTemplate(bytes);
  const out = new Map<string, string>();
  for (const { doc } of parts) {
    for (const p of byTag(doc, W, 'p')) for (const m of paragraphText(p).matchAll(PLACEHOLDER)) out.set(fieldKey(m[1] ?? m[2]!), m[1] ?? m[2]!);
  }
  return [...out.values()];
}

/** Zeilenumbrüche im eingesetzten Text als Word-Umbruch */
function breakLines(doc: Document, p: El): void {
  for (const { t } of segments(p)) {
    const lines = (t.textContent ?? '').split(/\r?\n/);
    if (lines.length < 2) continue;
    const run = t.parentNode!;
    lines.forEach((line, i) => {
      if (i) run.insertBefore(doc.createElementNS(W, 'w:br'), t);
      const part = doc.createElementNS(W, 'w:t') as El;
      setText(doc, part, line);
      run.insertBefore(part, t);
    });
    run.removeChild(t);
  }
}

/** Eine Adresszeile, die nur aus leeren Feldern besteht, entfällt (wie beim Seriendruck in Word). */
function dropIfEmpty(p: El): void {
  if (paragraphText(p).trim()) return;
  if (['drawing', 'pict', 'object', 'br', 'sectPr', 'fldChar'].some((n) => byTag(p, W, n).length)) return;
  let next = p.nextSibling;
  while (next && next.nodeType !== 1) next = next.nextSibling;
  if (next && (next as El).namespaceURI === W && (next as El).localName === 'p') p.parentNode!.removeChild(p);
}

export async function fillDocxTemplate(bytes: Uint8Array, values: Record<string, string>): Promise<TemplateResult> {
  const { zip, parts, nested } = await openTemplate(bytes);
  const byKey = new Map(Object.entries(values).map(([k, v]) => [fieldKey(k), v]));
  const missing = new Set<string>();
  for (const { name, doc } of parts) {
    for (const p of byTag(doc, W, 'p')) {
      const hits = [...paragraphText(p).matchAll(PLACEHOLDER)];
      let filled = false;
      // Von hinten nach vorn: Fundstellen davor bleiben gültig, eingesetzte Werte werden nicht erneut durchsucht
      for (const m of hits.reverse()) {
        const value = byKey.get(fieldKey(m[1] ?? m[2]!));
        if (value === undefined) {
          if (m[1]) missing.add(m[1]);
          continue;
        }
        const [a, b] = [m.index, m.index + m[0].length];
        let first = true;
        for (const s of segments(p)) {
          if (s.start + s.len <= a || s.start >= b) continue;
          const text = s.t.textContent ?? '';
          setText(doc, s.t, text.slice(0, Math.max(a - s.start, 0)) + (first ? value : '') + text.slice(Math.min(b - s.start, s.len)));
          first = false;
        }
        filled = true;
      }
      if (!filled) continue;
      breakLines(doc, p);
      dropIfEmpty(p);
    }
    zip.file(name, serialize(doc));
  }

  // Aus der Dokumentvorlage bzw. dem Seriendruck-Hauptdokument wird ein gewöhnliches Dokument
  const edit = async (file: string, fn: (xml: string) => string) => {
    const xml = await zip.file(file)?.async('string');
    if (xml) zip.file(file, fn(xml));
  };
  await edit('[Content_Types].xml', (x) => x.replace('wordprocessingml.template.main+xml', 'wordprocessingml.document.main+xml'));
  await edit('word/settings.xml', (x) => x.replace(/<w:mailMerge\b[^>]*?(?:\/>|>[\s\S]*?<\/w:mailMerge>)/, ''));
  await edit('word/_rels/settings.xml.rels', (x) => x.replace(/<Relationship\b[^>]*\/mailMerge\w*"[^>]*\/>/g, ''));

  return {
    bytes: await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }),
    missing: [...missing],
    warnings: nested ? ['Die Vorlage enthält Bedingungsfelder (z. B. IF). Diese werden nicht ausgewertet.'] : [],
  };
}

export async function fillPdfTemplate(bytes: Uint8Array, values: Record<string, string>): Promise<TemplateResult> {
  const fields = (await listPdfFormFields(bytes)).filter((f) => f.type !== 'button' && f.type !== 'signature' && f.type !== 'unknown');
  if (!fields.length) throw new Error('Das PDF enthält keine ausfüllbaren Formularfelder.');
  const byKey = new Map(Object.entries(values).map(([k, v]) => [fieldKey(k), v]));
  const fill: Record<string, string> = {};
  const missing: string[] = [];
  for (const f of fields) {
    const v = byKey.get(fieldKey(f.name));
    if (v === undefined) missing.push(f.name);
    // Leere Auswahl bleibt, wie sie ist
    else if (v || f.type === 'text' || f.type === 'checkbox') fill[f.name] = v;
  }
  return { bytes: await fillPdfForm(bytes, fill), missing, warnings: [] };
}
