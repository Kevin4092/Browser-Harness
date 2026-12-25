/**
 * Laufzeit des Agenten im Web Worker: hält Dateisystem, Dienste, Skills, Gedächtnis und
 * die aktuelle Sitzung. Abhängigkeiten werden hineingereicht (testbar ohne Browser).
 */
import {
  Agent,
  AgentBusyError,
  type AgentContextOptions,
  type AgentEvent,
  type CheckpointEntry,
  type CheckpointStore,
  type DocumentService,
  GatewayMemoryStore,
  gatewaySkillSource,
  type HostCallbacks,
  InMemoryMemoryStore,
  JobManager,
  type MemoryStore,
  messageText,
  exportMarkdown,
  expandCommand,
  ExtensionRegistry,
  type ExtensionSource,
  forkState,
  gatewayExtensionSource,
  type ModelChoice,
  parseQuickMemory,
  REVIEW_PROMPT,
  skillInvocationPrompt,
  type ThinkingMode,
  WORKSPACE_SETTINGS_FILE,
  workspaceExtensionSource,
  WorkspaceTrust,
  MemoryTextCache,
  type TextCache,
  newSessionState,
  type PermissionMode,
  type PythonService,
  type Services,
  type SessionState,
  type ShellService,
  SkillRegistry,
  type SkillSource,
  type Tool,
  Workspace,
  workspaceSkillSource,
} from '@bh/agent-core';
import { DEFAULT_IGNORE, extname, type FileStat, type FileSystem, isTempOfficeFile, joinPath, MemoryFs, MountFs } from '@bh/fs';
import { type ContentPart, type GatewayClient, type GatewayConfig, type ModelClient, type ModelProfile, OpenAIClient, ScriptGuard, type PermissionRuleSet, profileFor, type Skill } from '@bh/model-client';
import {
  createDefaultTools,
  createMcpResourceTool,
  createMcpTools,
  expandMcpPrompt,
  listMcpPromptCommands,
  listMcpResources,
  makeExtractor,
  type McpPromptCommand,
  type McpResourceEntry,
  SemanticIndex,
} from '@bh/tools';
import { createDemoFs, DEMO_FOLDER_NAME } from './demo';
import { renderDocument } from './features/render';
import { importSessionRecord, toSessionFile } from './features/session-file';
import { readKnowledgeFile } from './features/knowledge-file';
import { extractUpload, type UploadResult } from './features/upload';
import type { ReadDocument } from '../state/features/knowledge-files';
import { attachmentBlocks } from '../state/features/attachment-format';
import type {
  CommandEntry,
  ExtensionsInfo,
  FileChange,
  Overview,
  FolderKind,
  IndexProgressInfo,
  InitArgs,
  InitResult,
  MountedFolder,
  PreviewData,
  RuntimeSettings,
  SessionMeta,
  SessionSnapshot,
  ToolEntry,
  UploadedFile,
  WorkerEvent,
} from './protocol';
import { browserService } from './browser-service';
import { OfficeLink, type OfficeHost } from './office-link';
import { IdbTextCache } from './stores/text-cache';
import type { KV } from './stores/kv';
import type { SessionStore } from './stores/sessions';
import { IdbVectorStore } from './stores/vector-store';
import { applyToolEvent, pruneTools, type ToolMap } from './tool-entries';

export interface RuntimeDeps {
  gateway: GatewayClient;
  sessions: SessionStore;
  textCacheKV: KV;
  vectorsKV: KV;
  checkpoints(sessionId: string): CheckpointStore & { destroy?(): Promise<void> };
  documents?: DocumentService;
  python?: PythonService & { warmup?(): Promise<void> };
  shell?: ShellService;
  /** Modell-Client erzeugen (Standard: OpenAIClient gegen /v1 des Gateways) */
  modelFactory?(id: string, profile: ModelProfile): ModelClient;
  /** Ordner aus einem Handle (Standard: BrowserFs) */
  fsFromHandle?(handle: FileSystemDirectoryHandle): Promise<FileSystem>;
  host: HostCallbacks;
  /** Office-Editor in der Oberfläche */
  office?: OfficeHost;
  drawSvg?: Services['drawSvg'];
  emit(e: WorkerEvent): void;
  /** Gedächtnis (Standard: Gateway, Rückfall Arbeitsspeicher) */
  memory?: MemoryStore;
}

const UI_HIDDEN = new Set([...DEFAULT_IGNORE].filter((n) => n !== '.papierkorb' && n !== '.harness'));
const TEXT_PREVIEW_MAX = 2 * 1024 * 1024;
/** Größere Office-Dateien zeigt die Vorschau nur als Text */
const LIVE_VIEW_MAX = 30 * 1024 * 1024;
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg']);

function mimeOf(path: string): string {
  const e = extname(path);
  if (e === 'jpg') return 'image/jpeg';
  if (e === 'svg') return 'image/svg+xml';
  return `image/${e || 'png'}`;
}

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function looksBinary(bytes: Uint8Array): boolean {
  return bytes.subarray(0, 8000).includes(0);
}

function decodeText(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^﻿/, '');
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** „gründlich: Frage“ bzw. „weiter“ in einen Aufruf des Werkzeugs Research übersetzen */
export function researchCall(args: string): { name: string; input: Record<string, unknown> } {
  const text = args.trim();
  if (/^(weiter|fortsetzen|resume)$/i.test(text)) return { name: 'Research', input: { resume: true } };
  const m = /^(kurz|normal|gründlich|gruendlich)\s*:\s*([\s\S]+)$/i.exec(text);
  return { name: 'Research', input: m ? { question: m[2]!.trim(), depth: m[1]!.toLowerCase() } : { question: text } };
}

/** Persönliche Befehle, Agenten und Stile aus den Einstellungen */
class PersonalExtensions implements ExtensionSource {
  constructor(private get: () => RuntimeSettings) {}
  async load() {
    const s = this.get();
    return {
      commands: (s.personalCommands ?? []).map((c) => ({ ...c, source: 'personal' as const })),
      agents: (s.personalAgents ?? []).map((a) => ({ ...a, source: 'personal' as const })),
      styles: (s.personalStyles ?? []).map((x) => ({ ...x, source: 'personal' as const })),
    };
  }
}

/** Mutierbare Skill-Quelle für persönliche Skills */
class PersonalSkills implements SkillSource {
  skills: Skill[] = [];
  async list() {
    return this.skills.map(({ name, description }) => ({ name, description, source: 'personal' as const }));
  }
  async load(name: string) {
    return this.skills.find((s) => s.name === name) ?? null;
  }
}

export class AgentRuntime {
  config!: GatewayConfig;
  settings!: RuntimeSettings;
  readonly mount = new MountFs();
  private folders: MountedFolder[] = [];
  private services: Services = {};
  private skills = new SkillRegistry();
  private personal = new PersonalSkills();
  private memory: MemoryStore;
  private tools: Tool[] = [];
  private agent!: Agent;
  private toolMap: ToolMap = {};
  private sessionFolders: SessionSnapshot['folders'] = [];
  private hostAbort: AbortController | null = null;
  private indexing: AbortController | null = null;
  private pdfOk = true;
  private extensions = new ExtensionRegistry();
  private mcpPrompts: McpPromptCommand[] = [];
  private mcpResources: McpResourceEntry[] = [];
  private mcpToolNames = new Map<string, string[]>();
  /** Temporärer Chat: nichts speichern, kein Gedächtnis */
  private temporary = false;
  /** Gilt über Sitzungen hinweg; ein Nein nur bis zum Neuladen der Seite */
  private trust?: WorkspaceTrust;
  office?: OfficeLink;
  private jobs = new JobManager((jobs) => {
    this.emit({ type: 'agent', event: { type: 'jobs', jobs } });
    this.deliverReports();
  });
  /** Zustellungen nacheinander, damit sich Speichern und Laden nicht überholen */
  private delivering: Promise<void> = Promise.resolve();

