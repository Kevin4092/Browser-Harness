/**
 * Zugang zu den Quellen. Jeder Zugriff läuft durch dieselben Berechtigungen wie das entsprechende Werkzeug
 * (ctx.gate); geladen wird aus dem Web nur, was die Suche geliefert oder der Nutzer selbst genannt hat.
 */
import type { ResearchSourceKind, ToolContext } from '@bh/agent-core';
import { basename, DEFAULT_IGNORE, dirname, extname } from '@bh/fs';
import { DOCUMENT_KINDS, detectKind, loadDocument, TEXT_EXTENSIONS } from '../util.js';
import { fetchPage } from '../web.js';
import { hasFolder } from './store.js';
import { excerpt, normalizeUrl, type Rankable, scorer, siteOf, urlKey } from './sources.js';
import type { DocKind } from './types.js';

export interface Loaded {
  text: string;
  title?: string;
  /** Adresse nach Weiterleitungen */
  ref?: string;
}

export interface Candidate extends Rankable {
  kind: DocKind;
  ref: string;
  load(signal: AbortSignal): Promise<Loaded>;
}

/** Quelle wird nicht geladen; die Meldung steht im Bericht */
export class SkipSource extends Error {}

export interface WebAccess {
  /** approved = diese Anfrage hat der Nutzer im Plan gesehen und bestätigt */
  search(query: string, approved: boolean, signal: AbortSignal): Promise<{ hits: Candidate[]; down: string[] }>;
  /** Vom Nutzer selbst genannte Adresse */
  named(url: string): Candidate | null;
}

export interface InternalSource {
  kind: Exclude<ResearchSourceKind, 'web'>;
  find(queries: string[], topics: string[], signal: AbortSignal): Promise<Candidate[]>;
}

const MAX_PAGE_CHARS = 60_000;

export function webAccess(ctx: ToolContext): WebAccess {
  const gw = ctx.services.gateway!;
  const allowed = async (url: string, signal: AbortSignal) => {
    const check = await ctx.gate?.('WebFetch', { url }, signal);
    if (check && check.action !== 'allow') throw new SkipSource(check.action === 'deny' ? 'durch eine Regel gesperrt' : 'braucht laut Regel eine Rückfrage');
  };
  const candidate = (url: string, title: string, snippet: string, rank: number): Candidate => ({
    kind: 'web',
    key: urlKey(url)!,
    ref: url,
    title,
    snippet,
    site: siteOf(url),
    rank,
    async load(signal) {
      await allowed(url, signal);
      const page = await fetchPage(ctx, url, MAX_PAGE_CHARS, signal);
      const final = normalizeUrl(page.url) ?? url;
      // Nach einer Weiterleitung gelten die Regeln auch für das Ziel
      if (siteOf(final) !== siteOf(url)) await allowed(final, signal);
      return { text: page.markdown, title: page.title || title, ref: final };
    },
  });
  return {
    async search(query, approved, signal) {
      const check = await ctx.gate?.('WebSearch', { query }, signal);
      if (check?.action === 'deny' || (check?.action === 'ask' && !approved)) throw new SkipSource(check.action === 'deny' ? (check.reason ?? 'Websuche gesperrt') : 'Websuche braucht laut Regel eine Rückfrage');
      const { results, unresponsive } = await gw.webSearch(query, 10, signal, { background: true });
      ctx.urls?.add(results.map((r) => r.url));
      const hits = results.flatMap((r, i) => {
        const url = normalizeUrl(r.url);
        return url ? [candidate(url, r.title, r.snippet, (10 - i) / 10)] : [];
      });
      return { hits, down: unresponsive ?? [] };
    },
    named(url) {
      const n = normalizeUrl(url);
      return n ? { ...candidate(n, n, '', 0), pinned: true } : null;
    },
  };
}

const MAX_FILES = 400;
const MAX_FILE_BYTES = 8 * 1024 * 1024;

function fileSource(ctx: ToolContext): InternalSource {
  return {
    kind: 'dateien',
    async find(queries, topics, signal) {
      const c = { ...ctx, signal };
      const paths: string[] = [];
      // eigene Berichte und Zwischenstände sind keine Quellen
      for await (const f of ctx.fs.walk('', { limit: 5000, ignoreNames: [...DEFAULT_IGNORE, '.harness', '.papierkorb', 'Recherchen'] })) {
        signal.throwIfAborted();
        if (f.kind !== 'file' || f.size > MAX_FILE_BYTES || basename(f.path).startsWith('~$')) continue;
        const kind = detectKind(c, f.path);
        if (kind === 'text' || DOCUMENT_KINDS.has(kind) || TEXT_EXTENSIONS.has(extname(f.path))) paths.push(f.path);
        if (paths.length >= MAX_FILES) break;
      }
      const texts: { path: string; text: string }[] = [];
      let next = 0;
      const worker = async () => {
        while (next < paths.length) {
          signal.throwIfAborted();
          const path = paths[next++]!;
          const check = await ctx.gate?.('Read', { path }, signal);
          if (check && check.action !== 'allow') continue;
          try {
            const text = ctx.services.documents ? (await loadDocument(c, path, { maxChars: 200_000 })).text : await ctx.fs.readText(path);
            if (text.trim()) texts.push({ path, text });
          } catch {
            /* unlesbare Datei */
          }
        }
      };
      await Promise.all(Array.from({ length: 4 }, worker));
      const all = [...queries, ...topics];
      const score = scorer(all, texts.map((t) => t.text.slice(0, 50_000)));
      return texts
        .map((t) => ({ ...t, s: score(`${t.path} ${t.text.slice(0, 50_000)}`) }))
        .filter((t) => t.s > 0.3)
        .sort((a, b) => b.s - a.s)
        .slice(0, 30)
        .map((t) => ({ kind: 'datei' as const, key: `datei:${t.path}`, ref: t.path, title: basename(t.path), snippet: excerpt(t.text, all, 800), site: `${dirname(t.path)}/`, rank: t.s, load: async () => ({ text: t.text }) }));
    },
  };
}

