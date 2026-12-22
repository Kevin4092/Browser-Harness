/** Quellen ohne Modell aufbereiten: Adressen vereinheitlichen, Doppeltes entfernen, nach Bezug ordnen, kürzen. */

const TRACKING = /^(utm_\w+|fbclid|gclid|msclkid|mc_cid|mc_eid|ref|ref_src|igshid|wt_mc|cmpid)$/i;

/** Aufzurufende Adresse ohne Anker und Kennungen zur Nachverfolgung; null, wenn keine http(s)-Adresse */
export function normalizeUrl(input: string): string | null {
  let u: URL;
  try {
    u = new URL(input.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.username || u.password) return null;
  u.hash = '';
  for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
  return u.toString();
}

/** Vergleichsschlüssel: http/https, „www.“, Schrägstrich am Ende und Reihenfolge der Parameter zählen nicht */
export function urlKey(input: string): string | null {
  const n = normalizeUrl(input);
  if (!n) return null;
  const u = new URL(n);
  u.searchParams.sort();
  const query = u.searchParams.toString();
  return `${siteOf(n)}${u.port ? `:${u.port}` : ''}${u.pathname.replace(/\/+$/, '').replace(/\/index\.(html?|php)$/i, '')}${query ? `?${query}` : ''}`;
}

/** Website für die Begrenzung je Anbieter */
export function siteOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^(www|m|amp)\./, '');
  } catch {
    return '';
  }
}

/** Adressen, die wörtlich im Text stehen */
export function extractUrls(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/https?:\/\/[^\s<>"'`|\\^{}[\]]+/g)) {
    const url = normalizeUrl(m[0].replace(/[.,;:!?)»“”]+$/, ''));
    if (url) out.add(url);
  }
  return [...out];
}

const STOP = new Set(
  ('der die das den dem des ein eine einer einen einem eines und oder aber auch als am an auf aus bei bis für gegen im in ist sind war wie was wer wo wann warum welche welcher welches mit nach über unter vom von vor zu zum zur nicht noch nur sich sie er es wird werden hat haben kann können man mich mir dass denn doch schon sehr mehr gibt es ' +
    'the a an of to in on for and or is are was be with from by as at it that this these those what which who how why when where do does can about into than').split(/\s+/),
);

/** Wörter für den Vergleich; lange Wörter auf den Anfang gekürzt, damit Beugungen zusammenfallen */
export function tokens(text: string): string[] {
  const out: string[] = [];
  for (const w of text.toLowerCase().normalize('NFC').split(/[^\p{L}\p{N}]+/u)) {
    if (w.length < 2 || STOP.has(w)) continue;
    out.push(w.length > 7 ? w.slice(0, 7) : w);
  }
  return out;
}

/** Gewichtung nach Seltenheit: Wörter, die fast jeder Text enthält, zählen wenig */
export function scorer(topics: string[], corpus: string[]): (text: string) => number {
  const docs = corpus.map((c) => new Set(tokens(c)));
  const weight = new Map<string, number>();
  for (const t of new Set(topics.flatMap(tokens))) {
    const n = docs.filter((d) => d.has(t)).length;
    weight.set(t, Math.log(1 + (docs.length + 1) / (n + 1)));
  }
  const groups = topics.map((t) => [...new Set(tokens(t))]).filter((g) => g.length);
  return (text) => {
    const have = new Set(tokens(text));
    let total = 0;
    let best = 0;
    for (const g of groups) {
      const all = g.reduce((s, t) => s + weight.get(t)!, 0) || 1;
      const hit = g.reduce((s, t) => s + (have.has(t) ? weight.get(t)! : 0), 0) / all;
      total += hit;
      best = Math.max(best, hit);
    }
    return best * 2 + total / (groups.length || 1);
  };
}

export interface Rankable {
  key: string;
  title: string;
  snippet: string;
  /** Website bzw. Ordner für die Begrenzung; leer = unbegrenzt */
  site?: string;
  /** Vom Nutzer genannt: immer zuerst */
  pinned?: boolean;
  /** Fundstellen: bei wie vielen Anfragen und wie weit oben */
  rank?: number;
}

