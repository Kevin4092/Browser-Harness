/**
 * Freie Folie: Das Modell nennt Elemente auf einer Zeichenfläche und was womit verbunden ist.
 * Bereiche, Schriftgrößen, lesbare Farben und der Verlauf der Verbinder entstehen hier. Alles bleibt in PowerPoint bearbeitbar.
 */
import type { SlideConnection, SlideElement, SlideSpec } from '@bh/agent-core';
import { type Box, type Canvas, type Color, colorXml, emu, type Para, PT_PER_CM } from './deck-xml.js';
import { arrange, type Flow } from './deck-arrange.js';
import { cleanHex, contrast, inkOn } from './design.js';
import { HAIRLINE } from './deck-base.js';
import type { Look } from './deck-slides.js';
import { findIcon } from './icons.js';
import { fitSize, glue, longestWord, plain, type TextBlock, textHeight } from './text-fit.js';

/** Zeichenfläche unter dem Titel, in Einheiten des Modells */
export const FREE = { w: 1000, h: 430 };
const MIN = 12;
const MAX = 18;

type Shape = NonNullable<SlideElement['shape']>;
/** Form in Office, Anteil der Fläche für Text (Breite, Höhe) und Nummern der Andockpunkte oben, links, unten, rechts */
const SHAPES: Record<Shape, { prst: string; text: [number, number]; dock?: [number, number, number, number] }> = {
  box: { prst: 'rect', text: [1, 1], dock: [0, 1, 2, 3] },
  round: { prst: 'roundRect', text: [1, 1], dock: [0, 1, 2, 3] },
  circle: { prst: 'ellipse', text: [0.707, 0.707], dock: [0, 2, 4, 6] },
  diamond: { prst: 'diamond', text: [0.5, 0.5], dock: [0, 1, 2, 3] },
  hexagon: { prst: 'hexagon', text: [0.76, 0.8] },
  cylinder: { prst: 'can', text: [1, 0.62], dock: [1, 2, 3, 4] },
  cloud: { prst: 'cloud', text: [0.68, 0.6], dock: [3, 2, 1, 0] },
  triangle: { prst: 'triangle', text: [0.5, 0.5] },
  chevron: { prst: 'homePlate', text: [0.8, 1] },
  arrow: { prst: 'rightArrow', text: [0.8, 0.5] },
  text: { prst: 'rect', text: [1, 1], dock: [0, 1, 2, 3] },
};
const ALIAS: Record<string, Shape> = { rect: 'box', rectangle: 'box', square: 'box', roundrect: 'round', rounded: 'round', ellipse: 'circle', oval: 'circle', decision: 'diamond', rhombus: 'diamond', database: 'cylinder', can: 'cylinder', label: 'text', textbox: 'text', pentagon: 'chevron' };

interface Item extends Box {
  e: SlideElement;
  shape: Shape;
  /** Nummer der Form in PowerPoint */
  id: number;
  /** Bereich, der andere Elemente umschließt */
  zone: boolean;
  parents: Item[];
  fill?: Color;
  name: string;
  /** gleiche Angaben, gleiche Schriftgröße */
  like: string;
}
type Point = [number, number];
type Side = 't' | 'l' | 'b' | 'r';

export interface FreeTools {
  canvas: Canvas;
  look: Look;
  warn(text: string): void;
  chart(spec: NonNullable<SlideElement['chart']>, area: Box): void;
  table(spec: NonNullable<SlideElement['table']>, area: Box): void;
  image(name: string, descr: string, area: Box): void;
}

const num = (v: unknown): number => (typeof v === 'number' ? v : parseFloat(String(v ?? '')));
const overlap = (a: Box, b: Box) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
const holds = (o: Box, i: Box, slack: number) => i.x >= o.x - slack && i.y >= o.y - slack && i.x + i.w <= o.x + o.w + slack && i.y + i.h <= o.y + o.h + slack;
const mid = (b: Box): Point => [b.x + b.w / 2, b.y + b.h / 2];

interface Attempt {
  xml: string[];
  notes: string[];
  cramped: boolean;
  /** Kreuzungen, Umwege, Überdecktes: je weniger, desto besser */
  cost: number;
}

export function drawFree(input: SlideSpec, area: Box, t: FreeTools): void {
  const spec = simplified(input);
  const { out } = t.canvas;
  const attempt = (s: SlideSpec, size?: number): Attempt => {
    const from = out.length;
    const notes: string[] = [];
    const { cramped, cost } = drawOnce(s, area, { ...t, warn: (n) => notes.push(n) }, size);
    return { xml: out.splice(from), notes, cramped, cost };
  };
  /** Ohne Koordinaten: jede Anordnung wirklich zeichnen und die mit den saubersten Linien nehmen */
  const arranged = (s: SlideSpec): Attempt =>
    layouts(s, area, t)
      .map(({ list, size, score, crowded }) => {
        const r = attempt({ ...s, elements: list }, size);
        if (crowded) r.notes.push('Das sind zu viele Elemente für eine gut lesbare Folie. Auf zwei Folien verteilen oder Texte kürzen.');
        return { ...r, cost: r.cost + r.notes.length * 40 - score * 3 };
      })
      .reduce((a, b) => (b.cost < a.cost ? b : a));
  const list = (spec.elements ?? []).filter((e) => e && typeof e === 'object');
  let best = list.length && !list.some(placed) ? arranged(spec) : attempt(spec);
  // Gehen die Koordinaten nicht auf, ordnet die App selbst an und nimmt das bessere Ergebnis
  const own = best.notes.length || best.cramped ? withoutPlaces(spec) : undefined;
  if (own) {
    const other = arranged(own);
    // Eine Meldung kann mehrere Elemente nennen
    const weight = (r: Attempt) => r.notes.reduce((n, x) => n + Math.max(1, x.split('„').length - 1), 0);
    if (weight(other) < weight(best) || (best.cramped && weight(other) === weight(best))) best = other;
  }
  out.push(...best.xml);
  best.notes.forEach(t.warn);
}

/**
 * Weniger Linien bei gleicher Aussage: Ein Kasten „VPN“ zwischen zwei Standorten ist eine Verbindung,
 * und gleiche Linien zu jedem Element eines Bereichs sind eine Linie zum Bereich.
 */
function simplified(spec: SlideSpec): SlideSpec {
  let elements = (spec.elements ?? []).filter((e) => e && typeof e === 'object');
  const key = (s: unknown) => plain(String(s ?? '')).toLowerCase().replace(/\s+/g, ' ').trim();
  const idOf = (e: SlideElement) => key(e.id ?? e.text);
  const find = (ref: unknown) => elements.find((e) => idOf(e) === key(ref)) ?? elements.find((e) => key(e.text) === key(ref));
  let wires = (spec.connect ?? []).filter((c) => c && typeof c === 'object').flatMap((c) => ([c.from, c.to].some(Array.isArray) ? [c.from].flat().flatMap((from) => [c.to].flat().map((to) => ({ ...c, from, to, group: c }))) : [{ ...c, from: c.from as string, to: c.to as string, group: c }]));
  const before = wires.length;
  for (const e of elements) {
    if (!/^((ipsec|site-to-site)[- ]?)?(vpn|tunnel|mpls|standleitung)([- ]?(tunnel|verbindung))?$/.test(key(e.text)) || elements.some((o) => o.in !== undefined && find(o.in) === e)) continue;
    const own = wires.filter((c) => find(c.from) === e || find(c.to) === e);
    const ends = own.map((c) => (find(c.from) === e ? c.to : c.from));
    if (own.length !== 2 || find(ends[0]) === find(ends[1]) || !find(ends[0]) || !find(ends[1])) continue;
    const { from: _f, to: _t, ...first } = own[0]!;
    wires = [...wires.filter((c) => !own.includes(c)), { ...first, from: ends[0]!, to: ends[1]!, text: plain(e.text), arrow: 'both', dashed: true }];
    elements = elements.filter((o) => o !== e);
  }
  for (const zone of elements) {
    const inside = elements.filter((e) => e.in !== undefined && find(e.in) === zone);
    if (inside.length < 2) continue;
    for (const start of elements) {
      if (start === zone) continue;
      // Steht es selbst im Bereich, sagt schon der gemeinsame Rahmen, dass alle im selben Netz hängen
      const own = inside.includes(start);
      const lines = wires.filter((c) => find(c.from) === start && inside.includes(find(c.to)!));
      if (own && !lines.every((c) => /^(lan|intern|ethernet)?$/i.test(plain(c.text ?? '').trim()))) continue;
      const same = lines.every((c) => (c.text ?? '') === (lines[0]!.text ?? '') && !!c.dashed === !!lines[0]!.dashed && (c.arrow ?? 'end') === (lines[0]!.arrow ?? 'end'));
      const goals = inside.length - Number(own);
      if (goals < 2 || lines.length !== goals || new Set(lines.map((c) => find(c.to))).size !== goals || !same) continue;
      wires = wires.flatMap((c) => (c === lines[0] && !own ? [{ ...c, to: idOf(zone) }] : lines.includes(c) ? [] : [c]));
    }
  }
  if (wires.length === before && elements.length === (spec.elements ?? []).length) return spec;
  return { ...spec, elements, connect: wires.map(({ group: _g, ...c }) => c) };
}

