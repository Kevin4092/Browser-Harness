import { GatewayClient } from '@bh/model-client';
import { describe, expect, it } from 'vitest';
import { checkUrl, guardedLookup, isPublicIp } from '../src/netguard.js';
import { htmlToMarkdown } from '../src/tools.js';
import { BASE, makeApp, post } from './helpers.js';

describe('SSRF-Schutz', () => {
  it('erkennt private und öffentliche Adressen', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fe80::1', 'fc00::1', '::ffff:127.0.0.1', '224.0.0.1']) {
      expect(isPublicIp(ip), ip).toBe(false);
    }
    for (const ip of ['8.8.8.8', '93.184.216.34', '2606:4700:4700::1111']) expect(isPublicIp(ip), ip).toBe(true);
    expect(isPublicIp('kein-ip')).toBe(false);
  });

  it('blockt interne Ziele über die API', async () => {
    const { app } = makeApp();
    const blocked = [
      'http://127.0.0.1/',
      'http://127.0.0.1:8787/api/me',
      'http://10.0.0.5/admin',
      'http://169.254.169.254/latest/meta-data/',
      'http://localhost/',
      'http://[::1]/',
      'http://2130706433/', // dezimale Schreibweise von 127.0.0.1
      'http://0x7f.1/',
      'http://intranet.local/',
      'http://nutzer:pw@example.com/',
      'file:///etc/passwd',
      'ftp://example.com/',
    ];
    for (const url of blocked) {
      const res = await post(app, '/api/tools/web-fetch', { url });
      expect([400, 403], `${url} → ${res.status}`).toContain(res.status);
    }
    expect((await post(app, '/api/tools/web-fetch', { url: 'kein url' })).status).toBe(400);
  });

  it('DNS-Auflösung auf Loopback wird beim Verbindungsaufbau blockiert', async () => {
    const err = await new Promise<any>((resolve) => guardedLookup('localhost', {}, (e) => resolve(e)));
    expect(err?.code).toBe('EBLOCKED');
  });

  it('Allow- und Blocklist', () => {
    expect(() => checkUrl(new URL('https://wiki.firma.de/x'), { allowlist: ['firma.de'], blocklist: [] })).not.toThrow();
    expect(() => checkUrl(new URL('https://evil.com/'), { allowlist: ['firma.de'], blocklist: [] })).toThrow(/Freigabeliste/);
    expect(() => checkUrl(new URL('https://geheim.firma.de/'), { allowlist: ['firma.de'], blocklist: ['geheim.firma.de'] })).toThrow(/gesperrt/);
  });

  it('wandelt HTML in Markdown und kürzt', async () => {
    const html = `<html><head><title>Testseite</title></head><body><nav>Menü</nav><article><h1>Überschrift</h1>${'<p>Ein langer Absatz mit Text, der genug Inhalt für die Lesbarkeitsprüfung bietet.</p>'.repeat(25)}<p>Link: <a href="/seite">hier</a></p></article><script>alert(1)</script></body></html>`;
    const { app } = makeApp({}, {
      fetchPage: async (url) => ({ url, status: 200, contentType: 'text/html; charset=utf-8', body: Buffer.from(html), truncated: false }),
    });
    const gw = new GatewayClient({ baseUrl: BASE, fetchImpl: ((u: any, i: any) => app.request(u, i)) as typeof fetch });
    const r = await gw.webFetch('https://example.com/start', 1000);
    expect(r.title).toBe('Testseite');
    expect(r.markdown).toContain('# Überschrift');
    expect(r.markdown).toContain('(https://example.com/seite)');
    expect(r.markdown).not.toContain('alert(1)');
    expect(r.truncated).toBe(true);
    expect(r.contentType).toBe('text/html');
    expect(htmlToMarkdown('<p>Kurz</p>', 'https://x.test/').markdown).toBe('Kurz');
  });
});

