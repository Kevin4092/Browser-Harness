/**
 * Aus dem Inhalt einer Folie wird ihre Gestaltung: Karten, Kennzahlen, Abläufe, Vergleiche, Diagramme, Tabellen, Bilder.
 * Schriftgrößen richten sich nach dem Platz; was selbst klein nicht passt, wird gemeldet statt abgeschnitten.
 */
import type { ChartSpec, SlideItem, SlideSpec } from '@bh/agent-core';
import { type ChartStyle, cleanChart } from './chart-xml.js';
import { type Box, Canvas, type Color, type Para, PT_PER_CM } from './deck-xml.js';
import { HAIRLINE } from './deck-base.js';
import { contrast, inkOn } from './design.js';
import { drawFree } from './deck-free.js';
import { findIcon, guessIcon, type IconName } from './icons.js';
import { countLines, fitSize, glue, longestWord, plain, type TextBlock, textHeight } from './text-fit.js';

/** Gestaltung der Präsentation, in die gezeichnet wird (eigenes Design oder fremde Vorlage) */
export interface Look {
  dark: boolean;
  /** Fläche in der Farbe des Hintergrunds; flat = der Hintergrund ist einfarbig */
  paper: Color;
  flat: boolean;
  font: string;
  titleBold: boolean;
  titleFont: string;
  /** Fußzeile (ftr) und Foliennummer (sldNum), sofern das Layout sie vorsieht */
  foot: Set<string>;
  /** Fließtext auf dem Folienhintergrund */
  text: Color;
  /** Fläche hinter Karten */
  surface: Color;
  muted: Color;
  /** Echte Farbwerte, um lesbare Schrift zu wählen */
  hex(c: Color): string;
  /** Platz für Inhalt unter dem Titel */
  body: Box;
  slide: { w: number; h: number };
  /** Platzhalter der Vorlage, die es auf dem gewählten Layout gibt */
  title: Box | undefined;
  /** Größe und Fettung des Titels */
  titleSize: number;
  bodySize: number;
  own: boolean;
}

export interface Assets {
  chart(spec: ChartSpec, style: ChartStyle): string;
  image(name: string): { rel: string; width: number; height: number; photo: boolean };
}

export type LayoutKind = 'title' | 'section' | 'content' | 'titleOnly';
export interface Drawn {
  kind: LayoutKind;
  shapes: string;
  warnings: string[];
  /** ganze Folie frei gestaltet: ohne den Schmuck des eigenen Masters */
  bare?: boolean;
}

const ACCENTS = [1, 2, 3, 4, 5, 6].map((n) => `accent${n}`);
const GAP = 0.6;
/** Kleinste Schrift für Inhalte: darunter liest es im Raum niemand mehr */
const MIN = 14;

const list = <T>(v: T[] | T | undefined | null): T[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]).filter((x) => x !== undefined && x !== null && x !== ('' as unknown));
const TERM = /^\s*(?:\*\*)?([^:–.!?]{2,38}?)(?:\*\*)?\s*(?::|\s[–-])(?:\*\*)?\s+(\S.*)$/s;
/** „Phishing: gefälschte E-Mails“ → Karte mit Titel und Text */
function itemsFromBullets(bullets: string[]): SlideItem[] | undefined {
  const parts = bullets.map((b) => TERM.exec(b));
  return bullets.length >= 3 && bullets.length <= 6 && parts.every(Boolean) ? parts.map((m) => ({ title: plain(m![1]!).trim(), text: m![2]!.trim() })) : undefined;
}

/** Modelle legen Tabelle und Diagramm gern direkt auf die Folie statt unter table oder chart */
function lift(spec: SlideSpec): SlideSpec {
  const flat = spec as SlideSpec & Partial<NonNullable<SlideSpec['table']>> & Partial<ChartSpec>;
  const out = { ...spec };
  if (!out.table && Array.isArray(flat.rows) && flat.rows.length) out.table = Array.isArray(flat.header) ? { header: flat.header, rows: flat.rows } : { header: (flat.rows[0] as unknown[]).map(String), rows: flat.rows.slice(1) };
  if (!out.chart && Array.isArray(flat.series) && Array.isArray(flat.categories)) out.chart = { type: flat.type ?? 'column', categories: flat.categories, series: flat.series, unit: flat.unit, highlight: flat.highlight, stacked: flat.stacked };
  return out;
}

