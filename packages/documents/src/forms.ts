import type { PdfFormField } from '@bh/agent-core';
import {
  PDFCheckBox, PDFDropdown, PDFButton, PDFDocument, PDFOptionList, PDFRadioGroup, PDFSignature, PDFTextField,
} from 'pdf-lib';

export async function loadPdf(bytes: Uint8Array): Promise<PDFDocument> {
  try {
    return await PDFDocument.load(bytes, { ignoreEncryption: false, updateMetadata: false });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/encrypted/i.test(msg)) throw new Error('Das PDF ist verschlüsselt/passwortgeschützt und kann nicht bearbeitet werden.');
    throw new Error(`PDF konnte nicht geladen werden: ${msg}`);
  }
}

export async function listPdfFormFields(bytes: Uint8Array): Promise<PdfFormField[]> {
  const doc = await loadPdf(bytes);
  const out: PdfFormField[] = [];
  for (const f of doc.getForm().getFields()) {
    const name = f.getName();
    if (f instanceof PDFTextField) out.push({ name, type: 'text', value: f.getText() ?? '' });
    else if (f instanceof PDFCheckBox) out.push({ name, type: 'checkbox', value: f.isChecked() });
    else if (f instanceof PDFRadioGroup) out.push({ name, type: 'radio', value: f.getSelected() ?? '', options: f.getOptions() });
    else if (f instanceof PDFDropdown) out.push({ name, type: 'dropdown', value: f.getSelected()[0] ?? '', options: f.getOptions() });
    else if (f instanceof PDFOptionList) out.push({ name, type: 'dropdown', value: f.getSelected()[0] ?? '', options: f.getOptions() });
    else if (f instanceof PDFButton) out.push({ name, type: 'button' });
    else if (f instanceof PDFSignature) out.push({ name, type: 'signature' });
    else out.push({ name, type: 'unknown' });
  }
  return out;
}

export async function fillPdfForm(bytes: Uint8Array, values: Record<string, string | boolean>, flatten = false): Promise<Uint8Array> {
  const doc = await loadPdf(bytes);
  const form = doc.getForm();
  const fields = new Map(form.getFields().map((f) => [f.getName(), f]));
  const problems: string[] = [];
  for (const [name, value] of Object.entries(values)) {
    const f = fields.get(name);
    if (!f) {
      problems.push(`Feld „${name}“ existiert nicht. Vorhandene Felder: ${[...fields.keys()].join(', ') || '(keine)'}`);
      continue;
    }
    try {
      if (f instanceof PDFTextField) f.setText(String(value));
      else if (f instanceof PDFCheckBox) {
        const on = typeof value === 'boolean' ? value : /^(true|ja|yes|1|x|an|ein)$/i.test(String(value).trim());
        if (on) f.check();
        else f.uncheck();
      } else if (f instanceof PDFRadioGroup) f.select(String(value));
      else if (f instanceof PDFDropdown) f.select(String(value));
      else if (f instanceof PDFOptionList) f.select(String(value));
      else problems.push(`Feld „${name}“ (Schaltfläche/Signatur) kann nicht gefüllt werden.`);
    } catch (e) {
      const opts = f instanceof PDFRadioGroup || f instanceof PDFDropdown || f instanceof PDFOptionList ? ` Erlaubte Werte: ${f.getOptions().join(', ')}.` : '';
      problems.push(`Feld „${name}“: ${e instanceof Error ? e.message : String(e)}.${opts}`);
    }
  }
  if (problems.length) throw new Error(`Formular konnte nicht vollständig gefüllt werden:\n- ${problems.join('\n- ')}`);
  try {
    form.updateFieldAppearances();
  } catch {
    /* Standardschrift reicht; Fehler bei Sonderzeichen nicht fatal */
  }
  if (flatten) form.flatten();
  return doc.save();
}
