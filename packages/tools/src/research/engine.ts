/**
 * Fest programmierter Ablauf der Recherche: suchen, ordnen, laden, je Quelle ein kurzer Modellaufruf,
 * Lücken prüfen, Bericht schreiben, Belege prüfen. Keine Unteragenten; gleichzeitig laufen höchstens
 * `parallel` Modellaufrufe (1 oder 2). Parallel läuft sonst nur das Laden.
 */
import type { JobProgress } from '@bh/agent-core';
import { Budget } from './budget.js';
import { parseReply, type JsonObject, parseItems } from './json.js';
import { extractPrompt, internalGapPrompt, type Prompt, reportPrompt, type SourceText, verifyPrompt, webGapPrompt } from './prompts.js';
import { type Candidate, type InternalSource, SkipSource, type WebAccess } from './providers.js';
import { normalizeForQuote, quoteFound } from './quotes.js';
import {
  allClaims,
  checkNumbers,
  claimKey,
  cleanText,
  dropUnsupported,
  fallbackDraft,
  numberDocs,
  parseDraft,
  parseVerdicts,
  renderReport,
  renderSummary,
  type ReportInfo,
  selectFacts,
} from './report.js';
import { contentHash, excerpt, mergeHits, relevant, selectHits, urlKey } from './sources.js';
import { DEPTHS, type Draft, type ResearchState } from './types.js';

const LOAD_PARALLEL = 4;
const PER_CALL_CHARS = 7000;
const PER_CALL_SOURCES = 3;
const SMALL_SOURCE = 2500;
const VERIFY_BATCH = 8;
const MAX_PER_SITE = 4;

export interface EngineDeps {
  /** Ein Modellaufruf mit niedriger Priorität; small = kleines Modell genügt */
  complete(prompt: Prompt, small: boolean, signal: AbortSignal): Promise<string>;
  web?: WebAccess;
  internal: InternalSource[];
  /** Adressen, die der Nutzer selbst genannt hat */
  userUrls: string[];
  save(state: ResearchState): Promise<void>;
  progress(p: JobProgress): void;
  /** Bericht ablegen; liefert den Pfad oder '' (kein Ordner, nicht erlaubt) */
  write(markdown: string, state: ResearchState): Promise<string>;
  signal: AbortSignal;
  /** „Jetzt abschließen“ */
  finish: AbortSignal;
  parallel: number;
  today: string;
}

export interface ResearchOutcome {
  report: string;
  /** Kurzfassung bzw. der ganze Bericht, wenn keine Datei geschrieben wurde */
  chat: string;
  file: string;
}

export class SearchFailed extends Error {}

