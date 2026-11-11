import { PDFDocument, StandardFonts } from 'pdf-lib';

/** Erzeugt ein PDF mit Text (je Seite eine Zeile) und optional Formularfeldern. */
export async function makePdf(pages: string[][], withForm = false): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle('Testdokument');
  pdf.setAuthor('Erika Mustermann');
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  pages.forEach((lines, pi) => {
    const page = pdf.addPage([595, 842]);
    lines.forEach((l, i) => page.drawText(l, { x: 50, y: 780 - i * 20, size: 12, font }));
    if (withForm && pi === 0) {
      const form = pdf.getForm();
      const name = form.createTextField('Name');
      name.addToPage(page, { x: 50, y: 600, width: 200, height: 20 });
      const ok = form.createCheckBox('Zustimmung');
      ok.addToPage(page, { x: 50, y: 560, width: 15, height: 15 });
      const radio = form.createRadioGroup('Anrede');
      radio.addOptionToPage('Frau', page, { x: 50, y: 520, width: 15, height: 15 });
      radio.addOptionToPage('Herr', page, { x: 100, y: 520, width: 15, height: 15 });
      const dd = form.createDropdown('Land');
      dd.addOptions(['Deutschland', 'Österreich', 'Schweiz']);
      dd.addToPage(page, { x: 50, y: 480, width: 150, height: 20 });
    }
  });
  return pdf.save();
}
