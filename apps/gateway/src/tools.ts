/** Server-Werkzeuge: Websuche, Webabruf, OCR, Embeddings, Dokumentkonvertierung. */
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readability } from '@mozilla/readability';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { parseHTML } from 'linkedom';
import TurndownService from 'turndown';
import type { ConvertResult, EmbedResult, OcrResult, WebFetchResult, WebSearchResult } from '@bh/model-client';
import type { AppEnv, Ctx } from './context.js';
import { errorBody } from './context.js';
import { HttpError } from './netguard.js';
import { SearchGate, unresponsiveEngines } from './search-gate.js';

const turndown = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-', emDelimiter: '*' });
const DROP = new Set(['script', 'style', 'noscript', 'iframe', 'svg', 'form']);
turndown.remove((node) => DROP.has(node.nodeName.toLowerCase()));

/** HTML → lesbarer Text (Readability) → Markdown. */
export function htmlToMarkdown(htmlIn: string, pageUrl: string): { title: string; markdown: string } {
  const html = /<(html|body)[\s>]/i.test(htmlIn) ? htmlIn : `<html><body>${htmlIn}</body></html>`;
  const absolutize = (doc: Document) => {
    for (const a of Array.from(doc.querySelectorAll('a[href]'))) {
      try {
        a.setAttribute('href', new URL(a.getAttribute('href')!, pageUrl).toString());
      } catch {
        /* unverändert lassen */
      }
    }
  };
  const { document } = parseHTML(html);
  const title = (document.querySelector('title')?.textContent ?? '').trim();
  let content = '';
  let articleTitle = '';
  try {
    absolutize(document as unknown as Document);
    const article = new Readability(document as unknown as Document, { charThreshold: 200 }).parse();
    if (article?.content && (article.textContent ?? '').trim().length > 200) {
      content = article.content;
      articleTitle = article.title ?? '';
    }
  } catch {
    /* Fallback unten */
  }
  if (!content) {
    const { document: d2 } = parseHTML(html);
    for (const el of Array.from(d2.querySelectorAll('script,style,nav,footer,header,aside,noscript'))) el.remove();
    absolutize(d2 as unknown as Document);
    content = d2.body?.innerHTML ?? html;
  }
  const markdown = turndown.turndown(content).replace(/\n{3,}/g, '\n\n').trim();
  return { title: (articleTitle || title).trim(), markdown };
}

function decode(buf: Buffer, contentType: string): string {
  const cs = /charset=["']?([\w-]+)/i.exec(contentType)?.[1] ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(buf.subarray(0, 2048).toString('latin1'))?.[1] ?? 'utf-8';
  try {
    return new TextDecoder(cs).decode(buf);
  } catch {
    return buf.toString('utf8');
  }
}

let libreOfficeChecked: Promise<boolean> | undefined;
export function detectLibreOffice(bin: string): Promise<boolean> {
  libreOfficeChecked ??= new Promise((resolve) => {
    execFile(bin, ['--version'], { timeout: 15_000 }, (err) => resolve(!err));
  });
  return libreOfficeChecked;
}

const CONVERT_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odp: 'application/vnd.oasis.opendocument.presentation',
  txt: 'text/plain',
  html: 'text/html',
  csv: 'text/csv',
  rtf: 'application/rtf',
};

let convertRunning = 0;
const CONVERT_MAX = 2;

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
      });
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
      if (type === 'text/html' || type === 'application/xhtml+xml' || type === '') {
        ({ title, markdown } = htmlToMarkdown(decode(page.body, page.contentType), page.url));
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
      const truncated = page.truncated || markdown.length > maxChars;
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

  // ------------------------------------------------------------------ Konvertierung
  r.post('/convert', files, async (c) => {
    if (!(await detectLibreOffice(cfg.libreOfficePath))) {
      return c.json(errorBody('Die Konvertierung ist nicht verfügbar (LibreOffice wurde nicht gefunden).'), 501);
    }
    const b = await readBody(c);
    const data = typeof b?.data === 'string' ? b.data : '';
    const to = typeof b?.to === 'string' ? b.to.toLowerCase().replace(/^\./, '') : '';
    const filename = typeof b?.filename === 'string' ? path.basename(b.filename) : '';
    if (!data || !filename) return c.json(errorBody('"data" und "filename" sind nötig.'), 400);
    if (!CONVERT_TYPES[to]) return c.json(errorBody(`Zielformat "${to}" wird nicht unterstützt (${Object.keys(CONVERT_TYPES).join(', ')}).`), 400);
    if (convertRunning >= CONVERT_MAX) return c.json(errorBody('Es laufen bereits mehrere Konvertierungen. Bitte gleich erneut versuchen.'), 429, { 'Retry-After': '5' });
    convertRunning++;
    let dir = '';
    try {
      dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bh-convert-'));
      const base = filename.replace(/[^\p{L}\p{N}._ -]/gu, '_').replace(/^\.+/, '') || 'datei';
      const inFile = path.join(dir, 'in', base);
      await fs.mkdir(path.dirname(inFile));
      await fs.writeFile(inFile, Buffer.from(data, 'base64'));
      const outDir = path.join(dir, 'out');
      await fs.mkdir(outDir);
      await new Promise<void>((resolve, reject) => {
        execFile(
          cfg.libreOfficePath,
          ['--headless', '--norestore', '--nolockcheck', `-env:UserInstallation=file://${path.join(dir, 'profile')}`, '--convert-to', to, '--outdir', outDir, inFile],
          { timeout: 90_000, killSignal: 'SIGKILL', env: { ...process.env, HOME: dir } },
          (err) => (err ? reject(new HttpError(502, (err as any).killed ? 'Zeitüberschreitung bei der Konvertierung.' : 'Die Konvertierung ist fehlgeschlagen.')) : resolve()),
        );
      });
      const out = (await fs.readdir(outDir)).find((f) => f.toLowerCase().endsWith('.' + to));
      if (!out) throw new HttpError(502, 'Die Konvertierung hat keine Datei erzeugt.');
      const result: ConvertResult = { data: (await fs.readFile(path.join(outDir, out))).toString('base64'), filename: out, mimeType: CONVERT_TYPES[to]! };
      count('convert', true);
      return c.json(result);
    } catch (e) {
      return fail(c, e, 'convert');
    } finally {
      convertRunning--;
      if (dir) fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  return r;
}
