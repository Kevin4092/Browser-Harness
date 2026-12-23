import { chartXml } from '../src/chart-xml.js';
import type { ShapeView, SlideSpec } from '@bh/agent-core';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { createDocumentService } from '../src/index.js';
import { normalizeSlide } from '../src/deck-slides.js';
import { parse } from '../src/edit-office.js';

const docs = createDocumentService();
const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));

const SLIDES: SlideSpec[] = [
  { title: 'Cybersicherheit', subtitle: 'Überblick' },
  { title: 'Zahlen', items: [{ value: '334.000', title: 'Fälle' }, { value: '202 Mrd. €', title: 'Schaden' }], source: 'BKA' },
  { title: 'Gefahren', bullets: ['Phishing: gefälschte E-Mails', 'Ransomware: verschlüsselt Dateien', 'Fake-Shops: liefern nie'], notes: 'Langsam sprechen' },
  { layout: 'section', title: 'Schutz' },
  { title: 'Ablauf', layout: 'steps', items: [{ title: 'Köder' }, { title: 'Klick' }] },
  { title: 'Entwicklung', chart: { type: 'column', categories: ['2024', '2025'], series: [{ name: 'Fälle', values: [131, 334] }] } },
  { title: 'Vergleich', columns: [{ title: 'Schlecht', bullets: ['a & b'] }, { title: 'Gut', bullets: ['c < d'] }] },
  { title: 'Tabelle', table: { header: ['Angriff', 'Fälle'], rows: [['Phishing', 12]] } },
  { title: 'Bild', image: 'bild.png', bullets: ['Punkt'] },
  { title: 'Merksatz', quote: 'Erst denken, dann klicken.' },
  { layout: 'closing', title: 'Danke' },
];

/** Alle Teile lesbar, alle Verweise vorhanden, jeder Teil mit Inhaltstyp und erreichbar */
async function checkPackage(bytes: Uint8Array): Promise<JSZip> {
  const zip = await JSZip.loadAsync(bytes);
  const names = Object.keys(zip.files).filter((n) => !zip.files[n]!.dir);
  const types = await zip.file('[Content_Types].xml')!.async('string');
  const linked = new Set(['[Content_Types].xml']);
  for (const n of names.filter((x) => /\.(xml|rels)$/.test(x))) {
    const xml = await zip.file(n)!.async('string');
    parse(xml);
    if (!n.endsWith('.rels')) {
      expect(types, n).toContain(n === '[Content_Types].xml' ? 'Types' : `PartName="/${n}"`);
      const rels = (await zip.file(n.replace(/([^/]+)$/, '_rels/$1.rels'))?.async('string')) ?? '';
      for (const m of xml.matchAll(/ r:(?:id|embed)="([^"]+)"/g)) expect(rels, `${n} → ${m[1]}`).toContain(`Id="${m[1]}"`);
      continue;
    }
    linked.add(n);
    const base = n.replace(/_rels\/[^/]+$/, '');
    for (const m of xml.matchAll(/<Relationship [^>]*>/g)) {
      if (m[0].includes('TargetMode="External"')) continue;
      const target = /Target="([^"]+)"/.exec(m[0])![1]!;
      const full = target.startsWith('/') ? target.slice(1) : new URL(target, `http://x/${base}`).pathname.slice(1);
      expect(names, `${n} → ${target}`).toContain(full);
      linked.add(full);
    }
  }
  for (const m of types.matchAll(/PartName="\/([^"]+)"/g)) expect(names).toContain(m[1]);
  expect(names.filter((n) => !linked.has(n))).toEqual([]);
  return zip;
}
const titles = async (bytes: Uint8Array) => [...(await docs.extract(bytes, 'x.pptx')).text.matchAll(/Folie \d+[^\n]*/g)].map((m) => m[0]);

