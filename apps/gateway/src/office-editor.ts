/**
 * Office-Editor (Euro-Office Document Server) neben dem Chat.
 *
 * Der Browser schickt ein Dokument, das Gateway hält es nur im Arbeitsspeicher bereit, bis der Editor es geholt hat,
 * und reicht gespeicherte Fassungen zurück. Auf der Platte des Gateways landet nichts, protokolliert werden keine Namen.
 * Der Editor kennt weder Anmeldung noch Ordner der Nutzer; alles zwischen ihm und dem Gateway ist mit dem gemeinsamen
 * Geheimnis signiert.
 */
import { randomUUID } from 'node:crypto';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { jwtVerify, SignJWT } from 'jose';
import type { AppEnv, Ctx } from './context.js';
import { errorBody } from './context.js';
import { PLUGIN_CONFIG, PLUGIN_GUID, PLUGIN_HTML, PLUGIN_JS } from './office-plugin.js';

const TYPES: Record<string, 'word' | 'cell' | 'slide'> = { docx: 'word', xlsx: 'cell', pptx: 'slide' };
const MAX_PER_USER = 6;
const SESSION_MS = 12 * 3600_000;
/** Der Editor holt die Datei sofort; bleibt das aus, wird sie nicht länger im Speicher gehalten */
const UNFETCHED_MS = 10 * 60_000;
const SAVE_TIMEOUT_MS = 30_000;
const PDF_TIMEOUT_MS = 90_000;
const MAX_PDF_PER_USER = 2;

interface Session {
  id: string;
  userId: string;
  ext: string;
  /** Kennung beim Editor */
  key: string;
  /** nur bis der Editor die Datei geholt hat */
  bytes?: Uint8Array;
  fetched?: boolean;
  created: number;
  waiting: Map<string, { resolve(b: Uint8Array | null): void; reject(e: Error): void }>;
}