  constructor(private deps: RuntimeDeps) {
    this.memory = deps.memory ?? new GatewayMemoryStore(deps.gateway);
  }

  // ───────────────────────── Start ─────────────────────────

  async init(args: InitArgs): Promise<InitResult> {
    this.config = args.config;
    this.settings = args.settings;
    const warnings: string[] = [];
    const f = this.config.features;
    if (f.officeEditor && this.deps.office) {
      this.office = new OfficeLink({ gateway: this.deps.gateway, host: this.deps.office, workspace: () => this.agent.workspace, changed: (path) => this.emit({ type: 'office_changed', path }) });
    }
    this.services = {
      liveOffice: this.office,
      officePdf: f.officeEditor ? (bytes, name, signal) => this.officePdf(bytes, name, signal) : undefined,
      drawSvg: this.deps.drawSvg,
      templates: { list: async () => (await this.deps.gateway.officeTemplates()).templates, load: (id) => this.deps.gateway.officeTemplate(id) },
      defaultDesign: () => (this.settings.officeDesign ? { name: this.settings.officeDesign } : undefined),
      browser: f.serverBrowser ? browserService(this.deps.gateway) : undefined,
      research: { background: true, parallel: this.config.research?.parallel ?? 1 },
      documents: this.deps.documents,
      python: this.deps.python,
      shell: this.deps.shell,
      gateway: this.deps.gateway,
      textCache: this.sessionTextCache(new IdbTextCache(this.deps.textCacheKV, { scope: () => this.workspaceKey() })),
      vectors: f.embeddings ? new IdbVectorStore(this.deps.vectorsKV, () => this.workspaceKey()) : undefined,
      embeddingModel: this.config.embeddingModel,
    };
    this.personal.skills = this.settings.personalSkills;
    this.skills = new SkillRegistry([gatewaySkillSource(this.deps.gateway, this.config.skills), workspaceSkillSource(this.mount), this.personal]);
    this.tools = createDefaultTools({
      webSearch: f.webSearch,
      webFetch: f.webFetch,
      knowledge: f.knowledge,
      semanticSearch: f.embeddings,
      memory: true,
      skills: true,
      images: !!(f as { images?: boolean }).images,
      serverBrowser: !!f.serverBrowser,
      deferSpecialists: true,
    });
    if (f.mcp && this.config.mcpServers.length) {
      try {
        const servers = this.config.mcpServers;
        const [mcpTools, prompts, resources] = await Promise.all([
          createMcpTools(this.deps.gateway, servers, { defer: true }),
          listMcpPromptCommands(this.deps.gateway, servers),
          listMcpResources(this.deps.gateway, servers),
        ]);
        this.tools.push(...mcpTools);
        for (const t of mcpTools) {
          const server = servers.find((sv) => t.name.startsWith(`mcp__${sv.name.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40)}__`))?.name ?? '?';
          this.mcpToolNames.set(server, [...(this.mcpToolNames.get(server) ?? []), t.name]);
        }
        this.mcpPrompts = prompts;
        this.mcpResources = resources;
        if (resources.length) this.tools.push(createMcpResourceTool(this.deps.gateway, resources));
      } catch {
        warnings.push('Die Werkzeuge der angebundenen Systeme (MCP) konnten nicht geladen werden.');
      }
    }
    this.extensions = new ExtensionRegistry([gatewayExtensionSource(this.deps.gateway, this.config), workspaceExtensionSource(this.mount), new PersonalExtensions(() => this.settings)]);
    if (args.demo) await this.mountFolder({ id: 'demo', name: DEMO_FOLDER_NAME, kind: 'demo' });
    await Promise.all([this.skills.refresh(), this.extensions.refresh()]);
    this.createAgent();
    await this.agent.reloadWorkspaceSettings().catch(() => undefined);
    return {
      session: this.snapshot(),
      sessions: await this.deps.sessions.list(),
      folders: this.folders,
      skills: this.skills.list(),
      extensions: this.extensionsInfo(),
      warnings,
    };
  }

  /** Im temporären Chat gelesene Dokumente werden nur im Arbeitsspeicher zwischengespeichert */
  private sessionTextCache(kept: TextCache): TextCache {
    let memory = new MemoryTextCache();
    let owner = '';
    const current = () => {
      if (owner !== this.agent.state.id) {
        owner = this.agent.state.id;
        memory = new MemoryTextCache();
      }
      return memory;
    };
    return {
      get: async (key) => (this.temporary && (await current().get(key))) || kept.get(key),
      set: (key, doc) => (this.temporary ? current() : kept).set(key, doc),
    };
  }

  extensionsInfo(): ExtensionsInfo {
    const commands: CommandEntry[] = [
      ...this.extensions.commands.map((c) => ({ name: c.name, description: c.description, argumentHint: c.argumentHint, source: c.source })),
      ...this.mcpPrompts.map((p) => ({ name: p.name, description: p.description, argumentHint: p.argumentHint, source: 'mcp' as const })),
    ];
    return {
      commands,
      agents: this.extensions.agents.map((a) => ({ name: a.name, description: a.description, source: a.source, tools: a.tools, model: a.model })),
      styles: this.extensions.styles.map((x) => ({ name: x.name, description: x.description, source: x.source })),
      resources: this.mcpResources,
    };
  }

  private async refreshExtensions(): Promise<void> {
    await this.extensions.refresh();
    if (this.agent) await this.agent.reloadWorkspaceSettings().catch(() => undefined);
    this.emit({ type: 'extensions', extensions: this.extensionsInfo() });
  }

  private resolveModel = (id: string): ModelChoice | undefined => {
    const entry = this.config.models.find((m) => m.id === id || m.label.toLowerCase() === id.toLowerCase());
    return entry ? this.modelFor(entry.id) : undefined;
  };

  private planModel(): ModelChoice | undefined {
    const id = this.settings.planModelId || this.config.planModel;
    return id && this.config.models.some((m) => m.id === id) ? this.modelFor(id) : undefined;
  }

  private emit(e: WorkerEvent): void {
    this.deps.emit(e);
    if (e.type === 'files_changed') void this.office?.check(e.paths);
  }

  private workspaceKey(): string {
    return this.folders
      .map((f) => f.id)
      .sort()
      .join('+');
  }

  private modelIdOrDefault(id?: string): string {
    const ids = new Set(this.config.models.map((m) => m.id));
    if (id && ids.has(id)) return id;
    if (this.settings.modelId && ids.has(this.settings.modelId)) return this.settings.modelId;
    return this.config.defaultModel;
  }