/** Angaben des Modells vereinheitlichen und ein passendes Layout wählen */
export function normalizeSlide(spec: SlideSpec, first: boolean): SlideSpec & { layout: NonNullable<SlideSpec['layout']>; missing?: string } {
  const s = lift(spec);
  const out = { ...s, title: plain(s.title), bullets: list(s.bullets).map(String), items: list(s.items).map((i) => (typeof i === 'string' ? itemsFromBullets([i, i, i])?.[0] ?? { title: i } : i)), columns: list(s.columns).map((c) => ({ ...c, bullets: list(c.bullets).map(String) })) };
  const known = ['title', 'section', 'bullets', 'cards', 'steps', 'stats', 'compare', 'chart', 'table', 'quote', 'image', 'closing', 'free'];
  let layout = known.includes(s.layout ?? '') ? s.layout : undefined;
  if (s.elements?.length) layout = 'free';
  if (!layout) {
    if (s.chart) layout = 'chart';
    else if (s.table) layout = 'table';
    else if (out.columns.length) layout = 'compare';
    else if (s.quote) layout = 'quote';
    else if (out.items.length) layout = out.items.every((i) => i.value) ? 'stats' : 'cards';
    else if (first && out.bullets.length <= 2) layout = 'title';
    else if (s.image) layout = 'image';
    else if (!out.bullets.length && !s.text) layout = 'section';
    else layout = 'bullets';
  }
  // Stichpunkte der Form „Begriff: Erklärung“ wirken als Karten besser als als Liste
  if (!s.layout && layout === 'bullets' && !s.text) {
    const items = itemsFromBullets(out.bullets);
    if (items) [layout, out.items, out.bullets] = ['cards', items, []];
  }
  if ((layout === 'cards' || layout === 'steps' || layout === 'stats') && !out.items.length && out.bullets.length) {
    out.items = out.bullets.map((b) => itemsFromBullets([b, b, b])?.[0] ?? { title: b });
    out.bullets = [];
  }
  if (layout === 'compare' && !out.columns.length) layout = out.items.length ? 'cards' : 'bullets';
  if ((layout === 'cards' || layout === 'steps' || layout === 'stats') && !out.items.length) layout = 'bullets';
  const need = { chart: 'chart mit type, categories und series', table: 'table mit header und rows', image: 'image mit einem Bildpfad', free: 'elements' } as Record<string, string>;
  const missing = layout && need[layout] && !s[(layout === 'free' ? 'elements' : layout) as 'chart' | 'table' | 'image'] ? `Für layout „${layout}“ fehlt ${need[layout]}; die Folie zeigt deshalb nur den Rest.` : undefined;
  if ((layout === 'chart' && !s.chart) || (layout === 'table' && !s.table) || (layout === 'image' && !s.image) || (layout === 'free' && !s.elements?.length)) layout = out.items.length ? 'cards' : 'bullets';
  if (layout === 'quote' && !s.quote) out.quote = s.text || out.bullets[0] || s.title;
  return { ...out, layout: layout!, missing };
}

export class SlidePainter {
  private c = new Canvas();
  /** Auf schmalen Vorlagen (4:3) rücken Abstände und Marken zusammen */
  private k: number;
  private pad: number;
  private warnings: string[] = [];

  constructor(private look: Look, private assets: Assets, private footer?: string) {
    this.k = Math.min(1, look.body.w / 30);
    this.pad = 0.75 * this.k;
  }

  private on(fill: Color): Color {
    return inkOn(this.look.hex(fill));
  }
  /** Akzentfarbe als Schrift nur, wenn sie sich vom Grund abhebt */
  private ink(accent: Color, ground: Color): Color {
    return contrast(this.look.hex(accent), this.look.hex(ground)) >= 3 ? accent : this.look.text;
  }
  private accent = (i: number): Color => `accent${(i % 6) + 1}`;
  private pt = (cm: number) => cm * PT_PER_CM;
  private height = (blocks: TextBlock[], w: number) => textHeight(blocks, this.pt(w), this.look.font) / PT_PER_CM;
  private fit(what: string, make: (size: number) => TextBlock[], w: number, h: number, max: number, min = MIN): number {
    const r = fitSize(make, this.pt(w), this.pt(h), max, min, this.look.font);
    if (!r.fits) this.warnings.push(`${what} ist zu lang und passt selbst in kleiner Schrift nicht. Kürzen oder auf zwei Folien verteilen.`);
    return r.size;
  }

