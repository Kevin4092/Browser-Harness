/**
 * Manche Modelle (vor allem Qwen) rutschen mitten im deutschen Satz ins Chinesische. Diese Schicht hält die betroffene
 * Stelle kurz zurück, lässt sie vom selben Modell auf Deutsch neu schreiben und gibt erst dann weiter: Im Chat, in
 * Werkzeugaufrufen und damit in Dokumenten kommt nur der deutsche Text an. Der Rest der Antwort läuft währenddessen weiter.
 *
 * Unangetastet bleiben Schriftzeichen, die schon in der Frage oder in gelesenen Dateien stehen (Zitate, Namen), und
 * Gespräche, in denen es um solche Sprachen geht.
 */
import type { ChatMessage, ChatRequest, ChatResponse, ModelClient, StreamEvent } from './types.js';

const LETTER = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}\\p{Script=Bopomofo}';
const PUNCT = '\\u3001-\\u303f\\uff01-\\uff0f\\uff1a-\\uff20\\uff3b-\\uff40\\uff5b-\\uff65';
const HAS_LETTER = new RegExp(`[${LETTER}]`, 'u');
const HAS_ANY = new RegExp(`[${LETTER}${PUNCT}]`, 'u');
/** Fremde Stelle: Schriftzeichen samt allem dazwischen, solange dort kein lateinisches Wort und kein Umbruch steht, und eine angehängte Endung („计算ed“) */
const RUN = new RegExp(`[${LETTER}](?:[^\\p{Script=Latin}\\n]*[${LETTER}${PUNCT}])?(?:(?<=[${LETTER}])\\p{Script=Latin}{1,3}(?!\\p{Script=Latin}))?`, 'gu');
const WORDS = new RegExp(`[${LETTER}]+`, 'gu');
const TOPIC = /chinesisch|mandarin|kantonesisch|japanisch|koreanisch|hanzi|kanji|hiragana|katakana/i;
const NEGATED = /\b(?:kein\w*|ohne|nicht|statt|nie)\s+(?:\p{L}+\s+)?(?:chinesisch|japanisch|koreanisch)\p{L}*/giu;

/** Leerraum und Klammer direkt vor einer Stelle; je nach Ersatz fallen sie weg */
const LEAD = /[ \t]*[([„]?[ \t]*$/;

/** So weit wird auf das Satzende gewartet, damit das Modell den Zusammenhang sieht */
const MAX_HOLD = 400;
const REPAIR_TIMEOUT_MS = 15_000;

const PUNCT_MAP: Record<string, string> = { '，': ', ', '、': ', ', '。': '. ', '：': ': ', '；': '; ', '！': '! ', '？': '? ', '（': ' (', '）': ') ', '「': '„', '」': '“', '『': '„', '』': '“', '《': '„', '》': '“', '【': ' [', '】': '] ' };

/** Vollbreite Satzzeichen zwischen deutschen Wörtern lassen sich ohne Modell ersetzen */
function plainPunctuation(s: string): string {
  return s
    .replace(new RegExp(`\\s*([${PUNCT}])[ \\t]*`, 'gu'), (m, c: string) => PUNCT_MAP[c] ?? (c >= '\uff01' && c <= '\uff5e' ? String.fromCharCode(c.charCodeAt(0) - 0xfee0) : m))
    .replace(/ +([,.;:!?)\]])/g, '$1')
    .replace(/[ \t]+$/gm, (m) => (/[ \t]$/.test(s) ? m : ''));
}

const textOf = (m: ChatMessage): string => (typeof m.content === 'string' ? m.content : (m.content ?? []).map((p) => (p.type === 'text' ? p.text : '')).join('\n'));

/** Geht es im Gespräch um solche Sprachen? Dann nichts anfassen. */
function wanted(messages: ChatMessage[]): boolean {
  return messages.some((m) => {
    if (m.role !== 'user' && m.role !== 'system') return false;
    const t = textOf(m);
    if (TOPIC.test(t.replace(NEGATED, ''))) return true;
    if (m.role !== 'user' || !HAS_LETTER.test(t)) return false;
    const foreign = (t.match(WORDS) ?? []).join('').length;
    return foreign * 5 > foreign + (t.match(/\p{Script=Latin}/gu)?.length ?? 0);
  });
}

/** Liefert den deutschen Ersatz je fremder Stelle. literals sind die Textstücke davor, dazwischen und dahinter (eins mehr als runs). */
type Rewrite = (before: string, literals: string[], runs: string[]) => Promise<string[]>;

/** Zerlegt den Textstrom in fertige und zurückgehaltene Stücke. Das Ergebnis hängt nicht davon ab, wie der Strom gestückelt ist. */
class Cleaner {
  private raw = '';
  /** bis hier ist raw weitergegeben */
  private done = 0;
  private queue: Promise<void> = Promise.resolve();
  private open = 0;
  result = '';

