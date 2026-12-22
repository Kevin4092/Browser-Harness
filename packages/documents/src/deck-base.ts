/** Leere Präsentation mit eigenem Folienmaster: Titelfolie, Abschnitt, Titel und Inhalt, Nur Titel. Alles lässt sich in PowerPoint über den Master ändern. */
import type JSZip from 'jszip';
import { type Box, Canvas, type Color, colorXml, emu, fillXml, GROUP, NS, NS_A, NS_R, XML, xfrm } from './deck-xml.js';
import type { Design } from './design.js';
import { escapeXml } from './util.js';

export const SLIDE_W = 33.867;
export const SLIDE_H = 19.05;
const TITLE: Box = { x: 1.6, y: 0.85, w: 30.67, h: 2.3 };
const BODY: Box = { x: 1.6, y: 3.9, w: 30.67, h: 13.3 };

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
export const relsXml = (items: { id: string; type: string; target: string }[]): string =>
  `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map((r) => `<Relationship Id="${r.id}" Type="${r.type.includes('/') ? r.type : `${REL}/${r.type}`}" Target="${r.target}"/>`).join('')}</Relationships>`;

/** Text zweiter Ordnung, aus der Textfarbe abgeleitet, damit er zu jedem Design passt */
export const MUTED: Color = 'tx1+alpha:72000';
/** Feine Linien: ein Grau, das auf hellen und dunklen Folien dezent bleibt */
export const HAIRLINE: Color = '9AA3B0';

export function themeXml(d: Design): string {
  const clr = (n: string, v: string) => `<a:${n}><a:srgbClr val="${v}"/></a:${n}>`;
  // Bei dunklen Designs tauscht der Master Vorder- und Hintergrund (clrMap): dk1 bleibt die dunkle Farbe
  const [dk1, lt1, dk2, lt2] = d.dark ? [d.background, d.text, d.surface, d.muted] : [d.text, d.background, d.cover, d.surface];
  const fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  const ln = (w: number) => `<a:ln w="${w}" cap="flat" cmpd="sng" algn="ctr">${fill}<a:prstDash val="solid"/></a:ln>`;
  const font = (n: string) => `<a:${n}><a:latin typeface="${escapeXml(d.font)}"/><a:ea typeface=""/><a:cs typeface=""/></a:${n}>`;
  return `${XML}<a:theme xmlns:a="${NS_A}" name="${d.name}"><a:themeElements><a:clrScheme name="${d.name}">${clr('dk1', dk1)}${clr('lt1', lt1)}${clr('dk2', dk2)}${clr('lt2', lt2)}${d.accents.map((c, i) => clr(`accent${i + 1}`, c)).join('')}${clr('hlink', d.accents[0])}${clr('folHlink', d.accents[1])}</a:clrScheme><a:fontScheme name="${d.name}">${font('majorFont')}${font('minorFont')}</a:fontScheme><a:fmtScheme name="Office"><a:fillStyleLst>${fill}${fill}${fill}</a:fillStyleLst><a:lnStyleLst>${ln(6350)}${ln(12700)}${ln(19050)}</a:lnStyleLst><a:effectStyleLst>${'<a:effectStyle><a:effectLst/></a:effectStyle>'.repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${fill}${fill}${fill}</a:bgFillStyleLst></a:fmtScheme></a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>`;
}