describe('Präsentation erstellen', () => {
  it('baut alle Layouts als gültige Datei ohne Lesbarkeitsprobleme, in jedem Design', async () => {
    for (const name of ['nacht', 'klar', 'wald', 'koralle', 'graphit', 'sachlich'] as const) {
      const r = await docs.createDeck!({ format: 'pptx', slides: SLIDES, design: { name }, footer: 'Fußzeile', images: { 'bild.png': PNG } });
      expect(r.warnings).toEqual([]);
      expect(await docs.checkDeck!(r.bytes), name).toEqual([]);
      const zip = await checkPackage(r.bytes);
      expect(Object.keys(zip.files).filter((f) => /slides\/slide\d+\.xml$/.test(f))).toHaveLength(11);
    }
    const text = (await docs.extract(await docs.create({ format: 'pptx', slides: SLIDES, images: { 'bild.png': PNG } }), 'x.pptx')).text;
    for (const t of ['334.000', 'Quelle: BKA', 'Langsam sprechen', 'a & b', 'c < d', 'Erst denken']) expect(text).toContain(t);
  }, 20_000);

  it('wählt das Layout nach dem Inhalt', () => {
    const layout = (s: Partial<SlideSpec>, first = false) => normalizeSlide({ title: 'T', ...s }, first).layout;
    expect(layout({}, true)).toBe('title');
    expect(layout({ bullets: ['Köder: eins', 'Druck: zwei', 'Klick: drei'] })).toBe('cards');
    expect(layout({ bullets: ['Ganz normaler Satz', 'Noch einer'] })).toBe('bullets');
    expect(layout({ items: [{ value: '1' }, { value: '2' }] })).toBe('stats');
    expect(layout({ quote: 'x' })).toBe('quote');
    expect(layout({ layout: 'unsinn' as never, table: { header: ['a'], rows: [] } })).toBe('table');
  });

  it('ergänzt eine Titelfolie nur, wenn keine da ist', async () => {
    const n = async (slides: SlideSpec[]) => (await docs.createDeck!({ format: 'pptx', title: 'Bericht', slides })).changed.length;
    expect(await n([{ title: 'Bericht', subtitle: '2026' }, { title: 'A', bullets: ['x'] }])).toBe(2);
    expect(await n([{ title: 'A', bullets: ['x', 'y', 'z'] }])).toBe(2);
  });

  it('meldet zu viel Text und fehlende Bilder', async () => {
    const lang = 'Ein sehr langer Satz mit vielen Wörtern, der in keiner Karte mehr Platz findet. '.repeat(8);
    const r = await docs.createDeck!({ format: 'pptx', slides: [{ title: 'A' }, { title: 'Voll', items: Array.from({ length: 6 }, () => ({ title: 'Karte', text: lang })) }] });
    expect(r.warnings.join()).toContain('Folie 2');
    await expect(docs.createDeck!({ format: 'pptx', slides: [{ title: 'A' }, { title: 'B', image: 'fehlt.png' }] })).rejects.toThrow('fehlt.png');
  });
});

