import type { FileSystem } from '@bh/fs';
import {
  type ChatMessage,
  type ContentPart,
  type ModelClient,
  type ModelProfile,
  parseToolArguments,
  type PolicyRule,
  type ToolCall,
} from '@bh/model-client';
import { compactMessages, estimateMessages, messageText, TOOL_IMAGES_PREFIX } from './compaction.js';
import { buildSystemPrompt, loadFolderInstructions, type OutputStyle } from './context.js';
import type { AgentEvent, HostCallbacks, PermissionDecision, SessionUsage, TodoItem, ToolCallView, ToolResultView } from './events.js';
import type { MemoryStore } from './memory.js';
import { PermissionManager, type PermissionMode } from './permissions.js';
import type { Services } from './services.js';
import type { SkillRegistry } from './skills.js';
import { imagesToParts, type SubagentOptions, type Tool, type ToolContext, type ToolResult, toToolSpec, validateAgainstSchema } from './tool.js';
import { Workspace } from './workspace.js';

export interface SessionState {
  id: string;
  title: string;
  created: number;
  updated: number;
  /** Verlauf ohne Systemprompt */
  messages: ChatMessage[];
  todos: TodoItem[];
  mode: PermissionMode;
  usage: SessionUsage;
  /** Nutzer-Züge: Zug-Nummer → Index in messages (für Zurückspulen) */
  turns: { turn: number; index: number; text: string; time: number }[];
  /** Kontextfüllung der letzten Anfrage */
  contextTokens: number;
  modelId: string;
}

export function newSessionState(modelId: string, mode: PermissionMode = 'ask'): SessionState {
  const now = Date.now();
  return {
    id: `s_${now.toString(36)}${Math.random().toString(36).slice(2, 7)}`,
    title: 'Neue Sitzung',
    created: now,
    updated: now,
    messages: [],
    todos: [],
    mode,
    usage: { promptTokens: 0, completionTokens: 0, cachedTokens: 0, requests: 0 },
    turns: [],
    contextTokens: 0,
    modelId,
  };
}

export interface AgentContextOptions {
  company?: string;
  department?: string;
  personal?: string;
  user?: { name?: string; department?: string };
  outputStyle?: OutputStyle;
  hostContext?: string;
  knowledgeBases?: { id: string; name: string; description: string; myRole: string }[];
}

export interface AgentOptions {
  model: ModelClient;
  profile: ModelProfile;
  /** Modell für Unteragenten und Zusammenfassungen (Standard: Hauptmodell) */
  smallModel?: { model: ModelClient; profile: ModelProfile };
  fs: FileSystem;
  workspace?: Workspace;
  tools: Tool[];
  services?: Services;
  host: HostCallbacks;
  permissions?: PermissionManager;
  policies?: PolicyRule[];
  context?: AgentContextOptions;
  skills?: SkillRegistry;
  memory?: MemoryStore;
  state?: SessionState;
  /** Modellanfragen pro Nutzernachricht (Standard 150) */
  maxTurns?: number;
  /** Werkzeugausgaben werden danach gekürzt (Standard 40 000 Zeichen) */
  maxToolResultChars?: number;
  /** Ab diesem Anteil des Kontextfensters wird komprimiert (Standard 0.8) */
  compactAt?: number;
  isSubagent?: boolean;
  onEvent?: (e: AgentEvent) => void;
}

export class AgentBusyError extends Error {
  constructor() {
    super('Der Agent arbeitet noch. Bitte warten oder abbrechen.');
  }
}

export class Agent {
  readonly state: SessionState;
  readonly permissions: PermissionManager;
  readonly workspace: Workspace;
  private listeners = new Set<(e: AgentEvent) => void>();
  private abortCtl: AbortController | null = null;
  private failures = new Map<string, number>();
  private _running = false;