  draw(s: ReturnType<typeof normalizeSlide>): Drawn {
    if (s.missing) this.warnings.push(s.missing);
    if (s.layout === 'title' || s.layout === 'closing' || s.layout === 'section') return this.cover(s);
    const { look } = this;
    if (s.layout === 'free' && s.elements) {
      // Den Titel als eigenes Element zu wiederholen ist überflüssig. In einer Vorlage gehört er an ihre Stelle.
      const same = (t?: string) => (t ?? '').replace(/[*\s]+/g, ' ').trim().toLowerCase();
      const words = new Set(same(s.title).split(' '));
      const head = s.elements.find((e) => e?.shape === 'text' && e.text && !e.text.includes('\n') && (same(e.text) === same(s.title) || (!look.own && s.full && Number(e.y) < 80 && (!s.title || same(e.text).split(' ').some((w) => w.length > 3 && words.has(w))))));
      if (head && (!s.full || !look.own)) s = { ...s, title: s.title || head.text!, elements: s.elements.filter((e) => e !== head) };
    }
    // Ordnet die App selbst an, bleibt der Titel stehen; Kopf, Rand und Logo einer Vorlage bleiben immer frei
    if (s.layout === 'free' && s.full && look.own && s.elements?.some((e) => e?.x !== undefined)) {
      this.free(s, { x: 0, y: 0, ...look.slide });
      return { kind: 'titleOnly', shapes: this.c.out.join(''), warnings: this.warnings, bare: look.own };
    }
    const title = look.title;
    if (title) {
      this.c.placeholder('type="title"', 'Titel', [{ text: s.title, ...this.titleSize(s.title, title) }]);
    } else this.c.placeholder('type="title"', 'Titel', [{ text: s.title }]);

    let area = { ...look.body };
    if (s.source) {
      const film = look.flat ? undefined : `${look.paper}+alpha:82000`;
      this.c.shape(
        { x: area.x, y: area.y + area.h - 0.65, w: area.w, h: 0.65 },
        { name: 'Quelle', ...(film ? { fill: film, radius: 0.12, inset: [0.16, 0.04, 0.16, 0.04] } : {}), text: [{ text: /^quelle/i.test(s.source) ? s.source : `Quelle: ${s.source}`, size: 10, color: film ? look.text : look.muted }], anchor: film ? 'ctr' : 'b' },
      );
      area.h -= 1;
    }
    const visual = s.layout === 'chart' || s.layout === 'table' || s.layout === 'image' ? s.layout : undefined;
    const lead = [s.subtitle, s.text].filter(Boolean).join('\n');
    // Text neben Diagramm, Tabelle oder Bild; sonst als Einleitung darüber
    const beside = !!visual && (!!s.bullets?.length || !!s.items?.length || lead.length > 90);
    if (lead && !beside && s.layout !== 'bullets' && s.layout !== 'quote') {
      const size = this.fit('Der einleitende Text', (n) => [{ text: lead, size: n }], area.w, 2.6, 18);
      const h = this.height([{ text: lead, size }], area.w) + 0.1;
      this.c.shape({ ...area, h }, { name: 'Einleitung', text: [{ text: lead, size, color: look.muted }] });
      area = { ...area, y: area.y + h + 0.5, h: area.h - h - 0.5 };
    }
    let kind: LayoutKind = 'titleOnly';
    if (beside) {
      const wide = visual === 'table' ? 0.62 : visual === 'image' ? 0.5 : 0.6;
      const w = (area.w - 1) * wide;
      const side = { ...area, w: area.w - 1 - w };
      if (s.items?.length) this.rows(s.items, side);
      else {
        this.body(s, side, lead);
        kind = 'content';
      }
      area = { ...area, x: area.x + area.w - w, w };
    }
    if (visual === 'chart') this.chart(s.chart!, area);
    else if (visual === 'table') this.table(s.table!, area);
    else if (visual === 'image') this.image(s.image!, s.title, area);
    else if (s.layout === 'free') this.free({ ...s, full: false }, area);
    else if (s.layout === 'cards') this.cards(s.items!, area);
    else if (s.layout === 'steps') this.steps(s.items!, area);
    else if (s.layout === 'stats') this.stats(s.items!, area);
    else if (s.layout === 'compare') this.compare(s.columns!, area);
    else if (s.layout === 'quote') this.quote(s, area);
    else {
      const picture = s.image ? { ...area, x: area.x + area.w * 0.58, w: area.w * 0.42 } : undefined;
      if (picture) this.image(s.image!, s.title, picture);
      // Reine Textfolien bekommen ein großes Symbol, wenn eines zum Thema passt
      const icon = !picture && this.look.own && (s.bullets?.length ?? 0) <= 6 ? guessIcon(s.title) ?? guessIcon((s.bullets ?? []).join(' ')) : undefined;
      if (icon) {
        const d = 9.4;
        const [x, y] = [area.x + area.w - d, area.y + (area.h - d) * 0.4];
        this.c.shape({ x, y, w: d, h: d }, { name: 'Kreis', geometry: 'ellipse', fill: this.look.surface });
        this.c.icon(icon, { x: x + d * 0.24, y: y + d * 0.24, w: d * 0.52, h: d * 0.52 }, 'accent1');
      }
      this.body(s, picture ? { ...area, w: area.w * 0.54 } : icon ? { ...area, w: area.w - 10.6 } : area, lead);
      kind = 'content';
    }
    if (s.layout !== 'cards' && s.layout !== 'steps' && s.layout !== 'stats' && !beside && s.items?.length) this.warnings.push('items wird bei diesem Layout nicht gezeigt.');
    return this.finish(kind);
  }

  private free(s: SlideSpec, area: Box): void {
    drawFree(s, area, {
      canvas: this.c, look: this.look, warn: (t) => this.warnings.push(t),
      chart: (c, b) => this.chart(c, b), table: (t, b) => this.table(t, b), image: (n, d, b) => this.image(n, d, b),
    });
  }

