# @bh/sandbox

Code-Ausführung für den Agent: **Python** (Pyodide) und eine **simulierte Bash** (just-bash).
Beide arbeiten auf dem abstrakten `FileSystem` aus `@bh/fs`; der Arbeitsbereich erscheint als `/work`.

## Einstiege

| Import | Inhalt |
|---|---|
| `@bh/sandbox` | `createShellService`, `createBrowserPythonService`, `createPythonService` (generisch) |
| `@bh/sandbox/node` | `createNodePythonService` (Python in `worker_threads`, für Tests/Evals) |

```ts
import { createShellService, createBrowserPythonService } from '@bh/sandbox';

const python = createBrowserPythonService({ indexURL: '/pyodide/' });
const shell = createShellService({ python }); // `python`/`python3` in der Shell nutzen denselben Dienst
```

## Python

- Pyodide läuft in einem eigenen Web Worker (`src/python.worker.ts`, per
  `new Worker(new URL('./python.worker.ts', import.meta.url), { type: 'module' })`).
- Vor jedem Lauf wird der Arbeitsbereich **inkrementell** nach `/work` gespiegelt (nur Dateien mit
  geänderter Größe/Änderungszeit). Grenzen: Einzeldatei 50 MB, gesamt 300 MB; `node_modules`, `.git`,
  `.papierkorb` u. a. (`DEFAULT_IGNORE` aus `@bh/fs`) werden nicht übernommen.
- Nach dem Lauf werden neue/geänderte/gelöschte Dateien ins `FileSystem` zurückgeschrieben und als
  `changedFiles` gemeldet. Bei `readOnly` wird nichts geschrieben; stattdessen steht ein
  Hinweis („Nur-Lese-Modus …“) in `error`.
- Zeitlimit und Abbruch (`signal`) beenden den Worker; der nächste Lauf startet ihn neu (Paketcache bleibt im Browser-Cache).
- Pro Dienst-Instanz läuft ein Lauf nach dem anderen. Der Spiegelzustand gilt pro `FileSystem`-Objekt:
  bei jedem neuen Objekt (z. B. frisch gebautes `MountFs`) wird `/work` neu aufgebaut — deshalb dieselbe Instanz je Sitzung wiederverwenden.
- Pakete werden bei Bedarf geladen (`loadPackagesFromImports`): numpy, pandas, matplotlib, openpyxl, lxml.
  `python-docx`, `python-pptx`, `XlsxWriter` kommen als Wheels aus `<indexURL>/wheels/` (per micropip),
  Rückfall PyPI. matplotlib läuft mit Backend `Agg`; offene Figuren landen als PNG-Data-URLs in `images`.
- Erweiterte Optionen (`PythonRunOptionsEx`): `cwd` (relativ zum Arbeitsbereich), `argv`.

### Pyodide-Dateien bereitstellen (Offline-Betrieb)

```bash
node packages/sandbox/scripts/fetch-pyodide.mjs apps/web/public/pyodide
```

Lädt `pyodide-<Version>.tar.bz2` (Version = installierte npm-Version) von GitHub, entpackt sie in den
Zielordner und holt die Wheels für python-docx, python-pptx und XlsxWriter von PyPI nach
`<ziel>/wheels/` (inkl. `manifest.json`). Danach alles vom eigenen Server unter z. B. `/pyodide/`
ausliefern; `wasm` mit `application/wasm`. Es wird kein CDN verwendet.

### Vite

Der Worker wird über `new URL(..., import.meta.url)` eingebunden; Pyodide selbst wird zur Laufzeit per
`import(indexURL + 'pyodide.mjs')` geladen und gehört daher **nicht** ins Bundle. Nötig:

```ts
export default defineConfig({
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['@bh/sandbox'] }, // damit new URL(..., import.meta.url) im Dev-Server stimmt
});
```

Der Pyodide-Ordner liegt unter `public/` (oder wird anders statisch ausgeliefert). Die CSP muss für den
Worker `script-src 'self' 'wasm-unsafe-eval'` erlauben und `connect-src 'self'`.

## Shell

`createShellService({ python? })` nutzt just-bash mit einem Adapter von `FileSystem` auf dessen
`IFileSystem` (eingehängt unter `/work`, cwd = `/work` bzw. `/work/<cwd>`). Kein Netzwerk
(`curl` ist nicht registriert), Grenzen für Schleifen, Befehle, Ausgabe und Laufzeit. `readOnly`
weist Schreibzugriffe mit „Nur-Lese-Modus“ ab; berührte Dateien erscheinen in `changedFiles`.
Mit `python` werden `python`/`python3` (`-c`, Skriptdatei, `-` für stdin) an den `PythonService`
weitergereicht. Außerhalb von `/work` gibt es nur ein flüchtiges Speicher-Dateisystem (z. B. `/tmp`).

## Tests

`npx vitest run packages/sandbox` — Python-Tests laufen mit dem Pyodide-Kern aus `node_modules`;
Paket-Tests (numpy, pandas, matplotlib) brauchen den Pyodide-Paketbezug (Netzwerk oder
`indexURL` auf eine volle Distribution) und werden sonst übersprungen.