  constructor(private opts: AgentOptions) {
    this.state = opts.state ?? newSessionState(opts.profile.id, opts.permissions?.mode ?? 'ask');
    this.permissions = opts.permissions ?? new PermissionManager(this.state.mode, opts.policies ?? []);
    this.permissions.mode = this.state.mode;
    this.workspace = opts.workspace ?? new Workspace(opts.fs);
    if (opts.onEvent) this.listeners.add(opts.onEvent);
  }

  get running(): boolean {
    return this._running;
  }

  get profile(): ModelProfile {
    return this.opts.profile;
  }

  on(listener: (e: AgentEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(e: AgentEvent): void {
    for (const l of this.listeners) {
      try {
        l(e);
      } catch {
        /* Listener-Fehler ignorieren */
      }
    }
  }

  /** Modell zur Laufzeit wechseln */
  setModel(model: ModelClient, profile: ModelProfile): void {
    this.opts.model = model;
    this.opts.profile = profile;
    this.state.modelId = profile.id;
  }

  setMode(mode: PermissionMode): void {
    this.permissions.mode = mode;
    this.state.mode = mode;
    this.emit({ type: 'mode', mode });
  }

  updateContext(ctx: Partial<AgentContextOptions>): void {
    this.opts.context = { ...this.opts.context, ...ctx };
  }

  setTools(tools: Tool[]): void {
    this.opts.tools = tools;
  }

  abort(): void {
    this.abortCtl?.abort();
  }

  /** Werkzeuge, die im aktuellen Modus angeboten werden */
  activeTools(): Tool[] {
    const svc = this.opts.services ?? {};
    return this.opts.tools.filter((t) => {
      if (t.isEnabled && !t.isEnabled({ services: svc, profile: this.opts.profile, isSubagent: !!this.opts.isSubagent })) return false;
      if (t.name === 'ExitPlanMode' && this.permissions.mode !== 'plan') return false;
      return this.permissions.toolAvailable(t.kind, t.readOnlyCapable);
    });
  }

  async buildSystemPrompt(tools = this.activeTools()): Promise<string> {
    const ctx = this.opts.context ?? {};
    const [folderInstructions, memory] = await Promise.all([
      loadFolderInstructions(this.opts.fs).catch(() => []),
      this.opts.memory?.list().catch(() => []) ?? Promise.resolve([]),
    ]);
    const names = 'entries' in this.opts.fs && typeof (this.opts.fs as any).entries === 'function'
      ? (this.opts.fs as any).entries().map(([n]: [string]) => n)
      : [this.opts.fs.name];
    return buildSystemPrompt({
      profile: this.opts.profile,
      tools,
      mode: this.permissions.mode,
      isSubagent: !!this.opts.isSubagent,
      workspaceNames: names,
      user: ctx.user,
      company: ctx.company,
      department: ctx.department,
      personal: ctx.personal,
      folderInstructions,
      skills: this.opts.skills?.list() ?? [],
      memory,
      outputStyle: ctx.outputStyle,
      hostContext: ctx.hostContext,
      knowledgeBases: ctx.knowledgeBases,
    });
  }

  /** Nachricht senden und die Agent-Schleife bis zum Ende ausführen. */
  async send(input: string | ContentPart[]): Promise<void> {
    if (this._running) throw new AgentBusyError();
    this._running = true;
    this.abortCtl = new AbortController();
    const signal = this.abortCtl.signal;
    const turn = this.state.turns.length;
    this.workspace.setTurn(turn);
    this.failures.clear();

    const text = typeof input === 'string' ? input : input.map((p) => (p.type === 'text' ? p.text : '')).join(' ');
    const userMsg: ChatMessage = { role: 'user', content: input };
    this.state.turns.push({ turn, index: this.state.messages.length, text: text.slice(0, 200), time: Date.now() });
    if (this.state.title === 'Neue Sitzung' && text.trim()) this.state.title = text.trim().replace(/\s+/g, ' ').slice(0, 60);
    this.pushMessage(userMsg);

    const maxTurns = this.opts.maxTurns ?? 150;
    let reason: 'completed' | 'aborted' | 'max_turns' | 'error' = 'completed';
    try {
      let i = 0;
      for (; i < maxTurns; i++) {
        if (signal.aborted) throw new DOMException('Abgebrochen', 'AbortError');
        this.emit({ type: 'turn_start', turn: i });
        const tools = this.activeTools();
        const system = await this.buildSystemPrompt(tools);
        await this.maybeCompact(system, signal);

        const res = await this.opts.model.chat(
          {
            messages: [{ role: 'system', content: system }, ...this.state.messages],
            tools: tools.map(toToolSpec),
            signal,
            priority: this.opts.isSubagent ? 'background' : 'interactive',
          },
          (e) => {
            if (e.type === 'text') this.emit({ type: 'text', delta: e.delta });
            else if (e.type === 'reasoning') this.emit({ type: 'reasoning', delta: e.delta });
            else if (e.type === 'queued') this.emit({ type: 'queued', position: e.position });
            else if (e.type === 'retry') this.emit({ type: 'retry', attempt: e.attempt, delayMs: e.delayMs, reason: e.reason });
          },
        );
        if (res.usage) {
          const u = this.state.usage;
          u.promptTokens += res.usage.prompt_tokens;
          u.completionTokens += res.usage.completion_tokens;
          u.cachedTokens += res.usage.cached_tokens ?? 0;
          u.requests++;
          this.state.contextTokens = res.usage.prompt_tokens + res.usage.completion_tokens;
          this.emit({ type: 'usage', usage: res.usage, contextTokens: this.state.contextTokens, contextWindow: this.opts.profile.contextWindow, total: { ...u } });
        }

        const msg = res.message;
        const calls = msg.tool_calls ?? [];
        // leere Antwort ohne Werkzeuge: einmal nachhaken, dann beenden
        if (!calls.length && !messageText(msg).trim()) {
          if (res.finishReason === 'length') {
            this.pushMessage({ role: 'assistant', content: '(Antwort wurde wegen der Längenbegrenzung abgeschnitten.)' });
          }
          break;
        }
        this.pushMessage(msg);
        if (!calls.length) break;

        await this.runToolCalls(calls, signal, res.finishReason === 'length');
        if (signal.aborted) throw new DOMException('Abgebrochen', 'AbortError');
      }
      if (i >= maxTurns) {
        reason = 'max_turns';
        this.pushMessage({ role: 'assistant', content: `Ich habe das Limit von ${maxTurns} Arbeitsschritten erreicht und halte an. Schreib „weiter“, wenn ich fortfahren soll.` });
      }
    } catch (e) {
      if (signal.aborted || (e as Error)?.name === 'AbortError') {
        reason = 'aborted';
        this.repairDanglingToolCalls('Vom Nutzer abgebrochen.');
      } else {
        reason = 'error';
        this.repairDanglingToolCalls('Abgebrochen wegen eines Fehlers.');
        this.emit({ type: 'error', message: (e as Error)?.message ?? String(e) });
      }
    } finally {
      this._running = false;
      this.abortCtl = null;
      this.state.updated = Date.now();
      this.emit({ type: 'done', reason });
    }
  }

  private pushMessage(m: ChatMessage): void {
    this.state.messages.push(m);
    this.emit({ type: 'message', message: m, index: this.state.messages.length - 1 });
  }

  /** Nach Abbruch: fehlende Tool-Ergebnisse ergänzen, damit der Verlauf gültig bleibt. */
  private repairDanglingToolCalls(text: string): void {
    const msgs = this.state.messages;
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i]!;
      if (m.role === 'assistant' && m.tool_calls?.length) {
        const answered = new Set(msgs.slice(i + 1).filter((x) => x.role === 'tool').map((x) => x.tool_call_id));
        for (const c of m.tool_calls) if (!answered.has(c.id)) this.pushMessage({ role: 'tool', tool_call_id: c.id, content: text });
        return;
      }
      if (m.role === 'user') return;
    }
  }