  /** Schriftgröße nur setzen, wenn der Titel in der Größe der Vorlage nicht passt */
  private titleSize(text: string, box: Box): { size?: number } {
    const { titleSize: max, titleBold: bold } = this.look;
    const { size, fits } = fitSize((n) => [{ text, size: n, bold }], this.pt(box.w - 0.5) * 0.95, this.pt(box.h), max, Math.min(20, max), this.look.titleFont);
    if (!fits) this.warnings.push('Der Titel ist zu lang. Kürzen, am besten auf höchstens 50 Zeichen.');
    return size < max ? { size } : {};
  }

  private finish(kind: LayoutKind): Drawn {
    if (kind !== 'title') {
      // Auf Vorlagen mit Bildhintergrund bekommt die Fußzeile eine dezente Hinterlegung, damit sie lesbar bleibt
      const film = this.look.flat ? undefined : `${this.look.paper}+alpha:82000`;
      const color = film ? this.look.text : undefined;
      if (this.footer && this.look.foot.has('ftr')) this.c.placeholder('type="ftr" sz="quarter" idx="11"', 'Fußzeile', [{ text: this.footer, ...(color ? { color } : {}) }], undefined, film);
      if (this.look.foot.has('sldNum')) this.c.slideNumber('type="sldNum" sz="quarter" idx="12"', film ? { fill: film, color } : undefined);
    }
    return { kind, shapes: this.c.out.join(''), warnings: this.warnings };
  }

  private cover(s: ReturnType<typeof normalizeSlide>): Drawn {
    const section = s.layout === 'section';
    const sub = [s.subtitle, s.text, ...(s.bullets ?? [])].filter(Boolean) as string[];
    if (this.look.own) {
      const [w, h, max] = section ? [21.6, 4.8, 40] : [20.4, 6.4, 44];
      const size = this.fit('Der Titel', (n) => [{ text: s.title, size: n, bold: true }], w, h, max, 26);
      if (!section && s.image) {
        const pic = this.assets.image(s.image);
        const b = { x: 20.6, y: 0, w: this.look.slide.w - 20.6, h: this.look.slide.h };
        this.c.picture(b, pic.rel, s.title, cropTo(pic, b));
      }
      const narrow = !section && s.image ? 17.4 : undefined;
      this.c.placeholder(section ? 'type="title"' : 'type="ctrTitle"', 'Titel', [{ text: s.title, ...(narrow ? { size: this.fit('Der Titel', (n) => [{ text: s.title, size: n, bold: true }], narrow, h, max, 24) } : size < max ? { size } : {}) }], narrow ? { x: 2.2, y: 3.4, w: narrow, h: 6.6 } : undefined);
      if (sub.length) {
        const box = section ? [19.6, 3.8] : [narrow ?? 19.2, 4];
        const n = this.fit('Der Untertitel', (z) => sub.map((t) => ({ text: t, size: z, before: 6 })), box[0]!, box[1]!, 22);
        this.c.placeholder(section ? 'type="body" idx="1"' : 'type="subTitle" idx="1"', 'Untertitel', sub.map((t, i) => ({ text: t, ...(n < 22 ? { size: n } : {}), ...(i ? { before: 6 } : {}) })), narrow ? { x: 2.2, y: 11.3, w: narrow, h: 4.2 } : undefined);
      }
    } else {
      this.c.placeholder(section ? 'type="title"' : 'type="ctrTitle"', 'Titel', [{ text: s.title, ...(this.look.title ? this.titleSize(s.title, this.look.title) : {}) }]);
      if (sub.length) this.c.placeholder(section ? 'type="body" idx="1"' : 'type="subTitle" idx="1"', 'Untertitel', sub.map((t) => ({ text: t })));
    }
    return this.finish(section ? 'section' : 'title');
  }

  /** Stichpunkte im Platzhalter der Vorlage */
  private body(s: SlideSpec, b: Box, lead: string): void {
    const bullets = s.bullets ?? [];
    const max = this.look.own ? this.look.bodySize : Math.max(this.look.bodySize, 20);
    const before = bullets.length > 5 ? 8 : 12;
    const size = this.fit('Der Text', (n) => [...(lead ? [{ text: lead, size: n }] : []), ...bullets.map((t) => ({ text: plain(t), size: n, before, indent: n * 1.5 }))], b.w - 0.6, b.h - 0.3, max);
    if (bullets.length > 7) this.warnings.push(`${bullets.length} Stichpunkte sind viel für eine Folie. Besser höchstens sechs, oder aufteilen.`);
    this.c.placeholder('idx="1"', 'Inhalt', [...(lead ? [{ text: lead, size } as Para] : []), ...bullets.map((text) => ({ text, size, bullet: true, before, mark: 'accent1' }))], b);
  }