  private modelFor(id: string): { model: ModelClient; profile: ModelProfile } {
    const entry = this.config.models.find((m) => m.id === id);
    const profile = entry?.profile ? { ...profileFor(id), ...entry.profile, id } : profileFor(id);
    const model = this.deps.modelFactory
      ? this.deps.modelFactory(id, profile)
      : new ScriptGuard(new OpenAIClient({ baseUrl: '/v1', model: id, profile, credentials: 'include', headers: () => this.deps.gateway.authHeaders() }));
    return { model, profile };
  }

  private currentAssistant() {
    const id = this.agent?.state.assistantId;
    return id ? (this.settings.assistants ?? []).find((a) => a.id === id) : undefined;
  }

  private contextOptions(): AgentContextOptions {
    const u = this.config.user;
    const a = this.currentAssistant();
    const kbs = this.settings.knowledgeBases;
    return {
      company: this.config.instructions.company,
      department: this.config.instructions.department,
      personal: this.settings.personalInstructions,
      user: { name: u.name, department: u.department },
      outputStyle: a?.outputStyle || this.settings.outputStyle,
      officeDesign: this.settings.officeDesign || undefined,
      knowledgeBases: kbs,
      assistant: a
        ? {
            name: a.name,
            systemPrompt: a.systemPrompt,
            knowledgeBases: (a.knowledgeBases ?? []).map((id) => ({ id, name: kbs.find((k) => k.id === id)?.name ?? id })),
            tools: a.tools?.length ? a.tools : undefined,
          }
        : undefined,
    };
  }

  private toolsForSession(): Tool[] {
    const tools = this.office ? this.tools.map((t) => this.office!.wrap(t)) : this.tools;
    return this.temporary ? tools.filter((t) => t.name !== 'Memory') : tools;
  }

  private createAgent(state?: SessionState): void {
    const modelId = this.modelIdOrDefault(state?.modelId);
    const st = state ?? newSessionState(modelId, this.settings.defaultMode);
    st.modelId = modelId;
    const workspace = new Workspace(this.mount, this.deps.checkpoints(st.id), { onChange: (paths) => this.emit({ type: 'files_changed', paths }) });
    const { model, profile } = this.modelFor(modelId);
    const small = this.config.smallModel && this.config.smallModel !== modelId ? this.modelFor(this.config.smallModel) : undefined;
    this.agent = new Agent({
      model,
      profile,
      smallModel: small,
      fs: this.mount,
      workspace,
      tools: this.toolsForSession(),
      services: this.services,
      host: this.hostWithAbort(),
      policies: this.config.policies,
      rules: { company: this.config.permissions, user: this.settings.userRules },
      hooks: (this.config.hooks ?? []).map((h) => ({ ...h, source: h.source ?? 'Firma' })),
      planModel: this.planModel(),
      resolveModel: this.resolveModel,
      extensions: this.extensions,
      jobs: this.jobs,
      trust: (this.trust ??= new WorkspaceTrust(this.settings.trustedFolders)),
      thinking: this.settings.thinking ?? 'auto',
      deferMcpAbove: 12,
      context: {},
      skills: this.skills,
      memory: this.memory,
      state: st,
      onEvent: (e) => this.onAgentEvent(e),
    });
    this.agent.updateContext(this.contextOptions());
    this.sessionFolders = this.folders.map(({ id, name, kind }) => ({ id, name, kind }));
  }

  /** Rückfragen werden beim Abbrechen zurückgezogen (die Oberfläche schließt sie). */
  private hostWithAbort(): HostCallbacks {
    const signal = () => this.hostAbort?.signal;
    const h = this.deps.host;
    return {
      requestPermission: (req) => {
        const s = signal();
        if (!s) return h.requestPermission(req);
        return Promise.race([
          h.requestPermission(req, s),
          new Promise<never>((_, reject) => s.addEventListener('abort', () => reject(new DOMException('Abgebrochen', 'AbortError')), { once: true })),
        ]);
      },
      askUser: (questions, sig) => h.askUser(questions, sig),
      approvePlan: (plan, sig) => h.approvePlan(plan, sig),
      ...(h.trustWorkspace ? { trustWorkspace: (req, sig) => h.trustWorkspace!(req, sig) } : {}),
      ...(h.approveResearch ? { approveResearch: (req, sig) => h.approveResearch!(req, sig) } : {}),
    };
  }

  private onAgentEvent(e: AgentEvent): void {
    this.toolMap = applyToolEvent(this.toolMap, e);
    this.emit({ type: 'agent', event: e });
    if (e.type === 'tool_end') {
      const name = this.toolMap[e.id]?.call?.name;
      if (name) void this.deps.gateway.track({ type: 'tool', tool: name.startsWith('mcp__') ? 'mcp' : name, ok: e.result.ok, durationMs: e.result.durationMs });
    }
    if (e.type === 'files_changed') this.emit({ type: 'files_changed', paths: e.paths });
    if (e.type === 'compaction') this.emit({ type: 'session', session: this.snapshot() });
    if (e.type === 'mode') void this.save();
    if (e.type === 'rules_changed' && e.scope === 'user') this.settings.userRules = this.agent.permissions.getRules('user');
  }

  snapshot(): SessionSnapshot {
    return {
      state: this.agent.state,
      tools: this.toolMap,
      folders: this.sessionFolders,
      contextWindow: this.agent.profile.contextWindow,
      running: this.agent.running,
      temporary: this.temporary || undefined,
    };
  }

  private async save(): Promise<void> {
    if (!this.agent.state.messages.length || this.temporary) return;
    try {
      const sessions = await this.deps.sessions.save({ state: this.agent.state, tools: this.toolMap, folders: this.sessionFolders });
      this.emit({ type: 'sessions', sessions });
    } catch (e) {
      this.emit({ type: 'warning', message: `Die Sitzung konnte nicht gespeichert werden: ${(e as Error).message}` });
    }
  }

  private ensureIdle(): void {
    if (this.agent?.running) throw new AgentBusyError();
  }

  /** Hintergrundaufgaben arbeiten mit den Pfaden der eingebundenen Ordner; ein Wechsel schickte ihr Ergebnis in den falschen */
  private ensureNoJobs(): void {
    const job = this.jobs.list().find((j) => j.status === 'running');
    if (job) throw new Error(`Im Hintergrund läuft noch „${job.title.slice(0, 80)}“. Warte, bis die Aufgabe fertig ist, oder beende sie; danach kannst du die Ordner ändern.`);
  }

  // ───────────────────────── Einstellungen ─────────────────────────

  async configure(s: Partial<RuntimeSettings>): Promise<{ skills: import('@bh/model-client').SkillInfo[] }> {
    const prevModel = this.settings.modelId;
    this.settings = { ...this.settings, ...s };
    if (s.personalSkills) {
      this.personal.skills = s.personalSkills;
      await this.skills.refresh();
      this.emit({ type: 'skills', skills: this.skills.list() });
    }
    if (s.personalCommands || s.personalAgents || s.personalStyles) await this.refreshExtensions();
    if (s.userRules) this.agent.setRules('user', s.userRules);
    if (s.thinking) this.agent.setThinking(s.thinking);
    if (s.planModelId !== undefined) this.agent.setPlanModel(this.planModel());
    if (s.assistants) this.agent.updateContext(this.contextOptions());
    this.agent.updateContext(this.contextOptions());
    if (s.modelId !== undefined && s.modelId !== prevModel && !this.agent.running) this.setModel(s.modelId);
    return { skills: this.skills.list() };
  }