  private async maybeCompact(system: string, signal: AbortSignal, force = false, instructions?: string): Promise<void> {
    const profile = this.opts.profile;
    const est = estimateMessages([{ role: 'system', content: system }, ...this.state.messages], profile);
    const current = Math.max(est, this.state.contextTokens);
    const limit = profile.contextWindow * (this.opts.compactAt ?? 0.8) - profile.maxOutputTokens * 0.25;
    if (!force && current < limit) return;
    if (this.state.messages.length < 3 && !force) return;
    this.emit({ type: 'status', text: 'Gesprächsverlauf wird zusammengefasst …' });
    const m = this.opts.smallModel ?? { model: this.opts.model, profile };
    const before = current;
    const compacted = await compactMessages(m.model, system, this.state.messages, { profile: m.profile, signal, instructions });
    this.state.messages = compacted;
    // Nach dem Komprimieren lassen sich frühere Züge nicht mehr per Index zurückspulen
    this.state.turns = this.state.turns.map((t) => ({ ...t, index: -1 }));
    const last = this.state.turns[this.state.turns.length - 1];
    if (last) last.index = compacted.findIndex((x, i) => x.role === 'user' && i >= 2);
    const after = estimateMessages([{ role: 'system', content: system }, ...compacted], profile);
    this.state.contextTokens = after;
    this.emit({ type: 'compaction', beforeTokens: before, afterTokens: after });
  }

