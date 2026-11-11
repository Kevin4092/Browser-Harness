/**
 * Attrappen der Office-Programme im Arbeitsspeicher.
 * Genutzt in Tests und im Demo-Modus (Seite im normalen Browser, ohne Office).
 */
import { cellAddress, colToLetters, parseAddress, rangeFor } from './a1.js';
import type {
  CellValue,
  ChartKind,
  ExcelApi,
  ExcelFormatOptions,
  HostKind,
  InsertPosition,
  MailApi,
  MailInfo,
  OfficeHost,
  PowerPointApi,
  RangeData,
  Run,
  SheetInfo,
  SlideInfo,
  TrackMode,
  WordApi,
  WordBlock,
  WordParagraph,
  WordSnapshot,
} from './host.js';

// ───────────────────────── Word ─────────────────────────

interface MockPara {
  kind: 'p';
  text: string;
  style: string;
  headingLevel: number;
  isListItem: boolean;
  runs?: Run[];
}
interface MockTable {
  kind: 'table';
  values: string[][];
}
type MockItem = MockPara | MockTable;

const STYLE_NAMES: Record<string, { style: string; level: number; list: boolean }> = {
  normal: { style: 'Standard', level: 0, list: false },
  heading1: { style: 'Überschrift 1', level: 1, list: false },
  heading2: { style: 'Überschrift 2', level: 2, list: false },
  heading3: { style: 'Überschrift 3', level: 3, list: false },
  heading4: { style: 'Überschrift 4', level: 4, list: false },
  bullet: { style: 'Aufzählung', level: 0, list: true },
  number: { style: 'Nummerierung', level: 0, list: true },
  quote: { style: 'Zitat', level: 0, list: false },
};

export class MockWord implements WordApi {
  items: MockItem[] = [];
  tracking: TrackMode = 'Off';
  comments: { find: string; text: string; paragraph: number }[] = [];
  /** Indizes der markierten Absätze (leer = nichts markiert) */
  selection: number[] = [];
  /** Aufrufprotokoll für Tests */
  log: string[] = [];

  constructor(paragraphs: { text: string; style?: string; headingLevel?: number; isListItem?: boolean }[] | string[] = []) {
    for (const p of paragraphs) {
      if (typeof p === 'string') this.items.push({ kind: 'p', text: p, style: 'Standard', headingLevel: 0, isListItem: false });
      else this.items.push({ kind: 'p', text: p.text, style: p.style ?? 'Standard', headingLevel: p.headingLevel ?? 0, isListItem: p.isListItem ?? false });
    }
  }

  snapshotAll(): WordSnapshot {
    const paragraphs: WordParagraph[] = [];
    const tables: { index: number; values: string[][] }[] = [];
    for (const it of this.items) {
      if (it.kind === 'p') {
        paragraphs.push({ index: paragraphs.length, text: it.text, style: it.style, headingLevel: it.headingLevel, isListItem: it.isListItem });
      } else {
        const tableIndex = tables.length;
        tables.push({ index: tableIndex, values: it.values });
        for (const row of it.values) for (const cell of row) paragraphs.push({ index: paragraphs.length, text: cell, style: 'Standard', headingLevel: 0, isListItem: false, tableIndex });
      }
    }
    return { paragraphs, tables };
  }

  /** Reiner Text aller Absätze (Tabellen als Zellen) */
  texts(): string[] {
    return this.snapshotAll().paragraphs.map((p) => p.text);
  }

  async read(opts: { selectionOnly?: boolean } = {}): Promise<WordSnapshot> {
    this.log.push('read');
    const snap = this.snapshotAll();
    if (!opts.selectionOnly) return snap;
    const sel = new Set(this.selection);
    const paragraphs = snap.paragraphs.filter((p) => sel.has(p.index));
    const tableIdx = new Set(paragraphs.map((p) => p.tableIndex).filter((x): x is number => x !== undefined));
    return { paragraphs, tables: snap.tables.filter((t) => tableIdx.has(t.index)) };
  }

  private matcher(text: string, opts: { matchCase?: boolean; wholeWord?: boolean }): RegExp {
    const esc = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(opts.wholeWord ? `(?<![\\p{L}\\p{N}])${esc}(?![\\p{L}\\p{N}])` : esc, `gu${opts.matchCase ? '' : 'i'}`);
  }