  setMode(mode: PermissionMode): void {
    this.agent.setMode(mode);
  }

  setModel(modelId: string): void {
    const id = this.modelIdOrDefault(modelId);
    const { model, profile } = this.modelFor(id);
    this.agent.setModel(model, profile);
    this.settings.modelId = id;
    this.emit({ type: 'session', session: this.snapshot() });
  }

  // ───────────────────────── Ordner ─────────────────────────

  async mountFolder(arg: { id: string; name: string; kind: FolderKind; handle?: FileSystemDirectoryHandle; files?: UploadedFile[] }): Promise<MountedFolder[]> {
    this.ensureIdle();
    if (this.folders.some((f) => f.id === arg.id)) return this.folders;
    this.ensureNoJobs();
    // Mit der Zahl der Ordner ändern sich die Pfade
    await this.office?.closeAll();
    let fs: FileSystem;
    if (arg.kind === 'native') {
      if (!arg.handle) throw new Error('Ordner-Handle fehlt.');
      if (this.deps.fsFromHandle) fs = await this.deps.fsFromHandle(arg.handle);
      else {
        const { BrowserFs } = await import('@bh/fs/browser');
        if (!(await BrowserFs.ensurePermission(arg.handle, 'readwrite', false))) {
          throw new Error(`Für „${arg.name}“ fehlt die Berechtigung. Bitte den Zugriff erneut erlauben.`);
        }
        fs = new BrowserFs(arg.handle);
      }
    } else if (arg.kind === 'upload') {
      const files: Record<string, Uint8Array> = {};
      for (const f of arg.files ?? []) files[f.path] = new Uint8Array(f.data);
      fs = new MemoryFs(arg.name, files);
    } else {
      fs = await createDemoFs(this.deps.documents);
    }
    const name = this.mount.mount(fs, arg.name);
    this.folders = [...this.folders, { id: arg.id, name, kind: arg.kind, readOnly: false }];
    this.afterMountChange();
    return this.folders;
  }

  async unmountFolder(id: string): Promise<MountedFolder[]> {
    this.ensureIdle();
    const f = this.folders.find((x) => x.id === id);
    if (!f) return this.folders;
    this.ensureNoJobs();
    await this.office?.closeAll();
    this.mount.unmount(f.name);
    this.folders = this.folders.filter((x) => x.id !== id);
    this.afterMountChange();
    return this.folders;
  }

  private afterMountChange(): void {
    this.sessionFolders = this.folders.map(({ id, name, kind }) => ({ id, name, kind }));
    this.emit({ type: 'folders', folders: this.folders });
    void this.skills.refresh().then((skills) => this.emit({ type: 'skills', skills }));
    void this.refreshExtensions();
  }

  async listDir(path: string): Promise<FileStat[]> {
    if (!this.folders.length) return [];
    const all = await this.mount.list(path);
    return all.filter((f) => !UI_HIDDEN.has(f.name) && !isTempOfficeFile(f.name));
  }

  async listFiles(limit = 20_000): Promise<{ paths: string[]; truncated: boolean }> {
    if (!this.folders.length) return { paths: [], truncated: false };
    const paths: string[] = [];
    for await (const f of this.mount.walk('', { limit: limit + 1 })) {
      if (isTempOfficeFile(f.name)) continue;
      paths.push(f.path);
    }
    return { paths: paths.slice(0, limit), truncated: paths.length > limit };
  }

  // ───────────────────────── Gespräch ─────────────────────────

  async send(input: string | ContentPart[], opts: import('@bh/agent-core').SendOptions = {}): Promise<void> {
    this.ensureIdle();
    // Wartet der Ordner noch auf die Freigabe, bleibt die Sitzung trotzdem seinem Projekt zugeordnet
    if (this.folders.length) this.sessionFolders = this.folders.map(({ id, name, kind }) => ({ id, name, kind }));
    this.hostAbort = new AbortController();
    void this.deps.gateway.track({ type: 'message' });
    // Geplante Aufgabe mit /recherche: derselbe Weg wie beim Tippen, ohne Umweg über das Modell
    const planned = !opts.toolCall && typeof input === 'string' ? /^\/(?:recherche|research)\s+(\S[\s\S]*)$/.exec(input.trim())?.[1] : undefined;
    if (planned) opts = { ...opts, toolCall: researchCall(planned) };
    try {
      await this.agent.send(input, opts);
    } finally {
      this.hostAbort = null;
      await this.save();
      this.emit({ type: 'session', session: this.snapshot() });
    }
  }

  // ───────────── Versionen, Assistent, temporärer Chat ─────────────

  private async runVersioned(fn: () => Promise<void>): Promise<void> {
    this.ensureIdle();
    this.hostAbort = new AbortController();
    try {
      await fn();
    } finally {
      this.hostAbort = null;
      const ids = new Set<string>();
      for (const m of this.agent.state.messages) for (const c of m.tool_calls ?? []) ids.add(c.id);
      for (const list of Object.values(this.agent.state.versions ?? {})) for (const v of list) for (const m of v.messages) for (const c of m.tool_calls ?? []) ids.add(c.id);
      this.toolMap = pruneTools(this.toolMap, ids);
      await this.save();
      this.emit({ type: 'session', session: this.snapshot() });
    }
  }

  regenerate(turn: number | undefined, revertFiles: boolean): Promise<void> {
    return this.runVersioned(async () => {
      if (revertFiles) this.emitRestored(await this.agent.workspace.changesSince(turn ?? this.agent.state.turns.at(-1)?.turn ?? 0));
      await this.agent.regenerate(turn, { revertFiles });
    });
  }

  editAndResend(turn: number, text: string, revertFiles: boolean): Promise<void> {
    return this.runVersioned(async () => {
      // Anhang-Blöcke der alten Fassung wandern mit; angezeigt wird nur der getippte Text
      const t = this.agent.state.turns.find((x) => x.turn === turn);
      const old = t && t.index >= 0 ? this.agent.state.messages[t.index] : undefined;
      // aus einer importierten Nachricht wandert nichts unsichtbar mit
      const blocks = old && !old.imported ? attachmentBlocks(messageText(old)) : [];
      if (revertFiles) this.emitRestored(await this.agent.workspace.changesSince(turn));
      if (blocks.length) await this.agent.editAndResend(turn, `${text}\n\n${blocks.join('\n\n')}`, { revertFiles, display: text, hookPrompt: text });
      else await this.agent.editAndResend(turn, text, { revertFiles });
    });
  }

  private emitRestored(entries: CheckpointEntry[]): void {
    const paths = [...new Set(entries.flatMap((e) => (e.kind === 'content' ? [e.path] : [e.from, e.to])))];
    if (paths.length) queueMicrotask(() => this.emit({ type: 'files_changed', paths }));
  }

  switchVersion(turn: number, n: number): SessionSnapshot {
    this.agent.switchVersion(turn, n);
    void this.save();
    const s = this.snapshot();
    this.emit({ type: 'session', session: s });
    return s;
  }

  setAssistant(id: string | null): SessionSnapshot {
    this.agent.state.assistantId = id ?? undefined;
    this.agent.updateContext(this.contextOptions());
    void this.save();
    const s = this.snapshot();
    this.emit({ type: 'session', session: s });
    return s;
  }

