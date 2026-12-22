import type { PythonRunOptions, PythonRunResult, PythonService, Services } from '@bh/agent-core';
import { createDocumentService } from '@bh/documents';
import { createShellService } from '@bh/sandbox';
import { createNodePythonService, type PythonServiceHandle } from '@bh/sandbox/node';

export interface EvalServices {
  services: Services;
  dispose(): void;
}

/**
 * Python (Pyodide in Node) startet erst beim ersten Aufruf — die meisten Aufgaben brauchen es nicht.
 * Ein Dienst gehört zu genau einer Bahn (ein Lauf zur Zeit), damit Läufe sich nicht blockieren.
 */
class LazyPython implements PythonService {
  private handle: PythonServiceHandle | null = null;
  private ready: Promise<void> | null = null;

  constructor(private packages: string[]) {}

  async run(code: string, options: PythonRunOptions): Promise<PythonRunResult> {
    if (!this.handle) {
      this.handle = createNodePythonService({ packages: this.packages, network: this.packages.length > 0 });
      this.ready = this.handle.warmup().catch(() => undefined);
    }
    await this.ready;
    return this.handle.run(code, options);
  }

  dispose(): void {
    this.handle?.dispose();
    this.handle = null;
  }
}

const documents = createDocumentService();

export function getDocumentService() {
  return documents;
}

/**
 * Dokumentdienst, Shell (mit python3) und Node-Python für einen Lauf.
 * `pythonPackages`: leer = nur die Standardbibliothek (offline, deterministisch);
 * sonst Pyodide-Pakete wie "pandas", "openpyxl", "python-docx" (werden ggf. aus dem Netz geladen).
 */
export function createEvalServices(pythonPackages: string[] = []): EvalServices {
  const python = new LazyPython(pythonPackages);
  return {
    services: { documents, python, shell: createShellService({ python }) },
    dispose: () => python.dispose(),
  };
}
