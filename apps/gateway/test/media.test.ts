import zlib from 'node:zlib';
import { GatewayClient } from '@bh/model-client';
import { describe, expect, it } from 'vitest';
import { dummyPng, dummyWav } from '../src/media.js';
import { BASE, makeApp, post } from './helpers.js';

const gw = (m: ReturnType<typeof makeApp>) => new GatewayClient({ baseUrl: BASE, fetchImpl: m.fetchImpl });

describe('Attrappen im Testbetrieb', () => {
  it('Features sind an, Antworten tragen X-BH-Test', async () => {
    const m = makeApp();
    const cfg = await gw(m).config();
    expect(cfg.features).toMatchObject({ images: true, stt: true, tts: true });

    const img = await post(m.app, '/api/tools/image', { prompt: 'ein Hund' });
    expect(img.headers.get('x-bh-test')).toBe('1');
    const j = await img.json();
    expect(j.mimeType).toBe('image/png');
    expect(j.revisedPrompt).toContain('ein Hund');
    const png = Buffer.from(j.data, 'base64');
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    expect(png.readUInt32BE(16)).toBe(256);
    expect(png.readUInt32BE(20)).toBe(256);
    // Pixel (0,0) im Streifen, (20,0) in Königsblau #2A3FD6
    const raw = zlib.inflateSync(Buffer.from(dummyPng().subarray(41, dummyPng().length - 12)));
    const px = (x: number, y: number) => [...raw.subarray(y * (256 * 3 + 1) + 1 + x * 3, y * (256 * 3 + 1) + 4 + x * 3)];
    expect(px(20, 0)).toEqual([0x2a, 0x3f, 0xd6]);

    const t = await post(m.app, '/api/tools/transcribe', { data: 'AAAA', mimeType: 'audio/webm' });
    expect(t.headers.get('x-bh-test')).toBe('1');
    expect(await t.json()).toEqual({ text: '(Testtranskript) Bitte liste die Dateien.' });

    const s = await gw(m).speech('Hallo');
    expect(s.mimeType).toBe('audio/wav');
    const wav = Buffer.from(s.data, 'base64');
    expect(wav.subarray(0, 4).toString()).toBe('RIFF');
    expect(wav.equals(dummyWav())).toBe(true);
  });

  it('mit echtem Modell-Upstream gibt es ohne Dienst keine Attrappen (501)', async () => {
    const m = makeApp({ models: [{ id: 'q', baseUrl: 'http://gpu/v1' }] });
    const cfg = await gw(m).config();
    expect(cfg.features).toMatchObject({ images: false, stt: false, tts: false });
    for (const [p, b] of [['image', { prompt: 'x' }], ['transcribe', { data: 'AAAA', mimeType: 'audio/webm' }], ['speech', { text: 'x' }]] as const) {
      expect((await post(m.app, `/api/tools/${p}`, b)).status, p).toBe(501);
    }
  });
});

