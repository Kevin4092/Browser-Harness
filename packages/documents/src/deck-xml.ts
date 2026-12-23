/** Bausteine für Folien in PresentationML: Farben, Absätze, Formen, Tabellen. Maße in cm, Schriftgrößen in pt. */
import { type IconName, iconGeometry } from './icons.js';
import { inlineRuns } from './text-fit.js';
import { escapeXml } from './util.js';

export const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
export const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
export const NS_P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
export const NS = `xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"`;
export const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
export const emu = (cm: number): number => Math.round(cm * 360_000);
export const PT_PER_CM = 72 / 2.54;

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
/** Designfarbe (accent1, bg1 …) mit optionaler Änderung: „tx1+lumMod:65000,lumOff:35000“, oder RRGGBB */
export type Color = string;

export function colorXml(c: Color): string {
  const [base, mods] = c.split('+') as [string, string | undefined];
  const inner = (mods ?? '').split(',').filter(Boolean).map((m) => `<a:${m.split(':')[0]} val="${m.split(':')[1]}"/>`).join('');
  const tag = /^[0-9A-Fa-f]{6}$/.test(base) ? 'srgbClr' : 'schemeClr';
  return `<a:${tag} val="${base}">${inner}</a:${tag}>`;
}
export const fillXml = (c: Color | undefined): string => (c ? `<a:solidFill>${colorXml(c)}</a:solidFill>` : '<a:noFill/>');
export const xfrm = (b: Box, tag = 'a'): string => `<${tag}:xfrm><a:off x="${emu(b.x)}" y="${emu(b.y)}"/><a:ext cx="${emu(b.w)}" cy="${emu(b.h)}"/></${tag}:xfrm>`;

export interface Para {
  text: string;
  /** ohne Angabe gilt die Größe des Platzhalters */
  size?: number;
  bold?: boolean;
  color?: Color;
  align?: 'l' | 'ctr' | 'r';
  /** Abstand davor in pt */
  before?: number;
  bullet?: boolean;
  /** Farbe des Aufzählungszeichens */
  mark?: Color;
  heading?: boolean;
}

export function paraXml(p: Para): string {
  const indent = p.bullet ? Math.round((p.size ?? 18) * 1.15 * 12_700) : 0;
  const pPr = `<a:pPr${indent ? ` marL="${indent}" indent="-${indent}"` : ''}${p.align ? ` algn="${p.align}"` : ''}>${p.before !== undefined ? `<a:spcBef><a:spcPts val="${Math.round(p.before * 100)}"/></a:spcBef>` : ''}${p.bullet ? `${p.mark ? `<a:buClr>${colorXml(p.mark)}</a:buClr>` : ''}<a:buFont typeface="Arial"/><a:buChar char="•"/>` : ''}</a:pPr>`;
  const run = (text: string, bold: boolean) =>
    `<a:r><a:rPr lang="de-DE"${p.size ? ` sz="${Math.round(p.size * 100)}"` : ''}${bold || p.bold ? ' b="1"' : ''} dirty="0">${p.color ? fillXml(p.color) : ''}${p.heading ? '<a:latin typeface="+mj-lt"/>' : ''}</a:rPr><a:t>${escapeXml(text)}</a:t></a:r>`;
  const body = inlineRuns(p.text).flatMap((r) => r.text.split('\n').flatMap((t, i) => [...(i ? ['<a:br/>'] : []), ...(t ? [run(t, r.bold)] : [])])).join('');
  return `<a:p>${pPr}${body || '<a:endParaRPr lang="de-DE"/>'}</a:p>`;
}

export interface ShapeOptions {
  name: string;
  /** schon vergebene Nummer, wenn andere Formen darauf verweisen */
  id?: number;
  dashed?: boolean;
  geometry?: string;
  /** Rundung in cm */
  radius?: number;
  fill?: Color;
  line?: { color: Color; width: number };
  text?: Para[];
  anchor?: 't' | 'ctr' | 'b';
  /** Innenabstände links, oben, rechts, unten in cm */
  inset?: [number, number, number, number];
  descr?: string;
}

/** Sammelt die Formen einer Folie und vergibt ihre Nummern */
export class Canvas {
  readonly out: string[] = [];
  private id = 1;
  next = (): number => ++this.id;

  raw(make: (id: number) => string): void {
    this.out.push(make(this.next()));
  }

