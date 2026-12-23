/**
 * Word-Dateien: Das Aussehen steckt in Formatvorlagen (Titel, Überschriften, Tabelle …), damit man es in Word
 * an einer Stelle ändern kann. Ohne Vorlage entsteht zuerst ein leeres Gerüst, mit Vorlage dient deren Datei als
 * Gerüst; in beides wird derselbe Inhalt eingesetzt.
 */
import type { DesignChoice, LetterSpec } from '@bh/agent-core';
import JSZip from 'jszip';
import { contrast, type Design, inkOn, makeDesign } from './design.js';
import { byTag, childEls, type El, parse, serialize, W } from './edit-office.js';
import { parseMarkdown, type Run, runsToPlain } from './markdown.js';
import { longestWord } from './text-fit.js';
import { imageSize } from './office.js';
import { escapeXml } from './util.js';
import { lighten, parseHex, themeColors, toHex } from './view-color.js';

export interface DocxOptions {
  title?: string;
  subtitle?: string;
  letter?: LetterSpec;
  /** Wer unterschreibt: am Ende je eine Linie für Ort, Datum und Unterschrift */
  signatures?: string[];
  design?: DesignChoice;
  /** Bytes einer .dotx oder .docx */
  template?: Uint8Array;
  /** Bilder (PNG, JPEG) zu ![Text](pfad) */
  images?: Record<string, Uint8Array>;
}

const RELS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
/** A4 mit normalen Rändern, in Twips */
const SECT = '<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1417" w:right="1304" w:bottom="1134" w:left="1304" w:header="709" w:footer="567" w:gutter="0"/>';

interface Colors {
  font: string;
  text: string;
  muted: string;
  accent: string;
  title: string;
  /** helle Fläche für Zebrastreifen und Zitate */
  surface: string;
  line: string;
}

const shade = (hex: string, mul: number, add: number) => toHex(lighten(parseHex(hex), mul, add)).slice(1).toUpperCase();

/** Word bleibt weißes Papier: auch dunkle Designs bekommen dunkle Schrift, Akzente genug Kontrast auf Weiß */
function colors(d: Design): Colors {
  let accent: string = d.accents[0];
  for (let i = 0; i < 20 && contrast(accent, 'FFFFFF') < 4.5; i++) accent = shade(accent, 0.92, 0);
  const text = d.dark ? '1F2933' : d.text;
  return {
    font: d.font, text, accent,
    muted: d.dark ? '566270' : d.muted,
    title: d.dark ? '101828' : d.cover,
    surface: shade(accent, 0.08, 0.915),
    line: 'D5DAE1',
  };
}

// ───────────────────────── Formatvorlagen ─────────────────────────

interface StyleDef {
  id: string;
  name: string;
  /** Weitere Namen, unter denen Vorlagen dieselbe Aufgabe führen */
  alias?: string[];
  type?: 'paragraph' | 'character' | 'table';
  p?: string;
  r?: string;
  extra?: string;
}

const color = (c: string) => `<w:color w:val="${c}"/>`;
const size = (pt: number) => `<w:sz w:val="${pt * 2}"/><w:szCs w:val="${pt * 2}"/>`;
const spacing = (before: number, after: number, line?: number) => `<w:spacing w:before="${before}" w:after="${after}"${line ? ` w:line="${line}" w:lineRule="auto"` : ''}/>`;
const border = (side: string, c: string, sz: number, space = 0) => `<w:${side} w:val="single" w:sz="${sz}" w:space="${space}" w:color="${c}"/>`;
const shd = (c: string) => `<w:shd w:val="clear" w:color="auto" w:fill="${c}"/>`;
const KEEP = '<w:keepNext/><w:keepLines/>';

