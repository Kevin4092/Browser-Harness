import type { PythonRunOptions } from '@bh/agent-core';

/** Erweiterte Optionen (rückwärtskompatibel zu `PythonRunOptions`), z. B. für den Shell-Befehl `python`. */
export interface PythonRunOptionsEx extends PythonRunOptions {
  /** Arbeitsverzeichnis relativ zum Arbeitsbereich (Standard: Wurzel = /work) */
  cwd?: string;
  /** sys.argv (Standard: ['-c']) */
  argv?: string[];
}
