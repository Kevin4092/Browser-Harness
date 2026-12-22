/**
 * Zerlegt Shell-Befehle für Regeln wie "Shell(ls *)".
 *
 * Erlaubnisse prüfen jeden Teilbefehl einzeln: "ls; rm x" passt nicht auf "ls *". Was sich nicht
 * sicher zerlegen lässt (Unterbefehle, Umleitungen, Schleifen …), gilt nie als erlaubt, sondern führt zur Rückfrage.
 * Verbote suchen großzügig: auch in Unterbefehlen, hinter Wrappern wie env oder xargs und bei /bin/rm.
 */

/** Befehle, die andere Befehle ausführen: Der Name allein sagt nicht, was passiert */
const WRAPPERS = new Set(['env', 'xargs', 'command', 'builtin', 'exec', 'nohup', 'nice', 'time', 'timeout', 'sudo', 'doas', 'stdbuf', 'setsid', 'watch', 'busybox']);
const EVALUATORS = new Set(['eval', 'source', '.', 'sh', 'bash', 'zsh', 'dash', 'ksh', 'trap', 'alias']);
const INTERPRETERS = new Set(['python', 'python3', 'node', 'js-exec', 'perl', 'ruby', 'php', 'awk', 'gawk', 'mawk', 'sqlite3']);
const KEYWORDS = new Set(['if', 'then', 'elif', 'else', 'fi', 'for', 'while', 'until', 'do', 'done', 'case', 'esac', 'select', 'function', 'coproc', '!', '[[', '{', '}']);

const ASSIGNMENT = /^[A-Za-z_]\w*(?:\[[^\]]*\])?\+?=/;

export interface SplitCommand {
  /** Teilbefehle im Wortlaut */
  parts: string[];
  /** false: enthält Teile, die hier nicht beurteilt werden können */
  simple: boolean;
}

interface Word {
  text: string;
  /** enthält eine Ersetzung ($x), der Wert steht also nicht fest */
  dynamic: boolean;
}