  private icons(items: SlideItem[]): (IconName | undefined)[] {
    const own = items.map((i) => findIcon(i.icon) ?? guessIcon(i.title ?? '') ?? guessIcon(i.text ?? ''));
    // Lieber keine Symbole als eine lückenhafte Reihe
    return own.filter(Boolean).length * 2 > own.length ? own.map((i) => i ?? 'check') : own.map(() => undefined);
  }

  /** Rundes Feld mit Symbol oder Nummer */
  private badge(x: number, y: number, size: number, color: Color, icon: IconName | undefined, label: string): void {
    this.c.shape({ x, y, w: size, h: size }, { name: 'Marke', geometry: 'ellipse', fill: color, ...(icon ? {} : { anchor: 'ctr' as const, text: [{ text: label, size: Math.round(size * 11.5), bold: true, align: 'ctr' as const, color: this.on(color) }] }) });
    const k = size * 0.56;
    if (icon) this.c.icon(icon, { x: x + (size - k) / 2, y: y + (size - k) / 2, w: k, h: k }, this.on(color));
  }

  private itemBlocks = (i: SlideItem, size: number, up = 2): TextBlock[] => [
    ...(i.title ? [{ text: plain(i.title), size: size + up, bold: true }] : []),
    ...(i.text ? [{ text: plain(i.text), size, before: i.title ? 5 : 0 }] : []),
  ];
  private itemParas = (i: SlideItem, size: number, up = 2): Para[] => [
    ...(i.title ? [{ text: plain(i.title), size: size + up, bold: true, color: this.look.text, heading: true }] : []),
    ...(i.text ? [{ text: i.text, size, color: i.title ? this.look.muted : this.look.text, before: i.title ? 5 : 0 }] : []),
  ];

  private cards(all: SlideItem[], area: Box): void {
    if (all.length > 9) this.warnings.push(`${all.length} Karten sind zu viele für eine Folie, gezeigt werden 9. Auf mehrere Folien verteilen.`);
    const items = all.slice(0, 9);
    const icons = this.icons(items);
    const n = items.length;
    const options = ({ 1: [[1]], 2: [[2]], 3: [[3]], 4: [[4], [2, 2]], 5: [[3, 2]], 6: [[3, 3]], 7: [[4, 3]], 8: [[4, 4]], 9: [[3, 3, 3]] } as Record<number, number[][]>)[n]!;
    // Bei vier Karten nebeneinander nur, wenn der Text dort groß genug bleibt
    const plan = options.map((rows) => {
      const h = (area.h - GAP * (rows.length - 1)) / rows.length;
      const flat = rows.length > 1 && (area.w - GAP * (rows[0]! - 1)) / rows[0]! > h * 1.7;
      const mark = icons[0] || flat || rows.length < 3 ? (flat ? 1.7 : rows.length > 1 ? 1.4 : 1.9) * this.k : 0;
      let k = 0;
      const size = Math.min(...rows.map((cols) => {
        const w = (area.w - GAP * (cols - 1)) / cols - 2 * this.pad - (flat ? mark + 0.5 : 0);
        const part = items.slice(k, (k += cols));
        return Math.min(...part.map((i) => fitSize((z) => this.itemBlocks(i, z), this.pt(w), this.pt(h - 2 * this.pad + 0.2 - (flat ? 0 : mark + 0.4)), rows.length > 1 ? 18 : 20, this.k < 1 ? 12 : MIN - 1, this.look.font)).map((r) => (r.fits ? r.size : 0)));
      }));
      return { rows, flat, mark, size };
    }).sort((a, b) => Math.min(16, b.size) - Math.min(16, a.size))[0]!;
    if (!plan.size) this.warnings.push('Der Text der Karten ist zu lang. Je Karte höchstens etwa 100 Zeichen, oder auf zwei Folien verteilen.');
    const size = plan.size || 12;
    const { rows, flat, mark } = plan;
    const inner = (cols: number) => (area.w - GAP * (cols - 1)) / cols - 2 * this.pad - (flat ? mark + 0.5 : 0);
    let k = 0;
    const need = Math.max(...rows.map((cols) => Math.max(...items.slice(k, (k += cols)).map((i) => this.height(this.itemBlocks(i, size), inner(cols)))))) + 2 * this.pad + (flat ? 0 : mark + 0.4);
    const most = (area.h - GAP * (rows.length - 1)) / rows.length;
    const h = Math.min(most, Math.max(need * 1.15, rows.length === 1 ? 7.5 : flat ? 4.5 : 5.5));
    let y = area.y + (area.h - h * rows.length - GAP * (rows.length - 1)) * 0.3;
    k = 0;
    for (const cols of rows) {
      const w = (area.w - GAP * (cols - 1)) / cols;
      for (let i = 0; i < cols; i++, k++) {
        const x = area.x + i * (w + GAP);
        const color = this.accent(k);
        const left = flat ? this.pad + mark + 0.5 : this.pad;
        this.c.shape({ x, y, w, h }, { name: 'Karte', radius: 0.35, fill: this.look.surface, text: this.itemParas(items[k]!, size), anchor: flat ? 'ctr' : 't', inset: [left, flat ? 0.3 : this.pad + mark + 0.4, this.pad, flat ? 0.3 : 0.3] });
        if (mark) this.badge(x + this.pad, flat ? y + (h - mark) / 2 : y + this.pad, mark, color, icons[k], String(k + 1));
      }
      y += h + GAP;
    }
  }

