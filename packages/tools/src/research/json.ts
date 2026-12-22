/** Tolerantes Lesen von JSON-Antworten: Modelle schreiben gern Text oder einen Codeblock darum und brechen mitten ab. */

export type JsonObject = Record<string, unknown>;

const isObject = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * Gerade Anführungszeichen mitten im Text maskieren. Deutsche Antworten enthalten oft „Wort" mit geradem Schlusszeichen,
 * das die Zeichenkette zu früh beendet. Ein Zeichen schließt nur, wenn danach folgt, was in JSON folgen muss.
 */
function escapeInner(s: string): string {
  let out = '';
  let inString = false;
  let opened = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (!inString) {
      if (c === '"') {
        inString = true;
        opened = false;
      }
      out += c;
      continue;
    }
    if (c === '\\') {
      out += c + (s[++i] ?? '');
      continue;
    }
    if (c === '\n') {
      out += '\\n';
      continue;
    }
    if (c === '„') opened = true;
    else if (c === '“' || c === '”') opened = false;
    if (c === '"') {
      const rest = s.slice(i + 1);
      const closes = /^\s*(?:$|[}\]:]|,\s*(?:["{[\d-]|true|false|null|[}\]]))/.test(rest);
      // Nach „ gehört das erste gerade Zeichen zum Wort, außer es wäre sonst keines mehr da, das die Zeichenkette schließt
      const later = opened && /^[^"\n]*"\s*(?:$|[}\]:,])/.test(rest) && !/^\s*(?:[}\]]|,\s*"[^"]*"\s*:)/.test(rest);
      if (closes && !later) inString = false;
      else {
        out += '\\"';
        opened = false;
        continue;
      }
    }
    out += c;
  }
  return out;
}

function tryParse(s: string): JsonObject | null {
  for (const candidate of [s, s.replace(/,\s*([}\]])/g, '$1'), escapeInner(s)]) {
    try {
      const v: unknown = JSON.parse(candidate);
      if (isObject(v)) return v;
    } catch {
      /* nächster Versuch */
    }
  }
  return null;
}

/** Letztes JSON-Objekt im Text, das accept erfüllt */
export function lastJsonObject(text: string, accept: (o: JsonObject) => boolean = () => true): JsonObject | null {
  for (let end = text.lastIndexOf('}'); end >= 0; end = end > 0 ? text.lastIndexOf('}', end - 1) : -1) {
    for (let at = text.indexOf('{'); at >= 0 && at < end; at = text.indexOf('{', at + 1)) {
      const v = tryParse(text.slice(at, end + 1));
      if (v && accept(v)) return v;
    }
  }
  return null;
}

/** Vergessene oder überzählige schließende Klammern richtigstellen, z. B. ["a","b"} statt ["a","b"]} */
function balance(text: string): JsonObject | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) return null;
  const stack: string[] = [];
  let out = '';
  let inString = false;
  for (let i = start; i <= end; i++) {
    const c = text[i]!;
    if (inString) {
      out += c;
      if (c === '\\') out += text[++i] ?? '';
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === '{' || c === '[') stack.push(c === '{' ? '}' : ']');
    else if (c === '}' || c === ']') {
      if (!stack.includes(c)) continue;
      while (stack.at(-1) !== c) out += stack.pop();
      stack.pop();
    }
    out += c;
  }
  return tryParse(out + stack.reverse().join(''));
}

/** Abgeschnittene Antwort: am letzten vollständigen Wert abschneiden und die offenen Klammern schließen */
function repairTruncated(text: string): JsonObject | null {
  const start = text.indexOf('{');
  if (start < 0) return null;
  const stack: string[] = [];
  /** Stellen, an denen ein Objekt oder eine Liste vollständig endet, mit den dann noch offenen Klammern */
  const cuts: { at: number; open: string[] }[] = [];
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i]!;
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{' || c === '[') stack.push(c === '{' ? '}' : ']');
    else if (c === '}' || c === ']') {
      stack.pop();
      cuts.push({ at: i + 1, open: [...stack] });
    }
  }
  for (let k = cuts.length - 1; k >= 0 && k >= cuts.length - 20; k--) {
    const { at, open } = cuts[k]!;
    const v = tryParse(text.slice(start, at) + open.reverse().join(''));
    if (v) return v;
  }
  return null;
}

/** JSON-Antwort mit mindestens einem der erwarteten Felder; null, wenn nichts Brauchbares dabei ist */
export function parseReply(text: string, keys: string[]): JsonObject | null {
  const clean = text.replace(/<think>[\s\S]*?(<\/think>|$)/gi, '');
  const accept = (o: JsonObject) => keys.some((k) => k in o);
  const found = lastJsonObject(clean, accept);
  if (found) return found;
  const balanced = balance(clean);
  if (balanced && accept(balanced)) return balanced;
  const repaired = repairTruncated(clean);
  return repaired && accept(repaired) ? repaired : null;
}

/**
 * Liste flacher Objekte, z. B. {"fakten":[{…},{…}]}, Eintrag für Eintrag gelesen: Ein kaputter Eintrag kostet nur sich selbst.
 * lost = erkennbar begonnene, aber unlesbare Einträge
 */
export function parseItems(text: string, key: string): { items: JsonObject[]; lost: number } | null {
  const clean = text.replace(/<think>[\s\S]*?(<\/think>|$)/gi, '');
  const strict = lastJsonObject(clean, (o) => key in o);
  if (strict && Array.isArray(strict[key])) return { items: (strict[key] as unknown[]).filter(isObject), lost: 0 };
  const at = clean.lastIndexOf(`"${key}"`);
  if (at < 0) return null;
  const body = clean.slice(at + key.length + 2);
  // Jeder Eintrag beginnt mit einer Klammer und einem Feldnamen
  const starts = [...body.matchAll(/\{\s*"[^"]{1,40}"\s*:/g)].map((m) => m.index);
  const items: JsonObject[] = [];
  let lost = 0;
  starts.forEach((from, i) => {
    const piece = body.slice(from, starts[i + 1] ?? body.length);
    let found: JsonObject | null = null;
    for (let end = piece.lastIndexOf('}'); end > 0 && !found; end = piece.lastIndexOf('}', end - 1)) found = tryParse(piece.slice(0, end + 1));
    if (found) items.push(found);
    else lost++;
  });
  return { items, lost };
}
