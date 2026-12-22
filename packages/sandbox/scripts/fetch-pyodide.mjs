#!/usr/bin/env node
// Lädt die vollständige Pyodide-Distribution (passend zur installierten npm-Version) und
// Wheels für python-docx, python-pptx, XlsxWriter und openpyxl (+ et-xmlfile) in einen Zielordner – für den
// Offline-Betrieb im Firmennetz. Aufruf:
//   node packages/sandbox/scripts/fetch-pyodide.mjs <zielordner>
// Beispiel: node packages/sandbox/scripts/fetch-pyodide.mjs apps/web/public/pyodide
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const target = process.argv[2];
if (!target) {
  console.error('Aufruf: node fetch-pyodide.mjs <zielordner>');
  process.exit(1);
}
const out = resolve(target);

const require = createRequire(import.meta.url);
const pyodideDir = dirname(require.resolve('pyodide'));
const version = JSON.parse(await readFile(join(pyodideDir, 'package.json'), 'utf8')).version;
console.log(`Pyodide ${version} -> ${out}`);

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

async function download(url, file, expected) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const data = Buffer.from(await res.arrayBuffer());
  if (expected && sha256(data) !== expected) throw new Error(`${url}: Prüfsumme stimmt nicht`);
  await writeFile(file, data);
}

/**
 * Prüft die entpackte Distribution gegen das npm-Paket: Dessen Inhalt sichert package-lock.json ab, und seine
 * pyodide-lock.json nennt die Prüfsumme jedes Python-Pakets. Was dort nicht vorkommt, wird nicht übernommen.
 */
async function verified(dir) {
  const lock = JSON.parse(await readFile(join(pyodideDir, 'pyodide-lock.json'), 'utf8'));
  const sums = new Map(Object.values(lock.packages).map((p) => [p.file_name, p.sha256]));
  const good = [];
  const unknown = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const data = await readFile(join(dir, entry.name));
    const npmFile = join(pyodideDir, entry.name);
    const expected = sums.get(entry.name) ?? (existsSync(npmFile) ? sha256(await readFile(npmFile)) : undefined);
    if (!expected) unknown.push(entry.name);
    else if (sha256(data) !== expected) throw new Error(`Prüfsumme von ${entry.name} stimmt nicht mit dem npm-Paket pyodide überein`);
    else good.push(entry.name);
  }
  if (unknown.length) console.log(`Nicht übernommen, weil ohne Prüfsumme: ${unknown.join(', ')}`);
  return good;
}

/** Reine Python-Pakete von PyPI, fest auf Version und Prüfsumme */
const WHEELS = [
  { pkg: 'python-docx', version: '1.2.0', file: 'python_docx-1.2.0-py3-none-any.whl', sha256: '3fd478f3250fbbbfd3b94fe1e985955737c145627498896a8a6bf81f4baf66c7' },
  { pkg: 'python-pptx', version: '1.0.2', file: 'python_pptx-1.0.2-py3-none-any.whl', sha256: '160838e0b8565a8b1f67947675886e9fea18aa5e795db7ae531606d68e785cba' },
  { pkg: 'XlsxWriter', version: '3.3.7', file: 'xlsxwriter-3.3.7-py3-none-any.whl', sha256: '84de3a3305e003b4d5a8dfaa48af9b62dc0f3c8a216bda967d032e9e6ec738ae' },
  { pkg: 'openpyxl', version: '3.1.5', file: 'openpyxl-3.1.5-py2.py3-none-any.whl', sha256: '5282c12b107bffeef825f4617dc029afaf41d0ea60823bbb665ef3079dc79de2' },
  { pkg: 'et-xmlfile', version: '2.0.0', file: 'et_xmlfile-2.0.0-py3-none-any.whl', sha256: '7a91720bc756843502c3b7504c77b8fe44217c85c537d85037f0f536151b2caa' },
];

const tmp = await mkdtemp(join(tmpdir(), 'pyodide-'));
try {
  // 1) Vollständige Distribution (Kern + Pakete wie numpy, pandas, matplotlib, openpyxl, lxml ...)
  const archive = join(tmp, `pyodide-${version}.tar.bz2`);
  const url = `https://github.com/pyodide/pyodide/releases/download/${version}/pyodide-${version}.tar.bz2`;
  console.log(`Lade ${url} (mehrere hundert MB) ...`);
  await download(url, archive);
  console.log('Entpacke ...');
  const tar = spawnSync('tar', ['-xjf', archive, '-C', tmp], { stdio: 'inherit' });
  if (tar.status !== 0) throw new Error('tar konnte das Archiv nicht entpacken (ist `tar` mit bzip2 installiert?)');
  const extracted = join(tmp, 'pyodide'); // das Archiv enthält den Ordner "pyodide/"
  if (!existsSync(join(extracted, 'pyodide.mjs'))) throw new Error('Unerwarteter Archivaufbau: pyodide/pyodide.mjs fehlt');
  await mkdir(out, { recursive: true });
  for (const name of await verified(extracted)) {
    const dest = join(out, name);
    await rm(dest, { recursive: true, force: true });
    // cp statt rename: Temp-Ordner und Ziel liegen oft auf verschiedenen Laufwerken
    const cp = spawnSync('cp', ['-R', join(extracted, name), dest], { stdio: 'inherit' });
    if (cp.status !== 0) throw new Error(`Kopieren von ${name} fehlgeschlagen`);
  }

  // 2) Wheels, die nicht in Pyodide enthalten sind (reine Python-Pakete von PyPI)
  const wheelsDir = join(out, 'wheels');
  await mkdir(wheelsDir, { recursive: true });
  const wheels = [];
  for (const { pkg, version: v, file, sha256: sum } of WHEELS) {
    const res = await fetch(`https://pypi.org/pypi/${pkg}/${v}/json`);
    if (!res.ok) throw new Error(`PyPI: ${pkg} ${v}: HTTP ${res.status}`);
    const f = (await res.json()).urls.find((u) => u.filename === file);
    if (!f) throw new Error(`${file} gibt es bei PyPI nicht mehr`);
    console.log(`Lade ${file}`);
    await download(f.url, join(wheelsDir, file), sum);
    wheels.push(file);
  }
  // Der Python-Worker liest wheels/manifest.json, um die Dateinamen zu finden
  await writeFile(join(wheelsDir, 'manifest.json'), JSON.stringify({ pyodide: version, wheels }, null, 2));
  console.log(`Fertig. Mit indexURL "/pyodide/" ausliefern (Wheels: ${wheels.join(', ')}).`);
} finally {
  await rm(tmp, { recursive: true, force: true });
}
