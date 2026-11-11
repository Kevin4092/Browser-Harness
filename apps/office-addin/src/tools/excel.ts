import { errorResult, textResult } from '@bh/agent-core';
import { parseAddress, quoteSheet, rangeFor } from '../office/a1.js';
import type { CellValue, ChartKind, OfficeHost } from '../office/host.js';
import { clip, obj, plural, rangeToMarkdown, rowsForDiff, type HostTool, type ToolEnv } from './common.js';
import { wrapErrors } from './word.js';

const CHART_KINDS: ChartKind[] = ['column', 'bar', 'line', 'pie', 'area', 'scatter'];

function normalizeValues(values: unknown): CellValue[][] | string {
  if (!Array.isArray(values) || !values.length) return 'values muss eine nichtleere Liste von Zeilen sein, z. B. [["Name","Betrag"],["A",10]].';
  const rows: CellValue[][] = [];
  for (const r of values) {
    const row = Array.isArray(r) ? r : [r];
    rows.push(row.map((v) => (v === undefined || v === null ? null : typeof v === 'object' ? JSON.stringify(v) : (v as CellValue))));
  }
  const width = Math.max(...rows.map((r) => r.length));
  return rows.map((r) => [...r, ...Array<CellValue>(width - r.length).fill(null)]);
}

/** Zielbereich für Werte: Startzelle oder Bereich → passender Bereich (Fehlertext bei falscher Größe) */
function targetRange(range: string, values: CellValue[][]): { address: string; sheet?: string } | string {
  const a = parseAddress(range);
  if (!a) return `Ungültiger Bereich "${range}". Erwartet z. B. A1 oder B2:D10.`;
  const rows = values.length;
  const cols = values[0]!.length;
  const given = { rows: a.end.row - a.start.row + 1, cols: a.end.col - a.start.col + 1 };
  const single = given.rows === 1 && given.cols === 1;
  if (!single && (given.rows !== rows || given.cols !== cols)) {
    return `Der Bereich ${range} hat ${given.rows}×${given.cols} Zellen, die Werte aber ${rows}×${cols}. Gib nur die Startzelle an oder passe die Größe an.`;
  }
  return { address: rangeFor(a.start, rows, cols), sheet: a.sheet };
}

