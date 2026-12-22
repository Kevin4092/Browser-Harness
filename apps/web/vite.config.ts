import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));
const GATEWAY = process.env.BH_GATEWAY_URL ?? 'http://localhost:8787';

function pyodideVersion(): string {
  try {
    const pkg = join(here, '../../node_modules/pyodide/package.json');
    return JSON.parse(readFileSync(pkg, 'utf8')).version as string;
  } catch {
    return '';
  }
}

/**
 * Nur in der Entwicklung: Pyodide-Dateien, die nicht unter public/pyodide/ liegen
 * (z. B. openpyxl aus der vollständigen Distribution), werden vom CDN nachgeladen.
 * In Produktion liefert das Gateway die vollständige Distribution aus (fetch-pyodide).
 */
function pyodideDevFallback(): Plugin {
  const version = pyodideVersion();
  return {
    name: 'bh-pyodide-dev-fallback',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url ?? '';
        if (!url.startsWith('/pyodide/') || !version) return next();
        const rel = decodeURIComponent(url.split('?')[0]!.slice('/pyodide/'.length));
        if (rel.includes('..')) return next();
        if (existsSync(resolve(here, 'public/pyodide', rel))) return next();
        if (rel.startsWith('wheels/')) {
          res.statusCode = 404;
          res.end('nicht vorhanden');
          return;
        }
        res.statusCode = 302;
        res.setHeader('Location', `https://cdn.jsdelivr.net/pyodide/v${version}/full/${rel}`);
        res.end();
      });
    },
  };
}

const proxy = Object.fromEntries(
  ['/api', '/v1', '/auth', '/sandbox', '/office-editor', '/schriften'].map((p) => [
    p,
    {
      target: GATEWAY,
      // Host-Kopf unverändert lassen: Das Gateway prüft bei schreibenden Anfragen, ob Origin und Host übereinstimmen.
      changeOrigin: false,
      ws: false,
    },
  ]),
);

export default defineConfig({
  plugins: [react(), pyodideDevFallback()],
  server: {
    port: 5180,
    strictPort: true,
    proxy,
  },
  preview: {
    port: 5181,
    strictPort: true,
    proxy,
  },
  worker: { format: 'es' },
  optimizeDeps: {
    exclude: ['@bh/sandbox', 'pyodide'],
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 4000,
  },
});
