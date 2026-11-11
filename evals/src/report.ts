import type { RunRecord } from './types.js';

export interface ReportMeta {
  startedAt: string;
  durationMs: number;
  models: string[];
  tasks: { id: string; title: string; category: string }[];
  repeat: number;
  concurrency: number;
  reference: boolean;
  disk: boolean;
  endpoint?: string;
  command?: string;
}

export interface ModelSummary {
  model: string;
  runs: number;
  passes: number;
  passRate: number;
  meanScore: number;
  meanToolCalls: number;
  meanToolErrors: number;
  invalidCalls: number;
  deniedCalls: number;
  meanRequests: number;
  meanPromptTokens: number;
  meanCompletionTokens: number;
  meanCachedTokens: number;
  totalTokens: number;
  meanDurationMs: number;
  stopReasons: Record<string, number>;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const std = (xs: number[]) => {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
};
const pct = (x: number) => `${Math.round(x * 100)} %`;
const f1 = (x: number) => (Math.round(x * 10) / 10).toLocaleString('de-DE');
const f2 = (x: number) => (Math.round(x * 100) / 100).toLocaleString('de-DE', { minimumFractionDigits: 2 });
const tok = (x: number) => Math.round(x).toLocaleString('de-DE');
const sec = (ms: number) => `${f1(ms / 1000)} s`;
const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\n+/g, ' ');

export function summarizeModels(records: RunRecord[], models?: string[]): ModelSummary[] {
  const names = models ?? [...new Set(records.map((r) => r.model))];
  return names.map((model) => {
    const rs = records.filter((r) => r.model === model);
    const stopReasons: Record<string, number> = {};
    for (const r of rs) stopReasons[r.stopReason] = (stopReasons[r.stopReason] ?? 0) + 1;
    return {
      model,
      runs: rs.length,
      passes: rs.filter((r) => r.pass).length,
      passRate: rs.length ? rs.filter((r) => r.pass).length / rs.length : 0,
      meanScore: mean(rs.map((r) => r.score)),
      meanToolCalls: mean(rs.map((r) => r.toolCalls)),
      meanToolErrors: mean(rs.map((r) => r.toolErrors)),
      invalidCalls: rs.reduce((a, r) => a + r.invalidCalls, 0),
      deniedCalls: rs.reduce((a, r) => a + r.deniedCalls, 0),
      meanRequests: mean(rs.map((r) => r.requests)),
      meanPromptTokens: mean(rs.map((r) => r.promptTokens)),
      meanCompletionTokens: mean(rs.map((r) => r.completionTokens)),
      meanCachedTokens: mean(rs.map((r) => r.cachedTokens)),
      totalTokens: rs.reduce((a, r) => a + r.promptTokens + r.completionTokens, 0),
      meanDurationMs: mean(rs.map((r) => r.durationMs)),
      stopReasons,
    };
  });
}

interface TaskCell {
  runs: number;
  passes: number;
  meanScore: number;
  stdScore: number;
}

function cell(records: RunRecord[], model: string, taskId: string): TaskCell | null {
  const rs = records.filter((r) => r.model === model && r.taskId === taskId);
  if (!rs.length) return null;
  return { runs: rs.length, passes: rs.filter((r) => r.pass).length, meanScore: mean(rs.map((r) => r.score)), stdScore: std(rs.map((r) => r.score)) };
}

