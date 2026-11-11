import react from '@vitejs/plugin-react';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { defineConfig } from 'vite';

/**
 * Office lädt Add-ins nur über HTTPS. Für die Entwicklung die Zertifikate von
 * `npx office-addin-dev-certs install` (liegen in ~/.office-addin-dev-certs) verwenden;
 * eigene Pfade über BH_HTTPS_KEY / BH_HTTPS_CERT. Ohne Zertifikat läuft der Dev-Server
 * über HTTP — dann funktioniert nur der Demo-Modus im normalen Browser.
 */
function httpsOptions() {
  const dir = join(homedir(), '.office-addin-dev-certs');
  const key = process.env.BH_HTTPS_KEY ?? join(dir, 'localhost.key');
  const cert = process.env.BH_HTTPS_CERT ?? join(dir, 'localhost.crt');
  if (existsSync(key) && existsSync(cert)) return { key: readFileSync(key), cert: readFileSync(cert) };
  console.warn(
    '\n[office-addin] Kein HTTPS-Zertifikat gefunden. Office verlangt HTTPS für Add-ins.\n' +
      '  Einrichten:  npx office-addin-dev-certs install\n' +
      '  Danach den Dev-Server neu starten. Bis dahin: nur Demo-Modus im Browser (http://localhost:5181/office/).\n',
  );
  return undefined;
}

const GATEWAY = process.env.BH_GATEWAY ?? 'http://localhost:8787';

export default defineConfig({
  base: '/office/',
  plugins: [react()],
  server: {
    port: 5181,
    strictPort: true,
    https: httpsOptions(),
    proxy: {
      '/api': { target: GATEWAY, changeOrigin: true },
      '/v1': { target: GATEWAY, changeOrigin: true },
      '/auth': { target: GATEWAY, changeOrigin: true },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      input: {
        index: resolve(import.meta.dirname, 'index.html'),
        'login-done': resolve(import.meta.dirname, 'login-done.html'),
        commands: resolve(import.meta.dirname, 'commands.html'),
      },
    },
  },
});