  constructor(
    private rewrite: Rewrite,
    private known: (run: string) => boolean,
    private emit: (text: string) => void,
  ) {}

  push(delta: string): void {
    this.raw += delta;
    this.advance(false);
  }

  async end(): Promise<string> {
    this.advance(true);
    await this.queue;
    return this.result;
  }

  private advance(last: boolean): void {
    for (;;) {
      const rest = this.raw.slice(this.done);
      const at = rest.search(HAS_ANY);
      if (at < 0) {
        // Leerraum und offene Klammer am Ende warten auf das nächste Stück: Folgt eine fremde Stelle, gehören sie dazu
        const text = last ? rest : rest.replace(LEAD, '');
        this.pass(text);
        this.done += text.length;
        return;
      }
      const start = rest.slice(0, at).replace(LEAD, '').length;
      if (start > 0) {
        this.pass(rest.slice(0, start));
        this.done += start;
        continue;
      }
      const end = /[.!?。！？](?=\s)|\n/.exec(rest);
      let length = end ? end.index + (end[0] === '\n' ? 0 : 1) : 0;
      if (!end || length > MAX_HOLD) {
        if (rest.length >= MAX_HOLD) length = MAX_HOLD;
        else if (last) length = rest.length;
        else return;
      }
      const lineStart = this.raw.lastIndexOf('\n', this.done - 1) + 1;
      this.hold(this.raw.slice(lineStart, this.done), rest.slice(0, length));
      this.done += length;
    }
  }

  private pass(text: string): void {
    if (!text) return;
    if (!this.open) return this.out(text);
    this.queue = this.queue.then(() => this.out(text));
  }

  private hold(before: string, text: string): void {
    this.open++;
    this.queue = this.queue.then(async () => {
      this.out(await this.repair(before, text));
      this.open--;
    });
  }

  private out(text: string): void {
    if (!text) return;
    this.result += text;
    this.emit(text);
  }

