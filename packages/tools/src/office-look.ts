/** Office-Dateien ansehen: Seiten als Bild für Modelle, die sehen können, dazu eine Prüfung der Folien für alle. */
import { errorResult, type Tool, type ToolContext, type ToolResult, urlsIn } from '@bh/agent-core';
import { basename, extname, normalizePath } from '@bh/fs';
import { diffLines } from 'diff';
import { parsePageList } from './util.js';

const KINDS = new Set(['docx', 'xlsx', 'pptx']);

/** Aufforderung zur Selbstkontrolle; der Inhalt zählt so viel wie das Aussehen */
export const REVIEW = 'Stimmen alle Zahlen und Summen, und steht nichts darin, was weder der Nutzer noch die Dateien nennen (Namen, Kunden, Gründe, Zusagen)? Sonst entfernen oder als [Platzhalter] bzw. „Beispiel“ kennzeichnen. Ist jede Empfehlung heute noch möglich (Produkt, Programm oder Verlängerung noch erhältlich)? Was du nicht nachgesehen hast, schlägst du jetzt nach oder nennst es offen als ungeprüft. Als Quelle steht nur da, worin du die Angabe wirklich gelesen hast.';

/** Sätze, die behaupten, dass es draußen etwas (nicht) gibt. Genau hier greifen Modelle gern auf veraltetes Wissen zurück */
const CLAIM = [
  /\b(gibt es|es gibt|existiert|bietet|biete[nt]|hat|haben|besteht)\b.{0,60}\bkein(e|en|er|em)?\s+(\S+\s+)?[A-ZÄÖÜ]/,
  /\bnicht (mehr )?(verfügbar|erhältlich|angeboten|unterstützt|verlängerbar|verlängert)\b/i,
  /\b(noch|weiterhin|aktuell|derzeit) (verfügbar|erhältlich|angeboten|unterstützt)\b/i,
  /\bste(ht|hen)\b.{0,120}\bzur Verfügung\b/i,
  /\b(verfügbar|erhältlich|verlängert|verlängerbar|gefördert) bis\b|\bbis\b.{0,40}\b(verfügbar|erhältlich|verlängerbar|verlängert)\b/i,
];

const ASK = `Nenne aus diesem Dokument höchstens 6 Aussagen darüber, was andere anbieten: dass es ein Produkt, ein Programm, eine Verlängerung, eine Förderung oder Unterstützung gibt oder nicht gibt, nur für Bestimmtes gibt oder bis wann. Auch Nebensätze wie „nur für X“ oder „ohne Y-Programm“. Schreib je Zeile eine Aussage, mit dem vollen Namen, worum es geht, ohne Einleitung. Eigene Zahlen, Pläne und Empfehlungen des Verfassers zählen nicht. Gibt es keine solche Aussage, antworte nur: KEINE`;