  /** Temporär umschalten: nur für eine noch leere Sitzung sinnvoll; eine laufende wird beim Einschalten gelöscht */
  async setTemporary(on: boolean): Promise<SessionSnapshot> {
    this.ensureIdle();
    if (on && this.agent.state.messages.length) {
      const list = await this.deps.sessions.delete(this.agent.state.id);
      this.emit({ type: 'sessions', sessions: list });
    }
    this.temporary = on;
    this.agent.setTools(this.toolsForSession());
    if (!on) await this.save();
    const s = this.snapshot();
    this.emit({ type: 'session', session: s });
    return s;
  }

  updateSessionMeta(id: string, patch: { pinned?: boolean; archived?: boolean; folderId?: string | null }) {
    return this.deps.sessions.updateMeta(id, patch).then((list) => {
      this.emit({ type: 'sessions', sessions: list });
      return list;
    });
  }

  listSessionFolders() {
    return this.deps.sessions.folders();
  }

  saveSessionFolder(f: { id?: string; name: string }) {
    return this.deps.sessions.saveFolder(f);
  }

  async deleteSessionFolder(id: string) {
    const r = await this.deps.sessions.deleteFolder(id);
    this.emit({ type: 'sessions', sessions: r.sessions });
    return r;
  }

  searchSessions(query: string) {
    return this.deps.sessions.search(query);
  }

  steer(input: string | ContentPart[], display?: string): boolean {
    return this.agent.steer(input, display);
  }

  setThinking(mode: ThinkingMode): void {
    this.settings.thinking = mode;
    this.agent.setThinking(mode);
  }

  /** Eigener Befehl, MCP-Prompt oder Skill */
  async runCommand(name: string, args: string): Promise<void> {
    const display = `/${name}${args ? ` ${args}` : ''}`;
    const def = this.extensions.command(name);
    if (def) {
      const text = expandCommand(def, args);
      await this.send(text, { display, allowTools: def.allowedTools, fromWorkspace: def.source === 'workspace', model: def.model ? this.resolveModel(def.model) : undefined });
      return;
    }
    const mcp = this.mcpPrompts.find((p) => p.name.toLowerCase() === name.toLowerCase());
    if (mcp) {
      const text = await expandMcpPrompt(this.deps.gateway, mcp, args);
      await this.send(text || display, { display });
      return;
    }
    if (this.skills.list().some((sk) => sk.name === name)) {
      await this.send(skillInvocationPrompt(name, args), { display });
      return;
    }
    throw new Error(`Den Befehl „/${name}“ gibt es nicht.`);
  }

  contextBreakdown() {
    return this.agent.contextBreakdown();
  }

  async exportMarkdown(id?: string): Promise<string> {
    if (!id || id === this.agent.state.id) return exportMarkdown(this.agent.state);
    const rec = await this.deps.sessions.get(id);
    if (!rec) throw new Error('Diese Sitzung gibt es nicht mehr.');
    return exportMarkdown(rec.state);
  }

  /** Neue Sitzung ab einem Zug abzweigen (ohne Zug: das ganze Gespräch) */
  async fork(turn?: number): Promise<SessionSnapshot> {
    this.ensureIdle();
    const state = forkState(this.agent.state, turn);
    const ids = new Set(state.messages.flatMap((m) => m.tool_calls?.map((c) => c.id) ?? []));
    const tools = pruneTools(this.toolMap, ids);
    if (state.messages.length) {
      const sessions = await this.deps.sessions.save({ state, tools, folders: this.sessionFolders });
      this.emit({ type: 'sessions', sessions });
    }
    this.toolMap = tools;
    const folders = this.sessionFolders;
    this.createAgent(state);
    this.sessionFolders = folders;
    const snap = this.snapshot();
    this.emit({ type: 'session', session: snap });
    return snap;
  }

  async review(): Promise<void> {
    const changes = await this.sessionChanges();
    if (!changes.length) throw new Error('In dieser Sitzung wurde noch nichts geändert.');
    await this.send(REVIEW_PROMPT(changes.map((c) => (c.change === 'moved' ? `${c.path} → ${c.to}` : c.path))), { display: '/prüfen' });
  }

  async quickMemory(text: string): Promise<{ name: string; description: string } | null> {
    const m = parseQuickMemory(text);
    if (!m) return null;
    await this.memory.save(m);
    return { name: m.name, description: m.description };
  }

  private rulesFile(): string | null {
    if (!this.folders.length) return null;
    return this.mount.size > 1 ? joinPath(this.folders[0]!.name, WORKSPACE_SETTINGS_FILE) : WORKSPACE_SETTINGS_FILE;
  }

  async overview(): Promise<Overview> {
    const ws = await this.agent.reloadWorkspaceSettings().catch(() => ({}) as Awaited<ReturnType<Agent['reloadWorkspaceSettings']>>);
    const p = this.agent.permissions;
    const deferred = new Set(this.agent.deferredTools().map((t) => t.name));
    return {
      hooks: [
        ...(this.config.hooks ?? []).map((h) => ({ ...h, source: h.source ?? 'Firma' })),
        ...(ws.hooks ?? []).map((h) => ({ ...h, source: h.source ?? WORKSPACE_SETTINGS_FILE })),
      ],
      rules: { company: p.getRules('company'), user: p.getRules('user'), workspace: p.getRules('workspace'), session: p.getRules('session') },
      workspaceRulesFile: this.rulesFile(),
      untrustedFolders: this.agent.untrustedFolders(),
      mcp: this.config.mcpServers.map((sv) => ({
        name: sv.name,
        description: sv.description,
        tools: (this.mcpToolNames.get(sv.name) ?? []).map((n) => {
          const t = this.tools.find((x) => x.name === n)!;
          return { name: n, description: t.description, deferred: deferred.has(n) };
        }),
        resources: this.mcpResources.filter((r) => r.server === sv.name).map((r) => ({ uri: r.uri, name: r.name })),
        prompts: this.mcpPrompts.filter((x) => x.server === sv.name).map((x) => ({ name: x.name, description: x.description })),
      })),
      jobs: this.jobs.list(),
      activeTools: this.agent.activeTools().length,
      deferredTools: deferred.size,
    };
  }

  /** Nutzer- oder Ordnerregel hinzufügen/entfernen */
  async editRule(scope: 'user' | 'workspace', kind: 'allow' | 'ask' | 'deny', rule: string, remove = false): Promise<Overview> {
    const r = rule.trim();
    if (!r) throw new Error('Bitte eine Regel angeben, z. B. Write(Berichte/**).');
    if (scope === 'user') {
      const cur: PermissionRuleSet = { ...this.agent.permissions.getRules('user') };
      cur[kind] = remove ? (cur[kind] ?? []).filter((x) => x !== r) : [...new Set([...(cur[kind] ?? []), r])];
      this.settings.userRules = cur;
      this.agent.setRules('user', cur);
    } else {
      const file = this.rulesFile();
      if (!file) throw new Error('Für Ordnerregeln muss ein Ordner freigegeben sein.');
      await this.agent.changeWorkspaceSettings(async () => {
        let data: any = {};
        const text = await this.mount.readText(file).catch(() => null);
        if (text) {
          try {
            data = JSON.parse(text);
          } catch {
            throw new Error(`${file} enthält kein gültiges JSON und wird nicht überschrieben.`);
          }
        }
        data.permissions ??= {};
        const list: string[] = data.permissions[kind] ?? [];
        data.permissions[kind] = remove ? list.filter((x) => x !== r) : [...new Set([...list, r])];
        await this.mount.writeFile(file, JSON.stringify(data, null, 2) + '\n');
      });
      this.emit({ type: 'files_changed', paths: [file] });
    }
    return this.overview();
  }

