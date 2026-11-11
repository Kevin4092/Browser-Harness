#!/usr/bin/env node
// Lädt die vollständige Pyodide-Distribution (passend zur installierten npm-Version) und
// Wheels für python-docx, python-pptx, XlsxWriter und openpyxl (+ et-xmlfile) in einen Zielordner – für den
// Offline-Betrieb im Firmennetz. Aufruf:
//   node packages/sandbox/scripts/fetch-pyodide.mjs <zielordner>
// Beispiel: node packages/sandbox/scripts/fetch-pyodide.mjs apps/web/public/pyodide
import { spawnSync } from 'node:child_process';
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

async function download(url, file) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  await writeFile(file, Buffer.from(await res.arrayBuffer()));
}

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
  for (const name of await readdir(extracted)) {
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
  for (const pkg of ['python-docx', 'python-pptx', 'XlsxWriter', 'openpyxl', 'et-xmlfile']) {
    const res = await fetch(`https://pypi.org/pypi/${pkg}/json`);
    if (!res.ok) throw new Error(`PyPI: ${pkg}: HTTP ${res.status}`);
    const meta = await res.json();
    const files = meta.urls.filter((f) => f.packagetype === 'bdist_wheel' && /-py[23](\.py3)?-none-any\.whl$/.test(f.filename));
    if (!files.length) throw new Error(`Kein reines Python-Wheel für ${pkg} gefunden`);
    const f = files[0];
    console.log(`Lade ${f.filename}`);
    await download(f.url, join(wheelsDir, f.filename));
    wheels.push(f.filename);
  }
  // Der Python-Worker liest wheels/manifest.json, um die Dateinamen zu finden
  await writeFile(join(wheelsDir, 'manifest.json'), JSON.stringify({ pyodide: version, wheels }, null, 2));
  console.log(`Fertig. Mit indexURL "/pyodide/" ausliefern (Wheels: ${wheels.join(', ')}).`);
} finally {
  await rm(tmp, { recursive: true, force: true });
}
