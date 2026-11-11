/**
 * @bh/sandbox — Code-Ausführung für den Agent: Python (Pyodide) und simulierte Bash (just-bash).
 *
 * Einstiege:
 *  - `@bh/sandbox`        Shell + Python im Browser (Web Worker)
 *  - `@bh/sandbox/node`   Python in Node (worker_threads) für Tests/Evaluationen
 */
export { createShellService, type ShellServiceOptions } from './shell.js';
export { WorkFsAdapter, type ChangedFile } from './shell-fs.js';
export { createBrowserPythonService, type BrowserPythonOptions } from './browser.js';
export {
  createPythonService,
  DEFAULT_PYTHON_PACKAGES,
  type PythonServiceConfig,
  type PythonServiceHandle,
  type PythonWorkerHandle,
} from './python-service.js';
export type { PythonRunOptionsEx } from './python-types.js';