const placed = (e: SlideElement) => [e.x, e.y].every((v) => Number.isFinite(num(v)));

/** Dieselbe Zeichnung ohne Koordinaten: Bereiche ergeben sich daraus, was worin liegt. undefined, wenn die Lage etwas aussagt, das verloren ginge. */
function withoutPlaces(spec: SlideSpec): SlideSpec | undefined {
  const list = (spec.elements ?? []).filter((e) => e && typeof e === 'object');
  const connect = spec.connect ?? [];
  if (connect.length < 2 || list.some((e) => e.image || e.chart || e.table || !e.text) || !list.some((e) => Number.isFinite(num(e.x)))) return undefined;
  const box = (e: SlideElement): Box => ({ x: num(e.x), y: num(e.y), w: num(e.w) || 1, h: num(e.h) || 1 });
  const ids = list.map((e, i) => String(e.id ?? `#${i + 1}`));
  const key = (s: unknown) => String(s ?? '').toLowerCase().trim();
  const inside = list.map((e, i) => {
    if (e.in !== undefined) return list.findIndex((o) => key(o.id ?? o.text) === key(e.in)) >= 0 ? list.findIndex((o) => key(o.id ?? o.text) === key(e.in)) : undefined;
    const b = box(e);
    const around = list.map((o, k) => ({ k, b: box(o) })).filter(({ k, b: o }) => k !== i && o.w * o.h > b.w * b.h * 1.5 && overlap(o, b) > b.w * b.h * 0.6);
    return around.sort((p, q) => p.b.w * p.b.h - q.b.w * q.b.h)[0]?.k;
  });
  const linked = new Set(connect.flatMap((c) => [c.from, c.to].flat().map(key)));
  const alone = list.some((e, i) => inside[i] === undefined && !inside.includes(i) && !linked.has(key(ids[i])) && !linked.has(key(e.text)));
  if (alone) return undefined;
  return {
    ...spec,
    // Von Hand getrennte Wörter wieder zusammensetzen
    elements: list.map(({ x: _x, y: _y, w: _w, h: _h, size: _s, ...e }, i) => ({ ...e, id: ids[i], text: e.text!.replace(/(\p{Ll})-\n(?=\p{Ll})/gu, '$1'), in: inside[i] === undefined ? undefined : ids[inside[i]!] })),
  };
}