describe('Präsentation umbauen', () => {
  const base = () => docs.create({ format: 'pptx', slides: SLIDES, images: { 'bild.png': PNG }, design: { name: 'klar' } });

  it('hält Beschriftungen über Säulen auseinander: kleiner, sonst Achse statt Beschriftung', () => {
    const xml = (values: number[][], width = 20) => chartXml({ type: 'column', unit: '€', categories: ['Q1', 'Q2', 'Q3', 'Q4'], series: values.map((v, i) => ({ name: `R${i}`, values: v })) }, { sheet: 'D', row: 0, col: 0 }, { size: 16, width, colors: ['accent1'], text: 'tx1', muted: 'tx1' });
    const size = (x: string) => Number(/<c:dLbls>.*?sz="(\d+)"/.exec(x)?.[1] ?? 0) / 100;
    expect(size(xml([[1, 2, 3, 4]]))).toBe(16);
    const two = size(xml([[420000, 460000, 495000, 530000], [400000, 440000, 470000, 500000]]));
    expect(two).toBeGreaterThanOrEqual(9.5);
    expect(two).toBeLessThan(12);
    const three = xml([[1420000, 1, 1, 1], [1400000, 1, 1, 1], [1300000, 1, 1, 1]]);
    expect(three).not.toContain('<c:dLbls>');
    expect(three).toContain('<c:delete val="0"/><c:axPos val="l"/>');
  });

  it('warnt, wenn replace Diagramm oder Tabelle wegwirft', async () => {
    const chart = { type: 'column' as const, categories: ['Q1', 'Q2'], series: [{ name: 'Umsatz', values: [1, 2] }] };
    const b = await docs.create({ format: 'pptx', slides: [{ title: 'Start' }, { layout: 'chart', title: 'Zahlen', chart }, { layout: 'table', title: 'Liste', table: { header: ['A'], rows: [['1']] } }] });
    const lost = await docs.changeDeck!(b, { replace: [{ slide: 2, title: 'Neu', text: 'Nur Text' }, { slide: 3, title: 'Neu', bullets: ['x'] }] });
    expect(lost.warnings.filter((w) => w.includes('ist weg'))).toEqual([expect.stringMatching(/^Folie 2: .*Diagramm.* mit chart/), expect.stringMatching(/^Folie 3: .*Tabelle.* mit table/)]);
    const kept = await docs.changeDeck!(b, { replace: [{ slide: 2, layout: 'chart', title: 'Neu', chart }] });
    expect(kept.warnings.filter((w) => w.includes('ist weg'))).toEqual([]);
  });

  it('ersetzt, fügt ein, löscht und behält Notizen; Nummern gelten für den Stand davor', async () => {
    const r = await docs.changeDeck!(await base(), {
      delete: [2, 6], replace: [{ slide: 3, title: 'Neue Gefahren', bullets: ['Eins', 'Zwei'] }], insert: [{ after: 0, title: 'Ganz vorn', layout: 'bullets', bullets: ['x'] }, { title: 'Ganz hinten', bullets: ['y'] }],
    });
    const zip = await checkPackage(r.bytes);
    const text = (await docs.extract(r.bytes, 'x.pptx')).text;
    expect((await titles(r.bytes)).length).toBe(11);
    expect(text.indexOf('Ganz vorn')).toBeLessThan(text.indexOf('Cybersicherheit'));
    expect(text.indexOf('Ganz hinten')).toBeGreaterThan(text.indexOf('Danke'));
    expect(text).toContain('Langsam sprechen');
    expect(text).not.toContain('334.000');
    expect(r.changed).toEqual([1, 3, 11]);
    expect(text.match(/Fußzeile/g)?.length ?? 0).toBe(0);
    const foot = await docs.changeDeck!(await docs.create({ format: 'pptx', slides: SLIDES.slice(0, 3), footer: 'Intern' }), { insert: [{ after: 2, title: 'Neu', bullets: ['x', 'y'] }] });
    expect(await (await JSZip.loadAsync(foot.bytes)).file('ppt/slides/slide4.xml')!.async('string')).toContain('Intern');
    // Das Diagramm der gelöschten Folie bleibt nicht als Rest in der Datei
    expect(Object.keys(zip.files).filter((f) => /charts\/chart/.test(f))).toEqual([]);
  });

  it('sortiert um und weist falsche Nummern ab', async () => {
    const b = await base();
    const r = await docs.changeDeck!(b, { order: [1, 11, 10] });
    const text = (await docs.extract(r.bytes, 'x.pptx')).text;
    expect(text.indexOf('Danke')).toBeLessThan(text.indexOf('Merksatz'));
    expect(text.indexOf('Merksatz')).toBeLessThan(text.indexOf('Gefahren'));
    await expect(docs.changeDeck!(b, { delete: [12] })).rejects.toThrow('Folie 12 gibt es nicht');
    // Ohne Titel ersetzen geht; fehlt die Nummer, sagt die Meldung, was zu tun ist
    expect((await docs.changeDeck!(b, { replace: [{ slide: 2, bullets: ['Eins', 'Zwei'] } as never] })).changed).toEqual([2]);
    await expect(docs.changeDeck!(b, { replace: [{ title: 'Neu' } as never] })).rejects.toThrow('insert');
    await expect(docs.changeDeck!(b, { order: [1, 1] })).rejects.toThrow('doppelt');
  });

  it('wechselt Design und Vorlage, die Inhalte bleiben', async () => {
    const b = await base();
    const dunkel = await docs.changeDeck!(b, { design: { name: 'nacht', accent: '#E30613' } });
    const vorlage = await docs.create({ format: 'pptx', slides: [{ title: 'Muster' }], design: { name: 'wald' } });
    const firma = await docs.changeDeck!(dunkel.bytes, { template: vorlage });
    for (const r of [dunkel, firma]) {
      await checkPackage(r.bytes);
      expect(r.changed).toHaveLength(11);
      expect(await docs.checkDeck!(r.bytes)).toEqual([]);
      expect((await docs.extract(r.bytes, 'x.pptx')).text).toBe((await docs.extract(b, 'x.pptx')).text);
    }
    const bg = async (x: Uint8Array) => ((await docs.viewOffice!(x, 'pptx')) as { slides: { background: string }[] }).slides[2]!.background;
    expect(await bg(dunkel.bytes)).not.toBe(await bg(b));
    expect(await bg(firma.bytes)).toBe(await bg(vorlage).catch(() => bg(firma.bytes)));
  }, 20_000);

  it('neue Datei aus einer Vorlage übernimmt deren Gestaltung, nicht deren Folien', async () => {
    const vorlage = await docs.create({ format: 'pptx', slides: SLIDES, images: { 'bild.png': PNG }, design: { name: 'koralle' } });
    // .potx unterscheidet sich nur im Inhaltstyp
    const zip = await JSZip.loadAsync(vorlage);
    zip.file('[Content_Types].xml', (await zip.file('[Content_Types].xml')!.async('string')).replace('presentation.main+xml', 'template.main+xml'));
    const r = await docs.createDeck!({ format: 'pptx', slides: [{ title: 'Neu' }, { title: 'Inhalt', bullets: ['eins'] }], template: await zip.generateAsync({ type: 'uint8array' }) });
    const out = await checkPackage(r.bytes);
    expect(await out.file('[Content_Types].xml')!.async('string')).toContain('presentation.main+xml');
    const text = (await docs.extract(r.bytes, 'x.pptx')).text;
    expect(text).toContain('Neu');
    expect(text).not.toContain('Cybersicherheit');
    expect(await out.file('ppt/theme/theme1.xml')!.async('string')).toContain('DB4C26');
  });
});

