#!/usr/bin/env node
/**
 * Stellt Pyodide für die Web-App bereit: kopiert den Pyodide-Kern (und die im npm-Paket
 * enthaltenen Pakete wie numpy, pandas, matplotlib) aus node_modules/pyodide nach
 * apps/web/public/pyodide/. Läuft automatisch vor `npm run dev` und `npm run build`.
 *
 * Für den Offline-Betrieb im Firmennetz (alle Pakete inkl. openpyxl, python-docx,
 * python-pptx, XlsxWriter, ohne CDN) einmalig die vollständige Distribution holen:
 *
 *   node packages/sandbox/scripts/fetch-pyodide.mjs apps/web/public/pyodide
 *   (oder: npm run pyodide:voll -w @bh/web)
 *
 * Dieses Skript überschreibt dann nichts: Ist bereits eine vollständige Distribution
 * vorhanden (Markierung fehlt, aber pyodide.mjs existiert in passender Version), bleibt sie stehen.
 * In der Entwicklung lädt der Vite-Server fehlende Pakete notfalls vom CDN nach (nur dev).
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const target = resolve(here, '../public/pyodide');
const require = createRequire(import.meta.url);

let source;
try {
  source = dirname(require.resolve('pyodide/package.json'));
} catch {
  console.warn('[pyodide] node_modules/pyodide nicht gefunden – Python steht in der Web-App nicht zur Verfügung.');
  process.exit(0);
}

const version = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8')).version;
const marker = join(target, '.bh-pyodide');

if (existsSync(marker) && readFileSync(marker, 'utf8').trim() === version) {
  process.exit(0);
}
if (!existsSync(marker) && existsSync(join(target, 'pyodide.mjs')) && existsSync(join(target, 'pyodide-lock.json'))) {
  // Vermutlich eine vollständige Distribution aus fetch-pyodide: nicht anfassen.
  const lock = JSON.parse(readFileSync(join(target, 'pyodide-lock.json'), 'utf8'));
  if (lock?.info?.version === version) {
    console.log(`[pyodide] Vollständige Distribution ${version} vorhanden.`);
    process.exit(0);
  }
}

mkdirSync(target, { recursive: true });
const skip = new Set(['package.json', 'README.md', 'console.html', 'console-v2.html']);
let bytes = 0;
for (const name of readdirSync(source)) {
  if (skip.has(name) || name.endsWith('.d.ts') || name.endsWith('.map')) continue;
  const from = join(source, name);
  if (!statSync(from).isFile()) continue;
  cpSync(from, join(target, name));
  bytes += statSync(from).size;
}
writeFileSync(marker, version);
console.log(`[pyodide] Kern ${version} nach public/pyodide kopiert (${(bytes / 1024 / 1024).toFixed(1)} MB).`);
console.log('[pyodide] Vollständige Offline-Distribution: node packages/sandbox/scripts/fetch-pyodide.mjs apps/web/public/pyodide');