describe('Dienste mit Fake-Upstream', () => {
  it('Bild: OpenAI-kompatibel mit b64_json', async () => {
    let seen: any;
    let auth = '';
    const png = dummyPng().toString('base64');
    const m = makeApp({ images: { baseUrl: 'http://img.test/v1', apiKey: 'k', model: 'sd', size: '512x512' } }, {
      fetch: (async (u: any, init: any) => {
        seen = { url: String(u), body: JSON.parse(init.body) };
        auth = init.headers.Authorization;
        return Response.json({ data: [{ b64_json: png, revised_prompt: 'Ein schöner Hund' }] });
      }) as typeof fetch,
    });
    const r = await gw(m).generateImage('Hund', { size: '1024x768' });
    expect(r).toEqual({ data: png, mimeType: 'image/png', revisedPrompt: 'Ein schöner Hund' });
    expect(seen.url).toBe('http://img.test/v1/images/generations');
    expect(seen.body).toEqual({ model: 'sd', prompt: 'Hund', n: 1, size: '1024x768', response_format: 'b64_json' });
    expect(auth).toBe('Bearer k');
    const def = await post(m.app, '/api/tools/image', { prompt: 'x', size: 'groß' });
    expect(seen.body.size).toBe('512x512'); // ungültige Größe → Standard
    expect(def.status).toBe(200);
  });

  it('Bild: Fehler → 502, Tageskontingent zählt Bilder', async () => {
    const bad = makeApp({ images: { baseUrl: 'http://img.test/v1' } }, { fetch: (async () => new Response('x', { status: 500 })) as typeof fetch });
    expect((await post(bad.app, '/api/tools/image', { prompt: 'x' })).status).toBe(502);
    const png = dummyPng().toString('base64');
    const q = makeApp({ images: { baseUrl: 'http://img.test/v1', tokenCost: 500 }, quotas: { tokensPerDayPerUser: 400 } }, { fetch: (async () => Response.json({ data: [{ b64_json: png }] })) as typeof fetch });
    expect((await post(q.app, '/api/tools/image', { prompt: 'x' })).status).toBe(200);
    const second = await post(q.app, '/api/tools/image', { prompt: 'x' });
    expect(second.status).toBe(403);
    expect((await post(q.app, '/api/tools/image', { prompt: '' })).status).toBe(400);
  });

  it('Transkription: multipart mit file, model, language', async () => {
    let form: FormData | undefined;
    let url = '';
    const m = makeApp({ stt: { baseUrl: 'http://stt.test/v1', model: 'whisper-small' } }, {
      fetch: (async (u: any, init: any) => {
        url = String(u);
        form = init.body as FormData;
        return Response.json({ text: ' Liste die Dateien. ' });
      }) as typeof fetch,
    });
    const r = await gw(m).transcribe(Buffer.from('audio').toString('base64'), 'audio/webm;codecs=opus', 'de');
    expect(r).toEqual({ text: 'Liste die Dateien.' });
    expect(url).toBe('http://stt.test/v1/audio/transcriptions');
    expect(form!.get('model')).toBe('whisper-small');
    expect(form!.get('language')).toBe('de');
    const file = form!.get('file') as File;
    expect(file.name).toBe('aufnahme.webm');
    expect(await file.text()).toBe('audio');
    expect((await post(m.app, '/api/tools/transcribe', { data: 'AAAA', mimeType: 'text/plain' })).status).toBe(415);
  });

  it('Transkription: Größenlimit 25 MB', async () => {
    const m = makeApp({ stt: { baseUrl: 'http://stt.test/v1' }, limits: { fileBodyBytes: 60 * 1024 * 1024 } }, { fetch: (async () => Response.json({ text: 'x' })) as typeof fetch });
    const big = Buffer.alloc(26 * 1024 * 1024).toString('base64');
    expect((await post(m.app, '/api/tools/transcribe', { data: big, mimeType: 'audio/wav' })).status).toBe(413);
  });

  it('Sprache: Text → mp3 base64, Textlimit', async () => {
    let body: any;
    const m = makeApp({ tts: { baseUrl: 'http://tts.test/v1', model: 'kokoro', voice: 'af_sky' } }, {
      fetch: (async (_u: any, init: any) => {
        body = JSON.parse(init.body);
        return new Response(Buffer.from('MP3DATA'));
      }) as typeof fetch,
    });
    const r = await gw(m).speech('Guten Morgen', { voice: 'bf_emma' });
    expect(r).toEqual({ data: Buffer.from('MP3DATA').toString('base64'), mimeType: 'audio/mpeg' });
    expect(body).toEqual({ model: 'kokoro', input: 'Guten Morgen', voice: 'bf_emma', response_format: 'mp3' });
    await gw(m).speech('x');
    expect(body.voice).toBe('af_sky');
    expect((await post(m.app, '/api/tools/speech', { text: 'x'.repeat(5000) })).status).toBe(400);
    const cfg = await gw(m).config();
    expect(cfg.features).toMatchObject({ tts: true }); // stt/images: Attrappen im Testbetrieb
  });
});
