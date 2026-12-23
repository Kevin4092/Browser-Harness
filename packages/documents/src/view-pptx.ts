/**
 * PowerPoint-Folien für die Live-Ansicht: Positionen, Farben, Schriften, Bilder und Tabellen als Zeichenmodell.
 * Platzhalter erben Lage und Schrift vom Layout und vom Folienmaster. Diagramme und SmartArt werden nur angedeutet.
 */
import type { OfficeView, ShapeView, SlideView, TextParagraph, ViewStyle } from '@bh/agent-core';
import { basename, dirname, extname } from '@bh/fs';
import JSZip from 'jszip';
import { childEls, type El, parse, R, resolvePath } from './edit-office.js';
import { orderedSlides } from './office.js';
import { toDataUrlBase64 } from './util.js';
import { changedIndexes } from './view-changes.js';
import { drawingColor, themeColors } from './view-color.js';

const PX = 9525;
const MAX_SLIDES = 200;
const MAX_IMAGE = 5 * 1024 * 1024;
const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp', svg: 'image/svg+xml' };

const kid = (e: El | undefined, name: string): El | undefined => e && childEls(e).find((c) => c.localName === name);
const path = (e: El | undefined, names: string): El | undefined => names.split('/').reduce<El | undefined>((x, n) => kid(x, n), e);
const numAttr = (e: El | undefined, name: string): number | undefined => {
  const v = e?.getAttribute(name);
  return v ? Number(v) : undefined;
};
const firstDefined = <T>(list: (El | undefined)[], get: (e: El) => T | undefined): T | undefined => {
  for (const e of list) {
    const v = e && get(e);
    if (v !== undefined && v !== null) return v;
  }
  return undefined;
};

interface Part {
  name: string;
  root: El;
  /** Verknüpfungen: Id → Pfad im ZIP */
  rels: Map<string, { type: string; target: string; external: boolean }>;
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
/** Umrechnung aus den Koordinaten einer Gruppe in die Folie */
interface Frame {
  sx: number;
  sy: number;
  dx: number;
  dy: number;
}

const CLIP: Record<string, string> = {
  triangle: 'polygon(50% 0, 100% 100%, 0 100%)',
  rtTriangle: 'polygon(0 0, 100% 100%, 0 100%)',
  diamond: 'polygon(50% 0, 100% 50%, 50% 100%, 0 50%)',
  parallelogram: 'polygon(20% 0, 100% 0, 80% 100%, 0 100%)',
  hexagon: 'polygon(20% 0, 80% 0, 100% 50%, 80% 100%, 20% 100%, 0 50%)',
  homePlate: 'polygon(0 0, 80% 0, 100% 50%, 80% 100%, 0 100%)',
  chevron: 'polygon(0 0, 80% 0, 100% 50%, 80% 100%, 0 100%, 20% 50%)',
  rightArrow: 'polygon(0 25%, 65% 25%, 65% 0, 100% 50%, 65% 100%, 65% 75%, 0 75%)',
  leftArrow: 'polygon(100% 25%, 35% 25%, 35% 0, 0 50%, 35% 100%, 35% 75%, 100% 75%)',
  downArrow: 'polygon(25% 0, 75% 0, 75% 65%, 100% 65%, 50% 100%, 0 65%, 25% 65%)',
  upArrow: 'polygon(25% 100%, 75% 100%, 75% 35%, 100% 35%, 50% 0, 0 35%, 25% 35%)',
};

/** Spiegelung und Drehung der Form auf einen Verlauf anwenden */
function along(path: [number, number][], box: { w: number; h: number }, xfrm: El | undefined): [number, number][] {
  const turn = ((numAttr(xfrm, 'rot') ?? 0) / 60_000) * (Math.PI / 180);
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  const [fx, fy] = [xfrm?.getAttribute('flipH') === '1' ? -1 : 1, xfrm?.getAttribute('flipV') === '1' ? -1 : 1];
  const round = (n: number) => Math.round(n * 10) / 10 + 0;
  return path.map(([x, y]) => {
    const [u, v] = [(x - box.w / 2) * fx, (y - box.h / 2) * fy];
    return [round(box.w / 2 + u * cos - v * sin), round(box.h / 2 + u * sin + v * cos)];
  });
}

/** Verlauf geknickter Verbinder; undefined bei geraden Linien */
function bent(geom: string, box: { w: number; h: number }, xfrm: El | undefined, spPr: El | undefined): [number, number][] | undefined {
  const { w, h } = box;
  if (/^(bent|curved)Connector2$/.test(geom)) return along([[0, 0], [w, 0], [w, h]], box, xfrm);
  if (!/^(bent|curved)Connector3$/.test(geom)) return undefined;
  const gd = path(spPr, 'prstGeom/avLst/gd')?.getAttribute('fmla') ?? '';
  const m = (Number(/val (-?\d+)/.exec(gd)?.[1] ?? 50_000) / 100_000) * w;
  return along([[0, 0], [m, 0], [m, h], [w, h]], box, xfrm);
}

/** Frei gezeichnete Form (z. B. ein Symbol) als CSS-Umriss; undefined bei Bögen oder Formeln */
function freeform(geom: El, box: Box): string | undefined {
  const out: string[] = [];
  for (const p of childEls(kid(geom, 'pathLst') ?? geom).filter((e) => e.localName === 'path')) {
    const [sx, sy] = [box.w / (numAttr(p, 'w') || box.w), box.h / (numAttr(p, 'h') || box.h)];
    for (const c of childEls(p)) {
      const cmd = ({ moveTo: 'M', lnTo: 'L', cubicBezTo: 'C', quadBezTo: 'Q', close: 'Z' } as Record<string, string>)[c.localName ?? ''];
      if (!cmd) return undefined;
      const points = childEls(c).flatMap((pt) => [Number(pt.getAttribute('x')) * sx, Number(pt.getAttribute('y')) * sy]);
      if (points.some((n) => !Number.isFinite(n))) return undefined;
      out.push(`${cmd}${points.map((n) => Math.round(n * 10) / 10).join(' ')}`);
    }
  }
  return out.length ? `path(evenodd, "${out.join('')}")` : undefined;
}

class DeckReader {
  readonly images: string[] = [];
  private imageIndex = new Map<string, number>();
  private parts = new Map<string, Part | undefined>();

