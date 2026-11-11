export interface DiffPart {
  type: 'same' | 'ins' | 'del';
  text: string;
}

const tokenize = (s: string) => s.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? [];

/** Wortgenauer Vergleich (längste gemeinsame Teilfolge). null, wenn die Texte zu lang sind. */
export function diffWords(before: string, after: string, maxTokens = 1800): DiffPart[] | null {
  const a = tokenize(before);
  const b = tokenize(after);
  if (a.length > maxTokens || b.length > maxTokens) return null;
  const n = a.length;
  const m = b.length;
  const w = m + 1;
  const dp = new Uint16Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * w + j] = a[i] === b[j] ? dp[(i + 1) * w + j + 1]! + 1 : Math.max(dp[(i + 1) * w + j]!, dp[i * w + j + 1]!);
    }
  }
  const parts: DiffPart[] = [];
  const push = (type: DiffPart['type'], text: string) => {
    const last = parts[parts.length - 1];
    if (last && last.type === type) last.text += text;
    else parts.push({ type, text });
  };
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      push('same', a[i]!);
      i++;
      j++;
    } else if (dp[(i + 1) * w + j]! >= dp[i * w + j + 1]!) push('del', a[i++]!);
    else push('ins', b[j++]!);
  }
  while (i < n) push('del', a[i++]!);
  while (j < m) push('ins', b[j++]!);
  return mergeChanges(parts);
}

/** Änderungen, die nur durch Leerraum getrennt sind, zu einem Block (erst gelöscht, dann eingefügt) zusammenfassen */
function mergeChanges(parts: DiffPart[]): DiffPart[] {
  const out: DiffPart[] = [];
  let del = '';
  let ins = '';
  const flush = () => {
    if (del) out.push({ type: 'del', text: del });
    if (ins) out.push({ type: 'ins', text: ins });
    del = '';
    ins = '';
  };
  parts.forEach((p, k) => {
    const between = p.type === 'same' && /^\s+$/.test(p.text) && (del || ins) && parts[k + 1] && parts[k + 1]!.type !== 'same';
    if (p.type === 'del') del += p.text;
    else if (p.type === 'ins') ins += p.text;
    else if (between) {
      del += p.text;
      ins += p.text;
    } else {
      flush();
      out.push(p);
    }
  });
  flush();
  return out;
}

/** Lange unveränderte Abschnitte einklappen: "… 12 unveränderte Wörter …" */
export function collapseSame(parts: DiffPart[], keep = 60): DiffPart[] {
  return parts.map((p) => {
    if (p.type !== 'same' || p.text.length <= keep * 2 + 40) return p;
    const hidden = p.text.slice(keep, p.text.length - keep);
    return { type: 'same', text: `${p.text.slice(0, keep)} … ${hidden.trim().split(/\s+/).length} unveränderte Wörter … ${p.text.slice(p.text.length - keep)}` };
  });
}
