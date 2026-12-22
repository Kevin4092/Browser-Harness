import type { FileSystem } from '@bh/fs';
import type { HookDef, HookEvent } from '@bh/model-client';
import type { Services } from './services.js';

export interface HookOutcome {
  /** Exit-Code 2: Aktion blockieren, Begründung an das Modell */
  blocked?: string;
  /** stdout bei Exit 0 (Kontext für UserPromptSubmit/SessionStart/PostToolUse) */
  context?: string;
  /** Fehler/Warnungen anderer Exit-Codes */
  warnings: string[];
  ran: { hook: HookDef; exitCode: number; durationMs: number }[];
}

const MARK = '__BH_EXIT__=';

function b64(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function pythonWrapper(script: string, inputJson: string): string {
  return `import sys, io, json, base64
_raw = base64.b64decode('${b64(inputJson)}').decode('utf-8')
HOOK_INPUT = json.loads(_raw)
sys.stdin = io.StringIO(_raw)
_bh_code = 0
try:
    exec(compile(base64.b64decode('${b64(script)}').decode('utf-8'), '<hook>', 'exec'), {'__name__': '__main__', 'HOOK_INPUT': HOOK_INPUT})
except SystemExit as _e:
    if isinstance(_e.code, int):
        _bh_code = _e.code
    elif _e.code is not None:
        print(_e.code, file=sys.stderr)
        _bh_code = 1
except Exception as _e:
    import traceback
    traceback.print_exc()
    _bh_code = 1
print('${MARK}' + str(_bh_code), file=sys.stderr)
`;
}

function shellWrapper(script: string, inputJson: string): string {
  const eof = 'BH_HOOK_EOF_' + Math.random().toString(36).slice(2, 8);
  return `cat > /tmp/hook-input.json <<'${eof}'\n${inputJson}\n${eof}\nexport HOOK_INPUT=/tmp/hook-input.json\n{\n${script}\n} < /tmp/hook-input.json`;
}

/**
 * Führt Hooks in der Sandbox aus (Shell oder Python). Eingabe als JSON auf stdin
 * (Python zusätzlich als Variable HOOK_INPUT). Exit 2 blockiert, stdout ergänzt Kontext.
 */
export class HookRunner {
  constructor(
    private services: Services,
    private getHooks: () => HookDef[],
  ) {}

  hooksFor(event: HookEvent, toolName?: string): HookDef[] {
    return this.getHooks().filter((h) => {
      if (h.event !== event) return false;
      if (!h.matcher || !toolName) return true;
      try {
        return new RegExp(`^(?:${h.matcher})$`).test(toolName);
      } catch {
        return h.matcher === toolName;
      }
    });
  }

  async run(event: HookEvent, payload: Record<string, unknown>, opts: { fs: FileSystem | ((hook: HookDef) => FileSystem); readOnly: boolean; signal?: AbortSignal; toolName?: string }): Promise<HookOutcome> {
    const hooks = this.hooksFor(event, opts.toolName);
    const out: HookOutcome = { warnings: [], ran: [] };
    if (!hooks.length) return out;
    const input = JSON.stringify({ hook_event_name: event, ...payload });
    const contexts: string[] = [];
    for (const hook of hooks) {
      const start = Date.now();
      const fs = typeof opts.fs === 'function' ? opts.fs(hook) : opts.fs;
      const timeoutMs = Math.min((hook.timeoutSeconds ?? 30) * 1000, 300_000);
      let exitCode = 0;
      let stdout = '';
      let stderr = '';
      try {
        if (hook.language === 'python') {
          if (!this.services.python) throw new Error('Python ist nicht verfügbar.');
          const r = await this.services.python.run(pythonWrapper(hook.script, input), { fs, readOnly: opts.readOnly, timeoutMs, signal: opts.signal });
          stdout = r.stdout;
          stderr = r.stderr;
          const m = stderr.lastIndexOf(MARK);
          if (m >= 0) {
            exitCode = Number(stderr.slice(m + MARK.length).trim()) || 0;
            stderr = stderr.slice(0, m);
          } else if (r.error) {
            exitCode = 1;
            stderr += r.error;
          }
        } else {
          if (!this.services.shell) throw new Error('Die Shell ist nicht verfügbar.');
          const r = await this.services.shell.run(shellWrapper(hook.script, input), { fs, readOnly: opts.readOnly, timeoutMs, signal: opts.signal });
          stdout = r.stdout;
          stderr = r.stderr;
          exitCode = r.exitCode;
        }
      } catch (e) {
        exitCode = 1;
        stderr = (e as Error).message;
      }
      out.ran.push({ hook, exitCode, durationMs: Date.now() - start });
      const label = hook.source ? ` (${hook.source})` : '';
      if (exitCode === 2) {
        out.blocked = (stderr.trim() || stdout.trim() || `Hook${label} hat die Aktion blockiert.`).slice(0, 4000);
        break;
      }
      if (exitCode === 0) {
        if (stdout.trim()) contexts.push(stdout.trim().slice(0, 4000));
      } else {
        out.warnings.push(`Hook ${event}${label} meldet Fehler (Exit ${exitCode}): ${(stderr || stdout).trim().slice(0, 500)}`);
      }
    }
    if (contexts.length) out.context = contexts.join('\n');
    return out;
  }
}