  constructor(private zip: JSZip) {}

  async part(name: string | undefined): Promise<Part | undefined> {
    if (!name) return undefined;
    if (this.parts.has(name)) return this.parts.get(name);
    const xml = await this.zip.file(name)?.async('string');
    let out: Part | undefined;
    if (xml) {
      const rels: Part['rels'] = new Map();
      const relXml = await this.zip.file(`${dirname(name)}/_rels/${basename(name)}.rels`)?.async('string');
      for (const r of relXml ? childEls(parse(relXml).documentElement as unknown as El) : []) {
        const external = r.getAttribute('TargetMode') === 'External';
        const target = r.getAttribute('Target') ?? '';
        rels.set(r.getAttribute('Id') ?? '', { type: (r.getAttribute('Type') ?? '').split('/').pop()!, target: external ? target : resolvePath(name, target), external });
      }
      out = { name, root: parse(xml).documentElement as unknown as El, rels };
    }
    this.parts.set(name, out);
    return out;
  }

  related(p: Part | undefined, type: string): Promise<Part | undefined> {
    return this.part([...(p?.rels.values() ?? [])].find((r) => r.type === type)?.target);
  }

  /** Bild als Verweis in images; undefined, wenn der Browser es nicht zeigen kann (EMF, WMF) */
  async image(p: Part, id: string | null | undefined): Promise<number | undefined> {
    const rel = id ? p.rels.get(id) : undefined;
    const mime = rel && !rel.external ? MIME[extname(rel.target)] : undefined;
    if (!rel || !mime) return undefined;
    const known = this.imageIndex.get(rel.target);
    if (known !== undefined) return known;
    const bytes = await this.zip.file(rel.target)?.async('uint8array');
    if (!bytes || bytes.length > MAX_IMAGE) return undefined;
    this.images.push(`data:${mime};base64,${toDataUrlBase64(bytes)}`);
    this.imageIndex.set(rel.target, this.images.length - 1);
    return this.images.length - 1;
  }
}

/** Alles, was eine Folie zum Auflösen von Farben und Schriften braucht */
class SlideContext {
  readonly theme: Map<string, string>;
  private clrMap: El | undefined;
  private fonts: { major: string; minor: string };