interface Style {
  size: number;
  color: Color;
  bold?: boolean;
  align?: string;
}
/** Platzhalter in Master und Layout, mit eigener Schrift für Ebene 1 */
function ph(id: number, name: string, type: string, prompt: string, box?: Box, o: { style?: Style; anchor?: string; number?: boolean } = {}): string {
  const s = o.style;
  const list = s ? `<a:lstStyle><a:lvl1pPr marL="0" indent="0" algn="${s.align ?? 'l'}"><a:buNone/><a:defRPr sz="${s.size * 100}" b="${s.bold ? 1 : 0}">${fillXml(s.color)}</a:defRPr></a:lvl1pPr></a:lstStyle>` : '<a:lstStyle/>';
  const text = o.number ? '<a:fld id="{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}" type="slidenum"><a:rPr lang="de-DE"/><a:t>‹Nr.›</a:t></a:fld>' : prompt ? `<a:r><a:rPr lang="de-DE"/><a:t>${prompt}</a:t></a:r>` : '';
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph ${type}/></p:nvPr></p:nvSpPr><p:spPr>${box ? `${xfrm(box)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>` : ''}</p:spPr><p:txBody><a:bodyPr${box ? ` lIns="0" rIns="0" anchor="${o.anchor ?? 't'}"` : ''}><a:normAutofit/></a:bodyPr>${list}<a:p>${text}<a:endParaRPr lang="de-DE"/></a:p></p:txBody></p:sp>`;
}

const bg = (c: Color) => `<p:bg><p:bgPr>${fillXml(c)}<a:effectLst/></p:bgPr></p:bg>`;
const level = (n: number, size: number, d: Design) => `<a:lvl${n}pPr marL="${342900 * n}" indent="-342900" algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1"><a:lnSpc><a:spcPct val="100000"/></a:lnSpc><a:spcBef><a:spcPts val="${n === 1 ? 1200 : 500}"/></a:spcBef><a:buClr>${colorXml('accent1')}</a:buClr><a:buFont typeface="Arial"/><a:buChar char="${n === 1 ? '•' : '–'}"/><a:defRPr sz="${size * 100}" kern="1200">${fillXml(n > 2 ? MUTED : 'tx1')}<a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl${n}pPr>`;

/** Kreis, am Folienrand abgeschnitten: Im Editor und in Miniaturen sähe man sonst, was übersteht */
function clippedCircle(x: number, y: number, size: number): { box: Box; geometry: string } {
  const r = size / 2;
  const box = { x: Math.max(0, x), y: Math.max(0, y), w: 0, h: 0 };
  box.w = Math.min(SLIDE_W, x + size) - box.x;
  box.h = Math.min(SLIDE_H, y + size) - box.y;
  if (box.w === size && box.h === size) return { box, geometry: 'ellipse' };
  type P = [number, number];
  let points: P[] = Array.from({ length: 180 }, (_, i) => [x + r + r * Math.cos((i * Math.PI) / 90), y + r + r * Math.sin((i * Math.PI) / 90)]);
  // Nacheinander an allen vier Kanten abschneiden
  const edges: [0 | 1, number, number][] = [[0, 0, 1], [0, SLIDE_W, -1], [1, 0, 1], [1, SLIDE_H, -1]];
  for (const [axis, limit, side] of edges) {
    const inside = (p: P) => (p[axis] - limit) * side >= 0;
    points = points.flatMap((p, i) => {
      const q = points[(i + 1) % points.length]!;
      if (inside(p) === inside(q)) return inside(p) ? [p] : [];
      const t = (limit - p[axis]) / (q[axis] - p[axis]);
      const cut: P = [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
      return inside(p) ? [p, cut] : [cut];
    });
  }
  const pt = ([a, b]: P) => `<a:pt x="${Math.round((a - box.x) * 1000)}" y="${Math.round((b - box.y) * 1000)}"/>`;
  return { box, geometry: `<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="r" b="b"/><a:pathLst><a:path w="${Math.round(box.w * 1000)}" h="${Math.round(box.h * 1000)}"><a:moveTo>${pt(points[0]!)}</a:moveTo>${points.slice(1).map((p) => `<a:lnTo>${pt(p)}</a:lnTo>`).join('')}<a:close/></a:path></a:pathLst></a:custGeom>` };
}

/** Schmuckformen des Designs, liegen im Layout bzw. Master und damit hinter dem Inhalt */
function decoration(kind: 'cover' | 'section' | 'content', d: Design): string {
  const c = new Canvas();
  // Nummern der Platzhalter (2 bis 6) freihalten
  for (let i = 0; i < 10; i++) c.next();
  const circle = (x: number, y: number, size: number, fill: Color) => {
    const { box, geometry } = clippedCircle(x, y, size);
    c.shape(box, { name: 'Schmuck', geometry, fill });
  };
  if (kind === 'content') c.shape({ x: 0, y: 1.2, w: 0.45, h: 1.6 }, { name: 'Akzent', fill: 'accent1' });
  else if (kind === 'cover') {
    circle(21.4, -5.2, 17.5, 'accent1+alpha:16000');
    circle(25.2, 7.4, 13.2, 'accent1');
    circle(23.1, 13.6, 3.4, 'accent2');
    c.shape({ x: 2.2, y: 10.5, w: 2.6, h: 0.22 }, { name: 'Akzent', fill: d.dark ? 'accent1' : 'accent2' });
  } else {
    c.shape({ x: 0, y: 0, w: 1.1, h: SLIDE_H }, { name: 'Akzent', fill: 'accent1' });
    circle(22.8, 5.8, 17, 'accent1+alpha:22000');
    circle(28.6, 1.6, 2.4, 'accent2');
  }
  return c.out.join('');
}

export interface BaseLayout {
  file: string;
  xml: string;
}

/** Master, Layouts und Farbschema; wird auch benutzt, um einer bestehenden Präsentation ein neues Design zu geben */
export function designParts(d: Design): { theme: string; master: string; layouts: BaseLayout[] } {
  // Auf der Titelfolie steht der Text immer auf dunklem Grund
  const [cover, ink, soft] = d.dark ? ['bg1', 'tx1', MUTED] : ['tx2', 'FFFFFF', 'FFFFFF+alpha:82000'];
  const map = d.dark ? 'bg1="dk1" tx1="lt1" bg2="dk2" tx2="lt2"' : 'bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2"';
  const foot = (color: Color, own: boolean) =>
    ph(5, 'Fußzeile', 'type="ftr" sz="quarter" idx="11"', '', own ? { x: 1.6, y: 17.75, w: 22, h: 0.8 } : undefined, { style: { size: 10, color }, anchor: 'ctr' }) +
    ph(6, 'Foliennummer', 'type="sldNum" sz="quarter" idx="12"', '', own ? { x: 29.27, y: 17.75, w: 3, h: 0.8 } : undefined, { style: { size: 10, color, align: 'r' }, anchor: 'ctr', number: true });
  const master = `${XML}<p:sldMaster ${NS}><p:cSld>${bg('bg1')}<p:spTree>${GROUP}${decoration('content', d)}${ph(2, 'Titel', 'type="title"', 'Titel bearbeiten', TITLE, { anchor: 'ctr' })}${ph(3, 'Text', 'type="body" idx="1"', 'Text bearbeiten', BODY)}${foot(MUTED, true)}</p:spTree></p:cSld><p:clrMap ${map} accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst>${[1, 2, 3, 4].map((n) => `<p:sldLayoutId id="${2147483648 + n}" r:id="rId${n}"/>`).join('')}</p:sldLayoutIdLst><p:txStyles><p:titleStyle><a:lvl1pPr algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1"><a:lnSpc><a:spcPct val="95000"/></a:lnSpc><a:spcBef><a:spcPct val="0"/></a:spcBef><a:buNone/><a:defRPr sz="3200" b="1" kern="1200">${fillXml('tx1')}<a:latin typeface="+mj-lt"/><a:ea typeface="+mj-ea"/><a:cs typeface="+mj-cs"/></a:defRPr></a:lvl1pPr></p:titleStyle><p:bodyStyle>${level(1, 24, d)}${level(2, 20, d)}${level(3, 16, d)}</p:bodyStyle><p:otherStyle><a:defPPr><a:defRPr lang="de-DE"/></a:defPPr><a:lvl1pPr marL="0" algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1"><a:defRPr sz="1800" kern="1200">${fillXml('tx1')}<a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl1pPr></p:otherStyle></p:txStyles></p:sldMaster>`;
  const layout = (n: number, type: string, name: string, shapes: string, back = '', hideMaster = false): BaseLayout => ({
    file: `slideLayout${n}.xml`,
    xml: `${XML}<p:sldLayout ${NS} type="${type}" preserve="1"${hideMaster ? ' showMasterSp="0"' : ''}><p:cSld name="${name}">${back}<p:spTree>${GROUP}${shapes}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`,
  });
  return {
    theme: themeXml(d),
    master,
    layouts: [
      layout(1, 'title', 'Titelfolie', `${decoration('cover', d)}${ph(2, 'Titel', 'type="ctrTitle"', 'Titel', { x: 2.2, y: 3.4, w: 20.6, h: 6.6 }, { style: { size: 44, color: ink, bold: true }, anchor: 'b' })}${ph(3, 'Untertitel', 'type="subTitle" idx="1"', 'Untertitel', { x: 2.2, y: 11.3, w: 19.6, h: 4.2 }, { style: { size: 22, color: soft } })}`, bg(cover), true),
      layout(2, 'secHead', 'Abschnitt', `${decoration('section', d)}${ph(2, 'Titel', 'type="title"', 'Abschnitt', { x: 3.2, y: 5, w: 22, h: 5 }, { style: { size: 40, color: ink, bold: true }, anchor: 'b' })}${ph(3, 'Text', 'type="body" idx="1"', 'Worum es geht', { x: 3.2, y: 10.5, w: 20, h: 4 }, { style: { size: 22, color: soft } })}${foot(soft, false)}`, bg(cover), true),
      layout(3, 'obj', 'Titel und Inhalt', `${ph(2, 'Titel', 'type="title"', 'Titel')}${ph(3, 'Inhalt', 'idx="1"', 'Text')}${foot(MUTED, false)}`),
      layout(4, 'titleOnly', 'Nur Titel', `${ph(2, 'Titel', 'type="title"', 'Titel')}${foot(MUTED, false)}`),
    ],
  };
}

export function notesMasterXml(): string {
  const map = 'bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"';
  return `${XML}<p:notesMaster ${NS}><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree>${GROUP}<p:sp><p:nvSpPr><p:cNvPr id="2" name="Folienbild"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg" idx="2"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="685800" y="1143000"/><a:ext cx="5486400" cy="3086100"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln w="12700"><a:solidFill><a:srgbClr val="808080"/></a:solidFill></a:ln></p:spPr></p:sp>${ph(3, 'Notizen', 'type="body" sz="quarter" idx="3"', 'Notizen', { x: 1.905, y: 12.224, w: 15.24, h: 10 }, { style: { size: 12, color: '1F2933' } })}</p:spTree></p:cSld><p:clrMap ${map}/><p:notesStyle><a:lvl1pPr marL="0" algn="l"><a:defRPr sz="1200" kern="1200"><a:solidFill><a:srgbClr val="1F2933"/></a:solidFill><a:latin typeface="+mn-lt"/></a:defRPr></a:lvl1pPr></p:notesStyle></p:notesMaster>`;
}

export const CT = {
  main: 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml',
  master: 'application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml',
  layout: 'application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml',
  slide: 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml',
  notesMaster: 'application/vnd.openxmlformats-officedocument.presentationml.notesMaster+xml',
  notes: 'application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml',
  theme: 'application/vnd.openxmlformats-officedocument.theme+xml',
  chart: 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml',
};

/** Schreibt die leere Präsentation in das ZIP */
export function writeBase(zip: JSZip, d: Design, title: string): void {
  const parts = designParts(d);
  const over = (p: string, t: string) => `<Override PartName="${p}" ContentType="${t}"/>`;
  zip.file('[Content_Types].xml', `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${over('/ppt/presentation.xml', CT.main)}${over('/ppt/slideMasters/slideMaster1.xml', CT.master)}${parts.layouts.map((l) => over(`/ppt/slideLayouts/${l.file}`, CT.layout)).join('')}${over('/ppt/theme/theme1.xml', CT.theme)}${over('/ppt/theme/theme2.xml', CT.theme)}${over('/ppt/notesMasters/notesMaster1.xml', CT.notesMaster)}${over('/docProps/core.xml', 'application/vnd.openxmlformats-package.core-properties+xml')}${over('/docProps/app.xml', 'application/vnd.openxmlformats-officedocument.extended-properties+xml')}</Types>`);
  zip.file('_rels/.rels', relsXml([
    { id: 'rId1', type: 'officeDocument', target: 'ppt/presentation.xml' },
    { id: 'rId2', type: 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties', target: 'docProps/core.xml' },
    { id: 'rId3', type: 'extended-properties', target: 'docProps/app.xml' },
  ]));
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  zip.file('docProps/core.xml', `${XML}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${escapeXml(title)}</dc:title><dc:creator>Browser Harness</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified></cp:coreProperties>`);
  zip.file('docProps/app.xml', `${XML}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Browser Harness</Application></Properties>`);
  zip.file('ppt/presentation.xml', `${XML}<p:presentation ${NS} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:notesMasterIdLst><p:notesMasterId r:id="rId3"/></p:notesMasterIdLst><p:sldIdLst/><p:sldSz cx="${emu(SLIDE_W) - 120}" cy="${emu(SLIDE_H)}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`);
  zip.file('ppt/_rels/presentation.xml.rels', relsXml([
    { id: 'rId1', type: 'slideMaster', target: 'slideMasters/slideMaster1.xml' },
    { id: 'rId2', type: 'theme', target: 'theme/theme1.xml' },
    { id: 'rId3', type: 'notesMaster', target: 'notesMasters/notesMaster1.xml' },
  ]));
  writeDesign(zip, parts);
  zip.file('ppt/theme/theme2.xml', parts.theme);
  zip.file('ppt/notesMasters/notesMaster1.xml', notesMasterXml());
  zip.file('ppt/notesMasters/_rels/notesMaster1.xml.rels', relsXml([{ id: 'rId1', type: 'theme', target: '../theme/theme2.xml' }]));
}

export function writeDesign(zip: JSZip, parts: ReturnType<typeof designParts>): void {
  zip.file('ppt/theme/theme1.xml', parts.theme);
  zip.file('ppt/slideMasters/slideMaster1.xml', parts.master);
  zip.file('ppt/slideMasters/_rels/slideMaster1.xml.rels', relsXml([...parts.layouts.map((l, i) => ({ id: `rId${i + 1}`, type: 'slideLayout', target: `../slideLayouts/${l.file}` })), { id: `rId${parts.layouts.length + 1}`, type: 'theme', target: '../theme/theme1.xml' }]));
  for (const l of parts.layouts) {
    zip.file(`ppt/slideLayouts/${l.file}`, l.xml);
    zip.file(`ppt/slideLayouts/_rels/${l.file}.rels`, relsXml([{ id: 'rId1', type: 'slideMaster', target: '../slideMasters/slideMaster1.xml' }]));
  }
}
