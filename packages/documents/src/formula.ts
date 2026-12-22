/**
 * Kleiner Formelrechner für die Ansicht von Excel-Dateien. Nach einer Änderung stehen in der Datei noch die alten
 * Ergebnisse, bis Excel sie öffnet; die Ansicht soll trotzdem die richtigen Summen zeigen.
 * Was er nicht kennt, meldet er mit Unsupported. Dann bleibt der gespeicherte Wert stehen und wird gekennzeichnet.
 */
export class Unsupported extends Error {}

export class CellError {
  constructor(readonly code: string) {}
}

export type CellValue = number | string | boolean | null | CellError;
type Range = CellValue[][];
type Arg = CellValue | Range;

export interface FormulaSheet {
  /** Wert einer Zelle, 0-basiert; Formeln sind dabei schon ausgerechnet */
  get(sheet: string, row: number, col: number): CellValue;
  /** Belegter Bereich (Anzahl Zeilen und Spalten); undefined = Blatt gibt es nicht */
  size(sheet: string): { rows: number; cols: number } | undefined;
}

type Node =
  | { k: 'value'; v: CellValue }
  | { k: 'ref'; sheet?: string; r1: number; c1: number; r2: number; c2: number; single: boolean }
  | { k: 'call'; name: string; args: Node[] }
  | { k: 'bin'; op: string; a: Node; b: Node }
  | { k: 'neg' | 'pct'; a: Node };

const TOKEN = /\s*(?:(\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+)|"((?:[^"]|"")*)"|(#(?:DIV\/0!|N\/A|REF!|VALUE!|NAME\?|NUM!|NULL!))|((?:'(?:[^']|'')+'|[\p{L}_][\p{L}\p{N}_.]*)!)?(\$?[A-Za-z]{1,3}\$?\d+(?::\$?[A-Za-z]{1,3}\$?\d+)?|\$?[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}|\$?\d+:\$?\d+)(?![\p{L}\p{N}_(.])|([\p{L}_][\p{L}\p{N}_.]*)|(<=|>=|<>|[-+*/^&=<>%(),;]))/uy;

