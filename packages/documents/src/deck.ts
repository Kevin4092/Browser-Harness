/** Präsentationen aus Inhaltsangaben bauen und umbauen: neue Datei, auf Basis einer Vorlage oder Folien in einer bestehenden. */
import type { CreateDocumentSpec, DeckChanges, DeckOptions, DeckResult, SlideSpec } from '@bh/agent-core';
import { basename, dirname } from '@bh/fs';
import JSZip from 'jszip';
import { chartXml, cleanChart } from './chart-xml.js';
import { createXlsx } from './create-xlsx.js';
import { CT, designParts, notesMasterXml, relsXml, SLIDE_W, writeBase, writeDesign } from './deck-base.js';
import { type Assets, type LayoutKind, type Look, normalizeSlide, SlidePainter } from './deck-slides.js';
import { type Box, emu, GROUP, NS, NS_A, NS_P, NS_R, paraXml, XML } from './deck-xml.js';
import { contrast, inkOn, luminance, makeDesign } from './design.js';
import { childEls, type El, parse, resolvePath, serialize } from './edit-office.js';
import { imageSize } from './office.js';
import { escapeXml } from './util.js';
import { drawingColor, themeColors } from './view-color.js';
import { longestWord, type TextBlock, textHeight } from './text-fit.js';

const REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT_NS = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

const kid = (e: El | undefined, name: string): El | undefined => e && childEls(e).find((c) => c.localName === name);
const path = (e: El | undefined, names: string): El | undefined => names.split('/').reduce<El | undefined>((x, n) => kid(x, n), e);
const relFile = (part: string) => `${dirname(part)}/_rels/${basename(part)}.rels`;
/** Verweis von einem Teil auf einen anderen, relativ geschrieben */
const relative = (from: string, to: string) => {
  const a = dirname(from).split('/');
  const b = to.split('/');
  while (a.length && b.length > 1 && a[0] === b[0]) a.shift(), b.shift();
  return `${'../'.repeat(a.length)}${b.join('/')}`;
};

interface Rel {
  id: string;
  type: string;
  target: string;
  external: boolean;
}

interface LayoutInfo {
  part: string;
  type: string;
  name: string;
  root: El;
  master: string;
}

class Deck {
  private docs = new Map<string, Document>();
  private layouts: LayoutInfo[] = [];
  readonly warnings: string[] = [];

  private constructor(readonly zip: JSZip) {}

  static async open(bytes: Uint8Array): Promise<Deck> {
    let zip: JSZip;
    try {
      zip = await JSZip.loadAsync(bytes);
    } catch {
      throw new Error('Das ist keine gültige PowerPoint-Datei.');
    }
    if (!zip.file('ppt/presentation.xml')) throw new Error('Das ist keine gültige PowerPoint-Datei.');
    const d = new Deck(zip);
    await d.readLayouts();
    return d;
  }

  static async blank(options: DeckOptions, title: string): Promise<Deck> {
    const zip = new JSZip();
    writeBase(zip, makeDesign(options.design), title);
    const d = new Deck(zip);
    await d.readLayouts();
    return d;
  }

  async doc(part: string): Promise<Document> {
    let d = this.docs.get(part);
    if (!d) {
      const xml = await this.zip.file(part)?.async('string');
      if (!xml) throw new Error(`In der Präsentation fehlt ${part}.`);
      this.docs.set(part, (d = parse(xml)));
    }
    return d;
  }
  private root = async (part: string): Promise<El> => (await this.doc(part)).documentElement as unknown as El;

  async rels(part: string): Promise<Rel[]> {
    if (!this.zip.file(relFile(part)) && !this.docs.has(relFile(part))) return [];
    return childEls(await this.root(relFile(part))).map((r) => {
      const external = r.getAttribute('TargetMode') === 'External';
      const target = r.getAttribute('Target') ?? '';
      return { id: r.getAttribute('Id') ?? '', type: (r.getAttribute('Type') ?? '').split('/').pop()!, target: external ? target : resolvePath(part, target), external };
    });
  }
  private async addRel(part: string, type: string, target: string): Promise<string> {
    const doc = await this.doc(relFile(part));
    const root = doc.documentElement as unknown as El;
    const used = new Set(childEls(root).map((r) => r.getAttribute('Id')));
    let n = used.size + 1;
    while (used.has(`rId${n}`)) n++;
    const r = doc.createElementNS(REL_NS, 'Relationship');
    r.setAttribute('Id', `rId${n}`);
    r.setAttribute('Type', `${REL_TYPE}/${type}`);
    r.setAttribute('Target', relative(part, target));
    root.appendChild(r as never);
    return `rId${n}`;
  }

  private async contentType(part: string, type: string | null): Promise<void> {
    const doc = await this.doc('[Content_Types].xml');
    const root = doc.documentElement as unknown as El;
    const have = childEls(root).find((e) => e.localName === 'Override' && e.getAttribute('PartName') === `/${part}`);
    if (type === null) {
      if (have) root.removeChild(have as never);
      return;
    }
    const e = have ?? (doc.createElementNS(CT_NS, 'Override') as unknown as El);
    e.setAttribute('PartName', `/${part}`);
    e.setAttribute('ContentType', type);
    if (!have) root.appendChild(e as never);
  }
  private async defaultType(ext: string, type: string): Promise<void> {
    const doc = await this.doc('[Content_Types].xml');
    const root = doc.documentElement as unknown as El;
    if (childEls(root).some((e) => e.localName === 'Default' && e.getAttribute('Extension')?.toLowerCase() === ext)) return;
    const e = doc.createElementNS(CT_NS, 'Default');
    e.setAttribute('Extension', ext);
    e.setAttribute('ContentType', type);
    root.insertBefore(e as never, root.firstChild);
  }
  private write(part: string, data: string | Uint8Array): void {
    this.docs.delete(part);
    this.zip.file(part, data);
  }
  private drop(part: string): void {
    this.docs.delete(part);
    this.zip.remove(part);
  }
  /** Nächster freier Name, z. B. ppt/slides/slide12.xml */
  private free(dir: string, stem: string, ext: string): string {
    for (let n = 1; ; n++) if (!this.zip.file(`${dir}/${stem}${n}.${ext}`)) return `${dir}/${stem}${n}.${ext}`;
  }

  // ───────────── Vorlage: Layouts, Farben, Platz ─────────────

