/**
 * Prioritäts-Warteschlange mit Obergrenzen: gesamt gleichzeitig und je Nutzer.
 * Interaktive Anfragen (Hauptagent) werden vor Hintergrundanfragen (Unteragenten, Recherche) bedient,
 * innerhalb einer Priorität gilt first-come-first-served.
 * Hintergrundanfragen aller Nutzer zusammen belegen höchstens maxBackground Plätze, der Rest bleibt für den Chat.
 */
export type Priority = 'interactive' | 'background';

export class QueueFullError extends Error {
  constructor(message = 'Die Warteschlange ist voll. Bitte in einigen Sekunden erneut versuchen.') {
    super(message);
    this.name = 'QueueFullError';
  }
}

export class QueueTimeoutError extends Error {
  constructor() {
    super('Zeitüberschreitung in der Warteschlange.');
    this.name = 'QueueTimeoutError';
  }
}

export interface Lease {
  release(): void;
  /** Wartezeit in Millisekunden, bevor die Anfrage dran war */
  waitedMs: number;
}

interface Waiter {
  userId: string;
  priority: Priority;
  seq: number;
  enqueuedAt: number;
  position: number;
  start: () => void;
  fail: (e: Error) => void;
  onPosition?: (position: number) => void;
}

export interface LimiterOptions {
  max: number;
  maxPerUser: number;
  maxQueue: number;
  /** Wartende Anfragen je Nutzer (ohne Angabe: keine eigene Grenze) */
  maxQueuePerUser?: number;
  maxWaitMs: number;
  /** Plätze, die Hintergrundanfragen zusammen belegen dürfen (ohne Angabe: keine eigene Grenze) */
  maxBackground?: number;
}

export class PriorityLimiter {
  private active = 0;
  private background = 0;
  private perUser = new Map<string, number>();
  private waiters: Waiter[] = [];
  private seq = 0;

  constructor(private opts: LimiterOptions) {}

  stats(): { active: number; waiting: number } {
    return { active: this.active, waiting: this.waiters.length };
  }

  /** Davon Hintergrundanfragen (Unteragenten, Stapel, Recherche) */
  backgroundActive(): number {
    return this.background;
  }

  private canRun(userId: string, priority: Priority): boolean {
    if (priority === 'background' && this.background >= (this.opts.maxBackground ?? this.opts.max)) return false;
    return this.active < this.opts.max && (this.perUser.get(userId) ?? 0) < this.opts.maxPerUser;
  }

  private take(userId: string, priority: Priority, waitedMs: number): Lease {
    this.active++;
    if (priority === 'background') this.background++;
    this.perUser.set(userId, (this.perUser.get(userId) ?? 0) + 1);
    let done = false;
    return {
      waitedMs,
      release: () => {
        if (done) return;
        done = true;
        this.active--;
        if (priority === 'background') this.background--;
        const n = (this.perUser.get(userId) ?? 1) - 1;
        if (n <= 0) this.perUser.delete(userId);
        else this.perUser.set(userId, n);
        this.dispatch();
      },
    };
  }

  /** Sofort einen Platz nehmen, falls frei; sonst null. */
  tryAcquire(userId: string, priority: Priority = 'interactive'): Lease | null {
    // dispatch() stellt sicher, dass kein wartender Eintrag lauffähig ist, solange Platz frei wäre.
    return this.canRun(userId, priority) ? this.take(userId, priority, 0) : null;
  }

  /** Wartet auf einen Platz. onPosition wird sofort und bei jeder Änderung aufgerufen (1 = als Nächstes). */
  acquire(userId: string, priority: Priority, o: { signal?: AbortSignal; onPosition?: (position: number) => void } = {}): Promise<Lease> {
    if (o.signal?.aborted) return Promise.reject(new DOMException('Abgebrochen', 'AbortError'));
    if (this.waiters.length >= this.opts.maxQueue) return Promise.reject(new QueueFullError());
    if (this.waiters.filter((w) => w.userId === userId).length >= (this.opts.maxQueuePerUser ?? Infinity)) {
      return Promise.reject(new QueueFullError('Du hast schon sehr viele Anfragen in der Warteschlange. Bitte warte, bis einige davon fertig sind.'));
    }
    return new Promise<Lease>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        o.signal?.removeEventListener('abort', onAbort);
      };
      const waiter: Waiter = {
        userId,
        priority,
        seq: this.seq++,
        enqueuedAt: Date.now(),
        position: 0,
        onPosition: o.onPosition,
        start: () => {
          cleanup();
          resolve(this.take(userId, priority, Date.now() - waiter.enqueuedAt));
        },
        fail: (e) => {
          cleanup();
          reject(e);
        },
      };
      const remove = () => {
        const i = this.waiters.indexOf(waiter);
        if (i >= 0) {
          this.waiters.splice(i, 1);
          this.renumber();
        }
      };
      const onAbort = () => {
        remove();
        waiter.fail(new DOMException('Abgebrochen', 'AbortError'));
      };
      o.signal?.addEventListener('abort', onAbort, { once: true });
      if (this.opts.maxWaitMs > 0) {
        timer = setTimeout(() => {
          remove();
          waiter.fail(new QueueTimeoutError());
        }, this.opts.maxWaitMs);
        timer.unref?.();
      }
      this.waiters.push(waiter);
      this.sort();
      this.renumber();
      this.dispatch();
    });
  }

  private sort(): void {
    this.waiters.sort((a, b) => (a.priority === b.priority ? a.seq - b.seq : a.priority === 'interactive' ? -1 : 1));
  }

  private renumber(): void {
    this.waiters.forEach((w, i) => {
      if (w.position !== i + 1) {
        w.position = i + 1;
        w.onPosition?.(w.position);
      }
    });
  }

  private dispatch(): void {
    let started = true;
    while (started) {
      started = false;
      for (let i = 0; i < this.waiters.length; i++) {
        const w = this.waiters[i]!;
        if (this.canRun(w.userId, w.priority)) {
          this.waiters.splice(i, 1);
          w.start();
          started = true;
          break;
        }
      }
    }
    this.renumber();
  }
}