/** auto: Schriftgröße, wenn die App selbst angeordnet hat. cramped: Die Zeichnung musste stark verkleinert werden. */
function drawOnce(spec: SlideSpec, area: Box, t: FreeTools, autoSize?: number): { cramped: boolean; cost: number } {
  const { look, canvas } = t;
  const { items, unit, size: auto } = place(spec, area, t, autoSize);
  if (!items.length) return { cramped: false, cost: 0 };
  const known = (c: string | undefined): Color | undefined => {
    const s = c?.trim();
    if (!s || /^(none|keine|transparent)$/i.test(s)) return undefined;
    if (/^accent[1-6]$/i.test(s)) return s.toLowerCase();
    if (/^surface$/i.test(s)) return look.surface;
    if (/^(background|bg)$/i.test(s)) return look.paper;
    if (/^text$/i.test(s)) return look.text;
    const hex = cleanHex(s);
    if (!hex) t.warn(`Die Farbe „${s}“ gibt es nicht. Möglich: accent1 bis accent6, surface, background, text, none oder "#RRGGBB".`);
    return hex;
  };

  // ── Farben ──
  for (const i of items) {
    const bare = i.shape === 'text' || (!i.e.text && (i.e.icon || i.e.image)) || i.e.chart || i.e.table;
    const back = i.parents[0]?.fill;
    // Ohne Angabe wechseln sich Fläche und Hintergrund ab, damit sich ein Kasten von seinem Bereich abhebt
    const own = known(i.e.fill);
    // Kräftige Farben gehören den Elementen, ein Bereich bekommt davon den hellen Ton
    i.fill = i.e.fill !== undefined ? (i.zone && /^accent\d$/.test(own ?? '') ? `${own}+${look.dark ? 'lumMod:50000' : 'lumMod:40000,lumOff:60000'}` : own) : bare ? undefined : back && back !== look.paper ? look.paper : look.surface;
  }
  const ground = (i: Item): Color => i.fill ?? i.parents.find((p) => p.fill)?.fill ?? look.paper;
  const ink = (i: Item, wanted = known(i.e.color)): Color => {
    const g = look.hex(ground(i));
    if (wanted && contrast(look.hex(wanted), g) >= 3) return wanted;
    return contrast(look.hex(look.text), g) >= 4.5 ? look.text : inkOn(g);
  };

  // ── Schriftgrößen: gleich große Elemente bekommen dieselbe ──
  const lines = (i: Item) => glue(plain(i.e.text)).split('\n').map((s) => s.trim()).filter(Boolean);
  const blocks = (i: Item, size: number): TextBlock[] => lines(i).map((text, k, all) => ({ text, bold: all.length > 1 && i.shape !== 'text' && !all.slice(0, k).some((x) => !x.endsWith('-')) ? true : !!i.e.bold || i.zone, size: k && i.shape !== 'text' ? Math.max(MIN, size > 22 ? Math.round(size * 0.55) : size - 2) : size, indent: /^[-•]\s/.test(text) ? size : 0 }));
  type Mark = { icon: NonNullable<ReturnType<typeof findIcon>>; beside: boolean; size: number } | undefined;
  const marks = new Map<Item, Mark>();
  const iconBox = (i: Item): Mark => {
    if (marks.has(i)) return marks.get(i);
    const icon = i.e.text ? findIcon(i.e.icon) : undefined;
    const beside = { icon: icon!, beside: true, size: i.zone ? 0.7 : Math.min(i.h * 0.55, 1.5) };
    const above = { icon: icon!, beside: false, size: Math.min(i.h * 0.36, i.w * 0.4, 1.6) };
    // Neben dem Text, darüber oder gar nicht: Der Text geht vor
    const fits = (m: Mark) => {
      const r = room(i, m);
      return fitSize((z) => blocks(i, z), r.w * 0.93 * PT_PER_CM, r.h * PT_PER_CM, MIN, MIN, look.font).fits;
    };
    const mark = !icon ? undefined : i.zone ? beside : (i.w > i.h * 2 ? [beside, above] : [above, beside]).find(fits);
    marks.set(i, mark);
    return mark;
  };
  const room = (i: Item, ic: Mark = iconBox(i)) => {
    const [fw, fh] = SHAPES[i.shape].text;
    const pad = i.shape === 'text' ? 0 : fw < 1 ? 0 : Math.min(0.25, i.w * 0.06);
    // Etwas Luft: Der Editor misst knapper als wir
    const w = (i.w * fw - 2 * pad - (ic?.beside ? ic.size + 0.25 : 0)) * 0.96;
    return { pad, w, h: i.zone ? Math.max(0.1, Math.min(...items.filter((c) => c.parents[0] === i).map((c) => c.y)) - i.y - 0.25) : i.h * fh - 0.16 - (ic && !ic.beside ? ic.size + 0.15 : 0) };
  };
  const groups = new Map<string, Item[]>();
  for (const i of items) if (i.e.text) {
    const key = i.e.size || i.shape === 'text' ? `${i.id}` : auto ? '' : i.like;
    groups.set(key, [...(groups.get(key) ?? []), i]);
  }
  const sizes = new Map<Item, number>();
  const small: string[] = [];
  const tiny = new Map<Item, number>();
  /** Fehlt Platz, wächst das Element in die freie Umgebung hinein */
  const need = (i: Item) => {
    const [fw, fh] = SHAPES[i.shape].text;
    const text = blocks(i, MIN);
    const r = room(i);
    const wide = Math.max(...text.map((b) => longestWord(b.text, b.size, look.font, b.bold) + (b.indent ?? 0))) / PT_PER_CM * 1.06;
    const w = Math.max(i.w, (wide / 0.96 + 2 * r.pad) / fw);
    const h = (textHeight(text, Math.max(r.w, wide) * PT_PER_CM, look.font) / PT_PER_CM + 0.2) / fh;
    return { w, h: i.zone ? i.h : Math.max(i.h, h) };
  };
  const grow = (i: Item) => {
    const n = need(i);
    // In einem Bereich bleibt die Zeile mit seinem Titel frei
    const p = i.parents[0];
    const head = p?.e.text ? 0.6 : 0;
    const inside = p ? { x: p.x, y: p.y + head, w: p.w, h: p.h - head } : area;
    for (const [pos, size, other, span] of [['x', 'w', 'y', 'h'], ['y', 'h', 'x', 'w']] as const) {
      const want = n[size] - i[size];
      if (want <= 0) continue;
      const beside = items.filter((o) => o !== i && !i.parents.includes(o) && o[other] < i[other] + i[span] && o[other] + o[span] > i[other]);
      const air = 0.2;
      const before = Math.min(i[pos] - inside[pos] - (i.parents[0] ? air : 0), ...beside.filter((o) => o[pos] + o[size] <= i[pos] + 0.05).map((o) => i[pos] - o[pos] - o[size] - air));
      const after = Math.min(inside[pos] + inside[size] - (i.parents[0] ? air : 0) - i[pos] - i[size], ...beside.filter((o) => o[pos] >= i[pos] + i[size] - 0.05).map((o) => o[pos] - i[pos] - i[size] - air));
      const each = Math.max(0, Math.min(before, after, want / 2));
      const left = each + Math.max(0, Math.min(before - each, want - 2 * each - Math.max(0, after - each)));
      const right = Math.max(0, Math.min(after, want - left));
      i[pos] -= left;
      i[size] += left + right;
    }
    marks.delete(i);
  };
  for (const g of groups.values()) {
    const all = g.map((i) => {
      const fit = (max: number) => {
        const r = room(i);
        return fitSize((z) => blocks(i, z), r.w * PT_PER_CM, r.h * PT_PER_CM, max, least, look.font);
      };
      let least = MIN;
      const max = Math.max(MIN, Math.min(60, num(i.e.size) || (i.zone ? 14 : auto ? auto : lines(i).length > 1 && /^[-+~≈]?\d[\d.,]*\s?\S{0,4}(\s\S{1,3})?$/.test(lines(i)[0]!) ? 32 : MAX)));
      let f = fit(max);
      if (!f.fits && !i.zone) {
        grow(i);
        f = fit(max);
      }
      // Ehe ein Wort zerbricht, wird die Schrift dieses einen Elements noch etwas kleiner
      if (!f.fits && !i.zone) {
        least = TINY;
        const own = fit(TINY + 1);
        if (own.fits) {
          tiny.set(i, own.size);
          return MIN;
        }
      }
      if (!f.fits) {
        const n = need(i);
        const up = (v: number) => Math.ceil(v / unit / 5) * 5;
        small.push(i.zone ? `„${i.name}“ (oben ${up(textHeight(blocks(i, MIN), room(i).w * PT_PER_CM, look.font) / PT_PER_CM + 0.35)} frei lassen)` : `„${i.name}“ (braucht ${up(n.w)} × ${up(n.h)})`);
      }
      return f.size;
    });
    g.forEach((i) => sizes.set(i, tiny.get(i) ?? Math.min(...all)));
  }

  if (small.length) t.warn(`Zu wenig Platz für den Text: ${small.slice(0, 8).join(', ')}. ${auto ? 'Texte kürzen oder auf zwei Folien verteilen.' : spec.connect?.length && !items.some((i) => i.zone) ? 'Einfachste Lösung: x, y, w und h bei allen Elementen weglassen, dann ordnet die App alles passend an.' : 'Elemente vergrößern oder Text kürzen.'}`);

  const draw = (i: Item) => {
    const { e } = i;
    const border = known(e.line);
    const line = border ? { color: border, width: 1.5 } : i.fill === look.paper && i.parents.length ? { color: HAIRLINE, width: 0.75 } : undefined;
    const picture = !!(e.image || e.chart || e.table);
    const color = ink(i);
    const ic = iconBox(i);
    const r = room(i);
    const size = sizes.get(i) ?? MAX;
    const align = ({ left: 'l', center: 'ctr', right: 'r' } as const)[e.align as 'left'] ?? (i.zone || i.shape === 'text' || ic?.beside || lines(i).some((x) => /^[-•]\s/.test(x)) ? 'l' : 'ctr');
    const paras: Para[] = blocks(i, size).map((b, k) => ({ text: e.text!.includes('**') ? (e.text!.split('\n').map((s) => s.trim()).filter(Boolean)[k] ?? b.text).replace(/^[-•]\s/, '') : b.text.replace(/^[-•]\s/, ''), size: b.size, bold: b.bold || undefined, color, align, bullet: !!b.indent }));
    if (i.fill || line || (e.text && !picture)) {
      const inside = SHAPES[i.shape].text[0] < 1 && i.shape !== 'chevron' && i.shape !== 'arrow';
      canvas.shape(i, {
        id: i.id, name: plain(e.text).split('\n')[0]?.slice(0, 40) || (i.zone ? 'Bereich' : 'Element'), geometry: i.shape === 'round' ? undefined : SHAPES[i.shape].prst, ...(i.shape === 'round' ? { radius: Math.min(0.35, i.h * 0.2) } : {}),
        fill: i.fill, line, dashed: !!e.dashed, text: picture ? undefined : paras, anchor: i.zone || (i.shape === 'text' && !ic) ? 't' : 'ctr',
        inset: [r.pad + (ic?.beside ? ic.size + 0.25 : 0), i.zone ? 0.18 : 0.05 + (ic && !ic.beside ? ic.size + 0.15 : 0), inside ? 0 : r.pad, 0.05],
      });
    }
    const inner = i.fill ? { x: i.x + 0.2, y: i.y + 0.2, w: i.w - 0.4, h: i.h - 0.4 } : i;
    if (e.chart) t.chart(e.chart, inner);
    else if (e.table) t.table(e.table, inner);
    else if (e.image) t.image(e.image, plain(e.text) || i.name, inner);
    else if (ic) {
      const text = textHeight(blocks(i, size), r.w * PT_PER_CM, look.font) / PT_PER_CM;
      const [fw] = SHAPES[i.shape].text;
      const left = i.x + (i.w * (1 - fw)) / 2 + r.pad;
      const box = ic.beside ? { x: left, y: i.zone ? i.y + 0.18 : i.y + (i.h - ic.size) / 2 } : { x: i.x + (i.w - ic.size) / 2, y: i.y + (i.h - ic.size - 0.15 - text) / 2 };
      canvas.icon(ic.icon, { ...box, w: ic.size, h: ic.size }, color);
    } else if (e.icon && !e.text) {
      const icon = findIcon(e.icon);
      if (!icon) t.warn(`Das Symbol „${e.icon}“ gibt es nicht.`);
      else {
        const d = Math.min(i.w, i.h) * (i.fill ? 0.56 : 1);
        canvas.icon(icon, { x: i.x + (i.w - d) / 2, y: i.y + (i.h - d) / 2, w: d, h: d }, known(e.color) ? ink(i) : i.fill ? color : 'accent1');
      }
    }
  };

  const zones = items.filter((i) => i.zone).sort((a, b) => b.w * b.h - a.w * a.h);
  zones.forEach(draw);
  const wires = connect(spec.connect ?? [], items, t, known, ground);
  items.filter((i) => !i.zone).forEach(draw);
  const cost = wires.labels.reduce((n, l) => n + Math.max(0, l()), wires.cost);

  // ── Was sich überdeckt ──
  const solid = items.filter((i) => !i.zone);
  let told = 0;
  for (const [k, a] of items.entries()) for (const b of items.slice(k + 1)) {
    if (a.parents.includes(b) || b.parents.includes(a)) continue;
    // Kleine Marken dürfen auf einer Ecke sitzen, Bilder unter anderem liegen
    const least = Math.min(a.w * a.h, b.w * b.h);
    const badge = least < 1.6 || least * 12 < Math.max(a.w * a.h, b.w * b.h);
    if (a.e.image || b.e.image || badge || !(solid.includes(a) || solid.includes(b) || (a.zone && b.zone))) continue;
    if (overlap(a, b) > least * 0.08 && told++ < 4) t.warn(`„${a.name}“ und „${b.name}“ überlappen sich.`);
  }
  return { cramped: !auto && unit < (area.w / FREE.w) * 0.7, cost };
}