  jobStop(id: string): boolean {
    return this.jobs.stop(id);
  }

  jobFinish(id: string): boolean {
    return this.jobs.finish(id);
  }

  /** /recherche: startet das Werkzeug direkt, ohne dafür das Modell zu befragen */
  async research(args: string): Promise<void> {
    const display = `/recherche ${args}`;
    const call = researchCall(args);
    await this.send((call.input.question as string | undefined) ?? 'Setze die angefangene Recherche fort.', { display, toolCall: call });
  }

  /** Ergebnisse fertiger Aufgaben in die Sitzung stellen, die sie gestartet hat */
  private deliverReports(): void {
    for (const r of this.jobs.takeReports()) {
      this.delivering = this.delivering.then(() => this.deliver(r.owner, r.markdown)).catch((e) => this.emit({ type: 'warning', message: `Das Ergebnis der Recherche konnte nicht angezeigt werden: ${(e as Error).message}` }));
    }
  }

  private async deliver(sessionId: string | undefined, markdown: string): Promise<void> {
    if (!this.agent || !sessionId) return;
    if (this.agent.state.id === sessionId) {
      const running = this.agent.running;
      this.agent.deliver(markdown);
      // Läuft gerade ein Zug, speichert er am Ende selbst
      if (!running) await this.save();
      return;
    }
    const rec = await this.deps.sessions.get(sessionId);
    if (!rec) return;
    rec.state.messages.push({ role: 'assistant', content: markdown });
    rec.state.updated = Date.now();
    this.emit({ type: 'sessions', sessions: await this.deps.sessions.save(rec) });
    this.emit({ type: 'warning', message: `Die Recherche in „${rec.state.title}“ ist fertig.` });
  }

  async readMcpResource(server: string, uri: string): Promise<string> {
    const r = await this.deps.gateway.mcpReadResource(server, uri);
    return r.contents.map((c) => c.text ?? (c.blob ? `(Binärinhalt, ${c.mimeType ?? 'unbekannt'})` : '')).join('\n');
  }

  abort(): void {
    this.agent.abort();
    this.hostAbort?.abort();
    this.indexing?.abort();
  }

  /** Von einem temporären Chat bleiben auch keine Sicherungskopien geänderter Dateien zurück */
  private async leaveTemporary(): Promise<void> {
    if (this.temporary && this.agent) await this.deps.checkpoints(this.agent.state.id).destroy?.().catch(() => undefined);
  }

  async newSession(mode?: PermissionMode, temporary = false, assistantId?: string): Promise<SessionSnapshot> {
    this.ensureIdle();
    await this.leaveTemporary();
    this.toolMap = {};
    this.temporary = temporary;
    const st = newSessionState(this.modelIdOrDefault(), mode ?? this.settings.defaultMode);
    if (assistantId) st.assistantId = assistantId;
    this.createAgent(st);
    const snap = this.snapshot();
    this.emit({ type: 'session', session: snap });
    return snap;
  }

  async loadSession(id: string): Promise<SessionSnapshot> {
    this.ensureIdle();
    const rec = await this.deps.sessions.get(id);
    if (!rec) throw new Error('Diese Sitzung gibt es nicht mehr.');
    await this.leaveTemporary();
    this.temporary = false;
    this.toolMap = rec.tools ?? {};
    this.createAgent(rec.state);
    this.sessionFolders = rec.folders ?? [];
    const snap = this.snapshot();
    this.emit({ type: 'session', session: snap });
    return snap;
  }

  async deleteSession(id: string): Promise<SessionMeta[]> {
    if (id === this.agent.state.id) {
      this.ensureIdle();
      await this.newSession();
    }
    const list = await this.deps.sessions.delete(id);
    await this.deps.checkpoints(id).destroy?.().catch(() => undefined);
    this.emit({ type: 'sessions', sessions: list });
    return list;
  }

  async pruneSessions(days: number): Promise<{ deleted: number; sessions: SessionMeta[] }> {
    const { deleted, sessions } = await this.deps.sessions.pruneOlderThan(days, this.agent.state.id);
    for (const id of deleted) await this.deps.checkpoints(id).destroy?.().catch(() => undefined);
    if (deleted.length) this.emit({ type: 'sessions', sessions });
    return { deleted: deleted.length, sessions };
  }

  async renameSession(id: string, title: string): Promise<SessionMeta[]> {
    const t = title.trim().slice(0, 120) || 'Ohne Titel';
    if (id === this.agent.state.id) this.agent.state.title = t;
    const list = await this.deps.sessions.rename(id, t);
    this.emit({ type: 'sessions', sessions: list });
    if (id === this.agent.state.id) this.emit({ type: 'session', session: this.snapshot() });
    return list;
  }

  listSessions(): Promise<SessionMeta[]> {
    return this.deps.sessions.list();
  }

  // ───────────────────────── Zurückspulen ─────────────────────────

  async rewindPreview(turn: number): Promise<{ paths: string[]; conversationExact: boolean }> {
    const entries = await this.agent.workspace.changesSince(turn);
    const paths = new Set<string>();
    for (const e of entries) {
      if (e.kind === 'content') paths.add(e.path);
      else {
        paths.add(e.from);
        if (!e.to.startsWith(this.agent.workspace.trashDir) && !e.to.includes(`/${this.agent.workspace.trashDir}/`)) paths.add(e.to);
      }
    }
    const t = this.agent.state.turns.find((x) => x.turn === turn);
    return { paths: [...paths].sort(), conversationExact: !!t && t.index >= 0 };
  }

  async rewind(turn: number, files: boolean, conversation: boolean): Promise<{ restored: string[]; warnings: string[]; session: SessionSnapshot }> {
    this.ensureIdle();
    const r = await this.agent.rewind(turn, { files, conversation });
    if (conversation) {
      const ids: string[] = [];
      for (const m of this.agent.state.messages) for (const c of m.tool_calls ?? []) ids.push(c.id);
      this.toolMap = pruneTools(this.toolMap, ids);
    }
    if (this.agent.state.messages.length) await this.save();
    else {
      const list = await this.deps.sessions.delete(this.agent.state.id);
      this.emit({ type: 'sessions', sessions: list });
    }
    const session = this.snapshot();
    this.emit({ type: 'session', session });
    if (r.restored.length) this.emit({ type: 'files_changed', paths: r.restored });
    return { ...r, session };
  }

  async compact(instructions?: string): Promise<SessionSnapshot> {
    this.ensureIdle();
    if (this.agent.state.messages.length < 2) throw new Error('Es gibt noch nichts zusammenzufassen.');
    await this.agent.compact(instructions);
    await this.save();
    const s = this.snapshot();
    this.emit({ type: 'session', session: s });
    return s;
  }

