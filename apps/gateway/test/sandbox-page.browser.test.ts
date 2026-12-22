/**
 * HTML-Vorschau mit echtem Chromium: WebRTC darf auf keinem Weg Pakete nach außen schicken.
 * Chromium: BH_TEST_CHROMIUM oder an den üblichen Orten; ohne wird übersprungen.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { SANDBOX_CSP, SANDBOX_HTML } from '../src/sandbox-page.js';

function findChromium(): string | undefined {
  if (process.env.BH_TEST_CHROMIUM) return process.env.BH_TEST_CHROMIUM;
  const cache = path.join(os.homedir(), '.cache', 'ms-playwright');
  const fromCache = fs.existsSync(cache)
    ? fs
        .readdirSync(cache)
        .filter((d) => /^chromium-\d+$/.test(d))
        .sort()
        .reverse()
        .map((d) => path.join(cache, d, 'chrome-linux64', 'chrome'))
    : [];
  return [...fromCache, '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p) => fs.existsSync(p));
}
const CHROMIUM = findChromium();

const script = (code: string) => `<script>${code.replace(/<\//g, '<\\/')}</script>`;
const attr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
/** Text als JS-Zeichenkette, die auch innerhalb eines Skripts nicht als Markup gelesen wird */
const str = (s: string) => JSON.stringify(s).replace(/</g, '\\x3c');

/** Jeder Weg bekommt einen eigenen UDP-Port; kommt dort etwas an, ist die Sperre umgangen */
function cases(rtc: (name: string) => string): Record<string, string> {
  const frame = (name: string) => script(rtc(name));
  const declarative = (name: string) => `<div><template shadowrootmode="closed"><iframe srcdoc="${attr(frame(name))}"></iframe></template></div>`;
  return {
    direkt: frame('direkt'),
    'srcdoc im Markup': `<iframe srcdoc="${attr(frame('srcdoc im Markup'))}"></iframe>`,
    'javascript: im Markup': `<iframe src="javascript:${attr(rtc('javascript: im Markup'))}"></iframe>`,
    'srcdoc per Skript': `<body>${script(`const f = document.createElement('iframe'); f.srcdoc = ${str(frame('srcdoc per Skript'))}; document.body.append(f);`)}`,
    'javascript: per Skript': `<body>${script(`const f = document.createElement('iframe'); f.src = 'javascript:' + encodeURIComponent(${str(rtc('javascript: per Skript'))}); document.body.append(f);`)}`,
    Schattenbaum: `<body><div id="h"></div>${script(`h.attachShadow({ mode: 'closed' }).innerHTML = ${str(`<iframe srcdoc="${attr(frame('Schattenbaum'))}"></iframe>`)};`)}`,
    'deklarativ im Markup': declarative('deklarativ im Markup'),
    'deklarativ per write': `<body>${script(`document.write(${str(declarative('deklarativ per write'))});`)}`,
    'eigenes blob:-Dokument': script(`setTimeout(() => { location.href = URL.createObjectURL(new Blob([${str(frame('eigenes blob:-Dokument'))}], { type: 'text/html' })); }, 100);`),
    überschreiben: script(`try { window.RTCPeerConnection = window.webkitRTCPeerConnection; delete window.RTCPeerConnection; } catch {} ${rtc('überschreiben')}`),
  };
}

describe.skipIf(!CHROMIUM)('HTML-Vorschau: kein Weg nach außen über WebRTC', () => {
  const sockets: dgram.Socket[] = [];
  let server: http.Server | undefined;
  let chrome: ChildProcess | undefined;
  let profile = '';

  afterAll(async () => {
    if (chrome && chrome.exitCode === null) {
      const gone = new Promise((r) => chrome!.once('exit', r));
      // die ganze Prozessgruppe, sonst schreiben Hilfsprozesse weiter ins Profil
      process.kill(-chrome.pid!, 'SIGKILL');
      await gone;
    }
    server?.close();
    for (const s of sockets) s.close();
    if (profile) fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  it('keine Pakete, und die Vorschau funktioniert weiter', async () => {
    const hits = new Set<string>();
    const names = Object.keys(cases(() => ''));
    const ports = new Map<string, number>();
    for (const name of ['Gegenprobe', ...names]) {
      const s = dgram.createSocket('udp4');
      await new Promise<void>((r) => s.bind(0, '127.0.0.1', () => r()));
      s.on('message', () => hits.add(name));
      sockets.push(s);
      ports.set(name, s.address().port);
    }
    const rtc = (name: string) =>
      `const p = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:${ports.get(name)}' }] }); p.createDataChannel('a'); p.createOffer().then((o) => p.setLocalDescription(o));`;
    const list = Object.values(cases(rtc));
    // Sichtprobe: eine harmlose Vorschau läuft und meldet sich
    list.push(`<body><p>Hallo</p>${script(`document.write('<b id=w>x</b>'); parent.postMessage({ ok: document.getElementById('w').textContent }, '*');`)}`);
    let alive = '';

    server = http.createServer((req, res) => {
      if (req.url?.startsWith('/lebt/')) {
        alive = req.url.slice(6);
        return res.end();
      }
      if (req.url === '/sandbox/html') {
        res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Security-Policy': SANDBOX_CSP });
        return res.end(SANDBOX_HTML);
      }
      // App-Seite mit derselben frame-src wie das Gateway; die Gegenprobe läuft ohne Sandbox-Seite
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'self'; script-src 'unsafe-inline'; frame-src 'self' blob:" });
      res.end(
        `<!doctype html><body>` +
          script(rtc('Gegenprobe')) +
          script(`const pages = ${str(JSON.stringify(list))}; const frames = JSON.parse(pages).map((html) => { const f = document.createElement('iframe'); f.sandbox = 'allow-scripts'; f.src = '/sandbox/html'; document.body.append(f); return { f, html }; });
            addEventListener('message', (e) => {
              if (e.data?.ok) fetch('/lebt/' + e.data.ok);
              const x = frames.find((y) => y.f.contentWindow === e.source);
              if (x && e.data?.type === 'ready' && !x.sent) { x.sent = true; e.source.postMessage({ type: 'render', html: x.html }, '*'); }
            });`),
      );
    });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
    profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-vorschau-'));
    chrome = spawn(CHROMIUM!, ['--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run', '--disable-background-networking', `--user-data-dir=${profile}`, `http://127.0.0.1:${(server.address() as { port: number }).port}/`], { stdio: 'ignore', detached: true });

    const until = Date.now() + 20_000;
    while ((!hits.has('Gegenprobe') || !alive) && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
    await new Promise((r) => setTimeout(r, 2500));
    expect(alive).toBe('x');
    expect([...hits]).toEqual(['Gegenprobe']);
  });
});
