/** Folien: Beschreibung für das Modell, Bilder und Vorlagen laden, bestehende Präsentationen umbauen. */
import { type DeckChanges, type DesignChoice, DESIGN_NAMES, errorResult, type SlideSpec, type Tool, type ToolContext, type ToolResult } from '@bh/agent-core';
import { basename, extname, normalizePath } from '@bh/fs';
import { unknownField } from './util.js';
import { deckProblems, editCheck, lookAt, rangeText, REVIEW } from './office-look.js';

export const DESIGNS = [...DESIGN_NAMES];
const LAYOUTS = ['title', 'section', 'bullets', 'cards', 'steps', 'stats', 'compare', 'chart', 'table', 'quote', 'image', 'closing', 'free'];

const text = (description?: string) => ({ type: 'string', ...(description ? { description } : {}) });
const texts = (description?: string) => ({ type: 'array', items: { type: 'string' }, ...(description ? { description } : {}) });

export const CHART_SCHEMA = {
  type: 'object',
  properties: {
    type: { type: 'string', enum: ['column', 'bar', 'line', 'area', 'pie', 'doughnut'] },
    categories: texts(),
    series: { type: 'array', items: { type: 'object', properties: { name: text(), values: { type: 'array', items: { type: 'number' } } }, required: ['name', 'values'] } },
    unit: text('z. B. "%" oder "Mio. €"'),
    highlight: text('hervorgehobene Kategorie'),
    stacked: { type: 'boolean' },
  },
  required: ['type', 'categories', 'series'],
};

export const DESIGN_SCHEMA = {
  type: 'object',
  description:
    'Eingebaute Gestaltung, wenn es keine Vorlage gibt. Hell: klar = hell blau, sachlich = Marine/Messing, tinte = minimalistisch Schwarz/Indigo, nordisch = skandinavisch Petrol, sand = warmes Papier/Terrakotta, wald = grün, koralle = warm. Dunkel: nacht = Nachtblau, graphit = Dunkelgrau/Bernstein, obsidian = Kohle/Indigo.',
  properties: { name: { type: 'string', enum: DESIGNS }, accent: text('Hausfarbe, z. B. "#E30613"'), font: text('Standard: Montserrat') },
};

export const SLIDE_PROPERTIES = {
  layout: { type: 'string', enum: LAYOUTS, description: 'ergibt sich sonst aus dem Inhalt' },
  title: text('kurze Aussage, höchstens etwa 50 Zeichen'),
  subtitle: text(),
  text: text('einleitender Satz, oder Text neben Diagramm/Tabelle/Bild'),
  bullets: texts('höchstens 6 kurze Punkte; **fett** geht'),
  items: { type: 'array', description: 'für cards, steps, stats', items: { type: 'object', properties: { title: text(), text: text(), icon: text(), value: text('Kennzahl oder Datum') } } },
  columns: { type: 'array', description: 'für compare: 2 bis 3 Spalten', items: { type: 'object', properties: { title: text(), icon: text(), bullets: texts() }, required: ['title', 'bullets'] } },
  chart: CHART_SCHEMA,
  table: { type: 'object', properties: { header: texts(), rows: { type: 'array', items: { type: 'array' } } }, required: ['header', 'rows'] },
  elements: {
    type: 'array',
    description: 'für free',
    items: {
      type: 'object',
      properties: {
        id: text(), in: text('id des Bereichs, in dem es liegt'), shape: { type: 'string', enum: ['box', 'round', 'circle', 'diamond', 'hexagon', 'cylinder', 'cloud', 'triangle', 'chevron', 'arrow', 'text'] },
        x: { type: 'number' }, y: { type: 'number' }, w: { type: 'number' }, h: { type: 'number' },
        text: text('\\n = neue Zeile'), icon: text(), image: text('Pfad'), chart: { type: 'object', description: 'wie chart der Folie' }, table: { type: 'object', description: 'wie table der Folie' },
        fill: text(), color: text('Schrift'), line: text('Rahmen'), dashed: { type: 'boolean' }, size: { type: 'number', description: 'pt; sonst passend' }, bold: { type: 'boolean' }, align: { type: 'string', enum: ['left', 'center', 'right'] },
      },
    },
  },
  connect: { type: 'array', description: 'für free: Linien zwischen ids', items: { type: 'object', properties: { from: text(), to: text(), text: text('kurz'), arrow: { type: 'string', enum: ['end', 'both', 'none'] }, dashed: { type: 'boolean' }, color: text() }, required: ['from', 'to'] } },
  full: { type: 'boolean', description: 'für free ohne Vorlage: ganze Folie ohne Titelzeile, Fläche dann 1000 × 560' },
  quote: text(),
  author: text(),
  image: text('Pfad zu PNG oder JPEG im Arbeitsordner'),
  source: text('Quellenangabe'),
  notes: text('Sprechernotizen'),
};