  /** Änderungen dieser Sitzung: Ursprungszustand (aus den Sicherungen) gegen den aktuellen Stand */
  async sessionChanges(full = true): Promise<FileChange[]> {
    const ws = this.agent.workspace;
    const entries = (await ws.changesSince(0)).sort((a, b) => a.time - b.time);
    const first = new Map<string, Extract<CheckpointEntry, { kind: 'content' }>>();
    const out: FileChange[] = [];
    const trash = ws.trashDir;
    const isTrash = (p: string) => p === trash || p.startsWith(`${trash}/`) || p.includes(`/${trash}/`);
    const officeExt = new Set(['docx', 'docm', 'xlsx', 'xlsm', 'pptx', 'pptm']);
    const docs = this.deps.documents;
    for (const e of entries) {
      if (e.kind === 'content') {
        if (!first.has(e.path)) first.set(e.path, e);
      } else if (isTrash(e.to)) {
        out.push({ path: e.from, change: 'deleted', to: e.to });
      } else {
        out.push({ path: e.from, change: 'moved', to: e.to });
      }
    }
    for (const [path, e] of first) {
      try {
        const st = await this.mount.stat(path).catch(() => null);
        const cur = st?.kind === 'file' ? await this.mount.readFile(path) : null;
        let orig: Uint8Array | null = null;
        if (e.existed) {
          if (!e.backedUp) {
            out.push({ path, change: cur ? 'modified' : 'deleted', noBackup: true, binary: true });
            continue;
          }
          orig = await ws.store.get(e.id);
        }
        if (!orig && !cur) continue;
        if (orig && cur && sameBytes(orig, cur)) continue;
        const change: FileChange['change'] = !orig ? 'created' : !cur ? 'deleted' : 'modified';
        const binary = [orig, cur].some((b) => b && (looksBinary(b) || b.length > TEXT_PREVIEW_MAX));
        if (binary && full && docs && officeExt.has(extname(path).toLowerCase()) && (!orig || orig.length <= LIVE_VIEW_MAX) && (!cur || cur.length <= LIVE_VIEW_MAX)) {
          try {
            const before = orig ? (await docs.extract(orig, path, { maxChars: 150_000 })).text : undefined;
            const after = cur ? (await docs.extract(cur, path, { maxChars: 150_000 })).text : undefined;
            if (orig && cur && before === after) {
              out.push({ path, change, binary: true, formatOnly: true });
            } else {
              out.push({ path, change, binary: false, before, after });
            }
            continue;
          } catch {
            /* fällt auf binäre Anzeige zurück */
          }
        }
        out.push({
          path,
          change,
          binary,
          before: !binary && orig ? decodeText(orig) : undefined,
          after: !binary && cur ? decodeText(cur) : undefined,
        });
      } catch (err) {
        out.push({ path, change: 'modified', binary: true, noBackup: true });
        void err;
      }
    }
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }

  // ───────────────────────── Dateien ansehen ─────────────────────────

  /** Fassung vor dem letzten Zug, der diese Datei geändert hat; null bei neuen oder unveränderten Dateien */
  private async previousVersion(path: string): Promise<Uint8Array | null> {
    const ws = this.agent.workspace;
    const last = (await ws.changesSince(0)).filter((e) => e.kind === 'content' && e.path === path).sort((a, b) => b.turn - a.turn || a.time - b.time)[0];
    return last?.kind === 'content' && last.existed && last.backedUp ? ws.store.get(last.id) : null;
  }

  async preview(path: string): Promise<PreviewData> {
    const st = await this.mount.stat(path).catch(() => null);
    if (!st || st.kind !== 'file') return { kind: 'missing', path };
    const size = st.size;
    const ext = extname(path);
    const docs = this.deps.documents;
    if (IMAGE_EXT.has(ext)) {
      if (size > 25 * 1024 * 1024) return { kind: 'binary', path, size, message: 'Das Bild ist zu groß für die Vorschau.' };
      const bytes = await this.mount.readFile(path);
      return { kind: 'image', path, size, dataUrl: `data:${mimeOf(path)};base64,${toBase64(bytes)}` };
    }
    const bytes = await this.mount.readFile(path);
    const kind = docs ? docs.detect(path, bytes.subarray(0, 4096)) : looksBinary(bytes) ? 'binary' : 'text';
    if (kind === 'text') {
      const truncated = bytes.length > TEXT_PREVIEW_MAX;
      const text = decodeText(truncated ? bytes.subarray(0, TEXT_PREVIEW_MAX) : bytes);
      if (ext === 'md' || ext === 'markdown') return { kind: 'markdown', path, size, text };
      if (ext === 'html' || ext === 'htm') return { kind: 'html', path, size, html: text };
      return { kind: 'text', path, size, text, language: ext, truncated };
    }
    if (!docs) return { kind: 'binary', path, size, message: 'Für diese Datei gibt es keine Vorschau.' };
    if (kind === 'pdf') {
      const doc = await docs.extract(bytes, path, { pages: [1, 5], maxChars: 200_000 });
      const pageCount = doc.pageCount ?? doc.pages?.length ?? 1;
      let pages: { page: number; dataUrl: string }[] = [];
      if (this.pdfOk && docs.renderPdfPages) {
        try {
          pages = await docs.renderPdfPages(bytes, Array.from({ length: Math.min(5, pageCount) }, (_, i) => i + 1), 1.4);
        } catch {
          this.pdfOk = false;
        }
      }
      return { kind: 'pdf', path, size, pages, pageCount, text: doc.text };
    }
    if (kind === 'image') {
      return { kind: 'image', path, size, dataUrl: `data:${mimeOf(path)};base64,${toBase64(bytes)}` };
    }
    if (kind === 'binary') return { kind: 'binary', path, size, message: 'Diese Datei ist kein Text und kein bekanntes Dokument.' };
    if (docs.viewOffice && (ext === 'docx' || ext === 'docm' || ext === 'xlsx' || ext === 'xlsm' || ext === 'pptx' || ext === 'pptm') && size <= LIVE_VIEW_MAX) {
      try {
        const type = ext.replace(/m$/, 'x') as 'docx' | 'xlsx' | 'pptx';
        const view = await docs.viewOffice(bytes, type, (await this.previousVersion(path)) ?? undefined);
        return { kind: 'office', path, size, view, ...(type === 'docx' ? { data: new Uint8Array(bytes).buffer } : {}) };
      } catch (e) {
        console.warn('Live-Ansicht nicht möglich, zeige den Text:', e);
      }
    }
    const doc = await docs.extract(bytes, path, { maxChars: 300_000 });
    return { kind: 'document', path, size, format: kind, markdown: doc.text, sheets: doc.sheets, warnings: doc.warnings };
  }

  /** Weitere Seiten eines PDFs für die Vorschau rendern (höchstens 10 pro Aufruf) */
  async previewPdfPages(path: string, from: number, to: number): Promise<{ page: number; dataUrl: string }[]> {
    const docs = this.deps.documents;
    if (!this.pdfOk || !docs?.renderPdfPages) return [];
    const st = await this.mount.stat(path).catch(() => null);
    if (!st || st.kind !== 'file') return [];
    const start = Math.max(1, Math.floor(from));
    const end = Math.max(start, Math.min(start + 9, Math.floor(to)));
    const bytes = await this.mount.readFile(path);
    try {
      return await docs.renderPdfPages(
        bytes,
        Array.from({ length: end - start + 1 }, (_, i) => start + i),
        1.4,
      );
    } catch {
      this.pdfOk = false;
      return [];
    }
  }

