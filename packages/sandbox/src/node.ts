/**
 * Python in Node (Befehlszeile, Tests, Evaluationen): derselbe Pyodide-Kern in einem eigenen Prozess,
 * damit Zeitlimit und Abbruch (Prozess beenden) wie im Browser funktionieren.
 *
 * Pyodide ist in Node keine Sandbox: Über das Modul `js` erreicht ein Skript Node selbst. Deshalb läuft
 * der Prozess mit dem Berechtigungsmodell von Node, ohne Umgebungsvariablen und ohne Schreibrechte.
 * Das Netz sperrt Node erst ab Version 25.
 * Eigener Einstieg `@bh/sandbox/node`, damit Node-Module nicht im Browser-Bundle landen.
 */
import { type ChildProcess, fork } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type PythonServiceConfig, type PythonServiceHandle, type PythonWorkerHandle, createPythonService } from './python-service.js';

export interface NodePythonOptions
  extends Pick<PythonServiceConfig, 'packages' | 'defaultTimeoutMs' | 'maxFileBytes' | 'maxTotalBytes' | 'maxOutputChars'> {
  /** Ordner der Pyodide-Distribution (Standard: das npm-Paket `pyodide`, nur Kern ohne Pakete) */
  indexURL?: string;
  /**
   * Fehlende Pakete aus dem Netz nachladen (Tests, Evaluationen). Damit ist das Netz auch für den
   * Python-Code offen, also nie für Aufträge mit fremden Dateien.
   */
  network?: boolean;
}

interface PythonProcess {
  child: ChildProcess;
  /** Ordner für nachgeladene Pakete löschen */
  clean(): void;
}

function wrap({ child, clean }: PythonProcess): PythonWorkerHandle {
  return {
    // Beim Beenden kann eine Nachricht ins Leere gehen; das meldet dann `exit`
    postMessage: (msg) => void child.send(msg as object, () => undefined),
    terminate: () => {
      child.kill('SIGKILL');
      clean();
    },
    onMessage: (cb) => void child.on('message', cb),
    onFailure: (cb) => {
      child.on('error', (e) => cb(e.message));
      child.on('exit', (code, signal) => cb(`Python-Prozess beendet (${signal ?? `Code ${code}`})`));
    },
  };
}

/** Schalter des Berechtigungsmodells: lesen nur dort, wo Pyodide und dieser Kern liegen */
export function pythonProcessFlags(indexURL: string, cache?: string): string[] {
  const src = dirname(fileURLToPath(import.meta.url));
  const pyodide = dirname(createRequire(import.meta.url).resolve('pyodide'));
  const dirs = new Set([src, pyodide, indexURL.replace(/\/$/, '')].flatMap((d) => [d, realpathSync(d)]));
  if (cache) dirs.add(cache);
  const flags = ['--permission', ...[...dirs].map((d) => `--allow-fs-read=${join(d, '*')}`), '--no-warnings'];
  if (cache) {
    flags.push(`--allow-fs-write=${join(cache, '*')}`);
    if (process.allowedNodeEnvironmentFlags.has('--allow-net')) flags.push('--allow-net');
  }
  return flags;
}

function spawnPython(indexURL: string, network: boolean): PythonProcess {
  // Nachgeladene Pakete legt Pyodide in einem Ordner ab, der mit dem Prozess verschwindet
  const cache = network ? realpathSync(mkdtempSync(join(tmpdir(), 'bh-pyodide-'))) : undefined;
  const child = fork(fileURLToPath(new URL('./python.node-worker.mjs', import.meta.url)), cache ? [cache] : [], {
    execArgv: pythonProcessFlags(indexURL, cache),
    env: {},
    serialization: 'advanced',
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const clean = () => {
    if (cache) rmSync(cache, { recursive: true, force: true, maxRetries: 3 });
  };
  if (cache) {
    // Endet dieses Programm zuerst, kommt das Ende des Python-Prozesses hier nicht mehr an
    const atExit = () => {
      child.kill('SIGKILL');
      clean();
    };
    process.once('exit', atExit);
    child.once('exit', () => {
      process.off('exit', atExit);
      clean();
    });
  }
  return { child, clean };
}

export function defaultNodeIndexURL(): string {
  const require = createRequire(import.meta.url);
  return dirname(require.resolve('pyodide')) + '/';
}

export function createNodePythonService(options: NodePythonOptions = {}): PythonServiceHandle {
  const { indexURL = defaultNodeIndexURL(), network = false, ...rest } = options;
  const dir = indexURL.endsWith('/') ? indexURL : `${indexURL}/`;
  return createPythonService({
    ...rest,
    indexURL: dir,
    spawn: () => wrap(spawnPython(dir, network)),
  });
}

export { createShellService } from './shell.js';
export type { PythonServiceHandle } from './python-service.js';
