import { describe, expect, it } from 'vitest';
import { contrast, DESIGN_CATALOG, DESIGN_NAMES, inkOn, makeDesign } from '../src/design.js';
import { createDocx } from '../src/create-docx.js';
import { createXlsx } from '../src/create-xlsx.js';
import { createDeck } from '../src/deck.js';

describe('Office-Gestaltungen', () => {
  it('alle 10 Gestaltungen haben lesbare Kontraste nach WCAG', () => {
    expect(DESIGN_NAMES.length).toBe(10);
    expect(DESIGN_CATALOG.length).toBe(10);
    for (const name of DESIGN_NAMES) {
      const d = makeDesign({ name });
      expect(d.name).toBe(name);
      expect(contrast(d.text, d.background), `${name} Text`).toBeGreaterThanOrEqual(7);
      expect(contrast(d.accents[0], d.background), `${name} Akzent`).toBeGreaterThanOrEqual(3);
      expect(contrast(inkOn(d.cover), d.cover), `${name} Cover`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('erzeugt Word, Excel und PowerPoint mit den neuen modernen Stilen', async () => {
    for (const name of ['tinte', 'nordisch', 'sand', 'obsidian'] as const) {
      const docx = await createDocx('# Übersicht\n\nKurzer Text.', { title: `Bericht ${name}`, design: { name } });
      expect(docx.length).toBeGreaterThan(2000);
      const xlsx = await createXlsx([{ name: 'Daten', rows: [['Monat', 'Wert'], ['Jan', 120]] }], { name });
      expect(xlsx.length).toBeGreaterThan(1500);
      const pptx = await createDeck({
        slides: [
          { layout: 'title', title: `Stil ${name}` },
          { layout: 'bullets', title: 'Punkte', bullets: ['Erster Punkt', 'Zweiter Punkt'] },
        ],
        design: { name },
      });
      expect(pptx.bytes.length).toBeGreaterThan(3000);
    }
  });
});