  async search(text: string, opts: { matchCase?: boolean; wholeWord?: boolean } = {}) {
    this.log.push(`search:${text}`);
    const re = this.matcher(text, opts);
    let total = 0;
    const paragraphs: number[] = [];
    this.snapshotAll().paragraphs.forEach((p) => {
      const n = [...p.text.matchAll(re)].length;
      if (n) {
        total += n;
        paragraphs.push(p.index);
      }
    });
    return { total, paragraphs };
  }

  async replace(find: string, replacement: string, opts: { all?: boolean; matchCase?: boolean; wholeWord?: boolean } = {}): Promise<number> {
    this.log.push(`replace:${find}->${replacement}`);
    const re = this.matcher(find, opts);
    let count = 0;
    const apply = (s: string): string =>
      s.replace(re, (m) => {
        if (opts.all === false && count >= 1) return m;
        count++;
        return replacement;
      });
    for (const it of this.items) {
      if (it.kind === 'p') {
        it.text = apply(it.text);
        it.runs = undefined;
      } else it.values = it.values.map((r) => r.map(apply));
    }
    return count;
  }

  async insert(position: InsertPosition, blocks: WordBlock[]): Promise<void> {
    this.log.push(`insert:${position.where}`);
    const created: MockItem[] = blocks.map((b): MockItem => {
      if (b.type === 'table') return { kind: 'table', values: b.rows };
      const s = STYLE_NAMES[b.style] ?? STYLE_NAMES.normal!;
      return { kind: 'p', text: b.runs.map((r) => r.text).join(''), style: s.style, headingLevel: s.level, isListItem: s.list, runs: b.runs };
    });
    let at: number;
    if (position.where === 'start') at = 0;
    else if (position.where === 'end') at = this.items.length;
    else if (position.where === 'selection') at = this.itemIndexAfterParagraph(this.selection.at(-1) ?? this.snapshotAll().paragraphs.length - 1);
    else at = this.itemIndexAfterParagraph(position.paragraph);
    this.items.splice(at, 0, ...created);
  }

  /** Position im items-Array direkt nach dem n-ten Absatz (Tabellen zählen mit allen Zellen) */
  private itemIndexAfterParagraph(n: number): number {
    let count = 0;
    for (let i = 0; i < this.items.length; i++) {
      const it = this.items[i]!;
      count += it.kind === 'p' ? 1 : it.values.reduce((a, r) => a + r.length, 0);
      if (count > n) return i + 1;
    }
    return this.items.length;
  }

  async comment(find: string, text: string, opts: { occurrence?: number } = {}): Promise<boolean> {
    this.log.push(`comment:${find}`);
    const re = this.matcher(find, {});
    let seen = 0;
    for (const p of this.snapshotAll().paragraphs) {
      for (const _ of p.text.matchAll(re)) {
        if (++seen === (opts.occurrence ?? 1)) {
          this.comments.push({ find, text, paragraph: p.index });
          return true;
        }
      }
    }
    return false;
  }

  async getTrackChanges(): Promise<TrackMode> {
    return this.tracking;
  }
  async setTrackChanges(mode: TrackMode): Promise<void> {
    this.log.push(`track:${mode}`);
    this.tracking = mode;
  }
  async getSelectionText(): Promise<string> {
    const texts = this.texts();
    return this.selection.map((i) => texts[i] ?? '').join('\n');
  }
}

// ───────────────────────── Excel ─────────────────────────

interface Cell {
  value: CellValue;
  formula?: string;
}

export class MockExcel implements ExcelApi {
  sheetsMap = new Map<string, Map<string, Cell>>();
  active: string;
  selected: { sheet: string; address: string } | null = null;
  formats: { sheet: string; address: string; opts: ExcelFormatOptions }[] = [];
  charts: { sheet: string; address: string; kind: ChartKind; title?: string }[] = [];
  log: string[] = [];

  constructor(sheets: Record<string, CellValue[][]> = { Tabelle1: [] }) {
    for (const [name, rows] of Object.entries(sheets)) {
      this.sheetsMap.set(name, new Map());
      this.setValues(name, 1, 1, rows);
    }
    this.active = Object.keys(sheets)[0] ?? 'Tabelle1';
  }