  /** Schmale Karten untereinander, z. B. neben einem Diagramm */
  private rows(all: SlideItem[], area: Box): void {
    const items = all.slice(0, 5);
    if (all.length > 5) this.warnings.push('Neben Diagramm, Tabelle oder Bild haben höchstens fünf Einträge Platz.');
    const icons = this.icons(items);
    const mark = 1.3;
    const most = (area.h - 0.4 * (items.length - 1)) / items.length;
    const w = area.w - mark - 1.5;
    const shown = items.map((i) => (i.value ? { title: [i.value, i.title].filter(Boolean).join(' · '), text: i.text } : i));
    const size = Math.min(...shown.map((i) => this.fit(`„${plain(i.title).slice(0, 40)}“`, (z) => this.itemBlocks(i, z), w, most - 0.5, 18, MIN - 1)));
    const h = Math.min(most, Math.max(...shown.map((i) => this.height(this.itemBlocks(i, size), w))) + 0.9);
    let y = area.y + (area.h - h * items.length - 0.4 * (items.length - 1)) / 2;
    shown.forEach((i, k) => {
      this.c.shape({ ...area, y, h }, { name: 'Karte', radius: 0.3, fill: this.look.surface, text: this.itemParas(i, size), anchor: 'ctr', inset: [mark + 1, 0.2, 0.4, 0.2] });
      this.badge(area.x + 0.5, y + (h - mark) / 2, mark, this.accent(k), icons[k], String(k + 1));
      y += h + 0.4;
    });
  }

  private steps(all: SlideItem[], area: Box): void {
    if (all.length > 6) this.warnings.push(`${all.length} Schritte sind zu viele für eine Folie, gezeigt werden 6.`);
    const items = all.slice(0, 6);
    const n = items.length;
    const w = (area.w - GAP * (n - 1)) / n;
    const mark = 1.9;
    const pad = n > 4 ? 0.5 : this.pad;
    const date = (i: SlideItem): TextBlock[] => (i.value ? [{ text: i.value, size: 14, bold: true }] : []);
    const most = area.h - mark - 0.7;
    const size = Math.min(...items.map((i) => this.fit(`Schritt „${plain(i.title).slice(0, 40)}“`, (z) => [...date(i), ...this.itemBlocks(i, z)], w - 2 * pad, most - 1.2, 20, MIN - 1)));
    const h = Math.min(most, Math.max(7, Math.max(...items.map((i) => this.height([...date(i), ...this.itemBlocks(i, size)], w - 2 * pad))) + 1.8));
    const y = area.y + (area.h - h - mark - 0.7) * 0.35;
    this.c.shape({ x: area.x + w / 2, y: y + mark / 2 - 0.05, w: area.w - w, h: 0.1 }, { name: 'Linie', fill: HAIRLINE });
    items.forEach((i, k) => {
      const x = area.x + k * (w + GAP);
      const color = this.accent(0);
      this.badge(x + (w - mark) / 2, y, mark, color, i.icon ? findIcon(i.icon) : undefined, String(k + 1));
      this.c.shape({ x, y: y + mark + 0.7, w, h }, { name: 'Schritt', radius: 0.35, fill: this.look.surface, inset: [pad, 0.7, pad, 0.4], text: [...(i.value ? [{ text: i.value, size: 14, bold: true, color: this.ink(color, this.look.surface) }] : []), ...this.itemParas(i, size)] });
    });
  }