export const SLIDE_HELP = `Folien beschreibst du nur nach Inhalt; Anordnung, Schriftgrößen und Farben entstehen von selbst. layout:
  title, section (Zwischentitel), closing · bullets · cards (items mit title, text, icon) · steps (Ablauf oder Zeitstrahl, items; value = Datum) · stats (große Zahlen, items mit value, title, text) · compare (columns) · chart (echtes Diagramm) · table · quote · image (Bild aus dem Ordner, z. B. mit DrawImage gezeichnet). Neben chart, table und image passen bullets, items oder text.
  free: eigene Anordnung für alles, was die anderen nicht können: Organigramm, Netzplan, Ablauf mit Verzweigung, Kreislauf, Matrix, Zeitplan, Dashboard. connect verbindet ids, den Weg der Linien findet die App; zeichne keine Pfeile selbst.
  Organigramm, Ablauf und Netzplan: x, y, w und h immer weglassen, die App ordnet elements nach connect an und wählt passende Größen. Bereiche (DMZ, Abteilung, Standort) sind eigene elements, ihr Inhalt nennt mit in ihre id. Stabsstellen mit dashed verbinden, Gleichrangige (VPN zwischen Standorten) mit arrow "both". Gefällt das Bild nicht: Texte kürzen, Verbindungen zusammenfassen oder auf zwei Folien verteilen, nie durch ein gezeichnetes Bild ersetzen.
  Nur für freie Bilder wie Matrix, Zeitplan, Dashboard: elements liegen auf einer Fläche 1000 × 430 (breit, nicht hoch) unter dem Titel (x, y = linke obere Ecke). Gleiche Rollen gleich groß, Kästen mindestens 150 × 60. Farben: accent1 bis accent6, surface, background, none oder "#RRGGBB"; ohne Angabe passend.
  Beispiele: {"layout":"free","title":"Freigabe","elements":[{"id":"a","text":"Antrag","icon":"document"},{"id":"b","shape":"diamond","text":"Über 500 €?","fill":"accent1"},{"id":"c","text":"Leitung prüft"},{"id":"d","text":"Bestellen","fill":"accent3"}],"connect":[{"from":"a","to":"b"},{"from":"b","to":"c","text":"ja"},{"from":"b","to":"d","text":"nein"},{"from":"c","to":"d"}]}
  {"layout":"free","title":"Netz","elements":[{"id":"net","shape":"cloud","text":"Internet"},{"id":"fw","text":"Firewall","icon":"firewall","fill":"accent1"},{"id":"lan","text":"Internes Netz"},{"id":"srv","in":"lan","text":"Server","icon":"server"},{"id":"pc","in":"lan","text":"Arbeitsplätze"}],"connect":[{"from":"net","to":"fw","text":"HTTPS"},{"from":"fw","to":"srv","text":"SQL"},{"from":"fw","to":"pc"}]}
  icon: shield lock key password mail phishing bug virus skull warning robot brain user team phone laptop globe cloud database shop cart money euro bank building factory truck home chart growth pie target trophy idea rocket gear tools clock calendar check cross question info chat megaphone handshake document search eye leaf sun energy location education health law backup. Eigene Symbole: DrawImage.
  Erfinde keine Fakten: Kunden, Referenzen, Zwischenwerte, Jahreszahlen oder Bewertungen, die weder der Nutzer noch die Dateien nennen, lässt du weg oder schreibst [Platzhalter] bzw. „Beispiel“ sichtbar auf die Folie und sagst es dem Nutzer.
  Gute Folien: eine Aussage je Folie als Titel, wenig Text, verschiedene Layouts statt lauter Stichpunkte, Zahlen als chart oder stats, Einzelheiten in notes.`;

