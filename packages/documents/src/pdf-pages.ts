/** PDF-Seiten zusammenführen, auswählen, umsortieren, drehen, aufteilen, nummerieren und stempeln (pdf-lib). */
import type { PdfAssembleResult, PdfAssembleSpec } from '@bh/agent-core';
import { degrees, PDFDocument, PDFName, PDFSignature, rgb, StandardFonts, type PDFFont, type PDFPage } from 'pdf-lib';
import { pdfTextCleaner } from './create-pdf.js';
import { isPdfMagic } from './detect.js';
import { loadPdf } from './forms.js';
import { imageSize } from './office.js';
import { errMsg } from './util.js';

const A4: [number, number] = [595.28, 841.89];
const IMAGE_MARGIN = 20;

/** "1-3,5,8-" → [1,2,3,5,8,…]; die Reihenfolge bleibt, "5-3" läuft rückwärts */
export function parsePageList(spec: string | undefined, count: number, what = 'Seite'): number[] {
  if (!spec?.trim()) return Array.from({ length: count }, (_, i) => i + 1);
  const out: number[] = [];
  for (const part of spec.split(/[,;]/)) {
    if (!part.trim()) continue;
    const m = /^\s*(\d*)\s*([-–])?\s*(\d*)\s*$/.exec(part);
    if (!m || (!m[1] && !m[3])) throw new Error(`„${part.trim()}“ ist keine gültige Angabe. Beispiel: "1-3,5,8-" (8- heißt: ab 8 bis zum Ende).`);
    const from = m[1] ? Number(m[1]) : 1;
    const to = m[2] ? (m[3] ? Number(m[3]) : count) : from;
    for (const n of [from, to]) if (n < 1 || n > count) throw new Error(`${what} ${n} gibt es nicht (vorhanden: 1 bis ${count}).`);
    const step = from <= to ? 1 : -1;
    for (let n = from; n !== to + step; n += step) out.push(n);
  }
  if (!out.length) throw new Error('Es wurde nichts ausgewählt.');
  return out;
}

/** EXIF-Ausrichtung eines JPEG (1 = normal); Handyfotos liegen oft gedreht in der Datei */
export function jpegOrientation(b: Uint8Array): number {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let i = 2;
  while (i + 4 < b.length && b[i] === 0xff) {
    const marker = b[i + 1]!;
    if (marker === 0xda) break;
    const len = dv.getUint16(i + 2);
    const t = i + 10; // Beginn des TIFF-Blocks
    if (marker === 0xe1 && t + 8 < b.length && dv.getUint32(i + 4) === 0x45786966) {
      const le = dv.getUint16(t) === 0x4949;
      const ifd = t + dv.getUint32(t + 4, le);
      if (ifd + 2 > b.length) return 1;
      const n = dv.getUint16(ifd, le);
      for (let k = 0; k < n && ifd + 14 + k * 12 <= b.length; k++) {
        const e = ifd + 2 + k * 12;
        if (dv.getUint16(e, le) === 0x0112) return dv.getUint16(e + 8, le);
      }
      return 1;
    }
    i += 2 + len;
  }
  return 1;
}

async function addImagePage(out: PDFDocument, bytes: Uint8Array, name: string): Promise<PDFPage> {
  const type = imageSize(bytes)?.type;
  if (type !== 'JPEG' && type !== 'PNG') throw new Error(`„${name}“ ist weder PDF noch JPG oder PNG. Andere Bildformate vorher mit Python umwandeln.`);
  const img = type === 'JPEG' ? await out.embedJpg(bytes) : await out.embedPng(bytes);
  const [w, h] = img.width > img.height ? [A4[1], A4[0]] : A4;
  const page = out.addPage([w, h]);
  const scale = Math.min((w - 2 * IMAGE_MARGIN) / img.width, (h - 2 * IMAGE_MARGIN) / img.height, 1);
  page.drawImage(img, { x: (w - img.width * scale) / 2, y: (h - img.height * scale) / 2, width: img.width * scale, height: img.height * scale });
  const turn = type === 'JPEG' ? ({ 3: 180, 6: 90, 8: 270 } as Record<number, number>)[jpegOrientation(bytes)] : undefined;
  if (turn) page.setRotation(degrees(turn));
  return page;
}

/** Sichtbare Größe und Umrechnung: gedrehte Seiten haben ein gedrehtes Koordinatensystem */
export function visual(page: PDFPage) {
  const box = page.getCropBox();
  const angle = ((page.getRotation().angle % 360) + 360) % 360;
  const swap = angle === 90 || angle === 270;
  const map = (x: number, y: number): { x: number; y: number } => {
    const p = angle === 90 ? [box.width - y, x] : angle === 180 ? [box.width - x, box.height - y] : angle === 270 ? [y, box.height - x] : [x, y];
    return { x: box.x + p[0]!, y: box.y + p[1]! };
  };
  return { width: swap ? box.height : box.width, height: swap ? box.width : box.height, angle, map };
}