/** Solche Aussagen einzeln vorlegen: Der allgemeine Hinweis allein bringt kleine Modelle nicht zum Nachschlagen */
export async function claimsToCheck(ctx: ToolContext, text: string): Promise<string> {
  if (!ctx.services.gateway) return '';
  const sentences = text.replace(/[*_`#>]/g, '').split(/\n|(?<=[.!?;])\s+/).map((x) => x.replace(/^[\s|-]+|[\s|]+$/g, ''));
  let found = sentences.filter((x) => x.length > 15 && CLAIM.some((re) => re.test(x)));
  // Wörter allein verfehlen „nur für X“ oder „ohne Y-Programm“. Das Heraussuchen kostet etwas Zeit, also nur bei Bedarf
  if (ctx.askModel && (found.length || /https?:\/\//.test(text))) {
    const answer = await ctx.askModel(ASK, text).catch(() => '');
    ctx.signal.throwIfAborted();
    const listed = answer.split('\n').map((x) => x.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').replace(/^[„"]|[“"]$/g, '').trim()).filter((x) => x.length > 15 && !/^KEINE\b/.test(x));
    if (listed.length || /^\s*KEINE\b/.test(answer)) found = listed;
  }
  found = [...new Set(found)].slice(0, 6);
  if (!found.length) return '';
  return `Noch zu prüfen, soweit es nicht vom Nutzer oder aus seinen Dateien stammt. Verlass dich dabei nicht auf dein Wissen: Hast du zu einer Aussage noch keine Seite gelesen, die genau das sagt, dann WebSearch mit dem genauen Namen und die passende Seite lesen. Was nicht stimmt, berichtigst du überall im Dokument, auch in der Empfehlung; was du nicht findest, bekommt den Zusatz „nicht geprüft“.\n${found.map((x) => `- „${x.length > 180 ? `${x.slice(0, 180)}…` : x}“`).join('\n')}`;
}

/** Quellen, die das Modell nur aus der Trefferliste oder aus dem Gedächtnis kennt */
export function unreadSources(ctx: ToolContext, text: string, ignore?: Set<string>): string {
  const at = text.search(/^.{0,20}\b(Quellen?|Quellenangaben|Quellenverzeichnis|Literatur|Nachweise)\b/im);
  const inline = [...text.matchAll(/^.{0,20}\bQuelle(?:n)?\s*:\s*.+$/gim)].map((m) => m[0]).join('\n');
  const raw = [...(at < 0 ? [] : urlsIn(text.slice(at))), ...urlsIn(inline)];
  const fresh = ignore?.size ? raw.filter((u) => !ignore.has(u)) : raw;
  const open = [...new Set(ctx.urls?.unread(fresh) ?? [])].slice(0, 8);
  return open.length ? `Diese Quellen nennst du, hast sie aber nicht geöffnet. Lies sie jetzt (WebFetch) und vergleiche, oder nimm sie aus dem Dokument:\n${open.map((u) => `- ${u}`).join('\n')}` : '';
}

/** Prüfliste auch nach späteren Änderungen: nur für neu hinzugekommene Texte und Quellen */
export async function editCheck(ctx: ToolContext, before: string, after: string): Promise<string[]> {
  const added = diffLines(before, after).filter((c) => c.added).map((c) => c.value).join('');
  if (!added.trim()) return [];
  const beforeUrls = new Set(urlsIn(before));
  const unread = unreadSources(ctx, after, beforeUrls);
  const claims = added.trim().length > 15 ? await claimsToCheck(ctx, added) : '';
  return [unread, claims].filter(Boolean);
}

/** Alle Texte aus einer verschachtelten Angabe, z. B. den Folien */
export function textsIn(v: unknown): string {
  if (typeof v === 'string') return v;
  return v && typeof v === 'object' ? Object.values(v).map(textsIn).filter(Boolean).join('\n') : '';
}

export interface Look {
  images?: string[];
  text: string;
}

/** Bilder der Seiten; ohne Editor auf dem Server oder Bildverständnis steht im Text, dass niemand hingesehen hat */
export async function lookAt(ctx: ToolContext, path: string, bytes: Uint8Array, opts: { pages?: number[]; max?: number } = {}): Promise<Look> {
  const { services, profile } = ctx;
  const kind = extname(path);
  const what = kind === 'pptx' ? ['Folie', 'Folien'] : ['Seite', 'Seiten'];
  const blind = (why: string) => ({ text: `Nicht angesehen (${why}). Behaupte nicht, wie das Ergebnis aussieht; bitte den Nutzer, einen Blick darauf zu werfen.` });
  if (!profile.vision) return blind('das Modell kann keine Bilder sehen');
  if (!services.documents?.renderPdfSheet || (kind !== 'pdf' && !services.officePdf)) return blind('dafür fehlt der Office-Editor auf dem Server');
  try {
    ctx.emit({ type: 'status', text: 'Sieht sich das Ergebnis an …' });
    const pdf = kind === 'pdf' ? bytes : await services.officePdf!(bytes, basename(path), ctx.signal);
    const r = await services.documents.renderPdfSheet(pdf, opts);
    if (!r.images.length) return blind('es gibt keine passenden Seiten');
    const rest = r.pageCount - r.shown.length;
    // Der Umwandler kennt für Diagramme in Word und PowerPoint nur die englische Schreibweise
    const charts = (kind === 'pptx' || kind === 'docx') && (await services.documents.hasCharts?.(bytes).catch(() => false));
    return {
      images: r.images,
      text: `Das Bild zeigt ${r.shown.length === 1 ? `${what[0]} ${r.shown[0]}` : `${what[1]} ${rangeText(r.shown)}`} von ${r.pageCount}${rest > 0 && !opts.pages ? ' (weitere mit DocumentView und pages)' : ''}.${charts ? ' Zahlen in Diagrammen stehen nur in diesem Bild in englischer Schreibweise (1,240.50), beim Nutzer deutsch (1.240,50); daran ist nichts zu ändern.' : ''}`,
    };
  } catch (e) {
    ctx.signal.throwIfAborted();
    return blind((e as Error).message.replace(/\.$/, ''));
  }
}

/** 1, 2, 3, 7 → „1–3, 7“ */
export function rangeText(n: number[]): string {
  const out: string[] = [];
  for (let i = 0; i < n.length; i++) {
    const from = i;
    while (n[i + 1] === n[i]! + 1) i++;
    out.push(from === i ? String(n[i]) : `${n[from]}–${n[i]}`);
  }
  return out.join(', ');
}

/** Auffälligkeiten der genannten Folien (ohne Angabe: aller) */
export async function deckProblems(ctx: ToolContext, bytes: Uint8Array, slides?: number[]): Promise<string[]> {
  const found = (await ctx.services.documents?.checkDeck?.(bytes).catch(() => [])) ?? [];
  const mine = slides ? found.filter((p) => slides.includes(p.slide)) : found;
  return mine.slice(0, 12).map((p) => `- Folie ${p.slide}: ${p.text}`);
}

interface ViewInput {
  path: string;
  pages?: string;
}

export const DocumentViewTool: Tool<ViewInput> = {
  name: 'DocumentView',
  label: 'Dokument ansehen',
  kind: 'read',
  description: `Zeigt dir eine PowerPoint-, Word-, Excel- oder PDF-Datei als Bild, so wie der Nutzer sie sieht (Read liefert nur Text). Nutze es, um Gestaltung zu beurteilen: nach eigenen Änderungen, vor dem Verbessern einer fremden Präsentation, oder wenn der Nutzer sagt, dass etwas nicht gut aussieht. Bei PowerPoint kommen Hinweise zu schlecht lesbarem oder überlappendem Text dazu. pages wählt Seiten oder Folien, z. B. "3" (groß), "1-6" oder "4, 9"; ohne Angabe die ersten.`,
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '.pptx, .docx, .xlsx oder .pdf' },
      pages: { type: 'string', description: 'Seiten oder Folien, z. B. "3", "1-6" oder "4, 9"' },
    },
    required: ['path'],
  },
  isEnabled: ({ services }) => !!services.documents?.renderPdfSheet || !!services.documents?.checkDeck,
  paths: (i) => [i.path],
  title: (i) => basename(i.path),
  async validate(i, ctx) {
    const kind = extname(i.path);
    if (kind !== 'pdf' && !KINDS.has(kind)) return 'DocumentView zeigt nur .pptx, .docx, .xlsx und .pdf. Bilder und andere Dateien zeigt Read.';
    return (await ctx.fs.stat(normalizePath(i.path))) ? null : `${i.path} gibt es nicht.`;
  },
  async run(i, ctx): Promise<ToolResult> {
    const p = normalizePath(i.path);
    const bytes = await ctx.fs.readFile(p);
    const pages = i.pages ? parsePageList(String(i.pages).replace(/\s*([-–])\s*/g, '$1'), 18) : undefined;
    if (i.pages && !pages) return errorResult(`„${i.pages}“ ist kein Seitenbereich. Beispiele: "3", "1-6" oder "4, 9".`);
    const look = await lookAt(ctx, p, bytes, { pages });
    const problems = extname(p) === 'pptx' ? await deckProblems(ctx, bytes, pages) : [];
    return {
      content: [`${p}: ${look.text}`, ...(problems.length ? ['Auffällig:', ...problems] : [])].join('\n'),
      images: look.images,
      ...(look.images ? { display: { type: 'images' as const, images: look.images } } : {}),
    };
  },
};