/** bar: Akzentbalken am Titel; in einer Vorlage bestimmt deren Titel das Aussehen */
function styleDefs(c: Colors, bar: boolean): Record<string, StyleDef> {
  const heading = (level: number, pt: number, before: number, after: number, ink: string, italic = false): StyleDef => ({
    id: `Heading${level}`, name: `heading ${level}`, alias: [`überschrift ${level}`],
    p: `${KEEP}${spacing(before, after, 240)}<w:outlineLvl w:val="${level - 1}"/>`,
    r: `<w:b/><w:bCs/>${italic ? '<w:i/><w:iCs/>' : ''}${color(ink)}${size(pt)}`,
  });
  // Titel und Untertitel haben denselben Rahmen; Word zieht daraus einen durchgehenden Akzentbalken
  const edge = bar ? `<w:pBdr>${border('left', c.accent, 36, 12)}</w:pBdr>` : '';
  const indent = bar ? '<w:ind w:left="300"/>' : '';
  const cell = (side: string) => border(side, c.line, 4);
  return {
    title: { id: 'Title', name: 'Title', alias: ['titel'], p: `${KEEP}${edge}${spacing(0, 80, 240)}${indent}`, r: `<w:b/><w:bCs/>${color(c.title)}${size(26)}` },
    subtitle: { id: 'Subtitle', name: 'Subtitle', alias: ['untertitel'], p: `${edge}${spacing(0, bar ? 0 : 360, 240)}${indent}`, r: `${color(c.muted)}${size(13)}` },
    h1: heading(1, 16, 400, 160, c.accent),
    h2: heading(2, 13, 320, 120, c.accent),
    h3: heading(3, 11.5, 240, 80, c.text),
    h4: heading(4, 10.5, 200, 60, c.muted, true),
    quote: {
      id: 'Quote', name: 'Quote', alias: ['zitat', 'intense quote', 'intensives zitat'],
      p: `<w:pBdr>${border('left', c.accent, 24, 12)}</w:pBdr>${shd(c.surface)}${spacing(120, 200)}<w:ind w:left="340" w:right="340"/>`,
      r: `<w:i/><w:iCs/>${color(c.muted)}`,
    },
    bullet: { id: 'ListBullet', name: 'List Bullet', alias: ['aufzählungszeichen'], p: spacing(0, 60) },
    number: { id: 'ListNumber', name: 'List Number', alias: ['listennummer'], p: spacing(0, 60) },
    caption: { id: 'Caption', name: 'caption', alias: ['beschriftung'], p: `${spacing(60, 240, 240)}<w:jc w:val="center"/>`, r: `${color(c.muted)}${size(8.5)}` },
    figure: { id: 'Figure', name: 'Figure', alias: ['abbildung'], p: `<w:keepNext/>${spacing(120, 0, 240)}<w:jc w:val="center"/>` },
    code: {
      id: 'SourceCode', name: 'Source Code', alias: ['html preformatted', 'html vorformatiert'],
      p: `${shd('F4F5F7')}${spacing(0, 0, 240)}<w:ind w:left="170" w:right="170"/>`,
      r: `<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>${size(9.5)}`,
    },
    codeChar: { id: 'CodeChar', name: 'Code Char', alias: ['html code'], type: 'character', r: `<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>${shd('EEF0F3')}` },
    // Ohne eigene Farbe, sonst überschreibt sie die Schrift der Kopfzeile aus der Tabellenvorlage
    cell: { id: 'TableText', name: 'Table Text', alias: ['tabellentext'], p: spacing(20, 20, 240), r: size(9.5) },
    gap: { id: 'TableSpacer', name: 'Table Spacer', p: spacing(0, 120, 240), r: size(6) },
    footer: { id: 'Footer', name: 'footer', alias: ['fußzeile'], p: `${spacing(0, 0, 240)}<w:jc w:val="right"/>`, r: `${color(c.muted)}${size(8.5)}` },
    table: {
      id: 'BHTable', name: 'BH Tabelle', type: 'table',
      extra: `<w:tblPr><w:tblStyleRowBandSize w:val="1"/><w:tblBorders>${border('top', c.accent, 8)}${border('bottom', c.accent, 8)}${cell('insideH')}</w:tblBorders><w:tblCellMar><w:top w:w="85" w:type="dxa"/><w:left w:w="140" w:type="dxa"/><w:bottom w:w="85" w:type="dxa"/><w:right w:w="140" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblStylePr w:type="firstRow"><w:rPr><w:b/><w:bCs/>${color(inkOn(c.accent))}</w:rPr><w:tblPr/><w:tcPr>${shd(c.accent)}</w:tcPr></w:tblStylePr><w:tblStylePr w:type="band2Horz"><w:tblPr/><w:tcPr>${shd(c.surface)}</w:tcPr></w:tblStylePr>`,
    },
  };
}

const styleXml = (s: StyleDef, id = s.id) => {
  const type = s.type ?? 'paragraph';
  return `<w:style w:type="${type}" w:styleId="${id}"><w:name w:val="${s.name}"/>${type === 'paragraph' ? '<w:basedOn w:val="Normal"/><w:next w:val="Normal"/>' : ''}<w:qFormat/>${s.p ? `<w:pPr>${s.p}</w:pPr>` : ''}${s.r ? `<w:rPr>${s.r}</w:rPr>` : ''}${s.extra ?? ''}</w:style>`;
};