  /** Manuelles Komprimieren (/komprimieren) */
  async compact(instructions?: string): Promise<void> {
    if (this._running) throw new AgentBusyError();
    this._running = true;
    this.abortCtl = new AbortController();
    try {
      await this.maybeCompact(await this.buildSystemPrompt(), this.abortCtl.signal, true, instructions);
    } finally {
      this._running = false;
      this.abortCtl = null;
    }
  }

  // ───────────────────────── Werkzeuge ─────────────────────────

  private async runToolCalls(calls: ToolCall[], signal: AbortSignal, truncated: boolean): Promise<void> {
    const results = new Map<string, ToolResult>();
    const tools = new Map(this.activeTools().map((t) => [t.name, t]));
    // Lesende Aufrufe (und Unteragenten) parallel, alles andere der Reihe nach
    const parallelSafe = (c: ToolCall) => {
      const t = tools.get(c.function.name);
      return !!t && (t.kind === 'read' || t.name === 'Task');
    };
    let i = 0;
    while (i < calls.length) {
      if (signal.aborted) break;
      if (parallelSafe(calls[i]!)) {
        const group: ToolCall[] = [];
        while (i < calls.length && parallelSafe(calls[i]!)) group.push(calls[i++]!);
        await Promise.all(group.map(async (c) => results.set(c.id, await this.executeTool(c, tools, signal, truncated))));
      } else {
        const c = calls[i++]!;
        results.set(c.id, await this.executeTool(c, tools, signal, truncated));
      }
    }
    const images: string[] = [];
    for (const c of calls) {
      const r = results.get(c.id);
      if (!r) continue;
      this.pushMessage({ role: 'tool', tool_call_id: c.id, content: r.content });
      if (r.images?.length) images.push(...r.images);
    }
    if (images.length && this.opts.profile.vision) {
      this.pushMessage({ role: 'user', content: [{ type: 'text', text: `${TOOL_IMAGES_PREFIX} (${images.length})` }, ...imagesToParts(images.slice(0, 8))] });
    }
  }

  private makeContext(callId: string, signal: AbortSignal): ToolContext {
    return {
      fs: this.opts.fs,
      workspace: this.workspace,
      services: this.opts.services ?? {},
      profile: this.opts.profile,
      mode: this.permissions.mode,
      signal,
      host: this.opts.host,
      callId,
      emit: (e) => this.emit(e),
      todos: {
        get: () => this.state.todos,
        set: (items) => {
          this.state.todos = items;
          this.emit({ type: 'todos', todos: items });
        },
      },
      setMode: (m) => this.setMode(m),
      spawnSubagent: this.opts.isSubagent ? undefined : (o) => this.spawnSubagent(o, callId, signal),
      isSubagent: !!this.opts.isSubagent,
      skills: this.opts.skills,
      memory: this.opts.memory,
    };
  }