/** Zentrale Vorlagen dieser Art; ohne Verbindung leer */
async function central(ctx: ToolContext, kind: 'docx' | 'pptx') {
  return ((await ctx.services.templates?.list().catch(() => [])) ?? []).filter((t) => t.kind === kind);
}

/** Hinweis auf weitere zentrale Vorlagen, falls eine andere gemeint war */
export async function otherTemplates(ctx: ToolContext, kind: 'docx' | 'pptx', used: string): Promise<string> {
  const rest = (await central(ctx, kind)).map((t) => t.name).filter((n) => n !== used);
  return rest.length ? ` Weitere zentrale Vorlagen, wählbar mit template: ${rest.join(', ')}.` : '';
}

const isNone = (t: string) => /^(keine|ohne|none|-)$/i.test(t.trim());

/**
 * Vorlage bestimmen: Datei im Ordner, Name einer zentralen Vorlage oder (bei neuen Dateien ohne Angabe) die zentrale Standardvorlage.
 * Wirft mit einer Liste der vorhandenen Vorlagen, wenn es die genannte nicht gibt.
 */
export async function findTemplate(ctx: ToolContext, kind: 'docx' | 'pptx', wanted: string | undefined, useStandard: boolean): Promise<{ bytes: Uint8Array; name: string; central: boolean } | undefined> {
  if (wanted && isNone(wanted)) return undefined;
  if (wanted) {
    const allowed = kind === 'pptx' ? ['pptx', 'potx'] : ['docx', 'dotx'];
    const p = normalizePath(wanted);
    const st = await ctx.fs.stat(p);
    if (st?.kind === 'file') {
      if (!allowed.includes(extname(p))) throw new Error(`Als Vorlage gehen hier nur ${allowed.map((a) => `.${a}`).join(' und ')}.`);
      return { bytes: await ctx.fs.readFile(p), name: p, central: false };
    }
    const all = await central(ctx, kind);
    const key = basename(wanted).replace(/\.\w{4}$/, '').toLowerCase().trim();
    const hit = all.find((t) => t.name.toLowerCase() === key) ?? all.find((t) => t.name.toLowerCase().includes(key));
    if (!hit) throw new Error(`Die Vorlage „${wanted}“ gibt es weder im Ordner noch zentral.${all.length ? ` Zentral vorhanden: ${all.map((t) => t.name).join(', ')}.` : ''}`);
    return { bytes: await ctx.services.templates!.load(hit.id), name: hit.name, central: true };
  }
  const standard = useStandard ? (await central(ctx, kind)).find((t) => t.standard) : undefined;
  return standard && { bytes: await ctx.services.templates!.load(standard.id), name: standard.name, central: true };
}

/** Bilder einer Folie, auch die freier Elemente */
export const slideImages = (slides: SlideSpec[] = []): string[] => slides.flatMap((s) => [s?.image, ...(Array.isArray(s?.elements) ? s.elements.map((e) => e?.image) : [])]).filter((x): x is string => !!x);