  private setValues(sheet: string, row: number, col: number, values: CellValue[][]): void {
    const cells = this.sheetsMap.get(sheet)!;
    values.forEach((r, i) =>
      r.forEach((v, j) => {
        const key = `${row + i},${col + j}`;
        if (v === null || v === '') cells.delete(key);
        else if (typeof v === 'string' && v.startsWith('=')) cells.set(key, { value: null, formula: v });
        else cells.set(key, { value: v });
      }),
    );
  }

  private bounds(sheet: string) {
    const cells = this.sheetsMap.get(sheet);
    if (!cells || !cells.size) return null;
    let r0 = Infinity, c0 = Infinity, r1 = 0, c1 = 0;
    for (const k of cells.keys()) {
      const [r, c] = k.split(',').map(Number) as [number, number];
      r0 = Math.min(r0, r); c0 = Math.min(c0, c); r1 = Math.max(r1, r); c1 = Math.max(c1, c);
    }
    return { r0, c0, r1, c1 };
  }

  private evaluate(sheet: string, formula: string): CellValue {
    const m = /^=\s*(SUM|SUMME|AVERAGE|MITTELWERT|MIN|MAX|COUNT|ANZAHL)\(\s*([A-Z]+\d+):([A-Z]+\d+)\s*\)\s*$/i.exec(formula);
    if (!m) return null;
    const a = parseAddress(`${m[2]}:${m[3]}`)!;
    const nums: number[] = [];
    for (let r = a.start.row; r <= a.end.row; r++)
      for (let c = a.start.col; c <= a.end.col; c++) {
        const cell = this.sheetsMap.get(sheet)?.get(`${r},${c}`);
        const v = cell?.formula ? this.evaluate(sheet, cell.formula) : cell?.value;
        if (typeof v === 'number') nums.push(v);
      }
    const fn = m[1]!.toUpperCase();
    if (fn.startsWith('SUM')) return nums.reduce((x, y) => x + y, 0);
    if (fn === 'AVERAGE' || fn === 'MITTELWERT') return nums.length ? nums.reduce((x, y) => x + y, 0) / nums.length : 0;
    if (fn === 'MIN') return Math.min(...nums);
    if (fn === 'MAX') return Math.max(...nums);
    return nums.length;
  }

  async sheets(): Promise<SheetInfo[]> {
    return [...this.sheetsMap.keys()].map((name) => {
      const b = this.bounds(name);
      return {
        name,
        usedRange: b ? rangeFor({ row: b.r0, col: b.c0 }, b.r1 - b.r0 + 1, b.c1 - b.c0 + 1) : null,
        rows: b ? b.r1 - b.r0 + 1 : 0,
        cols: b ? b.c1 - b.c0 + 1 : 0,
        active: name === this.active,
      };
    });
  }

  async read(opts: { sheet?: string; address?: string; formulas?: boolean }): Promise<RangeData | null> {
    this.log.push(`read:${opts.sheet ?? ''}!${opts.address ?? ''}`);
    const sheet = opts.sheet ?? this.active;
    if (!this.sheetsMap.has(sheet)) throw new Error(`Das Blatt "${sheet}" gibt es nicht.`);
    let r0: number, c0: number, r1: number, c1: number;
    if (opts.address) {
      const a = parseAddress(opts.address);
      if (!a) throw new Error(`Ungültiger Bereich: ${opts.address}`);
      ({ row: r0, col: c0 } = a.start);
      ({ row: r1, col: c1 } = a.end);
    } else {
      const b = this.bounds(sheet);
      if (!b) return null;
      ({ r0, c0, r1, c1 } = b);
    }
    const values: CellValue[][] = [];
    const formulas: CellValue[][] = [];
    for (let r = r0; r <= r1; r++) {
      const vr: CellValue[] = [];
      const fr: CellValue[] = [];
      for (let c = c0; c <= c1; c++) {
        const cell = this.sheetsMap.get(sheet)!.get(`${r},${c}`);
        const v = cell ? (cell.formula ? this.evaluate(sheet, cell.formula) : cell.value) : '';
        vr.push(v ?? '');
        fr.push(cell?.formula ?? v ?? '');
      }
      values.push(vr);
      formulas.push(fr);
    }
    return { sheet, address: rangeFor({ row: r0, col: c0 }, r1 - r0 + 1, c1 - c0 + 1), startRow: r0, startCol: c0, values, ...(opts.formulas ? { formulas } : {}) };
  }