  private async executeTool(call: ToolCall, tools: Map<string, Tool>, signal: AbortSignal, truncated: boolean): Promise<ToolResult> {
    const start = Date.now();
    const name = call.function.name;
    const tool = tools.get(name) ?? this.opts.tools.find((t) => t.name === name);
    let input: Record<string, unknown> = {};
    const parsed = parseToolArguments(call.function.arguments);
    if (parsed.ok) input = parsed.value;

    const view: ToolCallView = {
      id: call.id,
      name,
      label: tool?.label ?? name,
      title: name,
      input,
      kind: tool?.kind ?? 'meta',
    };
    const finish = (r: ToolResult, denied = false): ToolResult => {
      const max = this.opts.maxToolResultChars ?? 40_000;
      if (r.content.length > max) {
        r = { ...r, content: `${r.content.slice(0, max)}\n\n…(Ausgabe nach ${max} Zeichen gekürzt; ${r.content.length - max} Zeichen ausgelassen. Grenze die Abfrage ein, z. B. mit offset/limit oder einem genaueren Muster.)` };
      }
      if (r.isError) {
        const key = `${name}:${call.function.arguments}`;
        const n = (this.failures.get(key) ?? 0) + 1;
        this.failures.set(key, n);
        if (n >= 3) r = { ...r, content: `${r.content}\n\nHinweis: Dieser Aufruf ist ${n}-mal fehlgeschlagen. Wiederhole ihn nicht unverändert, sondern ändere dein Vorgehen oder frage den Nutzer.` };
      }
      const resultView: ToolResultView = { ok: !r.isError, content: r.content, display: r.display, durationMs: Date.now() - start, denied };
      this.emit({ type: 'tool_end', id: call.id, result: resultView });
      return r;
    };

    if (!tool) {
      this.emit({ type: 'tool_start', call: view });
      return finish({ content: `Unbekanntes Werkzeug "${name}". Verfügbar: ${[...tools.keys()].join(', ')}`, isError: true });
    }
    if (!parsed.ok) {
      this.emit({ type: 'tool_start', call: view });
      return finish({
        content: truncated
          ? `Der Werkzeugaufruf wurde abgeschnitten (Antwort zu lang). Teile große Inhalte auf mehrere Aufrufe auf, z. B. Datei in Teilen schreiben.`
          : parsed.error,
        isError: true,
      });
    }
    try {
      view.title = tool.title(input);
    } catch {
      /* Titel optional */
    }
    this.emit({ type: 'tool_start', call: view });

    if (!tools.has(name)) {
      return finish({ content: `Das Werkzeug ${name} ist im Modus "${this.permissions.mode}" nicht verfügbar.`, isError: true }, true);
    }
    const schemaErr = validateAgainstSchema(tool.parameters, input);
    if (schemaErr) return finish({ content: schemaErr, isError: true });

    const ctx = this.makeContext(call.id, signal);
    try {
      const vErr = await tool.validate?.(input, ctx);
      if (vErr) return finish({ content: vErr, isError: true });

      const paths = tool.paths?.(input) ?? [];
      const check = this.permissions.check(name, tool.kind, paths, tool.readOnlyCapable);
      if (check.action === 'deny') return finish({ content: `Nicht erlaubt: ${check.reason}`, isError: true }, true);
      if (check.action === 'ask') {
        const preview = (await tool.preview?.(input, ctx).catch(() => null)) ?? null;
        let decision: PermissionDecision;
        try {
          decision = await this.opts.host.requestPermission({
            callId: call.id,
            toolName: name,
            toolLabel: tool.label,
            kind: tool.kind,
            title: view.title,
            paths,
            preview,
            reason: check.reason,
          });
        } catch {
          decision = { decision: 'deny' };
        }
        if (signal.aborted) throw new DOMException('Abgebrochen', 'AbortError');
        if (decision.decision === 'deny') {
          return finish(
            {
              content: `Der Nutzer hat diese Aktion abgelehnt.${decision.feedback ? ` Begründung/Hinweis des Nutzers: ${decision.feedback}` : ' Führe sie nicht erneut aus, sondern frage nach, wie es weitergehen soll, oder wähle einen anderen Weg.'}`,
              isError: true,
            },
            true,
          );
        }
        if (decision.decision === 'allow_session') this.permissions.grant(name, decision.scope);
      }
      const r = await tool.run(input, ctx);
      return finish(r);
    } catch (e) {
      if (signal.aborted) throw e;
      return finish({ content: `Fehler: ${(e as Error)?.message ?? String(e)}`, isError: true });
    }
  }