/** Gerüst ohne Vorlage */
async function blank(c: Colors): Promise<JSZip> {
  const zip = new JSZip();
  const font = escapeXml(c.font);
  const rel = (id: number, type: string, target: string) => `<Relationship Id="rId${id}" Type="${type}" Target="${target}"/>`;
  const over = (part: string, type: string) => `<Override PartName="/${part}" ContentType="${type}"/>`;
  const run = (t: string) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`;
  const field = (name: string) => `<w:fldSimple w:instr=" ${name} "><w:r><w:t>1</w:t></w:r></w:fldSimple>`;
  zip.file('[Content_Types].xml', `${HEAD}<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${over('word/document.xml', `${CT}.document.main+xml`)}${over('word/styles.xml', `${CT}.styles+xml`)}${over('word/settings.xml', `${CT}.settings+xml`)}${over('word/footer1.xml', `${CT}.footer+xml`)}${over('docProps/core.xml', 'application/vnd.openxmlformats-package.core-properties+xml')}</Types>`);
  zip.file('_rels/.rels', `${HEAD}<Relationships xmlns="${PKG}/relationships">${rel(1, `${RELS}/officeDocument`, 'word/document.xml')}${rel(2, `${PKG}/relationships/metadata/core-properties`, 'docProps/core.xml')}</Relationships>`);
  zip.file('docProps/core.xml', `${HEAD}<cp:coreProperties xmlns:cp="${PKG}/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title></dc:title><dc:creator>Browser Harness</dc:creator></cp:coreProperties>`);
  zip.file('word/_rels/document.xml.rels', `${HEAD}<Relationships xmlns="${PKG}/relationships">${rel(1, `${RELS}/styles`, 'styles.xml')}${rel(2, `${RELS}/settings`, 'settings.xml')}${rel(3, `${RELS}/footer`, 'footer1.xml')}</Relationships>`);
  zip.file('word/document.xml', `${HEAD}<w:document xmlns:w="${W}" xmlns:r="${RELS}" xmlns:wp="${WP}"><w:body><w:sectPr><w:footerReference w:type="default" r:id="rId3"/>${SECT}</w:sectPr></w:body></w:document>`);
  // Sprache, sonst prüft Word die Rechtschreibung auf Englisch
  zip.file('word/styles.xml', `${HEAD}<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:cs="${font}" w:eastAsia="${font}"/>${color(c.text)}${size(10.5)}<w:lang w:val="de-DE"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr>${spacing(0, 140, 276)}</w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style></w:styles>`);
  zip.file('word/settings.xml', `${HEAD}<w:settings xmlns:w="${W}"><w:defaultTabStop w:val="709"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`);
  zip.file('word/footer1.xml', `${HEAD}<w:ftr xmlns:w="${W}"><w:p><w:pPr><w:pStyle w:val="Footer"/></w:pPr>${run('Seite ')}${field('PAGE')}${run(' von ')}${field('NUMPAGES')}</w:p></w:ftr>`);
  return zip;
}

async function fromTemplate(bytes: Uint8Array): Promise<JSZip> {
  const zip = await JSZip.loadAsync(bytes).catch(() => undefined);
  if (!zip?.file('word/document.xml') || !zip.file('word/styles.xml')) throw new Error('Die Vorlage ist keine Word-Datei (.dotx oder .docx).');
  if (zip.file('word/vbaProject.bin')) throw new Error('Vorlagen mit Makros (.dotm) werden nicht unterstützt. Bitte als .dotx speichern.');
  const types = await zip.file('[Content_Types].xml')!.async('string');
  zip.file('[Content_Types].xml', types.replace('wordprocessingml.template.main+xml', 'wordprocessingml.document.main+xml'));
  return zip;
}

const wAttr = (el: El | undefined, name: string) => el?.getAttributeNS(W, name) || el?.getAttribute(`w:${name}`) || '';
const child = (el: El | undefined, name: string) => (el ? childEls(el).find((c) => c.localName === name) : undefined);

interface Style {
  id: string;
  numId?: string;
}

/** Ordnet jeder Aufgabe eine Formatvorlage des Dokuments zu und ergänzt, was fehlt */
async function styles(zip: JSZip, c: Colors, template: boolean) {
  const xml = await zip.file('word/styles.xml')!.async('string');
  const all = byTag(parse(xml), W, 'style').map((el) => ({
    el,
    id: wAttr(el, 'styleId'),
    name: wAttr(child(el, 'name'), 'val').toLowerCase(),
    type: wAttr(el, 'type') || 'paragraph',
  }));
  const defs = styleDefs(c, !template);
  const map: Record<string, Style> = {};
  let added = '';
  const ids = new Set(all.map((s) => s.id));
  const numOf = (el: El) => wAttr(child(child(child(el, 'pPr'), 'numPr'), 'numId'), 'val') || undefined;
  for (const [role, def] of Object.entries(defs)) {
    if (role === 'table') continue;
    const names = [def.name.toLowerCase(), ...(def.alias ?? [])];
    const type = def.type ?? 'paragraph';
    const found = names.map((n) => all.find((s) => s.type === type && s.name === n)).find(Boolean) ?? all.find((s) => s.type === type && s.id === def.id);
    if (found) {
      map[role] = { id: found.id, numId: numOf(found.el) };
      continue;
    }
    // Ergänzter Untertitel steht wie der Titel der Vorlage
    const jc = role === 'subtitle' && template ? wAttr(child(child(all.find((s) => s.id === map['title']?.id)?.el, 'pPr'), 'jc'), 'val') : '';
    let id = def.id;
    while (ids.has(id)) id += 'BH';
    ids.add(id);
    map[role] = { id };
    added += styleXml(jc ? { ...def, p: `${def.p}<w:jc w:val="${jc}"/>` } : def, id);
  }
  // Weitere Ebenen, z. B. „List Bullet 2“
  for (const role of ['bullet', 'number']) {
    for (let level = 2; level <= 4; level++) {
      const names = [defs[role]!.name.toLowerCase(), ...defs[role]!.alias!].map((n) => `${n} ${level}`);
      const found = all.find((s) => names.includes(s.name));
      if (found) map[`${role}${level}`] = { id: found.id, numId: numOf(found.el) };
    }
  }
  // Tabelle: eigene Vorlage des Hauses, sonst eine mit Kopfzeilenformat, sonst das Raster
  const tables = template ? all.filter((s) => s.type === 'table' && !['normal table', 'normale tabelle'].includes(s.name)) : [];
  const own = tables.find((s) => /^(1|true)$/.test(wAttr(s.el, 'customStyle')))
    ?? tables.find((s) => byTag(s.el, W, 'tblStylePr').some((p) => wAttr(p, 'type') === 'firstRow'));
  const grid = tables.find((s) => ['table grid', 'tabellenraster'].includes(s.name));
  let boldHeader = false;
  if (own ?? grid) {
    map['table'] = { id: (own ?? grid)!.id };
    boldHeader = !own;
  } else {
    map['table'] = { id: defs['table']!.id };
    if (!ids.has(map['table'].id)) added += styleXml(defs['table']!);
  }
  if (added) zip.file('word/styles.xml', xml.replace(/<\/w:styles>\s*$/, () => `${added}</w:styles>`));
  return { map, boldHeader };
}