  private async readLayouts(): Promise<void> {
    this.layouts = [];
    const pres = 'ppt/presentation.xml';
    const byId = new Map((await this.rels(pres)).map((r) => [r.id, r.target]));
    for (const m of childEls(kid(await this.root(pres), 'sldMasterIdLst') ?? (await this.root(pres))).filter((e) => e.localName === 'sldMasterId')) {
      const master = byId.get(m.getAttributeNS(NS_R, 'id') ?? '');
      if (!master || !this.zip.file(master)) continue;
      const own = new Map((await this.rels(master)).map((r) => [r.id, r.target]));
      for (const l of childEls(kid(await this.root(master), 'sldLayoutIdLst') ?? (await this.root(master))).filter((e) => e.localName === 'sldLayoutId')) {
        const part = own.get(l.getAttributeNS(NS_R, 'id') ?? '');
        if (!part || !this.zip.file(part)) continue;
        const root = await this.root(part);
        this.layouts.push({ part, root, master, type: root.getAttribute('type') ?? '', name: kid(root, 'cSld')?.getAttribute('name') ?? '' });
      }
    }
    if (!this.layouts.length) throw new Error('Die Präsentation hat keine Folienlayouts.');
  }

  private static placeholders(root: El): { type: string; idx: string; sp: El }[] {
    return childEls(path(root, 'cSld/spTree') ?? root).flatMap((sp) => {
      const ph = childEls(sp).map((c) => path(c, 'nvPr/ph')).find(Boolean);
      return ph ? [{ type: ph.getAttribute('type') || 'obj', idx: ph.getAttribute('idx') ?? '', sp }] : [];
    });
  }

  private layoutFor(kind: LayoutKind, prefer?: string): LayoutInfo {
    const pool = [...this.layouts.filter((l) => l.master === prefer), ...this.layouts];
    const has = (l: LayoutInfo, ...types: string[]) => Deck.placeholders(l.root).some((p) => types.includes(p.type));
    const by = (...tests: ((l: LayoutInfo) => boolean)[]) => {
      for (const t of tests) {
        const hit = pool.find(t);
        if (hit) return hit;
      }
      return undefined;
    };
    const content = () => by((l) => l.type === 'obj', (l) => l.type === 'tx', (l) => /inhalt|content/i.test(l.name) && has(l, 'title') && has(l, 'obj', 'body'), (l) => has(l, 'title') && has(l, 'obj', 'body'));
    const found =
      kind === 'title' ? by((l) => l.type === 'title', (l) => has(l, 'ctrTitle'), (l) => /titelfolie|title slide/i.test(l.name))
      : kind === 'section' ? by((l) => l.type === 'secHead', (l) => /abschnitt|kapitel|section/i.test(l.name)) ?? by((l) => l.type === 'title', (l) => has(l, 'ctrTitle')) ?? content()
      : kind === 'titleOnly' ? by((l) => l.type === 'titleOnly', (l) => /nur titel|title only/i.test(l.name)) ?? content()
      : content();
    return found ?? pool.find((l) => has(l, 'title')) ?? pool[0]!;
  }

  /** Eigene Gestaltung der App statt einer fremden Vorlage? */
  async isOwn(): Promise<boolean> {
    return (await this.look(this.layoutFor('content', this.layouts[0]!.master))).own;
  }

  private async look(layout: LayoutInfo): Promise<Look> {
    const master = await this.root(layout.master);
    const themePart = (await this.rels(layout.master)).find((r) => r.type === 'theme')?.target;
    const theme = themePart && this.zip.file(themePart) ? await this.root(themePart) : undefined;
    const colors = themeColors(theme);
    const clrMap = path(layout.root, 'clrMapOvr/overrideClrMapping') ?? kid(master, 'clrMap');
    const map = (n: string) => clrMap?.getAttribute(n) || ({ tx1: 'dk1', tx2: 'dk2', bg1: 'lt1', bg2: 'lt2' } as Record<string, string>)[n] || n;
    const back = [layout.root, master].map((r) => path(r, 'cSld/bg')).find(Boolean);
    const bgHolder = path(back, 'bgPr/solidFill') ?? kid(back, 'bgRef');
    const background = (drawingColor(bgHolder, colors, map) ?? `#${colors.get(map('bg1')) ?? 'FFFFFF'}`).slice(0, 7);
    // Bei Hintergrundbildern sagt das Farbschema wenig; die Schriftfarbe des Masters verrät, ob es hell oder dunkel ist
    const styled = path(master, 'txStyles/bodyStyle/lvl1pPr/defRPr/solidFill');
    const ink = drawingColor(styled, colors, map);
    const size = kid(await this.root('ppt/presentation.xml'), 'sldSz');
    const slide = { w: Number(size?.getAttribute('cx') ?? 12_192_000) / 360_000, h: Number(size?.getAttribute('cy') ?? 6_858_000) / 360_000 };
    const bgPic = [master, layout.root].some((r) =>
      childEls(path(r, 'cSld/spTree') ?? r).some((e) => {
        if (e.localName !== 'pic') return false;
        const ext = path(e, 'spPr/xfrm/ext');
        return !!ext && (Number(ext.getAttribute('cx')) / 360_000) * (Number(ext.getAttribute('cy')) / 360_000) >= slide.w * slide.h * 0.7;
      }),
    );
    const picture = bgPic || !!path(back, 'bgPr/blipFill') || !!path(back, 'bgPr/gradFill') || (kid(back, 'bgRef') && Number(kid(back, 'bgRef')!.getAttribute('idx')) > 1001);
    const dark = picture && ink ? luminance(ink) > 0.4 : luminance(background) < 0.25;
    const boxOf = (root: El, types: string[]): Box | undefined => {
      for (const p of Deck.placeholders(root)) {
        const x = types.includes(p.type) ? path(p.sp, 'spPr/xfrm') : undefined;
        const [off, ext] = [kid(x, 'off'), kid(x, 'ext')];
        if (off && ext) return { x: Number(off.getAttribute('x')) / 360_000, y: Number(off.getAttribute('y')) / 360_000, w: Number(ext.getAttribute('cx')) / 360_000, h: Number(ext.getAttribute('cy')) / 360_000 };
      }
      return undefined;
    };
    const content = this.layoutFor('content', layout.master);
    const title = boxOf(layout.root, ['title', 'ctrTitle']) ?? boxOf(master, ['title']);
    const titleStyle = [path(Deck.placeholders(layout.root).find((p) => /itle$/.test(p.type) && p.type !== 'subTitle')?.sp, 'txBody/lstStyle/lvl1pPr/defRPr'), path(master, 'txStyles/titleStyle/lvl1pPr/defRPr')];
    const titleAttr = (n: string) => titleStyle.map((e) => e?.getAttribute(n)).find(Boolean);
    const body = boxOf(content.root, ['obj', 'body']) ?? boxOf(master, ['body']) ?? { x: slide.w * 0.05, y: slide.h * 0.22, w: slide.w * 0.9, h: slide.h * 0.68 };
    // Farbbalken am linken oder rechten Rand bleiben frei, auch wenn der Platzhalter ein Stück hineinreicht
    for (const sp of [master, layout.root].flatMap((r) => childEls(path(r, 'cSld/spTree') ?? r)).filter((e) => e.localName === 'sp' && !path(e, 'nvSpPr/nvPr/ph'))) {
      const pr = kid(sp, 'spPr');
      const [off, ext] = [path(pr, 'xfrm/off'), path(pr, 'xfrm/ext')];
      if (!off || !ext || !(kid(pr, 'solidFill') ?? kid(pr, 'gradFill') ?? kid(pr, 'blipFill') ?? kid(sp, 'style')) || kid(pr, 'noFill')) continue;
      const [x, y, w, h] = [[off, 'x'], [off, 'y'], [ext, 'cx'], [ext, 'cy']].map(([e, n]) => Number((e as El).getAttribute(n as string)) / 360_000) as [number, number, number, number];
      if (h < slide.h * 0.85 || y > slide.h * 0.1 || w > slide.w * 0.45) continue;
      const right = body.x + body.w;
      if (x <= 0.1 && x + w > body.x - 0.3) Object.assign(body, { x: x + w + 0.5, w: right - x - w - 0.5 });
      else if (x + w >= slide.w - 0.1 && x < right + 0.3) body.w = x - 0.5 - body.x;
    }
    const styleSize = (n: string) => Number(path(master, `txStyles/${n}/lvl1pPr/defRPr`)?.getAttribute('sz') ?? 0) / 100;
    const own = !!theme && this.layouts.every((l) => ['Titelfolie', 'Abschnitt', 'Titel und Inhalt', 'Nur Titel'].includes(l.name)) && Math.abs(slide.w - SLIDE_W) < 0.1 && this.layouts.length === 4;
    const surface = own ? 'bg2' : dark ? (picture ? '1F2430' : 'bg1+lumMod:80000,lumOff:20000') : 'accent1+lumMod:20000,lumOff:80000';
    const hex = (c: string): string => {
      const [base, mods] = c.split('+') as [string, string | undefined];
      if (/^[0-9a-f]{6}$/i.test(base)) return base;
      const el = parse(`<x xmlns:a="a"><a:schemeClr val="${base}">${(mods ?? '').split(',').filter((m) => m && !m.startsWith('alpha')).map((m) => `<a:${m.split(':')[0]} val="${m.split(':')[1]}"/>`).join('')}</a:schemeClr></x>`).documentElement as unknown as El;
      return (drawingColor(el, colors, map) ?? '#808080').slice(1, 7);
    };
    const scheme = kid(styled, 'schemeClr')?.getAttribute('val');
    const text = !own && ink && contrast(ink, dark ? '000000' : 'FFFFFF') >= 4.5 ? (scheme && scheme !== 'phClr' && !childEls(kid(styled, 'schemeClr')!).length ? scheme : ink.slice(1, 7).toUpperCase()) : 'tx1';
    // Farbe für Flächen, die wie der Hintergrund aussehen sollen; bei Bildern die, auf der die Schrift lesbar bleibt
    const plain = picture ? (['bg1', 'FFFFFF', '1F2430'].find((p) => contrast(hex(text), hex(p)) >= 4.5) ?? 'bg1') : background.toLowerCase() === `#${hex('bg1')}`.toLowerCase() ? 'bg1' : background.slice(1).toUpperCase();
    return { paper: plain, flat: !picture, dark, own, slide, text, body, title, hex, surface, muted: `${text}+alpha:72000`, font: path(theme, 'themeElements/fontScheme/minorFont/latin')?.getAttribute('typeface') || 'Calibri', titleSize: Number(titleAttr('sz') ?? 3000) / 100, titleFont: path(theme, 'themeElements/fontScheme/majorFont/latin')?.getAttribute('typeface') || 'Calibri', titleBold: titleAttr('b') === '1', foot: new Set(Deck.placeholders(layout.root).map((p) => p.type)), bodySize: own ? 24 : styleSize('bodyStyle') || 20 };
  }