/** Angaben prüfen, auf die Folie umrechnen und Bereiche erkennen */
function place(spec: SlideSpec, area: Box, t: FreeTools, size?: number): { items: Item[]; unit: number; size?: number } {
  const items: Item[] = [];
  const list = (spec.elements ?? []).filter((e) => e && typeof e === 'object');
  if (size === undefined) list.forEach((e, i) => { if (placed(e)) list[i] = { ...measured(e, area, t), ...Object.fromEntries(Object.entries(e).filter(([k, v]) => !['w', 'h'].includes(k) || num(v) > 0)) } as SlideElement; });
  for (const [n, raw] of list.entries()) {
    const e = { ...raw, x: num(raw?.x), y: num(raw?.y), w: num(raw?.w), h: num(raw?.h) };
    const name = plain(e.text).split('\n')[0]?.slice(0, 40) || e.id || e.icon || `Element ${n + 1}`;
    if (![e.x, e.y, e.w, e.h].every(Number.isFinite) || e.w <= 0 || e.h <= 0) {
      t.warn(`„${name}“ fehlt: Gib x und y bei allen Elementen an oder bei keinem.`);
      continue;
    }
    const key = String(e.shape ?? '').toLowerCase();
    const shape = (key in SHAPES ? key : ALIAS[key]) as Shape | undefined;
    if (e.shape && !shape) t.warn(`Die Form „${e.shape}“ gibt es nicht, „${name}“ ist ein Kasten. Möglich: ${Object.keys(SHAPES).join(', ')}.`);
    items.push({ e, name, like: `${shape}|${Math.round(e.w)}|${Math.round(e.h)}`, shape: shape ?? 'round', x: e.x, y: e.y, w: e.w, h: e.h, id: 0, zone: false, parents: [] });
  }
  if (!items.length) return { items, unit: 1 };

  for (const i of items) {
    i.parents = items.filter((o) => o !== i && !o.e.image && !o.e.chart && !o.e.table && o.shape !== 'text' && o.w * o.h > i.w * i.h * 1.25 && holds(o, i, 4)).sort((a, b) => a.w * a.h - b.w * b.h);
  }
  for (const i of items) for (const p of i.parents) if (!(i.shape === 'text' && !p.e.text) && !(!i.e.text && i.e.icon)) p.zone = true;
  for (const i of items) if (i.zone) i.like += '|zone';
  // Fast ausgerichtete Mitten genau ausrichten, sonst bekämen Verbinder kleine Knicke
  const solid = items.filter((i) => !i.zone);
  for (const axis of ['x', 'y'] as const) {
    const span = axis === 'x' ? 'w' : 'h';
    solid.forEach((i, k) => {
      const c = i[axis] + i[span] / 2;
      const to = solid.slice(0, k).find((o) => Math.abs(o[axis] + o[span] / 2 - c) <= 7);
      if (to) i[axis] = to[axis] + to[span] / 2 - i[span] / 2;
    });
  }

  // Verbundene, die nur ein wenig versetzt stehen, bekommen dieselbe Mitte
  const wanted = (ref: unknown) => solid.find((i) => i.e.id !== undefined && String(i.e.id) === String(ref));
  if (size === undefined) for (const c of spec.connect ?? []) for (const from of [c?.from].flat()) for (const to of [c?.to].flat()) {
    const [a, b] = [wanted(from), wanted(to)];
    if (!a || !b || a === b) continue;
    for (const axis of ['x', 'y'] as const) {
      const span = axis === 'x' ? 'w' : 'h';
      const c0 = (i: Item) => i[axis] + i[span] / 2;
      const off = c0(b) - c0(a);
      if (Math.abs(off) < 0.5 || Math.abs(off) > 30) continue;
      const free = (i: Item) => !solid.some((o) => o !== i && Math.abs(c0(o) - c0(i)) < 0.5);
      const move = free(b) ? b : free(a) ? a : undefined;
      if (!move) continue;
      const next = { ...move, [axis]: move[axis] + (move === b ? -off : off) };
      if (!solid.some((o) => o !== move && overlap(o, next) > overlap(o, move)) && move.parents.every((p) => holds(p, next, 4))) move[axis] = next[axis];
    }
  }

  const [l, top] = [Math.min(...items.map((i) => i.x)), Math.min(...items.map((i) => i.y))];
  const [w, h] = [Math.max(...items.map((i) => i.x + i.w)) - l, Math.max(...items.map((i) => i.y + i.h)) - top];
  const unit = area.w / FREE.w;
  // Unter dem Titel sitzt die Zeichnung mittig und füllt den Platz; auf der ganzen Folie gelten die Angaben genau
  const k = spec.full ? unit : Math.min(area.w / w, area.h / h, unit * 1.2);
  const [dx, dy] = spec.full ? [area.x, area.y] : [area.x + (area.w - w * k) / 2 - l * k, area.y + (area.h - h * k) * 0.4 - top * k];
  for (const i of items) {
    Object.assign(i, { x: i.x * k + dx, y: i.y * k + dy, w: i.w * k, h: i.h * k, id: t.canvas.next() });
    if (spec.full && (i.x < area.x - 0.3 || i.y < area.y - 0.3 || i.x + i.w > area.x + area.w + 0.3 || i.y + i.h > area.y + area.h + 0.3)) t.warn(`„${i.name}“ ragt über die Folie hinaus (Fläche 1000 × ${Math.floor(area.h / unit)}).`);
  }
  return { items, unit: k, size: size && Math.min(20, Math.max(MIN, Math.floor((size * k) / unit))) };
}

/** Fehlt nur die Größe, richtet sie sich nach dem Text */
function measured(e: SlideElement, area: Box, t: FreeTools): { w: number; h: number } {
  const unit = area.w / FREE.w;
  if (!e.text) return { w: 60, h: 60 };
  const size = num(e.size) || 14;
  const lines = glue(plain(e.text)).split('\n');
  const w = Math.min(8, Math.max(...lines.map((l) => longestWord(l.replace(/[\s\-–/]/g, '_'), size, t.look.font, true) / PT_PER_CM)) * 1.08 + (e.shape === 'text' ? 0.1 : 0.7)) + (e.icon ? 1.2 : 0);
  return { w: w / unit, h: (textHeight(lines.map((text) => ({ text, size })), w * PT_PER_CM, t.look.font) / PT_PER_CM + 0.4) / unit };
}

interface Layout {
  list: SlideElement[];
  size: number;
  /** Lesbarkeit: große Schrift, kein Verkleinern, keine weggelassenen Symbole */
  score: number;
  crowded: boolean;
}

/** Zeilen, die nur umbrochen sind, wieder zusammensetzen: „Nicht\nrelevant“ ist ein Ausdruck, kein Titel mit Untertitel */
const joined = (text: string): string => text.replace(/(\p{Ll})-\n(?=\p{Ll})/gu, '$1').replace(/([&+])\s*\n\s*/g, '$1 ').replace(/^(\S+)\n(?=\p{Ll}\S*$)/u, '$1 ');

