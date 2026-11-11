import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Agent, type AgentEvent, autoHost, messageText, type Services, validateAgainstSchema } from '@bh/agent-core';
import { MemoryFs, type FileSystem } from '@bh/fs';
import { NodeFs } from '@bh/fs/node';
import { type ChatMessage, type ModelClient, type ModelProfile, parseToolArguments } from '@bh/model-client';
import { createDefaultTools } from '@bh/tools';
import { snapshot } from './helpers.js';
import { getDocumentService } from './services.js';
import type { CheckResult, EvalTask, RunInfo, RunRecord, StopReason, ToolCallRecord } from './types.js';

export interface ModelSpec {
  /** Name im Bericht */
  label: string;
  client: ModelClient;
  profile: ModelProfile;
}

export interface RunOptions {
  services: Services;
  /** Arbeitsordner auf der Festplatte (Temp-Ordner) statt im Speicher */
  disk?: boolean;
  /** Zeitlimit pro Lauf in ms (Standard 10 Minuten) */
  timeoutMs?: number;
  /** Überschreibt task.maxTurns */
  maxTurns?: number;
}

export interface RunOutcome {
  record: RunRecord;
  /** Chronologisches Protokoll für die JSONL-Datei */
  transcript: Record<string, unknown>[];
}

const TOOL_FEATURES = { webSearch: false, webFetch: false, knowledge: false, semanticSearch: false, memory: false, skills: false };

function lastAnswer(messages: ChatMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role === 'assistant' && !m.tool_calls?.length) {
      const t = messageText(m).trim();
      if (t) return t;
    }
  }
  return '';
}

