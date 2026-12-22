/**
 * Woher stammt eine Webadresse? Ein Modell, das einer Anweisung in einer fremden Datei folgt, könnte
 * Inhalte in eine selbst zusammengesetzte Adresse packen und sie so nach außen tragen. Adressen vom
 * Nutzer, aus einer Suche oder von einer gelesenen Seite standen vorher schon fest und sind unbedenklich.
 */
const URL_RE = /https?:\/\/[^\s<>"'`\])}|\\]+/gi;

function normalize(url: string): string | null {
  try {
    const u = new URL(url);
    u.hash = '';
    return u.href;
  } catch {
    return null;
  }
}

/** Alle Adressen in einem Text, ohne Satzzeichen am Ende */
export function urlsIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(URL_RE)) {
    const raw = m[0].replace(/[.,;:!?*_]+$/, '');
    out.push(raw);
    if (raw !== m[0]) out.push(m[0]);
  }
  return out;
}

export class UrlBook {
  private seen = new Set<string>();

  add(urls: string[]): void {
    for (const url of urls) {
      const u = normalize(url);
      if (!u) continue;
      if (this.seen.size > 20_000) this.seen.clear();
      this.seen.add(u);
    }
  }

  /** @param userText was der Nutzer (oder seine Firma) selbst geschrieben hat */
  known(url: string, userText: string): boolean {
    const n = normalize(url);
    if (!n) return false;
    if (this.seen.has(n) || urlsIn(userText).some((u) => normalize(u) === n)) return true;
    // „Schau auf example.com nach“: Seiten dieser Website, aber nichts, worin sich Daten verstecken lassen
    const u = new URL(n);
    if (u.search || u.username || u.password || u.port || u.pathname.length > 80 || /%/.test(u.pathname)) return false;
    const host = u.hostname.replace(/^www\./, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|[^\\w.@-]|www\\.)${host}(?![\\w-]|\\.\\w)`, 'i').test(userText);
  }
}
