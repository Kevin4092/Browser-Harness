/** Kleine Seiten rund um die Anmeldung: Auswahl des Anbieters und „kein Zugang“. Ohne Skripte, passend zur CSP. */
import type { AuthProvider } from './auth-config.js';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
:root { color-scheme: light dark; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; font: 16px/1.5 system-ui, sans-serif; background: Canvas; color: CanvasText; }
main { width: min(22rem, calc(100vw - 3rem)); padding: 2rem 0; }
h1 { font-size: 1.5rem; font-weight: 600; margin: 0 0 1.25rem; }
ul { list-style: none; margin: 0; padding: 0; display: grid; gap: .5rem; }
a { display: block; padding: .7rem 1rem; border: 1px solid color-mix(in srgb, CanvasText 25%, transparent); border-radius: 10px; color: inherit; text-decoration: none; }
a:hover, a:focus-visible { background: color-mix(in srgb, CanvasText 8%, transparent); }
</style>
</head>
<body><main><h1>${esc(title)}</h1>${body}</main></body>
</html>`;
}

export function chooserPage(providers: AuthProvider[], returnTo: string): string {
  const items = providers.map((p) => {
    const q = new URLSearchParams({ provider: p.id, returnTo });
    return `<li><a href="/auth/login?${esc(q.toString())}">${esc(p.label)}</a></li>`;
  });
  return page('Womit möchtest du dich anmelden?', `<ul>${items.join('')}</ul>`);
}

export function accessDeniedPage(label: string): string {
  return page('Kein Zugang', `<p>Die Anmeldung über ${esc(label)} hat geklappt, aber dieses Konto ist hier nicht freigegeben. Wende dich an deine IT.</p><p><a href="/auth/login">Anders anmelden</a></p>`);
}