  private stats(all: SlideItem[], area: Box): void {
    if (all.length > 6) this.warnings.push('Höchstens sechs Kennzahlen je Folie, gezeigt werden 6.');
    const items = all.slice(0, 6).map((i) => (i.value ? { ...i, value: glue(i.value) } : i));
    const rows = items.length > 4 ? [3, items.length - 3] : [items.length];
    const most = (area.h - GAP * (rows.length - 1)) / rows.length;
    const width = (cols: number) => (area.w - GAP * (cols - 1)) / cols;
    const narrow = Math.min(...rows.map(width)) - 2 * this.pad;
    // Alle Zahlen gleich groß, auch die längste muss in eine Zeile passen
    let big = items.length > 4 ? 44 : 60;
    while (big > 22 && items.some((i) => countLines(i.value ?? '', big, this.pt(narrow), this.look.font, true) > (big > 34 ? 1 : 2) || longestWord(i.value ?? '', big, this.look.font, true) > this.pt(narrow))) big -= 2;
    const head = Math.max(...items.map((i) => this.height([{ text: i.value ?? '', size: big, bold: true }], narrow)));
    const size = Math.min(...items.map((i) => this.fit(`Kennzahl „${i.value ?? plain(i.title)}“`, (z) => this.itemBlocks(i, z), narrow, most - head - 1.6, 20, MIN - 1)));
    const need = Math.max(...items.map((i) => this.height(this.itemBlocks(i, size), narrow))) + head;
    const h = Math.min(most, Math.max(rows.length > 1 ? 5.8 : 9.5, need + 2));
    // Entweder alle Zahlen in Farbe oder keine
    const colored = items.every((_, i) => contrast(this.look.hex(this.accent(i)), this.look.hex(this.look.surface)) >= 2.6);
    let y = area.y + (area.h - h * rows.length - GAP * (rows.length - 1)) * 0.35;
    let k = 0;
    for (const cols of rows) {
      const w = width(cols);
      for (let i = 0; i < cols; i++, k++) {
        const it = items[k]!;
        const x = area.x + i * (w + GAP);
        const color = this.accent(k);
        this.c.shape({ x, y, w, h }, { name: 'Kennzahl', fill: this.look.surface, inset: [this.pad, Math.max(0.6, (h - need) * 0.42), this.pad, 0.3], text: [...(it.value ? [{ text: it.value, size: big, bold: true, color: colored ? color : this.look.text, heading: true }] : []), ...this.itemParas(it, size)] });
        this.c.shape({ x, y, w, h: 0.2 }, { name: 'Akzent', fill: color });
      }
      y += h + GAP;
    }
  }

  private compare(all: NonNullable<SlideSpec['columns']>, area: Box): void {
    if (all.length > 4) this.warnings.push('Höchstens vier Spalten je Folie, gezeigt werden 4.');
    const cols = all.slice(0, 4);
    const w = (area.w - GAP * (cols.length - 1)) / cols.length;
    const head = 1.7;
    const blocks = (c: (typeof cols)[number], z: number): TextBlock[] => c.bullets.map((t) => ({ text: plain(t), size: z, before: 9, indent: z * 1.2 }));
    const size = Math.min(...cols.map((c) => this.fit(`Spalte „${plain(c.title).slice(0, 40)}“`, (z) => blocks(c, z), w - 2 * this.pad, area.h - head - 1.4, 22)));
    const top = Math.min(...cols.map((c) => fitSize((z) => [{ text: plain(c.title), size: z, bold: true }], this.pt(w - 2 * this.pad - (c.icon ? 1.4 : 0)), this.pt(head - 0.3), 22, 14, this.look.font).size));
    const h = Math.min(area.h - head, Math.max(8.5, Math.max(...cols.map((c) => this.height(blocks(c, size), w - 2 * this.pad))) + 1.6));
    const y = area.y + (area.h - h - head) * 0.3;
    cols.forEach((c, k) => {
      const x = area.x + k * (w + GAP);
      const color = this.accent(k);
      const icon = findIcon(c.icon);
      this.c.shape({ x, y: y + head, w, h }, { name: 'Spalte', fill: this.look.surface, inset: [this.pad, 0.7, this.pad, 0.4], text: c.bullets.map((text, i) => ({ text, size, bullet: true, color: this.look.text, mark: this.ink(color, this.look.surface), ...(i ? { before: 9 } : {}) })) });
      this.c.shape({ x, y, w, h: head }, { name: 'Spaltenkopf', fill: color, anchor: 'ctr', inset: [this.pad + (icon ? 1.4 : 0), 0.1, this.pad, 0.1], text: [{ text: plain(c.title), size: top, bold: true, color: this.on(color), heading: true }] });
      if (icon) this.c.icon(icon, { x: x + this.pad, y: y + 0.4, w: 0.9, h: 0.9 }, this.on(color));
    });
  }

  private quote(s: SlideSpec, area: Box): void {
    const text = plain(s.quote).replace(/^[„"“»]+|[“"”«]+$/g, '');
    const x = area.x + 2.6;
    const w = area.w - 5;
    const size = this.fit('Das Zitat', (n) => [{ text, size: n, bold: true }], w, area.h - 3, 32, 20);
    const h = this.height([{ text, size, bold: true }], w) + 0.4;
    const y = area.y + (area.h - h - 1.6) * 0.42;
    this.c.shape({ x: area.x, y, w: 0.3, h: h + (s.author ? 1.6 : 0) }, { name: 'Akzent', fill: 'accent1' });
    this.c.shape({ x: x - 1.4, y, w: w + 1.4, h }, { name: 'Zitat', text: [{ text: s.author ? `„${text}“` : text, size, bold: true, color: this.look.text, heading: true }] });
    if (s.author) this.c.shape({ x: x - 1.4, y: y + h + 0.3, w: w + 1.4, h: 1.1 }, { name: 'Urheber', text: [{ text: s.author, size: 18, color: this.look.muted }] });
  }