// ───────────────────────── Listen ─────────────────────────

async function numbering(zip: JSZip) {
  const path = 'word/numbering.xml';
  const old = await zip.file(path)?.async('string');
  const ids = (re: RegExp) => Math.max(0, ...[...(old ?? '').matchAll(re)].map((m) => Number(m[1])));
  let abstractId = ids(/w:abstractNumId="(\d+)"/g);
  let numId = ids(/<w:num [^>]*w:numId="(\d+)"/g);
  let abstracts = '';
  let nums = '';
  const own: Record<string, number> = {};
  const abstract = (ordered: boolean) => {
    const key = ordered ? 'num' : 'bullet';
    if (own[key] === undefined) {
      own[key] = ++abstractId;
      abstracts += `<w:abstractNum w:abstractNumId="${own[key]}"><w:multiLevelType w:val="hybridMultilevel"/>${[0, 1, 2, 3].map((l) => `<w:lvl w:ilvl="${l}"><w:start w:val="1"/><w:numFmt w:val="${ordered ? ['decimal', 'lowerLetter', 'lowerRoman', 'decimal'][l] : 'bullet'}"/><w:lvlText w:val="${ordered ? `%${l + 1}.` : ['•', '–', '•', '–'][l]}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${567 + l * 397}" w:hanging="397"/></w:pPr></w:lvl>`).join('')}</w:abstractNum>`;
    }
    return own[key]!;
  };
  return {
    /** Neue Liste; numbered = beginnt wieder bei 1. Mit base die Nummerierung einer Formatvorlage der Vorlage. */
    list(ordered: boolean, base?: string): number {
      const fromStyle = base && old ? new RegExp(`<w:num [^>]*w:numId="${base}"[^>]*>\\s*<w:abstractNumId w:val="(\\d+)"`).exec(old)?.[1] : undefined;
      nums += `<w:num w:numId="${++numId}"><w:abstractNumId w:val="${fromStyle ?? abstract(ordered)}"/>${ordered ? '<w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride>' : ''}</w:num>`;
      return numId;
    },
    async save(): Promise<void> {
      if (!nums) return;
      let xml = old ?? `${HEAD}<w:numbering xmlns:w="${W}"></w:numbering>`;
      xml = xml.replace(/(<w:numbering\b[^>]*?)\/>\s*$/, '$1></w:numbering>');
      // Alle abstractNum müssen vor dem ersten num stehen
      const first = xml.search(/<w:num[ >]|<w:numIdMacAtCleanup|<\/w:numbering>/);
      xml = xml.slice(0, first) + abstracts + xml.slice(first);
      zip.file(path, xml.replace(/(<w:numIdMacAtCleanup[^>]*\/>)?<\/w:numbering>\s*$/, (_, tail: string | undefined) => `${nums}${tail ?? ''}</w:numbering>`));
      if (!old) {
        await addRel(zip, `${RELS}/numbering`, 'numbering.xml');
        await addType(zip, `<Override PartName="/${path}" ContentType="${CT}.numbering+xml"/>`, `/${path}`);
      }
    },
  };
}

async function addRel(zip: JSZip, type: string, target: string): Promise<string> {
  const path = 'word/_rels/document.xml.rels';
  const xml = (await zip.file(path)?.async('string')) ?? `${HEAD}<Relationships xmlns="${PKG}/relationships"></Relationships>`;
  let n = 1;
  while (xml.includes(`Id="rId${n}"`)) n++;
  zip.file(path, xml.replace(/(<Relationships\b[^>]*?)\/>\s*$/, '$1></Relationships>').replace('</Relationships>', `<Relationship Id="rId${n}" Type="${type}" Target="${target}"/></Relationships>`));
  return `rId${n}`;
}

async function addType(zip: JSZip, entry: string, key: string): Promise<void> {
  const xml = await zip.file('[Content_Types].xml')!.async('string');
  if (!xml.includes(`"${key}"`)) zip.file('[Content_Types].xml', xml.replace('</Types>', `${entry}</Types>`));
}

// ───────────────────────── Körper ─────────────────────────