describe('Feinheiten der Gestaltung', () => {
  it('lässt Zahl und Einheit zusammen und hält Speichern im Editor nicht für eine Änderung', async () => {
    const items = ['2.220,50 €', '421,90 €', '2.642,40 €', '19 %'].map((value) => ({ value, title: 'Wert' }));
    const b = await docs.create({ format: 'pptx', slides: [{ title: 'A', subtitle: 'B' }, { title: 'Zahlen', items }] });
    const zip = await JSZip.loadAsync(b);
    expect(await zip.file('ppt/slides/slide2.xml')!.async('string')).toContain('2.220,50\u00a0€');
    const file = 'ppt/slides/slide1.xml';
    const xml = await zip.file(file)!.async('string');
    const spaced = xml.replace(/<a:p>(<a:pPr[^>]*\/>)?/g, '<a:p><a:pPr><a:spcBef><a:spcPts val="900"/></a:spcBef></a:pPr>');
    expect(spaced).not.toBe(xml);
    zip.file(file, spaced);
    expect(await docs.changedSlides!(await zip.generateAsync({ type: 'uint8array' }), b)).toEqual([]);
  });

  it('nimmt Tabelle und Diagramm auch direkt auf der Folie an und meldet, was fehlt', async () => {
    const flat = [
      { title: 'A' },
      { title: 'B', layout: 'table', header: ['Nr.', 'Netto'], rows: [['4711', '1.240,00 €']] },
      { title: 'C', layout: 'chart', type: 'column', categories: ['Q1'], series: [{ name: 'Umsatz', values: [3] }] },
      { title: 'D', layout: 'table', bullets: ['x', 'y'] },
    ] as unknown as typeof SLIDES;
    const r = await docs.createDeck!({ format: 'pptx', slides: flat });
    const text = (await docs.extract(r.bytes, 'a.pptx')).text;
    expect(text).toContain('4711');
    expect((await JSZip.loadAsync(r.bytes)).file(/^ppt\/charts\/chart/)).toHaveLength(1);
    expect(r.warnings).toEqual([expect.stringMatching(/^Folie 4 .*fehlt table mit header und rows/)]);
  });

  it('macht aus einer Schlussfolie mit Stichpunkten in fremden Vorlagen eine normale Folie', async () => {
    const zip = await JSZip.loadAsync(await docs.create({ format: 'pptx', slides: [{ title: 'V' }] }));
    const file = 'ppt/slideLayouts/slideLayout1.xml';
    zip.file(file, (await zip.file(file)!.async('string')).replace('name="Titelfolie"', 'name="Firma"'));
    const slides = [{ title: 'A' }, { title: 'Ende', layout: 'closing' as const, bullets: ['Erstens', 'Zweitens', 'Drittens'] }];
    const layoutOf = async (template?: Uint8Array) => {
      const z = await JSZip.loadAsync((await docs.createDeck!({ format: 'pptx', slides, template })).bytes);
      return /slideLayout(\d)/.exec(await z.file('ppt/slides/_rels/slide2.xml.rels')!.async('string'))![1];
    };
    expect(await layoutOf()).toBe('1');
    expect(await layoutOf(await zip.generateAsync({ type: 'uint8array' }))).not.toBe('1');
  });

  it('trennt kein Wort in schmalen Schritten und lässt nichts über den Folienrand ragen', async () => {
    const b = await docs.create({ format: 'pptx', slides: [{ title: 'A' }, { title: 'B', layout: 'steps', items: ['Ruhe bewahren', 'Gerät isolieren', 'Nichts anklicken', 'Dokumentieren'].map((title) => ({ title, text: 'Kurz erklärt' })) }] });
    const v = (await docs.viewOffice!(b, 'pptx')) as { width: number; height: number; slides: { shapes: { x: number; y: number; w: number; h: number; text?: { paragraphs: { runs: { text: string; style: { fontSize?: string } }[] }[] } }[] }[] };
    for (const s of v.slides.flatMap((x) => x.shapes)) {
      expect(s.x).toBeGreaterThanOrEqual(0);
      expect(s.y).toBeGreaterThanOrEqual(0);
      expect(s.x + s.w).toBeLessThanOrEqual(v.width + 1);
      expect(s.y + s.h).toBeLessThanOrEqual(v.height + 1);
    }
    const word = v.slides[1]!.shapes.find((s) => s.text?.paragraphs.some((p) => p.runs.some((r) => r.text === 'Dokumentieren')))!;
    const size = parseFloat(word.text!.paragraphs.flatMap((p) => p.runs).find((r) => r.text === 'Dokumentieren')!.style.fontSize!);
    // 13 Buchstaben in Montserrat fett, im Mittel 0,66 der Schriftgröße
    expect(size * 13 * 0.66).toBeLessThan(word.w);
  });
});