/** Bilder aus dem Arbeitsordner, Schlüssel = Angabe des Modells */
export async function loadImages(ctx: ToolContext, paths: (string | undefined)[]): Promise<Record<string, Uint8Array>> {
  const out: Record<string, Uint8Array> = {};
  for (const p of new Set(paths.filter((x): x is string => !!x))) {
    const st = await ctx.fs.stat(normalizePath(p)).catch(() => null);
    if (st?.kind !== 'file') throw new Error(`Das Bild ${p} gibt es nicht. Erst mit DrawImage zeichnen oder den Pfad prüfen.`);
    if (st.size > 20 * 1024 * 1024) throw new Error(`Das Bild ${p} ist größer als 20 MB.`);
    out[p] = await ctx.fs.readFile(normalizePath(p));
  }
  return out;
}

/** Gemeinsamer Schluss für neue und geänderte Präsentationen: Hinweise, Prüfung, Bild */
export async function deckReport(ctx: ToolContext, path: string, bytes: Uint8Array, warnings: string[], slides?: number[]): Promise<ToolResult> {
  const problems = await deckProblems(ctx, bytes, slides);
  const look = await lookAt(ctx, path, bytes, { pages: slides });
  const open = warnings.length + problems.length > 0;
  return {
    content: [
      ...(open ? ['Nachbessern:', ...warnings.map((w) => `- ${w}`), ...problems] : []),
      look.text,
      look.images ? 'Sieh genau hin: Text vollständig, lesbar und nicht gedrängt, Bilder passend, Gesamtbild stimmig? ' + REVIEW + ' Einzelne Folien besserst du mit SlidesEdit nach, statt alles neu zu erstellen.' : '',
    ].filter(Boolean).join('\n'),
    images: look.images,
  };
}

interface SlidesEditInput {
  path: string;
  replace?: (SlideSpec & { slide: number })[];
  insert?: (SlideSpec & { after?: number })[];
  delete?: number[];
  order?: number[];
  design?: DesignChoice;
  template?: string;
  footer?: string;
}

async function changesOf(i: SlidesEditInput, ctx: ToolContext): Promise<{ changes: DeckChanges; template?: string }> {
  const template = i.template ? await findTemplate(ctx, 'pptx', i.template, false) : undefined;
  return {
    changes: {
      replace: i.replace, insert: i.insert, delete: i.delete, order: i.order, footer: i.footer,
      ...(template ? { template: template.bytes } : i.design ? { design: i.design, dropTemplate: !!i.template && isNone(i.template) } : {}),
      images: await loadImages(ctx, slideImages([...(i.replace ?? []), ...(i.insert ?? [])])),
    },
    template: template?.name,
  };
}

