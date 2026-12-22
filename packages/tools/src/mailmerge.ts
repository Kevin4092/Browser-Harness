import { fieldKey, type Tool, type ToolContext } from '@bh/agent-core';
import { basename, extname, joinPath, normalizePath, safeName } from '@bh/fs';
import { shortList } from './util.js';

const MAX_DOCUMENTS = 500;

interface MailMergeInput {
  template: string;
  data: string;
  sheet?: string;
  output_dir: string;
  filename?: string;
  values?: Record<string, string>;
  rows?: string;
  overwrite?: boolean;
}

interface Letter {
  /** Nummer des Datensatzes, 1-basiert */
  nr: number;
  path: string;
  values: Record<string, string>;
}

function templateKind(path: string): 'docx' | 'pdf' | null {
  const e = extname(path);
  return e === 'pdf' ? 'pdf' : ['docx', 'dotx', 'docm'].includes(e) ? 'docx' : null;
}

const pattern = (i: MailMergeInput) => i.filename?.trim() || `${basename(i.template).replace(/\.\w+$/, '')}_{{Nr}}`;

function expand(text: string, values: Map<string, string>, map = (v: string) => v): string {
  return text.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_, name: string) => {
    const v = values.get(fieldKey(name));
    if (v === undefined) throw new Error(`Für {{${name}}} gibt es keine Spalte.`);
    return map(v);
  });
}

function pickRows(spec: string | undefined, count: number): number[] {
  if (!spec?.trim()) return Array.from({ length: count }, (_, k) => k + 1);
  const out = new Set<number>();
  for (const part of spec.split(',')) {
    const m = /^\s*(\d+)\s*(?:([-–])\s*(\d*))?\s*$/.exec(part);
    const from = Number(m?.[1]);
    const to = m?.[2] ? Number(m[3] || count) : from;
    if (!m || from < 1 || to > count || from > to) throw new Error(`rows: „${part.trim()}“ passt nicht (es gibt die Datensätze 1 bis ${count}).`);
    for (let n = from; n <= to; n++) out.add(n);
  }
  return [...out];
}

async function plan(i: MailMergeInput, ctx: ToolContext): Promise<{ letters: Letter[]; bytes: Uint8Array; placeholders: string[]; warnings: string[] }> {
  const docs = ctx.services.documents!;
  const kind = templateKind(i.template)!;
  const bytes = await ctx.fs.readFile(normalizePath(i.template));
  const dataPath = normalizePath(i.data);
  const table = await docs.readTable!(await ctx.fs.readFile(dataPath), dataPath, i.sheet);
  const warnings = [...table.warnings];

  const placeholders = await docs.listPlaceholders!(bytes, kind);
  if (!placeholders.length) throw new Error(kind === 'docx' ? 'Die Vorlage enthält keine Platzhalter. Schreibe sie als {{Spaltenname}} in das Word-Dokument.' : 'Das PDF enthält keine ausfüllbaren Formularfelder.');

  const numbers = pickRows(i.rows, table.rows.length);
  if (numbers.length > MAX_DOCUMENTS) throw new Error(`Das wären ${numbers.length} Dokumente (höchstens ${MAX_DOCUMENTS} auf einmal). Teile die Arbeit mit rows auf.`);

  const taken = new Map<string, number>();
  const width = String(table.rows.length).length;
  const ext = kind === 'pdf' ? '.pdf' : extname(i.template) === 'docm' ? '.docm' : '.docx';
  const letters = numbers.map((nr): Letter => {
    const base = new Map(Object.entries(table.rows[nr - 1]!).map(([k, v]) => [fieldKey(k), v]));
    if (!base.has('nr')) base.set('nr', String(nr).padStart(width, '0'));
    const all = new Map(base);
    for (const [k, v] of Object.entries(i.values ?? {})) all.set(fieldKey(k), expand(String(v), base));
    const file = expand(pattern(i), all, (v) => v.replace(/[/\\]/g, '_')).replace(/\.(docx|docm|dotx|pdf)$/i, '');
    const parts = file.split('/').filter((p) => p.trim()).map(safeName);
    const stem = joinPath(i.output_dir, ...parts);
    const n = (taken.get(stem.toLowerCase()) ?? 0) + 1;
    taken.set(stem.toLowerCase(), n);
    return { nr, path: `${stem}${n > 1 ? ` (${n})` : ''}${ext}`, values: Object.fromEntries(all) };
  });

  // Fehlende Spalten gelten für alle Datensätze gleich, eine Probe genügt
  const probe = await docs.fillTemplate!(bytes, kind, letters[0]!.values);
  warnings.push(...probe.warnings);
  if (probe.missing.length) {
    if (kind === 'docx') {
      throw new Error(`Für diese Platzhalter fehlt eine Spalte: ${probe.missing.join(', ')}. Vorhandene Spalten: ${table.headers.join(', ')}. Ergänze sie über values, z. B. {"${probe.missing[0]}": "{{${table.headers[0]}}}"}.`);
    }
    warnings.push(`Formularfelder ohne passende Spalte bleiben unverändert: ${probe.missing.join(', ')}.`);
  }
  const used = new Set(placeholders.map(fieldKey));
  const empty = letters.filter((l) => Object.entries(l.values).some(([k, v]) => used.has(k) && !v)).map((l) => l.nr);
  if (empty.length) warnings.push(`Leere Felder in Datensatz ${empty.slice(0, 15).join(', ')}${empty.length > 15 ? ' …' : ''}.`);
  return { letters, bytes, placeholders, warnings };
}