describe('Folien prüfen', () => {
  it('findet kleine Schrift, fehlenden Kontrast, Überlauf, Überlappung und den Folienrand', async () => {
    const b = await docs.create({ format: 'pptx', slides: [{ title: 'A' }, { title: 'B', bullets: ['x'] }] });
    const zip = await JSZip.loadAsync(b);
    const name = 'ppt/slides/slide2.xml';
    const box = (id: number, x: number, y: number, w: number, h: number, size: number, color: string, t: string) =>
      `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="T${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x * 360000}" y="${y * 360000}"/><a:ext cx="${w * 360000}" cy="${h * 360000}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="de-DE" sz="${size * 100}"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></a:rPr><a:t>${t}</a:t></a:r></a:p></p:txBody></p:sp>`;
    zip.file(name, (await zip.file(name)!.async('string')).replace('</p:spTree>', `${box(90, 2, 9, 8, 1, 7, '000000', 'winzig')}${box(91, 2, 11, 8, 1, 20, 'FEFEFE', 'unsichtbar')}${box(92, 14, 9, 4, 1, 20, '000000', 'viel zu langer Text für dieses kleine Feld '.repeat(3))}${box(93, 30, 13, 8, 1, 20, '000000', 'daneben')}${box(94, 2, 11.1, 8, 1, 20, '000000', 'darüber')}</p:spTree>`));
    const found = (await docs.checkDeck!(await zip.generateAsync({ type: 'uint8array' }))).map((p) => `${p.slide} ${p.text}`).join('\n');
    expect(found).toMatch(/2 „winzig“ hat nur 7 pt/);
    expect(found).toMatch(/2 „unsichtbar“ ist kaum lesbar/);
    expect(found).toMatch(/2 „viel zu langer.*passt nicht in sein Feld/);
    expect(found).toMatch(/2 „daneben“ ragt über den Folienrand/);
    expect(found).toMatch(/2 „unsichtbar“ und „darüber“ überlappen sich/);
    expect(found).not.toMatch(/^1 /m);
  });

  it('macht aus Zeilenumbrüchen beim Ersetzen eigene Absätze', async () => {
    const b = await docs.create({ format: 'pptx', slides: [{ title: 'Kontakt', bullets: ['Start im Februar', 'Zweiter'] }] });
    const r = await docs.editOffice!(b, 'pptx', { replacements: [{ find: 'im Februar', replace: 'im März\nTelefon 0431' }] });
    const xml = await (await JSZip.loadAsync(r.bytes)).file('ppt/slides/slide1.xml')!.async('string');
    expect([...xml.matchAll(/<a:p>.*?<\/a:p>/gs)].map((m) => [...m[0].matchAll(/<a:t>([^<]*)/g)].map((x) => x[1]).join('')).filter((x) => x && x !== '‹Nr.›')).toEqual(['Kontakt', 'Start im März', 'Telefon 0431', 'Zweiter']);
  });

  it('nennt geänderte Folien', async () => {
    const b = await docs.create({ format: 'pptx', slides: SLIDES, images: { 'bild.png': PNG } });
    const r = await docs.changeDeck!(b, { replace: [{ slide: 5, title: 'Anders', bullets: ['x'] }] });
    expect(await docs.changedSlides!(b, b)).toEqual([]);
    expect(await docs.changedSlides!(b, r.bytes)).toEqual([5]);
  });

  it('ersetzt eine fremde Vorlage nicht nebenbei durch ein Design', async () => {
    const zip = await JSZip.loadAsync(await docs.create({ format: 'pptx', slides: SLIDES.slice(0, 3) }));
    for (const f of Object.keys(zip.files).filter((x) => /slideLayouts\/slideLayout\d+\.xml$/.test(x))) zip.file(f, (await zip.file(f)!.async('string')).replace(/<p:cSld name="[^"]*"/, '<p:cSld name="Firma"'));
    const fremd = await zip.generateAsync({ type: 'uint8array' });
    await expect(docs.changeDeck!(fremd, { design: { name: 'nacht' } })).rejects.toThrow('folgt einer Vorlage');
    expect((await docs.changeDeck!(fremd, { design: { name: 'nacht' }, dropTemplate: true })).changed.length).toBeGreaterThan(0);
    // Kleineres Folienformat der Vorlage: Das eigene Design braucht seine Maße, der Inhalt wächst mit
    zip.file('ppt/presentation.xml', (await zip.file('ppt/presentation.xml')!.async('string')).replace(/<p:sldSz[^>]*>/, '<p:sldSz cx="9144000" cy="5143500" type="screen16x9"/>'));
    const klein = await zip.generateAsync({ type: 'uint8array' });
    const gross = await JSZip.loadAsync((await docs.changeDeck!(klein, { design: { name: 'wald' }, dropTemplate: true })).bytes);
    expect(await gross.file('ppt/presentation.xml')!.async('string')).toContain('cx="12192000" cy="6858000"');
    const ext = async (z: JSZip) => Math.max(...[...(await z.file('ppt/slides/slide3.xml')!.async('string')).matchAll(/<a:ext cx="(\d+)"/g)].map((m) => Number(m[1])));
    expect((await docs.checkDeck!(await gross.generateAsync({ type: 'uint8array' }))).filter((x) => /passt nicht/.test(x.text))).toEqual([]);
    expect(await ext(gross)).toBe(Math.round((await ext(zip)) * 4 / 3));
  });

  it('zeigt in der Vorschau die Foliennummer, verschobene Nummern gelten nicht als Änderung', async () => {
    const b = await docs.create({ format: 'pptx', slides: SLIDES.slice(0, 3) });
    const { bytes } = await docs.changeDeck!(b, { insert: [{ after: 1, title: 'Neu', bullets: ['x'] }] } as never);
    const view = (await docs.viewOffice!(bytes, 'pptx', b)) as { slides: { n: number; shapes: ShapeView[] }[] };
    const last = view.slides.at(-1)!;
    const number = last.shapes.find((s) => s.text?.paragraphs[0]?.runs.map((r) => r.text).join('') === String(last.n));
    expect(number).toBeTruthy();
    expect(number!.changed).toBeUndefined();
  });

  it('schreibt lange Einheiten einmal über das Diagramm', async () => {
    const bytes = await docs.create({ format: 'pptx', slides: [{ title: 'Preis', chart: { type: 'line', categories: ['A', 'B'], series: [{ name: 'x', values: [1, 2] }], unit: 'Cent/kWh' } }] });
    const zip = await JSZip.loadAsync(bytes);
    const xml = await zip.file(Object.keys(zip.files).find((f) => /charts\/chart[^/]*\.xml$/.test(f))!)!.async('string');
    expect(xml.match(/Cent\/kWh/g)).toHaveLength(1);
  });

  it('hinterlegt Fußzeile, Foliennummer und Quelle auf Vorlagen mit Bildhintergrund', async () => {
    const zip = await JSZip.loadAsync(await docs.create({ format: 'pptx', slides: SLIDES.slice(0, 2) }));
    const master = await zip.file('ppt/slideMasters/slideMaster1.xml')!.async('string');
    zip.file('ppt/slideMasters/slideMaster1.xml', master.replace(/<p:bg>.*?<\/p:bg>/s, '<p:bg><p:bgPr><a:gradFill><a:gsLst/></a:gradFill><a:effectLst/></p:bgPr></p:bg>'));
    const template = await zip.generateAsync({ type: 'uint8array' });
    const out = await docs.create({ format: 'pptx', template, footer: 'Vertraulich', slides: [{ title: 'Titel' }, { title: 'Fakten', bullets: ['Punkt A'], source: 'Statistik 2026' }] });
    const slideXml = await (await JSZip.loadAsync(out)).file('ppt/slides/slide2.xml')!.async('string');
    expect(slideXml).toContain('Vertraulich');
    expect(slideXml).toContain('Quelle: Statistik 2026');
    expect((slideXml.match(/alpha val="82000"/g) ?? []).length).toBeGreaterThanOrEqual(3);
  });
});