/** Leert den Körper bis auf den letzten Abschnitt; liefert das XML davor und danach sowie die Satzbreite */
async function body(zip: JSZip) {
  const doc = parse(await zip.file('word/document.xml')!.async('string'));
  const el = byTag(doc, W, 'body')[0];
  if (!el) throw new Error('Die Vorlage hat keinen Textkörper.');
  let sect = childEls(el).reverse().find((c) => c.localName === 'sectPr');
  const earlier = byTag(el, W, 'sectPr').filter((s) => s !== sect);
  if (!sect) sect = el.appendChild(parse(`<w:sectPr xmlns:w="${W}">${SECT}</w:sectPr>`).documentElement as never) as unknown as El;
  // Kopf- und Fußzeilen erbt ein Abschnitt vom vorigen; die vorigen fallen gleich weg
  for (const ref of earlier.reverse().flatMap(childEls)) {
    if (!/^(header|footer)Reference$/.test(ref.localName!)) continue;
    if (!childEls(sect).some((c) => c.localName === ref.localName && wAttr(c, 'type') === wAttr(ref, 'type'))) sect.insertBefore(ref.cloneNode(true) as never, sect.firstChild);
  }
  for (const c of Array.from(el.childNodes as unknown as ArrayLike<Node>)) if (c !== sect) el.removeChild(c as never);
  el.insertBefore(doc.createComment('BH') as never, sect);
  const root = doc.documentElement;
  for (const [prefix, ns] of [['r', RELS], ['wp', WP]]) if (!root.getAttribute(`xmlns:${prefix}`)) root.setAttribute(`xmlns:${prefix}`, ns!);
  const page = child(sect, 'pgSz');
  const margin = child(sect, 'pgMar');
  const num = (e: El | undefined, name: string, fallback: number) => Number(wAttr(e, name) || fallback);
  const width = num(page, 'w', 11906) - num(margin, 'left', 1304) - num(margin, 'right', 1304);
  const height = num(page, 'h', 16838) - Math.abs(num(margin, 'top', 1417)) - Math.abs(num(margin, 'bottom', 1134));
  const [before, after] = serialize(doc).split('<!--BH-->') as [string, string];
  return { before, after, width, height };
}

const text = (t: string) => t.split(/[\n\u2028]/).map((l) => `<w:t xml:space="preserve">${escapeXml(l)}</w:t>`).join('<w:br/>');
function runs(list: Run[], codeStyle: string, bold = false): string {
  return list
    .map((r) => {
      const pr = `${r.code ? `<w:rStyle w:val="${codeStyle}"/>` : ''}${r.bold || bold ? '<w:b/><w:bCs/>' : ''}${r.italic ? '<w:i/><w:iCs/>' : ''}${r.mark ? '<w:highlight w:val="yellow"/>' : ''}`;
      return `<w:r>${pr ? `<w:rPr>${pr}</w:rPr>` : ''}${text(r.text)}</w:r>`;
    })
    .join('');
}
const para = (style: string | undefined, content: string, pr = '') => `<w:p>${style || pr ? `<w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}${pr}</w:pPr>` : ''}${content}</w:p>`;

const NUMBER = /^[-+−]?\s?(€\s?)?(\d{1,3}([.\u00a0 ]\d{3})+|\d+)([,.]\d+)?\s?(%|€|EUR|\$|CHF|Mio\.?( €)?|Tsd\.?( €)?)?$/;

function table(header: Run[][], rows: Run[][][], width: number, map: Record<string, Style>, boldHeader: boolean): string {
  const cols = Math.max(header.length, ...rows.map((r) => r.length));
  const all = [header, ...rows];
  const plain = (row: Run[][], i: number) => runsToPlain(row[i] ?? []).trim();
  // Breite nach Inhalt: längste Zelle (gedeckelt), mindestens das längste Wort
  const need = Array.from({ length: cols }, (_, i) => {
    const longest = Math.max(...all.map((r) => plain(r, i).length));
    const word = Math.max(...all.map((r) => Math.max(...plain(r, i).split(/\s+/).map((w) => w.length))));
    return Math.max(Math.min(longest, 40), Math.min(word, 24), 4) + 3;
  });
  const sum = need.reduce((a, b) => a + b, 0);
  const widths = need.map((n) => Math.floor((width * n) / sum));
  // Kein Wort soll mitten durchbrechen, schon gar nicht im Tabellenkopf; 10,5 pt fett und die Zellränder
  const least = Array.from({ length: cols }, (_, i) => Math.ceil(Math.max(...all.map((r) => longestWord(plain(r, i), 10.5, 'Montserrat', true))) * 20) + 300);
  const lack = widths.map((w, i) => Math.max(0, least[i]! - w));
  const spare = widths.map((w, i) => Math.max(0, w - least[i]!));
  const [missing, extra] = [lack.reduce((a, b) => a + b, 0), spare.reduce((a, b) => a + b, 0)];
  if (missing && missing <= extra) for (const [i, w] of widths.entries()) widths[i] = Math.floor(w + lack[i]! - (spare[i]! * missing) / extra);
  widths[cols - 1] = width - widths.slice(0, -1).reduce((a, b) => a + b, 0);
  const numeric = widths.map((_, i) => {
    const values = rows.map((r) => plain(r, i)).filter((v) => v && !/^[-–—]$/.test(v));
    return values.length > 0 && values.every((v) => NUMBER.test(v));
  });
  const row = (cells: Run[][], head: boolean) =>
    `<w:tr><w:trPr><w:cantSplit/>${head ? '<w:tblHeader/>' : ''}</w:trPr>${widths
      .map((w, i) => `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/><w:vAlign w:val="${head ? 'bottom' : 'top'}"/></w:tcPr>${para(map['cell']!.id, runs(cells[i] ?? [], map['codeChar']!.id, head && boldHeader), `${head ? '<w:keepNext/>' : ''}${numeric[i] ? '<w:jc w:val="right"/>' : ''}`)}</w:tc>`)
      .join('')}</w:tr>`;
  return `<w:tbl><w:tblPr><w:tblStyle w:val="${map['table']!.id}"/><w:tblW w:w="${width}" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblLook w:val="0420" w:firstRow="1" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr><w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>${row(header, true)}${rows.map((r) => row(r, false)).join('')}</w:tbl>`;
}