  // ───────────── Folien ─────────────

  private async slideList(): Promise<El> {
    const doc = await this.doc('ppt/presentation.xml');
    const root = doc.documentElement as unknown as El;
    const have = kid(root, 'sldIdLst');
    if (have) return have;
    const e = doc.createElementNS(NS_P, 'p:sldIdLst') as unknown as El;
    const after = kid(root, 'handoutMasterIdLst') ?? kid(root, 'notesMasterIdLst') ?? kid(root, 'sldMasterIdLst')!;
    root.insertBefore(e as never, after.nextSibling);
    return e;
  }
  /** Folien in Reihenfolge: Eintrag in presentation.xml und Datei */
  async slides(): Promise<{ entry: El; part: string }[]> {
    const byId = new Map((await this.rels('ppt/presentation.xml')).map((r) => [r.id, r.target]));
    return childEls(await this.slideList()).filter((e) => e.localName === 'sldId').map((entry) => ({ entry, part: byId.get(entry.getAttributeNS(NS_R, 'id') ?? '') ?? '' }));
  }

  /** Abschnitte und Zielgruppen-Listen nennen Foliennummern; nach dem Umbau stimmten sie nicht mehr */
  private async forgetSections(): Promise<void> {
    const root = await this.root('ppt/presentation.xml');
    for (const e of childEls(root)) if (e.localName === 'custShowLst' || (e.localName === 'extLst' && serialize(e as never).includes('sectionLst'))) root.removeChild(e as never);
  }