function table(header: string[], rows: string[][]): string {
  return [`| ${header.join(' | ')} |`, `|${header.map((_, i) => (i === 0 ? '---' : '---:')).join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');
}

/** Markdown-Bericht: Kennzahlen je Modell, Aufgaben im Vergleich, schwächste Aufgaben, Fehlerdetails. */
export function renderMarkdown(meta: ReportMeta, records: RunRecord[]): string {
  const out: string[] = [];
  const sums = summarizeModels(records, meta.models);
  const multi = meta.models.length > 1;
  out.push(`# Evaluationsbericht${meta.reference ? ' (Musterlösungen)' : ''}`);
  out.push('');
  out.push(`- Zeitpunkt: ${meta.startedAt}`);
  out.push(`- Modelle: ${meta.models.join(', ')}${meta.endpoint ? ` (${meta.endpoint})` : ''}`);
  out.push(`- Aufgaben: ${meta.tasks.length}, Wiederholungen je Aufgabe: ${meta.repeat}, Läufe gesamt: ${records.length}`);
  out.push(`- Arbeitsordner: ${meta.disk ? 'Festplatte (Temp-Ordner)' : 'Speicher (MemoryFs)'}, parallel: ${meta.concurrency}, Gesamtdauer: ${sec(meta.durationMs)}`);
  if (meta.reference) out.push('- Hinweis: Es lief kein Modell, sondern die Musterlösungen. Der Bericht prüft nur das Gerüst (alle Aufgaben müssen bestehen).');
  if (meta.command) out.push(`- Aufruf: \`${meta.command}\``);
  out.push('');

  // ── Je Modell
  out.push('## Ergebnis je Modell');
  out.push('');
  out.push(
    table(
      ['Modell', 'Läufe', 'Erfolgsquote', 'Ø Score', 'Ø Werkzeugaufrufe', 'Ø davon fehlerhaft', 'Ungültige Aufrufe', 'Ø Anfragen', 'Ø Prompt-Token', 'Ø Completion-Token', 'Ø Cached-Token', 'Ø Laufzeit'],
      sums.map((s) => [
        s.model, String(s.runs), `${pct(s.passRate)} (${s.passes}/${s.runs})`, f2(s.meanScore), f1(s.meanToolCalls), f1(s.meanToolErrors), String(s.invalidCalls),
        f1(s.meanRequests), tok(s.meanPromptTokens), tok(s.meanCompletionTokens), tok(s.meanCachedTokens), sec(s.meanDurationMs),
      ]),
    ),
  );
  out.push('');
  const unusual = sums.filter((s) => Object.keys(s.stopReasons).some((k) => k !== 'completed'));
  for (const s of unusual) out.push(`- ${s.model}: Abbruchgründe ${Object.entries(s.stopReasons).map(([k, v]) => `${k}: ${v}`).join(', ')}`);
  if (unusual.length) out.push('');
  out.push('„Ungültige Aufrufe“ sind unbekannte Werkzeuge, kaputtes JSON und Schemaverstöße. „Fehlerhaft“ umfasst zusätzlich Fehler bei der Ausführung (z. B. Datei nicht gefunden) und abgelehnte Aufrufe.');
  out.push('');

  // ── Je Kategorie
  const categories = [...new Set(meta.tasks.map((t) => t.category))];
  out.push('## Erfolgsquote je Kategorie');
  out.push('');
  out.push(
    table(
      ['Kategorie', ...meta.models],
      categories.map((c) => [
        c,
        ...meta.models.map((m) => {
          const rs = records.filter((r) => r.model === m && r.category === c);
          return rs.length ? `${pct(rs.filter((r) => r.pass).length / rs.length)} · Ø ${f2(mean(rs.map((r) => r.score)))}` : '–';
        }),
      ]),
    ),
  );
  out.push('');

  // ── Je Aufgabe
  out.push('## Aufgaben im Überblick');
  out.push('');
  out.push(`Zelle: bestandene Läufe / Läufe · Ø Score${meta.repeat > 1 ? ' ± Standardabweichung' : ''}.`);
  out.push('');
  out.push(
    table(
      ['Aufgabe', 'Kategorie', ...meta.models],
      meta.tasks.map((t) => [
        `\`${t.id}\``,
        t.category,
        ...meta.models.map((m) => {
          const c = cell(records, m, t.id);
          if (!c) return '–';
          return `${c.passes}/${c.runs} · ${f2(c.meanScore)}${meta.repeat > 1 ? ` ± ${f2(c.stdScore)}` : ''}`;
        }),
      ]),
    ),
  );
  out.push('');

  // ── Vergleich bei mehreren Modellen
  if (multi) {
    out.push('## Vergleich der Modelle');
    out.push('');
    const base = sums[0]!;
    out.push(`Basis ist das erste Modell (${base.model}). Positive Werte bei Erfolgsquote/Score sind besser, bei Aufrufen/Token/Laufzeit sind negative Werte besser.`);
    out.push('');
    out.push(
      table(
        ['Modell', 'Δ Erfolgsquote (Prozentpunkte)', 'Δ Ø Score', 'Δ Ø Werkzeugaufrufe', 'Δ Ø Token (Prompt+Completion)', 'Δ Ø Laufzeit'],
        sums.slice(1).map((s) => [
          s.model,
          `${s.passRate >= base.passRate ? '+' : ''}${f1((s.passRate - base.passRate) * 100)}`,
          `${s.meanScore >= base.meanScore ? '+' : ''}${f2(s.meanScore - base.meanScore)}`,
          `${s.meanToolCalls >= base.meanToolCalls ? '+' : ''}${f1(s.meanToolCalls - base.meanToolCalls)}`,
          `${s.meanPromptTokens + s.meanCompletionTokens >= base.meanPromptTokens + base.meanCompletionTokens ? '+' : ''}${tok(s.meanPromptTokens + s.meanCompletionTokens - base.meanPromptTokens - base.meanCompletionTokens)}`,
          `${s.meanDurationMs >= base.meanDurationMs ? '+' : ''}${sec(s.meanDurationMs - base.meanDurationMs)}`,
        ]),
      ),
    );
    out.push('');
    const differing = meta.tasks.filter((t) => {
      const passes = meta.models.map((m) => cell(records, m, t.id)?.passes ?? 0);
      return new Set(passes).size > 1;
    });
    if (differing.length) {
      out.push('Aufgaben, bei denen sich die Modelle unterscheiden:');
      out.push('');
      for (const t of differing) out.push(`- \`${t.id}\`: ${meta.models.map((m) => { const c = cell(records, m, t.id); return `${m} ${c ? `${c.passes}/${c.runs}` : '–'}`; }).join(' · ')}`);
      out.push('');
    }
  }

  // ── Schwächste Aufgaben
  const ranked = meta.tasks
    .map((t) => {
      const rs = records.filter((r) => r.taskId === t.id);
      return { t, score: mean(rs.map((r) => r.score)), pass: rs.length ? rs.filter((r) => r.pass).length / rs.length : 0, rs };
    })
    .filter((x) => x.rs.length)
    .sort((a, b) => a.pass - b.pass || a.score - b.score)
    .filter((x) => x.pass < 1)
    .slice(0, 6);
  out.push('## Schwächste Aufgaben');
  out.push('');
  if (!ranked.length) out.push('Alle Aufgaben wurden in allen Läufen bestanden.');
  for (const x of ranked) {
    out.push(`### \`${x.t.id}\` – ${x.t.title}`);
    out.push('');
    out.push(`Erfolgsquote ${pct(x.pass)}, Ø Score ${f2(x.score)} (alle Modelle, ${x.rs.length} Läufe).`);
    const fails = x.rs.filter((r) => !r.pass).slice(0, 3);
    for (const r of fails) {
      out.push('');
      out.push(`- ${r.model} (Lauf ${r.repeat}, Score ${f2(r.score)}, ${r.toolCalls} Aufrufe, ${r.stopReason}): ${esc(r.notes.slice(0, 3).join(' · ') || '(keine Hinweise)')}${r.notes.length > 3 ? ` (+${r.notes.length - 3} weitere)` : ''}${r.error ? ` — Fehler: ${esc(r.error)}` : ''}${r.transcript ? ` → \`${r.transcript}\`` : ''}`);
    }
    out.push('');
  }

  // ── Alle Läufe (kompakt)
  out.push('## Alle Läufe');
  out.push('');
  out.push(
    table(
      ['Modell', 'Aufgabe', '#', 'Ergebnis', 'Score', 'Aufrufe', 'Fehler', 'Ungültig', 'Anfragen', 'Token', 'Laufzeit', 'Ende'],
      records.map((r) => [
        r.model, `\`${r.taskId}\``, String(r.repeat), r.pass ? 'bestanden' : 'nicht bestanden', f2(r.score), String(r.toolCalls), String(r.toolErrors), String(r.invalidCalls),
        String(r.requests), tok(r.promptTokens + r.completionTokens), sec(r.durationMs), r.stopReason,
      ]),
    ),
  );
  out.push('');
  out.push('Transkripte je Lauf liegen als JSONL im Ordner `transcripts/` neben diesem Bericht, die Rohdaten in `results.json`.');
  out.push('');
  return out.join('\n');
}

/** Kurze Zusammenfassung für die Konsole */
export function renderConsole(meta: ReportMeta, records: RunRecord[]): string {
  const lines: string[] = [];
  const sums = summarizeModels(records, meta.models);
  lines.push('');
  lines.push('Zusammenfassung');
  lines.push('───────────────');
  for (const s of sums) {
    lines.push(
      `${s.model}: ${s.passes}/${s.runs} bestanden (${pct(s.passRate)}), Ø Score ${f2(s.meanScore)}, Ø ${f1(s.meanToolCalls)} Aufrufe (${f1(s.meanToolErrors)} fehlerhaft, ${s.invalidCalls} ungültig), Ø ${tok(s.meanPromptTokens + s.meanCompletionTokens)} Token, Ø ${sec(s.meanDurationMs)}`,
    );
    const failed = meta.tasks.filter((t) => {
      const c = cell(records, s.model, t.id);
      return c && c.passes < c.runs;
    });
    if (failed.length) lines.push(`  nicht (immer) bestanden: ${failed.map((t) => { const c = cell(records, s.model, t.id)!; return `${t.id} (${c.passes}/${c.runs})`; }).join(', ')}`);
  }
  return lines.join('\n');
}