  private async spawnSubagent(o: SubagentOptions, parentCallId: string, parentSignal: AbortSignal): Promise<string> {
    const excluded = new Set(['Task', 'ExitPlanMode', 'Ask']);
    const tools = this.opts.tools.filter((t) => !excluded.has(t.name) && (o.type === 'allgemein' || t.kind === 'read' || t.kind === 'meta'));
    const m = this.opts.smallModel ?? { model: this.opts.model, profile: this.opts.profile };
    const host: HostCallbacks = {
      requestPermission: (req) => this.opts.host.requestPermission({ ...req, subagent: o.description }),
      askUser: this.opts.host.askUser,
      approvePlan: this.opts.host.approvePlan,
    };
    const permissions = new PermissionManager(this.permissions.mode === 'plan' ? 'readonly' : o.type === 'recherche' ? 'readonly' : this.permissions.mode);
    // Freigaben/Richtlinien des Hauptagenten gelten weiter
    (permissions as any).matchers = (this.permissions as any).matchers;
    (permissions as any).grants = (this.permissions as any).grants;
    const sub = new Agent({
      ...this.opts,
      model: m.model,
      profile: m.profile,
      tools,
      host,
      permissions,
      workspace: this.workspace,
      state: newSessionState(m.profile.id, permissions.mode),
      isSubagent: true,
      maxTurns: 60,
      onEvent: (event) => this.emit({ type: 'subagent', parentCallId, description: o.description, event }),
    });
    const onAbort = () => sub.abort();
    parentSignal.addEventListener('abort', onAbort, { once: true });
    try {
      await sub.send(o.prompt);
    } finally {
      parentSignal.removeEventListener('abort', onAbort);
    }
    const last = [...sub.state.messages].reverse().find((x) => x.role === 'assistant' && messageText(x).trim() && !x.tool_calls?.length);
    const report = last ? messageText(last) : '(Der Unteragent hat keinen Bericht geliefert.)';
    return report;
  }

  // ───────────────────────── Zurückspulen ─────────────────────────

  /** Stellt Dateien und Gesprächsverlauf vor dem angegebenen Nutzer-Zug wieder her. */
  async rewind(turn: number, opts: { files?: boolean; conversation?: boolean } = {}): Promise<{ restored: string[]; warnings: string[] }> {
    if (this._running) throw new AgentBusyError();
    const t = this.state.turns.find((x) => x.turn === turn);
    if (!t) throw new Error(`Zug ${turn} nicht gefunden`);
    let result = { restored: [] as string[], warnings: [] as string[] };
    if (opts.files !== false) result = await this.workspace.rewind(turn);
    if (opts.conversation !== false) {
      if (t.index < 0) result.warnings.push('Der Gesprächsverlauf wurde zwischenzeitlich zusammengefasst und kann nicht exakt zurückgesetzt werden.');
      else {
        this.state.messages = this.state.messages.slice(0, t.index);
        this.state.turns = this.state.turns.filter((x) => x.turn < turn);
        this.state.todos = [];
        this.emit({ type: 'todos', todos: [] });
      }
    }
    this.workspace.setTurn(this.state.turns.length);
    this.state.updated = Date.now();
    return result;
  }
}
