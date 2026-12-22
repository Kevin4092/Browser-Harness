/** Hausschriften aus einem Ordner auf dem Server: Stylesheet und Dateien für die Vorschau der Web-App. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { Hono } from 'hono';
import type { AppEnv, Ctx } from './context.js';

const WEIGHTS: Record<string, number> = { thin: 100, extralight: 200, light: 300, regular: 400, medium: 500, semibold: 600, bold: 700, extrabold: 800, black: 900 };
const FILE = /^([A-Za-z0-9 ]+)-([A-Za-z]+)\.(ttf|otf)$/;

/** @font-face-Regeln aus Dateinamen wie „Montserrat-SemiBoldItalic.ttf“ */
export function fontCss(files: string[]): string {
  const rules: string[] = [];
  for (const file of [...files].sort()) {
    const m = FILE.exec(file);
    if (!m) continue;
    const family = m[1]!.replace(/([a-z])([A-Z])/g, '$1 $2');
    const italic = /italic$/i.test(m[2]!);
    const cut = m[2]!.replace(/italic$/i, '') || 'Regular';
    const weight = WEIGHTS[cut.toLowerCase()];
    if (!weight) continue;
    const face = (name: string, w: string) =>
      `@font-face{font-family:"${name}";font-style:${italic ? 'italic' : 'normal'};font-weight:${w};font-display:swap;src:url("/schriften/${encodeURIComponent(file)}")}`;
    rules.push(face(family, String(weight)));
    // Word führt Zwischenschnitte als eigene Familie („Montserrat SemiBold“)
    if (weight !== 400 && weight !== 700) rules.push(face(`${family} ${cut.replace(/([a-z])([A-Z])/g, '$1 $2')}`, '100 900'), face(`${family} ${cut}`, '100 900'));
  }
  return [...new Set(rules)].join('\n');
}

export function fontRoutes(ctx: Ctx): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const dir = ctx.config.static.fontsDir;
  app.get('/schriften.css', async (c) => {
    const files = await fs.readdir(dir).catch(() => []);
    return c.body(fontCss(files), 200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'no-cache' });
  });
  app.get('/:file', async (c) => {
    const file = c.req.param('file');
    const data = FILE.test(file) ? await fs.readFile(path.join(dir, file)).catch(() => null) : null;
    if (!data) return c.notFound();
    return c.body(new Uint8Array(data), 200, { 'Content-Type': file.endsWith('.otf') ? 'font/otf' : 'font/ttf', 'Cache-Control': 'public, max-age=604800' });
  });
  return app;
}