function knowledgeSource(ctx: ToolContext): InternalSource {
  const gw = ctx.services.gateway!;
  return {
    kind: 'wissen',
    async find(queries, _topics, signal) {
      const out: Candidate[] = [];
      for (const query of queries) {
        const check = await ctx.gate?.('KnowledgeSearch', { query }, signal);
        if (check && check.action !== 'allow') continue;
        const { results } = await gw.searchKnowledge(query, { limit: 6 }, signal);
        for (const r of results) {
          out.push({
            kind: 'wissen',
            key: `wissen:${r.baseId}/${r.entryId}`,
            ref: `${r.baseId}/${r.entryId}`,
            title: `${r.title} (${r.baseName})`,
            snippet: r.snippet,
            rank: 1,
            async load(s) {
              const allowed = await ctx.gate?.('KnowledgeRead', { base: r.baseId, entry: r.entryId }, s);
              if (allowed && allowed.action !== 'allow') throw new SkipSource('durch eine Regel gesperrt');
              const e = await gw.knowledgeEntry(r.baseId, r.entryId);
              return { text: e.content };
            },
          });
        }
      }
      return out;
    },
  };
}

/** Inhalt aus der Antwort von BrowserRead: Adresse, Titel und der Block mit dem Seitentext */
export function parseBrowserReply(content: string): { url: string; title: string; text: string } | null {
  const page = /^Gelesen: Tab \w+: „(.*)“ (\S+)$/m.exec(content);
  const text = /<webseite>\n([\s\S]*)\n<\/webseite>/.exec(content)?.[1];
  return page && text ? { title: page[1]!, url: page[2]!, text } : null;
}

/** Nur schon offene und freigegebene Tabs: lesen, nichts öffnen und nichts bedienen */
function browserSource(ctx: ToolContext): InternalSource {
  return {
    kind: 'browser',
    async find(_queries, _topics, signal) {
      const check = await ctx.gate?.('BrowserRead', {}, signal);
      if (check && check.action !== 'allow') return [];
      const browser = ctx.services.browser!;
      const first = await browser.read({ what: 'text' }, signal);
      const tabs = [...first.content.matchAll(/^(t\d+)(\*?) „/gm)].filter((m) => !m[2]).map((m) => m[1]!);
      const replies = [first];
      for (const tab of tabs.slice(0, 4)) replies.push(await browser.read({ tab, what: 'text' }, signal).catch(() => ({ content: '', isError: true })));
      return replies.flatMap((r) => {
        const page = r.isError ? null : parseBrowserReply(r.content);
        const url = page && normalizeUrl(page.url);
        return page && url ? [{ kind: 'browser' as const, key: `browser:${urlKey(url)}`, ref: url, title: page.title || url, snippet: page.text.slice(0, 800), pinned: true, load: async () => ({ text: page.text }) }] : [];
      });
    },
  };
}

/** Welche Quellen hier überhaupt nutzbar sind (Dienste, Berechtigungen, freigegebener Ordner) */
export async function availableSources(ctx: ToolContext): Promise<ResearchSourceKind[]> {
  const usable = async (tool: string, input: Record<string, unknown>) => (await ctx.gate?.(tool, input))?.action !== 'deny';
  const out: ResearchSourceKind[] = [];
  if (ctx.services.gateway && (await usable('WebSearch', { query: 'x' })) && (await usable('WebFetch', { url: 'https://beispiel.invalid/' }))) out.push('web');
  if (hasFolder(ctx) && (await ctx.fs.list('').catch(() => [])).length) out.push('dateien');
  if (ctx.services.gateway && (await usable('KnowledgeSearch', { query: 'x' }))) {
    const bases = await ctx.services.gateway.knowledgeBases?.().catch(() => null);
    if (bases?.bases.length) out.push('wissen');
  }
  if (ctx.services.browser && (await usable('BrowserRead', {}))) {
    const r = await ctx.services.browser.read({ what: 'text' }, ctx.signal).catch(() => null);
    if (r && !r.isError && parseBrowserReply(r.content)) out.push('browser');
  }
  return out;
}

export function internalSources(ctx: ToolContext, kinds: ResearchSourceKind[]): InternalSource[] {
  const make = { dateien: fileSource, wissen: knowledgeSource, browser: browserSource };
  return kinds.filter((k): k is InternalSource['kind'] => k !== 'web').map((k) => make[k](ctx));
}
