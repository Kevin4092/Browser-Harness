/** Server-Werkzeuge: Websuche, Webabruf, OCR, Embeddings. */
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { EmbedResult, OcrResult, WebFetchResult, WebSearchResult } from '@bh/model-client';
import type { AppEnv, Ctx } from './context.js';
import { errorBody } from './context.js';
import { htmlToMarkdown } from './html-markdown.mjs';
import { convertHtml, MAX_HTML_CHARS } from './html-pool.js';
import { HttpError } from './netguard.js';
import { SearchGate, unresponsiveEngines } from './search-gate.js';

export { htmlToMarkdown };

function decode(buf: Buffer, contentType: string): string {
  const cs = /charset=["']?([\w-]+)/i.exec(contentType)?.[1] ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(buf.subarray(0, 2048).toString('latin1'))?.[1] ?? 'utf-8';
  try {
    return new TextDecoder(cs).decode(buf);
  } catch {
    return buf.toString('utf8');
  }
}

export function toolRoutes(ctx: Ctx): Hono<AppEnv> {
  const r = new Hono<AppEnv>();
  const cfg = ctx.config;
  const json = bodyLimit({ maxSize: cfg.limits.jsonBodyBytes, onError: (c) => c.json(errorBody('Die Anfrage ist zu groß.'), 413) });
  const files = bodyLimit({ maxSize: cfg.limits.fileBodyBytes, onError: (c) => c.json(errorBody('Die Datei ist zu groß.'), 413) });

  const count = (tool: string, ok: boolean) => ctx.metrics.inc('bh_server_tool_calls_total', 'Aufrufe der Server-Werkzeuge', { tool, ok: String(ok) });
  const readBody = async (c: any): Promise<Record<string, any> | null> => {
    try {
      const b = await c.req.json();
      return b && typeof b === 'object' ? b : null;
    } catch {
      return null;
    }
  };
  const fail = (c: any, e: unknown, tool: string) => {
    count(tool, false);
    if (e instanceof HttpError) return c.json(errorBody(e.message), e.status);
    if ((e as Error)?.name === 'AbortError') return c.json(errorBody('Abgebrochen'), 499);
    console.error(`Werkzeug ${tool} fehlgeschlagen:`, (e as Error)?.message);
    return c.json(errorBody('Das Werkzeug ist fehlgeschlagen.'), 502);
  };

  // ------------------------------------------------------------------ Websuche
  const gate = new SearchGate<{ results: WebSearchResult[]; unresponsive?: string[] }>({ cacheMs: cfg.webSearch.cacheMinutes * 60_000, minIntervalMs: cfg.webSearch.minIntervalMs });
  r.post('/web-search', json, async (c) => {
    if (!cfg.searxngUrl) return c.json(errorBody('Die Websuche ist nicht eingerichtet (searxngUrl fehlt in der Konfiguration).'), 501);
    const b = await readBody(c);
    const query = typeof b?.query === 'string' ? b.query.trim() : '';
    if (!query) return c.json(errorBody('"query" fehlt.'), 400);
    const limit = Math.min(Math.max(Number(b?.limit) || 8, 1), 25);
    const background = c.req.header('x-bh-priority') === 'background';
    try {
      // Suchanfragen werden nicht protokolliert; der Zwischenspeicher liegt nur im Arbeitsspeicher
      const out = await gate.run(`${limit}\n${query.slice(0, 500)}`, background, c.req.raw.signal, async () => {
        const url = new URL(`${cfg.searxngUrl}/search`);
        url.searchParams.set('q', query.slice(0, 500));
        url.searchParams.set('format', 'json');
        url.searchParams.set('language', 'de');
        // Bei gestörten Suchdiensten rutschten im Test anstößige Treffer durch
        url.searchParams.set('safesearch', '1');
        const res = await ctx.fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
        if (!res.ok) throw new HttpError(502, `Die Suchmaschine antwortete mit Status ${res.status}.${res.status === 403 ? ' Ist das JSON-Format in SearXNG aktiviert?' : ''}`);
        const data: any = await res.json();
        const results: WebSearchResult[] = (Array.isArray(data.results) ? data.results : [])
          .slice(0, limit)
          .map((x: any) => ({ title: String(x.title ?? ''), url: String(x.url ?? ''), snippet: String(x.content ?? '').slice(0, 500) }));
        const unresponsive = unresponsiveEngines(data.unresponsive_engines);
        // Leere Ergebnisse (Sperre, Ausfall) nicht festhalten
        return { value: { results, ...(unresponsive.length ? { unresponsive } : {}) }, cache: results.length > 0 };
      }, c.get('user')?.id);
      count('web-search', true);
      return c.json(out);
    } catch (e) {
      return fail(c, e, 'web-search');
    }
  });

  // ------------------------------------------------------------------ Webabruf
  r.post('/web-fetch', json, async (c) => {
    const b = await readBody(c);
    const url = typeof b?.url === 'string' ? b.url.trim() : '';
    if (!url) return c.json(errorBody('"url" fehlt.'), 400);
    const maxChars = Math.min(Math.max(Number(b?.maxChars) || 50_000, 1000), 200_000);
    try {
      const page = await ctx.fetchPage(url, { ...cfg.webFetch, signal: AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(cfg.webFetch.timeoutMs * 2)]) });
      const type = page.contentType.split(';')[0]!.trim().toLowerCase();
      let title = '';
      let markdown: string;
      let cut = false;
      // PDFs liest die App selbst aus, das Gateway reicht sie nur durch
      if (type === 'application/pdf' || (/^(application\/octet-stream|)$/.test(type) && page.body.subarray(0, 5).toString('latin1') === '%PDF-')) {
        if (page.truncated) throw new HttpError(413, 'Das PDF ist zu groß zum Abrufen.');
        const pdf: WebFetchResult = { url: page.url, title: '', markdown: '', contentType: 'application/pdf', truncated: false, data: page.body.toString('base64') };
        count('web-fetch', true);
        return c.json(pdf);
      }
      if (type === 'text/html' || type === 'application/xhtml+xml' || type === '') {
        const html = decode(page.body, page.contentType);
        cut = html.length > MAX_HTML_CHARS;
        ({ title, markdown } = await convertHtml(html, page.url, { signal: c.req.raw.signal }));
      } else if (type.startsWith('text/') || type === 'application/json' || type.endsWith('+json') || type.endsWith('xml')) {
        markdown = decode(page.body, page.contentType);
        if (type === 'application/json') {
          try {
            markdown = '```json\n' + JSON.stringify(JSON.parse(markdown), null, 2) + '\n```';
          } catch {
            /* roh lassen */
          }
        }
      } else {
        throw new HttpError(415, `Der Inhaltstyp ${type} kann nicht als Text gelesen werden.`);
      }
      const truncated = page.truncated || cut || markdown.length > maxChars;
      const out: WebFetchResult = { url: page.url, title, markdown: markdown.slice(0, maxChars), contentType: type, truncated };
      count('web-fetch', true);
      return c.json(out);
    } catch (e) {
      return fail(c, e, 'web-fetch');
    }
  });

  // ------------------------------------------------------------------ OCR
  r.post('/ocr', files, async (c) => {
    const ocr = cfg.ocr;
    if (!ocr) return c.json(errorBody('OCR ist nicht eingerichtet (ocr fehlt in der Konfiguration).'), 501);
    const b = await readBody(c);
    const data = typeof b?.data === 'string' ? b.data : '';
    const mimeType = typeof b?.mimeType === 'string' ? b.mimeType : '';
    if (!data || !/^[A-Za-z0-9+/=\s]+$/.test(data)) return c.json(errorBody('"data" muss ein base64-Bild sein.'), 400);
    if (!/^image\/(png|jpe?g|webp|gif|bmp|tiff?)$/i.test(mimeType)) {
      return c.json(errorBody('Bitte ein Bild senden (PNG, JPEG, WebP). PDF-Seiten bitte vorher als Bild rendern.'), 415);
    }
    try {
      let result: OcrResult;
      if (ocr.adapter === 'openai-vision') {
        const res = await ctx.fetch(`${ocr.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(ocr.apiKey ? { Authorization: `Bearer ${ocr.apiKey}` } : {}), ...ocr.headers },
          body: JSON.stringify({
            model: ocr.model,
            temperature: 0,
            max_tokens: 4096,
            messages: [
              {
                role: 'user',
                content: [
                  { type: 'text', text: ocr.prompt },
                  { type: 'image_url', image_url: { url: `data:${mimeType};base64,${data.replace(/\s/g, '')}` } },
                ],
              },
            ],
          }),
          signal: AbortSignal.timeout(120_000),
        });
        if (!res.ok) throw new HttpError(502, `OCR-Modell antwortete mit Status ${res.status}.`);
        const j: any = await res.json();
        const text = String(j.choices?.[0]?.message?.content ?? '').trim();
        result = { text, pages: [{ page: 1, text }] };
      } else {
        const res = await ctx.fetch(ocr.url!, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(ocr.apiKey ? { Authorization: `Bearer ${ocr.apiKey}` } : {}), ...ocr.headers },
          body: JSON.stringify({ data, mimeType }),
          signal: AbortSignal.timeout(120_000),
        });
        if (!res.ok) throw new HttpError(502, `OCR-Dienst antwortete mit Status ${res.status}.`);
        const j: any = await res.json();
        const pages: { page: number; text: string }[] = Array.isArray(j.pages)
          ? j.pages.map((p: any, i: number) => ({ page: Number(p.page ?? i + 1), text: String(p.text ?? '') }))
          : [{ page: 1, text: String(j.text ?? '') }];
        result = { text: typeof j.text === 'string' ? j.text : pages.map((p) => p.text).join('\n\n'), pages };
      }
      count('ocr', true);
      return c.json(result);
    } catch (e) {
      return fail(c, e, 'ocr');
    }
  });

  // ------------------------------------------------------------------ Embeddings
  r.post('/embed', bodyLimit({ maxSize: 8 * 1024 * 1024, onError: (c) => c.json(errorBody('Die Anfrage ist zu groß.'), 413) }), async (c) => {
    const emb = cfg.embedding;
    if (!emb) return c.json(errorBody('Embeddings sind nicht eingerichtet (embedding fehlt in der Konfiguration).'), 501);
    const b = await readBody(c);
    const input: unknown = b?.input;
    if (!Array.isArray(input) || !input.length || input.length > 256 || input.some((s) => typeof s !== 'string' || s.length > 32_000)) {
      return c.json(errorBody('"input" muss eine Liste von 1 bis 256 Texten (je höchstens 32.000 Zeichen) sein.'), 400);
    }
    try {
      const res = await ctx.fetch(`${emb.baseUrl}/embeddings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(emb.apiKey ? { Authorization: `Bearer ${emb.apiKey}` } : {}), ...emb.headers },
        body: JSON.stringify({ model: emb.model, input }),
        signal: AbortSignal.timeout(120_000),
      });
      if (!res.ok) throw new HttpError(502, `Embedding-Modell antwortete mit Status ${res.status}.`);
      const j: any = await res.json();
      const embeddings: number[][] = (j.data ?? []).sort((a: any, b: any) => a.index - b.index).map((d: any) => d.embedding);
      const out: EmbedResult = { embeddings, model: emb.model, dimensions: embeddings[0]?.length ?? 0 };
      count('embed', true);
      return c.json(out);
    } catch (e) {
      return fail(c, e, 'embed');
    }
  });

  return r;
}
