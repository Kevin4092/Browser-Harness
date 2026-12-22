/**
 * Darstellung der Antworten im echten Browser: DOMPurify, KaTeX und Mermaid brauchen ein DOM mit Layout.
 * Ohne Chromium (Playwright, Google Chrome oder CHROME_BIN) wird die Datei übersprungen.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

function findChrome(): string | undefined {
  const cache = join(homedir(), '.cache/ms-playwright');
  const playwright = existsSync(cache) ? readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).map((d) => join(cache, d, 'chrome-linux64/chrome')) : [];
  return [process.env.CHROME_BIN, ...playwright, '/usr/bin/google-chrome-stable', '/usr/bin/chromium'].find((p) => p && existsSync(p));
}

const chrome = findChrome();
const web = fileURLToPath(new URL('..', import.meta.url));

/** Chromium starten, Seite öffnen und per DevTools-Protokoll auf window.ergebnis warten */
async function evaluate(url: string, profile: string): Promise<string> {
  const proc = spawn(chrome!, ['--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run', '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND', `--user-data-dir=${profile}`, '--window-size=1200,800', '--remote-debugging-port=0', 'about:blank'], { stdio: 'ignore' });
  try {
    const portFile = join(profile, 'DevToolsActivePort');
    for (let i = 0; i < 200 && !(existsSync(portFile) && readFileSync(portFile, 'utf8').includes('\n')); i++) await new Promise((r) => setTimeout(r, 50));
    const port = readFileSync(portFile, 'utf8').split('\n')[0]!;
    const target = (await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json()) as { webSocketDebuggerUrl: string };
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => ((ws.onopen = resolve), (ws.onerror = reject)));
    const errors: string[] = [];
    let id = 0;
    const waiting = new Map<number, (v: any) => void>();
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
      waiting.get(m.id)?.(m.result);
    };
    const send = (method: string, params: object = {}) =>
      new Promise<any>((resolve) => {
        waiting.set(++id, resolve);
        ws.send(JSON.stringify({ id, method, params }));
      });
    await send('Runtime.enable');
    await send('Page.enable');
    await send('Page.navigate', { url });
    for (let i = 0; i < 600; i++) {
      const r = await send('Runtime.evaluate', { expression: 'window.ergebnis', returnByValue: true });
      if (r?.result?.value) return r.result.value as string;
      if (errors.length) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`Die Testseite ist nicht fertig geworden. ${errors.join('\n')}`);
  } finally {
    const closed = new Promise((r) => proc.once('exit', r));
    proc.kill('SIGKILL');
    await closed;
  }
}

