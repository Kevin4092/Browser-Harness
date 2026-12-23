/**
 * Bilder, Spracheingabe und Sprachausgabe über OpenAI-kompatible Dienste.
 * Ohne eigenen Server (nur Testmodell, kein Upstream) gibt es Attrappen mit Header X-BH-Test: 1.
 * Weder Prompts noch Audio werden protokolliert oder gespeichert.
 */
import zlib from 'node:zlib';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { ImageResult } from '@bh/model-client';
import type { ResolvedConfig } from './config.js';
import type { AppEnv, Ctx } from './context.js';
import { errorBody } from './context.js';
import { recordUsage, tokensUsedToday } from './db.js';
import { HttpError } from './netguard.js';

/** Attrappen nur im reinen Testbetrieb: Testmodell aktiv und kein echter Modell-Upstream. */
export const useDummies = (cfg: ResolvedConfig): boolean => cfg.testModel.enabled && cfg.models.every((m) => m.isTest);
export const imagesAvailable = (cfg: ResolvedConfig) => !!cfg.images || useDummies(cfg);
export const sttAvailable = (cfg: ResolvedConfig) => !!cfg.stt || useDummies(cfg);
export const ttsAvailable = (cfg: ResolvedConfig) => !!cfg.tts || useDummies(cfg);

// ------------------------------------------------------------ Attrappen

function crc(buf: Buffer): number {
  return zlib.crc32(buf) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc(body));
  return Buffer.concat([len, body, c]);
}

