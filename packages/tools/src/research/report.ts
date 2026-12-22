/**
 * Der Bericht entsteht im Code: Das Modell liefert Aussagen mit Fakten-Kennungen, Nummern und Quellenliste
 * vergibt der Code. Adressen aus Modelltext werden entfernt, unbekannte Kennungen fallen weg.
 */
import { numbersIn } from './quotes.js';
import type { JsonObject } from './json.js';
import type { Claim, Draft, Fact, ResearchState, SourceDoc, Verdict } from './types.js';

/** Modelltext für den Bericht säubern: keine Verweise, Adressen, Bilder, HTML oder selbst vergebene Nummern */
export function cleanText(input: unknown, max = 700): string {
  return String(input ?? '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[\[|\]\]/g, '')
    .replace(/(?:https?|ftp|data|javascript|mailto):\S+/gi, '')
    .replace(/\bwww\.\S+/gi, '')
    .replace(/\s*[[(](?:\s*(?:F|Fakt|Quelle)?\s*\d{1,3}\s*[,;]?)+[\])](?!\w)/g, (m) => (/\(\s*\d{2,3}\s*\)/.test(m) ? m : ''))
    .replace(/</g, '‹')
    .replace(/\s+/g, ' ')
    .replace(/ ([.,;:!?])/g, '$1')
    .trim()
    .slice(0, max);
}

/** „F3“, 3 oder "3" → 3 */
function refList(v: unknown, known: Set<number>): number[] {
  const list = Array.isArray(v) ? v : v === undefined || v === null ? [] : String(v).split(/[,;\s]+/);
  const out = new Set<number>();
  for (const x of list) {
    const n = Number(String(x).replace(/^\s*\[?F?/i, '').replace(/\]?\s*$/, ''));
    if (known.has(n)) out.add(n);
  }
  return [...out];
}

function claims(v: unknown, known: Set<number>): Claim[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((x) => {
    const o = (x && typeof x === 'object' ? x : { text: x }) as JsonObject;
    const text = cleanText(o.text ?? o.aussage);
    const refs = refList(o.belege ?? o.refs, known);
    // Ohne gültigen Beleg kommt nichts in den Bericht
    return text && refs.length ? [{ text, refs }] : [];
  });
}

export function parseDraft(reply: JsonObject, facts: Fact[], subquestions: number): Draft {
  const known = new Set(facts.map((f) => f.id));
  const sections = new Map<number, Claim[]>();
  for (const s of Array.isArray(reply.abschnitte) ? (reply.abschnitte as JsonObject[]) : []) {
    const nr = Math.round(Number(s?.teilfrage)) - 1;
    const sub = nr >= 0 && nr < subquestions ? nr : -1;
    if (sub < 0) continue;
    sections.set(sub, [...(sections.get(sub) ?? []), ...claims(s.aussagen ?? s.punkte, known)]);
  }
  return {
    summary: claims(reply.kurzantwort, known),
    sections: [...sections].sort(([a], [b]) => a - b).map(([sub, points]) => ({ sub, points })).filter((s) => s.points.length),
    conflicts: claims(reply.widersprueche, known),
    open: (Array.isArray(reply.offen) ? reply.offen : []).map((x) => cleanText(x, 300)).filter(Boolean).slice(0, 8),
  };
}

/** Ohne Modell (Budget aufgebraucht oder Antwort unbrauchbar): die belegten Fakten nach Teilfragen */
export function fallbackDraft(facts: Fact[], subquestions: number): Draft {
  return {
    summary: [],
    sections: Array.from({ length: subquestions }, (_, sub) => ({ sub, points: facts.filter((f) => f.sub === sub).slice(0, 8).map((f) => ({ text: cleanText(f.text), refs: [f.id] })) })).filter((s) => s.points.length),
    conflicts: [],
    open: [],
  };
}

/** Fakten für den Bericht: je Teilfrage reihum, damit keine leer ausgeht */
export function selectFacts(facts: Fact[], subquestions: number, max: number): Fact[] {
  if (facts.length <= max) return facts;
  const queues = Array.from({ length: subquestions }, (_, s) => facts.filter((f) => f.sub === s));
  const out: Fact[] = [];
  while (out.length < max && queues.some((q) => q.length)) for (const q of queues) if (out.length < max && q.length) out.push(q.shift()!);
  return out.sort((a, b) => a.id - b.id);
}

export const allClaims = (d: Draft): Claim[] => [...d.summary, ...d.sections.flatMap((s) => s.points), ...d.conflicts];

export const claimKey = (c: Claim): string => `${c.text}|${[...c.refs].sort((a, b) => a - b).join(',')}`;

/** Zahlen, die in keinem der Zitate stehen, machen eine Aussage höchstens „teilweise belegt“ */
export function checkNumbers(c: Claim, verdict: Verdict, facts: Map<number, Fact>): Verdict {
  if (verdict !== 'belegt') return verdict;
  const quoted = new Set(c.refs.flatMap((r) => numbersIn(facts.get(r)?.quote ?? '')));
  const all = c.refs.map((r) => (facts.get(r)?.quote ?? '').replace(/\D/g, '')).join(' ');
  return numbersIn(c.text).some((n) => !quoted.has(n) && !all.includes(n)) ? 'teilweise' : verdict;
}

export function parseVerdicts(reply: JsonObject, count: number): (Verdict | undefined)[] {
  const out: (Verdict | undefined)[] = Array.from({ length: count });
  const list = Array.isArray(reply.urteile) ? (reply.urteile as JsonObject[]) : [];
  list.forEach((u, i) => {
    const at = Number.isInteger(Number(u?.nr)) ? Number(u.nr) - 1 : i;
    const v = String(u?.urteil ?? '').toLowerCase().trim();
    const verdict: Verdict | undefined = /^(nicht|un)/.test(v) ? 'nicht belegt' : v.startsWith('teil') ? 'teilweise' : v.startsWith('belegt') ? 'belegt' : undefined;
    if (at >= 0 && at < count && verdict) out[at] = verdict;
  });
  return out;
}

/** Quellennummern in der Reihenfolge ihres ersten Auftretens */
export function numberDocs(d: Draft, facts: Map<number, Fact>): Map<string, number> {
  const out = new Map<string, number>();
  for (const c of allClaims(d)) {
    for (const r of c.refs) {
      const doc = facts.get(r)?.doc;
      if (doc && !out.has(doc)) out.set(doc, out.size + 1);
    }
  }
  return out;
}

const escapeLabel = (s: string) => s.replace(/\s+/g, ' ').replace(/[\\[\]*_`<>]/g, (c) => (c === '<' ? '‹' : c === '>' ? '›' : `\\${c}`)).trim().slice(0, 160);
const escapeUrl = (u: string) => u.replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/ /g, '%20').replace(/</g, '%3C').replace(/>/g, '%3E');

const KIND_LABEL = { web: '', datei: 'Datei: ', wissen: 'Wissen: ', browser: 'Offene Seite: ' } as const;

export function sourceLine(doc: SourceDoc): string {
  if (doc.kind === 'web' || doc.kind === 'browser') return `${KIND_LABEL[doc.kind]}[${escapeLabel(doc.title || doc.ref)}](${escapeUrl(doc.ref)})`;
  return `${KIND_LABEL[doc.kind]}${escapeLabel(doc.kind === 'datei' ? doc.ref : doc.title || doc.ref)}`;
}

const HEADING = (s: string) => cleanText(s, 200).replace(/^#+\s*/, '');

function refsOf(c: Claim, numbers: Map<string, number>, facts: Map<number, Fact>): number[] {
  return [...new Set(c.refs.map((r) => numbers.get(facts.get(r)?.doc ?? '')).filter((n): n is number => !!n))].sort((a, b) => a - b);
}

function marked(c: Claim, verdicts: Record<string, Verdict>, checked: boolean): string {
  const v = verdicts[claimKey(c)];
  return v === 'teilweise' ? ' (nur teilweise belegt)' : v === 'nicht belegt' ? ' (nicht belegt)' : !v && checked ? ' (ungeprüft)' : '';
}

export interface ReportInfo {
  today: string;
  maxCalls: number;
  /** vom Nutzer abgeschlossen oder Budget aufgebraucht */
  early?: string;
  /** bei der Belegprüfung entfernte Aussagen */
  removed?: number;
}

export function footer(state: ResearchState, info: ReportInfo): string[] {
  const docs = Object.values(state.docs);
  const read = docs.filter((d) => d.status === 'gelesen').length;
  const none = docs.filter((d) => d.status === 'ohne' || d.status === 'doppelt').length;
  const lines = [`Stand: ${info.today} · Runden: ${state.round} · Quellen: ${read} ausgewertet, ${none} verworfen · Modellaufrufe: ${state.calls} von höchstens ${info.maxCalls}${state.droppedQuotes ? ` · ${state.droppedQuotes} ${state.droppedQuotes === 1 ? 'nicht auffindbares Zitat' : 'nicht auffindbare Zitate'} verworfen` : ''}`];
  const unread = Object.values(state.docs).filter((d) => d.note === 'keine verwertbare Antwort').length;
  if (state.lostFacts || unread) lines.push(`Nicht vollständig ausgewertet: ${[unread ? `${unread} ${unread === 1 ? 'Quelle' : 'Quellen'} ohne lesbare Antwort des Modells` : '', state.lostFacts ? `${state.lostFacts} unlesbare ${state.lostFacts === 1 ? 'Angabe' : 'Angaben'}` : ''].filter(Boolean).join(', ')}`);
  if (info.removed) lines.push(`${info.removed} ${info.removed === 1 ? 'Aussage war' : 'Aussagen waren'} durch die Zitate nicht belegt und ${info.removed === 1 ? 'fehlt' : 'fehlen'} im Bericht.`);
  if (info.early) lines.push(info.early);
  if (state.down.length) lines.push(`Ausgefallene Suchdienste: ${state.down.join(', ')}`);
  if (state.unreachable.length) {
    lines.push(`Nicht geladen: ${state.unreachable.slice(0, 8).map((u) => `${u.ref.replace(/[<>\s]/g, '').slice(0, 100)} (${cleanText(u.reason, 80)})`).join('; ')}${state.unreachable.length > 8 ? ` und ${state.unreachable.length - 8} weitere` : ''}`);
  }
  return lines;
}

/**
 * Bericht als Markdown (Datei und, ohne Ordner, Chat). Nicht belegte Aussagen sind hier schon entfernt
 * (siehe dropUnsupported); markiert wird, was nur teilweise belegt oder ungeprüft ist.
 */
export function renderReport(state: ResearchState, draft: Draft, info: ReportInfo, checked: boolean): string {
  const facts = new Map(state.facts.map((f) => [f.id, f]));
  const numbers = numberDocs(draft, facts);
  const cite = (c: Claim) => refsOf(c, numbers, facts).map((n) => `[${n}]`).join('');
  const sentence = (c: Claim) => `${c.text.replace(/\s*([.!?])$/, '')} ${cite(c)}${marked(c, state.verdicts, checked)}.`;
  const out = [`# ${HEADING(state.question)}`, '', '## Kurzantwort', ''];
  if (draft.summary.length) out.push(draft.summary.map(sentence).join(' '));
  else out.push(allClaims(draft).length ? 'Für eine zusammengefasste Kurzantwort reichen die geprüften Belege nicht; die Einzelbefunde stehen unten.' : 'Zu der Frage wurden keine belegbaren Fakten gefunden.');
  for (const s of draft.sections) {
    out.push('', `## ${HEADING(state.plan.subquestions[s.sub] ?? 'Weiteres')}`, '', ...s.points.map((c) => `- ${sentence(c)}`));
  }
  if (draft.conflicts.length) out.push('', '## Widersprüche', '', ...draft.conflicts.map((c) => `- ${sentence(c)}`));
  const missing = state.plan.subquestions.filter((_, i) => !draft.sections.some((s) => s.sub === i)).map((q) => `Unbeantwortet: ${cleanText(q, 200)}`);
  const open = [...draft.open, ...missing];
  if (open.length) out.push('', '## Offen', '', ...open.map((o) => `- ${o}`));
  if (numbers.size) out.push('', '## Quellen', '', ...[...numbers].map(([doc, n]) => `${n}. ${sourceLine(state.docs[doc]!)}`));
  out.push('', '---', '', ...footer(state, info).flatMap((l) => [l, '']));
  return `${out.join('\n').trim()}\n`;
}

/** Kurzfassung für den Chat mit anklickbaren Quellen */
export function renderSummary(state: ResearchState, draft: Draft, info: ReportInfo, checked: boolean, file: string): string {
  const facts = new Map(state.facts.map((f) => [f.id, f]));
  const numbers = numberDocs(draft, facts);
  const docByNumber = new Map([...numbers].map(([doc, n]) => [n, state.docs[doc]!]));
  const cite = (c: Claim) =>
    refsOf(c, numbers, facts)
      .map((n) => {
        const d = docByNumber.get(n)!;
        return d.kind === 'web' || d.kind === 'browser' ? `[\\[${n}\\]](${escapeUrl(d.ref)})` : `\\[${n}\\]`;
      })
      .join('');
  const shown = draft.summary.length ? draft.summary : draft.sections.map((s) => s.points[0]!).slice(0, 4);
  const out = [`**Recherche fertig:** ${HEADING(state.question)}`, ''];
  out.push(shown.length ? shown.map((c) => `- ${c.text.replace(/\s*([.!?])$/, '')} ${cite(c)}${marked(c, state.verdicts, checked)}`).join('\n') : 'Ich habe keine belegbaren Fakten gefunden.');
  if (draft.conflicts.length) out.push('', `Die Quellen widersprechen sich an ${draft.conflicts.length === 1 ? 'einer Stelle' : `${draft.conflicts.length} Stellen`}.`);
  out.push('', `Der ganze Bericht liegt unter \`${file}\` [[${file}]].`);
  if (numbers.size) out.push('', 'Quellen:', '', ...[...numbers].map(([doc, n]) => `${n}. ${sourceLine(state.docs[doc]!)}`));
  out.push('', ...footer(state, info).flatMap((l) => [l, '']));
  return out.join('\n').trim();
}

/** Nicht Belegtes entfernen */
export function dropUnsupported(draft: Draft, verdicts: Record<string, Verdict>): Draft {
  const ok = (c: Claim) => verdicts[claimKey(c)] !== 'nicht belegt';
  return { summary: draft.summary.filter(ok), sections: draft.sections.map((s) => ({ sub: s.sub, points: s.points.filter(ok) })).filter((s) => s.points.length), conflicts: draft.conflicts.filter(ok), open: draft.open };
}
