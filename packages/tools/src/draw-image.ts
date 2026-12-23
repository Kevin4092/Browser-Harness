/**
 * Grafik zeichnen: Das Modell schreibt SVG, der Host rendert daraus ein PNG (services.drawSvg).
 * Das SVG wird vorher zerlegt, geprüft und von Skripten und externen Verweisen befreit.
 */
import { errorResult, type Tool } from '@bh/agent-core';
import { basename, extname, normalizePath } from '@bh/fs';
import { formatSize } from './util.js';

const DEFAULT_WIDTH = 1600;
const MAX_SIDE = 4000;
const MAX_SVG_CHARS = 2_000_000;

export interface PreparedSvg {
  svg: string;
  width: number;
  height: number;
  /** Was aus Sicherheitsgründen entfernt wurde */
  removed: string[];
}

interface Element {
  name: string;
  attrs: Map<string, string>;
  children: (Element | string)[];
}

const TOKEN =
  /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<\/([^\s<>/]+)\s*>|<([A-Za-z_][\w.:-]*)((?:\s+[^\s=<>/"']+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>|([^<]+)/y;
const ATTRIBUTE = /([^\s=<>/"']+)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/g;

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß',
  euro: '€', ndash: '–', mdash: '—', middot: '·', times: '×', deg: '°', rarr: '→',
};

/** Löst Zeichenverweise auf; ein einzelnes & bleibt stehen und wird beim Schreiben maskiert */
const decode = (s: string): string =>
  s.replace(/&(#x[0-9a-fA-F]+|#\d+|[A-Za-z]+);/g, (all, ref: string) => {
    if (ref[0] !== '#') return ENTITIES[ref] ?? all;
    const code = ref[1] === 'x' ? parseInt(ref.slice(2), 16) : Number(ref.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });

const escapeText = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttr = (s: string): string => escapeText(s).replace(/"/g, '&quot;').replace(/\n/g, '&#10;');

function parse(src: string): Element {
  const fail = (at: number, what: string): never => {
    const before = src.slice(0, at).split('\n');
    const near = src.slice(at, at + 40).split('\n')[0];
    throw new Error(`Das SVG ist kein gültiges XML (Zeile ${before.length}, Spalte ${before.at(-1)!.length + 1}): ${what}${near ? ` Stelle: ${near}` : ''}`);
  };
  const top: Element = { name: '', attrs: new Map(), children: [] };
  const stack = [top];
  let at = 0;
  while (at < src.length) {
    // nach dem schließenden </svg> ist Schluss
    if (stack.length === 1 && top.children.length) break;
    TOKEN.lastIndex = at;
    const m = TOKEN.exec(src);
    if (!m) fail(at, 'Tag nicht lesbar (Attribute brauchen Anführungszeichen; „<“ im Text als &lt; schreiben).');
    const [token, cdata, closing, opening, attributes, selfClosing, text] = m!;
    const parent = stack.at(-1)!;
    if (opening) {
      const el: Element = { name: opening, attrs: new Map(), children: [] };
      for (const a of attributes!.matchAll(ATTRIBUTE)) {
        if (el.attrs.has(a[1]!)) fail(at, `Attribut „${a[1]}“ steht doppelt im Tag <${opening}>.`);
        el.attrs.set(a[1]!, decode(a[2] ?? a[3] ?? ''));
      }
      parent.children.push(el);
      if (!selfClosing) stack.push(el);
    } else if (closing) {
      if (parent.name !== closing) fail(at, `</${closing}> passt nicht, offen ist <${parent.name}>.`);
      stack.pop();
    } else if (text !== undefined || cdata !== undefined) parent.children.push(cdata ?? decode(text!));
    at += token.length;
  }
  if (stack.length > 1) fail(src.length, `<${stack.at(-1)!.name}> wird nicht geschlossen.`);
  return top.children[0] as Element;
}

const local = (name: string): string => name.slice(name.indexOf(':') + 1).toLowerCase();
const isLocalRef = (v: string): boolean => /^\s*(#|data:)/i.test(v);

function cleanCss(css: string, removed: Set<string>): string {
  return css
    .replace(/@import[^;]*(;|$)/gi, () => (removed.add('@import'), ''))
    .replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi, (all, a, b, c) => (isLocalRef(a ?? b ?? c ?? '') ? all : (removed.add('externe Verweise'), 'none')));
}

function sanitize(el: Element, prefixes: Set<string>, removed: Set<string>): void {
  const declared = new Set(prefixes);
  for (const name of el.attrs.keys()) if (name.startsWith('xmlns:')) declared.add(name.slice(6));
  for (const [name, value] of [...el.attrs]) {
    const prefix = name.includes(':') ? name.slice(0, name.indexOf(':')) : '';
    // unbekannte Präfixe (z. B. aus Zeichenprogrammen) machen das Bild unlesbar
    if (prefix && prefix !== 'xmlns' && !declared.has(prefix)) el.attrs.delete(name);
    else if (/^on/i.test(name)) {
      el.attrs.delete(name);
      removed.add('Ereignis-Attribute');
    } else if (['href', 'src'].includes(local(name)) && !isLocalRef(value)) {
      el.attrs.delete(name);
      removed.add('externe Verweise');
    } else if (!name.startsWith('xmlns')) el.attrs.set(name, cleanCss(value, removed));
  }
  el.children = el.children.filter((child) => {
    if (typeof child === 'string') return true;
    const tag = local(child.name);
    if (tag === 'script' || tag === 'foreignobject' || /^(on|.*href$)/i.test(child.attrs.get('attributeName') ?? '')) {
      removed.add(tag === 'foreignobject' ? '<foreignObject>' : '<script>');
      return false;
    }
    sanitize(child, declared, removed);
    return true;
  });
  if (local(el.name) === 'style') el.children = [cleanCss(el.children.filter((c) => typeof c === 'string').join(''), removed)];
}

function serialize(el: Element): string {
  const attrs = [...el.attrs].map(([k, v]) => ` ${k}="${escapeAttr(v)}"`).join('');
  if (!el.children.length) return `<${el.name}${attrs}/>`;
  return `<${el.name}${attrs}>${el.children.map((c) => (typeof c === 'string' ? escapeText(c) : serialize(c))).join('')}</${el.name}>`;
}

/** Prüft und säubert das SVG und legt die Pixelgröße fest; wirft mit verständlicher Meldung */
export function prepareSvg(input: string, width = DEFAULT_WIDTH): PreparedSvg {
  if (input.length > MAX_SVG_CHARS) throw new Error('Das SVG ist zu groß (höchstens 2 Mio. Zeichen).');
  // Codeblock-Zäune, Vorspann und DOCTYPE fallen mit weg
  const start = input.search(/<svg[\s/>]/);
  if (start < 0) throw new Error('Kein <svg> gefunden. Übergib ein vollständiges SVG: <svg viewBox="0 0 1600 900">…</svg>.');
  const end = input.lastIndexOf('</svg>');
  const source = (end > start ? input.slice(start, end + 6) : input.slice(start)).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '');
  const root = parse(source);
  const removed = new Set<string>();
  sanitize(root, new Set(['xml', 'xlink']), removed);

  const viewBox = (root.attrs.get('viewBox') ?? '').trim().split(/[\s,]+/).map(Number);
  const length = (name: string): number => Number(/^\s*(\d*\.?\d+)\s*(px)?\s*$/.exec(root.attrs.get(name) ?? '')?.[1] ?? 0);
  const hasViewBox = viewBox.length === 4 && viewBox[2]! > 0 && viewBox[3]! > 0;
  const [w, h] = hasViewBox ? [viewBox[2]!, viewBox[3]!] : [length('width'), length('height')];
  if (!(w > 0 && h > 0)) throw new Error('Das SVG hat keine Größe: gib viewBox an, z. B. <svg viewBox="0 0 1600 900">.');
  if (!hasViewBox) root.attrs.set('viewBox', `0 0 ${w} ${h}`);

  let px = Math.round(Math.min(Math.max(width, 16), MAX_SIDE));
  if ((px * h) / w > MAX_SIDE) px = Math.max(1, Math.round((MAX_SIDE * w) / h));
  const py = Math.max(1, Math.round((px * h) / w));
  root.attrs.set('width', String(px));
  root.attrs.set('height', String(py));
  root.attrs.set('xmlns', 'http://www.w3.org/2000/svg');
  if (/\sxlink:/.test(serialize(root))) root.attrs.set('xmlns:xlink', 'http://www.w3.org/1999/xlink');
  // ohne Angabe wäre es eine Serifenschrift
  if (!root.attrs.has('font-family')) root.attrs.set('font-family', 'Montserrat, sans-serif');
  return { svg: serialize(root), width: px, height: py, removed: [...removed] };
}

interface DrawInput {
  path: string;
  svg: string;
  width?: number;
  background?: string;
}

const backgroundOf = (i: DrawInput): string | undefined => (/^(|none|transparent)$/i.test(i.background?.trim() ?? '') ? undefined : i.background!.trim());

const percent = (n: number) => `${Math.round(n * 100)} %`;

export const DrawImageTool: Tool<DrawInput> = {
  name: 'DrawImage',
  label: 'Grafik zeichnen',
  kind: 'write',
  description: `Zeichnet eine eigene Grafik: du schreibst SVG, daraus entsteht eine PNG-Datei im Arbeitsordner, und du siehst das Ergebnis.
- Nutzen für: Illustrationen, Infografiken, eigene Symbole, Titelbilder und Hintergründe für Folien, Word und Excel.
- Nicht für: Diagramme aus Zahlen (dafür echte Diagramme in PowerPoint/Excel), Fotos und auf Folien nicht für Netzplan, Ablauf oder Organigramm (dafür layout free: Der Nutzer will die Formen in PowerPoint ändern können).
- Gut: viewBox="0 0 1600 900" für Folien; Schrift mindestens 28 px (Montserrat ist Standard); wenige kräftige Farben passend zum Dokument; Formen und Verläufe sind erlaubt. SVG bricht Text nicht um: lange Zeilen mit <tspan> teilen, nichts aus Kästen laufen lassen. Ergebnis ansehen und nachbessern.
- Ohne background ist der Hintergrund durchsichtig. Skripte, foreignObject und externe Verweise werden entfernt.
- Verwendung danach: CreateDocument (Folien: Feld image; Word: ![Beschreibung](pfad)).
Beispiel: <svg viewBox="0 0 800 300"><rect x="20" y="80" width="300" height="140" rx="20" fill="#1f4e79"/><text x="170" y="160" font-size="36" font-weight="700" fill="#fff" text-anchor="middle">Antrag</text><path d="M340 150H460M440 130l20 20-20 20" stroke="#1f4e79" stroke-width="8" fill="none"/></svg>`,
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Zieldatei .png' },
      svg: { type: 'string', description: 'Vollständiges SVG mit viewBox' },
      width: { type: 'integer', description: 'Pixelbreite (Standard 1600, höchstens 4000); die Höhe folgt aus der viewBox' },
      background: { type: 'string', description: 'Hintergrundfarbe, z. B. "#ffffff" (Standard: durchsichtig)' },
    },
    required: ['path', 'svg'],
  },
  isEnabled: ({ services }) => !!services.drawSvg,
  paths: (i) => [i.path],
  title: (i) => basename(i.path),
  validate(i) {
    if (extname(i.path) !== 'png') return 'Zieldatei muss auf .png enden.';
    const bg = backgroundOf(i);
    if (bg && !/^(#([0-9a-f]{3,4}){1,2}|[a-z]+|(rgb|hsl)a?\([\d\s.,%/]+\))$/i.test(bg)) return 'background muss eine Farbe sein, z. B. "#ffffff".';
    try {
      prepareSvg(i.svg, i.width);
      return null;
    } catch (e) {
      return (e as Error).message;
    }
  },
  async preview(i, ctx) {
    const p = normalizePath(i.path);
    const { width, height } = prepareSvg(i.svg, i.width);
    return { type: 'binary', path: p, summary: `Grafik zeichnen (${width} × ${height} px)`, exists: !!(await ctx.fs.stat(p)) };
  },
  async run(i, ctx) {
    const path = normalizePath(i.path);
    const prepared = prepareSvg(i.svg, i.width);
    const r = await ctx.services.drawSvg!(prepared.svg, { width: prepared.width, background: backgroundOf(i), signal: ctx.signal }).catch((e) => e as Error);
    if (r instanceof Error) return errorResult(`Die Grafik konnte nicht gezeichnet werden: ${r.message}`);
    const existed = !!(await ctx.fs.stat(path));
    await ctx.workspace.write(path, r.png);
    const lines = [`${path} ${existed ? 'ersetzt' : 'erstellt'} (${r.width} × ${r.height} px, ${formatSize(r.png.length)}).`];
    if (prepared.removed.length) lines.push(`Aus Sicherheitsgründen entfernt: ${prepared.removed.join(', ')}.`);
    if (ctx.profile.vision) lines.push(`Prüfe das Bild: Text vollständig und lesbar, nichts überlappt${backgroundOf(i) ? '' : ' (das Karomuster zeigt durchsichtige Flächen)'}.`);
    const gap = r.empty && Math.max(r.empty.bottom - r.empty.top, r.empty.top - r.empty.bottom, r.empty.right - r.empty.left, r.empty.left - r.empty.right);
    if (gap && gap > 0.15) lines.push(`Das Bild ist einseitig leer (oben ${percent(r.empty!.top)}, rechts ${percent(r.empty!.right)}, unten ${percent(r.empty!.bottom)}, links ${percent(r.empty!.left)}). Ist das nicht gewollt, mach die viewBox kleiner, sonst bleibt im Dokument eine Lücke.`);
    lines.push('Die SVG-Quelle wird nicht gespeichert: Für Änderungen DrawImage mit demselben Pfad und dem vollständigen SVG erneut aufrufen.');
    return { content: lines.join('\n'), images: ctx.profile.vision ? [r.preview] : undefined, display: { type: 'images', images: [r.preview] } };
  },
};
