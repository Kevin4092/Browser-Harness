/**
 * Schlanke, typisierte RPC-Schicht zwischen Oberfläche und Agent-Worker.
 *
 * Beide Seiten sind gleichberechtigte `RpcPeer`: jede kann Methoden der Gegenseite aufrufen
 * (mit Antwort) und Ereignisse senden (ohne Antwort). So schickt der Worker Rückfragen
 * (Erlaubnis, Fragen, Planfreigabe) als Aufruf an die Oberfläche und wartet auf die Antwort.
 * Ein Abbruch auf der aufrufenden Seite (AbortSignal) wird als `cancel` übertragen; die
 * Gegenseite bekommt ihn als AbortSignal im Handler-Kontext.
 */

export interface RpcEndpoint {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  addEventListener(type: 'message', listener: (e: MessageEvent) => void): void;
  removeEventListener(type: 'message', listener: (e: MessageEvent) => void): void;
}

export interface CallContext {
  signal: AbortSignal;
  /** Übertragbare Objekte, die mit der Antwort verschoben werden sollen */
  transfer(...items: Transferable[]): void;
}

/** Methoden nehmen genau ein Argument (Objekt) und einen Kontext. */
export type RpcMethods<T> = { [K in keyof T]: (arg: any, ctx: CallContext) => unknown };

type Fn = (arg: any, ctx: CallContext) => unknown;
export type ArgOf<M, K extends keyof M> = M[K] extends Fn ? Parameters<M[K]>[0] : never;
export type ResultOf<M, K extends keyof M> = M[K] extends Fn ? Awaited<ReturnType<M[K]>> : never;

/** Handler für die eigenen Methoden: bekommen zusätzlich den Aufrufkontext */
export type Handlers<M> = {
  [K in keyof M]?: (arg: ArgOf<M, K>, ctx: CallContext) => ResultOf<M, K> | Promise<ResultOf<M, K>>;
};

export interface CallOptions {
  signal?: AbortSignal;
  transfer?: Transferable[];
  /** Zeitlimit in ms (Standard: keins) */
  timeoutMs?: number;
}

export type RpcMessage =
  | { rpc: 'call'; id: number; method: string; arg: unknown }
  | { rpc: 'result'; id: number; ok: true; value: unknown }
  | { rpc: 'result'; id: number; ok: false; error: { name: string; message: string } }
  | { rpc: 'cancel'; id: number }
  | { rpc: 'event'; event: unknown };

export class RpcError extends Error {
  constructor(message: string, name = 'RpcError') {
    super(message);
    this.name = name;
  }
}

export function isRpcMessage(x: unknown): x is RpcMessage {
  return !!x && typeof x === 'object' && typeof (x as { rpc?: unknown }).rpc === 'string';
}

function serializeError(e: unknown): { name: string; message: string } {
  if (e instanceof Error) return { name: e.name || 'Error', message: e.message };
  if (e && typeof e === 'object' && 'message' in e) return { name: 'Error', message: String((e as { message: unknown }).message) };
  return { name: 'Error', message: String(e) };
}

