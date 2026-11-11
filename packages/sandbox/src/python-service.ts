/**
 * Umgebungsunabhängiger Teil des Python-Dienstes: Dateisystem-Brücke (inkrementelle
 * Spiegelung nach /work und Rückschreiben der Änderungen), Zeitlimit, Abbruch,
 * Worker-Lebenszyklus. Wie der Worker erzeugt wird, bestimmt die Umgebung
 * (Browser: Web Worker, Node: worker_threads).
 */
import type { PythonRunResult, PythonService } from '@bh/agent-core';
import { DEFAULT_IGNORE, type FileSystem, isTempOfficeFile } from '@bh/fs';
import type { PythonRunOptionsEx } from './python-types.js';

/** Minimale, von beiden Umgebungen erfüllte Worker-Schnittstelle */
export interface PythonWorkerHandle {
  postMessage(msg: unknown, transfer?: ArrayBuffer[]): void;
  terminate(): void;
  onMessage(cb: (msg: any) => void): void;
  /** Fehler oder unerwartetes Ende des Workers */
  onFailure(cb: (reason: string) => void): void;
}

export interface PythonServiceConfig {
  /** Erzeugt einen neuen Worker (noch nicht initialisiert) */
  spawn(): PythonWorkerHandle;
  /** Ort der Pyodide-Dateien (wird an den Worker weitergegeben) */
  indexURL: string;
  /** Beim Start vorzuladende Pakete */
  packages?: string[];
  /** Standard-Zeitlimit pro Lauf (Standard 120 s, inkl. Paketladen) */
  defaultTimeoutMs?: number;
  /** Einzeldatei-Grenze für die Spiegelung (Standard 50 MB) */
  maxFileBytes?: number;
  /** Gesamtgrenze der gespiegelten Daten (Standard 300 MB) */
  maxTotalBytes?: number;
  /** Maximale Ausgabegröße in Zeichen (Standard 1 Mio.) */
  maxOutputChars?: number;
}

export interface PythonServiceHandle extends PythonService {
  /** Startet Pyodide schon vorab (z. B. beim Öffnen eines Arbeitsordners) */
  warmup(): Promise<void>;
  /** Beendet den Worker */
  dispose(): void;
}

export const DEFAULT_PYTHON_PACKAGES = ['numpy', 'pandas', 'matplotlib', 'openpyxl', 'lxml', 'python-docx', 'python-pptx', 'XlsxWriter'];

type Change = { path: string; change: 'created' | 'modified' | 'deleted' };
interface Sig {
  size: number;
  mtime: number;
}

/** Zustand pro Worker: was liegt schon in dessen /work? */
interface WorkerState {
  handle: PythonWorkerHandle;
  ready: Promise<void>;
  fs: FileSystem | null;
  manifest: Map<string, Sig>;
  dirs: Set<string>;
  /** Dateien, die der Worker (nur-lesend-Lauf) angelegt hat und die beim nächsten Lauf wieder entfernt werden müssen */
  pendingRemove: Set<string>;
  listener: ((msg: any) => void) | null;
  failure: ((reason: string) => void) | null;
}

const MB = 1024 * 1024;

function isIgnoredPath(path: string): boolean {
  return path.split('/').some((seg) => DEFAULT_IGNORE.has(seg) || isTempOfficeFile(seg));
}

function exactBuffer(data: Uint8Array): ArrayBuffer {
  if (data.byteOffset === 0 && data.byteLength === data.buffer.byteLength && data.buffer instanceof ArrayBuffer) return data.buffer;
  return data.slice().buffer as ArrayBuffer;
}