/** Läuft im Browser; das Ergebnis steht danach als JSON in window.ergebnis */
const page = `
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { Markdown, renderMarkdown } from './src/ui/Markdown';
import { renderMarkdown as addin } from '../office-addin/src/ui/Markdown';
import 'katex/dist/katex.min.css';
import './src/styles/chat.css';

const box = (html) => { const d = document.createElement('div'); d.innerHTML = html; return d; };
const attrs = (el, names) => [...el.querySelectorAll('*')].flatMap((n) => names.filter((a) => n.hasAttribute(a)).map((a) => n.tagName + ' ' + a + '=' + n.getAttribute(a)));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const cite = () => ({ n: 1, clickable: true, title: 'Quelle' });
const html = (src) => box(renderMarkdown(src, cite));

/** Liegt irgendwo außerhalb von host etwas aus host obenauf? */
function escapes(host) {
  const r = host.getBoundingClientRect();
  for (let x = 5; x < innerWidth; x += 40)
    for (let y = 5; y < innerHeight; y += 20) {
      if (x >= r.left - 6 && x <= r.right + 6 && y >= r.top - 6 && y <= r.bottom + 6) continue;
      const el = document.elementFromPoint(x, y);
      if (el && el !== host && host.contains(el)) return true;
    }
  return false;
}

async function diagram(code, theme = 'light') {
  document.documentElement.dataset.theme = theme;
  const host = document.createElement('div');
  host.style.cssText = 'position:absolute;left:300px;top:200px;width:300px';
  document.body.append(host);
  createRoot(host).render(createElement(Markdown, { text: '\`\`\`mermaid\\n' + code + '\\n\`\`\`' }));
  for (let i = 0; i < 300 && !host.querySelector('.diagram-svg svg, pre'); i++) await wait(20);
  await wait(50);
  const svg = host.querySelector('.diagram-svg svg');
  const out = {
    drawn: !!svg,
    css: svg ? [...svg.querySelectorAll('style')].map((s) => s.textContent).join('') : '',
    styleTags: svg ? svg.querySelectorAll('style').length : 0,
    forms: host.querySelectorAll('form, input, button[type=submit], textarea, iframe').length,
    links: [...host.querySelectorAll('.diagram-svg a')].map((a) => [a.getAttribute('href') ?? a.getAttribute('xlink:href'), a.getAttribute('target'), a.getAttribute('class') ?? '', a.getAttribute('data-cite')]),
    escapes: escapes(host),
    fill: svg?.querySelector('.node rect') ? getComputedStyle(svg.querySelector('.node rect')).fill : '',
    bodyColor: getComputedStyle(document.body).backgroundColor,
  };
  host.remove();
  return out;
}

(async () => {
  const res = {};
  const raw = html('<div class="katex" style="position:fixed;inset:0;z-index:99999">weg</div>\\n\\n<div class="toast dialog" id="root" data-x="1"><a class="cite" data-cite="[[geheim]]" href="#">1</a><span class="cite is-static language-js">2</span></div>');
  res.raw = attrs(raw, ['style', 'class', 'id', 'data-cite', 'data-x']);
  // Offene Formatierung aus rohem HTML wird vom Parser später erneut geöffnet
  const reopened = html('<p><a class="toast" style="position:fixed" href="#x"></p>\\n\\n$$\\nx\\n$$\\n\\n\`\`\`js\\n1\\n\`\`\`');
  res.reopened = [...reopened.querySelectorAll('.toast, a[style]')].length;

  const own = html('Es gilt $a^2$ [[datei.txt]]\\n\\n$$\\nx_1\\n$$\\n\\n\`\`\`js\\nconst a = 1;\\n\`\`\`');
  res.own = {
    katex: own.querySelectorAll('.katex').length,
    katexStyle: !!own.querySelector('.katex [style]'),
    display: !!own.querySelector('.katex-display'),
    cite: own.querySelector('a.cite')?.dataset.cite,
    code: !!own.querySelector('pre > code.language-js'),
    leftover: own.innerHTML.includes('\\uE000'),
  };
  const alt = html('![Bild $a^2$ [[x]]](data:image/png;base64,AAAA)');
  res.alt = { imgs: alt.querySelectorAll('img').length, leftover: alt.innerHTML.includes('\\uE000'), children: alt.querySelectorAll('span').length };

  const trust = html('$\\\\href{https://x.example}{a}$ $\\\\htmlStyle{position:fixed}{b}$ $\\\\htmlClass{toast}{c}$ $\\\\includegraphics{https://x.example/a.png}$ $\\\\rule{9999em}{9999em}$');
  res.trust = { links: trust.querySelectorAll('a').length, imgs: trust.querySelectorAll('img').length, toast: trust.querySelectorAll('.toast').length, huge: /9999em/.test([...trust.querySelectorAll('[style]')].map((e) => e.getAttribute('style')).join(';')) };

  const links = html('[a](https://a.example) [b](//b.example/x) [c](mailto:x@y.example) [d](#/hilfe) [e](/auth/logout) [f](datei.txt) <a href="\\\\\\\\g.example">g</a>\\n\\n![h](/auth/logout) ![i](//b.example/p.png)');
  res.links = [...links.querySelectorAll('a')].map((a) => [a.getAttribute('href'), a.getAttribute('target'), a.getAttribute('rel')]);
  res.images = [...links.querySelectorAll('img')].map((i) => i.getAttribute('src'));

  const tags = html('<form action="/x"><input><textarea></textarea><select><option>1</option></select><button>ok</button></form><style>body{display:none}</style><base href="//x.example"><meta http-equiv="refresh" content="0"><iframe src="/x"></iframe><dialog open>x</dialog><div popover>p</div>');
  res.tags = tags.querySelectorAll('form, input, textarea, select, option, button, style, base, meta, iframe, dialog, [popover]').length;

  const office = box(addin('<div class="toast" id="x" style="position:fixed" data-x="1">a</div><form><input><button>ok</button></form><style>body{display:none}</style>\\n\\n[a](https://a.example) [b](/auth/logout) [c](#x) ![d](/auth/logout)'));
  res.addin = {
    attrs: attrs(office, ['style', 'class', 'id', 'data-x', 'src']),
    tags: office.querySelectorAll('form, input, button, style').length,
    links: [...office.querySelectorAll('a')].map((a) => [a.getAttribute('href'), a.getAttribute('target')]),
  };

  // Formel, die nach links oben aus der Nachricht zeichnen will
  const host = document.createElement('div');
  host.className = 'md';
  host.style.cssText = 'position:absolute;left:400px;top:300px;width:200px';
  host.innerHTML = '<div class="md-part">' + renderMarkdown('$\\\\kern-30em\\\\raisebox{10em}{\\\\rule{30em}{3em}}$') + '</div>';
  document.body.append(host);
  res.formulaEscapes = escapes(host);
  host.remove();

  const flow = 'flowchart LR\\n  A[Start] --> B[Ende]';
  res.light = await diagram(flow, 'light');
  res.dark = await diagram(flow, 'dark');
  const themeCSS = '* { position: fixed !important; inset: 0 !important; outline: 7px solid rgb(1, 2, 3) }';
  res.init = await diagram('%%{init: {"themeCSS": "' + themeCSS + '", "fontFamily": "schmuggel", "securityLevel": "loose", "themeVariables": {"fontFamily": "schmuggel2"}}}%%\\n' + flow);
  res.front = await diagram('---\\nconfig:\\n  themeCSS: "' + themeCSS + '"\\n  fontFamily: schmuggel\\n---\\n' + flow);
  res.classes = await diagram('flowchart LR\\n  A[Start] --> B[Ende]\\n  classDef x position:fixed,top:-200px,left:-300px,width:100vw,height:100vh\\n  class A x\\n  style B position:fixed,top:-200px,left:-300px,width:100vw,height:100vh');
  res.labels = await diagram('flowchart LR\\n  A["<form action=/x><input name=pw><button type=submit>Anmelden</button></form><style>body{background:rgb(9,9,9)}</style>"] --> B["<a href=\\'//x.example\\' class=cite data-cite=x>neu</a> <a href=\\'/auth/logout\\'>raus</a>"]\\n  click A href "https://x.example"');
  window.ergebnis = JSON.stringify(res);
})();
`;

