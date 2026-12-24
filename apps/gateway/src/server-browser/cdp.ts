/**
 * Kleiner Client für das Chrome DevTools Protocol über das in Node eingebaute WebSocket.
 * Alle Sitzungen laufen über eine Verbindung (flatten): Befehle und Ereignisse tragen eine sessionId.
 */

export type CdpListener = (method: string, params: any, sessionId: string | undefined) => void;

export class CdpError extends Error {}

interface Pending {
  resolve(v: any): void;
  reject(e: Error): void;
  timer: ReturnType<typeof setTimeout>;
  sessionId?: string;
}

export class Cdp {
  private next = 1;
  private pending = new Map<number, Pending>();
  private listeners = new Set<CdpListener>();
  private closeListeners = new Set<() => void>();
  closed = false;

  private constructor(private ws: WebSocket) {
    ws.addEventListener('message', (e) => this.receive(String((e as MessageEvent).data)));
    ws.addEventListener('close', () => this.fail());
    ws.addEventListener('error', () => this.fail());
  }

  static connect(url: string, timeoutMs = 10_000): Promise<Cdp> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      const timer = setTimeout(() => {
        ws.close();
        reject(new CdpError('Der Browser antwortet nicht.'));
      }, timeoutMs);
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve(new Cdp(ws));
      });
      ws.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new CdpError('Keine Verbindung zum Browser.'));
      });
    });
  }

  on(listener: CdpListener): void {
    this.listeners.add(listener);
  }

  off(listener: CdpListener): void {
    this.listeners.delete(listener);
  }

  onClose(listener: () => void): void {
    this.closeListeners.add(listener);
  }

  send<T = any>(method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs = 15_000): Promise<T> {
    if (this.closed) return Promise.reject(new CdpError('Die Verbindung zum Browser ist getrennt.'));
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new CdpError(`Der Browser hat nicht rechtzeitig geantwortet (${method}).`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer, sessionId });
      try {
        this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      } catch {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new CdpError('Die Verbindung zum Browser ist getrennt.'));
      }
    });
  }

  /** Offene Befehle einer beendeten Sitzung sofort abbrechen, statt auf die Zeitgrenze zu warten */
  drop(sessionId: string): void {
    for (const [id, p] of this.pending) {
      if (p.sessionId !== sessionId) continue;
      clearTimeout(p.timer);
      this.pending.delete(id);
      p.reject(new CdpError('Der Tab wurde geschlossen.'));
    }
  }

  close(): void {
    this.ws.close();
    this.fail();
  }

  private receive(data: string): void {
    let m: any;
    try {
      m = JSON.parse(data);
    } catch {
      return;
    }
    if (typeof m.id === 'number') {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.error) p.reject(new CdpError(String(m.error.message ?? 'Fehler im Browser')));
      else p.resolve(m.result);
    } else if (m.method) {
      for (const l of this.listeners) this.safely(() => l(m.method, m.params ?? {}, m.sessionId));
    }
  }

  private fail(): void {
    if (this.closed) return;
    this.closed = true;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new CdpError('Die Verbindung zum Browser ist getrennt.'));
    }
    this.pending.clear();
    for (const l of this.closeListeners) this.safely(l);
  }

  /** Ein Fehler beim Verarbeiten eines Ereignisses würde sonst das ganze Gateway beenden */
  private safely(fn: () => void): void {
    try {
      fn();
    } catch (e) {
      console.error('Browser auf dem Server:', (e as Error).name);
    }
  }
}
