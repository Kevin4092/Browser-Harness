/**
 * Web Worker für Pyodide (Browser). Wird von `createBrowserPythonService` per
 * `new Worker(new URL('./python.worker.ts', import.meta.url), { type: 'module' })` gestartet.
 * Die Pyodide-Dateien kommen vom eigenen Server (indexURL), nie von einem festen CDN.
 */
import { lockNetwork } from './lock-network';
import { createPythonHost } from './python.core.mjs';

const ctx = self as unknown as {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent) => void) | null;
  location: { href: string };
};

let host: ReturnType<typeof createPythonHost> | null = null;

async function fetchBytes(url: string): Promise<Uint8Array | null> {
  try {
    const r = await fetch(url);
    if (!r.ok) return null;
    return new Uint8Array(await r.arrayBuffer());
  } catch {
    return null;
  }
}

ctx.onmessage = async (e: MessageEvent) => {
  const msg = e.data;
  try {
    if (msg.type === 'init') {
      let base = new URL(msg.indexURL, ctx.location.href).href;
      if (!base.endsWith('/')) base += '/';
      // Vor dem Laden: Pyodide und jedes Python-Skript sehen nur noch das eingeschränkte Netz
      lockNetwork(self, base);
      const mod = await import(/* @vite-ignore */ `${base}pyodide.mjs`);
      host = createPythonHost({
        loadPyodide: mod.loadPyodide,
        indexURL: base,
        packages: msg.packages,
        fetchBytes,
        post: (m, t) => ctx.postMessage(m, t),
      });
    }
    if (!host) throw new Error('Python-Worker nicht initialisiert');
    await host.handle(msg);
  } catch (err) {
    ctx.postMessage({ type: msg?.type === 'init' ? 'init-error' : 'done', id: msg?.id, error: String((err as Error)?.stack ?? err), changes: [], dirsCreated: [], dirsRemoved: [] });
  }
};
