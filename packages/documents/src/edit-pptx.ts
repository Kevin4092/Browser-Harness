/**
 * Text in bestehenden PowerPoint-Dateien ersetzen: Folien (auch Tabellen und Gruppen) und Notizen.
 * Wie bei Word wird direkt das XML geändert; Design, Bilder und Animationen bleiben unberührt.
 */
import type { OfficeEditResult, OfficeEditSpec } from '@bh/agent-core';
import JSZip from 'jszip';
import { byTag, childEls, type El, findAll, parse, serialize, short, stripMarkdown } from './edit-office.js';
import { orderedSlides } from './office.js';

const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';

/** a:t der gewöhnlichen Runs; Felder (Foliennummer, Datum) bleiben außen vor */
const texts = (p: El): El[] =>
  childEls(p)
    .filter((r) => r.namespaceURI === A && r.localName === 'r')
    .flatMap((r) => childEls(r).filter((t) => t.namespaceURI === A && t.localName === 't'));
const paraText = (p: El) => texts(p).map((t) => t.textContent ?? '').join('');

function replaceIn(p: El, a: number, b: number, replace: string): void {
  let pos = 0;
  let first = true;
  for (const t of texts(p)) {
    const text = t.textContent ?? '';
    const start = pos;
    pos += text.length;
    if (pos <= a || start >= b) continue;
    t.textContent = text.slice(0, Math.max(a - start, 0)) + (first ? replace : '') + text.slice(Math.min(b - start, text.length));
    first = false;
  }
}

/** Zeilenumbrüche im neuen Text werden eigene Absätze mit demselben Format */
function splitLines(doc: Document, p: El): void {
  for (let current = p; ; ) {
    const t = texts(current).find((x) => x.textContent!.includes('\n'));
    if (!t) return;
    const next = current.cloneNode(true) as El;
    const i = texts(current).indexOf(t);
    const at = t.textContent!.indexOf('\n');
    // Links bleibt alles bis zum Umbruch, rechts der Rest
    texts(current).slice(i + 1).forEach((x) => current.removeChild(x.parentNode!));
    const copy = texts(next);
    copy.slice(0, i).forEach((x) => next.removeChild(x.parentNode!));
    copy[i]!.textContent = t.textContent!.slice(at).replace(/^\n+/, '');
    t.textContent = t.textContent!.slice(0, at);
    current.parentNode!.insertBefore(next, current.nextSibling);
    current = next;
  }
}

export async function editPptx(bytes: Uint8Array, spec: OfficeEditSpec): Promise<OfficeEditResult> {
  const reps = spec.replacements ?? [];
  if (!reps.length) throw new Error('Für PowerPoint-Dateien sind replacements nötig.');
  const zip = await JSZip.loadAsync(bytes);
  const slides = await orderedSlides(zip);
  if (!slides.length) throw new Error('Das ist keine gültige PowerPoint-Datei (keine Folien gefunden).');

  const parts: { slide: number; where: string; name: string; doc: Document }[] = [];
  for (const [i, name] of slides.entries()) {
    parts.push({ slide: i + 1, where: `Folie ${i + 1}`, name, doc: parse(await zip.file(name)!.async('string')) });
    const rels = await zip.file(name.replace('slides/', 'slides/_rels/') + '.rels')?.async('string');
    const notes = /Target="(?:\.\.|\/ppt)\/(notesSlides\/[^"]+)"/.exec(rels ?? '')?.[1];
    const xml = notes && (await zip.file(`ppt/${notes}`)?.async('string'));
    if (xml) parts.push({ slide: i + 1, where: `Folie ${i + 1} (Notizen)`, name: `ppt/${notes}`, doc: parse(xml) });
  }

  const original = new Map<El, string>();
  for (const rep of reps) {
    if (!rep.find) throw new Error('find darf nicht leer sein.');
    if (rep.slide !== undefined && !(rep.slide >= 1 && rep.slide <= slides.length)) throw new Error(`Folie ${rep.slide} gibt es nicht (vorhanden: 1 bis ${slides.length}).`);
    const paras = parts.filter((p) => !rep.slide || p.slide === rep.slide).flatMap((p) => byTag(p.doc, A, 'p').map((el) => ({ el, slide: p.slide })));
    const search = (f: string) => paras.flatMap((p) => findAll(paraText(p.el), f).map(() => p.slide));
    let find = rep.find;
    let hits = search(find);
    if (!hits.length && stripMarkdown(find)) hits = search((find = stripMarkdown(find)));
    const replace = find === rep.find ? rep.replace.replace(/\r/g, '').trimEnd() : stripMarkdown(rep.replace.replace(/\r/g, '').trimEnd());
    if (!hits.length) throw new Error(`„${short(rep.find)}“ steht nicht ${rep.slide ? `auf Folie ${rep.slide}` : 'in der Präsentation'}. Der Text muss aus einem Absatz stammen. Text in Diagrammen und SmartArt lässt sich so nicht ändern.`);
    if (hits.length > 1 && !rep.all) throw new Error(`„${short(rep.find)}“ kommt ${hits.length}-mal vor (Folie ${[...new Set(hits)].join(', ')}). Gib mehr Text oder slide an, oder setze all: true.`);
    for (const { el } of paras) {
      for (let at = paraText(el).indexOf(find); at >= 0; at = paraText(el).indexOf(find, at + replace.length)) {
        if (!original.has(el)) original.set(el, paraText(el));
        replaceIn(el, at, at + find.length, replace);
      }
    }
  }

  const changes: OfficeEditResult['changes'] = [];
  const longer = new Set<string>();
  for (const part of parts) {
    const touched = byTag(part.doc, A, 'p').filter((p) => original.has(p));
    if (!touched.length) continue;
    for (const p of touched) {
      const [before, after] = [original.get(p)!, paraText(p)];
      changes.push({ where: part.where, before, after });
      if (after.length > before.length * 1.3 + 10 && !part.where.includes('Notizen')) longer.add(part.where);
      splitLines(part.doc, p);
    }
    zip.file(part.name, serialize(part.doc));
  }
  const warnings = longer.size ? [`Deutlich längerer Text auf ${[...longer].join(', ')}. Prüfe, ob er noch in das Textfeld passt.`] : [];
  return { bytes: await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }), changes, warnings };
}
