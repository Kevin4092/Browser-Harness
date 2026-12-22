/** Excel-Datei je sichtbarem Blatt einmal, mit diesem Blatt im Vordergrund: Der Editor wandelt immer nur das aktive Blatt in PDF um. */
import JSZip from 'jszip';

export async function sheetCopies(bytes: Uint8Array, max = 100): Promise<Uint8Array[]> {
  const file = 'xl/workbook.xml';
  const zip = await JSZip.loadAsync(bytes).catch(() => undefined);
  const book = await zip?.file(file)?.async('string');
  // Andere Aufteilung oder verschlüsselt: unverändert weitergeben, der Editor meldet sich dann selbst
  if (!zip || !book) return [bytes];
  const shown = [...book.matchAll(/<(?:\w+:)?sheet\s[^>]*>/g)].flatMap((m, i) => (/\sstate="(hidden|veryHidden)"/.test(m[0]) ? [] : [i]));
  if (shown.length < 2) return [bytes];
  const sheets = zip.file(/^xl\/(work|chart)sheets\/[^/]+\.xml$/);
  for (const s of sheets) {
    const xml = await s.async('string');
    if (xml.includes('tabSelected=')) zip.file(s.name, xml.replace(/\stabSelected="[^"]*"/g, ''));
  }
  const out: Uint8Array[] = [];
  for (const i of shown.slice(0, max)) {
    const view = /<((?:\w+:)?)workbookView\b([^>]*?)(\/?)>/;
    const next = view.test(book)
      ? book.replace(view, (_, p: string, attrs: string, end: string) => `<${p}workbookView${attrs.replace(/\s(activeTab|firstSheet)="[^"]*"/g, '')} activeTab="${i}"${end}>`)
      : book.replace(/<((?:\w+:)?)sheets>/, (all, p: string) => `<${p}bookViews><${p}workbookView activeTab="${i}"/></${p}bookViews>${all}`);
    zip.file(file, next);
    out.push(await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }));
  }
  return out;
}

export async function hasCharts(bytes: Uint8Array): Promise<boolean> {
  return (await JSZip.loadAsync(bytes)).file(/^(ppt|word|xl)\/charts\/chart[^/]*\.xml$/).length > 0;
}
