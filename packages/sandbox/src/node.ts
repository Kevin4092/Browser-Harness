/**
 * Python in Node (Tests, Evaluationen): derselbe Pyodide-Kern in einem worker_thread,
 * damit Zeitlimit und Abbruch (Worker beenden) wie im Browser funktionieren.
 * Eigener Einstieg `@bh/sandbox/node`, damit Node-Module nicht im Browser-Bundle landen.
 */
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { Worker } from 'node:worker_threads';
import { type PythonServiceConfig, type PythonServiceHandle, type PythonWorkerHandle, createPythonService } from './python-service.js';

export interface NodePythonOptions
  extends Pick<PythonServiceConfig, 'packages' | 'defaultTimeoutMs' | 'maxFileBytes' | 'maxTotalBytes' | 'maxOutputChars'> {
  /** Ordner der Pyodide-Distribution (Standard: das npm-Paket `pyodide`, nur Kern ohne Pakete) */
  indexURL?: string;
}

function wrap(worker: Worker): PythonWorkerHandle {
  return {
    postMessage: (msg, transfer) => worker.postMessage(msg, transfer ?? []),
    terminate: () => void worker.terminate(),
    onMessage: (cb) => void worker.on('message', cb),
    onFailure: (cb) => {
      worker.on('error', (e: unknown) => cb(e instanceof Error ? e.message : String(e)));
      worker.on('exit', (code) => cb(`Worker beendet (Code ${code})`));
    },
  };
}

export function defaultNodeIndexURL(): string {
  const require = createRequire(import.meta.url);
  return dirname(require.resolve('pyodide')) + '/';
}

export function createNodePythonService(options: NodePythonOptions = {}): PythonServiceHandle {
  const { indexURL = defaultNodeIndexURL(), ...rest } = options;
  const dir = indexURL.endsWith('/') ? indexURL : `${indexURL}/`;
  return createPythonService({
    ...rest,
    indexURL: dir,
    spawn: () => wrap(new Worker(new URL('./python.node-worker.mjs', import.meta.url))),
  });
}

export { createShellService } from './shell.js';
export type { PythonServiceHandle } from './python-service.js';