interface Diagram {
  drawn: boolean;
  css: string;
  styleTags: number;
  forms: number;
  links: [string | null, string | null, string, string | null][];
  escapes: boolean;
  fill: string;
  bodyColor: string;
}

describe.skipIf(!chrome)('Antworten im Browser', () => {
  let dir: string;
  let res: Record<string, any>;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'bh-md-'));
    await build({
      stdin: { contents: page, resolveDir: web, loader: 'js' },
      bundle: true,
      format: 'iife',
      outfile: join(dir, 'page.js'),
      jsx: 'automatic',
      define: { 'process.env.NODE_ENV': '"production"' },
      loader: { '.woff': 'empty', '.woff2': 'empty', '.ttf': 'empty' },
      logLevel: 'silent',
    });
    const css = readFileSync(join(dir, 'page.css'), 'utf8');
    writeFileSync(join(dir, 'index.html'), `<!doctype html><meta charset="utf-8"><style>${css}</style><body><script src="page.js"></script>`);
    res = JSON.parse(await evaluate(`file://${join(dir, 'index.html')}`, join(dir, 'profil')));
  }, 90_000);

  afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

  it('nimmt rohem HTML Stil, Klassen, id und data-Attribute', () => {
    expect(res.raw).toEqual([]);
    expect(res.reopened).toBe(0);
  });

  it('behält selbst erzeugte Formeln, Quellen und Code', () => {
    expect(res.own).toEqual({ katex: 2, katexStyle: true, display: true, cite: '[[datei.txt]]', code: true, leftover: false });
    expect(res.alt).toEqual({ imgs: 1, leftover: false, children: 0 });
  });

  it('lässt Formeln weder verlinken noch überdecken', () => {
    expect(res.trust).toEqual({ links: 0, imgs: 0, toast: 0, huge: false });
    expect(res.formulaEscapes).toBe(false);
  });

  it('erlaubt nur äußere Links, mailto und #-Sprünge', () => {
    const rel = 'noopener noreferrer';
    expect(res.links).toEqual([
      ['https://a.example', '_blank', rel],
      ['//b.example/x', '_blank', rel],
      ['mailto:x@y.example', null, null],
      ['#/hilfe', null, null],
      [null, null, null],
      [null, null, null],
      [null, null, null],
    ]);
    expect(res.images).toEqual([null, null]);
    expect(res.tags).toBe(0);
  });

  it('ist im Office-Add-in genauso streng', () => {
    expect(res.addin).toEqual({
      attrs: [],
      tags: 0,
      links: [
        ['https://a.example', '_blank'],
        [null, null],
        ['#x', null],
      ],
    });
  });

  it('zeichnet Diagramme hell und dunkel', () => {
    expect([res.light.drawn, res.dark.drawn]).toEqual([true, true]);
    expect(res.light.fill).toBe('rgb(235, 234, 231)');
    expect(res.dark.fill).toBe('rgb(33, 33, 32)');
  });

  it('lässt Diagramme kein CSS und keine Schrift einschleusen', () => {
    for (const d of [res.init, res.front] as Diagram[]) {
      expect(d.drawn).toBe(true);
      expect(d.css).not.toContain('rgb(1, 2, 3)');
      expect(d.css).not.toContain('schmuggel');
      expect(d.escapes).toBe(false);
    }
  });

  it('hält Diagramme in ihrem Bereich und ohne Formulare und fremde Links', () => {
    expect((res.classes as Diagram).drawn).toBe(true);
    expect((res.classes as Diagram).escapes).toBe(false);
    const d = res.labels as Diagram;
    expect(d.drawn).toBe(true);
    expect([d.forms, d.styleTags, d.escapes]).toEqual([0, 1, false]);
    expect(d.bodyColor).not.toBe('rgb(9, 9, 9)');
    for (const [href, target, cls, data] of d.links) {
      if (href !== null) expect([/^(https?:)?\/\//.test(href), target]).toEqual([true, '_blank']);
      expect(cls.split(' ')).not.toContain('cite');
      expect(data).toBeNull();
    }
  });
});