/** Ohne Lage: Größe nach dem Text, Anordnung nach den Verbindungen. Liefert je Richtung die lesbarste Fassung. */
function layouts(spec: SlideSpec, area: Box, t: FreeTools): Layout[] {
  const list = (spec.elements ?? []).filter((e) => e && typeof e === 'object').map((e) => (e.text ? { ...e, text: joined(e.text) } : e));
  const connect = spec.connect ?? [];
  const { font } = t.look;
  const key = (s: unknown) => plain(String(s ?? '')).toLowerCase().replace(/\s+/g, ' ').trim();
  const ids = list.map((e, i) => key(e.id ?? e.text) || `#${i}`);
  const find = (ref: unknown) => ids.find((id) => id === key(ref)) ?? ids[list.findIndex((e) => key(e.text) === key(ref) || key(e.text?.split('\n')[0]) === key(ref))] ?? '';
  const parent = list.map((e, i) => (e.in === undefined ? -1 : list.findIndex((o, k) => k !== i && ids[k] === find(e.in))));
  // Bereiche, die sich im Kreis enthalten, gibt es nicht
  parent.forEach((_, i) => { const seen = new Set([i]); for (let p = parent[i]!; p >= 0; p = parent[p]!) { if (seen.has(p)) { parent[i] = -1; break; } seen.add(p); } });
  const kids = list.map((_, i) => parent.flatMap((p, k) => (p === i ? [k] : [])));
  const top = (id: string) => { let i = ids.indexOf(id); while (i >= 0 && parent[i]! >= 0) i = parent[i]!; return ids[i] ?? ''; };
  const wide = (s: string) => { const w = (x: string) => longestWord(x.replace(/[\s\-–/]/g, '_'), MIN, font) / PT_PER_CM + 0.3; return Math.min(w(s), ...split(s).map(([a, b]) => Math.max(w(a), w(b)))); };
  const all = connect.flatMap((c) => [c.from].flat().flatMap((from) => [c.to].flat().map((to) => ({ from: top(find(from)), to: top(find(to)), aside: !!c.dashed && !c.text, both: c.arrow === 'both', label: c.text ? wide(plain(c.text)) : 0 }))));
  // Mehrere Verbindungen zwischen denselben Bereichen zählen für die Anordnung einmal, brauchen aber mehr Platz
  const edges = all.filter((e, i) => e.from !== e.to && all.findIndex((o) => o.from === e.from && o.to === e.to) === i).map((e) => {
    const same = all.filter((o) => o.from === e.from && o.to === e.to);
    // Gleichrangig: in beide Richtungen verbunden und beide hängen an demselben Dritten
    const near = (id: string) => all.filter((o) => o.from !== o.to).flatMap((o) => (o.from === id ? [o.to] : o.to === id ? [o.from] : []));
    const peer = e.both && near(e.from).some((x) => x !== e.to && near(e.to).includes(x));
    return { ...e, peer, label: Math.max(...same.map((o) => o.label)) + (same.length > 1 && same.some((o) => o.label) ? 0.8 : 0) };
  });
  const wants = list.some((e) => e.icon && e.text);
  const textLine = (s: string, z: number) => longestWord(s.replace(/[\s\-–/]/g, '_'), z, font, true) / PT_PER_CM;
  type Way = { flow: Flow; rows: number; stack: 'auto' | 'one' | 'row' };
  type Try = { nodes: { x: number; y: number; w: number; h: number }[]; size: number; icons: boolean; scale: number; score: number };
  const attempt = ({ flow, rows, stack }: Way, size: number, wrap: number, icons: boolean, HEAD = 0.95): Try => {
    const nodes = list.map((e, i) => {
      const [fw, fh] = SHAPES[(ALIAS[String(e.shape)] ?? e.shape) as Shape]?.text ?? [1, 1];
      const text = glue(plain(e.text)).split('\n').map((s) => s.trim()).filter(Boolean).map((s, k, all) => ({ text: s, size: k ? Math.max(MIN, size - 2) : size, bold: !!e.bold || (!k && all.length > 1) }));
      const line = (s: string, z: number, bold: boolean) => longestWord(s.replace(/[\s\-–/]/g, '_'), z, font, bold) / PT_PER_CM;
      const word = Math.max(0, ...text.map((b) => longestWord(b.text, b.size, font, b.bold) / PT_PER_CM));
      const inner = Math.max(word, Math.min(fw < 0.7 ? wrap * 0.6 : wrap, Math.max(0, ...text.map((b) => line(b.text, b.size, b.bold))))) * 1.1 + 0.1;
      const icon = e.icon && icons ? 1.3 : 0;
      const w = Math.max(2.6, (inner + 0.6) / fw + (fw === 1 ? icon : 0));
      const h = Math.max(icon ? 1.5 : 1.1, (textHeight(text, inner * PT_PER_CM, font) / PT_PER_CM + 0.45) / fh);
      return { id: ids[i]!, w, h, x: 0, y: 0 };
    });
    // Bereiche von innen nach außen: Titel, darunter ihr Inhalt in einer oder mehr Spalten
    const PAD = 0.35;
    // Zwischen verbundenen Nachbarn bleibt Platz für Linie und Beschriftung
    const air = kids.map((k) => {
      const inner = connect.filter((c) => [c.from].flat().some((x) => k.some((i) => ids[i] === find(x))) && [c.to].flat().some((x) => k.some((i) => ids[i] === find(x))));
      const text = Math.max(0, ...inner.map((c) => (c.text ? wide(plain(c.text)) : 0)));
      return !inner.length ? { x: 0.3, y: 0.3 } : text ? { x: Math.max(1.4, text + 0.9), y: 1.1 } : { x: 1, y: 0.8 };
    });
    const cols = kids.map((k, i) => {
      if (stack !== 'auto') return stack === 'one' ? Math.min(1, k.length) : k.length;
      const h = Math.max(0, ...k.map((c) => nodes[c]!.h));
      return k.length && Math.ceil(k.length / Math.max(1, Math.floor((area.h / rows - HEAD) / (h + air[i]!.y))));
    });
    const sized = (i: number): void => {
      const k = kids[i]!;
      if (!k.length) return;
      k.forEach(sized);
      const lines = Math.ceil(k.length / cols[i]!);
      const n = nodes[i]!;
      const title = textLine(plain(list[i]!.text), Math.min(14, size)) + 0.8;
      n.w = Math.max(title, cols[i]! * Math.max(...k.map((c) => nodes[c]!.w)) + air[i]!.x * (cols[i]! - 1) + 2 * PAD);
      n.h = HEAD + lines * Math.max(...k.map((c) => nodes[c]!.h)) + air[i]!.y * (lines - 1) + PAD;
    };
    const natural = nodes.map((n) => n.w);
    const outer = nodes.filter((_, i) => parent[i]! < 0);
    nodes.forEach((_, i) => { if (parent[i]! < 0) sized(i); });
    const whole = arrange(outer, edges, area, rows, flow);
    const fill = (i: number): void => {
      const k = kids[i]!;
      if (!k.length) return;
      const n = nodes[i]!;
      const across = cols[i]!;
      const gap = air[i]!;
      const lines = Math.ceil(k.length / across);
      const w = (n.w - 2 * PAD - gap.x * (across - 1)) / across;
      const h = (n.h - HEAD - PAD - gap.y * (lines - 1)) / lines;
      k.forEach((c, m) => { Object.assign(nodes[c]!, { x: n.x + PAD + (m % across) * (w + gap.x), y: n.y + HEAD + Math.floor(m / across) * (h + gap.y), w, h }); fill(c); });
    };
    nodes.forEach((_, i) => { if (parent[i]! < 0) fill(i); });
    // In einer breiten Spalte würde eine Wolke zum Strich
    nodes.forEach((n, i) => { const most = Math.max(natural[i]! * 1.4, n.h * 2.6); if (list[i]!.shape === 'cloud' && n.w > most) Object.assign(n, { x: n.x + (n.w - most) / 2, w: most }); });
    const scale = Math.min(1, (area.w * 1.01) / whole.w, (area.h * 1.01) / whole.h);
    // Beim Verkleinern bleibt die Schrift der Bereichstitel lesbar groß, also braucht sie mehr Platz
    if (scale < 0.97 && HEAD === 0.95 && parent.some((p) => p >= 0)) return attempt({ flow, rows, stack }, size, wrap, icons, Math.min(1.5, 0.95 / scale));
    // Große Schrift ist gut, Umbrechen und weggelassene Symbole kosten etwas
    return { nodes, size, icons, scale, score: size * scale - (scale < 1 ? 1.5 : 0) - Math.max(0, 11 - size * scale) * 2 - (rows - 1) * 1.5 - (flow === 'right' ? 0 : flow === 'down' ? 1.2 : 2.2) - whole.back * 7 - (wants && !icons ? 1.8 : 0) };
  };
  const flows: [Flow, number][] = [['right', 1], ['right', 2], ['right', 3], ['down', 1], ['up', 1]];
  const ways: Way[] = flows.flatMap(([flow, rows]) => (parent.some((p) => p >= 0) ? (['auto', 'one', 'row'] as const) : (['auto'] as const)).map((stack) => ({ flow, rows, stack })));
  const best = ways.map((way) => [16, 14, 13, 12].flatMap((size) => [5.5, 4.2, 3.2].flatMap((wrap) => (wants ? [true, false] : [true]).map((icons) => attempt(way, size, wrap, icons)))).reduce((a, b) => (b.score > a.score ? b : a)));
  const unit = area.w / FREE.w;
  const seen = new Set<string>();
  const found = best.sort((a, b) => b.score - a.score).filter((l) => { const k = l.nodes.map((n) => [n.x, n.y, n.w, n.h].map((v) => v.toFixed(1)).join()).join(';'); return !seen.has(k) && !!seen.add(k); });
  // Bilder und Diagramme landen beim Zeichnen schon in der Datei, da gibt es keinen zweiten Versuch
  return found.slice(0, list.some((e) => e.image || e.chart || e.table) ? 1 : 8).map(({ nodes, size, icons, scale, score }) => ({
    size, score, crowded: size * scale < 9,
    list: list.map((e, i) => { const n = nodes[i]!; return { ...e, icon: icons || !e.text ? e.icon : undefined, x: n.x / unit, y: n.y / unit, w: n.w / unit, h: n.h / unit }; }),
  }));
}

