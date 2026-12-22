/** Werkzeug „Research“: Plan erstellen und bestätigen lassen, dann der Ablauf aus engine.ts als Hintergrundaufgabe. */
import {
  errorResult,
  type ResearchPlan,
  type ResearchPlanDecision,
  type ResearchSourceKind,
  type Tool,
  type ToolContext,
  type ToolResult,
} from '@bh/agent-core';
import { extname, joinPath, normalizePath } from '@bh/fs';
import { freePath, germanDate } from '../util.js';
import { runResearch, type EngineDeps, type ResearchOutcome } from './engine.js';
import { parseReply } from './json.js';
import { planPrompt, type Prompt } from './prompts.js';
import { availableSources, internalSources, webAccess } from './providers.js';
import { cleanText } from './report.js';
import { extractUrls } from './sources.js';
import { hasFolder, rootPrefix, saveState, slug, unfinished } from './store.js';
import { DEPTHS, depthOf, SOURCE_KINDS, type ResearchState } from './types.js';

export interface ResearchInput {
  question?: string;
  sources?: string[];
  depth?: string;
  output_path?: string;
  resume?: boolean;
}

const MAX_CALLS = { kurz: DEPTHS.kurz.calls, normal: DEPTHS.normal.calls, gründlich: DEPTHS.gründlich.calls };

/** Je Tab nur eine Recherche gleichzeitig: Modellplätze sind knapp */
const planning = new WeakSet<object>();

const today = () => germanDate(new Date().toLocaleDateString('sv-SE'));

const lines = (v: unknown, max: number, length = 250): string[] =>
  [...new Set((Array.isArray(v) ? v : []).map((x) => cleanText(x, length)).filter(Boolean))].slice(0, max);

async function complete(ctx: ToolContext, prompt: Prompt, small: boolean, signal: AbortSignal): Promise<string> {
  return ctx.complete!(prompt.system, prompt.user, { signal, small, maxTokens: prompt.maxTokens });
}

function defaultOutput(ctx: ToolContext, question: string, wanted?: string): string {
  if (!hasFolder(ctx)) return '';
  if (wanted?.trim()) {
    const p = normalizePath(wanted.trim());
    return ['md', 'docx'].includes(extname(p)) ? p : `${p}.md`;
  }
  return joinPath(rootPrefix(ctx), 'Recherchen', `${slug(question)}.md`);
}