function drawPageNumber(page: PDFPage, font: PDFFont, text: string): void {
  const v = visual(page);
  const size = 9;
  page.drawText(text, { ...v.map((v.width - font.widthOfTextAtSize(text, size)) / 2, 18), size, font, color: rgb(0.25, 0.25, 0.25), rotate: degrees(v.angle) });
}

function drawStamp(page: PDFPage, font: PDFFont, text: string): void {
  const v = visual(page);
  const tilt = Math.atan2(v.height, v.width);
  const size = Math.min(110, (Math.hypot(v.width, v.height) * 0.7) / font.widthOfTextAtSize(text, 1));
  const w = font.widthOfTextAtSize(text, size);
  const h = size * 0.7;
  // Mittelpunkt des Schriftzugs auf die Seitenmitte legen
  const x = v.width / 2 - (w / 2) * Math.cos(tilt) + (h / 2) * Math.sin(tilt);
  const y = v.height / 2 - (w / 2) * Math.sin(tilt) - (h / 2) * Math.cos(tilt);
  page.drawText(text, { ...v.map(x, y), size, font, color: rgb(0.5, 0.5, 0.5), opacity: 0.3, rotate: degrees(v.angle + (tilt * 180) / Math.PI) });
}

/** Öffnet eine Quelle; Formularfelder werden fest übernommen, weil sie beim Kopieren sonst ihre Funktion verlieren. */
async function openSource(bytes: Uint8Array, name: string, warnings: Set<string>): Promise<PDFDocument> {
  let doc: PDFDocument;
  try {
    doc = await loadPdf(bytes);
  } catch (e) {
    throw new Error(`„${name}“: ${errMsg(e)}`);
  }
  if (doc.catalog.has(PDFName.of('Outlines'))) warnings.add(`${name}: Lesezeichen werden nicht übernommen.`);
  if (!doc.catalog.has(PDFName.of('AcroForm'))) return doc;
  const fields = doc.getForm().getFields();
  if (fields.some((f) => f instanceof PDFSignature)) warnings.add(`${name}: Enthält Signaturfelder. Digitale Signaturen sind im Ergebnis nicht mehr gültig.`);
  if (!fields.length) return doc;
  try {
    doc.getForm().flatten();
    warnings.add(`${name}: Formularfelder sind im Ergebnis fester Text und nicht mehr ausfüllbar.`);
    return doc;
  } catch {
    warnings.add(`${name}: Formularfelder ließen sich nicht fest übernehmen. Prüfe, ob alle Einträge sichtbar sind.`);
    return loadPdf(bytes);
  }
}

export async function assemblePdf(spec: PdfAssembleSpec): Promise<PdfAssembleResult> {
  if (!spec.sources.length) throw new Error('Es fehlen Quelldateien.');
  const warnings = new Set<string>();
  const out = await PDFDocument.create();
  out.setProducer('Browser Harness');
  out.setCreator('Browser Harness');

  for (const s of spec.sources) {
    const turn = s.rotate ?? 0;
    if (turn % 90 !== 0) throw new Error(`„${s.name}“: Drehen geht nur um 90, 180 oder 270 Grad.`);
    let pages: PDFPage[];
    if (isPdfMagic(s.bytes)) {
      const doc = await openSource(s.bytes, s.name, warnings);
      let list: number[];
      try {
        list = parsePageList(s.pages, doc.getPageCount());
      } catch (e) {
        throw new Error(`„${s.name}“: ${errMsg(e)}`);
      }
      // Einzeln einfügen: Dieselbe Seite darf mehrfach vorkommen
      pages = (await out.copyPages(doc, list.map((n) => n - 1))).map((p) => out.addPage(p));
    } else pages = [await addImagePage(out, s.bytes, s.name)];
    if (turn) for (const p of pages) p.setRotation(degrees((((p.getRotation().angle + turn) % 360) + 360) % 360));
  }

  const total = out.getPageCount();
  if (spec.stamp?.trim()) {
    const font = await out.embedFont(StandardFonts.HelveticaBold);
    const text = pdfTextCleaner(font)(spec.stamp.trim());
    for (const p of out.getPages()) drawStamp(p, font, text);
  }
  if (spec.pageNumbers) {
    const font = await out.embedFont(StandardFonts.Helvetica);
    out.getPages().forEach((p, i) => drawPageNumber(p, font, `Seite ${i + 1} von ${total}`));
  }

  const every = spec.splitEvery;
  if (!every) return { files: [{ bytes: await out.save(), pages: total }], warnings: [...warnings] };
  if (!Number.isInteger(every) || every < 1) throw new Error('split_every muss eine ganze Zahl ab 1 sein.');
  const whole = await PDFDocument.load(await out.save());
  const files: PdfAssembleResult['files'] = [];
  for (let i = 0; i < total; i += every) {
    const part = await PDFDocument.create();
    const idx = Array.from({ length: Math.min(every, total - i) }, (_, k) => i + k);
    for (const p of await part.copyPages(whole, idx)) part.addPage(p);
    files.push({ bytes: await part.save(), pages: idx.length });
  }
  return { files, warnings: [...warnings] };
}