export class RpcPeer<Local extends RpcMethods<Local>, Remote extends RpcMethods<Remote>, OutEvent = unknown, InEvent = unknown> {
  private seq = 1;
  private pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void; cleanup(): void }>();
  private incoming = new Map<number, AbortController>();
  private eventListeners = new Set<(e: InEvent) => void>();
  private handlers: Handlers<Local> = {};
  private closed = false;
  private readonly onMessage = (e: MessageEvent) => {
    if (isRpcMessage(e.data)) void this.receive(e.data);
  };

  constructor(
    private endpoint: RpcEndpoint,
    handlers?: Handlers<Local>,
  ) {
    if (handlers) this.handlers = { ...handlers };
    endpoint.addEventListener('message', this.onMessage);
  }

  /** Handler (nach-)registrieren */
  handle(handlers: Handlers<Local>): void {
    Object.assign(this.handlers, handlers);
  }

  call<K extends keyof Remote & string>(method: K, arg: ArgOf<Remote, K>, opts: CallOptions = {}): Promise<ResultOf<Remote, K>> {
    if (this.closed) return Promise.reject(new RpcError('Verbindung zum Agenten ist geschlossen.'));
    const id = this.seq++;
    return new Promise<ResultOf<Remote, K>>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const onAbort = () => {
        this.endpoint.postMessage({ rpc: 'cancel', id } satisfies RpcMessage);
        const p = this.pending.get(id);
        p?.cleanup();
        this.pending.delete(id);
        reject(new DOMException('Abgebrochen', 'AbortError'));
      };
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        opts.signal?.removeEventListener('abort', onAbort);
      };
      if (opts.signal?.aborted) {
        reject(new DOMException('Abgebrochen', 'AbortError'));
        return;
      }
      opts.signal?.addEventListener('abort', onAbort, { once: true });
      if (opts.timeoutMs) {
        timer = setTimeout(() => {
          this.endpoint.postMessage({ rpc: 'cancel', id } satisfies RpcMessage);
          cleanup();
          this.pending.delete(id);
          reject(new RpcError(`Zeitüberschreitung bei „${method}“`, 'TimeoutError'));
        }, opts.timeoutMs);
      }
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, cleanup });
      try {
        this.endpoint.postMessage({ rpc: 'call', id, method, arg } satisfies RpcMessage, opts.transfer ?? []);
      } catch (e) {
        cleanup();
        this.pending.delete(id);
        reject(new RpcError(`Aufruf „${method}“ konnte nicht gesendet werden: ${serializeError(e).message}`));
      }
    });
  }

  emit(event: OutEvent, transfer?: Transferable[]): void {
    if (this.closed) return;
    this.endpoint.postMessage({ rpc: 'event', event } satisfies RpcMessage, transfer ?? []);
  }

  onEvent(listener: (e: InEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  /** Offene eingehende Aufrufe (z. B. Rückfragen), deren Antwort noch aussteht */
  get openIncoming(): number {
    return this.incoming.size;
  }

  /** Bricht alle offenen Aufrufe ab und trennt die Verbindung. */
  close(reason = 'Verbindung geschlossen'): void {
    if (this.closed) return;
    this.closed = true;
    this.endpoint.removeEventListener('message', this.onMessage);
    for (const [, p] of this.pending) {
      p.cleanup();
      p.reject(new RpcError(reason));
    }
    this.pending.clear();
    for (const [, c] of this.incoming) c.abort();
    this.incoming.clear();
  }

  private async receive(msg: RpcMessage): Promise<void> {
    switch (msg.rpc) {
      case 'event':
        for (const l of this.eventListeners) {
          try {
            l(msg.event as InEvent);
          } catch (e) {
            console.error('Fehler im Ereignis-Listener', e);
          }
        }
        return;
      case 'result': {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        p.cleanup();
        if (msg.ok) p.resolve(msg.value);
        else p.reject(new RpcError(msg.error.message, msg.error.name));
        return;
      }
      case 'cancel':
        this.incoming.get(msg.id)?.abort();
        return;
      case 'call': {
        const handler = this.handlers[msg.method as keyof Local] as ((arg: unknown, ctx: CallContext) => unknown) | undefined;
        const ctl = new AbortController();
        this.incoming.set(msg.id, ctl);
        const transfer: Transferable[] = [];
        try {
          if (!handler) throw new RpcError(`Unbekannte Methode „${msg.method}“`, 'NotFound');
          const value = await handler(msg.arg, { signal: ctl.signal, transfer: (...t) => transfer.push(...t) });
          if (ctl.signal.aborted || this.closed) return;
          this.endpoint.postMessage({ rpc: 'result', id: msg.id, ok: true, value } satisfies RpcMessage, transfer);
        } catch (e) {
          if (ctl.signal.aborted || this.closed) return;
          this.endpoint.postMessage({ rpc: 'result', id: msg.id, ok: false, error: serializeError(e) } satisfies RpcMessage);
        } finally {
          this.incoming.delete(msg.id);
        }
      }
    }
  }
}