// ───────────── Verbinder ─────────────

interface Route {
  points: Point[];
  kind: 'straightConnector1' | 'bentConnector2' | 'bentConnector3';
  dock?: [Side, Side];
  /** Lage des Knicks zwischen Anfang (0) und Ende (1) */
  share?: number;
  cost: number;
}
interface Used {
  points: Point[];
  from: Item;
  to: Item;
  text?: string;
}
const LINE = 1.75;
/** Notgröße, wenn sonst ein Wort zerbricht oder eine Beschriftung etwas verdeckt */
const TINY = 9;
const AWAY = 0.75;

function connect(list: SlideConnection[], items: Item[], t: FreeTools, known: (c?: string) => Color | undefined, ground: (i: Item) => Color): { labels: (() => number)[]; cost: number } {
  const norm = (s: unknown) => plain(String(s ?? '')).toLowerCase().replace(/\s+/g, ' ').trim();
  const find = (ref: unknown) => items.find((i) => i.e.id !== undefined && norm(i.e.id) === norm(ref)) ?? items.find((i) => norm(i.e.text) === norm(ref) || norm(i.name) === norm(ref));
  const pairs = list.flatMap((c) => [c.from].flat().flatMap((from) => [c.to].flat().map((to) => ({ c, from, to }))));
  const obstacles = (a: Item, b: Item) => items.filter((i) => i !== a && i !== b && !i.zone && !(i.shape === 'text' && !i.fill && !i.e.text) && !a.parents.includes(i) && !b.parents.includes(i) && !i.parents.includes(a) && !i.parents.includes(b));
  // Gehen mehrere Linien vom selben Element aus, sollen sie möglichst gleich verlaufen (Organigramm)
  const habit = new Map<Item, string>();
  for (const a of new Set(pairs.map((p) => find(p.from)))) {
    const ends = pairs.filter((p) => find(p.from) === a && !(p.c.dashed && !p.c.text) && !(a?.shape === 'diamond' && p.c.text)).map((p) => find(p.to)).filter((b): b is Item => !!b && b !== a);
    if (!a || ends.length < 2) continue;
    const ways = ends.map((b) => new Set(routes(a, b).filter((r) => r.dock && r.kind !== 'bentConnector2' && penalty(r, a, b, obstacles(a, b), []) < 1000).map((r) => r.dock!.join(''))));
    const all = ['bt', 'rl', 'tb', 'lr', 'll', 'rr'].filter((d) => ways.every((w) => w.has(d)));
    if (all.length) habit.set(a, all[0]!);
  }
  const used: Used[] = [];
  const placed: Box[] = [];
  const labels: (() => number)[] = [];
  const titles = items.filter((i) => i.zone && i.e.text).map((z) => titleBox(z, t));
  let sum = 0;
  for (const { c, from, to } of pairs) {
    const [a, b] = [find(from), find(to)];
    if (!a || !b || a === b) {
      t.warn(`Verbindung ${from} → ${to}: ${a && b ? 'Anfang und Ende sind dasselbe Element' : `„${a ? to : from}“ gibt es nicht`}. Nutze die id der Elemente.`);
      continue;
    }
    if (a.parents.includes(b) || b.parents.includes(a)) {
      t.warn(`Verbindung ${from} → ${to}: Das eine liegt im anderen, die Verbindung fehlt.`);
      continue;
    }
    const others = obstacles(a, b);
    // Durch einen Bereich, zu dem keines der beiden gehört, nur wenn es nicht anders geht
    const foreign = items.filter((i) => i.zone && i !== a && i !== b && !a.parents.includes(i) && !b.parents.includes(i));
    // Gehen viele beschriftete Linien ab, knicken sie früh, damit jede Beschriftung am eigenen Ende Platz hat
    const many = !!c.text && a.shape !== 'diamond' && pairs.filter((p) => find(p.from) === a && p.c.text).length > 2;
    const shared = pairs.filter((p) => find(p.to) === b || find(p.from) === a).length > 1;
    const best = routes(a, b).map((r) => {
      const l = legs(r.points);
      const cost = r.cost + penalty(r, a, b, others, used, c.text) + foreign.filter((z) => l.some((x) => hits(x, z, -0.25))).length * 15 + titles.filter((z) => l.some((x) => hits(x, z))).length * 8
        // Laufen mehrere Linien an einem Element zusammen, sehen rechte Winkel ruhiger aus
        + (!r.dock && shared ? 6 : 0);
      return { ...r, cost, rank: cost - (r.dock && habit.get(a) === r.dock.join('') ? 20 : 0) - (many && r.share === 0.3 ? 4 : 0) };
    }).sort((p, q) => p.rank - q.rank)[0];
    if (!best) {
      t.warn(`Verbindung ${from} → ${to}: Die Elemente liegen zu dicht beieinander. Mindestens 40 Abstand lassen.`);
      continue;
    }
    if (best.cost >= 1000) t.warn(`Die Verbindung „${a.name}“ → „${b.name}“ läuft durch ein anderes Element. Elemente anders anordnen.`);
    // Länge zählt weniger als Knicke und Kreuzungen
    sum += Math.min(best.cost, 200) - legs(best.points).reduce((n, [p, q]) => n + Math.hypot(p[0] - q[0], p[1] - q[1]), 0) * 0.7;
    used.push({ points: best.points, from: a, to: b, text: c.text });
    const color = known(c.color) ?? t.look.muted;
    const end = (i: Item, s: Side | undefined) => {
      const dock = s && SHAPES[i.shape].dock;
      return dock ? { id: i.id, idx: dock[['t', 'l', 'b', 'r'].indexOf(s)]! } : undefined;
    };
    const arrow = c.arrow ?? 'end';
    t.canvas.raw((id) => connectorXml(id, best, { from: end(a, best.dock?.[0]), to: end(b, best.dock?.[1]), color, dashed: !!c.dashed, head: arrow === 'both', tail: arrow !== 'none' }));
    // Eine Beschriftung für mehrere Ziele steht nur einmal, am gemeinsamen Stück
    const again = pairs.some((p) => p.c === c && (p.from !== from || p.to !== to) && used.slice(0, -1).some((u) => u.from === find(p.from) && u.to === find(p.to)) && (p.from === from || p.to === to));
    if (c.text && !again) labels.push(() => label(plain(c.text), best.points, items, t, ground, used, placed));
  }
  return { labels, cost: sum };
}

