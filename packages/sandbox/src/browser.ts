/**
 * Python im Browser: Pyodide in einem eigenen Web Worker.
 * Die Pyodide-Dateien (pyodide.mjs, pyodide.asm.wasm, pyodide-lock.json, Pakete,
 * optional wheels/) müssen vom eigenen Server unter `indexURL` ausgeliefert werden.
 */
import { type PythonServiceConfig, type PythonServiceHandle, type PythonWorkerHandle, createPythonService } from './python-service.js';

export interface BrowserPythonOptions
  extends Pick<PythonServiceConfig, 'packages' | 'defaultTimeoutMs' | 'maxFileBytes' | 'maxTotalBytes' | 'maxOutputChars'> {
  /** Ordner der Pyodide-Distribution, z. B. "/pyodide/" */
  indexURL: string;
}

function wrap(worker: Worker): PythonWorkerHandle {
  return {
    postMessage: (msg, transfer) => worker.postMessage(msg, transfer ?? []),
    terminate: () => worker.terminate(),
    onMessage: (cb) => worker.addEventListener('message', (e) => cb(e.data)),
    onFailure: (cb) => {
      worker.addEventListener('error', (e) => cb(e.message || 'Worker-Fehler'));
      worker.addEventListener('messageerror', () => cb('Nachricht konnte nicht gelesen werden'));
    },
  };
}

export function createBrowserPythonService(options: BrowserPythonOptions): PythonServiceHandle {
  const { indexURL, ...rest } = options;
  return createPythonService({
    ...rest,
    indexURL,
    spawn: () => wrap(new Worker(new URL('./python.worker.ts', import.meta.url), { type: 'module' })),
  });
}
