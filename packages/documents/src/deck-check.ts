/** Folien auf Lesbarkeit prüfen und Fassungen vergleichen. Grundlage ist dasselbe Zeichenmodell wie in der Live-Ansicht. */
import type { DeckProblem, ShapeView, SlideView, TextParagraph } from '@bh/agent-core';
import { contrast } from './design.js';
import { longestWord, type TextBlock, textHeight } from './text-fit.js';
import { viewPptx } from './view-pptx.js';

const px = (v: unknown): number => parseFloat(String(v ?? 0)) || 0;
/** Deckende Farbe als Hex; Verläufe und Durchscheinendes lassen sich nicht sicher beurteilen */
const solid = (c: unknown): string | undefined => /^#([0-9a-f]{6})(?:ff)?$/i.exec(String(c ?? ''))?.[1];
const textOf = (ps: TextParagraph[]) => ps.map((p) => p.runs.map((r) => r.text).join('')).join(' ').replace(/[\s\u200b]+/g, ' ').trim();
const short = (t: string) => (t.length > 40 ? `${t.slice(0, 39)}…` : t);
const area = (s: ShapeView) => s.w * s.h;
const overlap = (a: ShapeView, b: ShapeView) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
const inside = (a: ShapeView, b: ShapeView) => a.x >= b.x - 2 && a.y >= b.y - 2 && a.x + a.w <= b.x + b.w + 2 && a.y + a.h <= b.y + b.h + 2;

/** Fläche, die der Text einnimmt (das Feld selbst ist oft viel größer), in Pixeln */
function textBox(s: ShapeView): ShapeView {
  const ps = s.text!.paragraphs;
  const [top = 0, right = 0, bottom = 0, left = 0] = String(s.text!.style.padding ?? '').split(' ').map(px);
  const blocks = ps.map((p): TextBlock => {
    const size = Math.max(...p.runs.map((r) => px(r.style.fontSize)));
    return { text: p.runs.map((r) => r.text).join('').replace(/\u200b/g, ''), size, bold: p.runs.every((r) => r.style.fontWeight === 700), before: px(p.style.marginTop), indent: px(p.style.paddingLeft) };
  });
  const width = s.text!.style.whiteSpace === 'pre' ? 1e6 : Math.max(10, s.w - left - right);
  const h = textHeight(blocks, width, String(ps[0]?.runs[0]?.style.fontFamily ?? '')) + top + bottom;
  const anchor = s.text!.style.justifyContent;
  const y = anchor === 'center' ? s.y + (s.h - h) / 2 : anchor === 'flex-end' ? s.y + s.h - h : s.y;
  // Einzeiliger Text links nimmt nur seine eigene Breite ein
  const long = blocks.length === 1 && !ps[0]!.style.textAlign?.toString().match(/center|right/) ? longestWord(blocks[0]!.text.replace(/\s/g, '_'), blocks[0]!.size, String(ps[0]?.runs[0]?.style.fontFamily ?? ''), blocks[0]!.bold) : Infinity;
  return { ...s, x: s.x + left, w: Math.min(width, s.w - left - right, long), y: y + top, h: h - top - bottom };
}