export async function runResearch(state: ResearchState, deps: EngineDeps): Promise<ResearchOutcome> {
  const limits = DEPTHS[state.plan.depth];
  const budget = new Budget(limits.calls, limits.reserve, state.calls);
  const subs = state.plan.subquestions;
  const topics = [state.question, ...subs];
  const approved = new Set(state.plan.queries);
  let saving: Promise<void> = Promise.resolve();
  const save = () => {
    state.updated = Date.now();
    return (saving = saving.then(() => deps.save(state)));
  };
  let phase = 'Suchen';
  const progress = (next = phase) => {
    phase = next;
    const counts = subs.map((_, i) => state.facts.filter((f) => f.sub === i).length);
    const open = state.openSubs.length ? state.openSubs : subs.map((_, i) => i);
    const current = [...open].sort((a, b) => counts[a]! - counts[b]!)[0];
    deps.progress({
      phase,
      round: state.round,
      rounds: limits.rounds,
      sources: Object.values(state.docs).filter((d) => d.status === 'gelesen' || d.status === 'ohne').length,
      current: current === undefined ? undefined : subs[current],
      calls: state.calls,
      maxCalls: limits.calls,
    });
  };
  const stopping = () => deps.signal.aborted || deps.finish.aborted;
  // Je Suchdienst eine Meldung, auch wenn sich der Wortlaut ändert
  const addDown = (names: string[]) => {
    const engine = (s: string) => s.split(' (')[0]!;
    for (const n of names) if (!state.down.some((d) => engine(d) === engine(n))) state.down.push(n);
  };

  /** Ein Auftrag mit JSON-Antwort; einmal nachfragen, wenn sie unbrauchbar ist. null = kein Budget oder unbrauchbar. */
  const ask = async (prompt: Prompt, kind: 'research' | 'report', small: boolean): Promise<{ reply: JsonObject | null; called: boolean }> => {
    let called = false;
    for (let attempt = 0; attempt < 2; attempt++) {
      deps.signal.throwIfAborted();
      if (!budget.take(kind)) break;
      called = true;
      state.calls = budget.used;
      progress();
      const text = await deps.complete(attempt ? { ...prompt, user: `${prompt.user}\n\nDeine letzte Antwort war kein gültiges JSON. Antworte nur mit dem JSON-Objekt im genannten Format.` } : prompt, small, deps.signal);
      const reply = parseReply(text, prompt.keys);
      if (reply) return { reply, called };
    }
    return { reply: null, called };
  };

  // ───────────── Suchen, laden, auswerten ─────────────

  const roundDocs = () => Object.values(state.docs).filter((d) => d.round === state.round);
  const roundFacts = () => state.facts.filter((f) => state.docs[f.doc]?.round === state.round).length;

  const gather = async (): Promise<Candidate[]> => {
    progress('Suchen');
    const signal = AbortSignal.any([deps.signal, deps.finish]);
    const hits: Candidate[] = [];
    let searches = 0;
    let failed = '';
    if (deps.web) {
      if (state.round === 1) for (const url of deps.userUrls) {
        const c = deps.web.named(url);
        if (c) hits.push(c);
      }
      for (const query of state.queries.web) {
        if (stopping()) break;
        try {
          const r = await deps.web.search(query, approved.has(query), signal);
          searches++;
          addDown(r.down);
          hits.push(...r.hits);
        } catch (e) {
          if (stopping()) break;
          failed = (e as Error).message;
        }
        if (!state.asked.includes(query)) state.asked.push(query);
      }
    }
    for (const source of deps.internal) {
      if (stopping()) break;
      try {
        hits.push(...(await source.find(state.queries.internal, subs, signal)));
      } catch (e) {
        if (!stopping()) state.unreachable.push({ ref: source.kind, reason: (e as Error).message });
      }
    }
    if (failed) addDown([`Websuche: ${cleanText(failed, 100)}`]);
    const nothing = !hits.length && !state.facts.length && !stopping();
    if (nothing && state.queries.web.length && !searches && failed) throw new SearchFailed(`Die Websuche ist ausgefallen: ${failed}`);
    if (nothing && state.round === 1 && deps.web && !deps.internal.length && state.down.length) throw new SearchFailed(`Die Websuche hat nichts geliefert. Ausgefallen: ${state.down.join(', ')}`);
    return hits;
  };

  /** Lädt die besten Treffer, bis genug Quellen der Runde beisammen sind; parallel, ohne Modell */
  const load = async (hits: Candidate[]): Promise<{ key: string; c: Candidate; text: string }[]> => {
    const known = new Set(Object.keys(state.docs));
    const words = [...topics, ...state.queries.web, ...state.asked];
    const fresh = mergeHits(hits).filter((h) => !known.has(h.key) && (h.kind !== 'web' || h.pinned || relevant(h, words)));
    const want = Math.min(limits.pages - roundDocs().filter((d) => d.status === 'gelesen' || d.status === 'ohne').length, budget.research * PER_CALL_SOURCES);
    if (want <= 0 || !fresh.length) return [];
    const taken: Record<string, number> = {};
    for (const d of Object.values(state.docs)) if (d.kind === 'web') {
      const site = urlKey(d.ref)?.split('/')[0] ?? '';
      taken[site] = (taken[site] ?? 0) + 1;
    }
    // Jede Quellenart bekommt ihren Teil, damit viele Webtreffer die internen nicht verdrängen
    const groups = (['web', 'datei', 'wissen', 'browser'] as const)
      .map((kind) => {
        const own = fresh.filter((h) => h.kind === kind);
        const open = own.filter((h) => !h.site || h.pinned || (taken[h.site] ?? 0) < MAX_PER_SITE);
        return selectHits(open, topics, want * 2 + 2, 2);
      })
      .filter((g) => g.length);
    const queue: Candidate[] = [];
    while (groups.some((g) => g.length)) for (const g of groups) if (g.length) queue.push(g.shift()!);

    progress('Lesen');
    const signal = AbortSignal.any([deps.signal, deps.finish]);
    const hashes = new Set(Object.values(state.docs).map((d) => d.hash).filter(Boolean));
    const out: { key: string; c: Candidate; text: string; order: number }[] = [];
    let next = 0;
    let busy = 0;
    const worker = async () => {
      while (next < queue.length && out.length + busy < want && !stopping()) {
        const order = next++;
        const c = queue[order]!;
        busy++;
        try {
          const r = await c.load(signal);
          const hash = contentHash(r.text);
          const ref = r.ref ?? c.ref;
          const doc = { kind: c.kind, ref, title: cleanText(r.title || c.title, 200), round: state.round, hash };
          if (!r.text.trim()) state.docs[c.key] = { ...doc, status: 'fehler', note: 'kein lesbarer Inhalt' };
          else if (hashes.has(hash)) state.docs[c.key] = { ...doc, status: 'doppelt' };
          else {
            hashes.add(hash);
            out.push({ key: c.key, c: { ...c, ref, title: doc.title }, text: r.text, order });
          }
          if (state.docs[c.key]?.status === 'fehler') state.unreachable.push({ ref, reason: 'kein lesbarer Inhalt' });
        } catch (e) {
          if (stopping()) return;
          const reason = e instanceof SkipSource ? e.message : cleanText((e as Error).message, 120);
          state.docs[c.key] = { kind: c.kind, ref: c.ref, title: c.title, status: 'fehler', round: state.round, note: reason };
          state.unreachable.push({ ref: c.ref, reason });
        } finally {
          busy--;
        }
      }
    };
    await Promise.all(Array.from({ length: LOAD_PARALLEL }, worker));
    deps.signal.throwIfAborted();
    await save();
    return out.sort((a, b) => a.order - b.order);
  };

  const extract = async (loaded: { key: string; c: Candidate; text: string }[]): Promise<void> => {
    const items = loaded.map((l) => ({ ...l, short: excerpt(l.text, topics, limits.excerpt) }));
    const groups: (typeof items)[] = [];
    let small: typeof items = [];
    for (const item of items) {
      if (item.short.length > SMALL_SOURCE) groups.push([item]);
      else {
        if (small.length >= PER_CALL_SOURCES || small.reduce((n, s) => n + s.short.length, 0) + item.short.length > PER_CALL_CHARS) {
          groups.push(small);
          small = [];
        }
        small.push(item);
      }
    }
    if (small.length) groups.push(small);

    let next = 0;
    const worker = async () => {
      while (next < groups.length && !stopping() && budget.research > 0) {
        const group = groups[next++]!;
        progress('Lesen');
        const sources: SourceText[] = group.map((g) => ({ title: g.c.title, ref: g.c.ref, text: g.short }));
        const prompt = extractPrompt(state.question, subs, sources);
        // Lieber einmal nachfragen als Fakten still verlieren; von beiden Antworten zählt die vollständigere
        let best: ReturnType<typeof parseItems> = null;
        let called = false;
        for (let attempt = 0; attempt < 2 && (!best || best.lost > 0); attempt++) {
          deps.signal.throwIfAborted();
          if (!budget.take('research')) break;
          called = true;
          state.calls = budget.used;
          progress();
          const text = await deps.complete(attempt ? { ...prompt, user: `${prompt.user}\n\nDeine letzte Antwort war kein gültiges JSON. Antworte nur mit dem JSON-Objekt im genannten Format. Benutze innerhalb der Texte keine geraden Anführungszeichen.` } : prompt, true, deps.signal);
          const got = parseItems(text, 'fakten');
          if (got && (!best || got.items.length > best.items.length || (got.items.length === best.items.length && got.lost < best.lost))) best = got;
        }
        if (!called) return;
        if (best?.lost) state.lostFacts = (state.lostFacts ?? 0) + best.lost;
        const full = group.map((g) => ({ normalized: normalizeForQuote(g.text) }));
        const found = group.map(() => 0);
        const seen = new Set<string>();
        for (const f of best?.items ?? []) {
          const at = group.length === 1 ? 0 : Math.round(Number(f?.quelle)) - 1;
          const item = group[at];
          const text = cleanText(f?.aussage, 400);
          const quote = String(f?.zitat ?? '').trim().slice(0, 600);
          if (!item || !text || found[at]! >= 6) continue;
          if (!quoteFound(quote, full[at]!)) {
            state.droppedQuotes++;
            continue;
          }
          const same = `${at}:${normalizeForQuote(quote)}:${normalizeForQuote(text)}`;
          if (seen.has(same)) continue;
          seen.add(same);
          const sub = Math.round(Number(f?.teilfrage)) - 1;
          state.facts.push({ id: state.facts.length + 1, sub: sub >= 0 && sub < subs.length ? sub : 0, text, quote, doc: item.key });
          found[at]!++;
        }
        group.forEach((g, i) => {
          state.docs[g.key] = { kind: g.c.kind, ref: g.c.ref, title: g.c.title, round: state.round, hash: contentHash(g.text), status: found[i] ? 'gelesen' : 'ohne', ...(best ? {} : { note: 'keine verwertbare Antwort' }) };
        });
        await save();
        progress('Lesen');
      }
    };
    await Promise.all(Array.from({ length: Math.min(2, Math.max(1, deps.parallel)) }, worker));
  };

  // ───────────── Lücken ─────────────

  const gap = async (): Promise<ResearchState['queries'] | null> => {
    progress('Lücken prüfen');
    const web = !!deps.web;
    const prompt = web ? webGapPrompt(state.question, subs, state.facts, state.docs, state.asked, limits.queries) : internalGapPrompt(state.question, subs, state.facts, limits.queries);
    const { reply } = await ask(prompt, 'research', false);
    if (!reply) return null;
    const list = (v: unknown) => (Array.isArray(v) ? v : []);
    state.openSubs = [...new Set(list(reply.offen).map((n) => Math.round(Number(n)) - 1))].filter((n) => n >= 0 && n < subs.length);
    for (const c of list(reply.widersprueche).map((x) => cleanText(x, 300))) if (c && !state.conflicts.includes(c) && state.conflicts.length < 8) state.conflicts.push(c);
    const terms = (v: unknown) =>
      [...new Set(list(v).map((q) => cleanText(q, 120).replace(/["„“]/g, '')))].filter((q) => q.length > 2).slice(0, limits.queries);
    const next = web
      ? { web: terms(reply.suchanfragen).filter((q) => !state.asked.includes(q)), internal: deps.internal.length ? state.openSubs.map((i) => subs[i]!) : [] }
      : { web: [], internal: terms(reply.suchbegriffe) };
    return next.web.length || next.internal.length ? next : null;
  };

  // ───────────── Ablauf ─────────────

  while (state.phase === 'suchen' && !stopping() && budget.research > 0) {
    if (state.round === 0) {
      state.round = 1;
      state.roundDone = false;
      state.queries = { web: state.plan.queries, internal: state.plan.internalQueries.length ? state.plan.internalQueries : [state.question] };
    }
    if (!state.roundDone) {
      const hits = await gather();
      const loaded = await load(hits);
      await extract(loaded);
      deps.signal.throwIfAborted();
      if (deps.finish.aborted) break;
      state.roundDone = true;
      await save();
    }
    // Eine Runde ohne neuen Fund bringt auch die nächste nicht weiter
    if (state.round >= limits.rounds || !roundFacts() || budget.research < 2) break;
    const next = await gap();
    if (!next) break;
    state.queries = next;
    state.round++;
    state.roundDone = false;
    await save();
  }
  deps.signal.throwIfAborted();
  const early = deps.finish.aborted ? 'Auf deinen Wunsch vorzeitig mit dem bisherigen Stand abgeschlossen.' : budget.research < 1 ? 'Die Suche endete an der Obergrenze für Modellaufrufe dieser Gründlichkeit.' : undefined;
  state.phase = 'bericht';
  await save();

  // ───────────── Bericht und Belegprüfung ─────────────

  const factById = new Map(state.facts.map((f) => [f.id, f]));
  const facts = selectFacts(state.facts, subs.length, limits.facts);
  const sourceNumber = new Map([...new Set(facts.map((f) => f.doc))].map((d, i) => [d, i + 1]));

  const write = async (rejected: string[]): Promise<Draft | null> => {
    progress('Bericht schreiben');
    const { reply } = await ask(reportPrompt(state, facts, sourceNumber, limits.points, rejected), 'report', false);
    if (!reply) return null;
    const draft = parseDraft(reply, facts, subs.length);
    return allClaims(draft).length ? draft : null;
  };

  const verify = async (draft: Draft): Promise<void> => {
    const open = allClaims(draft).filter((c) => !state.verdicts[claimKey(c)]);
    for (let i = 0; i < open.length; i += VERIFY_BATCH) {
      progress('Belege prüfen');
      const batch = open.slice(i, i + VERIFY_BATCH);
      const { reply, called } = await ask(verifyPrompt(batch, factById, state.docs), 'report', true);
      if (!called) return;
      if (!reply) continue;
      parseVerdicts(reply, batch.length).forEach((v, k) => {
        if (v) state.verdicts[claimKey(batch[k]!)] = checkNumbers(batch[k]!, v, factById);
      });
      await save();
    }
  };

  if (!state.draft) {
    state.draft = (facts.length ? await write([]) : null) ?? fallbackDraft(facts, subs.length);
    await save();
  }
  await verify(state.draft);
  const rejected = allClaims(state.draft).filter((c) => state.verdicts[claimKey(c)] === 'nicht belegt');
  // Fällt mehr als eine Kleinigkeit weg, wird einmal neu formuliert
  if (!state.rewritten && rejected.length > Math.max(1, Math.floor(allClaims(state.draft).length * 0.15)) && budget.left >= 2) {
    const again = await write(rejected.map((c) => c.text));
    state.rewritten = true;
    if (again) {
      state.draft = again;
      await save();
      await verify(again);
    }
  }
  const final = dropUnsupported(state.draft, state.verdicts);
  const info: ReportInfo = { today: deps.today, maxCalls: limits.calls, early, removed: allClaims(state.draft).length - allClaims(final).length };
  const checked = allClaims(state.draft).some((c) => state.verdicts[claimKey(c)]);
  if (!checked && allClaims(final).length) info.early = [info.early, 'Die Belege konnten nicht geprüft werden.'].filter(Boolean).join(' ');
  const report = renderReport(state, final, info, checked);
  const file = await deps.write(report, state);
  state.written = file || undefined;
  state.phase = 'fertig';
  await save();
  progress('Fertig');
  const sources = numberDocs(final, factById).size;
  return { report, file, chat: file ? renderSummary(state, final, info, checked, file) : `**Recherche fertig** (${sources} ${sources === 1 ? 'Quelle' : 'Quellen'})\n\n${report}` };
}