/** Steht im Kopf der Vorlage schon etwas, ist es Firmenpapier und der Absender käme doppelt */
async function hasLetterhead(zip: JSZip): Promise<boolean> {
  for (const n of Object.keys(zip.files).filter((f) => /^word\/header\d*\.xml$/.test(f))) if (/<w:t[ >][^<]*[^<\s]|<(w:drawing|w:pict)\b/.test(await zip.file(n)!.async('string'))) return true;
  return false;
}

/** Ergänzt, was zu einer Anschrift fehlt, als Platzhalter */
export function addressLines(lines: string[] | undefined, who: string): string[] {
  const all = (Array.isArray(lines) ? lines : lines ? [String(lines)] : []).flatMap((l) => String(l).split('\n')).map((l) => l.trim()).filter(Boolean);
  const town = all.some((l) => /\b\d{4,5}\s+\p{L}|\[.*(PLZ|Ort).*\]/iu.test(l));
  const street = all.some((l) => /(str(\.|aße|asse)|weg|platz|allee|gasse|ring|ufer|damm|chaussee|postfach).*\d|\p{L}\s+\d+\s*[a-z]?$|\[.*(Straße|Anschrift).*\]/iu.test(l) && !/\b(tel|fax|mobil|ust)/i.test(l));
  // Vor Telefon und E-Mail
  const at = all.findIndex((l) => /@|\b(tel|telefon|fax|mobil|e-?mail|www|ust|iban)\b/i.test(l));
  const add = [...(all.length ? [] : [`[${who}]`]), ...(street ? [] : ['[Straße und Hausnummer]']), ...(town ? [] : ['[PLZ Ort]'])];
  // Fehlt nur die Straße, gehört sie vor den Ort
  const before = !street && town ? all.findIndex((l) => /\b\d{4,5}\s+\p{L}/u.test(l)) : -1;
  all.splice(before >= 0 ? before : at >= 0 ? at : all.length, 0, ...add);
  return all;
}

/** Platzhalter in eckigen Klammern hervorheben, damit keiner übersehen wird */
const marked = (list: Run[]): Run[] => list.flatMap((r) => (r.code ? [r] : r.text.split(/(\[[^\]\n]+\])/).filter(Boolean).map((t) => (/^\[[^\]]+\]$/.test(t) ? { ...r, text: t, mark: true } : { ...r, text: t }))));

/** Absender, Anschrift, Datum und Betreff eines Geschäftsbriefs. Platzhalter in [ ] sind gelb markiert. */
function letterHead(l: LetterSpec, title: string | undefined, hasSender: boolean): string[] {
  const line = (t: string, o: { size?: number; bold?: boolean; right?: boolean; before?: number; after?: number } = {}) => {
    const pr = (mark: boolean) => `<w:rPr>${o.bold ? '<w:b/><w:bCs/>' : ''}${o.size ? `<w:sz w:val="${o.size * 2}"/><w:szCs w:val="${o.size * 2}"/>` : ''}${mark ? '<w:highlight w:val="yellow"/>' : ''}</w:rPr>`;
    const parts = t.replace(/\*\*/g, '').split(/(\[[^\]]+\])/).filter(Boolean);
    return para(undefined, parts.map((p) => `<w:r>${pr(/^\[/.test(p))}${text(p)}</w:r>`).join(''), `<w:spacing w:before="${o.before ?? 0}" w:after="${o.after ?? 0}" w:line="264" w:lineRule="auto"/>${o.right ? '<w:jc w:val="right"/>' : ''}`);
  };
  const from = hasSender ? [] : addressLines(l.from, 'Absender');
  const to = addressLines(l.to, 'Empfänger');
  const right = [...(l.date ? [l.date] : []), ...(l.details ?? []).map(String)];
  const subject = l.subject || title;
  return [
    ...from.map((t, i) => line(t, { right: true, bold: i === 0, size: i ? 9 : 12 })),
    ...to.map((t, i) => line(t, { before: i ? 0 : 480 })),
    ...right.map((t, i) => line(t, { right: true, before: i ? 0 : 360 })),
    ...(subject ? [line(subject.replace(/^betreff:\s*/i, ''), { bold: true, size: 13, before: 480, after: 240 })] : []),
  ];
}