let pngCache: Buffer | undefined;
/** 256×256-PNG: Königsblau (#2A3FD6) mit hellen Diagonalstreifen, selbst kodiert (zlib). */
export function dummyPng(): Buffer {
  if (pngCache) return pngCache;
  const w = 256;
  const h = 256;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (w * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < w; x++) {
      const stripe = ((x + y) >> 4) % 4 === 0;
      const [r, g, b] = stripe ? [0x6b, 0x7d, 0xf0] : [0x2a, 0x3f, 0xd6];
      raw[row + 1 + x * 3] = r;
      raw[row + 2 + x * 3] = g;
      raw[row + 3 + x * 3] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // Bittiefe
  ihdr[9] = 2; // RGB
  pngCache = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  return pngCache;
}

/** Kurze stille WAV-Datei (0,4 s, 16 kHz, mono, 16 Bit). */
export function dummyWav(): Buffer {
  const rate = 16000;
  const samples = Math.round(rate * 0.4);
  const data = Buffer.alloc(samples * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

function sniffImage(b: Buffer): string {
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return 'image/png';
}

const EXT: Record<string, string> = { 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/mp4': 'm4a', 'audio/m4a': 'm4a', 'audio/flac': 'flac', 'video/webm': 'webm' };

export function mediaRoutes(ctx: Ctx): Hono<AppEnv> {
  const r = new Hono<AppEnv>();
  const cfg = ctx.config;
  const dummy = useDummies(cfg);
  const files = bodyLimit({ maxSize: cfg.limits.fileBodyBytes, onError: (c) => c.json(errorBody('Die Datei ist zu groß.'), 413) });
  const json = bodyLimit({ maxSize: cfg.limits.jsonBodyBytes, onError: (c) => c.json(errorBody('Die Anfrage ist zu groß.'), 413) });
  const count = (tool: string, ok: boolean) => ctx.metrics.inc('bh_server_tool_calls_total', 'Aufrufe der Server-Werkzeuge', { tool, ok: String(ok) });
  const body = async (c: any) => {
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
    if ((e as Error)?.name === 'TimeoutError' || (e as Error)?.name === 'AbortError') return c.json(errorBody('Zeitüberschreitung beim Dienst.'), 504);
    console.error(`Werkzeug ${tool} fehlgeschlagen:`, (e as Error)?.message);
    return c.json(errorBody('Der Dienst ist nicht erreichbar oder fehlgeschlagen.'), 502);
  };
  const auth = (extra: Record<string, string> = {}, key?: string) => ({ ...(key ? { Authorization: `Bearer ${key}` } : {}), ...extra });

  // ------------------------------------------------------------ Bild
  r.post('/image', json, async (c) => {
    const user = c.get('user')!;
    const svc = cfg.images;
    if (!svc && !dummy) return c.json(errorBody('Die Bildgenerierung ist nicht eingerichtet (images fehlt in der Konfiguration).'), 501);
    const b = await body(c);
    const prompt = typeof b?.prompt === 'string' ? b.prompt.trim() : '';
    if (!prompt || prompt.length > 4000) return c.json(errorBody('"prompt" fehlt oder ist zu lang (höchstens 4000 Zeichen).'), 400);
    // Vom Client höchstens 2048×2048: größere Bilder legen den Bilddienst lahm
    const wanted = typeof b?.size === 'string' ? /^(\d{3,4})x(\d{3,4})$/.exec(b.size) : null;
    const size = wanted ? `${Math.min(Number(wanted[1]), 2048)}x${Math.min(Number(wanted[2]), 2048)}` : (svc?.size ?? '256x256');
    const limit = cfg.quotas.tokensPerDayPerUser;
    if (limit > 0 && !user.roles.includes('service') && (await tokensUsedToday(ctx.db, user.id)) >= limit) {
      return c.json(errorBody('Das Tageskontingent ist aufgebraucht.', 'quota_exceeded', 'quota_exceeded'), 403);
    }
    try {
      let out: ImageResult;
      if (!svc) {
        out = { data: dummyPng().toString('base64'), mimeType: 'image/png', revisedPrompt: `(Testbild) ${prompt}` };
        c.header('X-BH-Test', '1');
      } else {
        const res = await ctx.fetch(`${svc.baseUrl}/images/generations`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...auth(svc.headers, svc.apiKey) },
          body: JSON.stringify({ model: svc.model, prompt, n: 1, size, response_format: 'b64_json' }),
          signal: AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(180_000)]),
        });
        if (!res.ok) throw new HttpError(502, `Der Bilddienst antwortete mit Status ${res.status}.`);
        const j: any = await res.json();
        const item = j.data?.[0];
        if (typeof item?.b64_json !== 'string') throw new HttpError(502, 'Der Bilddienst lieferte kein Bild (response_format b64_json wird nicht unterstützt).');
        out = { data: item.b64_json, mimeType: sniffImage(Buffer.from(item.b64_json.slice(0, 64), 'base64')), ...(typeof item.revised_prompt === 'string' ? { revisedPrompt: item.revised_prompt } : {}) };
        // Pauschal als Verbrauch zählen, damit das Tageskontingent auch für Bilder gilt
        await recordUsage(ctx.db, { userId: user.id, department: user.department ?? '', model: 'bild', promptTokens: svc.tokenCost, completionTokens: 0 });
      }
      count('image', true);
      return c.json(out);
    } catch (e) {
      return fail(c, e, 'image');
    }
  });

  // ------------------------------------------------------------ Spracheingabe
  r.post('/transcribe', files, async (c) => {
    const svc = cfg.stt;
    if (!svc && !dummy) return c.json(errorBody('Die Spracheingabe ist nicht eingerichtet (stt fehlt in der Konfiguration).'), 501);
    const b = await body(c);
    const mimeType = typeof b?.mimeType === 'string' ? b.mimeType.split(';')[0]!.trim().toLowerCase() : '';
    const data = typeof b?.data === 'string' ? b.data : '';
    const language = typeof b?.language === 'string' && /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(b.language) ? b.language : 'de';
    if (!data || !/^[A-Za-z0-9+/=\s]+$/.test(data)) return c.json(errorBody('"data" muss base64-Audio sein.'), 400);
    if (!mimeType.startsWith('audio/') && mimeType !== 'video/webm') return c.json(errorBody('"mimeType" muss ein Audioformat sein.'), 415);
    const bytes = Buffer.from(data, 'base64');
    if (bytes.length > 25 * 1024 * 1024) return c.json(errorBody('Die Aufnahme ist zu groß (höchstens 25 MB).'), 413);
    try {
      let text: string;
      if (!svc) {
        text = '(Testtranskript) Bitte liste die Dateien.';
        c.header('X-BH-Test', '1');
      } else {
        const form = new FormData();
        form.append('file', new Blob([bytes], { type: mimeType }), `aufnahme.${EXT[mimeType] ?? 'webm'}`);
        form.append('model', svc.model);
        form.append('language', language);
        form.append('response_format', 'json');
        const res = await ctx.fetch(`${svc.baseUrl}/audio/transcriptions`, {
          method: 'POST',
          headers: auth(svc.headers, svc.apiKey),
          body: form,
          signal: AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(180_000)]),
        });
        if (!res.ok) throw new HttpError(502, `Der Spracherkennungsdienst antwortete mit Status ${res.status}.`);
        const j: any = await res.json();
        text = String(j.text ?? '').trim();
      }
      count('transcribe', true);
      return c.json({ text });
    } catch (e) {
      return fail(c, e, 'transcribe');
    }
  });

  // ------------------------------------------------------------ Sprachausgabe
  r.post('/speech', json, async (c) => {
    const svc = cfg.tts;
    if (!svc && !dummy) return c.json(errorBody('Die Sprachausgabe ist nicht eingerichtet (tts fehlt in der Konfiguration).'), 501);
    const b = await body(c);
    const text = typeof b?.text === 'string' ? b.text.trim() : '';
    if (!text || text.length > 4000) return c.json(errorBody('"text" fehlt oder ist zu lang (höchstens 4000 Zeichen).'), 400);
    const voice = typeof b?.voice === 'string' && /^[\w .:-]{1,64}$/.test(b.voice) ? b.voice : (svc?.voice ?? 'alloy');
    try {
      let out: { data: string; mimeType: string };
      if (!svc) {
        out = { data: dummyWav().toString('base64'), mimeType: 'audio/wav' };
        c.header('X-BH-Test', '1');
      } else {
        const res = await ctx.fetch(`${svc.baseUrl}/audio/speech`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...auth(svc.headers, svc.apiKey) },
          body: JSON.stringify({ model: svc.model, input: text, voice, response_format: 'mp3' }),
          signal: AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(120_000)]),
        });
        if (!res.ok) throw new HttpError(502, `Der Sprachdienst antwortete mit Status ${res.status}.`);
        out = { data: Buffer.from(await res.arrayBuffer()).toString('base64'), mimeType: 'audio/mpeg' };
      }
      count('speech', true);
      return c.json(out);
    } catch (e) {
      return fail(c, e, 'speech');
    }
  });

  return r;
}