  private async repair(before: string, text: string): Promise<string> {
    const literals: string[] = [''];
    const runs: string[] = [];
    let from = 0;
    for (const m of text.matchAll(RUN)) {
      literals[literals.length - 1] += plainPunctuation(text.slice(from, m.index));
      from = m.index + m[0].length;
      if (this.known(m[0])) literals[literals.length - 1] += m[0];
      else {
        runs.push(m[0]);
        literals.push('');
      }
    }
    literals[literals.length - 1] += plainPunctuation(text.slice(from));
    const german = runs.length ? await this.rewrite(before, literals, runs) : [];
    let out = literals[0]!;
    german.forEach((g, i) => {
      const next = literals[i + 1]!;
      const said = (before + out).replace(/[\s([„]+$/, '');
      // Wiederholt der Ersatz nur, was direkt davor steht, fällt das Doppelte weg
      const [first = ''] = /^[\p{L}\d]+/u.exec(g) ?? [];
      if (first && new RegExp(`(?:^|[^\\p{L}\\d])${first}$`, 'iu').test(said)) g = g.slice(first.length).trim();
      if (!g) out = out.replace(/[ \t]+$/, '') + (/[\p{L}\d]$/u.test(out.trimEnd()) && /^[\p{L}\d]/u.test(next) ? ' ' : '') + next;
      else {
        // Chinesisch steht ohne Leerzeichen am Nachbarwort
        const gapBefore = /[\p{L}\d,;:]$/u.test(before + out) && /^[\p{L}\d]/u.test(g) ? ' ' : '';
        const gapAfter = /^[\p{L}\d(]/u.test(next) && /[\p{L}\d.,;:!?]$/u.test(g) ? ' ' : '';
        out += gapBefore + g + gapAfter + next;
      }
    });
    return out.replace(/[ \t]*(?:\([ \t]*\)|\[[ \t]*\]|„[ \t]*“)/g, '');
  }
}

export class ScriptGuard implements ModelClient {
  constructor(private inner: ModelClient) {}

  async chat(req: ChatRequest, onEvent?: (e: StreamEvent) => void): Promise<ChatResponse> {
    if (wanted(req.messages)) return this.inner.chat(req, onEvent);
    let sources: string | undefined;
    const known = (run: string): boolean => {
      sources ??= req.messages.filter((m) => m.role !== 'assistant').map(textOf).join('\n');
      return (run.match(WORDS) ?? []).every((w) => sources!.includes(w));
    };
    // Der Strom und die fertige Nachricht enthalten dieselben Stellen: nur einmal fragen
    const memo = new Map<string, Promise<string[]>>();
    const once = (key: string, ask: () => Promise<string[]>): Promise<string[]> => {
      let p = memo.get(key);
      if (!p) memo.set(key, (p = ask()));
      return p;
    };
    const rewrite: Rewrite = (before, literals, runs) => once(`${before.trim().slice(-60)}\0${literals.join('\0')}\0${runs.join('\0')}`, () => this.translate(req, before, literals, runs));
    const clean = (text: string) => {
      const c = new Cleaner(rewrite, known, () => undefined);
      c.push(text);
      return c.end();
    };

    const live = new Cleaner(rewrite, known, (delta) => onEvent?.({ type: 'text', delta }));
    const res = await this.inner.chat(req, (e) => (e.type === 'text' ? live.push(e.delta) : onEvent?.(e)));
    await live.end();
    const message = { ...res.message };
    if (typeof message.content === 'string' && HAS_ANY.test(message.content)) message.content = await clean(message.content);
    if (message.tool_calls) message.tool_calls = await Promise.all(message.tool_calls.map(async (t) => ({ ...t, function: { ...t.function, arguments: await cleanArguments(t.function.arguments, clean) } })));
    return { ...res, message };
  }

  /** Erst den ganzen Satz neu schreiben lassen (richtiger Satzbau), sonst Stelle für Stelle; was dann noch fremd ist, fällt weg. */
  private async translate(req: ChatRequest, before: string, literals: string[], runs: string[]): Promise<string[]> {
    const sentence = before.split(/(?<=[.!?:])\s+/).at(-1)!.slice(-300);
    const mixed = sentence + literals.map((l, i) => l + (runs[i] ?? '')).join('');
    const length = runs.join('').length;
    const whole = await this.ask(req, `In diesen deutschen Text sind versehentlich chinesische Wörter geraten:\n\n${mixed.trim()}\n\nSchreib den Text noch einmal, mit deutschen Wörtern an diesen Stellen, sinngetreu und grammatisch richtig. Alles andere übernimmst du Zeichen für Zeichen, auch Satzzeichen und Formatierung. Antworte nur mit dem Text.`, mixed.length + length * 4);
    const found = whole && align(whole, sentence, literals);
    if (found) return found;
    const out: string[] = [];
    for (const [i, run] of runs.entries()) {
      const done = sentence + literals.slice(0, i + 1).map((l, k) => l + (out[k] ?? '')).join('');
      const g = await this.ask(req, `In einem deutschen Text ist eine Stelle versehentlich auf Chinesisch geraten, hier zwischen ⟦ und ⟧:\n\n${done}⟦${run}⟧${literals[i + 1]!.slice(0, 200)}\n\nWas bedeutet ⟦${run}⟧ auf Deutsch? Antworte nur mit dem Wortlaut, der an diese Stelle gehört: sinngetreu, grammatisch passend, ohne Klammern, Anführungszeichen und Erklärung.`, run.length * 4);
      out.push((g && g.length <= run.length * 14 + 60 ? g : '').replace(/^[\s⟦„"]+|[\s⟧“"]+$/g, ''));
    }
    return out;
  }

  private async ask(req: ChatRequest, content: string, tokens: number): Promise<string | null> {
    for (const temperature of [0, 0.4]) {
      if (req.signal?.aborted) return null;
      try {
        const timeout = AbortSignal.timeout(REPAIR_TIMEOUT_MS);
        const res = await this.inner.chat({ model: req.model, priority: req.priority, thinking: false, temperature, max_tokens: 80 + tokens, signal: req.signal ? AbortSignal.any([req.signal, timeout]) : timeout, messages: [{ role: 'user', content }] });
        const text = textOf(res.message).trim();
        if (text && !HAS_LETTER.test(text)) return text;
      } catch {
        /* nächster Versuch */
      }
    }
    return null;
  }
}

/** Findet im neu geschriebenen Satz, was an den fremden Stellen steht. null, wenn sich sonst etwas geändert hat. */
function align(whole: string, sentence: string, literals: string[]): string[] | null {
  const esc = (t: string) => t.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  const [first, ...rest] = literals;
  const m = new RegExp(`^\\s*${esc(sentence + first)}\\s*${rest.map((l) => `(.*?)\\s*${esc(l)}`).join('\\s*')}\\s*$`, 's').exec(whole);
  return m && m.slice(1).map((g) => g.trim());
}

async function cleanArguments(json: string, clean: (s: string) => Promise<string>): Promise<string> {
  if (!HAS_ANY.test(json) && !/\\u[2-9a-f][0-9a-f]{3}/i.test(json)) return json;
  const walk = async (v: unknown): Promise<unknown> => {
    if (typeof v === 'string') return HAS_ANY.test(v) ? clean(v) : v;
    if (Array.isArray(v)) return Promise.all(v.map(walk));
    if (v && typeof v === 'object') return Object.fromEntries(await Promise.all(Object.entries(v).map(async ([k, x]) => [k, await walk(x)] as const)));
    return v;
  };
  try {
    return JSON.stringify(await walk(JSON.parse(json)));
  } catch {
    return json;
  }
}