function checkSlide(slide: SlideView, W: number, H: number): string[] {
  const out: string[] = [];
  // Formen aus Layout und Master tragen dessen Namen in der Kennung
  const own = (s: ShapeView) => !s.id.includes('-');
  // Zeichnungen mit Verbindern haben kurze Beschriftungen, die kleiner sein dürfen
  const drawing = slide.shapes.some((s) => s.line?.points);
  for (const [i, s] of slide.shapes.entries()) {
    if (!own(s)) continue;
    const text = s.text ? textOf(s.text.paragraphs) : '';
    if ((text || s.table || s.image !== undefined) && (s.x < -8 || s.y < -8 || s.x + s.w > W + 8 || s.y + s.h > H + 8)) out.push(`${text ? `„${short(text)}“` : s.table ? 'Die Tabelle' : 'Ein Bild'} ragt über den Folienrand hinaus.`);
    if (!text) continue;
    // Quellen, Fußzeile und Foliennummer dürfen klein sein
    const small = s.y > H * 0.86 || /^(Quelle|Stand)\b/.test(text);
    const runs = s.text!.paragraphs.flatMap((p) => p.runs).filter((r) => r.text.replace(/\u200b/g, '').trim());
    const size = Math.min(...runs.map((r) => px(r.style.fontSize))) * 0.75;
    if (!small && size < (drawing ? 8.5 : 11.5)) out.push(`„${short(text)}“ hat nur ${Math.round(size)} pt. Mindestens 14 pt, besser 18.`);

    const box = textBox(s);
    if (!small && box.h > s.h * 1.35 + 6) out.push(`„${short(text)}“ passt nicht in sein Feld (etwa ${Math.round((box.h / s.h) * 100)} % der Höhe).`);

    // Freier Text, der über den unteren oder oberen Rand einer gefüllten Form ragt (im Kasten selbst ist er ganz drin)
    if (!drawing && !s.style.background && box.h < H * 0.2) for (const b of slide.shapes) {
      if (b === s || !own(b) || !solid(b.style.background) || b.style.clipPath || b.w < W * 0.1 || b.h < box.h * 1.5 || b.h > H * 0.9) continue;
      const cut = Math.min(box.y + box.h, b.y + b.h) - Math.max(box.y, b.y);
      const wide = Math.min(box.x + box.w, b.x + b.w) - Math.max(box.x, b.x);
      if ((wide > 8 && cut > box.h * 0.15 && cut < box.h * 0.85) || (cut >= box.h * 0.85 && wide > box.w * 0.15 && wide < box.w * 0.85)) {
        out.push(`„${short(text)}“ liegt halb auf dem Rand einer Fläche. ${b.y + b.h < H * 0.9 ? `Darunter ist ab y = ${(((b.y + b.h) * 2.54) / 96 + 0.2).toFixed(1)} cm Platz.` : 'Verschiebe oder verkleinere eins davon.'}`);
        break;
      }
    }

    // Farbe darunter: eigene Füllung, sonst die oberste Form, auf der der Text liegt
    const below = s.style.background ? s : slide.shapes.slice(0, i).reverse().find((b) => (b.style.background || b.image !== undefined) && !b.style.clipPath && inside({ ...box, h: Math.min(box.h, s.h) }, b));
    const ground = below ? (below.image !== undefined ? undefined : solid(below.style.background)) : slide.backgroundImage !== undefined ? undefined : solid(slide.background);
    const bad = ground && runs.find((r) => solid(r.style.color) && contrast(solid(r.style.color)!, ground) < 2.6);
    if (bad) out.push(`„${short(text)}“ ist kaum lesbar: Schrift ${bad.style.color} auf #${ground.toUpperCase()}.`);

    for (const o of slide.shapes.slice(i + 1)) {
      if (!own(o)) continue;
      const other = o.text ? textOf(o.text.paragraphs) : '';
      if ((o.style.background || o.image !== undefined) && overlap(box, o) > area(box) * 0.4) out.push(`„${short(text)}“ wird von ${other ? `„${short(other)}“` : 'einer Form oder einem Bild'} verdeckt.`);
      else if (other && !small) {
        const b = textBox(o);
        if (overlap(box, b) > Math.min(area(box), area(b)) * 0.25) out.push(`„${short(text)}“ und „${short(other)}“ überlappen sich.`);
      } else if (o.label && overlap(box, o) > area(box) * 0.4) out.push(`„${short(text)}“ und ein Diagramm oder Objekt überlappen sich.`);
    }
  }
  return [...new Set(out)];
}

export async function checkDeck(bytes: Uint8Array): Promise<DeckProblem[]> {
  const v = await viewPptx(bytes);
  if (v.type !== 'pptx') return [];
  return v.slides.filter((s) => !s.hidden).flatMap((s) => checkSlide(s, v.width, v.height).slice(0, 6).map((text) => ({ slide: s.n, text })));
}

/** Nummern in der neuen Fassung, deren Inhalt es vorher so nicht gab */
export async function changedSlides(before: Uint8Array, after: Uint8Array): Promise<number[]> {
  const [a, b] = await Promise.all([viewPptx(before), viewPptx(after)]);
  if (a.type !== 'pptx' || b.type !== 'pptx') return [];
  // Bilder stehen im Modell als Nummern, deshalb durch ihren Inhalt ersetzen
  const key = (s: SlideView, images: string[]) => {
    const image = (i: number | undefined) => (i === undefined ? '' : `${images[i]!.length}:${images[i]!.slice(-60)}`);
    // Den Abstand vor dem ersten Absatz streicht der Editor beim Speichern; zu sehen ist er ohnehin nicht
    const plain = (k: string, v: unknown) => (k === 'paragraphs' && Array.isArray(v) && v[0]?.style ? [{ ...v[0], style: { ...v[0].style, marginTop: undefined } }, ...v.slice(1)] : v);
    return JSON.stringify([s.background, image(s.backgroundImage), s.shapes.map(({ changed: _, id: __, image: i, ...x }) => [x, image(i)])], plain);
  };
  const known = new Set(a.slides.map((s) => key(s, a.images)));
  return b.slides.filter((s) => !known.has(key(s, b.images))).map((s) => s.n);
}