  async extractText(path: string): Promise<{ text: string; kind: string }> {
    const bytes = await this.mount.readFile(path);
    const docs = this.deps.documents;
    const kind = docs ? docs.detect(path, bytes.subarray(0, 4096)) : looksBinary(bytes) ? 'binary' : 'text';
    if (kind === 'text') return { text: decodeText(bytes), kind };
    if (kind === 'image') {
      if (!this.config.features.ocr) throw new Error('Für Bilder ist auf diesem Server keine Texterkennung eingerichtet.');
      const r = await this.deps.gateway.ocr(toBase64(bytes), mimeOf(path));
      return { text: r.text, kind };
    }
    if (!docs || kind === 'binary') throw new Error('Aus dieser Datei lässt sich kein Text gewinnen.');
    const doc = await docs.extract(bytes, path, { maxChars: 400_000 });
    if (doc.needsOcr && !doc.text.trim()) throw new Error('Das Dokument enthält keinen Text (vermutlich ein Scan).');
    return { text: doc.text, kind };
  }

  async readFile(path: string): Promise<Uint8Array> {
    return this.mount.readFile(path);
  }

  /** Datei im Arbeitsordner sichern; bei Namenskonflikt wird (2), (3) … angehängt */
  async saveFile(name: string, bytes: Uint8Array): Promise<string> {
    const clean = name.replace(/[/\\]+/g, '_').replace(/^\.+/, '').trim() || 'download';
    const dot = clean.lastIndexOf('.');
    const stem = dot > 0 ? clean.slice(0, dot) : clean;
    const ext = dot > 0 ? clean.slice(dot) : '';
    let target = clean;
    for (let n = 2; n < 100 && (await this.mount.stat(target)); n++) target = `${stem} (${n})${ext}`;
    await this.mount.writeFile(target, bytes);
    return target;
  }

  /** Office-Datei als PDF zum Herunterladen; im Ordner ändert sich nichts */
  async exportPdf(path: string): Promise<Uint8Array> {
    return this.officePdf(await this.mount.readFile(path), path.split('/').pop()!);
  }

  /** Der Editor wandelt von Excel-Dateien nur das aktive Blatt um, deshalb Blatt für Blatt */
  private async officePdf(bytes: Uint8Array, name: string, signal?: AbortSignal): Promise<Uint8Array> {
    const { documents, gateway } = this.deps;
    const copies = (/\.xlsx$/i.test(name) && (await documents?.sheetCopies?.(bytes))) || [bytes];
    const parts: { name: string; bytes: Uint8Array }[] = [];
    for (const b of copies) parts.push({ name, bytes: await gateway.officePdf(b, name, signal) });
    return parts.length > 1 ? (await documents!.assemblePdf!({ sources: parts })).files[0]!.bytes : parts[0]!.bytes;
  }

  // ─────────────── Anhängen, Speichern, Weitergeben (Logik in ./features) ───────────────

  extractUpload(arg: { name: string; data: ArrayBuffer }): Promise<UploadResult> {
    const gateway = this.deps.gateway;
    const ocr = this.config.features.ocr ? (b64: string, mime: string) => gateway.ocr(b64, mime) : undefined;
    return extractUpload({ documents: this.deps.documents, ocr }, arg);
  }

  readKnowledgeFile(arg: { id: string; name: string; data: ArrayBuffer }, signal?: AbortSignal): Promise<ReadDocument> {
    const gateway = this.deps.gateway;
    const ocr = this.config.features.ocr ? (b64: string, mime: string, s?: AbortSignal) => gateway.ocr(b64, mime, s) : undefined;
    return readKnowledgeFile({ documents: this.deps.documents, ocr }, arg, { signal, onPage: (done, total) => this.emit({ type: 'knowledge_ocr', id: arg.id, done, total }) });
  }

  renderDocument(arg: { format: 'docx' | 'pdf'; markdown: string; title?: string }): Promise<ArrayBuffer> {
    return renderDocument(this.deps.documents, arg);
  }

  async exportSession(id: string | undefined, withSteps: boolean): Promise<string> {
    const current = !id || id === this.agent.state.id;
    const record = current ? { state: this.agent.state, tools: this.toolMap, folders: this.sessionFolders } : await this.deps.sessions.get(id);
    if (!record) throw new Error('Diese Sitzung gibt es nicht mehr.');
    return toSessionFile(record, { withSteps });
  }

  async importSession(json: string): Promise<SessionSnapshot> {
    this.ensureIdle();
    const now = Date.now();
    const record = importSessionRecord(json, {
      id: `s_${now.toString(36)}${Math.random().toString(36).slice(2, 7)}`,
      mode: this.settings.defaultMode,
      modelId: this.modelIdOrDefault(),
      assistantIds: (this.settings.assistants ?? []).map((a) => a.id),
      now,
    });
    const sessions = await this.deps.sessions.save(record);
    this.emit({ type: 'sessions', sessions });
    await this.leaveTemporary();
    this.temporary = false;
    this.toolMap = record.tools ?? {};
    this.createAgent(record.state);
    this.sessionFolders = [];
    const snap = this.snapshot();
    this.emit({ type: 'session', session: snap });
    return snap;
  }

  // ───────────────────────── Suchindex ─────────────────────────

  async buildIndex(): Promise<{ indexed: number; pending: number; removed: number }> {
    if (!this.config.features.embeddings || !this.services.vectors) throw new Error('Die Inhaltssuche ist auf diesem Server nicht eingerichtet (kein Embedding-Modell).');
    if (!this.folders.length) throw new Error('Gib zuerst einen Ordner frei.');
    if (this.indexing) throw new Error('Der Index wird bereits aufgebaut.');
    const ctl = new AbortController();
    this.indexing = ctl;
    const services = this.services as Services & { gateway: GatewayClient };
    const index = new SemanticIndex(this.mount, services, makeExtractor({ fs: this.mount, services }));
    let last = 0;
    const progress = (p: IndexProgressInfo) => this.emit({ type: 'index', progress: p });
    try {
      const result = await index.update({
        signal: ctl.signal,
        onProgress: (p) => {
          const now = Date.now();
          if (now - last < 150 && p.done < p.total) return;
          last = now;
          progress({ done: p.done, total: p.total, current: p.current });
        },
      });
      progress({ done: result.indexed, total: result.indexed + result.pending, finished: true, result });
      return result;
    } catch (e) {
      progress({ done: 0, total: 0, finished: true, error: ctl.signal.aborted ? 'Abgebrochen.' : (e as Error).message });
      throw e;
    } finally {
      this.indexing = null;
    }
  }

  // ───────────────────────── Gedächtnis ─────────────────────────

  async memoryList() {
    return this.memory.list();
  }

  async memorySave(e: { name: string; description: string; content: string }) {
    await this.memory.save(e);
    return this.memory.list();
  }

  async memoryDelete(name: string) {
    await this.memory.delete(name);
    return this.memory.list();
  }

  /** Für Tests: aktueller Agent */
  get current(): Agent {
    return this.agent;
  }

  /** Für Tests */
  get toolEntries(): Record<string, ToolEntry> {
    return this.toolMap;
  }
}

export { InMemoryMemoryStore };