export function officeEditorRoutes(ctx: Ctx): { api: Hono<AppEnv>; open: Hono<AppEnv> } {
  const cfg = ctx.config.officeEditor;
  const sessions = new Map<string, Session>();
  /** Dateien, die gerade in PDF umgewandelt werden; nur so lange im Speicher */
  const converting = new Map<string, { userId: string; bytes: Uint8Array }>();
  const heldBytes = () => {
    let n = 0;
    for (const s of sessions.values()) n += s.bytes?.length ?? 0;
    for (const x of converting.values()) n += x.bytes.length;
    return n;
  };
  const secret = new TextEncoder().encode(cfg?.secret ?? '');
  const sign = (payload: Record<string, unknown>) => new SignJWT(payload).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('12h').sign(secret);
  /** Signierte Anfrage des Editors; liefert den Inhalt oder null */
  const verified = async (c: Context<AppEnv>, token?: string): Promise<Record<string, any> | null> => {
    const t = token ?? c.req.header('authorization')?.replace(/^Bearer\s+/i, '');
    if (!cfg || !t) return null;
    try {
      const { payload } = await jwtVerify(t, secret, { algorithms: ['HS256'] });
      return (payload.payload as Record<string, any> | undefined) ?? payload;
    } catch {
      return null;
    }
  };
  /** Die Adresse nennt den Editor, wie ihn der Browser sieht; abgeholt wird immer auf dem internen Weg */
  const fetchResult = async (address: string, signal: AbortSignal): Promise<Uint8Array> => {
    const u = new URL(address);
    // Sonst könnte „x:@fremd/…“ den Rechnernamen austauschen
    if (!/^https?:$/.test(u.protocol)) throw new Error('Unerwartete Adresse der gespeicherten Fassung.');
    const base = new URL(cfg!.url).pathname.replace(/\/$/, '');
    const path = base && u.pathname.startsWith(`${base}/`) ? u.pathname.slice(base.length) : u.pathname;
    const res = await ctx.fetch(`${cfg!.internalUrl}${path}${u.search}`, { signal });
    if (!res.ok) throw new Error(`Gespeicherte Fassung nicht abrufbar (${res.status}).`);
    return new Uint8Array(await res.arrayBuffer());
  };
  const drop = (s: Session) => {
    sessions.delete(s.id);
    for (const w of s.waiting.values()) w.reject(new Error('Die Sitzung im Office-Editor ist beendet.'));
  };
  const sweep = () => {
    for (const s of sessions.values()) {
      const age = Date.now() - s.created;
      if (age > SESSION_MS || (s.bytes && !s.fetched && age > UNFETCHED_MS)) drop(s);
    }
  };
  // räumt auch ohne neue Anfrage auf
  if (cfg) setInterval(sweep, 60_000).unref();

  const api = new Hono<AppEnv>();
  api.use('*', async (c, next) => {
    if (!cfg) return c.json(errorBody('Der Office-Editor ist nicht eingerichtet.'), 404);
    await next();
  });
  const own = (c: Context<AppEnv>) => {
    const s = sessions.get(c.req.param('id') ?? '');
    return s && s.userId === c.get('user')!.id ? s : undefined;
  };

  api.post('/', bodyLimit({ maxSize: ctx.config.limits.fileBodyBytes, onError: (c) => c.json(errorBody('Die Datei ist zu groß für den Office-Editor.'), 413) }), async (c) => {
    sweep();
    const user = c.get('user')!;
    const name = (c.req.query('name') ?? '').split('/').pop()!.slice(0, 200);
    const ext = name.split('.').pop()!.toLowerCase();
    const documentType = TYPES[ext];
    if (!documentType) return c.json(errorBody('Der Office-Editor öffnet nur Word-, Excel- und PowerPoint-Dateien (docx, xlsx, pptx).'), 400);
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (!bytes.length) return c.json(errorBody('Die Datei ist leer.'), 400);
    const mine = [...sessions.values()].filter((s) => s.userId === user.id).sort((a, b) => a.created - b.created);
    while (mine.length >= MAX_PER_USER) drop(mine.shift()!);
    if (heldBytes() + bytes.length > ctx.config.limits.officeHeldBytes) {
      return c.json(errorBody('Gerade sind sehr viele Dokumente im Office-Editor geöffnet. Bitte versuch es in ein paar Minuten erneut.'), 503);
    }

    const id = randomUUID();
    const s: Session = { id, userId: user.id, ext, key: `bh-${id}`, bytes, created: Date.now(), waiting: new Map() };
    sessions.set(id, s);
    // Ursprung der Web-App: hinter dem Entwicklungsserver ein anderer als publicUrl; oben bereits gegen Host/CORS geprüft
    const origin = c.req.header('origin') ?? new URL(ctx.config.publicUrl).origin;
    const config = {
      documentType,
      type: 'desktop',
      width: '100%',
      height: '100%',
      document: {
        fileType: ext,
        key: s.key,
        title: name,
        url: `${cfg!.gatewayUrl}/office-editor/files/${id}`,
        permissions: { edit: true, download: true, print: true, comment: true, review: true, chat: false },
      },
      editorConfig: {
        mode: 'edit',
        lang: 'de',
        region: 'de-DE',
        callbackUrl: `${cfg!.gatewayUrl}/office-editor/callback/${id}`,
        user: { id: s.id, name: user.name },
        coEditing: { mode: 'fast', change: false },
        customization: {
          autosave: true,
          forcesave: false,
          compactHeader: true,
          compactToolbar: c.req.query('compact') === '1',
          hideRightMenu: true,
          feedback: false,
          help: false,
          // Seitenbreite einpassen: neben dem Chat ist wenig Platz
          zoom: -2,
          plugins: true,
          uiTheme: c.req.query('dark') === '1' ? 'theme-night' : 'theme-classic-light',
          features: { spellcheck: { mode: true }, featuresTips: false },
        },
        plugins: { autostart: [PLUGIN_GUID], pluginsData: [`${origin}/office-editor/plugin/config.json`] },
      },
    };
    return c.json({ id, script: `${cfg!.url}/web-apps/apps/api/documents/api.js`, config: { ...config, token: await sign(config) } });
  });

  // Datei in PDF umwandeln: der Editor holt sie wie beim Öffnen ab und nennt danach die Adresse des Ergebnisses
  api.post('/pdf', bodyLimit({ maxSize: ctx.config.limits.fileBodyBytes, onError: (c) => c.json(errorBody('Die Datei ist zu groß.'), 413) }), async (c) => {
    const user = c.get('user')!;
    const ext = (c.req.query('name') ?? '').split('.').pop()!.toLowerCase();
    if (!TYPES[ext]) return c.json(errorBody('Als PDF speichern geht nur mit Word-, Excel- und PowerPoint-Dateien (docx, xlsx, pptx).'), 400);
    if ([...converting.values()].filter((x) => x.userId === user.id).length >= MAX_PDF_PER_USER) return c.json(errorBody('Es werden schon zwei Dateien von dir umgewandelt. Bitte warte kurz.'), 429);
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (!bytes.length) return c.json(errorBody('Die Datei ist leer.'), 400);
    if (heldBytes() + bytes.length > ctx.config.limits.officeHeldBytes) return c.json(errorBody('Der Office-Editor ist gerade ausgelastet. Bitte versuch es in ein paar Minuten erneut.'), 503);
    const id = randomUUID();
    converting.set(id, { userId: user.id, bytes });
    const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(PDF_TIMEOUT_MS)]);
    try {
      const order = { async: false, filetype: ext, outputtype: 'pdf', key: `bh-pdf-${id}`, title: 'dokument.pdf', region: 'de-DE', url: `${cfg!.gatewayUrl}/office-editor/files/${id}` };
      const res = await ctx.fetch(`${cfg!.internalUrl}/converter?shardkey=${encodeURIComponent(order.key)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ ...order, token: await sign(order) }),
        signal,
      });
      const r = (await res.json()) as { fileUrl?: string; error?: number };
      if (!r.fileUrl) return c.json(errorBody(r.error === -5 ? 'Die Datei ist mit einem Kennwort geschützt.' : `Der Office-Editor konnte die Datei nicht umwandeln (Fehler ${r.error ?? res.status}).`), 502);
      return c.body((await fetchResult(r.fileUrl, signal)) as Uint8Array<ArrayBuffer>, 200, { 'Content-Type': 'application/pdf', 'Cache-Control': 'no-store' });
    } catch (e) {
      const late = e instanceof Error && e.name === 'TimeoutError';
      return c.json(errorBody(late ? 'Das Umwandeln hat zu lange gedauert.' : 'Der Office-Editor ist nicht erreichbar.'), 502);
    } finally {
      converting.delete(id);
    }
  });

  // Aktuellen Stand holen; 204 = seit dem letzten Mal nichts geändert
  api.post('/:id/save', async (c) => {
    const s = own(c);
    if (!s) return c.json(errorBody('Diese Sitzung im Office-Editor gibt es nicht mehr. Bitte die Datei neu öffnen.'), 404);
    const ref = randomUUID();
    const result = new Promise<Uint8Array | null>((resolve, reject) => {
      s.waiting.set(ref, { resolve, reject });
      setTimeout(() => reject(new Error('Der Office-Editor hat nicht rechtzeitig gespeichert.')), SAVE_TIMEOUT_MS).unref();
    });
    result.catch(() => undefined);
    try {
      const command = { c: 'forcesave', key: s.key, userdata: ref };
      const res = await ctx.fetch(`${cfg!.internalUrl}/command?shardkey=${encodeURIComponent(s.key)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...command, token: await sign(command) }),
        signal: AbortSignal.timeout(SAVE_TIMEOUT_MS),
      });
      const { error } = (await res.json()) as { error: number };
      // 4 = keine Änderungen, 1 = Dokument (noch) nicht zum Bearbeiten offen
      if (error === 4 || error === 1) return c.body(null, 204);
      if (error) return c.json(errorBody(`Der Office-Editor konnte nicht speichern (Fehler ${error}).`), 502);
      const bytes = await result;
      return bytes ? c.body(bytes as Uint8Array<ArrayBuffer>, 200, { 'Content-Type': 'application/octet-stream' }) : c.body(null, 204);
    } catch (e) {
      return c.json(errorBody(e instanceof Error && e.name !== 'TypeError' ? e.message : 'Der Office-Editor ist nicht erreichbar.'), 502);
    } finally {
      s.waiting.delete(ref);
    }
  });

  api.delete('/:id', (c) => {
    const s = own(c);
    if (s) drop(s);
    return c.body(null, 204);
  });

  // ---- vom Editor bzw. seinem Rahmen aufgerufen, ohne Anmeldung
  const open = new Hono<AppEnv>();
  open.get('/files/:id', async (c) => {
    const s = sessions.get(c.req.param('id'));
    const p = await verified(c);
    const order = converting.get(c.req.param('id'));
    if (order && p && String(p.url ?? '').endsWith(`/files/${c.req.param('id')}`)) {
      return c.body(order.bytes as Uint8Array<ArrayBuffer>, 200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' });
    }
    if (!s?.bytes || !p || !String(p.url ?? '').endsWith(`/files/${s.id}`)) return c.text('Nicht erlaubt', 403);
    const { bytes } = s;
    s.fetched = true;
    setTimeout(() => delete s.bytes, 60_000).unref();
    return c.body(bytes as Uint8Array<ArrayBuffer>, 200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' });
  });

  open.post('/callback/:id', bodyLimit({ maxSize: 1024 * 1024 }), async (c) => {
    const p = await verified(c);
    if (!p) return c.json({ error: 1, message: 'Signatur ungültig' }, 403);
    const s = sessions.get(c.req.param('id'));
    // Status 2 = fertig bearbeitet, 6 = Zwischenstand; 3 und 7 = Fehler beim Speichern
    if (s && p.key === s.key && typeof p.userdata === 'string') {
      const w = s.waiting.get(p.userdata);
      if (w && (p.status === 6 || p.status === 2) && typeof p.url === 'string') {
        try {
          w.resolve(await fetchResult(p.url, AbortSignal.timeout(SAVE_TIMEOUT_MS)));
        } catch (e) {
          w.reject(e instanceof Error ? e : new Error(String(e)));
        }
      } else if (w && (p.status === 7 || p.status === 3)) w.reject(new Error('Der Office-Editor konnte die Datei nicht speichern.'));
    }
    return c.json({ error: 0 });
  });

  const text = (body: string, type: string) => (c: Context<AppEnv>) => {
    if (!cfg) return c.notFound();
    return c.body(body, 200, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-cache', 'Access-Control-Allow-Origin': new URL(cfg.url).origin });
  };
  open.get('/plugin/config.json', text(JSON.stringify(PLUGIN_CONFIG), 'application/json'));
  open.get('/plugin/index.html', text(PLUGIN_HTML, 'text/html'));
  open.get('/plugin/plugin.js', text(PLUGIN_JS, 'text/javascript'));
  return { api, open };
}