/** Zerlegt an ; | & und Zeilenenden, mit Rücksicht auf Anführungszeichen */
export function splitCommand(command: string): SplitCommand {
  const parts: string[] = [];
  let simple = true;
  let cur = '';
  const push = () => {
    if (cur.trim()) parts.push(cur.trim());
    cur = '';
  };
  const src = command.replace(/\\\r?\n/g, ' ');
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (c === '\\') {
      cur += c + (src[++i] ?? '');
      continue;
    }
    if (c === "'") {
      const end = src.indexOf("'", i + 1);
      if (end < 0) return { parts: [src.trim()], simple: false };
      cur += src.slice(i, end + 1);
      i = end;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== '"') {
        if (src[j] === '\\') j++;
        else if (src[j] === '`' || (src[j] === '$' && /[({]/.test(src[j + 1] ?? ''))) simple = false;
        j++;
      }
      if (j >= src.length) return { parts: [src.trim()], simple: false };
      cur += src.slice(i, j + 1);
      i = j;
      continue;
    }
    if (c === '>' || c === '<') {
      // Nur Fehlerausgaben verwerfen oder zusammenlegen ist harmlos
      const m = /^(?:>>?|<)\s*(?:\/dev\/null|&[012])(?![\w./-])/.exec(src.slice(i));
      if (!m) simple = false;
      cur += m ? m[0] : c;
      i += (m ? m[0].length : 1) - 1;
      continue;
    }
    if (c === '`' || c === '(' || c === ')' || (c === '$' && /[({'"]/.test(src[i + 1] ?? '')) || (c === '#' && /^$|\s$/.test(cur))) simple = false;
    if (c === ';' || c === '|' || c === '&' || c === '\n' || c === '\r') {
      if (c === '&' && src[i + 1] === '>') simple = false;
      push();
      continue;
    }
    cur += c;
  }
  push();
  return { parts, simple };
}

function words(part: string): Word[] {
  const out: Word[] = [];
  let text = '';
  let dynamic = false;
  let open = false;
  const push = () => {
    if (open) out.push({ text, dynamic });
    text = '';
    dynamic = false;
    open = false;
  };
  for (let i = 0; i < part.length; i++) {
    const c = part[i]!;
    if (/\s/.test(c)) {
      push();
      continue;
    }
    open = true;
    if (c === '\\') text += part[++i] ?? '';
    else if (c === "'") {
      const end = part.indexOf("'", i + 1);
      const stop = end < 0 ? part.length : end;
      text += part.slice(i + 1, stop);
      i = stop;
    } else if (c === '"') {
      for (i++; i < part.length && part[i] !== '"'; i++) {
        if (part[i] === '\\') i++;
        else if (part[i] === '$' || part[i] === '`') dynamic = true;
        text += part[i] ?? '';
      }
    } else {
      if (/[$`*?[{~]/.test(c)) dynamic = true;
      text += c;
    }
  }
  push();
  return out;
}

const nameOf = (w: string) => w.slice(w.lastIndexOf('/') + 1).toLowerCase();

/** Führt dieser Teilbefehl selbst andere Befehle oder beliebigen Code aus? */
function runsOther(ws: Word[]): boolean {
  const first = ws[0];
  if (!first || first.dynamic || ASSIGNMENT.test(first.text) || KEYWORDS.has(first.text)) return true;
  const name = nameOf(first.text);
  if (WRAPPERS.has(name) || EVALUATORS.has(name)) return true;
  if (name === 'find' || name === 'fd') return ws.some((w) => w.dynamic ? false : /^-(?:exec|execdir|ok|okdir|delete|fprint|fprintf|fls|x|X)$/.test(w.text));
  return false;
}

/**
 * Erlaubt, wenn jeder Teilbefehl für sich zu einer Regel passt.
 * @param allows prüft einen Teilbefehl gegen alle Erlaubnisregeln
 */
export function commandAllowed(command: string, allows: (part: string) => boolean): boolean {
  const { parts, simple } = splitCommand(command);
  if (!simple || !parts.length) return false;
  return parts.every((p) => !runsOther(words(p)) && allows(p));
}

export interface CommandFragments {
  /** Alle Befehle, die (auch verschachtelt) vorkommen, vereinfacht geschrieben */
  commands: string[];
  /** Es kann etwas ausgeführt werden, das hier nicht zu erkennen ist */
  opaque: boolean;
}

/** Alles, was ausgeführt werden könnte – für Verbote und Rückfragen */
export function commandFragments(command: string, depth = 0): CommandFragments {
  const commands = new Set<string>();
  let opaque = false;
  if (depth > 4) return { commands: [], opaque: true };
  const add = (r: CommandFragments) => {
    r.commands.forEach((c) => commands.add(c));
    opaque ||= r.opaque;
  };
  const { parts, simple } = splitCommand(command);
  if (!simple) {
    // Grob an allem trennen, was einen neuen Befehl beginnen kann – auch innerhalb von Anführungszeichen
    const rough = command.split(/\$\(|[`(){}\n;|&<>]|\b(?:then|do|else|elif|if|while|until)\s/).map((s) => s.trim()).filter(Boolean);
    for (const r of rough) if (r !== command.trim()) addWords(r);
  }
  for (const p of parts) addWords(p);

  function addWords(part: string): void {
    let ws = words(part);
    for (let guard = 0; guard < 20 && ws.length; guard++) {
      while (ws.length && (ASSIGNMENT.test(ws[0]!.text) || KEYWORDS.has(ws[0]!.text))) ws = ws.slice(1);
      if (!ws.length) return;
      if (ws[0]!.dynamic) opaque = true;
      const name = nameOf(ws[0]!.text);
      const rest = ws.slice(1);
      commands.add([name, ...rest.map((w) => w.text)].join(' ').trim());
      if (EVALUATORS.has(name)) {
        const c = rest.findIndex((w) => /^-\w*c$/.test(w.text));
        const code = name === 'eval' ? rest.map((w) => w.text).join(' ') : c >= 0 ? rest[c + 1]?.text : undefined;
        if (code) add(commandFragments(code, depth + 1));
        else opaque = true;
        if (rest.some((w) => w.dynamic)) opaque = true;
        return;
      }
      if (name === 'find' || name === 'fd') {
        if (rest.some((w) => w.text === '-delete')) commands.add('rm');
        const x = rest.findIndex((w) => /^-(?:exec|execdir|ok|okdir|x|X)$/.test(w.text));
        if (x < 0) return;
        ws = rest.slice(x + 1);
        continue;
      }
      if (!WRAPPERS.has(name)) return;
      // Optionen des Wrappers überspringen; jedes folgende Wort könnte der Befehl sein
      const next = rest.findIndex((w) => !w.text.startsWith('-') && !ASSIGNMENT.test(w.text) && !/^\d+[smhd]?$/.test(w.text));
      if (next < 0) return;
      for (const [k, w] of rest.entries()) if (k > next && !w.text.startsWith('-')) commands.add([nameOf(w.text), ...rest.slice(k + 1).map((y) => y.text)].join(' '));
      ws = rest.slice(next);
    }
  }
  return { commands: [...commands], opaque };
}

/** Vorschlag für „Immer erlauben“: das Programm, bei allem Zusammengesetzten nur genau dieser Befehl */
export function suggestCommand(command: string): string {
  const cmd = command.trim();
  const { parts, simple } = splitCommand(cmd);
  const ws = parts.length === 1 ? words(parts[0]!) : [];
  if (!simple || parts.length !== 1 || runsOther(ws)) return cmd;
  const first = ws[0]!.text;
  if (INTERPRETERS.has(nameOf(first))) {
    // Der Name des Interpreters allein würde beliebigen Code erlauben
    const script = ws[1];
    return script && !script.dynamic && !script.text.startsWith('-') && /\.\w+$/.test(script.text) && !/\s/.test(script.text) ? `${first} ${script.text} *` : cmd;
  }
  return `${first} *`;
}
