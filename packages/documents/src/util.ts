/** Gemeinsame Hilfsfunktionen. */

/** Schneidet Text auf maxChars zu und hängt einen deutschen Hinweis an. */
export function truncateText(text: string, maxChars?: number): { text: string; truncated: boolean } {
  if (maxChars === undefined || maxChars < 0 || text.length <= maxChars) return { text, truncated: false };
  const rest = text.length - maxChars;
  return {
    text: `${text.slice(0, maxChars)}\n\n[… gekürzt: ${rest} weitere Zeichen nicht angezeigt]`,
    truncated: true,
  };
}

export function decodeXmlEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => safeCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => safeCodePoint(parseInt(d, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

function safeCodePoint(n: number): string {
  try {
    return String.fromCodePoint(n);
  } catch {
    return '';
  }
}

export function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    // ungültige XML-Zeichen entfernen
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
}

export function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Spaltenbuchstaben (0 → A, 26 → AA). */
export function colLetter(index: number): string {
  let n = index;
  let s = '';
  do {
    s = String.fromCharCode(65 + (n % 26)) + s;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return s;
}

export function toDataUrlBase64(bytes: Uint8Array): string {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}