export const MailMergeTool: Tool<MailMergeInput> = {
  name: 'MailMerge',
  label: 'Serienbrief',
  kind: 'write',
  description: `Serienbriefe, Urkunden, Bescheinigungen: füllt eine Vorlage für jeden Datensatz einer Tabelle und legt je Datensatz eine Datei an. Layout und Formatierung der Vorlage bleiben erhalten.
- template: Word-Datei mit Platzhaltern {{Nachname}} (oder Word-Seriendruckfeldern) oder ein PDF-Formular, dessen Feldnamen den Spalten entsprechen.
- data: Excel oder CSV, erste Zeile = Überschriften. Datum und Zahlen erscheinen deutsch formatiert.
- filename: Muster ohne Endung, z. B. "Einladung_{{Nachname}}" ({{Nr}} = laufende Nummer).
- values: feste oder zusammengesetzte Werte für Platzhalter ohne eigene Spalte, z. B. {"Datum": "1. März 2026", "Name": "{{Vorname}} {{Nachname}}"}.
- rows: nur bestimmte Datensätze, z. B. "1" für eine Probe oder "5-20".`,
  parameters: {
    type: 'object',
    properties: {
      template: { type: 'string' },
      data: { type: 'string' },
      sheet: { type: 'string', description: 'Tabellenblatt (Standard: erstes)' },
      output_dir: { type: 'string', description: 'Zielordner, z. B. "Einladungen"' },
      filename: { type: 'string' },
      values: { type: 'object' },
      rows: { type: 'string' },
      overwrite: { type: 'boolean', description: 'Vorhandene Dateien ersetzen' },
    },
    required: ['template', 'data', 'output_dir'],
  },
  isEnabled: ({ services }) => !!services.documents?.fillTemplate && !!services.documents.readTable,
  paths: (i) => [i.template, i.data, joinPath(i.output_dir, pattern(i))],
  title: (i) => `${basename(i.template)} mit ${basename(i.data)}`,
  async validate(i, ctx) {
    if (!templateKind(i.template)) return 'Die Vorlage muss eine Word-Datei (.docx, .dotx, .docm) oder ein PDF-Formular sein.';
    for (const p of [i.template, i.data]) if ((await ctx.fs.stat(normalizePath(p)))?.kind !== 'file') return `Datei nicht gefunden: ${p}`;
    const { letters } = await plan(i, ctx);
    const sources = [i.template, i.data].map((p) => normalizePath(p).toLowerCase());
    if (letters.some((l) => sources.includes(l.path.toLowerCase()))) return 'Das Ergebnis würde die Vorlage oder die Tabelle überschreiben. Wähle einen anderen Ordner.';
    if (i.overwrite) return null;
    const there: string[] = [];
    for (const l of letters) if (await ctx.fs.stat(l.path)) there.push(l.path);
    return there.length ? `${there.length} Dateien gibt es schon, z. B. ${there[0]}. Wähle einen anderen Ordner oder setze overwrite: true, wenn der Nutzer das möchte.` : null;
  },
  async preview(i, ctx) {
    const { letters, placeholders, warnings } = await plan(i, ctx);
    const first = letters[0]!;
    const there = (await Promise.all(letters.map((l) => ctx.fs.stat(l.path)))).filter(Boolean).length;
    if (there) warnings.unshift(there === 1 ? 'Eine vorhandene Datei wird ersetzt.' : `${there} vorhandene Dateien werden ersetzt.`);
    const sample = placeholders.filter((p) => first.values[fieldKey(p)]).slice(0, 12).map((p) => `${p}: ${first.values[fieldKey(p)]}`);
    return {
      type: 'text',
      text: [`${letters.length} ${letters.length === 1 ? 'Dokument' : 'Dokumente'} aus ${i.template}:\n${shortList(letters.map((l) => l.path))}`, `Werte im ersten Dokument:\n${sample.join('\n')}`, ...warnings].join('\n\n'),
    };
  },
  async run(i, ctx) {
    const { letters, bytes, warnings } = await plan(i, ctx);
    const kind = templateKind(i.template)!;
    const done: string[] = [];
    const failed: string[] = [];
    for (const l of letters) {
      ctx.signal.throwIfAborted();
      try {
        const r = await ctx.services.documents!.fillTemplate!(bytes, kind, l.values);
        await ctx.workspace.write(l.path, r.bytes, false);
        done.push(l.path);
      } catch (e) {
        failed.push(`Datensatz ${l.nr}: ${(e as Error).message}`);
      }
    }
    return {
      content: [
        `${done.length} von ${letters.length} Dokumenten erstellt:\n${shortList(done, 30)}`,
        ...(failed.length ? [`Nicht erstellt:\n${shortList(failed)}`] : []),
        ...warnings,
      ].join('\n'),
      isError: !done.length,
      display: { type: 'files', paths: done },
    };
  },
};