/** Alle sinnvollen Wege von a nach b */
function routes(a: Item, b: Item): Route[] {
  const site = (i: Item, s: Side): Point => (s === 't' ? [i.x + i.w / 2, i.y] : s === 'b' ? [i.x + i.w / 2, i.y + i.h] : s === 'l' ? [i.x, i.y + i.h / 2] : [i.x + i.w, i.y + i.h / 2]);
  const out: Route[] = [];
  const add = (points: Point[], kind: Route['kind'], dock: Route['dock'], extra: number, share?: number) => {
    const length = points.slice(1).reduce((n, p, i) => n + Math.abs(p[0] - points[i]![0]) + Math.abs(p[1] - points[i]![1]), 0);
    out.push({ points, kind, dock, share, cost: length + (points.length - 2) * 1.5 + extra });
  };
  const near = 0.5;
  for (const [s, e, axis] of [['r', 'l', 0], ['l', 'r', 0], ['b', 't', 1], ['t', 'b', 1]] as [Side, Side, 0 | 1][]) {
    const [p, q] = [site(a, s), site(b, e)];
    const gap = (q[axis] - p[axis]) * (s === 'r' || s === 'b' ? 1 : -1);
    if (gap < near) continue;
    if (Math.abs(q[1 - axis]! - p[1 - axis]!) < 0.03) add([p, q], 'straightConnector1', [s, e], 0);
    else {
      for (const share of [0.5, 0.3, 0.7]) {
        const m = p[axis] + (q[axis] - p[axis]) * share;
        add(axis ? [p, [p[0], m], [q[0], m], q] : [p, [m, p[1]], [m, q[1]], q], 'bentConnector3', [s, e], share === 0.5 ? 0 : 2, share);
      }
    }
  }
  for (const s of ['r', 'l'] as Side[]) for (const e of ['t', 'b'] as Side[]) for (const turn of [false, true]) {
    // erst waagerecht, dann senkrecht; umgekehrt, wenn der Weg bei b waagerecht beginnt
    const [p, q] = turn ? [site(b, s), site(a, e)] : [site(a, s), site(b, e)];
    if ((q[0] - p[0]) * (s === 'r' ? 1 : -1) < near || (q[1] - p[1]) * (e === 't' ? 1 : -1) < near) continue;
    const points: Point[] = [p, [q[0], p[1]], q];
    add(turn ? points.reverse() : points, 'bentConnector2', turn ? [e, s] : [s, e], 4);
  }
  // Außen herum, auf derselben Seite hinaus und wieder hinein
  for (const s of ['b', 't', 'r', 'l'] as Side[]) {
    const [p, q] = [site(a, s), site(b, s)];
    const axis = s === 'b' || s === 't' ? 1 : 0;
    if (Math.abs(p[1 - axis]! - q[1 - axis]!) < 0.5) continue;
    // Seitlich reicht weniger Abstand: Dort laufen die Linien zu Listen
    for (const away of axis ? [AWAY] : [AWAY, 0.4]) {
      const out = s === 'b' || s === 'r' ? Math.max(p[axis], q[axis]) + away : Math.min(p[axis], q[axis]) - away;
      add(axis ? [p, [p[0], out], [q[0], out], q] : [p, [out, p[1]], [out, q[1]], q], 'bentConnector3', [s, s], 6);
    }
  }
  // Zu runden Formen führt eine schräge Linie am natürlichsten
  if ([a, b].some((i) => i.shape === 'circle' || i.shape === 'cloud')) {
    const [p, q] = [mid(a), mid(b)];
    const docked = (i: Item, to: Point): Point => (i.shape === 'circle' || i.shape === 'cloud' ? edge(i, to) : Math.abs(to[0] - mid(i)[0]) * i.h > Math.abs(to[1] - mid(i)[1]) * i.w ? site(i, to[0] > mid(i)[0] ? 'r' : 'l') : site(i, to[1] > mid(i)[1] ? 'b' : 't'));
    const [from, to] = [docked(a, q), docked(b, p)];
    if (Math.hypot(from[0] - to[0], from[1] - to[1]) > near && Math.min(Math.abs(p[0] - q[0]), Math.abs(p[1] - q[1])) > 0.03) out.push({ points: [from, to], kind: 'straightConnector1', cost: Math.hypot(from[0] - to[0], from[1] - to[1]) });
  }
  return out;
}

/** Wo die Linie von der Mitte zu p den Rand der Form schneidet */
function edge(i: Item, p: Point): Point {
  const [cx, cy] = mid(i);
  const [dx, dy] = [p[0] - cx, p[1] - cy];
  const k = i.shape === 'circle' || i.shape === 'cloud' ? 1 / Math.hypot(dx / (i.w / 2), dy / (i.h / 2)) : i.shape === 'diamond' ? 1 / (Math.abs(dx) / (i.w / 2) + Math.abs(dy) / (i.h / 2)) : 1 / Math.max(Math.abs(dx) / (i.w / 2), Math.abs(dy) / (i.h / 2));
  return [cx + dx * k, cy + dy * k];
}

const legs = (points: Point[]) => points.slice(1).map((q, i) => [points[i]!, q] as [Point, Point]);

/** Strecke und Kasten, der etwas kleiner angenommen wird, damit bloßes Berühren nicht zählt */
function hits([p, q]: [Point, Point], b: Box, shrink = 0.08): boolean {
  let [lo, hi] = [0, 1];
  for (const axis of [0, 1] as const) {
    const [min, max] = axis ? [b.y + shrink, b.y + b.h - shrink] : [b.x + shrink, b.x + b.w - shrink];
    const d = q[axis] - p[axis];
    if (Math.abs(d) < 1e-6) {
      if (p[axis] <= min || p[axis] >= max) return false;
      continue;
    }
    const [u, v] = [(min - p[axis]) / d, (max - p[axis]) / d];
    lo = Math.max(lo, Math.min(u, v));
    hi = Math.min(hi, Math.max(u, v));
  }
  return lo < hi;
}

function penalty(r: Route, a: Item, b: Item, others: Item[], used: Used[], text?: string): number {
  let n = 0;
  const mine = legs(r.points);
  for (const o of others) if (mine.some((l) => hits(l, o, -0.12))) n += 1000;
  // Nach außen Geführtes darf nicht durch die eigenen Enden zurück
  if (r.dock) for (const o of [a, b]) if (mine.some((l) => hits(l, o))) n += 1000;
  for (const u of used) {
    const shared = u.from === a || u.to === b;
    for (const l of mine) for (const m of legs(u.points)) {
      const along = ([0, 1] as const).find((x) => Math.abs(l[0][x] - l[1][x]) < 0.02 && Math.abs(m[0][x] - m[1][x]) < 0.02 && Math.abs(l[0][x] - m[0][x]) < 0.12);
      if (along !== undefined) {
        const x = 1 - along;
        const common = Math.min(Math.max(l[0][x]!, l[1][x]!), Math.max(m[0][x]!, m[1][x]!)) - Math.max(Math.min(l[0][x]!, l[1][x]!), Math.min(m[0][x]!, m[1][x]!));
        if (common > 0.1) n += !shared ? 30 : u.from === a ? (text && u.text && text !== u.text && a.shape === 'diamond' ? 6 : 0) : 3;
      } else if (!shared && crosses(l, m)) n += 6;
      // Stoßen fremde Linien aneinander, liest man sie als eine
      if (!shared && !crosses(l, m) && touches(l, m)) n += 20;
    }
  }
  return n;
}

/** Ein Ende oder Knick der einen Linie liegt auf der anderen (nur waagerechte und senkrechte Stücke) */
function touches(l: [Point, Point], m: [Point, Point]): boolean {
  const flat = ([p, q]: [Point, Point]) => Math.abs(p[0] - q[0]) < 0.02 || Math.abs(p[1] - q[1]) < 0.02;
  const box = ([p, q]: [Point, Point]): Box => ({ x: Math.min(p[0], q[0]) - 0.08, y: Math.min(p[1], q[1]) - 0.08, w: Math.abs(p[0] - q[0]) + 0.16, h: Math.abs(p[1] - q[1]) + 0.16 });
  return flat(l) && flat(m) && overlap(box(l), box(m)) > 0;
}

function crosses([a, b]: [Point, Point], [c, d]: [Point, Point]): boolean {
  const side = (p: Point, q: Point, r: Point) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
}

/** Alle Arten, einen Text auf zwei Zeilen zu verteilen: an Leerzeichen und nach einem Schrägstrich */
const split = (text: string): [string, string][] => [...text.matchAll(/\s+|(?<=\S\/)(?=\S)/g)].map((m) => [text.slice(0, m.index), text.slice(m.index + m[0].length)]);

/** Wo die Überschrift eines Bereichs steht */
const titleBox = (z: Item, t: FreeTools): Box => ({ x: z.x, y: z.y, w: Math.min(z.w, (longestWord(plain(z.e.text).replace(/[\s\-–/]/g, '_'), 14, t.look.font, true) / PT_PER_CM) * 1.1 + 0.4), h: Math.min(z.h, 0.9) });

