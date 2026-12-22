/**
 * Python im Browser bekommt kein Netz: Über das Modul `js` käme ein Skript sonst mit der Anmeldung des
 * Nutzers an die Schnittstellen des Gateways (und damit an Rückfragen vorbei, etwa im Browser auf dem
 * Server). Erlaubt bleibt nur das Nachladen der Pyodide-Dateien. Gesperrt sind auch die Speicher des
 * Browsers: Dort liegen Sitzungen und Regeln des Nutzers und der Zwischenspeicher der App selbst.
 */
export function lockNetwork(scope: any, base: string): void {
  const realFetch = scope.fetch?.bind(scope) as typeof fetch | undefined;
  const guarded = (input: unknown, init?: RequestInit) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : String((input as Request)?.url ?? '');
    let url = '';
    try {
      url = new URL(raw, base).href;
    } catch {
      /* ungültig */
    }
    const method = String(init?.method ?? (input as Request)?.method ?? 'GET').toUpperCase();
    if (!realFetch || method !== 'GET' || !url.startsWith(base)) return Promise.reject(new TypeError('Python hat keinen Netzzugriff.'));
    // Nur die Prüfsumme übernehmen: alles andere aus `init` könnte sich zwischen Prüfung und Aufruf ändern
    const integrity = init?.integrity;
    return integrity ? realFetch(url, { integrity }) : realFetch(url);
  };
  const blocked = ['XMLHttpRequest', 'WebSocket', 'WebSocketStream', 'WebTransport', 'EventSource', 'Worker', 'SharedWorker', 'RTCPeerConnection', 'importScripts', 'fetchLater', 'caches', 'CacheStorage', 'Cache', 'indexedDB', 'IDBFactory', 'BroadcastChannel', 'FontFace', 'fonts', 'cookieStore', 'Notification', 'NavigatorUAData'];
  const blockedNavigator = ['storage', 'serviceWorker', 'locks', 'sendBeacon', 'gpu', 'usb', 'serial', 'hid', 'storageBuckets', 'permissions'];
  lock(scope, blocked, { fetch: guarded });
  if (scope.navigator) lock(scope.navigator, blockedNavigator);
}

/** Auch in der Prototypkette überschreiben, sonst holt man sich das Original von dort */
function lock(target: any, names: string[], replace: Record<string, unknown> = {}): void {
  for (let o = target; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
    for (const name of [...Object.keys(replace), ...names]) {
      if (o !== target && !Object.prototype.hasOwnProperty.call(o, name)) continue;
      try {
        Object.defineProperty(o, name, { value: replace[name], writable: false, configurable: false });
      } catch {
        /* schon gesperrt */
      }
    }
  }
}