  shape(b: Box, o: ShapeOptions): void {
    const id = o.id ?? this.next();
    const geometry = o.geometry?.startsWith('<') ? o.geometry : `<a:prstGeom prst="${o.geometry ?? (o.radius ? 'roundRect' : 'rect')}"><a:avLst>${o.radius ? `<a:gd name="adj" fmla="val ${Math.round(Math.min(0.5, o.radius / Math.min(b.w, b.h)) * 100_000)}"/>` : ''}</a:avLst></a:prstGeom>`;
    const [l, t, r, bottom] = (o.inset ?? [0, 0, 0, 0]).map(emu);
    const text = `<p:txBody><a:bodyPr wrap="square" lIns="${l}" tIns="${t}" rIns="${r}" bIns="${bottom}" anchor="${o.anchor ?? 't'}" rtlCol="0"><a:noAutofit/></a:bodyPr><a:lstStyle/>${o.text?.length ? o.text.map(paraXml).join('') : '<a:p><a:endParaRPr lang="de-DE"/></a:p>'}</p:txBody>`;
    this.out.push(`<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${escapeXml(o.name)} ${id}"${o.descr ? ` descr="${escapeXml(o.descr)}"` : ''}/><p:cNvSpPr${o.fill || o.line ? '' : ' txBox="1"'}/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(b)}${geometry}${fillXml(o.fill)}<a:ln${o.line ? ` w="${Math.round(o.line.width * 12_700)}"` : ''}>${fillXml(o.line?.color)}${o.dashed ? '<a:prstDash val="dash"/>' : ''}</a:ln></p:spPr>${text}</p:sp>`);
  }

  icon(name: IconName, b: Box, color: Color): void {
    this.shape(b, { name: `Symbol ${name}`, geometry: iconGeometry(name), fill: color });
  }

  /** Text in einem Platzhalter der Vorlage: Gestaltung kommt aus Layout und Master */
  placeholder(ph: string, name: string, paras: Para[], b?: Box, fill?: Color): void {
    const id = this.next();
    this.out.push(`<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name} ${id}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph ${ph}/></p:nvPr></p:nvSpPr><p:spPr>${b ? xfrm(b) : ''}${fill ? fillXml(fill) : ''}</p:spPr><p:txBody><a:bodyPr><a:normAutofit/></a:bodyPr><a:lstStyle/>${paras.map(paraXml).join('')}</p:txBody></p:sp>`);
  }

  slideNumber(ph: string, o?: { fill?: Color; color?: Color }): void {
    const id = this.next();
    this.out.push(`<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Foliennummer ${id}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph ${ph}/></p:nvPr></p:nvSpPr><p:spPr>${o?.fill ? fillXml(o.fill) : ''}</p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:fld id="{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}" type="slidenum"><a:rPr lang="de-DE">${o?.color ? fillXml(o.color) : ''}</a:rPr><a:t>‹Nr.›</a:t></a:fld><a:endParaRPr lang="de-DE"/></a:p></p:txBody></p:sp>`);
  }

  /** crop = Anteile links, oben, rechts, unten */
  picture(b: Box, rel: string, descr: string, crop: [number, number, number, number] = [0, 0, 0, 0], radius = 0): void {
    const id = this.next();
    const [l, t, r, bottom] = crop.map((v) => Math.round(v * 100_000));
    this.out.push(`<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Bild ${id}" descr="${escapeXml(descr)}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${rel}"/><a:srcRect l="${l}" t="${t}" r="${r}" b="${bottom}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${xfrm(b)}<a:prstGeom prst="${radius ? 'roundRect' : 'rect'}"><a:avLst>${radius ? `<a:gd name="adj" fmla="val ${Math.round((radius / Math.min(b.w, b.h)) * 100_000)}"/>` : ''}</a:avLst></a:prstGeom></p:spPr></p:pic>`);
  }

  chart(b: Box, rel: string, descr: string): void {
    const id = this.next();
    this.out.push(`<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Diagramm ${id}" descr="${escapeXml(descr)}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>${xfrm(b, 'p')}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="${rel}"/></a:graphicData></a:graphic></p:graphicFrame>`);
  }

  table(b: Box, widths: number[], rows: { height: number; cells: { para: Para; fill?: Color }[] }[], line: Color): void {
    const id = this.next();
    const edge = (n: string, on: boolean) => `<a:${n}${on ? ' w="9525"' : ''}>${on ? fillXml(line) : '<a:noFill/>'}</a:${n}>`;
    const cell = (c: { para: Para; fill?: Color }) => `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/>${paraXml(c.para)}</a:txBody><a:tcPr marL="${emu(0.3)}" marR="${emu(0.3)}" marT="${emu(0.12)}" marB="${emu(0.12)}" anchor="ctr">${edge('lnL', false)}${edge('lnR', false)}${edge('lnT', false)}${edge('lnB', true)}${fillXml(c.fill)}</a:tcPr></a:tc>`;
    this.out.push(`<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Tabelle ${id}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>${xfrm(b, 'p')}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1"/><a:tblGrid>${widths.map((w) => `<a:gridCol w="${emu(w)}"/>`).join('')}</a:tblGrid>${rows.map((r) => `<a:tr h="${emu(r.height)}">${r.cells.map(cell).join('')}</a:tr>`).join('')}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`);
  }
}

export const GROUP = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
