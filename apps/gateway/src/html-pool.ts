/**
 * HTML-Umwandlung in wenigen Worker-Threads: Fremde Seiten dürfen weder das Gateway blockieren noch seinen
 * Speicher sprengen. Je Aufruf ein neuer Worker mit Speichergrenze und hartem Zeitlimit.
 */
import { Worker } from 'node:worker_threads';
import { HttpError } from './netguard.js';

export const MAX_HTML_CHARS = 3 * 1024 * 1024;
const MAX_WORKERS = 2;
const MAX_WAITING = 20;
const TIMEOUT_MS = 8_000;
const MEMORY_MB = 384;

let running = 0;
const waiting: (() => void)[] = [];

async function acquire(signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  if (running < MAX_WORKERS) {
    running++;
    return;
  }
  if (waiting.length >= MAX_WAITING) throw new HttpError(429, 'Gerade werden sehr viele Webseiten verarbeitet. Bitte gleich erneut versuchen.');
  await new Promise<void>((resolve, reject) => {
    const start = () => {
      signal?.removeEventListener('abort', abort);
      resolve();
    };
    const abort = () => {
      const i = waiting.indexOf(start);
      if (i >= 0) waiting.splice(i, 1);
      reject(new DOMException('Abgebrochen', 'AbortError'));
    };
    signal?.addEventListener('abort', abort, { once: true });
    waiting.push(start);
  });
}

function release(): void {
  const next = waiting.shift();
  // Der Platz geht direkt an den Nächsten
  if (next) next();
  else running--;
}

export async function convertHtml(html: string, url: string, opts: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<{ title: string; markdown: string }> {
  await acquire(opts.signal);
  let worker: Worker | undefined;
  let timer: NodeJS.Timeout | undefined;
  try {
    return await new Promise((resolve, reject) => {
      worker = new Worker(new URL('./html-worker.mjs', import.meta.url), {
        workerData: { html: html.slice(0, MAX_HTML_CHARS), url },
        resourceLimits: { maxOldGenerationSizeMb: MEMORY_MB },
        execArgv: [],
      });
      timer = setTimeout(() => reject(new HttpError(502, 'Die Seite ist zu aufwendig: Sie ließ sich nicht rechtzeitig in Text umwandeln.')), opts.timeoutMs ?? TIMEOUT_MS);
      const failed = () => reject(new HttpError(502, 'Die Seite ließ sich nicht in Text umwandeln (zu groß oder zu verschachtelt).'));
      worker.once('message', resolve);
      worker.once('error', failed);
      worker.once('exit', failed);
    });
  } finally {
    clearTimeout(timer);
    // Platz erst freigeben, wenn der Thread wirklich weg ist
    await worker?.terminate();
    release();
  }
}