describe('Server-Werkzeuge', () => {
  it('Websuche ohne Konfiguration → 501, mit Konfiguration → Ergebnisse', async () => {
    const off = makeApp();
    expect((await post(off.app, '/api/tools/web-search', { query: 'x' })).status).toBe(501);
    let seen = '';
    const on = makeApp({ searxngUrl: 'http://searx.test:8080' }, {
      fetch: (async (url: any) => {
        seen = String(url);
        return new Response(JSON.stringify({ results: [{ title: 'A', url: 'https://a.test', content: 'Text A' }, { title: 'B', url: 'https://b.test', content: 'Text B' }] }));
      }) as typeof fetch,
    });
    const r = await new GatewayClient({ baseUrl: BASE, fetchImpl: on.fetchImpl }).webSearch('Wetter', 1);
    expect(r.results).toEqual([{ title: 'A', url: 'https://a.test', snippet: 'Text A' }]);
    expect(seen).toContain('format=json');
    expect(seen).toContain('q=Wetter');
  });

  it('OCR: Vision-Adapter und 501', async () => {
    expect((await post(makeApp().app, '/api/tools/ocr', { data: 'AAAA', mimeType: 'image/png' })).status).toBe(501);
    let payload: any;
    const m = makeApp({ ocr: { adapter: 'openai-vision', baseUrl: 'http://ocr.test/v1', model: 'vl' } }, {
      fetch: (async (_u: any, init: any) => {
        payload = JSON.parse(init.body);
        return new Response(JSON.stringify({ choices: [{ message: { content: 'Rechnung Nr. 42' } }] }));
      }) as typeof fetch,
    });
    const gw = new GatewayClient({ baseUrl: BASE, fetchImpl: m.fetchImpl });
    const r = await gw.ocr('AAAA', 'image/png');
    expect(r).toEqual({ text: 'Rechnung Nr. 42', pages: [{ page: 1, text: 'Rechnung Nr. 42' }] });
    expect(payload.messages[0].content[1].image_url.url).toBe('data:image/png;base64,AAAA');
    expect((await post(m.app, '/api/tools/ocr', { data: 'AAAA', mimeType: 'application/pdf' })).status).toBe(415);
  });

  it('OCR: http-Adapter', async () => {
    const m = makeApp({ ocr: { adapter: 'http', url: 'http://ocr.test/run' } }, {
      fetch: (async () => new Response(JSON.stringify({ pages: [{ text: 'Seite eins' }, { text: 'Seite zwei' }] }))) as typeof fetch,
    });
    const r = await new GatewayClient({ baseUrl: BASE, fetchImpl: m.fetchImpl }).ocr('AAAA', 'image/jpeg');
    expect(r.text).toBe('Seite eins\n\nSeite zwei');
    expect(r.pages).toHaveLength(2);
  });

  it('Embeddings', async () => {
    expect((await post(makeApp().app, '/api/tools/embed', { input: ['a'] })).status).toBe(501);
    const m = makeApp({ embedding: { baseUrl: 'http://emb.test/v1', model: 'bge' } }, {
      fetch: (async () => new Response(JSON.stringify({ data: [{ index: 1, embedding: [0, 1] }, { index: 0, embedding: [1, 0] }] }))) as typeof fetch,
    });
    const r = await new GatewayClient({ baseUrl: BASE, fetchImpl: m.fetchImpl }).embed(['a', 'b']);
    expect(r).toEqual({ embeddings: [[1, 0], [0, 1]], model: 'bge', dimensions: 2 });
    expect((await post(m.app, '/api/tools/embed', { input: [] })).status).toBe(400);
  });

  it('Konvertierung ohne LibreOffice → 501', async () => {
    const m = makeApp({ libreOfficePath: '/gibt/es/nicht/soffice' });
    const res = await post(m.app, '/api/tools/convert', { data: 'AAAA', filename: 'a.doc', to: 'docx' });
    expect(res.status).toBe(501);
  });
});