async function makePlan(ctx: ToolContext, question: string, input: ResearchInput, available: ResearchSourceKind[]): Promise<{ plan: ResearchPlan; calls: number }> {
  const depth = depthOf(input.depth);
  const limits = DEPTHS[depth];
  const wanted = (input.sources ?? []).map((s) => String(s).toLowerCase().trim()).filter((s): s is ResearchSourceKind => (SOURCE_KINDS as string[]).includes(s));
  const offered = wanted.length ? wanted.filter((s) => available.includes(s)) : available;
  if (!offered.length) throw new Error(`Die gewünschten Quellen (${wanted.join(', ')}) sind hier nicht verfügbar. Verfügbar: ${available.join(', ') || 'keine'}.`);
  const prompt = planPrompt(question, offered, today(), limits.queries, limits.subquestions);
  let calls = 1;
  let reply = parseReply(await complete(ctx, prompt, false, ctx.signal), prompt.keys);
  const incomplete = !!reply && offered.includes('web') && !lines(reply.suchanfragen, 1).length;
  if (!reply || incomplete) {
    calls++;
    const again = parseReply(await complete(ctx, { ...prompt, user: `${prompt.user}\n\n${incomplete ? 'In deiner letzten Antwort fehlten die "suchanfragen". Antworte mit allen Feldern, nur' : 'Antworte nur'} mit dem JSON-Objekt.` }, false, ctx.signal), prompt.keys);
    reply = again ?? reply;
  }
  const chosen = lines(reply?.quellen, 4).map((s) => s.toLowerCase());
  const sources = wanted.length || !chosen.length ? offered : offered.filter((s) => chosen.includes(s));
  const fallback = question.replace(/https?:\S+/g, '').trim().slice(0, 100);
  const subquestions = lines(reply?.teilfragen, limits.subquestions);
  const queries = lines(reply?.suchanfragen, limits.queries, 120).map((q) => q.replace(/["„“]/g, ''));
  const internal = lines(reply?.interne_suchen, limits.queries, 80);
  const picked = sources.length ? sources : offered;
  return {
    calls,
    plan: {
      subquestions: subquestions.length ? subquestions : [question],
      queries: picked.includes('web') ? (queries.length ? queries : [fallback]) : [],
      internalQueries: picked.some((s) => s !== 'web') ? (internal.length ? internal : [fallback]) : [],
      sources: picked,
      depth,
      output: defaultOutput(ctx, question, input.output_path),
    },
  };
}

/** Plan vom Nutzer bestätigen lassen; Änderungen werden übernommen */
async function approve(ctx: ToolContext, question: string, plan: ResearchPlan, available: ResearchSourceKind[], resume?: { read: number; calls: number }): Promise<ResearchPlanDecision> {
  if (ctx.host.approveResearch) return ctx.host.approveResearch({ question, plan, available, maxCalls: MAX_CALLS, resume }, ctx.signal);
  const list = (title: string, items: string[]) => (items.length ? `\n\n**${title}**\n${items.map((i) => `- ${i}`).join('\n')}` : '');
  const text = `**Recherche:** ${cleanText(question)}${list('Teilfragen', plan.subquestions)}${list('Suchanfragen im Web', plan.queries)}${list('Suche in internen Quellen', plan.internalQueries)}\n\nQuellen: ${plan.sources.join(', ')} · ${plan.depth} (höchstens ${MAX_CALLS[plan.depth]} Modellaufrufe)${plan.output ? ` · Bericht: ${plan.output}` : ''}`;
  const d = await ctx.host.approvePlan(text, ctx.signal);
  return d.approved ? { approved: true, plan } : { approved: false, feedback: d.feedback };
}

/** Was der Nutzer am Plan geändert hat, gilt – in denselben Grenzen wie der Vorschlag */
function checked(ctx: ToolContext, proposed: ResearchPlan, edited: ResearchPlan, available: ResearchSourceKind[]): ResearchPlan {
  const depth = depthOf(edited.depth);
  const limits = DEPTHS[depth];
  const sources = SOURCE_KINDS.filter((s) => edited.sources.includes(s) && available.includes(s));
  if (!sources.length) throw new Error('Ohne Quelle kann ich nicht recherchieren.');
  const list = (v: string[], max: number) => [...new Set(v.map((s) => s.trim()).filter(Boolean))].slice(0, max);
  const subquestions = list(edited.subquestions, 7);
  const out = edited.output.trim();
  return {
    subquestions: subquestions.length ? subquestions : proposed.subquestions,
    queries: sources.includes('web') ? list(edited.queries.length ? edited.queries : proposed.subquestions, limits.queries) : [],
    internalQueries: sources.some((s) => s !== 'web') ? list(edited.internalQueries.length ? edited.internalQueries : edited.subquestions, limits.queries) : [],
    sources,
    depth,
    output: out && hasFolder(ctx) ? defaultOutput(ctx, '', out) : '',
  };
}

/** Berichtsdatei anlegen, sofern Ordner, Modus und Regeln das erlauben; nie eine vorhandene überschreiben */
async function writeReport(ctx: ToolContext, approved: boolean, markdown: string, state: ResearchState): Promise<string> {
  const target = state.plan.output;
  if (!target || !hasFolder(ctx) || ctx.mode === 'plan' || ctx.mode === 'readonly') return '';
  try {
    const path = await freePath(ctx, target);
    const check = await ctx.gate?.('Write', { path, content: '' }, new AbortController().signal);
    // Eine Rückfrage ist mit dem bestätigten Plan beantwortet, in dem die Zieldatei steht
    if (check && (check.action === 'deny' || (check.action === 'ask' && !approved))) return '';
    if (extname(path) === 'docx') {
      if (!ctx.services.documents) return '';
      await ctx.workspace.write(path, await ctx.services.documents.create({ format: 'docx', markdown }));
    } else await ctx.workspace.write(path, markdown);
    ctx.emit({ type: 'files_changed', paths: [path] });
    return path;
  } catch (e) {
    console.warn('Recherche: Bericht konnte nicht gespeichert werden:', (e as Error).message);
    return '';
  }
}

async function start(input: ResearchInput, ctx: ToolContext): Promise<ToolResult> {
  if (!ctx.complete) return errorResult('Die Recherche ist hier nicht verfügbar.');
  const question = (input.question ?? '').replace(/\s+/g, ' ').trim().slice(0, 1000);
  const open = await unfinished(ctx);
  const old = input.resume ? (question ? (open.find((s) => s.question === question) ?? open[0]) : open[0]) : open.find((s) => s.question === question);
  if (!old && !question) return errorResult(input.resume ? 'Es gibt keine angefangene Recherche zum Fortsetzen.' : 'Bitte eine Frage angeben.');

  const available = await availableSources(ctx);
  if (!available.length) return errorResult('Hier gibt es keine Quelle für eine Recherche: keine Websuche, kein Ordner mit Dateien, kein Wissen.');
  let state: ResearchState;
  let confirmed = false;
  if (old) {
    old.plan.sources = old.plan.sources.filter((s) => available.includes(s));
    if (!old.plan.sources.length) return errorResult('Die Quellen der angefangenen Recherche sind hier nicht verfügbar.');
    state = old;
  } else {
    const { plan, calls } = await makePlan(ctx, question, input, available);
    const now = Date.now();
    state = { v: 1, id: `${slug(question).slice(0, 30)}-${now.toString(36)}`, question, plan, phase: 'suchen', created: now, updated: now, round: 0, roundDone: true, queries: { web: [], internal: [] }, asked: [], docs: {}, facts: [], openSubs: [], conflicts: [], calls, droppedQuotes: 0, down: [], unreachable: [], verdicts: {} };
  }

  if (!ctx.unattended) {
    const read = Object.values(state.docs).filter((d) => d.status === 'gelesen' || d.status === 'ohne').length;
    const decision = await approve(ctx, state.question, state.plan, available, old ? { read, calls: state.calls } : undefined);
    ctx.signal.throwIfAborted();
    if (!decision.approved) {
      return errorResult(decision.feedback ? `Die Recherche wurde noch nicht gestartet. Änderungswunsch des Nutzers: ${decision.feedback}` : 'Du hast den Plan abgelehnt; die Recherche wurde nicht gestartet.');
    }
    const before = state.plan.subquestions;
    state.plan = checked(ctx, state.plan, decision.plan, available);
    if (old) {
      // Fakten zu geänderten oder entfernten Teilfragen passen nicht mehr
      const at = (i: number) => state.plan.subquestions.indexOf(before[i]!);
      const facts = state.facts.filter((f) => at(f.sub) >= 0).map((f) => ({ ...f, sub: at(f.sub) }));
      if (facts.length !== state.facts.length || facts.some((f, i) => f.sub !== state.facts[i]!.sub)) {
        state.facts = facts.map((f, i) => ({ ...f, id: i + 1 }));
        state.draft = undefined;
        state.verdicts = {};
        state.openSubs = [];
      }
    }
    confirmed = true;
  } else {
    // Ohne Nutzer läuft der Plan nur, wenn die Berechtigungen das ohnehin erlauben
    if (state.plan.sources.includes('web')) {
      const search = await ctx.gate?.('WebSearch', { query: state.plan.queries[0] ?? state.question });
      if (search && search.action !== 'allow') return errorResult('Nicht gestartet: Für die Websuche ist eine Zustimmung nötig, und bei dieser Aufgabe ist keiner dabei.');
    }
  }
  await saveState(ctx, state);

  const userUrls = state.plan.sources.includes('web') ? (() => {
    const named = new Set(extractUrls(ctx.userText?.() ?? ''));
    return extractUrls(state.question).filter((u) => named.has(u));
  })() : [];

  const run = async (runCtx: ToolContext, signal: AbortSignal, finish: AbortSignal, progress: EngineDeps['progress']): Promise<ResearchOutcome> =>
    runResearch(state, {
      complete: (prompt, small, s) => complete(runCtx, prompt, small, s),
      web: state.plan.sources.includes('web') ? webAccess(runCtx) : undefined,
      internal: internalSources(runCtx, state.plan.sources),
      userUrls,
      save: (s) => saveState(runCtx, s),
      progress,
      write: (markdown, s) => writeReport(runCtx, confirmed, markdown, s),
      signal,
      finish,
      parallel: runCtx.services.research?.parallel ?? 1,
      today: today(),
    });

  const resumeHint = 'Mit „/recherche weiter“ geht es dort weiter.';

  // Ohne Oberfläche für Hintergrundaufgaben oder ohne Nutzer: im laufenden Zug
  if (!ctx.services.research?.background || ctx.unattended) {
    const outcome = await run(ctx, ctx.signal, new AbortController().signal, (p) => ctx.emit({ type: 'status', text: `Recherche: ${p.phase} (Runde ${p.round}, ${p.sources} Quellen, ${p.calls}/${p.maxCalls} Aufrufe) …` }));
    return { content: outcome.chat, ...(outcome.file ? { display: { type: 'document' as const, path: outcome.file, format: extname(outcome.file) } } : {}) };
  }

  const title = `Recherche: ${state.question.slice(0, 70)}${state.question.length > 70 ? '…' : ''}`;
  const job = ctx.jobs.start(
    'recherche',
    title,
    async (signal, append, control) => {
      let last = '';
      const progress: EngineDeps['progress'] = (p) => {
        const line = `${p.phase}${p.round ? ` (Runde ${p.round})` : ''}`;
        if (line !== last) append(`${(last = line)}\n`);
        control.progress(p);
      };
      try {
        const outcome = await run({ ...ctx, signal }, signal, control.finish, progress);
        control.report(outcome.chat);
        return { ok: true, summary: outcome.file ? `Bericht: ${outcome.file}` : 'Bericht steht im Chat.' };
      } catch (e) {
        control.report(
          signal.aborted
            ? `**Recherche abgebrochen:** ${cleanText(state.question, 200)}\n\n${resumeHint}`
            : `**Recherche nicht abgeschlossen:** ${cleanText(state.question, 200)}\n\n${cleanText((e as Error).message, 300)}\n\nDer bisherige Stand ist gesichert. ${resumeHint}`,
        );
        throw e;
      }
    },
    { ref: state.id, owner: ctx.sessionId },
  );
  return {
    content: `Die Recherche läuft im Hintergrund (höchstens ${DEPTHS[state.plan.depth].calls} Modellaufrufe). Den Fortschritt siehst du hier und rechts bei den Hintergrundaufgaben; dort kannst du sie auch vorzeitig abschließen oder abbrechen. Das Ergebnis erscheint im Chat, sobald es fertig ist.`,
    display: { type: 'research', ref: state.id, question: state.question, queries: state.plan.queries },
  };
}

export const ResearchTool: Tool<ResearchInput> = {
  name: 'Research',
  label: 'Tiefe Recherche',
  kind: 'read',
  description: `Tiefe Recherche mit belegtem Bericht: plant Teilfragen, sucht in Runden, liest Quellen, prüft Zitate und Belege. Dauert Minuten und läuft im Hintergrund; der Nutzer bestätigt vorher den Plan.
Nur nehmen, wenn der Nutzer ausdrücklich eine gründliche Recherche will („recherchiere gründlich“, „mach eine Analyse mit Quellen“). Für einzelne Auskünfte WebSearch.
- question: die Frage vollständig und für sich allein verständlich; Adressen, die der Nutzer genannt hat, mit hineinschreiben.
- sources: web, dateien, wissen, browser. Weglassen, wenn der Nutzer nichts vorgibt.
- depth: "kurz", "normal" (Standard) oder "gründlich".
- output_path: nur, wenn der Nutzer Ort oder Format nennt (.md oder .docx).
- resume: true, um eine abgebrochene Recherche fortzusetzen (question darf dann fehlen).
Nach dem Start nicht auf das Ergebnis warten und den Stand nicht abfragen; es erscheint von selbst im Chat.`,
  parameters: {
    type: 'object',
    properties: {
      question: { type: 'string' },
      sources: { type: 'array', items: { type: 'string' } },
      depth: { type: 'string', description: 'kurz, normal oder gründlich' },
      output_path: { type: 'string' },
      resume: { type: 'boolean' },
    },
  },
  isEnabled: ({ isSubagent }) => !isSubagent,
  paths: (i) => (i.output_path ? [i.output_path] : []),
  title: (i) => i.question?.slice(0, 80) || (i.resume ? 'fortsetzen' : ''),
  async run(i, ctx) {
    const key = ctx.jobs as object;
    if (planning.has(key) || ctx.jobs.list().some((j) => j.kind === 'recherche' && j.status === 'running')) {
      return errorResult('Es läuft schon eine Recherche. Warte, bis sie fertig ist, oder schließe sie bei den Hintergrundaufgaben ab.');
    }
    planning.add(key);
    try {
      return await start(i, ctx);
    } finally {
      planning.delete(key);
    }
  },
};
