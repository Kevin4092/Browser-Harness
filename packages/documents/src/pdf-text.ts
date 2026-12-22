/** Unsichtbare Textebene für gescannte PDFs (pdf-lib). */
import { degrees, PDFSignature, popGraphicsState, pushGraphicsState, setTextRenderingMode, StandardFonts, TextRenderingMode } from 'pdf-lib';
import { pdfTextCleaner } from './create-pdf.js';
import { loadPdf } from './forms.js';
import { visual } from './pdf-pages.js';

const MARGIN = 30;

/** Zeichen, mit denen Bildmodelle erkannten Text gern auszeichnen */
const unmark = (l: string) => l.replace(/^\s*#{1,6}\s+/, '').replace(/\*\*|^\s*```\w*\s*$/g, '').replace(/^\s*\|?[\s:|-]+\|\s*$/, '').trim();

/**
 * Die Texterkennung liefert nur Text ohne Koordinaten. Die Zeilen werden deshalb gleichmäßig über die Seite
 * verteilt: Suchen und Kopieren funktioniert, die Markierung liegt nur ungefähr an der richtigen Stelle.
 */
export async function addPdfText(bytes: Uint8Array, pages: { page: number; text: string }[]): Promise<{ bytes: Uint8Array; warnings: string[] }> {
  const doc = await loadPdf(bytes);
  const signed = doc.getForm().getFields().some((f) => f instanceof PDFSignature);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const clean = pdfTextCleaner(font);
  for (const { page: n, text } of pages) {
    const page = doc.getPage(n - 1);
    const lines = text.split(/\r?\n/).map((l) => clean(unmark(l))).filter((l) => l.trim());
    if (!lines.length) continue;
    const v = visual(page);
    const step = (v.height - 2 * MARGIN) / lines.length;
    page.pushOperators(pushGraphicsState(), setTextRenderingMode(TextRenderingMode.Invisible));
    lines.forEach((line, i) => {
      const width = font.widthOfTextAtSize(line, 1) || 1;
      const size = Math.max(1, Math.min(11, step * 0.9, (v.width - 2 * MARGIN) / width));
      page.drawText(line, { ...v.map(MARGIN, v.height - MARGIN - step * i - size), size, font, rotate: degrees(v.angle) });
    });
    page.pushOperators(popGraphicsState());
  }
  return { bytes: await doc.save(), warnings: signed ? ['Das PDF war digital signiert. In der neuen Datei ist die Signatur nicht mehr gültig.'] : [] };
}
