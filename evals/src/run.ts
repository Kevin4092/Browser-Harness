#!/usr/bin/env tsx
/**
 * Evaluations-Runner: lässt ein Modell die Büroaufgaben aus src/tasks lösen und misst das Ergebnis.
 *
 *   npx tsx evals/src/run.ts --gateway http://localhost:8080 --token $BH_EVAL_TOKEN --model qwen4
 *   npx tsx evals/src/run.ts --base-url http://gpu:8000/v1 --model qwen4 --model qwen3.8-flash-next --repeat 3
 *   npx tsx evals/src/run.ts --reference            # Musterlösungen statt Modell (Gerüst testen)
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { OpenAIClient, profileFor, ScriptedModel, type ModelProfile } from '@bh/model-client';
import { type ModelSpec, runTask } from './harness.js';
import { renderConsole, renderMarkdown, type ReportMeta } from './report.js';
import { createEvalServices, type EvalServices } from './services.js';
import { getTasks } from './tasks/index.js';
import type { EvalTask, RunRecord } from './types.js';

const HELP = `Evaluationen für den Browser Harness

Modell wählen (eins von beiden, außer bei --reference):
  --gateway <url>      Gateway; das Modell wird über <url>/v1 angesprochen
  --token <bearer>     Bearer-Token für das Gateway (auch für --base-url als API-Schlüssel)
  --base-url <url>     OpenAI-kompatibler Server direkt (z. B. vLLM: http://gpu:8000/v1)
  --model <id>         Modell-ID; mehrfach angeben für einen Vergleich
  --thinking on|off    Denkmodus erzwingen (Standard: laut Modellprofil)

Aufgaben:
  --tasks <id,id,…>    nur diese Aufgaben (Standard: alle)
  --repeat <n>         jede Aufgabe n-mal laufen lassen (Streuung messen), Standard 1
  --reference          Musterlösungen statt Modell (testet das Gerüst, braucht kein Modell)
  --list               Aufgaben auflisten und beenden

Ausführung:
  --concurrency <n>    parallele Läufe (Standard 1; bei lokalen GPUs klein halten)
  --disk               Arbeitsordner auf der Festplatte (NodeFs im Temp-Ordner) statt im Speicher
  --timeout <sek>      Zeitlimit je Lauf (Standard 600)
  --max-turns <n>      Modellanfragen je Aufgabe (Standard: Wert der Aufgabe, meist 40)
  --python-packages <a,b>  Pyodide-Pakete für Python (z. B. pandas,openpyxl,python-docx); Standard: keine

Ausgabe:
  --out <ordner>       Ausgabeordner (Standard: evals/results/); je Durchlauf entsteht ein Unterordner
  --help
`;

function fail(msg: string): never {
  console.error(`Fehler: ${msg}\n\nMit --help gibt es eine Übersicht.`);
  process.exit(2);
}

const { values: a } = parseArgs({
  options: {
    gateway: { type: 'string' },
    token: { type: 'string' },
    'base-url': { type: 'string' },
    model: { type: 'string', multiple: true },
    thinking: { type: 'string' },
    tasks: { type: 'string' },
    repeat: { type: 'string' },
    reference: { type: 'boolean', default: false },
    list: { type: 'boolean', default: false },
    concurrency: { type: 'string' },
    disk: { type: 'boolean', default: false },
    timeout: { type: 'string' },
    'max-turns': { type: 'string' },
    'python-packages': { type: 'string' },
    out: { type: 'string' },
    help: { type: 'boolean', default: false },
  },
  allowPositionals: false,
});

function int(name: string, v: string | undefined, def: number, min = 1): number {
  if (v === undefined) return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min) fail(`--${name} erwartet eine ganze Zahl ≥ ${min}, bekam "${v}"`);
  return n;
}

if (a.help) {
  console.log(HELP);
  process.exit(0);
}

let tasks: EvalTask[];
try {
  tasks = getTasks(a.tasks ? a.tasks.split(',').map((s) => s.trim()).filter(Boolean) : undefined);
} catch (e) {
  fail((e as Error).message);
}

if (a.list) {
  for (const t of tasks) console.log(`${t.id.padEnd(26)} ${t.category.padEnd(22)} ${t.title}`);
  process.exit(0);
}

const repeat = int('repeat', a.repeat, 1);
const concurrency = int('concurrency', a.concurrency, 1);
const timeoutMs = int('timeout', a.timeout, 600) * 1000;
const maxTurns = a['max-turns'] ? int('max-turns', a['max-turns'], 40) : undefined;
const pythonPackages = (a['python-packages'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const thinking = a.thinking === undefined ? undefined : a.thinking === 'on' ? true : a.thinking === 'off' ? false : fail('--thinking erwartet on oder off');

// ── Modelle zusammenstellen
const models: (ModelSpec & { reference?: boolean })[] = [];
let endpoint: string | undefined;
if (a.reference) {
  if (a.model?.length || a.gateway || a['base-url']) console.warn('Hinweis: Mit --reference laufen die Musterlösungen; Modell-Optionen werden ignoriert.');
  models.push({ label: 'referenz', client: new ScriptedModel([]), profile: profileFor('testmodell'), reference: true });
} else {
  if (!a.model?.length) fail('Bitte mindestens ein Modell mit --model <id> angeben (oder --reference).');
  if (!a.gateway && !a['base-url']) fail('Bitte --gateway <url> oder --base-url <url> angeben (oder --reference).');
  if (a.gateway && a['base-url']) fail('--gateway und --base-url schließen sich aus.');
  let baseUrl: string;
  if (a.gateway) {
    baseUrl = `${a.gateway.replace(/\/+$/, '')}/v1`;
    if (!a.token) console.warn('Hinweis: Kein --token angegeben; das Gateway lehnt Anfragen ohne Anmeldung vermutlich ab.');
  } else {
    const u = new URL(a['base-url']!);
    baseUrl = u.pathname === '/' || u.pathname === '' ? `${u.origin}/v1` : a['base-url']!.replace(/\/+$/, '');
  }
  endpoint = baseUrl;
  const token = a.token;
  for (const id of [...new Set(a.model)]) {
    const overrides: Partial<ModelProfile> = thinking === undefined ? {} : { thinking };
    const profile = profileFor(id, overrides);
    models.push({
      label: id,
      profile,
      client: new OpenAIClient({
        baseUrl,
        model: id,
        profile,
        headers: (): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {}),
        credentials: 'omit',
        maxRetries: 3,
      }),
    });
  }
}

// ── Aufträge: Modell × Aufgabe × Wiederholung
interface Job {
  model: (typeof models)[number];
  task: EvalTask;
  repeat: number;
}
const jobs: Job[] = [];
for (let r = 1; r <= repeat; r++) for (const task of tasks) for (const model of models) jobs.push({ model, task, repeat: r });

const startedAt = new Date();
const runId = startedAt.toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19) + (a.reference ? '_referenz' : '');
const here = dirname(fileURLToPath(import.meta.url));
const outRoot = resolve(a.out ?? join(here, '..', 'results'));
const outDir = join(outRoot, runId);
const safe = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, '_');

await mkdir(join(outDir, 'transcripts'), { recursive: true });

console.log(`${jobs.length} Läufe (${models.map((m) => m.label).join(', ')} × ${tasks.length} Aufgaben × ${repeat}), parallel: ${concurrency}${a.disk ? ', Arbeitsordner auf Festplatte' : ''}`);
console.log(`Ausgabe: ${relative(process.cwd(), outDir) || outDir}\n`);

const records: RunRecord[] = [];
let next = 0;
let done = 0;
const lanes: EvalServices[] = [];

async function lane(): Promise<void> {
  const ev = createEvalServices(pythonPackages);
  lanes.push(ev);
  while (true) {
    const i = next++;
    if (i >= jobs.length) return;
    const job = jobs[i]!;
    const model: ModelSpec = job.model.reference
      ? { label: job.model.label, client: new ScriptedModel(job.task.reference ?? []), profile: job.model.profile }
      : job.model;
    const { record, transcript } = await runTask(job.task, model, { services: ev.services, disk: a.disk, timeoutMs, maxTurns }, job.repeat);
    const file = `transcripts/${safe(record.model)}__${record.taskId}__${record.repeat}.jsonl`;
    record.transcript = file;
    await writeFile(join(outDir, file), transcript.map((l) => JSON.stringify(l)).join('\n') + '\n');
    records.push(record);
    done++;
    const mark = record.pass ? 'ok  ' : 'FAIL';
    console.log(
      `[${String(done).padStart(String(jobs.length).length)}/${jobs.length}] ${mark} ${record.model} · ${record.taskId}${repeat > 1 ? ` #${record.repeat}` : ''}  score ${record.score.toFixed(2)}, ${record.toolCalls} Aufrufe (${record.toolErrors} Fehler), ${record.requests} Anfragen, ${((record.promptTokens + record.completionTokens) / 1000).toFixed(1)}k Token, ${(record.durationMs / 1000).toFixed(1)} s${record.stopReason !== 'completed' ? `  [${record.stopReason}${record.error ? `: ${record.error.slice(0, 120)}` : ''}]` : ''}`,
    );
    if (!record.pass) for (const n of record.notes.slice(0, 4)) console.log(`         ${n}`);
  }
}

try {
  await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, () => lane()));
} finally {
  for (const l of lanes) l.dispose();
}

// ── Berichte
const order = (r: RunRecord) => jobs.findIndex((j) => j.model.label === r.model && j.task.id === r.taskId && j.repeat === r.repeat);
records.sort((x, y) => order(x) - order(y));
const meta: ReportMeta = {
  startedAt: startedAt.toISOString(),
  durationMs: Date.now() - startedAt.getTime(),
  models: models.map((m) => m.label),
  tasks: tasks.map((t) => ({ id: t.id, title: t.title, category: t.category })),
  repeat,
  concurrency,
  reference: !!a.reference,
  disk: !!a.disk,
  endpoint,
  command: ['npx tsx evals/src/run.ts', ...process.argv.slice(2).map((x) => (x === a.token ? '***' : x))].join(' ').replace(/(--token )\S+/, '$1***'),
};
await writeFile(join(outDir, 'results.json'), JSON.stringify({ meta, records }, null, 2));
await writeFile(join(outDir, 'report.md'), renderMarkdown(meta, records));

console.log(renderConsole(meta, records));
console.log(`\nBericht:      ${join(outDir, 'report.md')}`);
console.log(`Rohdaten:     ${join(outDir, 'results.json')}`);
console.log(`Transkripte:  ${join(outDir, 'transcripts')}/`);

// Bei Musterlösungen ist ein Fehlschlag ein Fehler im Gerüst
if (a.reference && records.some((r) => !r.pass)) process.exit(1);
process.exit(0);