  async write(sheet: string | undefined, address: string, values: CellValue[][]): Promise<void> {
    const name = sheet ?? this.active;
    this.log.push(`write:${name}!${address}`);
    if (!this.sheetsMap.has(name)) throw new Error(`Das Blatt "${name}" gibt es nicht.`);
    const a = parseAddress(address);
    if (!a) throw new Error(`Ungültiger Bereich: ${address}`);
    this.setValues(name, a.start.row, a.start.col, values);
  }

  async addSheet(name: string): Promise<void> {
    this.log.push(`addSheet:${name}`);
    if (this.sheetsMap.has(name)) throw new Error(`Ein Blatt "${name}" gibt es schon.`);
    this.sheetsMap.set(name, new Map());
  }

  async format(sheet: string | undefined, address: string, opts: ExcelFormatOptions): Promise<void> {
    this.log.push(`format:${address}`);
    this.formats.push({ sheet: sheet ?? this.active, address, opts });
  }

  async addChart(sheet: string | undefined, address: string, opts: { kind: ChartKind; title?: string }): Promise<void> {
    this.log.push(`chart:${address}`);
    this.charts.push({ sheet: sheet ?? this.active, address, ...opts });
  }

  async selection(): Promise<RangeData | null> {
    if (!this.selected) return null;
    return this.read({ sheet: this.selected.sheet, address: this.selected.address });
  }

  /** Test-Hilfe: Zellwert */
  cell(sheet: string, ref: string): CellValue | undefined {
    const a = parseAddress(ref)!;
    const c = this.sheetsMap.get(sheet)?.get(`${a.start.row},${a.start.col}`);
    return c ? (c.formula ?? c.value) : undefined;
  }
}

// ───────────────────────── PowerPoint ─────────────────────────

export class MockPowerPoint implements PowerPointApi {
  constructor(public deck: { title: string; bullets: string[] }[] = []) {}

  async slides(): Promise<SlideInfo[]> {
    return this.deck.map((s, i) => ({
      index: i + 1,
      shapes: [
        { name: 'Titel', text: s.title },
        ...(s.bullets.length ? [{ name: 'Inhalt', text: s.bullets.join('\n') }] : []),
      ],
    }));
  }
  async addSlide(title: string, bullets: string[]): Promise<number> {
    this.deck.push({ title, bullets });
    return this.deck.length;
  }
  async replaceText(find: string, replacement: string, opts: { all?: boolean; matchCase?: boolean } = {}): Promise<number> {
    const esc = find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(esc, `g${opts.matchCase ? '' : 'i'}`);
    let n = 0;
    const apply = (s: string) =>
      s.replace(re, (m) => {
        if (opts.all === false && n >= 1) return m;
        n++;
        return replacement;
      });
    for (const s of this.deck) {
      s.title = apply(s.title);
      s.bullets = s.bullets.map(apply);
    }
    return n;
  }
}

// ───────────────────────── Outlook ─────────────────────────

export class MockMail implements MailApi {
  /** Alle geöffneten Antwortfenster — gesendet wird nie etwas */
  displayed: { body: string; all: boolean }[] = [];
  composeBody = '';
  subject = '';
  constructor(
    public info: MailInfo,
    private _mode: 'read' | 'compose' = 'read',
  ) {}
  mode() {
    return this._mode;
  }
  async read(): Promise<MailInfo> {
    return this._mode === 'compose' ? { ...this.info, body: this.composeBody } : this.info;
  }
  async displayReply(body: string, all: boolean): Promise<void> {
    if (this._mode !== 'read') throw new Error('Antworten ist nur bei einer geöffneten E-Mail möglich.');
    this.displayed.push({ body, all });
  }
  async insertText(text: string, mode: 'cursor' | 'replace'): Promise<void> {
    if (this._mode !== 'compose') throw new Error('Text einfügen ist nur beim Verfassen einer E-Mail möglich.');
    this.composeBody = mode === 'replace' ? text : this.composeBody + text;
  }
  async setSubject(subject: string): Promise<void> {
    this.subject = subject;
  }
}

