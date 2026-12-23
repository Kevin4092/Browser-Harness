/*
 * Service Worker von Browser Harness: hält nur die App-Shell vor, damit die Seite schnell
 * startet und als App installierbar ist. Anfragen an /api, /v1, /auth, /plugins und /pyodide gehen
 * immer ans Netz und werden nie zwischengespeichert (keine Inhalte im Cache).
 */
const CACHE = 'bh-shell-v1';
const SHELL = ['/', '/manifest.webmanifest', '/icons/icon.svg'];
const NEVER = /^\/(api|v1|auth|plugins|pyodide)(\/|$)/;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(SHELL))
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (NEVER.test(url.pathname)) return; // Netzwerk, kein Cache

  // Gebaute Dateien mit Hash im Namen: Cache zuerst
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            if (res.ok) {
              const copy = res.clone();
              caches.open(CACHE).then((c) => c.put(req, copy));
            }
            return res;
          }),
      ),
    );
    return;
  }

  // Seiten und übrige Dateien: Netzwerk zuerst, bei Ausfall die App-Shell
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok && (req.mode === 'navigate' || SHELL.includes(url.pathname))) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req.mode === 'navigate' ? '/' : req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req.mode === 'navigate' ? '/' : req).then((hit) => hit || Response.error())),
  );
});