export function createExcelTools(host: OfficeHost, env: ToolEnv): HostTool[] {
  const excel = host.excel;
  if (!excel) return [];
  const doc = env.docName;

  const ExcelSheets: HostTool<Record<string, never>> = {
    name: 'ExcelSheets',
    label: 'Blätter auflisten',
    kind: 'read',
    description: 'Listet die Tabellenblätter der Arbeitsmappe mit ihrem benutzten Bereich (z. B. A1:D20) auf und nennt das aktive Blatt.',
    parameters: obj({}),
    title: () => `Liest die Blätter von ${doc}`,
    async run() {
      const sheets = await excel.sheets();
      if (!sheets.length) return textResult('Die Arbeitsmappe hat keine Blätter.');
      return textResult(sheets.map((s) => `- ${s.name}${s.active ? ' (aktiv)' : ''}: ${s.usedRange ? `${s.usedRange} (${plural(s.rows, 'Zeile', 'Zeilen')}, ${plural(s.cols, 'Spalte', 'Spalten')})` : 'leer'}`).join('\n'));
    },
  };

  const ExcelRead: HostTool<{ sheet?: string; range?: string; formulas?: boolean; max_rows?: number }> = {
    name: 'ExcelRead',
    label: 'Bereich lesen',
    kind: 'read',
    description:
      'Liest einen Bereich als Markdown-Tabelle. Spaltenbuchstaben stehen in der Kopfzeile, Zeilennummern in der ersten Spalte — daraus ergeben sich die Zelladressen. Ohne range wird der benutzte Bereich des Blatts gelesen, ohne sheet das aktive Blatt. Mit formulas=true stehen Formeln in eckigen Klammern hinter dem Wert.',
    parameters: obj({
      sheet: { type: 'string', description: 'Blattname (Standard: aktives Blatt)' },
      range: { type: 'string', description: 'Bereich, z. B. A1:D20' },
      formulas: { type: 'boolean', description: 'Formeln mit anzeigen' },
      max_rows: { type: 'integer', description: 'Höchstens so viele Zeilen anzeigen (Standard 200)' },
    }),
    title: (i) => `Liest ${i.sheet ? `${i.sheet}${i.range ? `!${i.range}` : ''}` : i.range ?? doc}`,
    async run(input) {
      const { sheet, address } = splitSheet(input.sheet, input.range);
      const data = await excel.read({ sheet, address, formulas: input.formulas });
      if (!data) return textResult('Der Bereich ist leer.');
      return textResult(`${quoteSheet(data.sheet)}!${data.address}\n\n${rangeToMarkdown(data, { maxRows: input.max_rows })}`);
    },
  };

  const ExcelSelection: HostTool<Record<string, never>> = {
    name: 'ExcelSelection',
    label: 'Auswahl lesen',
    kind: 'read',
    description: 'Liest den Bereich, den der Nutzer gerade in Excel markiert hat (mit Formeln).',
    parameters: obj({}),
    title: () => 'Liest die Auswahl',
    async run() {
      const sel = await excel.selection();
      if (!sel) return textResult('Es ist nichts markiert.');
      const full = (await excel.read({ sheet: sel.sheet, address: sel.address, formulas: true })) ?? sel;
      return textResult(`Auswahl: ${quoteSheet(full.sheet)}!${full.address}\n\n${rangeToMarkdown(full)}`);
    },
  };

  const ExcelWrite: HostTool<{ sheet?: string; range: string; values: unknown }> = {
    name: 'ExcelWrite',
    label: 'Zellen schreiben',
    kind: 'write',
    description:
      'Schreibt Werte oder Formeln in einen Bereich. range ist die Startzelle (z. B. "B2") oder ein Bereich passender Größe; values ist eine Liste von Zeilen. Texte, die mit "=" beginnen, werden als Formel eingetragen (englische Funktionsnamen und Kommas, z. B. =SUM(B2:B10)). Vorhandene Zellen im Zielbereich werden überschrieben. Lies den Bereich vorher, wenn du bestehende Daten nicht zerstören willst.',
    parameters: obj(
      {
        sheet: { type: 'string', description: 'Blattname (Standard: aktives Blatt)' },
        range: { type: 'string', description: 'Startzelle oder Bereich, z. B. A1 oder A1:C3' },
        values: { type: 'array', items: { type: 'array', items: {} }, description: 'Zeilen mit Werten, z. B. [["Name","Betrag"],["Anna",120]]' },
      },
      ['range', 'values'],
    ),
    title: (i) => `Schreibt nach ${i.sheet ? `${i.sheet}!` : ''}${i.range}`,
    validate(input) {
      const v = normalizeValues(input.values);
      if (typeof v === 'string') return v;
      const t = targetRange(input.range, v);
      return typeof t === 'string' ? t : null;
    },
    async preview(input) {
      const values = normalizeValues(input.values) as CellValue[][];
      const t = targetRange(input.range, values) as { address: string; sheet?: string };
      const sheet = t.sheet ?? input.sheet;
      const before = await excel.read({ sheet, address: t.address, formulas: true });
      const a = parseAddress(t.address)!;
      return {
        type: 'diff',
        path: `${sheet ?? 'aktives Blatt'}!${t.address}`,
        before: before ? rowsForDiff(before.startRow, before.startCol, before.formulas ?? before.values) : '',
        after: rowsForDiff(a.start.row, a.start.col, values),
      };
    },
    async run(input) {
      const values = normalizeValues(input.values) as CellValue[][];
      const t = targetRange(input.range, values) as { address: string; sheet?: string };
      const sheet = t.sheet ?? input.sheet;
      await excel.write(sheet, t.address, values);
      return textResult(`${plural(values.length * values[0]!.length, 'Zelle', 'Zellen')} geschrieben (${sheet ? `${quoteSheet(sheet)}!` : ''}${t.address}).`);
    },
  };

  const ExcelAddSheet: HostTool<{ name: string }> = {
    name: 'ExcelAddSheet',
    label: 'Blatt hinzufügen',
    kind: 'write',
    description: 'Legt ein neues, leeres Tabellenblatt an. Der Name darf höchstens 31 Zeichen lang sein und keines von \\ / ? * [ ] : enthalten.',
    parameters: obj({ name: { type: 'string', description: 'Blattname' } }, ['name']),
    title: (i) => `Legt das Blatt ${i.name} an`,
    validate: (i) => (!String(i.name ?? '').trim() ? 'Blattname fehlt.' : String(i.name).length > 31 || /[\\/?*[\]:]/.test(i.name) ? 'Ungültiger Blattname (höchstens 31 Zeichen, keine \\ / ? * [ ] :).' : null),
    preview: async (i) => ({ type: 'text', text: `Neues Blatt „${i.name}“ in ${doc}.` }),
    async run(input) {
      await excel.addSheet(input.name.trim());
      return textResult(`Blatt „${input.name.trim()}“ angelegt.`);
    },
  };

  const ExcelFormat: HostTool<{ sheet?: string; range: string; number_format?: string; bold?: boolean; autofit?: boolean; as_table?: boolean; table_name?: string; has_headers?: boolean }> = {
    name: 'ExcelFormat',
    label: 'Formatieren',
    kind: 'write',
    description:
      'Formatiert einen Bereich: number_format (Excel-Formatcode, z. B. "#,##0.00 €", "0 %", "TT.MM.JJJJ" bzw. "dd.mm.yyyy"), bold, autofit (Spaltenbreite automatisch) oder as_table (als Excel-Tabelle mit Filter formatieren; has_headers=true, wenn die erste Zeile Überschriften sind).',
    parameters: obj(
      {
        sheet: { type: 'string' },
        range: { type: 'string', description: 'Bereich, z. B. A1:D20' },
        number_format: { type: 'string' },
        bold: { type: 'boolean' },
        autofit: { type: 'boolean' },
        as_table: { type: 'boolean' },
        table_name: { type: 'string' },
        has_headers: { type: 'boolean' },
      },
      ['range'],
    ),
    title: (i) => `Formatiert ${i.sheet ? `${i.sheet}!` : ''}${i.range}`,
    validate: (i) => (!parseAddress(i.range) ? `Ungültiger Bereich "${i.range}".` : i.number_format === undefined && i.bold === undefined && !i.autofit && !i.as_table ? 'Keine Formatierung angegeben.' : null),
    async preview(i) {
      const parts = [
        i.number_format !== undefined ? `Zahlenformat: ${i.number_format}` : '',
        i.bold !== undefined ? (i.bold ? 'Fett' : 'Nicht fett') : '',
        i.autofit ? 'Spaltenbreite automatisch' : '',
        i.as_table ? `Als Tabelle formatieren${i.has_headers === false ? ' (ohne Überschriften)' : ''}` : '',
      ].filter(Boolean);
      return { type: 'text', text: `${i.sheet ? `${i.sheet}!` : ''}${i.range}\n${parts.join('\n')}` };
    },
    async run(input) {
      const { sheet, address } = splitSheet(input.sheet, input.range);
      await excel.format(sheet, address!, {
        numberFormat: input.number_format,
        bold: input.bold,
        autofit: input.autofit,
        asTable: input.as_table,
        tableName: input.table_name,
        hasHeaders: input.has_headers,
      });
      return textResult('Formatierung angewendet.');
    },
  };

  const ExcelChart: HostTool<{ sheet?: string; range: string; type?: string; title?: string }> = {
    name: 'ExcelChart',
    label: 'Diagramm erstellen',
    kind: 'write',
    description:
      'Erstellt aus einem Bereich ein Diagramm auf demselben Blatt. Der Bereich sollte Überschriften enthalten (erste Zeile und erste Spalte), z. B. A1:C5. Typen: column (Säulen, Standard), bar, line, pie, area, scatter.',
    parameters: obj(
      {
        sheet: { type: 'string' },
        range: { type: 'string', description: 'Datenbereich inklusive Überschriften' },
        type: { type: 'string', enum: CHART_KINDS },
        title: { type: 'string', description: 'Diagrammtitel' },
      },
      ['range'],
    ),
    title: (i) => `Erstellt ein Diagramm aus ${i.range}`,
    validate: (i) => (!parseAddress(i.range) ? `Ungültiger Bereich "${i.range}".` : null),
    preview: async (i) => ({ type: 'text', text: `${chartLabel(i.type)}${i.title ? ` „${i.title}“` : ''} aus ${i.sheet ? `${i.sheet}!` : ''}${i.range}` }),
    async run(input) {
      const { sheet, address } = splitSheet(input.sheet, input.range);
      await excel.addChart(sheet, address!, { kind: (CHART_KINDS.includes(input.type as ChartKind) ? input.type : 'column') as ChartKind, title: input.title });
      return textResult(`Diagramm erstellt${input.title ? ` („${clip(input.title, 40)}“)` : ''}.`);
    },
  };

  const tools = [ExcelSheets, ExcelRead, ExcelSelection, ExcelWrite, ExcelAddSheet, ExcelFormat, ExcelChart];
  return tools.map(wrapErrors) as HostTool[];
}

function chartLabel(kind?: string): string {
  return ({ column: 'Säulendiagramm', bar: 'Balkendiagramm', line: 'Liniendiagramm', pie: 'Kreisdiagramm', area: 'Flächendiagramm', scatter: 'Punktdiagramm' } as Record<string, string>)[kind ?? 'column'] ?? 'Diagramm';
}

/** Blattname kann auch im Bereich stehen ("Umsatz!A1:B3") */
function splitSheet(sheet: string | undefined, range: string | undefined): { sheet?: string; address?: string } {
  if (!range) return { sheet };
  const a = parseAddress(range);
  if (a?.sheet) return { sheet: a.sheet, address: range.slice(range.lastIndexOf('!') + 1) };
  return { sheet, address: range };
}

export { errorResult };
