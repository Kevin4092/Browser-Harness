#!/usr/bin/env node
/**
 * Headless-Modus (wie `claude -p`): Agent ohne Oberfläche auf einem Ordner ausführen.
 *
 *   npx tsx apps/cli/src/main.ts -p "Fasse alle PDFs zusammen" --ordner /mnt/ablage --base-url http://gpu:8000 --modell qwen4
 *   npx tsx apps/cli/src/main.ts -p "…" --gateway https://harness.firma.local --token $TOKEN --ausgabe json
 */
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  Agent,
  type AgentEvent,
  ExtensionRegistry,
  gatewayExtensionSource,
  type HostCallbacks,
  MemoryTextCache,
  newSessionState,
  type PermissionMode,
  type SessionState,
  type ThinkingMode,
  workspaceExtensionSource,
} from '@bh/agent-core';
import { createDocumentService } from '@bh/documents';
import { MountFs } from '@bh/fs';
import { NodeFs } from '@bh/fs/node';
import { GatewayClient, OpenAIClient, ScriptGuard, profileFor } from '@bh/model-client';
import { createShellService } from '@bh/sandbox';
import { createNodePythonService } from '@bh/sandbox/node';
import { createDefaultTools, createMcpTools } from '@bh/tools';

const HELP = `Browser Harness – Headless-Modus

Aufruf: bh -p "<Auftrag>" [Optionen]   (oder Auftrag über stdin)

Modell (eins davon):
  --gateway <url> --token <t>   über das Firmen-Gateway (mit Anweisungen, Skills, Hooks, Regeln)
  --base-url <url>              direkt an einen OpenAI-kompatiblen Server (z. B. vLLM, oMLX)
  --api-key <schlüssel>         API-Schlüssel für --base-url (oder Umgebungsvariable BH_API_KEY)
  --modell <id>                 Modell-ID (Standard: Vorgabe des Gateways bzw. "qwen4")

Arbeitsordner und Rechte:
  --ordner <pfad>               Arbeitsordner (mehrfach möglich; Standard: aktueller Ordner)
  --modus <m>                   auto (Standard) | readonly | plan | ask
                                 ask = alles ohne passende --erlaube-Regel wird abgelehnt
  --erlaube <regel>             Regel wie "Shell(ls *)" oder "Write(Berichte/**)" (mehrfach)
  --verbiete <regel>            Verbotsregel (mehrfach)
  --erlaube-loeschen            Löschen (Papierkorb) ohne Rückfrage erlauben
  --vertraue-ordner             Erlaubnisse und Skripte (Hooks) aus dem Ordner gelten lassen; sonst zählen
                                 nur seine Verbote. Nur für Ordner, deren Einstellungen du kennst
  --python                      Python erlauben. Läuft abgeschottet in einem eigenen Prozess ohne Zugriff auf
                                 deinen Rechner; das Netz ist erst ab Node 25 gesperrt. Zusatzpakete (pandas …) nur
                                 mit einer vollständigen Pyodide-Kopie: BH_PYODIDE_DIR=<ordner>

Ablauf und Ausgabe:
  --sitzung <datei.json>        Sitzung laden (falls vorhanden) und danach speichern → fortsetzen
  --max-schritte <n>            Modellanfragen begrenzen (Standard 100)
  --denken <auto|an|aus>        Denkmodus
  --ausgabe <text|json|stream-json>   Standard text (Antwort auf stdout, Fortschritt auf stderr)
  --leise                       keine Fortschrittszeilen
  -h, --hilfe
`;

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      prompt: { type: 'string', short: 'p' },
      gateway: { type: 'string' },
      token: { type: 'string' },
      'base-url': { type: 'string' },
      'api-key': { type: 'string' },
      modell: { type: 'string' },
      ordner: { type: 'string', multiple: true },
      modus: { type: 'string' },
      erlaube: { type: 'string', multiple: true },
      verbiete: { type: 'string', multiple: true },
      'erlaube-loeschen': { type: 'boolean' },
      'vertraue-ordner': { type: 'boolean' },
      python: { type: 'boolean' },
      sitzung: { type: 'string' },
      'max-schritte': { type: 'string' },
      denken: { type: 'string' },
      ausgabe: { type: 'string' },
      leise: { type: 'boolean' },
      hilfe: { type: 'boolean', short: 'h' },
    },
  });
  if (values.hilfe) {
    process.stdout.write(HELP);
    return 0;
  }
  let prompt = values.prompt ?? positionals.join(' ');
  if (!prompt && !process.stdin.isTTY) prompt = (await readStdin()).trim();
  if (!prompt) {
    process.stderr.write('Kein Auftrag angegeben (-p "…"). Hilfe mit --hilfe.\n');
    return 2;
  }
  const output = (values.ausgabe ?? 'text') as 'text' | 'json' | 'stream-json';
  const log = (s: string) => {
    if (!values.leise && output === 'text') process.stderr.write(s + '\n');
  };

  // Modell
  const gateway = values.gateway ? new GatewayClient({ baseUrl: values.gateway, token: values.token }) : undefined;
  const config = gateway ? await gateway.config() : undefined;
  const modelId = values.modell ?? config?.defaultModel ?? 'qwen4';
  const profile = config?.models.find((m) => m.id === modelId)?.profile ?? profileFor(modelId);
  const baseUrl = values['base-url'] ? values['base-url'].replace(/\/$/, '').replace(/(?<!\/v1)$/, '/v1') : gateway ? `${gateway.baseUrl}/v1` : undefined;
  if (!baseUrl) {
    process.stderr.write('Bitte --gateway oder --base-url angeben.\n');
    return 2;
  }
  const apiKey = values['api-key'] ?? process.env.BH_API_KEY;
  const authHeaders = (): Record<string, string> => (values['base-url'] && apiKey ? { Authorization: `Bearer ${apiKey}` } : (gateway?.authHeaders() ?? {}));
  const mkClient = (id: string) => new ScriptGuard(new OpenAIClient({ baseUrl, model: id, profile: config?.models.find((m) => m.id === id)?.profile ?? profileFor(id), headers: authHeaders }));
  const model = mkClient(modelId);
  const smallId = config?.smallModel;

  // Ordner
  const fs = new MountFs();
  for (const dir of values.ordner?.length ? values.ordner : [process.cwd()]) fs.mount(new NodeFs(dir));

  // Dienste
  if (values.python && Number(process.versions.node.split('.')[0]) < 25) log('Hinweis: Mit diesem Node kann Python-Code ins Netz. Ab Node 25 ist das gesperrt.');
  const python = values.python ? createNodePythonService(process.env.BH_PYODIDE_DIR ? { indexURL: resolve(process.env.BH_PYODIDE_DIR) } : {}) : undefined;
  const services = { documents: createDocumentService(), shell: createShellService({ python }), python, gateway, textCache: new MemoryTextCache() };

  // Erweiterungen
  const extensions = new ExtensionRegistry([...(gateway && config ? [gatewayExtensionSource(gateway, config)] : []), workspaceExtensionSource(fs)]);
  await extensions.refresh();

  const tools = createDefaultTools({
    webSearch: !!config?.features.webSearch,
    webFetch: !!config?.features.webFetch,
    knowledge: !!config?.features.knowledge,
    semanticSearch: false,
    memory: false,
    images: !!config?.features.images,
  });
  if (gateway && config?.mcpServers.length) tools.push(...(await createMcpTools(gateway, config.mcpServers)));

  const mode = (values.modus ?? 'auto') as PermissionMode | 'ask';
  const host: HostCallbacks = {
    async requestPermission(req) {
      if (req.kind === 'destructive' && values['erlaube-loeschen']) return { decision: 'allow' };
      log(`  ✗ abgelehnt (keine Rückfrage möglich): ${req.toolLabel} ${req.title}`);
      return { decision: 'deny', feedback: 'Headless-Modus: keine Rückfrage möglich. Diese Aktion ist nicht erlaubt; arbeite ohne sie weiter oder beschreibe, was der Nutzer selbst tun muss.' };
    },
    async trustWorkspace(req) {
      if (values['vertraue-ordner']) return true;
      log(`Hinweis: Erlaubnisse und Skripte aus dem Ordner „${req.folder}“ gelten nicht (mit --vertraue-ordner einschalten).`);
      return false;
    },
    async askUser(questions) {
      log(`  ? Rückfrage nicht möglich, wähle jeweils die erste Option: ${questions.map((q) => q.question).join(' | ')}`);
      return questions.map((q) => [q.options[0]?.label ?? '']);
    },
    async approvePlan(plan) {
      if (output === 'text') process.stdout.write(`\n${plan}\n`);
      return { approved: false, feedback: 'Headless-Modus: Plan wurde nur ausgegeben, nicht umgesetzt. Beende die Arbeit.' };
    },
  };

  let state: SessionState | undefined;
  if (values.sitzung) {
    try {
      state = JSON.parse(await readFile(values.sitzung, 'utf8'));
    } catch {
      state = undefined;
    }
  }
  const changed = new Set<string>();
  let finalText = '';
  const agent = new Agent({
    model,
    profile,
    smallModel: smallId ? { model: mkClient(smallId), profile: config?.models.find((m) => m.id === smallId)?.profile ?? profileFor(smallId) } : undefined,
    resolveModel: (id) => (config?.models.some((m) => m.id === id) || !gateway ? { model: mkClient(id), profile: config?.models.find((m) => m.id === id)?.profile ?? profileFor(id) } : undefined),
    fs,
    tools,
    services,
    host,
    policies: config?.policies,
    rules: { company: config?.permissions, user: { allow: values.erlaube, deny: values.verbiete } },
    hooks: config?.hooks,
    extensions,
    context: {
      company: config?.instructions.company,
      department: config?.instructions.department,
      user: config?.user,
      hostContext: 'Du läufst im Headless-Modus ohne Oberfläche: Rückfragen an den Nutzer sind nicht möglich. Triff sinnvolle Annahmen und nenne sie in der Antwort.',
    },
    state: state ?? newSessionState(profile.id, mode === 'ask' ? 'ask' : mode),
    thinking: (values.denken === 'an' ? 'on' : values.denken === 'aus' ? 'off' : 'auto') as ThinkingMode,
    maxTurns: Number(values['max-schritte'] ?? 100),
    onEvent: (e: AgentEvent) => {
      if (output === 'stream-json') process.stdout.write(JSON.stringify(e) + '\n');
      if (e.type === 'tool_start') log(`→ ${e.call.label}: ${e.call.title}`);
      if (e.type === 'tool_end' && !e.result.ok) log(`  ✗ ${e.result.content.split('\n')[0]!.slice(0, 200)}`);
      if (e.type === 'files_changed') e.paths.forEach((p) => changed.add(p));
      if (e.type === 'hook' && e.outcome !== 'ok') log(`  Hook ${e.event}: ${e.message ?? e.outcome}`);
      if (e.type === 'message' && e.message.role === 'assistant' && typeof e.message.content === 'string' && !e.message.tool_calls?.length) finalText = e.message.content;
      if (e.type === 'error') log(`Fehler: ${e.message}`);
    },
  });
  agent.setMode(mode === 'ask' ? 'ask' : mode);

  // Geänderte Dateien aus Checkpoints ermitteln
  const turn = agent.state.turns.length;
  const started = Date.now();
  let doneReason = 'completed';
  agent.on((e) => {
    if (e.type === 'done') doneReason = e.reason;
  });
  await agent.send(prompt);
  for (const c of await agent.workspace.changesSince(turn)) changed.add(c.kind === 'move' ? `${c.from} → ${c.to}` : c.path);
  python?.dispose?.();

  if (values.sitzung) await writeFile(values.sitzung, JSON.stringify(agent.state));

  const result = {
    ok: doneReason === 'completed',
    reason: doneReason,
    result: finalText,
    changedFiles: [...changed],
    usage: agent.state.usage,
    durationMs: Date.now() - started,
    sessionId: agent.state.id,
  };
  if (output === 'json') process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  else if (output === 'stream-json') process.stdout.write(JSON.stringify({ type: 'result', ...result }) + '\n');
  else {
    process.stdout.write(finalText.trim() + '\n');
    if (changed.size) log(`\nGeänderte Dateien:\n${[...changed].map((p) => `  ${p}`).join('\n')}`);
  }
  return result.ok ? 0 : 1;
}

function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    let s = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d) => (s += d));
    process.stdin.on('end', () => resolve(s));
  });
}

main().then(
  (code) => process.exit(code),
  (e) => {
    process.stderr.write(`Fehler: ${(e as Error)?.message ?? e}\n`);
    process.exit(1);
  },
);
