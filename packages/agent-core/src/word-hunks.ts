/** Eine geänderte Stelle: [from, to) im alten Text wird zu text; from === to heißt reine Einfügung */
export interface WordHunk {
  from: number;
  to: number;
  text: string;
}

/**
 * Was sich zwischen zwei Fassungen eines Satzes wirklich ändert, wortweise. Für die Änderungsverfolgung:
 * Wer prüft, soll „1 Monat“ → „3 Monate“ sehen und nicht den ganzen Absatz gestrichen und neu.
 */
export function wordHunks(before: string, after: string): WordHunk[] {
  const cut = (s: string) => s.match(/\s+|[\p{L}\p{N}]+(?:[.,:/-][\p{L}\p{N}]+)*|./gsu) ?? [];
  const [a, b] = [cut(before), cut(after)];
  const whole = [{ from: 0, to: before.length, text: after }];
  if (before === after) return [];
  if (a.length * b.length > 1_000_000) return whole;
  // Längste gemeinsame Folge, von hinten gefüllt
  const w = b.length + 1;
  const len = new Uint32Array((a.length + 1) * w);
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) len[i * w + j] = a[i] === b[j] ? len[(i + 1) * w + j + 1]! + 1 : Math.max(len[(i + 1) * w + j]!, len[i * w + j + 1]!);
  const hunks: WordHunk[] = [];
  let [i, j, pos, kept] = [0, 0, 0, 0];
  let open: WordHunk | undefined;
  let gap = '';
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      gap += a[i]!;
      pos += a[i]!.length;
      kept += a[i]!.trim().length;
      i++;
      j++;
      continue;
    }
    // Nur durch Leerzeichen getrennte Stellen gehören zusammen
    if (!open || gap.trim()) hunks.push((open = { from: pos, to: pos, text: '' }));
    else {
      open.text += gap;
      open.to = pos;
    }
    gap = '';
    if (j >= b.length || (i < a.length && len[(i + 1) * w + j]! >= len[i * w + j + 1]!)) {
      pos += a[i++]!.length;
      open.to = pos;
    } else open.text += b[j++]!;
  }
  return kept < Math.max(before.length, after.length) * 0.35 ? whole : hunks;
}