  constructor(readonly slide: Part, readonly layout: Part | undefined, readonly master: Part | undefined, theme: Part | undefined, readonly defaults: El | undefined, readonly number: number) {
    this.theme = themeColors(theme?.root);
    this.clrMap = path(slide.root, 'clrMapOvr/overrideClrMapping') ?? path(layout?.root, 'clrMapOvr/overrideClrMapping') ?? kid(master?.root, 'clrMap');
    const scheme = path(theme?.root, 'themeElements/fontScheme');
    this.fonts = { major: path(scheme, 'majorFont/latin')?.getAttribute('typeface') || 'Calibri Light', minor: path(scheme, 'minorFont/latin')?.getAttribute('typeface') || 'Calibri' };
  }

  color = (holder: El | undefined, phClr?: string): string | undefined => drawingColor(holder, this.theme, (n) => this.clrMap?.getAttribute(n) || ({ tx1: 'dk1', tx2: 'dk2', bg1: 'lt1', bg2: 'lt2' } as Record<string, string>)[n] || n, phClr);

  font(face: string | undefined): string | undefined {
    const name = face === '+mj-lt' ? this.fonts.major : face === '+mn-lt' ? this.fonts.minor : face;
    // Der Name kommt aus der Datei: nur harmlose Zeichen in die CSS-Eigenschaft lassen
    return name ? `"${name.replace(/[^\p{L}\p{N} _-]/gu, '')}", "Segoe UI", Arial, sans-serif` : undefined;
  }

