/**
 * Endpunkte des Browsers auf dem Server unter /api/browser. Anmeldung und Ursprungsprüfung kommen aus app.ts;
 * jede Sitzung gehört genau einem Nutzer. Protokolliert werden weder Adressen noch Inhalte oder Eingaben.
 */
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { stream } from 'hono/streaming';
import { type AppEnv, type Ctx, errorBody } from '../context.js';
import { act, check, collect, download, fill, open, read, upload, write } from './agent.js';
import { CdpError } from './cdp.js';
import { parseAct, parseCheck, parseCollect, parseDownload, parseFill, parseInputs, parseOpen, parseRead, parseTransferFiles, parseUpload, parseWrite } from './input.js';
import { BrowserError, clampViewport, ServerBrowser, type Session } from './session.js';

const NOT_FOUND = 'Diese Browser-Sitzung gibt es nicht mehr.';
const NO_BROWSER = 'Es ist kein Browser geöffnet. Öffne zuerst eine Seite mit BrowserOpen.';

export function serverBrowserRoutes(ctx: Ctx): { api: Hono<AppEnv>; browser: ServerBrowser | null } {
  const cfg = ctx.config.serverBrowser;
  const browser = cfg ? new ServerBrowser(cfg, { selfPorts: [ctx.config.port] }) : null;
  if (browser) ctx.metrics.gauge('bh_browser_sessions', 'Offene Browser-Sitzungen', () => browser.count);

  const api = new Hono<AppEnv>();
  api.use('*', async (c, next) => {
    if (!browser) return c.json(errorBody('Der Browser auf dem Server ist nicht eingerichtet.', 'not_found'), 404);
    await next();
  });
  const smallBody = bodyLimit({ maxSize: 1024 * 1024, onError: (c) => c.json(errorBody('Die Eingabe ist zu groß.'), 413) });
  const uploadBody = bodyLimit({ maxSize: 24 * 1024 * 1024, onError: (c) => c.json(errorBody('Die Dateien sind zusammen zu groß (höchstens 15 MB).'), 413) });
  api.use('*', async (c, next) => {
    if (c.req.path.endsWith('/upload')) return uploadBody(c, next);
    return smallBody(c, next);
  });
  api.onError((e, c) => {
    if (e instanceof BrowserError) return c.json(errorBody(e.message), e.status);
    if (e instanceof CdpError) return c.json(errorBody(e.message), 502);
    // Meldungen des Browsers können Adressen oder Inhalte enthalten, deshalb nur die Art
    console.error('Browser auf dem Server:', e.name);
    return c.json(errorBody('Im Browser auf dem Server ist ein Fehler aufgetreten.'), 502);
  });

  const json = async (c: Context<AppEnv>): Promise<unknown> => {
    try {
      return await c.req.json();
    } catch {
      throw new BrowserError('Ungültiges JSON.', 400);
    }
  };
  const own = (c: Context<AppEnv>): Session => {
    const s = browser!.get(c.req.param('id') ?? '', c.get('user')!.id);
    if (!s) throw new BrowserError(NOT_FOUND, 404);
    return s;
  };

  api.post('/session', async (c) => {
    const b = ((await json(c)) ?? {}) as Record<string, unknown>;
    const s = await browser!.open(c.get('user')!.id, clampViewport(b.width, b.height));
    s.touch();
    return c.json({ id: s.id });
  });

  /** Läuft schon eine Sitzung? Die Oberfläche startet nicht von selbst eine */
  api.get('/session', (c) => c.json({ id: browser!.ofUser(c.get('user')!.id)?.id ?? null }));

  api.delete('/session/:id', async (c) => {
    await browser!.end(own(c), 'closed', 'Die Browser-Sitzung wurde beendet.');
    return c.body(null, 204);
  });

  api.get('/session/:id/stream', (c) => {
    const s = own(c);
    return c.body(s.attachStream() as ReadableStream<Uint8Array<ArrayBuffer>>, 200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' });
  });

  api.post('/session/:id/input', async (c) => {
    const s = own(c);
    return c.json(await s.input(parseInputs(await json(c))));
  });

  api.get('/session/:id/download/:downloadId', (c) => {
    const s = own(c);
    const item = s.downloads.get(c.req.param('downloadId') ?? '');
    if (!item) throw new BrowserError('Diese Datei steht nicht mehr zum Herunterladen bereit.', 404);
    const encoded = encodeURIComponent(item.filename);
    return c.body(new Uint8Array(item.data), 200, {
      'Content-Type': item.mime,
      'Content-Disposition': `attachment; filename="${item.filename.replace(/"/g, '')}"; filename*=UTF-8''${encoded}`,
      'Cache-Control': 'no-store',
    });
  });

  api.post('/session/:id/upload', async (c) => {
    const s = own(c);
    const body = (await json(c)) as Record<string, unknown>;
    const files = parseTransferFiles(body?.files);
    return c.json(await s.fulfillFileChooser(files));
  });

  // ---- Werkzeuge des Agenten: immer die eigene Sitzung des Nutzers
  const agent = (path: string, needsSession: boolean, run: (s: Session, body: unknown) => Promise<unknown>) =>
    api.post(path, async (c) => {
      const body = await json(c);
      const user = c.get('user')!.id;
      const t0 = Date.now();
      let session = browser!.ofUser(user);
      if (!session && needsSession) session = await browser!.open(user);
      if (!session) return c.json({ content: NO_BROWSER, isError: true });
      const s = session;
      s.touch();
      try {
        const out = await s.inTurn(() => run(s, body));
        ctx.metrics.inc('bh_browser_agent_total', 'Aktionen des Agenten im Browser', { op: path.slice('/agent/'.length) });
        ctx.metrics.inc('bh_browser_agent_ms_total', 'Dauer dieser Aktionen', {}, Date.now() - t0);
        return c.json(out);
      } catch (e) {
        if (e instanceof BrowserError && e.status !== 400) return c.json({ content: e.message, isError: true });
        throw e;
      }
    });

  agent('/agent/open', true, (s, b) => open(browser!, s, parseOpen(b)));
  agent('/agent/read', false, (s, b) => read(s, parseRead(b)));
  agent('/agent/act', false, (s, b) => act(browser!, s, parseAct(b)));
  agent('/agent/write', false, (s, b) => write(s, parseWrite(b)));
  agent('/agent/fill', false, (s, b) => fill(browser!, s, parseFill(b)));
  agent('/agent/download', false, (s, b) => download(browser!, s, parseDownload(b)));
  agent('/agent/upload', false, (s, b) => upload(s, parseUpload(b)));
  // Hunderte Seiten dauern Minuten: Leerzeichen halten die Verbindung durch Proxys offen und stören JSON nicht
  api.post('/agent/collect', async (c) => {
    const req = parseCollect(await json(c));
    const s = browser!.ofUser(c.get('user')!.id);
    if (!s) return c.json({ content: NO_BROWSER, isError: true });
    const signal = c.req.raw.signal;
    c.header('Content-Type', 'application/json');
    c.header('X-Accel-Buffering', 'no');
    return stream(c, async (out) => {
      let gone = false;
      out.onAbort(() => void (gone = true));
      const beat = setInterval(() => {
        s.touch();
        void out.write(' ');
      }, 10_000);
      const abort = new AbortController();
      out.onAbort(() => abort.abort());
      try {
        const reply = await s.inTurn(() => collect(browser!, s, req, AbortSignal.any([signal, abort.signal])));
        ctx.metrics.inc('bh_browser_agent_total', 'Aktionen des Agenten im Browser', { op: 'collect' });
        if (!gone) await out.write(JSON.stringify(reply));
      } catch (e) {
        if (!(e instanceof BrowserError)) console.error('Tabelle im Browser:', e);
        if (!gone) await out.write(JSON.stringify({ content: e instanceof BrowserError ? e.message : 'Die Tabelle konnte nicht gelesen werden.', isError: true }));
      } finally {
        clearInterval(beat);
      }
    });
  });
  api.post('/agent/check', async (c) => {
    const req = parseCheck(await json(c));
    const user = c.get('user')!.id;
    const session = browser!.ofUser(user) ?? (req.kind === 'open' ? await browser!.open(user) : undefined);
    if (!session) return c.json({ page: '', element: '', error: NO_BROWSER });
    session.touch();
    return c.json(await session.inTurn(() => check(browser!, session, req)));
  });

  return { api, browser };
}
