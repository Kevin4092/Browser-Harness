/**
 * Schonender Umgang mit der Websuche: kurzer Zwischenspeicher für gleiche Anfragen und ein Mindestabstand
 * zwischen ausgehenden Suchen über alle Nutzer, damit die Suchdienste nicht sperren.
 * Alles nur im Arbeitsspeicher; Anfragen werden nirgends protokolliert.
 */
import { HttpError } from './netguard.js';

/** Interaktive Suchen warten untereinander nur kurz und nie hinter Hintergrundsuchen */
const INTERACTIVE_INTERVAL_MS = 250;
/** Länger wartet keine Hintergrundsuche; dann ist der Dienst ausgelastet */
const MAX_WAIT_MS = 90_000;
/** Interaktiv wartet niemand lange, und ein Nutzer belegt nicht die ganze Schlange */
const MAX_INTERACTIVE_WAIT_MS = 15_000;
const MAX_INTERACTIVE_PER_USER = 5;
const BUSY = 'Gerade laufen sehr viele Websuchen. Bitte gleich erneut versuchen.';
const MAX_ENTRIES = 200;

export interface SearchGateOptions {
  cacheMs: number;
  /** Abstand zwischen zwei Hintergrundsuchen */
  minIntervalMs: number;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export class SearchGate<T> {
  private cache = new Map<string, { at: number; value: T }>();
  private running = new Map<string, Promise<T>>();
  private nextBackground = 0;
  private nextInteractive = 0;
  private pending = new Map<string, number>();

  constructor(private opts: SearchGateOptions) {}

  private now(): number {
    return (this.opts.now ?? Date.now)();
  }

  private async slot(background: boolean, signal?: AbortSignal): Promise<void> {
    const now = this.now();
    const interval = this.opts.minIntervalMs;
    let at: number;
    if (background) {
      at = Math.max(now, this.nextBackground);
      if (at - now > MAX_WAIT_MS) throw new HttpError(429, BUSY);
      this.nextBackground = at + interval;
    } else {
      at = Math.max(now, this.nextInteractive);
      if (at - now > MAX_INTERACTIVE_WAIT_MS) throw new HttpError(429, BUSY);
      this.nextInteractive = at + Math.min(interval, INTERACTIVE_INTERVAL_MS);
      this.nextBackground = Math.max(this.nextBackground, at + interval);
    }
    if (at > now) await (this.opts.sleep ?? sleep)(at - now, signal);
  }

  /** load läuft höchstens einmal je Schlüssel gleichzeitig; cache: false hält das Ergebnis nicht fest */
  async run(key: string, background: boolean, signal: AbortSignal | undefined, load: () => Promise<{ value: T; cache: boolean }>, userId?: string): Promise<T> {
    const hit = this.cache.get(key);
    if (hit && this.now() - hit.at < this.opts.cacheMs) return hit.value;
    if (hit) this.cache.delete(key);
    const same = this.running.get(key);
    if (same) return same;
    if (background || userId === undefined) return this.fetch(key, background, signal, load);
    const n = this.pending.get(userId) ?? 0;
    if (n >= MAX_INTERACTIVE_PER_USER) throw new HttpError(429, 'Du hast schon mehrere Websuchen laufen. Bitte warte kurz.');
    this.pending.set(userId, n + 1);
    try {
      return await this.fetch(key, background, signal, load);
    } finally {
      const left = this.pending.get(userId)! - 1;
      if (left) this.pending.set(userId, left);
      else this.pending.delete(userId);
    }
  }

  private async fetch(key: string, background: boolean, signal: AbortSignal | undefined, load: () => Promise<{ value: T; cache: boolean }>): Promise<T> {
    await this.slot(background, signal);
    const again = this.running.get(key);
    if (again) return again;
    const task = load().then((r) => {
      if (r.cache && this.opts.cacheMs > 0) {
        if (this.cache.size >= MAX_ENTRIES) this.cache.delete(this.cache.keys().next().value!);
        this.cache.set(key, { at: this.now(), value: r.value });
      }
      return r.value;
    });
    this.running.set(key, task);
    try {
      return await task;
    } finally {
      this.running.delete(key);
    }
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('Abgebrochen', 'AbortError'));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        reject(new DOMException('Abgebrochen', 'AbortError'));
      },
      { once: true },
    );
  });
}

/** SearXNG meldet Ausfälle als [["google", "Suspended: too many requests"], …] */
export function unresponsiveEngines(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((e) => (Array.isArray(e) ? `${String(e[0] ?? '')}${e[1] ? ` (${String(e[1])})` : ''}` : String(e ?? '')))
    .map((s) => s.replace(/\s+/g, ' ').trim().slice(0, 120))
    .filter(Boolean)
    .slice(0, 20);
}
