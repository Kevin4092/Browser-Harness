/**
 * Shell-Dienst auf Basis von just-bash (simulierte Bash in TypeScript).
 * Der Arbeitsbereich erscheint als `/work`; es gibt keinen Netzwerkzugriff.
 */
import type { PythonService, ShellRunOptions, ShellRunResult, ShellService } from '@bh/agent-core';
import { Bash, InMemoryFs, MountableFs, defineCommand, getCommandNames } from 'just-bash';
import { type ChangedFile, WorkFsAdapter } from './shell-fs.js';
import type { PythonRunOptionsEx } from './python-types.js';

export interface ShellServiceOptions {
  /** Wenn gesetzt, werden `python`/`python3` an diesen Dienst weitergereicht */
  python?: PythonService;
  /** Standard-Zeitlimit pro Aufruf (Standard 30 s) */
  defaultTimeoutMs?: number;
  /** Maximale Ausgabegröße in Zeichen (Standard 1 Mio.) */
  maxOutputChars?: number;
}

const DEFAULT_TIMEOUT = 30_000;

function normalizeCwd(cwd?: string): string {
  const parts: string[] = [];
  for (const seg of (cwd ?? '').replace(/\\/g, '/').replace(/^\/?work\b/, '').split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return parts.join('/');
}

/** ByteString (latin1-förmig) → Text (UTF-8) */
function stdinText(stdin: unknown): string {
  const s = String(stdin ?? '');
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i) & 0xff;
  return new TextDecoder().decode(bytes);
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}\n… [Ausgabe nach ${max} Zeichen abgeschnitten]` : text;
}

export function createShellService(options: ShellServiceOptions = {}): ShellService {
  const python = options.python;
  const maxOut = options.maxOutputChars ?? 1_000_000;

  function commandNames(): string[] {
    const names = new Set(getCommandNames().filter((n) => n !== 'curl' && n !== 'sqlite3'));
    if (python) {
      names.add('python');
      names.add('python3');
    }
    return [...names].sort();
  }

  return {
    commands: commandNames,

    async run(command: string, run: ShellRunOptions): Promise<ShellRunResult> {
      const started = Date.now();
      const adapter = new WorkFsAdapter(run.fs, run.readOnly ?? false);
      const external: ChangedFile[] = [];
      const timeoutMs = run.timeoutMs ?? options.defaultTimeoutMs ?? DEFAULT_TIMEOUT;

      const fs = new MountableFs({ base: new InMemoryFs() });
      fs.mount('/work', adapter);
      const cwdRel = normalizeCwd(run.cwd);
      const cwd = cwdRel ? `/work/${cwdRel}` : '/work';

      const custom = python
        ? ['python', 'python3'].map((name) =>
            defineCommand(name, async (args, ctx) => {
              let code: string | undefined;
              let scriptArgs: string[] = [];
              let scriptPath: string | undefined;
              const rest = [...args];
              while (rest.length && rest[0]!.startsWith('-') && rest[0] !== '-') {
                const flag = rest.shift()!;
                if (flag === '-c') {
                  code = rest.shift();
                  scriptArgs = rest.splice(0);
                  if (code === undefined) return { stdout: '', stderr: 'python: Option -c braucht ein Argument\n', exitCode: 2 };
                } else if (flag === '-u' || flag === '-B' || flag === '-E' || flag === '-s' || flag === '-S') {
                  // ohne Wirkung
                } else if (flag === '--version' || flag === '-V') {
                  return { stdout: 'Python 3 (Pyodide)\n', stderr: '', exitCode: 0 };
                } else {
                  return { stdout: '', stderr: `python: Option ${flag} wird nicht unterstützt\n`, exitCode: 2 };
                }
              }
              if (code === undefined) {
                const target = rest.shift();
                if (target === undefined || target === '-') code = stdinText(ctx.stdin);
                else {
                  scriptPath = target;
                  try {
                    code = await ctx.fs.readFile(ctx.fs.resolvePath(ctx.cwd, target));
                  } catch {
                    return { stdout: '', stderr: `python: Datei '${target}' nicht gefunden\n`, exitCode: 2 };
                  }
                  scriptArgs = rest;
                }
              }
              const cwdNow = normalizeCwd(ctx.cwd);
              const pyOptions: PythonRunOptionsEx = {
                fs: run.fs,
                readOnly: run.readOnly,
                timeoutMs: Math.max(1000, timeoutMs - (Date.now() - started)),
                signal: run.signal,
                cwd: cwdNow,
                argv: [scriptPath ?? (code === undefined ? '' : '-c'), ...scriptArgs],
              };
              const r = await python.run(code, pyOptions);
              if (r.changedFiles) external.push(...r.changedFiles);
              // Wie echtes `python -c`: der Wert des letzten Ausdrucks wird nicht ausgegeben.
              const stdout = r.stdout;
              const stderr = r.stderr + (r.error ? `${r.error}\n` : '');
              return { stdout, stderr, exitCode: r.error ? 1 : 0, stdoutKind: 'text' };
            }),
          )
        : [];

      const bash = new Bash({
        fs,
        cwd,
        env: { HOME: '/work', PWD: cwd, USER: 'agent', LANG: 'de_DE.UTF-8' },
        customCommands: custom,
        executionLimits: {
          maxLoopIterations: 100_000,
          maxCommandCount: 50_000,
          maxCallDepth: 100,
          maxExecutionTimeMs: timeoutMs,
          maxOutputSize: 8 * 1024 * 1024,
        },
        // Netzwerk bleibt aus: weder `network` noch `fetch` konfiguriert.
      });

      const signals: AbortSignal[] = [AbortSignal.timeout(timeoutMs)];
      if (run.signal) signals.push(run.signal);
      const signal = AbortSignal.any(signals);

      let stdout = '';
      let stderr = '';
      let exitCode = 0;
      try {
        const r = await bash.exec(command, { cwd, signal });
        stdout = r.stdout;
        stderr = r.stderr;
        exitCode = r.exitCode;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        stderr += `${signal.aborted ? (run.signal?.aborted ? 'Abgebrochen.' : `Zeitüberschreitung nach ${timeoutMs} ms.`) : msg}\n`;
        exitCode = signal.aborted ? 124 : 1;
      }

      const changes = await adapter.changes();
      // Änderungen durch python-Aufrufe ergänzen (Duplikate nach Pfad zusammenführen)
      const merged = new Map<string, ChangedFile>();
      for (const c of [...external, ...changes]) {
        const prev = merged.get(c.path);
        if (!prev) merged.set(c.path, c);
        else if (prev.change === 'created' && c.change === 'deleted') merged.delete(c.path);
        else if (prev.change === 'created') merged.set(c.path, prev);
        else if (c.change === 'deleted') merged.set(c.path, c);
        else if (prev.change === 'deleted') merged.set(c.path, { path: c.path, change: 'modified' });
      }
      const changedFiles = [...merged.values()];

      return {
        stdout: clip(stdout, maxOut),
        stderr: clip(stderr, maxOut),
        exitCode,
        changedFiles: changedFiles.length ? changedFiles : undefined,
        durationMs: Date.now() - started,
      };
    },
  };
}
