// Worker für Node (worker_threads): gleicher Pyodide-Kern wie im Browser.
import { readFile } from 'node:fs/promises';
import { parentPort } from 'node:worker_threads';
import { createPythonHost } from './python.core.mjs';

let host = null;

async function fetchBytes(url) {
  try {
    if (/^https?:/i.test(url)) {
      const r = await fetch(url);
      return r.ok ? new Uint8Array(await r.arrayBuffer()) : null;
    }
    return new Uint8Array(await readFile(url));
  } catch {
    return null;
  }
}

parentPort.on('message', async (msg) => {
  try {
    if (msg.type === 'init') {
      const { loadPyodide } = await import('pyodide');
      host = createPythonHost({
        loadPyodide,
        indexURL: msg.indexURL,
        packages: msg.packages,
        fetchBytes,
        post: (m, t) => parentPort.postMessage(m, t ?? []),
      });
    }
    if (!host) throw new Error('Python-Worker nicht initialisiert');
    await host.handle(msg);
  } catch (err) {
    parentPort.postMessage({ type: msg?.type === 'init' ? 'init-error' : 'done', id: msg?.id, error: String(err?.stack ?? err), changes: [], dirsCreated: [], dirsRemoved: [] });
  }
});
