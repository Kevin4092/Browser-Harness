/** Zitatprüfung ohne Modell: Steht das Zitat wirklich in der Quelle? */

/** Kürzere Fundstellen belegen nichts */
export const MIN_QUOTE = 15;

/** Vereinheitlicht Leerraum, Anführungszeichen, Striche, Trennungen und Markdown-Auszeichnung */
export function normalizeForQuote(text: string): string {
  return (
    text
      .normalize('NFKC')
      .replace(/­/g, '')
      // Verweise [Text](Adresse) → Text, Fußnoten [12] weg
      .replace(/!?\[((?:\\.|[^\]\\])*)\]\((?:[^()\s]|\([^()]*\))*(?:\s+"[^"]*")?\)/g, '$1')
      .replace(/\\?\[\s*(?:\d{1,3}|Anm\.?\s*\d+)\s*\\?\]/g, '')
      .replace(/\\(.)/g, '$1')
      .replace(/[*_`#>|]+/g, ' ')
      // Trennung am Zeilenende: „Ein-\ngabe“
      .replace(/(\p{L})[-‐‑]\s*\n\s*(?=\p{Ll})/gu, '$1')
      .replace(/[‐‑‒–—―−]/g, '-')
      .replace(/[„“”«»‹›‘’‚′″<"]/g, "'")
      .replace(/''/g, "'")
      .replace(/\s+/g, ' ')
      .replace(/ ([.,;:!?)])/g, '$1')
      .replace(/\( /g, '(')
      .trim()
      .toLowerCase()
  );
}

/** Auslassungen (… oder ...) sind erlaubt, wenn jedes Stück in dieser Reihenfolge vorkommt */
export function quoteFound(quote: string, source: string | { normalized: string }): boolean {
  const hay = typeof source === 'string' ? normalizeForQuote(source) : source.normalized;
  const parts = normalizeForQuote(quote)
    .replace(/^['\s…]+|['\s…]+$/g, '')
    .split(/\s*(?:\[(?:…|\.{3})\]|\((?:…|\.{3})\)|…|\.{3})\s*/)
    .map((p) => p.replace(/^['\s]+|['\s.,;:]+$/g, ''))
    .filter(Boolean);
  if (!parts.length || parts.join('').length < MIN_QUOTE) return false;
  let at = 0;
  for (const p of parts) {
    const found = hay.indexOf(p, at);
    if (found < 0) return false;
    at = found + p.length;
  }
  return true;
}

/** Zahlen mit mindestens zwei Ziffern, ohne Trennzeichen („1.234,5“ und „1,234.5“ → „12345“) */
export function numbersIn(text: string): string[] {
  return (text.match(/\d(?:[\d.,  ']*\d)?/g) ?? []).map((n) => n.replace(/\D/g, '')).filter((n) => n.length >= 2);
}
