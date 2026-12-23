import type { ToolCall } from './types.js';

/**
 * Trennt <think>…</think> vom sichtbaren Text, auch wenn der Strom
 * die Tags über mehrere Stücke verteilt.
 */
export class ThinkSplitter {
  private inThink = false;
  private pending = '';
  private sawContent = false;

  constructor(startInThink = false) {
    this.inThink = startInThink;
  }

  push(chunk: string): { text: string; reasoning: string } {
    let s = this.pending + chunk;
    this.pending = '';
    let text = '';
    let reasoning = '';
    while (s.length) {
      const tag = this.inThink ? '</think>' : '<think>';
      const i = s.indexOf(tag);
      if (i >= 0) {
        if (this.inThink) reasoning += s.slice(0, i);
        else text += s.slice(0, i);
        s = s.slice(i + tag.length);
        this.inThink = !this.inThink;
        continue;
      }
      // mögliches angeschnittenes Tag am Ende zurückhalten
      let keep = 0;
      for (let k = Math.min(tag.length - 1, s.length); k > 0; k--) {
        if (tag.startsWith(s.slice(-k))) {
          keep = k;
          break;
        }
      }
      const out = s.slice(0, s.length - keep);
      this.pending = s.slice(s.length - keep);
      if (this.inThink) reasoning += out;
      else text += out;
      s = '';
    }
    if (!this.sawContent && text.trim()) this.sawContent = true;
    return { text, reasoning };
  }

  flush(): { text: string; reasoning: string } {
    const p = this.pending;
    this.pending = '';
    return this.inThink ? { text: '', reasoning: p } : { text: p, reasoning: '' };
  }
}

let counter = 0;
export function newToolCallId(): string {
  counter = (counter + 1) % 1_000_000;
  return `call_${Date.now().toString(36)}${counter.toString(36)}`;
}

/**
 * Fallback für Server ohne Tool-Parser: Qwen/Hermes schreibt
 * <tool_call>{"name": "...", "arguments": {...}}</tool_call> in den Text.
 * Auch das XML-Format von Qwen3-Coder (<function=Name><parameter=x>…) wird erkannt.
 */
export function extractTextToolCalls(content: string): { text: string; calls: ToolCall[] } {
  const calls: ToolCall[] = [];
  // Manche Server liefern das schließende </tool_call> nicht mit
  const re = /<tool_call>\s*([\s\S]*?)\s*(?:<\/tool_call>|$)/g;
  const text = content.replace(re, (_m, body: string) => {
    const call = parseToolCallBody(body.trim());
    if (!call) return _m;
    calls.push(call);
    return '';
  });
  return { text: text.trim(), calls };
}

function parseToolCallBody(body: string): ToolCall | null {
  // JSON-Variante
  try {
    const obj = JSON.parse(body);
    if (obj && typeof obj.name === 'string') {
      const args = typeof obj.arguments === 'string' ? obj.arguments : JSON.stringify(obj.arguments ?? obj.parameters ?? {});
      return { id: newToolCallId(), type: 'function', function: { name: obj.name, arguments: args } };
    }
  } catch {
    /* evtl. XML */
  }
  // XML-Variante
  const fn = /<function=([^>\s]+)>([\s\S]*?)(?:<\/function>|$)/.exec(body);
  if (fn) {
    const args: Record<string, unknown> = {};
    const pre = /<parameter=([^>\s]+)>\s?([\s\S]*?)\s?<\/parameter>/g;
    let m: RegExpExecArray | null;
    while ((m = pre.exec(fn[2]!))) {
      const raw = m[2]!;
      try {
        args[m[1]!] = JSON.parse(raw);
      } catch {
        args[m[1]!] = raw;
      }
    }
    return { id: newToolCallId(), type: 'function', function: { name: fn[1]!, arguments: JSON.stringify(args) } };
  }
  return null;
}

/** Repariert häufige JSON-Fehler lokaler Modelle in Tool-Argumenten. */
export function parseToolArguments(raw: string): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  const text = (raw ?? '').trim() || '{}';
  const attempts = [
    text,
    // ```json … ``` entfernen
    text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''),
    // abschließende Kommas
    text.replace(/,\s*([}\]])/g, '$1'),
  ];
  for (const a of attempts) {
    try {
      const v = JSON.parse(a);
      if (v && typeof v === 'object' && !Array.isArray(v)) return { ok: true, value: v };
      if (typeof v === 'string') {
        const inner = JSON.parse(v);
        if (inner && typeof inner === 'object') return { ok: true, value: inner };
      }
    } catch {
      /* weiter */
    }
  }
  return { ok: false, error: `Argumente sind kein gültiges JSON: ${text.slice(0, 200)}` };
}
