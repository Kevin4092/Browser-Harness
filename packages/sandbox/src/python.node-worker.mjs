// Eigener Prozess für Python in Node: gleicher Pyodide-Kern wie im Browser. Gestartet wird er von
// node.ts mit dem Berechtigungsmodell von Node (--permission): kein Schreiben, kein Lesen außerhalb der
// Pyodide-Dateien, keine weiteren Programme, ab Node 25 auch kein Netz.
import { constants } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createPythonHost } from './python.core.mjs';

// Pyodide fragt darüber nur Konstanten ab; mehr gibt es hier nicht
process.binding = () => ({ fs: constants });
const send = process.send.bind(process);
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

process.on('message', async (msg) => {
  try {
    if (msg.type === 'init') {
      // Signale an andere Programme deckt das Berechtigungsmodell nicht ab
      for (const name of ['kill', '_kill', '_debugProcess', 'send', '_linkedBinding']) {
        try {
          Object.defineProperty(process, name, { value: undefined, writable: false, configurable: false });
        } catch {
          /* nicht vorhanden */
        }
      }
      const { loadPyodide } = await import('pyodide');
      host = createPythonHost({
        loadPyodide: (o) => loadPyodide(process.argv[2] ? { ...o, packageCacheDir: process.argv[2] } : o),
        indexURL: msg.indexURL,
        packages: msg.packages,
        fetchBytes,
        post: (m) => send(m),
      });
    }
    if (!host) throw new Error('Python-Prozess nicht initialisiert');
    await host.handle(msg);
  } catch (err) {
    send({ type: msg?.type === 'init' ? 'init-error' : 'done', id: msg?.id, error: String(err?.stack ?? err), changes: [], dirsCreated: [], dirsRemoved: [] });
  }
});
// Endet das Hauptprogramm, endet auch dieser Prozess
process.on('disconnect', () => process.exit(0));