  private chart(spec: ChartSpec, area: Box): void {
    const c = cleanChart(spec);
    const crowded = c.categories.length > 12;
    if (crowded && c.type !== 'line' && c.type !== 'area') this.warnings.push(`${c.categories.length} Kategorien machen das Diagramm unübersichtlich. Besser die wichtigsten zeigen und den Rest zusammenfassen.`);
    const rel = this.assets.chart(c, { size: crowded ? 12 : 16, width: area.w, dark: this.look.dark, colors: ACCENTS, inks: ACCENTS.map((a) => this.on(a)), text: this.look.text, muted: this.look.text });
    this.c.chart(area, rel, c.title || `Diagramm: ${c.series.map((s) => s.name).join(', ')}`);
  }

  private image(name: string, descr: string, area: Box): void {
    const pic = this.assets.image(name);
    const ratio = pic.width / pic.height;
    // Fotos füllen die Fläche, Grafiken müssen ganz zu sehen sein
    if (pic.photo && Math.abs(Math.log(ratio / (area.w / area.h))) < 0.9) return this.c.picture(area, pic.rel, descr, cropTo(pic, area), 0.4);
    const w = Math.min(area.w, area.h * ratio);
    const h = w / ratio;
    this.c.picture({ x: area.x + (area.w - w) / 2, y: area.y + (area.h - h) / 2, w, h }, pic.rel, descr);
  }

  private table(t: NonNullable<SlideSpec['table']>, area: Box): void {
    const all = [...(t.header?.length ? [t.header] : []), ...t.rows].map((r) => list(r as unknown[]).length || r.length ? r.map((v) => (v === null || v === undefined ? '' : typeof v === 'number' ? v.toLocaleString('de-DE') : plain(String(v)))) : r.map(String));
    const cols = Math.max(...all.map((r) => r.length));
    const cells = all.map((r) => Array.from({ length: cols }, (_, i) => r[i] ?? ''));
    if (cells.length > 13) this.warnings.push(`Die Tabelle hat ${cells.length} Zeilen, gezeigt werden 13. Zusammenfassen oder aufteilen.`);
    cells.splice(13);
    const numeric = Array.from({ length: cols }, (_, i) => cells.slice(1).every((r) => /^[-+±]?[\d.,\s]*\d\s*(%|€|[A-Za-zµ²³/. €]{0,8})?$|^[-–]?$/.test(r[i]!)));
    const plan = (size: number) => {
      const min = cells[0]!.map((_, i) => Math.max(...cells.map((r, k) => longestWord(r[i]!, size, this.look.font, !k))) / PT_PER_CM + 0.7);
      const want = cells[0]!.map((_, i) => Math.max(min[i]!, Math.min(14, Math.max(...cells.map((r, k) => longestWord(r[i]!.replace(/[\s\-–/]+/g, '_'), size, this.look.font, !k))) / PT_PER_CM + 0.8)));
      const total = want.reduce((a, b) => a + b, 0);
      const spare = area.w - min.reduce((a, b) => a + b, 0);
      const flex = want.map((v, i) => v - min[i]!);
      const sum = flex.reduce((a, b) => a + b, 0);
      const widths = total <= area.w ? want.map((v) => (v / total) * area.w) : min.map((v, i) => v + (sum ? (flex[i]! / sum) * spare : 0));
      const heights = cells.map((r, k) => Math.max(...r.map((v, i) => countLines(v, size, this.pt(widths[i]! - 0.62), this.look.font, !k))) * size * 1.22 / PT_PER_CM + 0.55);
      return { widths, heights, high: heights.reduce((a, b) => a + b, 0), ok: spare >= 0 };
    };
    let size = 20;
    while (size > 12 && !(plan(size).high <= area.h && plan(size).ok)) size--;
    const p = plan(size);
    if (p.high > area.h || !p.ok) this.warnings.push('Die Tabelle ist zu groß für die Folie. Spalten oder Zeilen weglassen.');
    const stretch = Math.max(1, Math.min(1.5, area.h / p.high));
    const h = p.high * stretch;
    this.c.table({ ...area, h }, p.widths, cells.map((r, k) => ({
      height: p.heights[k]! * stretch,
      cells: r.map((v, i) => ({
        para: { text: v, size, bold: !k || undefined, color: k ? this.look.text : this.on('accent1'), align: numeric[i] ? ('r' as const) : ('l' as const) },
        fill: k ? (k % 2 ? undefined : this.look.surface) : 'accent1',
      })),
    })), HAIRLINE);
  }
}

/** Bild mittig auf das Seitenverhältnis der Fläche zuschneiden */
function cropTo(pic: { width: number; height: number }, b: Box): [number, number, number, number] {
  const r = pic.width / pic.height / (b.w / b.h);
  return r > 1 ? [(1 - 1 / r) / 2, 0, (1 - 1 / r) / 2, 0] : [0, (1 - r) / 2, 0, (1 - r) / 2];
}