/** Unterschriften, je zwei nebeneinander; der Block bleibt auf einer Seite zusammen */
function signatures(names: string[], width: number, ink: string): string {
  const gap = Math.round(width * 0.08);
  const col = Math.floor((width - gap) / 2);
  const small = (t: string) => t.split(/(\[[^\]\n]+\])/).filter(Boolean).map((x) => `<w:r><w:rPr><w:sz w:val="18"/><w:szCs w:val="18"/>${/^\[/.test(x) ? '<w:highlight w:val="yellow"/>' : ''}</w:rPr>${text(x)}</w:r>`).join('');
  const cell = (w: number, content: string, line: boolean) => `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${line ? `<w:tcBorders>${border('top', ink, 6)}</w:tcBorders>` : ''}</w:tcPr>${para(undefined, content, `${KEEP}<w:spacing w:before="40" w:after="0"/>`)}</w:tc>`;
  const row = (left: string | undefined, right: string | undefined, line: boolean) => `<w:tr><w:trPr><w:cantSplit/>${line ? '' : '<w:trHeight w:val="780" w:hRule="exact"/>'}</w:trPr>${cell(col, small(left ?? ''), line && left !== undefined)}${cell(gap, '', false)}${cell(col, small(right ?? ''), line && right !== undefined)}</w:tr>`;
  let rows = '';
  for (let i = 0; i < names.length; i += 2) {
    const [a, b] = [names[i]!, names[i + 1]];
    rows += row('', '', false) + row('Ort, Datum', b === undefined ? undefined : 'Ort, Datum', true) + row('', '', false) + row(a, b, true);
  }
  return `<w:tbl><w:tblPr><w:tblW w:w="${width}" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="${col}"/><w:gridCol w:w="${gap}"/><w:gridCol w:w="${col}"/></w:tblGrid>${rows}</w:tbl>`;
}