// ───────────────────────── Zusammenbau ─────────────────────────

export function demoWordDocument(): MockWord {
  const w = new MockWord([
    { text: 'Angebot Büroausstattung 2026', style: 'Titel', headingLevel: 1 },
    { text: 'Sehr geehrte Frau Winter,' },
    { text: 'vielen Dank für Ihre Anfrage vom 3. November. Wir bieten Ihnen die gewünschte Ausstattung für das neue Büro in Köln zu folgenden Konditionen an.' },
    { text: 'Leistungsumfang', style: 'Überschrift 2', headingLevel: 2 },
    { text: '20 höhenverstellbare Schreibtische inklusive Montage', isListItem: true, style: 'Aufzählung' },
    { text: '20 Bürodrehstühle mit Armlehnen', isListItem: true, style: 'Aufzählung' },
    { text: '4 Besprechungstische für je 8 Personen', isListItem: true, style: 'Aufzählung' },
    { text: 'Konditionen', style: 'Überschrift 2', headingLevel: 2 },
    { text: 'Der Gesamtpreis beträgt 18.450 Euro netto. Die Lieferung erfolgt innerhalb von 6 Wochen nach Auftragseingang. Zahlungsziel sind 14 Tage ohne Abzug.' },
    { text: 'Wir würden uns freuen, wenn Sie uns den Auftrag erteilen, und stehen für Rückfragen gern zur Verfügung.' },
    { text: 'Mit freundlichen Grüßen' },
    { text: 'Jonas Berger' },
  ]);
  return w;
}

export function demoExcelWorkbook(): MockExcel {
  return new MockExcel({
    Umsatz: [
      ['Monat', 'Region Nord', 'Region Süd', 'Gesamt'],
      ['Januar', 12400, 9800, '=SUM(B2:C2)'],
      ['Februar', 13150, 10200, '=SUM(B3:C3)'],
      ['März', 15900, 11750, '=SUM(B4:C4)'],
    ],
  });
}

export function demoMail(): MockMail {
  return new MockMail({
    subject: 'Terminverschiebung Lieferung KW 48',
    from: 'Marta Winter <m.winter@beispiel-kunde.de>',
    to: ['Jonas Berger <j.berger@firma.local>'],
    cc: [],
    date: '2026-11-10T14:32:00',
    body: 'Hallo Herr Berger,\n\nleider können wir die Lieferung in KW 48 nicht annehmen, weil das Gebäude bis zum 30. November gesperrt ist. Könnten Sie die Lieferung auf die erste Dezemberwoche verschieben? Bitte geben Sie mir kurz Bescheid, ob das möglich ist.\n\nViele Grüße\nMarta Winter',
    attachments: [{ name: 'Lageplan.pdf', size: 184320, contentType: 'application/pdf' }],
  });
}

export function createMockHost(kind: HostKind = 'word', name?: string): OfficeHost & { word?: MockWord; excel?: MockExcel; powerpoint?: MockPowerPoint; mail?: MockMail } {
  switch (kind) {
    case 'excel':
      return { kind, demo: true, documentName: async () => name ?? 'Umsatz.xlsx', excel: demoExcelWorkbook() };
    case 'powerpoint':
      return {
        kind,
        demo: true,
        documentName: async () => name ?? 'Vorstellung.pptx',
        powerpoint: new MockPowerPoint([
          { title: 'Quartalsbericht', bullets: ['Umsatz steigt um 8 %', 'Neue Region Nord'] },
          { title: 'Ausblick', bullets: ['Drei neue Stellen', 'Umzug im Frühjahr'] },
        ]),
      };
    case 'outlook':
      return { kind, demo: true, documentName: async () => name ?? 'Terminverschiebung Lieferung KW 48', mail: demoMail() };
    default:
      return { kind: 'word', demo: true, documentName: async () => name ?? 'Angebot.docx', word: demoWordDocument() };
  }
}

export { cellAddress, colToLetters };