/** Probiert Stellen entlang der Linie, darauf und daneben, ein- und zweizeilig, und nimmt die freieste */
function label(text: string, points: Point[], items: Item[], t: FreeTools, ground: (i: Item) => Color, used: Used[], placed: Box[]): number {
  const width = (s: string, size = MIN) => longestWord(s.replace(/[\s\-–/]/g, '_'), size, t.look.font) / PT_PER_CM + 0.3;
  const halves = split(text).sort((a, b) => Math.max(...a.map((x) => width(x))) - Math.max(...b.map((x) => width(x))))[0];
  const sizes = [MIN, TINY].flatMap((size) => [[text], ...(halves ? [halves] : [])].map((lines) => ({ lines, size }))).map(({ lines, size }) => {
    const w = Math.min(Math.max(...lines.map((x) => width(x, size))), 5);
    return { lines, size, w, h: textHeight(lines.map((l) => ({ text: l, size })), (w - 0.1) * PT_PER_CM, t.look.font) / PT_PER_CM + 0.08 };
  });
  const all = legs(points);
  const foreign = used.filter((u) => u.points !== points).flatMap((u) => legs(u.points));
  const zones = items.filter((i) => i.zone);
  // Auch die Überschrift eines Bereichs bleibt frei
  const solid: Box[] = [...items.filter((i) => !i.zone), ...zones.filter((z) => z.e.text).map((z) => titleBox(z, t))];
  const options = sizes.flatMap(({ lines, size, w, h }) => all.flatMap((leg, n) => [0.5, 0.35, 0.65, 0.22, 0.78].flatMap((at) => (['on', 'before', 'after'] as const).map((where) => {
    const [p, q] = leg;
    const flat = Math.abs(p[1] - q[1]) < 0.02;
    const steep = Math.abs(p[0] - q[0]) < 0.02;
    const [x, y] = [p[0] + (q[0] - p[0]) * at, p[1] + (q[1] - p[1]) * at];
    const side = where === 'on' ? 0 : where === 'before' ? -1 : 1;
    const box = { x: x - w / 2 + (flat ? 0 : side * (w / 2 + 0.06)), y: y - h / 2 + (flat ? side * (h / 2 + 0.06) : 0), w, h };
    const length = Math.hypot(p[0] - q[0], p[1] - q[1]);
    const along = flat ? w : steep ? h : Math.min(w, h);
    // Auf der Linie muss davor und dahinter noch etwas von ihr zu sehen sein
    const room = Math.min(at, 1 - at) * length - along / 2;
    const hidden = solid.reduce((m, i) => m + overlap(i, box), 0) / (w * h);
    const border = zones.filter((z) => overlap(z, box) > 0.02 && !holds(z, box, 0.02)).length;
    const off = box.x < 0.1 || box.y < 0.1 || box.x + w > t.look.slide.w - 0.1 || box.y + h > t.look.slide.h - 0.1;
    const cost = (off ? 150 : 0) + hidden * 120 + border * 5 + placed.reduce((m, b) => m + overlap(b, box), 0) / (w * h) * 120
      + [...foreign, ...all.filter((l) => l !== leg)].filter((l) => hits(l, box, 0)).length * 16
      + (side ? 2.5 + (!flat && !steep ? 6 : 0) + (where === 'after' && flat ? 0.4 : 0) + (along > length ? 2 : 0) : (room < 0.35 ? 14 : 0) + (t.look.flat || zones.some((z) => z.fill && holds(z, box, 0.02)) ? 0 : 20))
      + Math.abs(at - 0.5) * 3 + (lines.length - 1) * 1.2 + (size < MIN ? 5 : 0) + (n === 0 && all.length > 2 ? 1.5 : 0) - Math.min(length, 6) * 0.25;
    return { box, lines, size, hidden, on: !side, cost };
  }))));
  const best = options.reduce((a, b) => (b.cost < a.cost - 1e-6 ? b : a));
  const { box } = best;
  placed.push(box);
  if (best.hidden > 0.12) t.warn(`Für die Beschriftung „${text}“ ist zwischen den Elementen zu wenig Platz. Mehr Abstand lassen (etwa ${Math.ceil((sizes.at(-1)!.w + 1.2) / (t.look.body.w / FREE.w) / 10) * 10}) oder kürzer fassen.`);
  const zone = items.filter((i) => i.zone && holds(i, box, 0.1)).sort((a, b) => a.w * a.h - b.w * b.h)[0];
  const back = zone ? ground(zone) : t.look.paper;
  const color = contrast(t.look.hex(t.look.text), t.look.hex(back)) >= 4.5 ? t.look.text : inkOn(t.look.hex(back));
  t.canvas.shape(box, { name: 'Beschriftung', fill: best.on ? back : undefined, anchor: 'ctr', text: best.lines.map((l) => ({ text: l, size: best.size, align: 'ctr' as const, color })) });
  return best.cost;
}

/** Sucht Drehung und Spiegelung, mit der die Office-Form genau den gewünschten Weg nimmt */
function connectorXml(id: number, r: Route, o: { from?: { id: number; idx: number }; to?: { id: number; idx: number }; color: Color; dashed: boolean; head: boolean; tail: boolean }): string {
  const [s, e] = [r.points[0]!, r.points.at(-1)!];
  const center: Point = [(s[0] + e[0]) / 2, (s[1] + e[1]) / 2];
  const least = 12_700 / 360_000;
  let best = { off: Infinity, rot: 0, flipH: false, flipV: false, w: 0, h: 0, adj: 0.5 };
  for (const rot of r.kind === 'straightConnector1' ? [0] : [0, 90, 180, 270]) for (const flipH of [false, true]) for (const flipV of [false, true]) {
    const [dw, dh] = [Math.abs(e[0] - s[0]), Math.abs(e[1] - s[1])];
    let [w, h] = rot % 180 ? [dh, dw] : [dw, dh];
    if (r.kind === 'bentConnector3') w = Math.max(w, least);
    const cos = Math.round(Math.cos((rot * Math.PI) / 180));
    const sin = Math.round(Math.sin((rot * Math.PI) / 180));
    const map = ([x, y]: Point): Point => {
      const [u, v] = [(x - w / 2) * (flipH ? -1 : 1), (y - h / 2) * (flipV ? -1 : 1)];
      return [center[0] + u * cos - v * sin, center[1] + u * sin + v * cos];
    };
    let adj = 0.5;
    if (r.kind === 'bentConnector3') {
      // Lage des Mittelstücks aus dem ersten Knick zurückrechnen
      const [x, y] = [r.points[1]![0] - center[0], r.points[1]![1] - center[1]];
      adj = ((x * cos + y * sin) * (flipH ? -1 : 1) + w / 2) / w;
    }
    const path: Point[] = r.kind === 'straightConnector1' ? [[0, 0], [w, h]] : r.kind === 'bentConnector2' ? [[0, 0], [w, 0], [w, h]] : [[0, 0], [adj * w, 0], [adj * w, h], [w, h]];
    const off = path.reduce((n, p, i) => { const [x, y] = map(p); return n + Math.abs(x - r.points[i]![0]) + Math.abs(y - r.points[i]![1]); }, 0);
    if (off < best.off - 1e-6) best = { off, rot, flipH, flipV, w, h, adj };
  }
  const { rot, flipH, flipV, w, h, adj } = best;
  const end = (tag: string, x?: { id: number; idx: number }) => (x ? `<a:${tag} id="${x.id}" idx="${x.idx}"/>` : '');
  return `<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="${id}" name="Verbinder ${id}"/><p:cNvCxnSpPr>${end('stCxn', o.from)}${end('endCxn', o.to)}</p:cNvCxnSpPr><p:nvPr/></p:nvCxnSpPr><p:spPr><a:xfrm${rot ? ` rot="${rot * 60_000}"` : ''}${flipH ? ' flipH="1"' : ''}${flipV ? ' flipV="1"' : ''}><a:off x="${emu(center[0] - w / 2)}" y="${emu(center[1] - h / 2)}"/><a:ext cx="${emu(w)}" cy="${emu(h)}"/></a:xfrm><a:prstGeom prst="${r.kind}"><a:avLst>${r.kind === 'bentConnector3' ? `<a:gd name="adj1" fmla="val ${Math.round(adj * 100_000)}"/>` : ''}</a:avLst></a:prstGeom><a:ln w="${Math.round(LINE * 12_700)}"><a:solidFill>${colorXml(o.color)}</a:solidFill>${o.dashed ? '<a:prstDash val="dash"/>' : ''}<a:round/>${o.head ? '<a:headEnd type="triangle"/>' : ''}${o.tail ? '<a:tailEnd type="triangle"/>' : ''}</a:ln></p:spPr></p:cxnSp>`;
}