export function createPythonService(config: PythonServiceConfig): PythonServiceHandle {
  const maxFile = config.maxFileBytes ?? 50 * MB;
  const maxTotal = config.maxTotalBytes ?? 300 * MB;
  const maxOut = config.maxOutputChars ?? 1_000_000;
  let state: WorkerState | null = null;
  let nextId = 1;
  let queue: Promise<unknown> = Promise.resolve();

  function killWorker(): void {
    if (!state) return;
    const s = state;
    state = null;
    s.listener = null;
    s.failure = null;
    try {
      s.handle.terminate();
    } catch {
      /* ignorieren */
    }
  }

  function startWorker(): WorkerState {
    const handle = config.spawn();
    const s: WorkerState = {
      handle,
      ready: Promise.resolve(),
      fs: null,
      manifest: new Map(),
      dirs: new Set(),
      pendingRemove: new Set(),
      listener: null,
      failure: null,
    };
    let readyResolve!: () => void;
    let readyReject!: (e: Error) => void;
    s.ready = new Promise<void>((res, rej) => {
      readyResolve = res;
      readyReject = rej;
    });
    s.ready.catch(() => {}); // unbehandelte Ablehnung vermeiden
    handle.onMessage((msg) => {
      if (msg?.type === 'ready') readyResolve();
      else if (msg?.type === 'init-error') readyReject(new Error(String(msg.error)));
      else s.listener?.(msg);
    });
    handle.onFailure((reason) => {
      readyReject(new Error(reason));
      s.failure?.(reason);
      if (state === s) state = null; // beim nächsten Lauf neu starten
    });
    handle.postMessage({ type: 'init', indexURL: config.indexURL, packages: config.packages ?? [] });
    return s;
  }

  async function ensureWorker(signal?: AbortSignal): Promise<WorkerState> {
    if (!state) state = startWorker();
    const s = state;
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => reject(new Error('Abgebrochen.'));
      if (signal?.aborted) return onAbort();
      signal?.addEventListener('abort', onAbort, { once: true });
      s.ready.then(resolve, reject).finally(() => signal?.removeEventListener('abort', onAbort));
    }).catch((e) => {
      if (state === s) killWorker();
      throw e;
    });
    return s;
  }

  /** Arbeitsbereich mit dem Worker-/work vergleichen und die nötigen Änderungen zusammenstellen */
  async function planSync(s: WorkerState, fs: FileSystem, signal?: AbortSignal) {
    const reset = s.fs !== fs;
    if (reset) {
      s.manifest.clear();
      s.dirs.clear();
      s.pendingRemove.clear();
      s.fs = fs;
    }
    const notes: string[] = [];
    const eligible = new Map<string, Sig>();
    const dirs = new Set<string>();
    let total = 0;
    let truncated = false;
    let tooBig = 0;
    for await (const e of fs.walk('', { includeDirectories: true, limit: 200_000, signal })) {
      if (e.kind === 'directory') {
        dirs.add(e.path);
        continue;
      }
      if (e.size > maxFile) {
        tooBig++;
        continue;
      }
      if (total + e.size > maxTotal) {
        truncated = true;
        continue;
      }
      total += e.size;
      eligible.set(e.path, { size: e.size, mtime: e.mtime });
    }
    if (tooBig) notes.push(`${tooBig} Datei(en) über ${Math.round(maxFile / MB)} MB wurden nicht nach /work übernommen`);
    if (truncated) notes.push(`Gesamtgrenze von ${Math.round(maxTotal / MB)} MB erreicht: weitere Dateien wurden nicht nach /work übernommen`);

    const remove: string[] = [...s.pendingRemove];
    for (const p of s.manifest.keys()) if (!eligible.has(p)) remove.push(p);
    const removeDirs = [...s.dirs].filter((d) => !dirs.has(d));
    const newDirs = [...dirs].filter((d) => !s.dirs.has(d));

    const put: { path: string; data: Uint8Array; mtime: number }[] = [];
    const transfer: ArrayBuffer[] = [];
    for (const [path, sig] of eligible) {
      const known = s.manifest.get(path);
      if (known && known.size === sig.size && known.mtime === sig.mtime) continue;
      if (signal?.aborted) throw new Error('Abgebrochen.');
      let data: Uint8Array;
      try {
        data = await fs.readFile(path);
      } catch (e) {
        notes.push(`${path} konnte nicht gelesen werden: ${e instanceof Error ? e.message : e}`);
        continue;
      }
      const buf = exactBuffer(data);
      transfer.push(buf);
      put.push({ path, data: new Uint8Array(buf), mtime: sig.mtime });
      s.manifest.set(path, sig);
    }
    for (const p of remove) s.manifest.delete(p);
    s.pendingRemove.clear();
    s.dirs = dirs;
    return { msg: { reset, remove, removeDirs, dirs: newDirs, put }, transfer, notes };
  }

  async function doRun(code: string, options: PythonRunOptionsEx): Promise<PythonRunResult> {
    const started = Date.now();
    const done = (partial: Partial<PythonRunResult>): PythonRunResult => ({
      stdout: '',
      stderr: '',
      ...partial,
      durationMs: Date.now() - started,
    });
    const timeoutMs = options.timeoutMs ?? config.defaultTimeoutMs ?? 120_000;
    const { signal } = options;
    if (signal?.aborted) return done({ error: 'Abgebrochen.' });

    let s: WorkerState;
    try {
      s = await ensureWorker(signal);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return done({ error: msg === 'Abgebrochen.' ? msg : `Python konnte nicht gestartet werden: ${msg}` });
    }

    let plan: Awaited<ReturnType<typeof planSync>>;
    try {
      plan = await planSync(s, options.fs, signal);
    } catch (e) {
      killWorker();
      const msg = e instanceof Error ? e.message : String(e);
      return done({ error: msg === 'Abgebrochen.' ? msg : `Arbeitsbereich konnte nicht gelesen werden: ${msg}` });
    }

    let stdout = '';
    let stderr = '';
    let truncated = false;
    const id = nextId++;
    const readOnly = options.readOnly === true || options.fs.readOnly === true;

    type Outcome = { kind: 'done'; msg: any } | { kind: 'timeout' } | { kind: 'abort' } | { kind: 'crash'; reason: string };
    const outcome = await new Promise<Outcome>((resolve) => {
      const timer = setTimeout(() => resolve({ kind: 'timeout' }), timeoutMs);
      const onAbort = () => resolve({ kind: 'abort' });
      signal?.addEventListener('abort', onAbort, { once: true });
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        s.listener = null;
        s.failure = null;
      };
      s.listener = (msg) => {
        if (msg.id !== id) return;
        if (msg.type === 'output') {
          const room = maxOut - (stdout.length + stderr.length);
          if (room <= 0) {
            truncated = true;
            return;
          }
          const text = String(msg.text).slice(0, room);
          if (msg.stream === 'stderr') stderr += text;
          else stdout += text;
          if (text.length < msg.text.length) truncated = true;
          try {
            options.onOutput?.(msg.stream, text);
          } catch {
            /* Fehler des Zuhörers sollen den Lauf nicht stören */
          }
        } else if (msg.type === 'done') {
          cleanup();
          resolve({ kind: 'done', msg });
        }
      };
      s.failure = (reason) => {
        cleanup();
        resolve({ kind: 'crash', reason });
      };
      s.handle.postMessage(
        {
          type: 'run',
          id,
          code,
          cwd: options.cwd ?? '',
          argv: options.argv ?? ['-c'],
          ...plan.msg,
        },
        plan.transfer,
      );
    });
    if (truncated) stderr += `\n[Ausgabe nach ${maxOut} Zeichen abgeschnitten]\n`;

    if (outcome.kind !== 'done') {
      s.listener = null;
      s.failure = null;
      killWorker();
      const error =
        outcome.kind === 'timeout'
          ? `Zeitüberschreitung nach ${Math.round(timeoutMs / 1000)} s. Python wurde beendet; Änderungen dieses Laufs wurden verworfen.`
          : outcome.kind === 'abort'
            ? 'Abgebrochen. Python wurde beendet; Änderungen dieses Laufs wurden verworfen.'
            : `Python wurde unerwartet beendet (${outcome.reason}); Änderungen dieses Laufs wurden verworfen.`;
      return done({ stdout, stderr, error });
    }

    const msg = outcome.msg as {
      result?: string;
      error?: string;
      images?: string[];
      changes: { path: string; change: Change['change']; data?: Uint8Array }[];
      dirsCreated: string[];
      dirsRemoved: string[];
    };

    let error = msg.error;
    const changedFiles: Change[] = [];
    const visible = msg.changes.filter((c) => !isIgnoredPath(c.path));
    const fsys = options.fs;

    if (readOnly) {
      if (visible.length) {
        for (const c of visible) {
          if (c.change === 'created') s.pendingRemove.add(c.path);
          else s.manifest.delete(c.path); // wird beim nächsten Lauf neu übertragen
        }
        for (const d of msg.dirsCreated) s.pendingRemove.add(d);
        const names = visible.slice(0, 10).map((c) => c.path).join(', ');
        const hint = `Nur-Lese-Modus: ${visible.length} Änderung(en) an Dateien (${names}${visible.length > 10 ? ', …' : ''}) wurden verworfen und nicht gespeichert.`;
        error = error ? `${error}\n${hint}` : hint;
      }
    } else {
      const writeErrors: string[] = [];
      for (const c of visible) {
        try {
          if (c.change === 'deleted') {
            if (await fsys.stat(c.path)) await fsys.remove(c.path);
            s.manifest.delete(c.path);
          } else {
            await fsys.writeFile(c.path, c.data ?? new Uint8Array(0));
            const st = await fsys.stat(c.path);
            if (st) s.manifest.set(c.path, { size: st.size, mtime: st.mtime });
          }
          changedFiles.push({ path: c.path, change: c.change });
        } catch (e) {
          writeErrors.push(`${c.path}: ${e instanceof Error ? e.message : e}`);
          s.manifest.delete(c.path);
          if (c.change === 'created') s.pendingRemove.add(c.path);
        }
      }
      for (const d of msg.dirsCreated.filter((d) => !isIgnoredPath(d))) {
        try {
          if (!(await fsys.stat(d))) await fsys.mkdir(d);
          s.dirs.add(d);
        } catch (e) {
          writeErrors.push(`${d}/: ${e instanceof Error ? e.message : e}`);
        }
      }
      for (const d of [...msg.dirsRemoved].filter((d) => !isIgnoredPath(d)).sort((a, b) => b.length - a.length)) {
        try {
          const st = await fsys.stat(d);
          if (st?.kind === 'directory') await fsys.remove(d);
        } catch {
          /* nicht leer o. Ä.: stehen lassen */
        }
        s.dirs.delete(d);
      }
      if (writeErrors.length) {
        const hint = `Einige Änderungen konnten nicht in den Arbeitsordner geschrieben werden:\n${writeErrors.join('\n')}`;
        error = error ? `${error}\n${hint}` : hint;
      }
    }

    if (plan.notes.length) stderr += `${stderr && !stderr.endsWith('\n') ? '\n' : ''}Hinweis: ${plan.notes.join('; ')}.\n`;

    return done({
      stdout,
      stderr,
      result: msg.result,
      error,
      images: msg.images,
      changedFiles: changedFiles.length ? changedFiles : undefined,
    });
  }

  return {
    run(code, options) {
      // Läufe nacheinander ausführen: ein Worker, ein /work
      const next = queue.then(
        () => doRun(code, options as PythonRunOptionsEx),
        () => doRun(code, options as PythonRunOptionsEx),
      );
      queue = next.catch(() => {});
      return next;
    },
    availablePackages: () => [...DEFAULT_PYTHON_PACKAGES],
    async warmup() {
      await ensureWorker();
    },
    dispose() {
      killWorker();
    },
  };
}
