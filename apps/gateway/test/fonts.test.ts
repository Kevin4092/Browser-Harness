import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fontCss } from '../src/fonts.js';
import { BASE, makeApp } from './helpers.js';

/** Die einzelnen @font-face-Regeln als [Familie, Stil, Stärke, Datei] */
const faces = (css: string) =>
  [...css.matchAll(/@font-face\{font-family:"([^"]+)";font-style:(\w+);font-weight:([^;]+);font-display:swap;src:url\("\/schriften\/([^"]+)"\)\}/g)].map((m) => m.slice(1, 5));

describe('Schriften-Stylesheet', () => {
  it('leitet Stärke und Kursive aus dem Dateinamen ab', () => {
    const css = fontCss(['Haus-Regular.ttf', 'Haus-Italic.ttf', 'Haus-Bold.otf', 'Haus-BoldItalic.otf']);
    expect(faces(css)).toEqual([
      ['Haus', 'normal', '700', 'Haus-Bold.otf'],
      ['Haus', 'italic', '700', 'Haus-BoldItalic.otf'],
      ['Haus', 'italic', '400', 'Haus-Italic.ttf'],
      ['Haus', 'normal', '400', 'Haus-Regular.ttf'],
    ]);
  });

  it('führt Zwischenschnitte zusätzlich als eigene Familie', () => {
    const f = faces(fontCss(['Montserrat-SemiBold.ttf', 'Montserrat-LightItalic.ttf']));
    expect(f).toContainEqual(['Montserrat', 'normal', '600', 'Montserrat-SemiBold.ttf']);
    expect(f).toContainEqual(['Montserrat SemiBold', 'normal', '100 900', 'Montserrat-SemiBold.ttf']);
    expect(f).toContainEqual(['Montserrat Semi Bold', 'normal', '100 900', 'Montserrat-SemiBold.ttf']);
    expect(f).toContainEqual(['Montserrat', 'italic', '300', 'Montserrat-LightItalic.ttf']);
    expect(f).toContainEqual(['Montserrat Light', 'italic', '100 900', 'Montserrat-LightItalic.ttf']);
    expect(f).toHaveLength(5);
  });

  it('trennt zusammengeschriebene Familiennamen und kodiert Leerzeichen', () => {
    expect(faces(fontCss(['SourceSans-Regular.ttf', 'Open Sans-Bold.ttf']))).toEqual([
      ['Open Sans', 'normal', '700', 'Open%20Sans-Bold.ttf'],
      ['Source Sans', 'normal', '400', 'SourceSans-Regular.ttf'],
    ]);
  });

  it('übergeht Dateien, die nicht ins Muster passen', () => {
    expect(fontCss(['LIESMICH.md', 'Haus.ttf', 'Haus-Regular.woff2', 'Haus-Fancy.ttf', 'Ha"us-Regular.ttf', 'a-b-Regular.ttf', '.Haus-Regular.ttf'])).toBe('');
  });
});

describe('Schriften-Dateien', () => {
  let root: string;
  let app: ReturnType<typeof makeApp>['app'];
  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-fonts-'));
    const dir = path.join(root, 'schriften');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'Haus-Regular.ttf'), 'TTF');
    fs.writeFileSync(path.join(dir, 'Haus-Bold.otf'), 'OTF');
    fs.writeFileSync(path.join(dir, 'notiz.txt'), 'intern');
    fs.writeFileSync(path.join(root, 'Geheim-Regular.ttf'), 'GEHEIM');
    app = makeApp({ static: { fontsDir: dir, webDir: path.join(root, 'kein-web') } }).app;
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  it('liefert Stylesheet und Schriften mit passendem Typ, ohne Anmeldung', async () => {
    const css = await app.request(`${BASE}/schriften/schriften.css`);
    expect(css.headers.get('content-type')).toBe('text/css; charset=utf-8');
    expect(faces(await css.text()).map((f) => f[3])).toEqual(['Haus-Bold.otf', 'Haus-Regular.ttf']);
    for (const [file, type, body] of [['Haus-Regular.ttf', 'font/ttf', 'TTF'], ['Haus-Bold.otf', 'font/otf', 'OTF']] as const) {
      const res = await app.request(`${BASE}/schriften/${file}`);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe(type);
      expect(res.headers.get('cache-control')).toContain('max-age=');
      expect(await res.text()).toBe(body);
    }
  });

  it('gibt nichts außerhalb des Ordners und keine anderen Dateien heraus', async () => {
    for (const p of ['..%2FGeheim-Regular.ttf', '..%5CGeheim-Regular.ttf', '%2E%2E%2FGeheim-Regular.ttf', '../Geheim-Regular.ttf', 'notiz.txt', 'Fehlt-Regular.ttf']) {
      const res = await app.request(`${BASE}/schriften/${p}`);
      expect(res.status, p).toBe(404);
      expect(await res.text(), p).not.toContain('GEHEIM');
    }
  });

  it('liefert ein leeres Stylesheet ohne Ordner', async () => {
    const res = await makeApp({ static: { fontsDir: path.join(root, 'gibt-es-nicht') } }).app.request(`${BASE}/schriften/schriften.css`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('');
  });
});