export async function createDocx(markdown: string, opts: DocxOptions = {}): Promise<Uint8Array> {
  const zip = opts.template ? await fromTemplate(opts.template) : undefined;
  const choice = { ...opts.design };
  // Ergänzte Formate passen sich der Vorlage an: deren Akzentfarbe, Schrift kommt ohnehin von ihr
  if (zip && !choice.accent && !choice.name) {
    const theme = await zip.file('word/theme/theme1.xml')?.async('string');
    choice.accent = theme ? themeColors(parse(theme).documentElement as unknown as El).get('accent1') : undefined;
  }
  const c = colors(makeDesign(choice));
  const pack = zip ?? (await blank(c));
  const { map, boldHeader } = await styles(pack, c, !!zip);
  const lists = await numbering(pack);
  const { before, after, width, height } = await body(pack);
  const id = (role: string) => map[role]!.id;

  const out: string[] = [];
  let pictures = 0;
  const picture = async (src: string, alt: string): Promise<void> => {
    const key = [src, src.replace(/^\.\//, ''), decodeURI(src)].find((k) => opts.images?.[k]);
    // Ohne Bilddaten bleibt der Verweis als Text stehen
    if (!key) return void out.push(para(undefined, runs([{ text: alt && alt !== src ? `${alt} (${src})` : src, italic: true }], id('codeChar'))));
    const bytes = opts.images![key]!;
    const info = imageSize(bytes);
    if (info?.type !== 'PNG' && info?.type !== 'JPEG') throw new Error(`Bild „${src}“: nur PNG und JPEG lassen sich einfügen.`);
    const ext = info.type === 'PNG' ? 'png' : 'jpeg';
    const n = ++pictures;
    const name = `bh-bild${n}.${ext}`;
    pack.file(`word/media/${name}`, bytes);
    await addType(pack, `<Default Extension="${ext}" ContentType="image/${ext}"/>`, ext);
    const rid = await addRel(pack, `${RELS}/image`, `media/${name}`);
    // 96 dpi, höchstens Satzbreite und vier Fünftel der Höhe
    const scale = Math.min(1, (width * 635) / (info.width * 9525), (height * 635 * 0.8) / (info.height * 9525));
    const [cx, cy] = [Math.round(info.width * 9525 * scale), Math.round(info.height * 9525 * scale)];
    const descr = escapeXml(alt);
    out.push(para(id('figure'), `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${1000 + n}" name="Bild ${n}" descr="${descr}"/><a:graphic xmlns:a="${A}"><a:graphicData uri="${PIC}"><pic:pic xmlns:pic="${PIC}"><pic:nvPicPr><pic:cNvPr id="${n}" name="${name}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`));
    if (alt) out.push(para(id('caption'), runs([{ text: alt }], id('codeChar'))));
  };

  const blocks = parseMarkdown(markdown, { images: true, breaks: true });
  if (opts.letter) {
    const head = letterHead(opts.letter, opts.title, !!zip && (await hasLetterhead(zip)));
    out.push(...head);
    const first = blocks[0];
    if (first?.type === 'heading' && first.level === 1) blocks.shift();
    // Anrede und Grußformel vergessen Modelle gern, ein Brief braucht beide
    const said = blocks.map((b) => ('runs' in b ? runsToPlain(b.runs).trim() : ''));
    const add = (text: string) => ({ type: 'paragraph' as const, runs: [{ text }] });
    if (!said.some((t) => /^(sehr geehrte|guten (tag|morgen|abend)|hallo|liebe|moin|grüß|dear|hello)/i.test(t))) blocks.unshift(add('Sehr geehrte Damen und Herren,'));
    if (!said.some((t) => /(grüßen|grüsse|grüße|gruß|gruss|hochachtungsvoll|regards|sincerely)/i.test(t.slice(0, 80)) && t.length < 160)) blocks.push(add('Mit freundlichen Grüßen'), add('[Name]'));
    for (const b of blocks) {
      if ('runs' in b) b.runs = marked(b.runs);
      else if (b.type === 'list') for (const it of b.items) it.runs = marked(it.runs);
      else if (b.type === 'table') b.rows = b.rows.map((r) => r.map(marked));
    }
  } else if (opts.title) {
    out.push(para(id('title'), runs([{ text: opts.title }], id('codeChar'))));
    // Modelle wiederholen den Titel gern als erste Überschrift
    const first = blocks[0];
    if (first?.type === 'heading' && runsToPlain(first.runs).trim().toLowerCase() === opts.title.trim().toLowerCase()) blocks.shift();
  }
  if (opts.subtitle && !opts.letter) out.push(para(id('subtitle'), runs([{ text: opts.subtitle }], id('codeChar'))));
  // Abstand, der nicht mehr zum Akzentbalken gehört
  if (!zip && !opts.letter && (opts.title || opts.subtitle)) out.push(para(id('gap'), ''));

  const signers = (opts.signatures ?? []).map((s) => s.trim()).filter(Boolean);
  // Selbst gebastelte Unterschriftszeilen am Ende weichen dem richtigen Block
  if (signers.length) for (;;) {
    const b = blocks.at(-1);
    const said = !b ? undefined : b.type === 'hr' ? '' : b.type === 'paragraph' ? runsToPlain(b.runs).trim() : b.type === 'table' ? [b.header, ...b.rows].flat().map(runsToPlain).join(' ') : undefined;
    if (said === undefined || !(said === '' || /_{4,}|\.{8,}|^\W*(ort,?\s*(und )?datum|unterschrift(en)?)\b/i.test(said) || signers.some((s) => said.replace(/[*_\s]+/g, ' ').trim().toLowerCase() === s.toLowerCase()))) break;
    blocks.pop();
  }

  for (const b of blocks) {
    switch (b.type) {
      case 'heading':
        out.push(para(id(`h${Math.min(4, b.level)}`), runs(b.runs, id('codeChar'))));
        break;
      case 'paragraph':
        out.push(para(undefined, runs(b.runs, id('codeChar'))));
        break;
      case 'quote':
        out.push(para(id('quote'), runs(b.runs, id('codeChar'))));
        break;
      case 'hr':
        out.push(para(undefined, '', `<w:pBdr>${border('bottom', c.line, 8, 1)}</w:pBdr>`));
        break;
      case 'code':
        for (const l of b.lines.length ? b.lines : ['']) out.push(para(id('code'), `<w:r>${text(l)}</w:r>`));
        out.push(para(id('gap'), ''));
        break;
      case 'list': {
        const nums: Record<string, number> = {};
        for (const it of b.items) {
          const ordered = it.number !== undefined;
          const role = ordered ? 'number' : 'bullet';
          const own = it.level ? map[`${role}${it.level + 1}`] : undefined;
          const style = own ?? map[role]!;
          // Bringt die Formatvorlage die Zeichen selbst mit, braucht der Absatz nichts weiter
          const direct = ordered || !style.numId || (it.level > 0 && !own);
          let num = '';
          if (direct) {
            const key = `${role}${own ? it.level : ''}`;
            nums[key] ??= lists.list(ordered, style.numId);
            num = `<w:numPr><w:ilvl w:val="${own?.numId ? 0 : it.level}"/><w:numId w:val="${nums[key]}"/></w:numPr>`;
          }
          out.push(para(style.id, runs(it.runs, id('codeChar')), num));
        }
        break;
      }
      case 'table':
        out.push(table(b.header, b.rows, width, map, boldHeader), para(id('gap'), ''));
        break;
      case 'image':
        await picture(b.src, b.alt);
        break;
    }
  }
  if (signers.length) out.push(signatures(signers, width, c.text), '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/></w:pPr></w:p>');
  if (!out.length) out.push('<w:p/>');

  await lists.save();
  pack.file('word/document.xml', before + out.join('') + after);
  if (opts.title) {
    const core = await pack.file('docProps/core.xml')?.async('string');
    if (core) pack.file('docProps/core.xml', core.replace(/<dc:title\s*\/>|<dc:title>[^<]*<\/dc:title>/, () => `<dc:title>${escapeXml(opts.title!)}</dc:title>`));
  }
  return pack.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}