export const SlidesEditTool: Tool<SlidesEditInput> = {
  name: 'SlidesEdit',
  label: 'Folien ändern',
  kind: 'write',
  description: `Baut eine bestehende PowerPoint-Datei um und zeigt dir danach die geänderten Folien. Übrige Folien bleiben, wie sie sind. Foliennummern ab 1, immer auf den Stand vor diesem Aufruf bezogen.
- replace: Folien neu gestalten, mit slide und dem vollständigen neuen Inhalt (Notizen bleiben ohne Angabe erhalten).
- insert: neue Folien nach der Folie after (0 = ganz vorn, ohne Angabe ans Ende). delete, order: löschen, umsortieren.
- design: ganze Präsentation umgestalten, z. B. {"name":"nacht"}; template: auf eine Vorlage umstellen (Pfad oder Name einer zentralen Vorlage).
Nur einzelne Wörter ersetzen: OfficeEdit. Einzelne Formen verschieben oder einfärben, Farben, Legende und Zahlenformat vorhandener Diagramme: OfficeScript.
${SLIDE_HELP}`,
  parameters: {
    type: 'object',
    properties: {
      path: text('Die .pptx-Datei'),
      replace: { type: 'array', items: { type: 'object', properties: { slide: { type: 'integer' }, ...SLIDE_PROPERTIES }, required: ['slide', 'title'] } },
      insert: { type: 'array', description: 'Felder wie bei replace', items: { type: 'object', properties: { after: { type: 'integer' }, title: text() }, required: ['title'] } },
      delete: { type: 'array', items: { type: 'integer' } },
      order: { type: 'array', items: { type: 'integer' }, description: 'neue Reihenfolge der bisherigen Nummern' },
      design: DESIGN_SCHEMA,
      template: text('.potx/.pptx im Ordner oder Name einer zentralen Vorlage'),
      footer: text(),
    },
    required: ['path'],
  },
  isEnabled: ({ services }) => !!services.documents?.changeDeck,
  paths: (i) => [i.path, ...slideImages([...(i.replace ?? []), ...(i.insert ?? [])])],
  title: (i) => basename(i.path),
  async validate(i, ctx) {
    const p = normalizePath(i.path);
    if (extname(p) !== 'pptx') return 'SlidesEdit ändert nur .pptx-Dateien.';
    // insert nennt im Schema nur after und title, kennt aber alle Felder von replace
    const { insert, replace } = SlidesEditTool.parameters.properties!;
    const fields = { ...insert, items: { ...insert!.items, properties: { ...replace!.items!.properties, after: { type: 'integer' } } } };
    const unknown = unknownField({ ...i, description: undefined }, { ...SlidesEditTool.parameters, properties: { ...SlidesEditTool.parameters.properties, insert: fields } });
    if (unknown) return unknown;
    if (!i.replace?.length && !i.insert?.length && !i.delete?.length && !i.order?.length && !i.design && !i.template) return 'Gib an, was sich ändern soll: replace, insert, delete, order, design oder template.';
    if (!(await ctx.fs.stat(p))) return `${p} gibt es nicht. Neue Präsentationen erstellt CreateDocument.`;
    if (!ctx.workspace.wasRead(p)) return `Lies ${p} zuerst mit Read, bevor du die Datei änderst.`;
    return ctx.workspace.staleReason(p);
  },
  async preview(i) {
    const lines = [
      ...(i.replace ?? []).map((s) => `Folie ${s.slide} neu: ${s.title}`),
      ...(i.insert ?? []).map((s) => `Neue Folie: ${s.title}`),
      i.delete?.length ? `Löschen: Folie ${rangeText([...i.delete].sort((a, b) => a - b))}` : '',
      i.order?.length ? `Neue Reihenfolge: ${i.order.join(', ')}` : '',
      i.template ? `Vorlage: ${i.template}` : i.design ? `Gestaltung: ${[i.design.name, i.design.accent, i.design.font].filter(Boolean).join(', ')}` : '',
    ];
    return { type: 'text', text: lines.filter(Boolean).join('\n') };
  },
  async run(i, ctx) {
    const p = normalizePath(i.path);
    try {
      const { changes, template } = await changesOf(i, ctx);
      const original = await ctx.fs.readFile(p);
      const r = await ctx.services.documents!.changeDeck!(original, changes);
      await ctx.workspace.write(p, r.bytes);
      if (r.changed.length) ctx.services.liveOffice?.showSlide?.(p, r.changed[0]!);
      const report = r.changed.length ? await deckReport(ctx, p, r.bytes, r.warnings, r.changed) : undefined;
      const check = i.replace?.length || i.insert?.length
        ? await editCheck(
            ctx,
            (await ctx.services.documents!.extract(original, p, { maxChars: 400_000 }).catch(() => ({ text: '' }))).text,
            (await ctx.services.documents!.extract(r.bytes, p, { maxChars: 400_000 }).catch(() => ({ text: '' }))).text,
          )
        : [];
      return {
        content: [`${p} geändert${template ? ` (Vorlage „${template}“)` : ''}.${r.changed.length ? ` Neu oder geändert: Folie ${rangeText(r.changed)} (neue Nummern).` : ''}`, report?.content ?? '', ...check].filter(Boolean).join('\n'),
        images: report?.images,
        display: { type: 'document', path: p, format: 'pptx' },
      };
    } catch (e) {
      ctx.signal.throwIfAborted();
      return errorResult((e as Error).message);
    }
  },
};