/** Gleiche Schlüssel und gleichlautende Treffer zusammenführen; mehrfach gefundene gewinnen */
export function mergeHits<T extends Rankable>(hits: T[]): T[] {
  const byKey = new Map<string, T>();
  const byText = new Map<string, string>();
  for (const h of hits) {
    const snippet = h.snippet.replace(/\s+/g, ' ').trim().toLowerCase();
    const text = snippet.length > 60 ? `${h.title.trim().toLowerCase()}|${snippet.slice(0, 200)}` : '';
    const key = byKey.has(h.key) ? h.key : (text && byText.get(text)) || h.key;
    const prev = byKey.get(key);
    if (prev) {
      prev.rank = (prev.rank ?? 0) + (h.rank ?? 0);
      prev.pinned ||= h.pinned;
    } else {
      byKey.set(key, { ...h, key });
      if (text) byText.set(text, key);
    }
  }
  return [...byKey.values()];
}

/**
 * Mindestbezug eines Suchtreffers: Fallen Suchdienste aus, liefern die übrigen oft völlig Themenfremdes.
 * Verlangt werden zwei gemeinsame Wörter mit Frage, Teilfragen oder Suchanfragen (bei sehr kurzen Fragen eines).
 */
export function relevant(hit: { title: string; snippet: string }, topics: string[]): boolean {
  const wanted = new Set(topics.flatMap(tokens));
  const shared = new Set(tokens(`${hit.title} ${hit.snippet}`).filter((t) => wanted.has(t)));
  return shared.size >= (wanted.size < 5 ? 1 : 2);
}

/** Die besten Treffer zu den Themen, je Website begrenzt */
export function selectHits<T extends Rankable>(hits: T[], topics: string[], max: number, perSite = 2, taken: Record<string, number> = {}): T[] {
  const score = scorer(topics, hits.map((h) => `${h.title} ${h.snippet}`));
  const scored = hits.map((h) => ({ h, s: (h.pinned ? 1000 : 0) + score(`${h.title} ${h.title} ${h.snippet}`) + Math.min(h.rank ?? 0, 3) * 0.3 }));
  scored.sort((a, b) => b.s - a.s);
  const count = { ...taken };
  const out: T[] = [];
  for (const { h } of scored) {
    if (out.length >= max) break;
    if (h.site && !h.pinned) {
      if ((count[h.site] ?? 0) >= perSite) continue;
      count[h.site] = (count[h.site] ?? 0) + 1;
    }
    out.push(h);
  }
  return out;
}

/** Lange Texte auf die passenden Abschnitte kürzen, in ihrer ursprünglichen Reihenfolge */
export function excerpt(text: string, topics: string[], max: number): string {
  if (text.length <= max) return text;
  const parts: string[] = [];
  for (const block of text.split(/\n{2,}/)) {
    for (let i = 0; i < block.length; i += 1500) parts.push(block.slice(i, i + 1500));
  }
  const score = scorer(topics, parts);
  const scored = parts.map((p, i) => ({ i, p, s: score(p) / (1 + Math.max(0, 80 - p.length) / 20) + (i < 2 ? 0.5 : 0) }));
  scored.sort((a, b) => b.s - a.s || a.i - b.i);
  const keep: typeof scored = [];
  let size = 0;
  for (const p of scored) {
    if (size + p.p.length > max) continue;
    keep.push(p);
    size += p.p.length + 2;
  }
  keep.sort((a, b) => a.i - b.i);
  return keep.map((p, k) => (k && p.i !== keep[k - 1]!.i + 1 ? `[…]\n\n${p.p}` : p.p)).join('\n\n');
}

/** Kurzer Fingerabdruck, um inhaltsgleiche Seiten zu erkennen (FNV-1a über die Wörter) */
export function contentHash(text: string): string {
  const s = tokens(text).join(' ').slice(0, 20_000);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return `${h.toString(36)}:${s.length}`;
}