  /** Füllung aus spPr/bgPr/tcPr: Farbe oder Verlauf; null = ausdrücklich keine */
  fill(e: El | undefined, phClr?: string): string | null | undefined {
    if (!e) return undefined;
    if (kid(e, 'noFill')) return null;
    const solid = kid(e, 'solidFill');
    if (solid) return this.color(solid, phClr);
    const grad = kid(e, 'gradFill');
    if (grad) {
      const stops = childEls(kid(grad, 'gsLst') ?? grad).filter((g) => g.localName === 'gs').map((g) => ({ at: (numAttr(g, 'pos') ?? 0) / 1000, c: this.color(g, phClr) })).filter((g) => g.c).sort((a, b) => a.at - b.at);
      if (stops.length) return `linear-gradient(${Math.round((numAttr(kid(grad, 'lin'), 'ang') ?? 5_400_000) / 60_000) + 90}deg, ${stops.map((s) => `${s.c} ${s.at}%`).join(', ')})`;
    }
    return undefined;
  }
}

/** Platzhalter (title, body …) in Layout oder Master wiederfinden */
function placeholder(part: Part | undefined, ph: El | undefined): El | undefined {
  if (!part || !ph) return undefined;
  const type = ph.getAttribute('type') || 'body';
  const idx = ph.getAttribute('idx');
  const all = childEls(path(part.root, 'cSld/spTree') ?? part.root).map((sp) => ({ sp, ph: childEls(sp).map((c) => path(c, 'nvPr/ph')).find(Boolean) })).filter((x) => x.ph);
  const kind = (t: string) => (t === 'ctrTitle' ? 'title' : t === 'subTitle' || t === 'obj' ? 'body' : t);
  return (all.find((x) => idx && x.ph!.getAttribute('idx') === idx) ?? all.find((x) => (x.ph!.getAttribute('type') || 'body') === type) ?? all.find((x) => kind(x.ph!.getAttribute('type') || 'body') === kind(type)))?.sp;
}

function textOf(ctx: SlideContext, body: El, lists: (El | undefined)[], bodyPrs: (El | undefined)[], base: { color?: string }): TextParagraph[] {
  const scale = (firstDefined(bodyPrs, (b) => numAttr(kid(b, 'normAutofit'), 'fontScale')) ?? 100_000) / 100_000;
  const counters: number[] = [];
  return childEls(body).filter((p) => p.localName === 'p').map((p): TextParagraph => {
    const pPr = kid(p, 'pPr');
    const lvl = numAttr(pPr, 'lvl') ?? 0;
    const levels = [pPr, ...lists.map((l) => kid(l, `lvl${lvl + 1}pPr`))];
    const runStyle = (rPr: El | undefined): ViewStyle => {
      const from = [rPr, ...levels.map((l) => kid(l, 'defRPr'))];
      const attr = (n: string) => firstDefined(from, (e) => e.getAttribute(n) || undefined);
      const size = (Number(attr('sz') ?? 1800) / 100) * scale;
      const out: ViewStyle = { fontSize: `${Math.round(size * (4 / 3) * 10) / 10}px` };
      if (attr('b') === '1' || attr('b') === 'true') out.fontWeight = 700;
      if (attr('i') === '1' || attr('i') === 'true') out.fontStyle = 'italic';
      const line = [attr('u') && attr('u') !== 'none' && 'underline', attr('strike') && attr('strike') !== 'noStrike' && 'line-through'].filter(Boolean).join(' ');
      if (line) out.textDecoration = line;
      if (Number(attr('baseline')) > 0) out.verticalAlign = 'super';
      else if (Number(attr('baseline')) < 0) out.verticalAlign = 'sub';
      if (attr('cap') === 'all') out.textTransform = 'uppercase';
      const own = rPr && ctx.fill(rPr);
      out.color = own || base.color || firstDefined(from.slice(1), (e) => ctx.fill(e) ?? undefined) || ctx.color(kid(ctx.defaults, 'none')) || `#${ctx.theme.get('dk1') ?? '000000'}`;
      if (String(out.color).startsWith('linear')) out.color = `#${ctx.theme.get('dk1') ?? '000000'}`;
      const font = ctx.font(firstDefined(from, (e) => kid(e, 'latin')?.getAttribute('typeface') || undefined));
      if (font) out.fontFamily = font;
      return out;
    };
    const runs: TextParagraph['runs'] = [];
    for (const r of childEls(p)) {
      if (r.localName === 'r' || r.localName === 'fld') runs.push({ text: r.getAttribute('type') === 'slidenum' ? String(ctx.number) : (kid(r, 't')?.textContent ?? ''), style: runStyle(kid(r, 'rPr')) });
      else if (r.localName === 'br') runs.push({ text: '\n', style: runStyle(kid(r, 'rPr')) });
    }
    const attr = (n: string) => firstDefined(levels, (e) => e.getAttribute(n) || undefined);
    const style: ViewStyle = {};
    const algn = attr('algn');
    if (algn === 'ctr') style.textAlign = 'center';
    else if (algn === 'r') style.textAlign = 'right';
    else if (algn === 'just') style.textAlign = 'justify';
    const marL = Number(attr('marL') ?? 0) / PX;
    const indent = Number(attr('indent') ?? 0) / PX;
    if (marL) style.paddingLeft = `${Math.round(marL)}px`;
    if (indent) style.textIndent = `${Math.round(indent)}px`;
    const empty = !runs.some((r) => r.text);
    if (empty) runs.push({ text: '\u200b', style: runStyle(kid(p, 'endParaRPr')) });
    const size = parseFloat(String(runs[0]!.style.fontSize));
    const space = (n: string) => {
      const e = firstDefined(levels, (l) => kid(l, n));
      const pts = numAttr(kid(e, 'spcPts'), 'val');
      return pts !== undefined ? ((pts / 100) * 4) / 3 : ((numAttr(kid(e, 'spcPct'), 'val') ?? 0) / 100_000) * size;
    };
    if (space('spcBef')) style.marginTop = `${Math.round(space('spcBef'))}px`;
    if (space('spcAft')) style.marginBottom = `${Math.round(space('spcAft'))}px`;
    const lnSpc = firstDefined(levels, (l) => kid(l, 'lnSpc'));
    const pct = numAttr(kid(lnSpc, 'spcPct'), 'val');
    style.lineHeight = pct ? Math.round((pct / 100_000) * 120) / 100 : 1.2;

    let bullet: TextParagraph['bullet'];
    const bu = firstDefined(levels, (l) => childEls(l).find((c) => c.localName === 'buNone' || c.localName === 'buChar' || c.localName === 'buAutoNum'));
    counters.length = lvl + 1;
    if (bu && bu.localName !== 'buNone' && !empty) {
      const n = (counters[lvl] ?? (numAttr(bu, 'startAt') ?? 1) - 1) + 1;
      if (bu.localName === 'buAutoNum') counters[lvl] = n;
      const type = bu.getAttribute('type') ?? '';
      const label = /^alphaLc/.test(type) ? String.fromCharCode(96 + n) : /^alphaUc/.test(type) ? String.fromCharCode(64 + n) : String(n);
      const color = firstDefined(levels, (l) => ctx.color(kid(l, 'buClr')));
      bullet = {
        // Wingdings-Zeichen liegen im privaten Bereich und wären sonst leere Kästchen
        text: bu.localName === 'buAutoNum' ? `${label}${/ParenR$|ParenBoth$/.test(type) ? ')' : '.'}` : (bu.getAttribute('char') ?? '•').replace(/[\uE000-\uF8FF§]/g, '•'),
        style: { fontSize: runs[0]!.style.fontSize!, color: color ?? runs[0]!.style.color!, width: `${Math.max(Math.round(-indent), 14)}px` },
      };
    } else if (!bu || bu.localName === 'buNone' || !empty) counters[lvl] = undefined as never;
    return { style, runs, ...(bullet ? { bullet } : {}) };
  });
}

function boxOf(xfrm: El | undefined, f: Frame): Box | undefined {
  const off = kid(xfrm, 'off');
  const ext = kid(xfrm, 'ext');
  if (!off || !ext) return undefined;
  return { x: ((numAttr(off, 'x') ?? 0) * f.sx + f.dx) / PX, y: ((numAttr(off, 'y') ?? 0) * f.sy + f.dy) / PX, w: ((numAttr(ext, 'cx') ?? 0) * f.sx) / PX, h: ((numAttr(ext, 'cy') ?? 0) * f.sy) / PX };
}
const rounded = (b: Box): Box => ({ x: Math.round(b.x * 10) / 10, y: Math.round(b.y * 10) / 10, w: Math.round(b.w * 10) / 10, h: Math.round(b.h * 10) / 10 });

function borderOf(ctx: SlideContext, ln: El | undefined, phClr?: string): { color: string; width: number; style: string } | null | undefined {
  if (!ln) return undefined;
  if (kid(ln, 'noFill')) return null;
  const color = ctx.color(kid(ln, 'solidFill'), phClr) ?? phClr;
  if (!color) return undefined;
  return { color, width: Math.max(1, Math.round((numAttr(ln, 'w') ?? 9525) / PX)), style: (kid(ln, 'prstDash')?.getAttribute('val') ?? 'solid') === 'solid' ? 'solid' : 'dashed' };
}

async function readShapes(deck: DeckReader, ctx: SlideContext, part: Part, tree: El, frame: Frame, out: ShapeView[]): Promise<void> {
  for (const e of childEls(tree)) {
    const nv = childEls(e).find((c) => /^nv\w*Pr$/.test(c.localName ?? ''));
    const cNvPr = kid(nv, 'cNvPr');
    if (cNvPr?.getAttribute('hidden') === '1') continue;
    if (e.localName === 'AlternateContent') {
      const pick = kid(e, 'Fallback') ?? kid(e, 'Choice');
      if (pick) await readShapes(deck, ctx, part, pick, frame, out);
      continue;
    }
    if (e.localName === 'grpSp') {
      const x = path(e, 'grpSpPr/xfrm');
      const [off, ext, chOff, chExt] = ['off', 'ext', 'chOff', 'chExt'].map((n) => kid(x, n));
      let inner = frame;
      if (off && ext && chOff && chExt) {
        const sx = (numAttr(ext, 'cx') ?? 0) / (numAttr(chExt, 'cx') || 1);
        const sy = (numAttr(ext, 'cy') ?? 0) / (numAttr(chExt, 'cy') || 1);
        inner = { sx: frame.sx * sx, sy: frame.sy * sy, dx: frame.dx + ((numAttr(off, 'x') ?? 0) - (numAttr(chOff, 'x') ?? 0) * sx) * frame.sx, dy: frame.dy + ((numAttr(off, 'y') ?? 0) - (numAttr(chOff, 'y') ?? 0) * sy) * frame.sy };
      }
      await readShapes(deck, ctx, part, e, inner, out);
      continue;
    }
    if (!['sp', 'pic', 'cxnSp', 'graphicFrame'].includes(e.localName ?? '')) continue;

    const ph = path(nv, 'nvPr/ph');
    // Platzhalter des Layouts und Masters sind nur Vorlagen; ihre übrigen Formen gehören zum Hintergrund
    if (ph && part !== ctx.slide) continue;
    const inLayout = placeholder(ctx.layout, ph);
    const inMaster = placeholder(ctx.master, ph && (path(childEls(inLayout ?? e).find((c) => /^nv\w*Pr$/.test(c.localName ?? '')), 'nvPr/ph') ?? ph));
    const chain = [e, inLayout, inMaster];
    const spPrs = chain.map((s) => kid(s, 'spPr'));
    const xfrm = kid(e, 'xfrm') ?? firstDefined(spPrs, (s) => kid(s, 'xfrm'));
    const box = boxOf(xfrm, frame);
    if (!box) continue;
    const shape: ShapeView = { id: `${part === ctx.slide ? '' : `${basename(part.name)}-`}${cNvPr?.getAttribute('id') ?? out.length}`, ...rounded(box), style: {} };
    const s = shape.style;
    const transform = [numAttr(xfrm, 'rot') && `rotate(${Math.round((numAttr(xfrm, 'rot')! / 60_000) * 10) / 10}deg)`, e.localName === 'pic' && xfrm?.getAttribute('flipH') === '1' && 'scaleX(-1)', e.localName === 'pic' && xfrm?.getAttribute('flipV') === '1' && 'scaleY(-1)'].filter(Boolean).join(' ');
    if (transform) s.transform = transform;

    const styleRef = (name: string) => {
      const r = path(e, `style/${name}`);
      return r && r.getAttribute('idx') !== '0' ? ctx.color(r) : undefined;
    };
    const ln = firstDefined(spPrs, (x) => kid(x, 'ln'));
    const border = borderOf(ctx, ln, styleRef('lnRef')) ?? (ln && kid(ln, 'noFill') ? undefined : styleRef('lnRef') ? { color: styleRef('lnRef')!, width: Math.max(1, Math.round((numAttr(ln, 'w') ?? PX) / PX)), style: 'solid' } : undefined);
    const geom = firstDefined(spPrs, (x) => kid(x, 'prstGeom'))?.getAttribute('prst') ?? 'rect';

    if (e.localName === 'cxnSp' || geom === 'line' || geom.includes('Connector')) {
      shape.line = { color: border?.color ?? '#000000', width: border?.width ?? 1, flip: (xfrm?.getAttribute('flipH') === '1') !== (xfrm?.getAttribute('flipV') === '1') };
      const points = bent(geom, box, xfrm, kid(e, 'spPr'));
      const tip = (n: string) => !!kid(ln, n) && kid(ln, n)!.getAttribute('type') !== 'none';
      // Mit Pfeil zählt die Richtung, deshalb auch gerade Linien als Verlauf
      const arrows = tip('headEnd') || tip('tailEnd');
      if (points || arrows) Object.assign(shape.line, { points: points ?? along([[0, 0], [box.w, box.h]], box, xfrm) });
      if (tip('headEnd')) shape.line.head = true;
      if (tip('tailEnd')) shape.line.tail = true;
      if (border && border.style !== 'solid') shape.line.dashed = true;
      out.push(shape);
      continue;
    }
    if (border) s.border = `${border.width}px ${border.style} ${border.color}`;
    if (geom === 'ellipse' || geom === 'cloud') s.borderRadius = '50%';
    else if (geom === 'can') s.borderRadius = '50% / 14%';
    else if (geom === 'roundRect') s.borderRadius = `${Math.round(Math.min(box.w, box.h) * 0.1667)}px`;
    else if (CLIP[geom]) s.clipPath = CLIP[geom]!;
    const free = kid(kid(e, 'spPr'), 'custGeom');
    if (free) {
      const outline = freeform(free, box);
      if (outline) s.clipPath = outline;
    }

    if (e.localName === 'pic') {
      shape.image = await deck.image(part, path(e, 'blipFill/blip')?.getAttributeNS(R, 'embed'));
      if (shape.image === undefined) shape.label = 'Bild';
      out.push(shape);
      continue;
    }
    if (e.localName === 'graphicFrame') {
      const data = path(e, 'graphic/graphicData');
      const tbl = kid(data, 'tbl');
      if (tbl) shape.table = readTableShape(ctx, tbl, frame);
      else shape.label = /chart/.test(data?.getAttribute('uri') ?? '') ? 'Diagramm' : /diagram/.test(data?.getAttribute('uri') ?? '') ? 'SmartArt' : 'Eingebettetes Objekt';
      out.push(shape);
      continue;
    }

    const own = firstDefined(spPrs, (x) => (kid(x, 'blipFill') ? undefined : ctx.fill(x) === null ? 'none' : (ctx.fill(x) ?? undefined))) ?? styleRef('fillRef');
    if (own && own !== 'none') s.background = own;
    const blip = path(kid(e, 'spPr'), 'blipFill/blip');
    if (blip) shape.image = await deck.image(part, blip.getAttributeNS(R, 'embed'));

    const body = kid(e, 'txBody');
    if (body && childEls(body).some((p) => p.localName === 'p')) {
      const type = ph?.getAttribute('type') || (ph ? 'body' : '');
      const txStyle = path(ctx.master?.root, `txStyles/${/itle$/.test(type) && type !== 'subTitle' ? 'titleStyle' : ['', 'dt', 'ftr', 'sldNum'].includes(type) ? 'otherStyle' : 'bodyStyle'}`);
      const bodyPrs = chain.map((x) => path(x, 'txBody/bodyPr'));
      const paragraphs = textOf(ctx, body, [...chain.map((x) => path(x, 'txBody/lstStyle')), txStyle, ctx.defaults], bodyPrs, { color: styleRef('fontRef') });
      // Leere Platzhalter zeigt PowerPoint nur beim Bearbeiten
      if (paragraphs.some((p) => p.runs.some((r) => r.text !== '\u200b'))) {
        const attr = (n: string) => firstDefined(bodyPrs, (b) => b.getAttribute(n) || undefined);
        const inset = (n: string, d: number) => Math.round(Number(attr(n) ?? d) / PX);
        shape.text = {
          style: {
            padding: `${inset('tIns', 45_720)}px ${inset('rIns', 91_440)}px ${inset('bIns', 45_720)}px ${inset('lIns', 91_440)}px`,
            justifyContent: ({ ctr: 'center', b: 'flex-end' } as Record<string, string>)[attr('anchor') ?? ''] ?? 'flex-start',
            ...(attr('wrap') === 'none' ? { whiteSpace: 'pre' } : {}),
          },
          paragraphs,
        };
      }
    }
    if (shape.text || shape.image !== undefined || s.background || s.border) out.push(shape);
  }
}

function readTableShape(ctx: SlideContext, tbl: El, frame: Frame): NonNullable<ShapeView['table']> {
  const pr = kid(tbl, 'tblPr');
  const accent = `#${ctx.theme.get('accent1') ?? '4472C4'}`;
  const firstRow = pr?.getAttribute('firstRow') === '1';
  const styled = !!kid(pr, 'tableStyleId');
  return {
    widths: childEls(kid(tbl, 'tblGrid') ?? tbl).filter((c) => c.localName === 'gridCol').map((c) => Math.round(((numAttr(c, 'w') ?? 0) * frame.sx) / PX)),
    rows: childEls(tbl).filter((r) => r.localName === 'tr').map((tr, r) => ({
      height: Math.round(((numAttr(tr, 'h') ?? 0) * frame.sy) / PX),
      cells: childEls(tr).filter((c) => c.localName === 'tc' && c.getAttribute('hMerge') !== '1' && c.getAttribute('vMerge') !== '1').map((tc) => {
        const tcPr = kid(tc, 'tcPr');
        const head = styled && firstRow && r === 0;
        const band = styled && pr?.getAttribute('bandRow') === '1' && (r - (firstRow ? 1 : 0)) % 2 === 0;
        const style: ViewStyle = { border: `1px solid ${styled ? '#ffffff' : '#bfbfbf'}`, verticalAlign: ({ ctr: 'middle', b: 'bottom' } as Record<string, string>)[tcPr?.getAttribute('anchor') ?? ''] ?? 'top' };
        const fill = ctx.fill(tcPr) ?? (head ? accent : band ? `${accent}33` : undefined);
        if (fill) style.background = fill;
        const paragraphs = textOf(ctx, kid(tc, 'txBody') ?? tc, [path(tc, 'txBody/lstStyle'), ctx.defaults], [], head ? { color: '#ffffff' } : {});
        if (head) for (const p of paragraphs) for (const x of p.runs) x.style.fontWeight ??= 700;
        return { style, paragraphs, ...(numAttr(tc, 'gridSpan') ? { colSpan: numAttr(tc, 'gridSpan')! } : {}), ...(numAttr(tc, 'rowSpan') ? { rowSpan: numAttr(tc, 'rowSpan')! } : {}) };
      }),
    })),
  };
}

const ROOT_FRAME: Frame = { sx: 1, sy: 1, dx: 0, dy: 0 };

async function build(bytes: Uint8Array): Promise<Extract<OfficeView, { type: 'pptx' }>> {
  const zip = await JSZip.loadAsync(bytes);
  const names = await orderedSlides(zip);
  if (!names.length) throw new Error('Das ist keine gültige PowerPoint-Datei.');
  const deck = new DeckReader(zip);
  const pres = await deck.part('ppt/presentation.xml');
  const size = kid(pres?.root, 'sldSz');
  const slides: SlideView[] = [];
  for (const [i, name] of names.slice(0, MAX_SLIDES).entries()) {
    const slide = await deck.part(name);
    if (!slide) continue;
    const layout = await deck.related(slide, 'slideLayout');
    const master = await deck.related(layout, 'slideMaster');
    const ctx = new SlideContext(slide, layout, master, await deck.related(master, 'theme'), kid(pres?.root, 'defaultTextStyle'), i + Number(pres?.root.getAttribute('firstSlideNum') || 1));
    const parts = [slide, layout, master].filter((p) => !!p);
    let background = '#ffffff';
    let backgroundImage: number | undefined;
    for (const p of parts) {
      const bg = path(p.root, 'cSld/bg');
      if (!bg) continue;
      const pr = kid(bg, 'bgPr');
      background = (pr ? ctx.fill(pr) : ctx.color(kid(bg, 'bgRef'))) ?? '#ffffff';
      backgroundImage = await deck.image(p, path(pr, 'blipFill/blip')?.getAttributeNS(R, 'embed'));
      break;
    }
    const shapes: ShapeView[] = [];
    const shows = (p: Part) => p.root.getAttribute('showMasterSp') !== '0';
    const behind = [...(layout && master && shows(slide) && shows(layout) ? [master] : []), ...(layout && shows(slide) ? [layout] : []), slide];
    for (const p of behind) {
      const tree = path(p.root, 'cSld/spTree');
      if (tree) await readShapes(deck, ctx, p, tree, ROOT_FRAME, shapes);
    }
    const notes = await deck.related(slide, 'notesSlide');
    const noteText = childEls(path(notes?.root, 'cSld/spTree') ?? slide.root)
      .filter((sp) => childEls(sp).some((c) => path(c, 'nvPr/ph')?.getAttribute('type') === 'body') && notes)
      .flatMap((sp) => childEls(kid(sp, 'txBody') ?? sp).filter((p) => p.localName === 'p').map((p) => childEls(p).map((r) => kid(r, 't')?.textContent ?? '').join('')))
      .join('\n').trim();
    slides.push({ n: i + 1, background, ...(backgroundImage !== undefined ? { backgroundImage } : {}), shapes, ...(noteText ? { notes: noteText } : {}), ...(slide.root.getAttribute('show') === '0' ? { hidden: true } : {}) });
  }
  return { type: 'pptx', width: Math.round((numAttr(size, 'cx') ?? 12_192_000) / PX), height: Math.round((numAttr(size, 'cy') ?? 6_858_000) / PX), slides, images: deck.images };
}

/** Inhalt einer Form ohne die laufende Nummer; Bilder zählen mit ihren Daten */
const keyOf = (s: ShapeView, images: string[]) => JSON.stringify({ ...s, id: '', image: s.image === undefined ? undefined : `${images[s.image]!.length}:${images[s.image]!.slice(-60)}` });

export async function viewPptx(bytes: Uint8Array, before?: Uint8Array): Promise<OfficeView> {
  const view = await build(bytes);
  const old = before && (await build(before).catch(() => null));
  if (!old) return view;
  // Verschobene Foliennummern sind keine Änderung
  const shapes = (v: typeof view) => v.slides.flatMap((s) => s.shapes.filter((x) => !(x.text?.paragraphs.length === 1 && x.text.paragraphs[0]!.runs.map((r) => r.text).join('') === String(s.n))));
  const all = shapes(view);
  for (const i of changedIndexes(shapes(old).map((s) => keyOf(s, old.images)), all.map((s) => keyOf(s, view.images)))) all[i]!.changed = true;
  return view;
}