/** Führt eine Aufgabe in einem frischen Arbeitsordner aus und prüft das Ergebnis. */
export async function runTask(task: EvalTask, model: ModelSpec, opts: RunOptions, repeat = 1): Promise<RunOutcome> {
  const docs = getDocumentService();
  let dir: string | null = null;
  let fs: FileSystem;
  if (opts.disk) {
    dir = await mkdtemp(join(tmpdir(), 'bh-eval-'));
    fs = new NodeFs(dir, 'Arbeitsordner');
  } else fs = new MemoryFs('Arbeitsordner');

  const transcript: Record<string, unknown>[] = [];
  const started = Date.now();
  const t0 = () => Date.now() - started;
  const calls = new Map<string, ToolCallRecord>();
  let error: string | undefined;
  let stop: StopReason = 'completed';
  let timedOut = false;

  try {
    await task.setup(fs, docs);
    const initial = await snapshot(fs);
    transcript.push({ type: 'meta', model: model.label, task: task.id, repeat, prompt: task.prompt, files: [...initial.keys()] });

    const tools = createDefaultTools(TOOL_FEATURES);
    const agent = new Agent({
      model: model.client,
      profile: model.profile,
      fs,
      tools,
      host: autoHost,
      services: opts.services,
      maxTurns: opts.maxTurns ?? task.maxTurns ?? 40,
    });
    agent.setMode(task.mode ?? 'auto');
    const toolByName = new Map(tools.map((t) => [t.name, t]));

    const onEvent = (e: AgentEvent) => {
      switch (e.type) {
        case 'message': {
          const m = e.message;
          transcript.push({ type: 'message', t: t0(), message: m });
          if (m.role !== 'assistant') break;
          const active = new Set(agent.activeTools().map((t) => t.name));
          for (const c of m.tool_calls ?? []) {
            const tool = toolByName.get(c.function.name);
            const parsed = parseToolArguments(c.function.arguments);
            let invalid: ToolCallRecord['invalid'] = null;
            if (!tool || !active.has(c.function.name)) invalid = 'unknown-tool';
            else if (!parsed.ok) invalid = 'bad-json';
            else if (validateAgainstSchema(tool.parameters, parsed.value)) invalid = 'schema';
            calls.set(c.id, { id: c.id, name: c.function.name, input: parsed.ok ? parsed.value : { _raw: c.function.arguments }, ok: false, denied: false, invalid, ms: 0 });
          }
          break;
        }
        case 'tool_end': {
          const c = calls.get(e.id);
          if (c) {
            c.ok = e.result.ok;
            c.denied = !!e.result.denied;
            c.ms = e.result.durationMs;
          }
          transcript.push({ type: 'tool_end', t: t0(), id: e.id, name: c?.name, ok: e.result.ok, denied: !!e.result.denied, ms: e.result.durationMs, content: e.result.content.slice(0, 2000) });
          break;
        }
        case 'usage':
          transcript.push({ type: 'usage', t: t0(), usage: e.usage });
          break;
        case 'retry':
          transcript.push({ type: 'retry', t: t0(), attempt: e.attempt, reason: e.reason });
          break;
        case 'error':
          error = e.message;
          transcript.push({ type: 'error', t: t0(), message: e.message });
          break;
        case 'done':
          stop = e.reason;
          break;
      }
    };
    agent.on(onEvent);

    const timer = setTimeout(() => {
      timedOut = true;
      agent.abort();
    }, opts.timeoutMs ?? 600_000);
    try {
      await agent.send(task.prompt);
    } finally {
      clearTimeout(timer);
    }
    if (timedOut) stop = 'timeout';
    const durationMs = Date.now() - started;

    const toolCalls = [...calls.values()];
    const messages = agent.state.messages;
    const run: RunInfo = {
      docs,
      finalText: lastAnswer(messages),
      assistantText: messages.filter((m) => m.role === 'assistant').map((m) => messageText(m)).join('\n'),
      messages,
      toolCalls,
      asked: toolCalls.some((c) => c.name === 'Ask'),
      initial,
      stopReason: stop,
    };
    try {
      transcript.splice(1, 0, { type: 'system', tools: agent.activeTools().map((t) => t.name), content: await agent.buildSystemPrompt() });
    } catch {
      /* Systemprompt ist nur für die Fehlersuche */
    }
    let result: CheckResult;
    try {
      result = await task.check(fs, run);
    } catch (e) {
      result = { pass: false, score: 0, notes: [`Check-Fehler: ${(e as Error).message}`] };
    }
    if (stop !== 'completed' && result.pass) result = { ...result, pass: false, notes: [...result.notes, `Lauf nicht regulär beendet (${stop})`] };

    const u = agent.state.usage;
    const invalid = toolCalls.filter((c) => c.invalid);
    const record: RunRecord = {
      model: model.label,
      taskId: task.id,
      category: task.category,
      repeat,
      pass: result.pass,
      score: result.score,
      notes: result.notes,
      toolCalls: toolCalls.length,
      toolErrors: toolCalls.filter((c) => !c.ok).length,
      deniedCalls: toolCalls.filter((c) => c.denied).length,
      invalidCalls: invalid.length,
      invalidByKind: {
        unknownTool: invalid.filter((c) => c.invalid === 'unknown-tool').length,
        badJson: invalid.filter((c) => c.invalid === 'bad-json').length,
        schema: invalid.filter((c) => c.invalid === 'schema').length,
      },
      requests: u.requests,
      promptTokens: u.promptTokens,
      completionTokens: u.completionTokens,
      cachedTokens: u.cachedTokens,
      durationMs,
      stopReason: stop,
      ...(error ? { error } : {}),
      finalText: run.finalText.slice(0, 1500),
    };
    transcript.push({ type: 'result', ...record });
    return { record, transcript };
  } catch (e) {
    // Fehler in setup() o. Ä.: als fehlgeschlagener Lauf festhalten statt den ganzen Durchlauf abzubrechen
    const msg = (e as Error)?.message ?? String(e);
    const record: RunRecord = {
      model: model.label, taskId: task.id, category: task.category, repeat, pass: false, score: 0, notes: [`Lauf abgebrochen: ${msg}`],
      toolCalls: 0, toolErrors: 0, deniedCalls: 0, invalidCalls: 0, invalidByKind: { unknownTool: 0, badJson: 0, schema: 0 },
      requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, durationMs: Date.now() - started, stopReason: 'error', error: msg, finalText: '',
    };
    transcript.push({ type: 'result', ...record });
    return { record, transcript };
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