const colIndex = (s: string) => [...s.toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;

interface Token {
  t: 'num' | 'str' | 'err' | 'ref' | 'name' | 'op';
  v: string;
  sheet?: string;
}

function tokenize(src: string): Token[] {
  const out: Token[] = [];
  TOKEN.lastIndex = 0;
  const end = src.trimEnd().length;
  while (TOKEN.lastIndex < end) {
    const m = TOKEN.exec(src);
    if (!m) throw new Unsupported(src);
    // Zahl vor einem Doppelpunkt ist ein Zeilenbezug (1:3), den die erste Alternative sonst wegschnappt
    if (m[1] !== undefined) out.push({ t: 'num', v: m[1] });
    else if (m[2] !== undefined) out.push({ t: 'str', v: m[2].replace(/""/g, '"') });
    else if (m[3]) out.push({ t: 'err', v: m[3] });
    else if (m[5]) out.push({ t: 'ref', v: m[5].replace(/\$/g, ''), sheet: m[4]?.slice(0, -1).replace(/^'|'$/g, '').replace(/''/g, "'") });
    else if (m[6]) out.push({ t: 'name', v: m[6].toUpperCase().replace(/^_XLFN\./, '') });
    else out.push({ t: 'op', v: m[7] === ';' ? ',' : m[7]! });
  }
  return out;
}

const PRECEDENCE: Record<string, number> = { '=': 1, '<>': 1, '<': 1, '>': 1, '<=': 1, '>=': 1, '&': 2, '+': 3, '-': 3, '*': 4, '/': 4, '^': 5 };

function parseFormula(src: string): Node {
  const toks = tokenize(src);
  let i = 0;
  const isOp = (v: string) => toks[i]?.t === 'op' && toks[i]!.v === v;
  const expect = (v: string) => {
    if (!isOp(v)) throw new Unsupported(src);
    i++;
  };
  const primary = (): Node => {
    const t = toks[i++];
    if (!t) throw new Unsupported(src);
    if (t.t === 'num') return { k: 'value', v: Number(t.v) };
    if (t.t === 'str') return { k: 'value', v: t.v };
    if (t.t === 'err') return { k: 'value', v: new CellError(t.v) };
    if (t.t === 'ref') {
      const [a, b = a] = t.v.split(':') as [string, string?];
      const at = (s: string) => /^([A-Za-z]*)(\d*)$/.exec(s)!;
      const [, ca, ra] = at(a);
      const [, cb, rb] = at(b);
      return { k: 'ref', sheet: t.sheet, r1: ra ? +ra - 1 : 0, c1: ca ? colIndex(ca) : 0, r2: rb ? +rb - 1 : Infinity, c2: cb ? colIndex(cb) : Infinity, single: !t.v.includes(':') };
    }
    if (t.t === 'name') {
      if (!isOp('(')) {
        if (t.v === 'TRUE' || t.v === 'FALSE') return { k: 'value', v: t.v === 'TRUE' };
        throw new Unsupported(t.v);
      }
      i++;
      const args: Node[] = [];
      while (!isOp(')')) {
        if (isOp(',')) args.push({ k: 'value', v: null });
        else args.push(expr(0));
        if (isOp(',')) {
          i++;
          if (isOp(')')) args.push({ k: 'value', v: null });
        } else if (!isOp(')')) throw new Unsupported(src);
      }
      i++;
      return { k: 'call', name: t.v, args };
    }
    if (t.v === '(') {
      const e = expr(0);
      expect(')');
      return e;
    }
    // Das Vorzeichen bindet in Excel stärker als ^ : -2^2 = 4
    if (t.v === '-') return { k: 'neg', a: postfix(primary()) };
    if (t.v === '+') return postfix(primary());
    throw new Unsupported(src);
  };
  const postfix = (n: Node): Node => {
    while (isOp('%')) {
      i++;
      n = { k: 'pct', a: n };
    }
    return n;
  };
  const expr = (min: number): Node => {
    let left = postfix(primary());
    for (;;) {
      const op = toks[i]?.t === 'op' ? toks[i]!.v : '';
      const p = PRECEDENCE[op];
      if (!p || p <= min) return left;
      i++;
      left = { k: 'bin', op, a: left, b: expr(p) };
    }
  };
  const out = expr(0);
  if (i < toks.length) throw new Unsupported(src);
  return out;
}

const fail = (code: string): never => {
  throw new CellError(code);
};
const isRange = (a: Arg): a is Range => Array.isArray(a);
const scalar = (a: Arg | undefined): CellValue => {
  if (a === undefined) return null;
  if (!isRange(a)) return a;
  if (a.length === 1 && a[0]!.length === 1) return a[0]![0]!;
  throw new Unsupported('Bereich statt Wert');
};
const num = (a: Arg | undefined): number => {
  const v = scalar(a);
  if (v instanceof CellError) throw v;
  if (typeof v === 'number') return v;
  if (v === null) return 0;
  if (typeof v === 'boolean') return v ? 1 : 0;
  return v.trim() && !Number.isNaN(Number(v)) ? Number(v) : fail('#VALUE!');
};
const str = (a: Arg | undefined): string => {
  const v = scalar(a);
  if (v instanceof CellError) throw v;
  return v === null ? '' : typeof v === 'boolean' ? (v ? 'WAHR' : 'FALSCH') : typeof v === 'number' ? String(v).replace('.', ',') : v;
};
const bool = (a: Arg | undefined): boolean => {
  const v = scalar(a);
  if (v instanceof CellError) throw v;
  return typeof v === 'string' ? fail('#VALUE!') : !!v;
};
const flat = (args: Arg[]): CellValue[] => args.flatMap((a) => (isRange(a) ? a.flat() : [a]));
/** Zahlen für SUM & Co.: in Bereichen zählen nur echte Zahlen, einzelne Argumente werden umgewandelt */
const numbers = (args: Arg[]): number[] =>
  args.flatMap((a) => {
    if (!isRange(a)) return a === null ? [] : [num(a)];
    return a.flat().flatMap((v) => {
      if (v instanceof CellError) throw v;
      return typeof v === 'number' ? [v] : [];
    });
  });
const sum = (n: number[]) => n.reduce((a, b) => a + b, 0);
const mean = (n: number[]) => (n.length ? sum(n) / n.length : fail('#DIV/0!'));

function round(n: number, digits: number, how: (x: number) => number): number {
  const f = 10 ** digits;
  // 1.005 * 100 = 100.49999…: vor dem Runden auf 12 Stellen glätten
  const x = Number((Math.abs(n) * f).toPrecision(14));
  return (Math.sign(n) * how(x)) / f;
}

function compare(a: CellValue, b: CellValue): number {
  const rank = (v: CellValue) => (typeof v === 'number' ? 0 : typeof v === 'string' ? 1 : 2);
  if (a === null) a = typeof b === 'string' ? '' : typeof b === 'boolean' ? false : 0;
  if (b === null) b = typeof a === 'string' ? '' : typeof a === 'boolean' ? false : 0;
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  if (typeof a === 'string') return a.toLowerCase() === (b as string).toLowerCase() ? 0 : a.toLowerCase() < (b as string).toLowerCase() ? -1 : 1;
  return Number(a) - Number(b);
}

/** Kriterium aus SUMIF/COUNTIF: ">100", "Köln", "M*", 5 */
function criterion(c: CellValue): (v: CellValue) => boolean {
  if (typeof c !== 'string') return (v) => v !== null && compare(v, c) === 0;
  const m = /^(<=|>=|<>|=|<|>)?(.*)$/s.exec(c)!;
  const op = m[1] ?? '=';
  const raw = m[2]!;
  const n = raw.trim() && !Number.isNaN(Number(raw.replace(',', '.'))) ? Number(raw.replace(',', '.')) : null;
  if (op === '=' || op === '<>') {
    const re = new RegExp(`^${raw.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'is');
    const eq = (v: CellValue) => (n !== null ? v === n || v === raw : raw === '' ? v === null || v === '' : typeof v === 'string' && re.test(v));
    return op === '=' ? eq : (v) => !eq(v);
  }
  const want: CellValue = n ?? raw;
  return (v) => {
    if (typeof v !== typeof want) return false;
    const d = compare(v, want);
    return op === '<' ? d < 0 : op === '>' ? d > 0 : op === '<=' ? d <= 0 : d >= 0;
  };
}

/** SUMIFS & Co.: Werte, für die alle Kriterien gelten */
function matching(values: Range, pairs: Arg[]): CellValue[] {
  const v = values.flat();
  const tests = Array.from({ length: pairs.length / 2 }, (_, i) => ({ cells: isRange(pairs[i * 2]!) ? (pairs[i * 2] as Range).flat() : [pairs[i * 2] as CellValue], ok: criterion(scalar(pairs[i * 2 + 1])) }));
  if (tests.some((t) => t.cells.length !== v.length)) throw new Unsupported('Bereiche verschieden groß');
  return v.filter((_, i) => tests.every((t) => t.ok(t.cells[i]!)));
}
const asRange = (a: Arg | undefined): Range => (a !== undefined && isRange(a) ? a : [[scalar(a)]]);
const plain = (v: CellValue[]): number[] => numbers([[v]]);

const DAY = 86_400_000;
const serial = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d) / DAY + 25_569;
const dateOf = (a: Arg | undefined) => new Date((Math.floor(num(a)) - 25_569) * DAY);

function lookup(cells: CellValue[], want: CellValue, approx: boolean): number {
  if (want instanceof CellError) throw want;
  if (!approx) {
    const ok = typeof want === 'string' ? criterion(`=${want}`) : criterion(want);
    return cells.findIndex((v) => ok(v));
  }
  let at = -1;
  cells.forEach((v, i) => {
    if (v !== null && typeof v === typeof want && compare(v, want) <= 0) at = i;
  });
  return at;
}

const FUNCTIONS: Record<string, (a: Arg[]) => CellValue> = {
  SUM: (a) => sum(numbers(a)),
  AVERAGE: (a) => mean(numbers(a)),
  MIN: (a) => (numbers(a).length ? numbers(a).reduce((x, y) => Math.min(x, y)) : 0),
  MAX: (a) => (numbers(a).length ? numbers(a).reduce((x, y) => Math.max(x, y)) : 0),
  PRODUCT: (a) => numbers(a).reduce((x, y) => x * y, 1),
  MEDIAN: (a) => {
    const n = numbers(a).sort((x, y) => x - y);
    return n.length ? (n[(n.length - 1) >> 1]! + n[n.length >> 1]!) / 2 : fail('#NUM!');
  },
  COUNT: (a) => flat(a).filter((v) => typeof v === 'number').length,
  COUNTA: (a) => flat(a).filter((v) => v !== null).length,
  COUNTBLANK: (a) => flat(a).filter((v) => v === null || v === '').length,
  SUBTOTAL: (a) => {
    const name = ({ 1: 'AVERAGE', 2: 'COUNT', 3: 'COUNTA', 4: 'MAX', 5: 'MIN', 6: 'PRODUCT', 9: 'SUM' } as Record<number, string>)[num(a[0]) % 100];
    if (!name) throw new Unsupported('SUBTOTAL');
    return FUNCTIONS[name]!(a.slice(1));
  },
  SUMPRODUCT: (a) => {
    const cols = a.map((x) => asRange(x).flat());
    if (cols.some((c) => c.length !== cols[0]!.length)) return fail('#VALUE!');
    return sum(cols[0]!.map((_, i) => cols.reduce((p, c) => p * (typeof c[i] === 'number' ? (c[i] as number) : 0), 1)));
  },
  SUMIF: (a) => sum(plain(matching(asRange(a[2] ?? a[0]), [a[0]!, a[1]!]))),
  AVERAGEIF: (a) => mean(plain(matching(asRange(a[2] ?? a[0]), [a[0]!, a[1]!]))),
  COUNTIF: (a) => matching(asRange(a[0]), [a[0]!, a[1]!]).length,
  SUMIFS: (a) => sum(plain(matching(asRange(a[0]), a.slice(1)))),
  AVERAGEIFS: (a) => mean(plain(matching(asRange(a[0]), a.slice(1)))),
  COUNTIFS: (a) => matching(asRange(a[0]), a).length,
  AND: (a) => flat(a).filter((v) => v !== null).every((v) => bool(v)),
  OR: (a) => flat(a).filter((v) => v !== null).some((v) => bool(v)),
  NOT: (a) => !bool(a[0]),
  ROUND: (a) => round(num(a[0]), num(a[1]), Math.round),
  ROUNDUP: (a) => round(num(a[0]), num(a[1]), Math.ceil),
  ROUNDDOWN: (a) => round(num(a[0]), num(a[1]), Math.floor),
  TRUNC: (a) => round(num(a[0]), num(a[1]), Math.floor),
  INT: (a) => Math.floor(num(a[0])),
  ABS: (a) => Math.abs(num(a[0])),
  SQRT: (a) => (num(a[0]) < 0 ? fail('#NUM!') : Math.sqrt(num(a[0]))),
  POWER: (a) => num(a[0]) ** num(a[1]),
  MOD: (a) => (num(a[1]) === 0 ? fail('#DIV/0!') : num(a[0]) - num(a[1]) * Math.floor(num(a[0]) / num(a[1]))),
  LEN: (a) => str(a[0]).length,
  LEFT: (a) => str(a[0]).slice(0, a[1] === undefined ? 1 : num(a[1])),
  RIGHT: (a) => (a[1] !== undefined && num(a[1]) === 0 ? '' : str(a[0]).slice(-(a[1] === undefined ? 1 : num(a[1])))),
  MID: (a) => str(a[0]).slice(num(a[1]) - 1, num(a[1]) - 1 + num(a[2])),
  UPPER: (a) => str(a[0]).toUpperCase(),
  LOWER: (a) => str(a[0]).toLowerCase(),
  TRIM: (a) => str(a[0]).trim().replace(/ +/g, ' '),
  CONCATENATE: (a) => a.map(str).join(''),
  CONCAT: (a) => flat(a).map(str).join(''),
  ISBLANK: (a) => scalar(a[0]) === null,
  ISNUMBER: (a) => typeof scalar(a[0]) === 'number',
  ISERROR: (a) => scalar(a[0]) instanceof CellError,
  DATE: (a) => serial(num(a[0]), num(a[1]), num(a[2])),
  YEAR: (a) => dateOf(a[0]).getUTCFullYear(),
  MONTH: (a) => dateOf(a[0]).getUTCMonth() + 1,
  DAY: (a) => dateOf(a[0]).getUTCDate(),
  EOMONTH: (a) => serial(dateOf(a[0]).getUTCFullYear(), dateOf(a[0]).getUTCMonth() + 2 + num(a[1]), 0),
  TODAY: () => {
    const d = new Date();
    return serial(d.getFullYear(), d.getMonth() + 1, d.getDate());
  },
  VLOOKUP: (a) => {
    const t = asRange(a[1]);
    const row = lookup(t.map((r) => r[0]!), scalar(a[0]), a[3] === undefined || bool(a[3]));
    return row < 0 ? fail('#N/A') : (t[row]![num(a[2]) - 1] ?? null);
  },
  MATCH: (a) => {
    const mode = a[2] === undefined ? 1 : num(a[2]);
    if (mode < 0) throw new Unsupported('MATCH -1');
    const at = lookup(asRange(a[1]).flat(), scalar(a[0]), mode === 1);
    return at < 0 ? fail('#N/A') : at + 1;
  },
  INDEX: (a) => {
    const t = asRange(a[0]);
    const line = t.length === 1 && a[2] === undefined;
    const v = line ? t[0]![num(a[1]) - 1] : t[num(a[1]) - 1]?.[a[2] === undefined ? 0 : num(a[2]) - 1];
    if (num(a[1]) < 1 || (a[2] !== undefined && num(a[2]) < 1)) throw new Unsupported('INDEX 0');
    return v === undefined ? fail('#REF!') : v;
  },
};

/** Rechnet eine Formel aus (ohne führendes „=“). Fehlerwerte kommen als CellError zurück. */
export function evaluate(formula: string, sheet: string, ctx: FormulaSheet): CellValue {
  const run = (n: Node): Arg => {
    switch (n.k) {
      case 'value':
        return n.v;
      case 'neg':
        return -num(run(n.a));
      case 'pct':
        return num(run(n.a)) / 100;
      case 'ref': {
        const name = n.sheet ?? sheet;
        const size = ctx.size(name);
        if (!size) return fail('#REF!');
        if (n.single) return ctx.get(name, n.r1, n.c1);
        const r2 = Math.min(Math.max(n.r1, n.r2), Math.max(size.rows - 1, n.r2 === Infinity ? 0 : n.r1));
        const c2 = Math.min(Math.max(n.c1, n.c2), Math.max(size.cols - 1, n.c2 === Infinity ? 0 : n.c1));
        const out: Range = [];
        for (let r = Math.min(n.r1, n.r2); r <= r2; r++) {
          const row: CellValue[] = [];
          for (let c = Math.min(n.c1, n.c2); c <= c2; c++) row.push(ctx.get(name, r, c));
          out.push(row);
        }
        return out;
      }
      case 'bin': {
        const a = run(n.a);
        const b = run(n.b);
        if (n.op === '&') return str(a) + str(b);
        const [x, y] = [scalar(a), scalar(b)];
        if (x instanceof CellError) throw x;
        if (y instanceof CellError) throw y;
        switch (n.op) {
          case '+': return num(x) + num(y);
          case '-': return num(x) - num(y);
          case '*': return num(x) * num(y);
          case '/': return num(y) === 0 ? fail('#DIV/0!') : num(x) / num(y);
          case '^': return num(x) ** num(y);
          case '=': return compare(x, y) === 0;
          case '<>': return compare(x, y) !== 0;
          case '<': return compare(x, y) < 0;
          case '>': return compare(x, y) > 0;
          case '<=': return compare(x, y) <= 0;
          default: return compare(x, y) >= 0;
        }
      }
      case 'call': {
        // Diese werten nur aus, was sie brauchen
        if (n.name === 'IF') return bool(run(n.args[0]!)) ? run(n.args[1] ?? { k: 'value', v: true }) : run(n.args[2] ?? { k: 'value', v: false });
        if (n.name === 'IFERROR' || n.name === 'IFNA') {
          const alt = (e: CellError): Arg => (n.name === 'IFERROR' || e.code === '#N/A' ? run(n.args[1]!) : e);
          try {
            const v = run(n.args[0]!);
            return !isRange(v) && v instanceof CellError ? alt(v) : v;
          } catch (e) {
            if (e instanceof CellError) return alt(e);
            throw e;
          }
        }
        const f = Object.hasOwn(FUNCTIONS, n.name) ? FUNCTIONS[n.name]! : undefined;
        if (!f) throw new Unsupported(n.name);
        return f(n.args.map(run));
      }
    }
  };
  try {
    const v = scalar(run(parseFormula(formula)));
    return typeof v === 'number' && !Number.isFinite(v) ? new CellError('#NUM!') : v;
  } catch (e) {
    if (e instanceof CellError) return e;
    if (e instanceof RangeError) throw new Unsupported('zu tief verschachtelt');
    throw e;
  }
}