  async remove(part: string): Promise<void> {
    const s = (await this.slides()).find((x) => x.part === part);
    if (!s) return;
    const id = s.entry.getAttributeNS(NS_R, 'id');
    s.entry.parentNode!.removeChild(s.entry as never);
    const relRoot = await this.root(relFile('ppt/presentation.xml'));
    for (const r of childEls(relRoot)) if (r.getAttribute('Id') === id) relRoot.removeChild(r as never);
    await this.forgetPart(part);
  }
  /** Entfernt einen Teil und was nur er benutzt hat (Notizen, Diagramme, eingebettete Tabellen, Bilder) */
  private async forgetPart(part: string): Promise<void> {
    const targets = (await this.rels(part)).filter((r) => !r.external && ['notesSlide', 'chart', 'package', 'image', 'chartStyle', 'chartColorStyle', 'comments', 'tags', 'oleObject', 'media', 'video', 'audio'].includes(r.type)).map((r) => r.target);
    this.drop(part);
    this.drop(relFile(part));
    await this.contentType(part, null);
    for (const t of new Set(targets)) {
      const others = Object.keys(this.zip.files).filter((f) => f.endsWith('.rels'));
      let used = false;
      for (const f of others) {
        const owner = `${dirname(dirname(f))}/${basename(f).replace(/\.rels$/, '')}`.replace(/^\//, '');
        // Eine Notizseite verweist nur auf ihre eigene Folie zurück
        if (owner !== t && (await this.rels(owner)).some((r) => r.target === t)) used = true;
        if (used) break;
      }
      if (!used && this.zip.file(t)) await this.forgetPart(t);
    }
  }

  /** Diagramm, Tabelle oder Bild auf einer Folie; Bilder der Vorlage liegen auf dem Layout und zählen nicht */
  async objectsOn(part: string): Promise<(keyof typeof LOST)[]> {
    const xml = (await this.zip.file(part)?.async('string')) ?? '';
    return [/drawingml\/2006\/chart"/.test(xml) ? 'chart' : '', /<a:tbl[ >]/.test(xml) ? 'table' : '', /<p:pic[ >]/.test(xml) ? 'image' : ''].filter(Boolean) as (keyof typeof LOST)[];
  }

  async notesOf(part: string): Promise<string> {
    const n = (await this.rels(part)).find((r) => r.type === 'notesSlide')?.target;
    if (!n || !this.zip.file(n)) return '';
    const body = Deck.placeholders(await this.root(n)).find((p) => p.type === 'body');
    return childEls(kid(body?.sp, 'txBody') ?? (await this.root(n))).filter((p) => p.localName === 'p').map((p) => childEls(p).map((r) => kid(r, 't')?.textContent ?? '').join('')).join('\n').trim();
  }

  /** Fußzeile der ersten Folie, die eine hat */
  async footer(slides: string[]): Promise<string | undefined> {
    for (const part of slides) {
      const body = kid(Deck.placeholders(await this.root(part)).find((p) => p.type === 'ftr')?.sp, 'txBody');
      const text = body && childEls(body).flatMap((p) => childEls(p).map((r) => kid(r, 't')?.textContent ?? '')).join('').trim();
      if (text) return text;
    }
    return undefined;
  }

  /** @param at Stelle ab 0 */
  async add(spec: SlideSpec, at: number, options: DeckOptions, label: string): Promise<string> {
    let s = normalizeSlide(spec, at === 0);
    // Titelfolien fremder Vorlagen haben nur Platz für einen Untertitel
    if (s.layout === 'closing' && (s.bullets?.length ?? 0) > 1 && !(await this.look(this.layoutFor('title', this.layouts[0]!.master))).own) s = normalizeSlide({ ...spec, layout: 'bullets', text: spec.text ?? spec.subtitle }, false);
    const cover = s.layout === 'title' || s.layout === 'closing';
    const part = this.free('ppt/slides', 'slide', 'xml');
    this.zip.file(part, '');
    const guess: LayoutKind = cover ? 'title' : s.layout === 'section' ? 'section' : 'titleOnly';
    const master = this.layouts[0]!.master;
    const layout = this.layoutFor(guess, master);
    const look = await this.look(layout);
    const rels: { id: string; type: string; target: string }[] = [{ id: 'rId1', type: 'slideLayout', target: '' }];
    const link = (type: string, target: string) => (rels.push({ id: `rId${rels.length + 1}`, type, target: relative(part, target) }), `rId${rels.length}`);
    const jobs: (() => Promise<void>)[] = [];
    const assets: Assets = {
      chart: (c, style) => {
        const chart = this.free('ppt/charts', 'chart', 'xml');
        const book = this.free('ppt/embeddings', 'Microsoft_Excel_Tabelle', 'xlsx');
        const clean = cleanChart(c);
        this.zip.file(chart, chartXml(clean, { sheet: 'Daten', row: 0, col: 0 }, { ...style, data: 'rId1' }));
        this.zip.file(relFile(chart), relsXml([{ id: 'rId1', type: 'package', target: relative(chart, book) }]));
        this.zip.file(book, '');
        jobs.push(async () => {
          this.zip.file(book, await createXlsx([{ name: 'Daten', rows: [['', ...clean.series.map((x) => x.name)], ...clean.categories.map((k, i) => [k, ...clean.series.map((x) => x.values[i]!)])] }]));
          await this.contentType(chart, CT.chart);
          await this.defaultType('xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        });
        return link('chart', chart);
      },
      image: (name) => {
        const bytes = options.images?.[name];
        const size = bytes && imageSize(bytes);
        if (!bytes || !size) throw new Error(`Das Bild ${name} fehlt oder ist kein PNG oder JPEG.`);
        const ext = size.type === 'JPEG' ? 'jpeg' : size.type.toLowerCase();
        if (!['jpeg', 'png', 'gif'].includes(ext)) throw new Error(`${name}: Auf Folien gehen nur PNG, JPEG und GIF.`);
        const media = this.free('ppt/media', 'image', ext);
        this.zip.file(media, bytes);
        jobs.push(() => this.defaultType(ext, `image/${ext}`));
        return { rel: link('image', media), width: size.width, height: size.height, photo: ext === 'jpeg' };
      },
    };
    let drawn: ReturnType<SlidePainter['draw']>;
    try {
      drawn = new SlidePainter(look, assets, options.footer).draw(s);
    } catch (e) {
      this.zip.remove(part);
      throw new Error(`${label}: ${(e as Error).message}`);
    }
    for (const j of jobs) await j();
    this.warnings.push(...drawn.warnings.map((w) => `${label}: ${w}`));
    rels[0]!.target = relative(part, (drawn.kind === guess ? layout : this.layoutFor(drawn.kind, master)).part);
    if (s.notes?.trim()) rels.push({ id: `rId${rels.length + 1}`, type: 'notesSlide', target: relative(part, await this.addNotes(part, s.notes)) });
    this.zip.file(part, `${XML}<p:sld ${NS}${drawn.bare ? ' showMasterSp="0"' : ''}><p:cSld><p:spTree>${GROUP}${this.adapt(drawn.shapes, drawn.kind === guess ? layout : this.layoutFor(drawn.kind, master))}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`);
    this.zip.file(relFile(part), relsXml(rels));
    await this.contentType(part, CT.slide);

    const doc = await this.doc('ppt/presentation.xml');
    const listEl = await this.slideList();
    const ids = childEls(listEl).map((e) => Number(e.getAttribute('id')) || 0);
    const entry = doc.createElementNS(NS_P, 'p:sldId');
    entry.setAttribute('id', String(Math.max(255, ...ids) + 1));
    entry.setAttributeNS(NS_R, 'r:id', await this.addRel('ppt/presentation.xml', 'slide', part));
    const before = childEls(listEl).filter((e) => e.localName === 'sldId')[at];
    listEl.insertBefore(entry as never, (before ?? null) as never);
    return part;
  }

  /** Platzhalter so benennen, wie sie im Layout der Vorlage heißen; was es dort nicht gibt, bekommt eine feste Lage */
  private adapt(shapes: string, layout: LayoutInfo): string {
    const phs = Deck.placeholders(layout.root);
    const attrs = (p: { type: string; idx: string }) => `${p.type === 'obj' ? '' : `type="${p.type}" `}${p.idx ? `idx="${p.idx}"` : ''}`.trim();
    const find = (types: string[]) => types.map((t) => phs.find((p) => p.type === t)).find(Boolean);
    return shapes.replace(/<p:ph ([^/]*)\/>/g, (all, a: string) => {
      const type = /type="(\w+)"/.exec(a)?.[1] ?? 'obj';
      const hit = type === 'title' || type === 'ctrTitle' ? find([type, 'ctrTitle', 'title']) : ['obj', 'body', 'subTitle'].includes(type) ? find([type, 'obj', 'body', 'subTitle']) : phs.find((p) => p.type === type);
      return hit ? `<p:ph ${attrs(hit)}/>` : all;
    });
  }

  private async addNotes(slide: string, text: string): Promise<string> {
    const pres = 'ppt/presentation.xml';
    let master = (await this.rels(pres)).find((r) => r.type === 'notesMaster')?.target;
    if (!master || !this.zip.file(master)) {
      master = this.free('ppt/notesMasters', 'notesMaster', 'xml');
      const theme = this.free('ppt/theme', 'theme', 'xml');
      this.zip.file(theme, designParts(makeDesign()).theme);
      this.zip.file(master, notesMasterXml());
      this.zip.file(relFile(master), relsXml([{ id: 'rId1', type: 'theme', target: relative(master, theme) }]));
      await this.contentType(theme, CT.theme);
      await this.contentType(master, CT.notesMaster);
      const doc = await this.doc(pres);
      const root = doc.documentElement as unknown as El;
      const holder = doc.createElementNS(NS_P, 'p:notesMasterIdLst');
      const e = doc.createElementNS(NS_P, 'p:notesMasterId');
      e.setAttributeNS(NS_R, 'r:id', await this.addRel(pres, 'notesMaster', master));
      holder.appendChild(e);
      const old = kid(root, 'notesMasterIdLst');
      if (old) root.removeChild(old as never);
      root.insertBefore(holder as never, kid(root, 'sldMasterIdLst')!.nextSibling);
    }
    const part = this.free('ppt/notesSlides', 'notesSlide', 'xml');
    this.zip.file(part, `${XML}<p:notes ${NS}><p:cSld><p:spTree>${GROUP}<p:sp><p:nvSpPr><p:cNvPr id="2" name="Folienbild"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="Notizen"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${text.split(/\r?\n/).map((t) => paraXml({ text: t })).join('')}</p:txBody></p:sp></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>`);
    this.zip.file(relFile(part), relsXml([{ id: 'rId1', type: 'notesMaster', target: relative(part, master) }, { id: 'rId2', type: 'slide', target: relative(part, slide) }]));
    await this.contentType(part, CT.notes);
    return part;
  }

  // ───────────── Gestaltung wechseln ─────────────

  /** Eigenes Design oder, mit template, die Master und Layouts einer anderen Datei */
  async setDesign(options: DeckOptions, template?: Deck): Promise<void> {
    if (template) {
      const [a, b] = await Promise.all([this, template].map(async (d) => kid(await d.root('ppt/presentation.xml'), 'sldSz')));
      const ratio = (e: El | undefined) => Number(e?.getAttribute('cx') ?? 16) / Number(e?.getAttribute('cy') ?? 9);
      if (Math.abs(ratio(a) - ratio(b)) > 0.02) throw new Error('Die Vorlage hat ein anderes Folienformat als die Präsentation. Erstelle die Präsentation mit CreateDocument und dieser Vorlage neu.');
      if (b) await this.resize(Number(b.getAttribute('cx')), Number(b.getAttribute('cy')));
    } else await this.resize(12_192_000, 6_858_000); // Maße der eigenen Designs
    const slides = await this.slides();
    const kinds = new Map<string, LayoutKind>();
    for (const s of slides) {
      const used = (await this.rels(s.part)).find((r) => r.type === 'slideLayout')?.target;
      const info = this.layouts.find((x) => x.part === used);
      const phs = Deck.placeholders(await this.root(s.part));
      kinds.set(s.part, info?.type === 'title' || phs.some((p) => p.type === 'ctrTitle') ? 'title' : info?.type === 'secHead' ? 'section' : phs.some((p) => ['obj', 'body'].includes(p.type)) ? 'content' : 'titleOnly');
    }
    const pres = 'ppt/presentation.xml';
    const root = await this.root(pres);
    // Alte Master samt Layouts weg, eigene hinein
    const relRoot = await this.root(relFile(pres));
    for (const master of new Set(this.layouts.map((l) => l.master))) {
      const id = (await this.rels(pres)).find((r) => r.target === master)?.id;
      for (const e of childEls(kid(root, 'sldMasterIdLst')!)) if (e.getAttributeNS(NS_R, 'id') === id) e.parentNode!.removeChild(e as never);
      for (const r of childEls(relRoot)) if (r.getAttribute('Id') === id) relRoot.removeChild(r as never);
      const theme = (await this.rels(master)).find((r) => r.type === 'theme')?.target;
      for (const l of this.layouts.filter((x) => x.master === master)) await this.dropPart(l.part);
      await this.dropPart(master);
      if (theme && !(await this.themeShared(theme))) await this.dropPart(theme);
    }
    if (template) await this.adopt(template);
    else await this.writeOwn(options);
    await this.readLayouts();
    for (const s of slides) {
      const layout = this.layoutFor(kinds.get(s.part)!);
      for (const r of childEls(await this.root(relFile(s.part)))) if (r.getAttribute('Type')?.endsWith('/slideLayout')) r.setAttribute('Target', relative(s.part, layout.part));
      await this.cleanSlide(s.part, layout);
      await this.refit(s.part, (await this.look(layout)).font);
    }
  }

  /** Die Schrift des neuen Designs kann breiter laufen: Text in freien Kästen so weit verkleinern, dass Wörter ganz bleiben. Kästen einer Reihe behalten dieselbe Größe */
  private async refit(part: string, font: string): Promise<void> {
    const rows = new Map<string, { sizes: El[]; by: number }>();
    for (const sp of childEls(path(await this.root(part), 'cSld/spTree')!)) {
      const [off, ext, body] = [path(sp, 'spPr/xfrm/off'), path(sp, 'spPr/xfrm/ext'), kid(sp, 'txBody')];
      if (!off || !ext || !body || path(sp, 'nvSpPr/nvPr/ph')) continue;
      const pr = kid(body, 'bodyPr');
      const inset = (n: string, or: number) => Number(pr?.getAttribute(n) ?? or);
      const width = (Number(ext.getAttribute('cx')) - inset('lIns', 91_440) - inset('rIns', 91_440)) / 12_700;
      const height = (Number(ext.getAttribute('cy')) - inset('tIns', 45_720) - inset('bIns', 45_720)) / 12_700;
      const sizes: El[] = [];
      const blocks: TextBlock[] = [];
      for (const p of childEls(body).filter((e) => e.localName === 'p')) {
        const runs = childEls(p).filter((e) => e.localName === 'r');
        const sized = [...runs.map((r) => kid(r, 'rPr')), kid(p, 'endParaRPr')].filter((e): e is El => !!e?.getAttribute('sz'));
        sizes.push(...sized);
        if (!runs.length) continue;
        const size = Math.max(...runs.map((r) => Number(kid(r, 'rPr')?.getAttribute('sz') ?? 1800))) / 100;
        blocks.push({ text: runs.map((r) => kid(r, 't')?.textContent ?? '').join(''), size, bold: runs.every((r) => kid(r, 'rPr')?.getAttribute('b') === '1'), before: Number(path(p, 'pPr/spcBef/spcPts')?.getAttribute('val') ?? 0) / 100, indent: Number(kid(p, 'pPr')?.getAttribute('marL') ?? 0) / 12_700 });
      }
      if (!sizes.length || !blocks.length || width < 20 || pr?.getAttribute('wrap') === 'none') continue;
      const fits = (by: number) => {
        const now = blocks.map((b) => ({ ...b, size: b.size * by }));
        return now.every((b) => longestWord(b.text, b.size, font, b.bold) * 1.05 <= width - (b.indent ?? 0)) && textHeight(now, width, font) <= height * 1.02;
      };
      let by = 1;
      while (by > 0.6 && !fits(by)) by -= 0.04;
      const key = ['cx', 'cy'].map((a) => Math.round(Number(ext.getAttribute(a)) / 50_000)).concat(Math.round(Number(off.getAttribute('y')) / 50_000)).join();
      const row = rows.get(key) ?? { sizes: [], by: 1 };
      rows.set(key, { sizes: [...row.sizes, ...sizes], by: Math.min(row.by, by) });
    }
    for (const { sizes, by } of rows.values()) if (by < 1) for (const e of sizes) e.setAttribute('sz', String(Math.floor((Number(e.getAttribute('sz')) * by) / 50) * 50));
  }
  /** Folienformat wechseln; Formen, Schriften und Tabellen der vorhandenen Folien wachsen im selben Verhältnis mit */
  private async resize(cx: number, cy: number): Promise<void> {
    const size = kid(await this.root('ppt/presentation.xml'), 'sldSz');
    const [w, h] = [Number(size?.getAttribute('cx')) || cx, Number(size?.getAttribute('cy')) || cy];
    if (!size || (Math.abs(w - cx) < 9525 && Math.abs(h - cy) < 9525)) return;
    size.setAttribute('cx', String(cx));
    size.setAttribute('cy', String(cy));
    size.removeAttribute('type');
    const [sx, sy] = [cx / w, cy / h];
    const s = Math.min(sx, sy);
    const scale = (e: El, name: string, by: number, step = 1) => {
      const v = Number(e.getAttribute(name));
      if (e.getAttribute(name) && Number.isFinite(v)) e.setAttribute(name, String(Math.round((v * by) / step) * step));
    };
    for (const { part } of await this.slides()) {
      const tree = path(await this.root(part), 'cSld/spTree');
      for (const shape of tree ? childEls(tree) : []) {
        const picture = shape.localName === 'pic';
        const xfrm = path(shape, 'spPr/xfrm') ?? path(shape, 'grpSpPr/xfrm') ?? kid(shape, 'xfrm');
        const [off, ext] = [kid(xfrm, 'off'), kid(xfrm, 'ext')];
        if (off) { scale(off, 'x', sx); scale(off, 'y', sy); }
        if (ext) { scale(ext, 'cx', picture ? s : sx); scale(ext, 'cy', picture ? s : sy); }
      }
      if (!tree) continue;
      for (const e of Array.from(tree.getElementsByTagName('*') as unknown as ArrayLike<El>)) {
        if (['rPr', 'endParaRPr', 'defRPr'].includes(e.localName ?? '')) scale(e, 'sz', s, 100);
        else if (e.localName === 'spcPts') scale(e, 'val', s, 100);
        else if (e.localName === 'gridCol') scale(e, 'w', sx);
        else if (e.localName === 'tr') scale(e, 'h', sy);
        else if (e.localName === 'bodyPr') for (const a of ['lIns', 'rIns', 'tIns', 'bIns']) scale(e, a, s);
        else if (e.localName === 'pPr') for (const a of ['marL', 'indent']) scale(e, a, s);
      }
    }
  }

  private async writeOwn(options: DeckOptions): Promise<void> {
    const parts = designParts(makeDesign(options.design));
    const clash = this.zip.file('ppt/theme/theme1.xml');
    // Das Farbschema des Notizmasters kann theme1 heißen: dann bekommt es einen anderen Namen
    if (clash) await this.renameTheme('ppt/theme/theme1.xml');
    for (const f of ['ppt/slideMasters/slideMaster1.xml', ...parts.layouts.map((l) => `ppt/slideLayouts/${l.file}`), 'ppt/theme/theme1.xml']) {
      this.docs.delete(f);
      this.docs.delete(relFile(f));
    }
    writeDesign(this.zip, parts);
    await this.contentType('ppt/slideMasters/slideMaster1.xml', CT.master);
    await this.contentType('ppt/theme/theme1.xml', CT.theme);
    for (const l of parts.layouts) await this.contentType(`ppt/slideLayouts/${l.file}`, CT.layout);
    const pres = 'ppt/presentation.xml';
    const doc = await this.doc(pres);
    const e = doc.createElementNS(NS_P, 'p:sldMasterId');
    e.setAttribute('id', '2147483648');
    e.setAttributeNS(NS_R, 'r:id', await this.addRel(pres, 'slideMaster', 'ppt/slideMasters/slideMaster1.xml'));
    kid(doc.documentElement as unknown as El, 'sldMasterIdLst')!.appendChild(e as never);
  }

  /** Master, Layouts, Farbschema und Bilder einer Vorlage unter freien Namen hereinholen */
  private async adopt(from: Deck): Promise<void> {
    const pres = 'ppt/presentation.xml';
    const types = childEls(await from.root('[Content_Types].xml'));
    const names = new Map<string, string>();
    const copy = async (part: string): Promise<string> => {
      const known = names.get(part);
      if (known) return known;
      const file = from.zip.file(part);
      if (!file) return part;
      const [, stem, ext] = /([^/]*?)\d*\.(\w+)$/.exec(part) ?? [, 'teil', 'bin'];
      const name = this.free(dirname(part), stem || 'teil', ext!);
      names.set(part, name);
      this.docs.delete(name);
      this.zip.file(name, await file.async('uint8array'));
      const type = types.find((t) => t.localName === 'Override' && t.getAttribute('PartName') === `/${part}`)?.getAttribute('ContentType');
      if (type) await this.contentType(name, type);
      else {
        const byExt = types.find((t) => t.localName === 'Default' && t.getAttribute('Extension')?.toLowerCase() === ext!.toLowerCase())?.getAttribute('ContentType');
        if (byExt) await this.defaultType(ext!.toLowerCase(), byExt);
      }
      const rels = await from.rels(part);
      if (rels.length) {
        const xml = childEls(await from.root(relFile(part)));
        const out: string[] = [];
        for (const [i, r] of rels.entries()) {
          const target = r.external ? r.target : relative(name, await copy(r.target));
          out.push(`<Relationship Id="${r.id}" Type="${xml[i]!.getAttribute('Type')}" Target="${escapeXml(target)}"${r.external ? ' TargetMode="External"' : ''}/>`);
        }
        this.docs.delete(relFile(name));
        this.zip.file(relFile(name), `${XML}<Relationships xmlns="${REL_NS}">${out.join('')}</Relationships>`);
      }
      return name;
    };
    const doc = await this.doc(pres);
    const listEl = kid(doc.documentElement as unknown as El, 'sldMasterIdLst')!;
    const targets = new Map((await from.rels(pres)).map((r) => [r.id, r.target]));
    for (const m of childEls(kid(await from.root(pres), 'sldMasterIdLst')!)) {
      const master = targets.get(m.getAttributeNS(NS_R, 'id') ?? '');
      if (!master) continue;
      const e = doc.createElementNS(NS_P, 'p:sldMasterId');
      if (m.getAttribute('id')) e.setAttribute('id', m.getAttribute('id')!);
      e.setAttributeNS(NS_R, 'r:id', await this.addRel(pres, 'slideMaster', await copy(master)));
      listEl.appendChild(e as never);
    }
  }
  private async dropPart(part: string): Promise<void> {
    this.drop(part);
    this.drop(relFile(part));
    await this.contentType(part, null);
  }
  private async themeShared(theme: string): Promise<boolean> {
    for (const f of Object.keys(this.zip.files)) if (/^ppt\/(slideMasters|notesMasters|handoutMasters)\/_rels\//.test(f)) {
      const owner = f.replace('/_rels/', '/').replace(/\.rels$/, '');
      if (this.zip.file(owner) && (await this.rels(owner)).some((r) => r.target === theme)) return true;
    }
    return false;
  }
  private async renameTheme(old: string): Promise<void> {
    const name = this.free('ppt/theme', 'theme', 'xml');
    this.zip.file(name, await this.zip.file(old)!.async('uint8array'));
    await this.dropPart(old);
    await this.contentType(name, CT.theme);
    for (const f of Object.keys(this.zip.files)) if (/^ppt\/(notesMasters|handoutMasters)\/_rels\//.test(f)) {
      const owner = f.replace('/_rels/', '/').replace(/\.rels$/, '');
      for (const r of childEls(await this.root(f))) if (resolvePath(owner, r.getAttribute('Target') ?? '') === old) r.setAttribute('Target', relative(owner, name));
    }
  }

  /** Von Hand gesetzte Farben, Schriften und Hintergründe entfernen, die das neue Design überdecken würden */
  private async cleanSlide(part: string, layout: LayoutInfo): Promise<void> {
    const root = await this.root(part);
    const bg = path(root, 'cSld/bg');
    if (bg) bg.parentNode!.removeChild(bg as never);
    const phs = Deck.placeholders(layout.root);
    for (const p of Deck.placeholders(root)) {
      const ph = childEls(p.sp).map((c) => path(c, 'nvPr/ph')).find(Boolean)!;
      const same = p.type === 'title' || p.type === 'ctrTitle' ? phs.find((x) => x.type === 'title' || x.type === 'ctrTitle') : ['obj', 'body', 'subTitle'].includes(p.type) ? phs.find((x) => ['obj', 'body', 'subTitle'].includes(x.type)) : undefined;
      if (same) {
        if (same.type === 'obj') ph.removeAttribute('type');
        else ph.setAttribute('type', same.type);
        if (same.idx) ph.setAttribute('idx', same.idx);
        else ph.removeAttribute('idx');
        // Titel stehen im neuen Design an fester Stelle; verschobener Inhalt bleibt, wo er ist
        const x = path(p.sp, 'spPr/xfrm');
        if (x && /itle$/.test(same.type)) x.parentNode!.removeChild(x as never);
      }
      const walk = (e: El) => {
        for (const c of childEls(e)) {
          if (['rPr', 'endParaRPr', 'defRPr'].includes(c.localName ?? '')) {
            for (const f of childEls(c)) if (['solidFill', 'gradFill', 'latin', 'ea', 'cs', 'effectLst', 'highlight'].includes(f.localName ?? '')) c.removeChild(f as never);
            if (/itle$/.test(p.type) || Number(c.getAttribute('sz') ?? 1600) < 1400) c.removeAttribute('sz');
          }
          walk(c);
        }
      };
      const body = kid(p.sp, 'txBody');
      if (body) walk(body);
      for (const n of ['solidFill', 'gradFill', 'ln']) {
        const f = path(p.sp, `spPr/${n}`);
        if (f) f.parentNode!.removeChild(f as never);
      }
    }
    // Schwarz oder Weiß auf Akzentflächen neu wählen: Die Akzentfarben sind jetzt andere
    const { hex } = await this.look(layout);
    const accentOf = (e: El | undefined) => /^accent\d$/.exec(path(e, 'solidFill/schemeClr')?.getAttribute('val') ?? '')?.[0];
    const repaint = (e: El, ink: string) => {
      for (const c of childEls(e)) {
        if (c.localName === 'srgbClr' && ['FFFFFF', '14181F'].includes(c.getAttribute('val') ?? '')) c.setAttribute('val', ink);
        repaint(c, ink);
      }
    };
    let ground: string | undefined;
    for (const sp of childEls(path(root, 'cSld/spTree') ?? root)) {
      const name = path(sp, 'nvSpPr/cNvPr')?.getAttribute('name') ?? '';
      if (/^Symbol /.test(name)) {
        if (ground) repaint(kid(sp, 'spPr')!, inkOn(hex(ground)));
        continue;
      }
      ground = accentOf(kid(sp, 'spPr'));
      const body = kid(sp, 'txBody');
      if (ground && body) repaint(body, inkOn(hex(ground)));
      // Akzentfarbene Schrift auf heller Fläche, die mit den neuen Farben nicht mehr lesbar wäre
      const surface = path(sp, 'spPr/solidFill/schemeClr')?.getAttribute('val');
      if (body && surface && !ground) {
        for (const c of Array.from(body.getElementsByTagNameNS(NS_A, 'schemeClr') as unknown as ArrayLike<El>)) {
          const color = c.getAttribute('val') ?? '';
          if (/^accent/.test(color) && (c.parentNode as unknown as El).localName === 'solidFill' && contrast(hex(color), hex(surface)) < 2.6) c.setAttribute('val', 'tx1');
        }
      }
      for (const row of childEls(path(sp, 'graphic/graphicData/tbl') ?? root).filter((e) => e.localName === 'tr')) for (const tc of childEls(row)) {
        const fill = accentOf(kid(tc, 'tcPr'));
        if (fill) repaint(kid(tc, 'txBody')!, inkOn(hex(fill)));
      }
    }
  }

  async order(parts: string[]): Promise<void> {
    const listEl = await this.slideList();
    const byPart = new Map((await this.slides()).map((s) => [s.part, s.entry]));
    for (const p of parts) listEl.appendChild(byPart.get(p) as never);
  }

  async asTemplate(): Promise<void> {
    for (const s of await this.slides()) await this.remove(s.part);
    await this.contentType('ppt/presentation.xml', CT.main);
    await this.forgetSections();
  }

  async save(): Promise<Uint8Array> {
    await this.forgetSections();
    for (const [part, doc] of this.docs) if (this.zip.file(part)) this.zip.file(part, serialize(doc));
    // [Content_Types].xml gehört an den Anfang des Archivs
    const out = new JSZip();
    const names = Object.keys(this.zip.files).filter((n) => !this.zip.files[n]!.dir);
    for (const n of ['[Content_Types].xml', ...names.filter((x) => x !== '[Content_Types].xml')]) out.file(n, await this.zip.file(n)!.async('uint8array'));
    return out.generateAsync({ type: 'uint8array', compression: 'DEFLATE', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' });
  }
}

const short = (t = '') => (t.length > 50 ? `${t.slice(0, 49)}…` : t);

export async function createDeck(spec: Omit<Extract<CreateDocumentSpec, { format: 'pptx' }>, 'format'>): Promise<DeckResult> {
  const slides = [...spec.slides];
  // Erste Folie ohne Stichpunkte = Titelfolie; mit (Name, Datum) nur, wenn sie wie das Dokument heißt
  const first = slides[0];
  if (first && !first.layout) {
    const points = [first.bullets ?? []].flat().length;
    const cover = !points || spec.title?.trim() === first.title?.trim();
    slides[0] = { ...first, layout: normalizeSlide(first, cover).layout };
  }
  // Eine einzelne Folie mit fester Art (Netzplan, Diagramm) ist genau das, was gewünscht war
  if (!first || (spec.title && (slides.length > 1 || !spec.slides[0]!.layout) && slides[0]!.layout !== 'title')) slides.unshift({ layout: 'title', title: spec.title || 'Präsentation' });
  const deck = spec.template ? await Deck.open(spec.template) : await Deck.blank(spec, spec.title ?? slides[0]!.title);
  // Eine Vorlage bringt ihre Gestaltung mit; spec.design gilt nur ohne sie
  if (spec.template) await deck.asTemplate();
  for (const [i, s] of slides.entries()) await deck.add(s, i, spec, `Folie ${i + 1} („${short(s.title)}“)`);
  return { bytes: await deck.save(), changed: slides.map((_, i) => i + 1), warnings: deck.warnings };
}

const LOST = { chart: 'Diagramm', table: 'Tabelle', image: 'Bild' };

/** Nennt die Folie irgendwo (auch in Spalten oder Elementen) dieses Feld? */
function names(v: unknown, key: string): boolean {
  return !!v && typeof v === 'object' && Object.entries(v).some(([k, x]) => (k === key && !!x) || names(x, key));
}

export async function changeDeck(bytes: Uint8Array, c: DeckChanges): Promise<DeckResult> {
  const deck = await Deck.open(bytes);
  const old = (await deck.slides()).map((s) => s.part);
  const check = (n: number) => {
    if (!Number.isInteger(n) || n < 1 || n > old.length) throw new Error(n === undefined ? 'In replace fehlt slide, die Nummer der Folie. Neue Folien gehören in insert.' : `Folie ${n} gibt es nicht (vorhanden: 1 bis ${old.length}).${n > old.length ? ' Neue Folien gehören in insert, ohne after ans Ende.' : ''}`);
  };
  for (const n of [...(c.delete ?? []), ...(c.order ?? []), ...(c.replace ?? []).map((r) => r.slide), ...(c.insert ?? []).flatMap((i) => (i.after ? [i.after] : []))]) check(n);
  if (c.order && new Set(c.order).size !== c.order.length) throw new Error('order nennt eine Folie doppelt.');
  if (c.template) await deck.setDesign(c, await Deck.open(c.template));
  else if (c.design) {
    if (!c.dropTemplate && !(await deck.isOwn())) throw new Error('Die Präsentation folgt einer Vorlage, design würde sie ersetzen. Nur wenn der Nutzer das ausdrücklich will: template "keine" zusammen mit design angeben. Eine andere Vorlage wählt template.');
    await deck.setDesign(c);
  }

  // Reihenfolge erst als Plan aufstellen: Nummern beziehen sich auf den alten Stand
  type Step = { old?: string; spec?: SlideSpec };
  const gone = new Set((c.delete ?? []).map((n) => n - 1));
  const order = c.order ? [...c.order.map((n) => n - 1), ...old.map((_, i) => i).filter((i) => !c.order!.includes(i + 1))] : old.map((_, i) => i);
  const after = (n: number): Step[] => (c.insert ?? []).filter((i) => (i.after ?? old.length) === n).map((spec) => ({ spec }));
  const plan: Step[] = [...after(0)];
  for (const i of order) {
    const spec = (c.replace ?? []).find((r) => r.slide === i + 1);
    if (!gone.has(i)) plan.push({ old: old[i]!, spec });
    if (!c.order) plan.push(...after(i + 1));
  }
  if (c.order) plan.push(...(c.insert ?? []).filter((i) => i.after !== 0).map((spec) => ({ spec })));
  if (!plan.length) throw new Error('Damit bliebe keine Folie übrig.');

  // Neue Folien bekommen dieselbe Fußzeile wie die übrigen
  const options = { ...c, footer: c.footer ?? (await deck.footer(old)) };
  const parts: string[] = [];
  const changed: number[] = [];
  for (const [i, step] of plan.entries()) {
    if (!step.spec) {
      parts.push(step.old!);
      if (c.design || c.template) changed.push(i + 1);
      continue;
    }
    const notes = step.spec.notes ?? (step.old ? await deck.notesOf(step.old) : undefined);
    const lost = step.old ? (await deck.objectsOn(step.old)).filter((k) => !names(step.spec, k)) : [];
    if (lost.length) deck.warnings.push(`Folie ${i + 1}: Was hier vorher stand (${lost.map((k) => LOST[k]).join(', ')}), ist weg, denn replace ersetzt die ganze Folie. Soll es bleiben, sende die Folie noch einmal mit ${lost.join(' und ')}. Nur Texte ändert OfficeEdit.`);
    const layout = step.spec.layout ?? (i === 0 && step.old ? undefined : normalizeSlide(step.spec, false).layout);
    parts.push(await deck.add({ ...step.spec, notes, layout }, i, options, `Folie ${i + 1} („${short(step.spec.title)}“)`));
    changed.push(i + 1);
  }
  for (const p of old) if (!parts.includes(p)) await deck.remove(p);
  await deck.order(parts);
  return { bytes: await deck.save(), changed, warnings: deck.warnings };
}
