/**
 * Zentrale Steuerung der Oberfläche: Zustand (Store), Verbindung zum Agent-Worker,
 * Gateway-Zugriffe der Oberfläche (Wissen, Admin), Ordnerwahl und Slash-Befehle.
 */
import {
  type AgentEvent,
  INIT_PROMPT,
  MODE_ALIASES,
  MODE_LABELS,
  type BuiltinOutputStyle,
  type JobView,
  OUTPUT_STYLE_LABELS,
  type OutputStyle,
  type ThinkingMode,
  parseSlashCommand,
  type PermissionDecision,
  type PermissionMode,
  type PermissionRequest,
  type PlanApproval,
  type ResearchPlanDecision,
  type ResearchPlanRequest,
  type WorkspaceTrustRequest,
  type Question,
  skillInvocationPrompt,
} from '@bh/agent-core';
import type { FileStat } from '@bh/fs';
import { type AssistantDef, type Announcement, type ContentPart, GatewayClient, type GatewayConfig, GatewayError, type GatewayUser, type KnowledgeBase, type OwnUsage, type SkillInfo } from '@bh/model-client';
import { type OfficeDocState, OfficeEditors } from './office-editors';
import { drawSvg } from './draw-svg';
import { type OfficeContext, officeContextBlock } from './features/office-context';
import { browserContextBlock } from './features/browser-context';
import { clearDraft } from './features/drafts';
import { type BrowserViewState, EMPTY_BROWSER, ServerBrowserView } from './server-browser';
import { USER_CHANNEL } from '../agent/protocol';
import type { ExtensionsInfo, SessionFolder, SessionSearchHit, HostApi, IndexProgressInfo, MountedFolder, Overview, SessionMeta, SessionSnapshot, UploadedFile, WorkerApi, WorkerEvent } from '../agent/protocol';
import { type ArgOf, type RpcEndpoint, RpcPeer } from '../agent/rpc';
import { RecentFolderStore, type RecentFolder, newFolderId } from '../agent/stores/folders';
import { currentProject, foldersToClose } from './features/projects';
import { KNOWLEDGE_FILE_LIMITS } from './features/knowledge-files';
import { KnowledgeUploader, type KnowledgeUpload } from './features/knowledge-upload';
import { DB, lazyKV, openKV, type UserStorage, userStorage } from '../agent/stores/kv';
import { isMissed, nextRunAfter, ScheduleStore, type ScheduledTask, newScheduleId } from '../agent/stores/schedules';
import { DEFAULT_SETTINGS, type Settings, SettingsStore } from '../agent/stores/settings';
import { buildConversation, IDLE, type LiveState, type Notice, reduceAgentEvent, sessionFromSnapshot, type SessionView, textOf } from './conversation';
import { createStore, type Store } from './store';
import type { SourceRef } from '@bh/agent-core';
import { formatTokens } from './tool-describe';
import type { ComposerInsert } from '../ui/Composer';
import { ATTACHMENT_ONLY_TEXT, type Attachment, attachmentNames, formatAttachments } from './features/attachment-format';
import { COMMAND_WITH_ATTACHMENT_WARNING, commandKind, reattachMessage } from './features/attachments';
import { loadQuota, quotaLine, quotaWarning } from './features/quota';

export type View = 'start' | 'work' | 'knowledge' | 'settings' | 'admin' | 'help' | 'archive' | 'assistants' | 'schedules';
/** Dateien, die der Seitenbereich wie im Originalprogramm zeigt */
export const isLiveDocument = (path: string): boolean => /\.(docx|docm|xlsx|xlsm|pptx|pptm|pdf)$/i.test(path);

export type SideTab = 'todos' | 'preview' | 'changes' | 'browser';

export type PendingRequest =
  | { id: string; type: 'permission'; req: PermissionRequest; resolve(d: PermissionDecision): void }
  | { id: string; type: 'ask'; questions: Question[]; resolve(a: string[][]): void }
  | { id: string; type: 'plan'; plan: string; resolve(a: PlanApproval): void }
  | { id: string; type: 'trust'; req: WorkspaceTrustRequest; resolve(yes: boolean): void }
  | { id: string; type: 'research'; req: ResearchPlanRequest; resolve(d: ResearchPlanDecision): void };

export type Dialog =
  | { type: 'rewind-list' }
  | { type: 'rewind'; turn: number; text: string }
  | { type: 'knowledge-save'; title: string; content: string; source?: string; loading?: boolean; error?: string }
  | { type: 'skills' }
  | { type: 'upload'; add?: boolean }
  | { type: 'overview'; what: OverviewKind }
  | { type: 'revert'; paths: string[]; action: string; resolve(revert: boolean | null): void }
  | { type: 'image'; src: string; title?: string }
  | { type: 'palette' }
  | { type: 'share'; sessionId?: string };

export type OverviewKind = 'befehle' | 'agenten' | 'hooks' | 'mcp' | 'rechte' | 'aufgaben' | 'kontext';

export const THINKING_LABELS: Record<ThinkingMode, string> = { auto: 'Denken: automatisch', on: 'Denken: an', off: 'Denken: aus' };

export function styleLabel(style: OutputStyle): string {
  return OUTPUT_STYLE_LABELS[style as BuiltinOutputStyle] ?? style;
}

export interface OutboxItem {
  input: string | ContentPart[];
  display?: string;
}

export interface Toast {
  id: number;
  text: string;
  tone: 'info' | 'warning' | 'error';
}

export type KnowledgeStatus = 'idle' | 'loading' | 'ready' | 'unavailable' | 'error';

export interface AppState {
  phase: 'booting' | 'ready' | 'offline' | 'error';
  bootMessage?: string;
  user: GatewayUser | null;
  config: GatewayConfig | null;
  view: View;
  settings: Settings;
  settingsRemoteOk: boolean;
  fsSupported: boolean;
  folders: MountedFolder[];
  recent: RecentFolder[];
  sessions: SessionMeta[];
  session: SessionView;
  live: LiveState;
  pending: PendingRequest[];
  notices: Notice[];
  changed: Record<string, true>;
  tree: Record<string, FileStat[]>;
  expanded: Record<string, boolean>;
  fileIndex: string[];
  skills: SkillInfo[];
  /** Linke Seitenleiste sichtbar (lässt sich mit Strg+B einklappen) */
  sidebarOpen: boolean;
  side: { open: boolean; tab: SideTab };
  previewPath: string | null;
  /** Browser auf dem Server neben dem Chat */
  browser: BrowserViewState;
  /** Im Office-Editor offene Dokumente */
  office: Record<string, OfficeDocState>;
  /** Vom Nutzer weggeklickter Zusammenhang (Dokument und Auswahl) */
  officeContextOff: string | null;
  /** Sprungziel in der Vorschau (aus Quellenangaben) */
  previewTarget: { line?: number; page?: number } | null;
  /** Sprungziel im Wissen (aus Quellenangaben) */
  knowledgeTarget: { base: string; entry: string } | null;
  sessionFolders: SessionFolder[];
  /** Sitzungen in der Seitenleiste: nur die des offenen Projekts oder alle */
  sessionScope: 'project' | 'all';
  assistants: AssistantDef[];
  dismissedAnnouncements: string[];
  /** zählt hoch, wenn sich Dateien ändern (Vorschau/Änderungen neu laden) */
  filesVersion: number;
  knowledge: { bases: KnowledgeBase[]; status: KnowledgeStatus; error?: string };
  /** Dateien auf dem Weg in Wissenssammlungen */
  knowledgeUploads: KnowledgeUpload[];
  index: IndexProgressInfo | null;
  outbox: OutboxItem[];
  /** Eingesteuerte Nachrichten, die noch nicht im Verlauf angekommen sind */
  steering: string[];
  extensions: ExtensionsInfo;
  jobs: JobView[];
  toast: Toast | null;
  dialog: Dialog | null;
  composerInsert: (ComposerInsert & { nonce: number }) | null;
  /** Eigenes Tageskontingent (null: unbekannt oder nicht verfügbar) */
  quota: OwnUsage | null;
  /** Laufender Rundgang */
  tour: { step: number } | null;
  schedules: ScheduledTask[];
  /** Geplante Aufgaben, die gerade nicht starten können (z. B. Ordner braucht Freigabe) */
  scheduleIssues: Record<string, string>;
}

export type ScheduleDraft = Omit<ScheduledTask, 'id' | 'nextRun' | 'created' | 'lastRun'> & { id?: string };

const EMPTY_SESSION: SessionView = {
  id: '',
  title: 'Neue Sitzung',
  mode: 'ask',
  todos: [],
  usage: { promptTokens: 0, completionTokens: 0, cachedTokens: 0, requests: 0 },
  turns: [],
  contextTokens: 0,
  contextWindow: 32_768,
  modelId: '',
  messages: [],
  tools: {},
  folders: [],
};

const VIEW_HASH: Record<View, string> = { start: '', work: '#/arbeit', knowledge: '#/wissen', settings: '#/einstellungen', admin: '#/verwaltung', help: '#/hilfe', archive: '#/archiv', assistants: '#/assistenten', schedules: '#/geplant' };

const DISMISSED_KEY = 'bh-ankuendigungen-weg';
const SIDEBAR_KEY = 'bh-sidebar-open';
function loadSidebarOpen(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_KEY) !== '0';
  } catch {
    return true;
  }
}
function loadDismissed(): string[] {
  try {
    return JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? '[]') as string[];
  } catch {
    return [];
  }
}

export function viewFromHash(hash: string): View | null {
  const h = hash.replace(/^#\/?/, '').split(/[/?]/)[0];
  const found = (Object.entries(VIEW_HASH) as [View, string][]).find(([, v]) => v.replace('#/', '') === h && v);
  return found ? found[0] : null;
}

let noticeSeq = 0;
let toastSeq = 0;
let reqSeq = 0;

export class AppController {
  readonly store: Store<AppState>;
  readonly gateway = new GatewayClient();
  private peer: RpcPeer<HostApi, WorkerApi, never, WorkerEvent> | null = null;
  private worker: Worker | null = null;
  private userTabs: BroadcastChannel | null = null;
  private leaving = false;
  /** Lokale Datenbanken gibt es je Nutzer; geöffnet wird erst, wenn er feststeht (boot) */
  private openStorage!: (s: UserStorage) => void;
  private storage = new Promise<UserStorage>((resolve) => (this.openStorage = resolve));
  private userKV = (db: string) => lazyKV(this.storage.then((s) => openKV(s.db(db))));
  private folderStore = new RecentFolderStore(this.userKV(DB.folders));
  private settingsStore = new SettingsStore(this.userKV(DB.settings), this.gateway);
  private scheduleStore = new ScheduleStore(this.userKV(DB.schedules));
  /** Warteschlange fälliger Aufgaben (id, nachgeholt?, von Hand gestartet?) */
  private scheduleQueue: { id: string; manual?: boolean }[] = [];
  private scheduleStarting = false;
  /** Im Eingabefeld liegen Anhänge oder Bilder; ein Sitzungswechsel würde sie verwerfen (setzt das Eingabefeld) */
  composerHasFiles = false;
  /** Sitzung einer geplanten Aufgabe: nach der ersten Antwort bekommt sie den Namen der Aufgabe */
  private scheduledTitle: { sessionId: string; name: string } | null = null;
  private fileIndexTimer: ReturnType<typeof setTimeout> | null = null;
  private treeTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingTreeRefresh = new Set<string>();
  private mediaQuery: MediaQueryList | null = typeof matchMedia !== 'undefined' ? matchMedia('(prefers-color-scheme: dark)') : null;

  constructor() {
    this.store = createStore<AppState>({
      phase: 'booting',
      user: null,
      config: null,
      view: 'start',
      settings: DEFAULT_SETTINGS,
      settingsRemoteOk: true,
      fsSupported: typeof window !== 'undefined' && 'showDirectoryPicker' in window,
      folders: [],
      recent: [],
      sessions: [],
      session: EMPTY_SESSION,
      live: IDLE,
      pending: [],
      notices: [],
      changed: {},
      tree: {},
      expanded: {},
      fileIndex: [],
      skills: [],
      sidebarOpen: loadSidebarOpen(),
      side: { open: true, tab: 'todos' },
      office: {},
      browser: EMPTY_BROWSER,
      officeContextOff: null,
      previewPath: null,
      filesVersion: 0,
      knowledge: { bases: [], status: 'idle' },
      knowledgeUploads: [],
      previewTarget: null,
      knowledgeTarget: null,
      sessionFolders: [],
      sessionScope: 'project',
      assistants: [],
      dismissedAnnouncements: typeof localStorage !== 'undefined' ? loadDismissed() : [],
      index: null,
      outbox: [],
      steering: [],
      extensions: { commands: [], agents: [], styles: [], resources: [] },
      jobs: [],
      toast: null,
      dialog: null,
      composerInsert: null,
      quota: null,
      tour: null,
      schedules: [],
      scheduleIssues: {},
    });
    this.mediaQuery?.addEventListener('change', () => this.applyTheme());
  }

  get state(): AppState {
    return this.store.get();
  }

  private set(patch: Partial<AppState> | ((s: AppState) => Partial<AppState>)): void {
    this.store.set(patch);
  }

  /** Zugang der Funktionsmodule (state/features, ui/features) zu Worker und Zustand */
  readonly feature = {
    call: <K extends keyof WorkerApi & string>(method: K, arg: ArgOf<WorkerApi, K>, transfer?: Transferable[]) => this.call(method, arg, transfer),
    set: (patch: Partial<AppState> | ((s: AppState) => Partial<AppState>)) => this.set(patch),
  };

  /** Eigenes Tageskontingent neu laden (nach dem Start und nach jedem beendeten Zug) */
  async refreshQuota(): Promise<void> {
    let quota: Awaited<ReturnType<typeof loadQuota>>;
    try {
      quota = await loadQuota(this.gateway);
    } catch {
      // Gateway kurz nicht erreichbar: der bisherige Stand bleibt stehen, statt die Anzeige zu leeren
      return;
    }
    this.set({ quota });
    const warning = quotaWarning(quota);
    if (warning) this.toast(warning, 'warning');
  }

  // ───────────────────────── Start ─────────────────────────

  async boot(): Promise<void> {
    this.set({ phase: 'booting', bootMessage: undefined });
    let user: GatewayUser | null;
    try {
      user = await this.gateway.me();
    } catch (e) {
      this.set({ phase: 'offline', bootMessage: (e as Error).message });
      return;
    }
    if (!user) {
      location.href = this.gateway.loginUrl(location.pathname + location.search + location.hash);
      return;
    }
    this.watchUser(user.id);
    let config: GatewayConfig;
    try {
      config = await this.gateway.config();
    } catch (e) {
      this.set({ phase: 'error', bootMessage: `Die Einstellungen des Servers konnten nicht geladen werden: ${(e as Error).message}` });
      return;
    }
    try {
      this.openStorage(await userStorage(config.user.id));
    } catch (e) {
      this.set({ phase: 'error', bootMessage: `Der lokale Speicher konnte nicht geöffnet werden: ${(e as Error).message}` });
      return;
    }
    const { settings, remoteOk } = await this.settingsStore.load();
    this.set({ user, config, settings, settingsRemoteOk: remoteOk, side: { open: settings.sidePanelOpen, tab: 'todos' }, assistants: config.assistants ?? [] });
    this.applyTheme();
    this.set({ recent: await this.folderStore.list().catch(() => []) });

    const params = new URLSearchParams(location.search);
    const demo = params.get('demo') === '1';
    try {
      await this.startWorker(config, settings, demo);
    } catch (e) {
      this.set({ phase: 'error', bootMessage: `Der Agent konnte nicht gestartet werden: ${(e as Error).message}` });
      return;
    }
    const hashView = viewFromHash(location.hash);
    const view: View = hashView && (hashView !== 'admin' || user.roles.includes('admin')) ? hashView : demo ? 'work' : 'start';
    this.set({ phase: 'ready', view });
    window.addEventListener('hashchange', () => {
      const v = viewFromHash(location.hash);
      if (v && v !== this.state.view) this.set({ view: v });
      if (!location.hash && this.state.view !== 'start' && this.state.view !== 'work') this.set({ view: this.state.folders.length || this.state.session.messages.length ? 'work' : 'start' });
    });
    void this.loadKnowledge();
    void this.loadAssistants();
    void this.loadSessionFolders();
    void this.refreshQuota();
    void this.startScheduler();
    if (settings.sessionRetentionDays > 0) void this.pruneOldSessions(settings.sessionRetentionDays, true);
  }

  /**
   * Alle Tabs teilen sich eine Anmeldung. Meldet sich in einem anderen Tab jemand anderes an, lädt sich dieser neu,
   * statt Daten des bisherigen Nutzers weiter anzuzeigen.
   */
  private watchUser(id: string): void {
    this.gateway.setUser(id);
    if (this.userTabs) return;
    this.gateway.onUserChanged = () => void this.checkUser();
    this.userTabs = new BroadcastChannel(USER_CHANNEL);
    this.userTabs.onmessage = () => void this.checkUser();
    this.userTabs.postMessage('');
    document.addEventListener('visibilitychange', () => document.hidden || void this.checkUser());
  }

  private async checkUser(): Promise<void> {
    const mine = this.state.user?.id;
    if (!mine || this.leaving) return;
    const now = await this.gateway.me().catch(() => null);
    // Abgemeldet oder nicht erreichbar: Was hier gerade offen ist, soll nicht verloren gehen
    if (!now || now.id === mine || this.leaving) return;
    this.leaving = true;
    this.worker?.terminate();
    this.set({ phase: 'booting' });
    location.reload();
  }

  private async startWorker(config: GatewayConfig, settings: Settings, demo: boolean): Promise<void> {
    const worker = new Worker(new URL('../agent/agent.worker.ts', import.meta.url), { type: 'module', name: 'agent' });
    this.worker = worker;
    const endpoint: RpcEndpoint = {
      postMessage: (m, t) => worker.postMessage(m, t ?? []),
      addEventListener: (type, l) => worker.addEventListener(type, l),
      removeEventListener: (type, l) => worker.removeEventListener(type, l),
    };
    worker.addEventListener('error', (e) => {
      console.error('Agent-Worker:', e.message, e.filename, e.lineno, e.error);
      this.toast(`Im Agenten ist ein Fehler aufgetreten: ${e.message || 'unbekannt'}`, 'error');
    });
    const peer = new RpcPeer<HostApi, WorkerApi, never, WorkerEvent>(endpoint, {
      requestPermission: (req, ctx) => this.enqueue<PermissionDecision>((resolve, id) => ({ id, type: 'permission', req, resolve }), ctx.signal),
      askUser: (a, ctx) => this.enqueue<string[][]>((resolve, id) => ({ id, type: 'ask', questions: a.questions, resolve }), ctx.signal),
      approvePlan: (a, ctx) => this.enqueue<PlanApproval>((resolve, id) => ({ id, type: 'plan', plan: a.plan, resolve }), ctx.signal),
      approveResearch: (req, ctx) => this.enqueue<ResearchPlanDecision>((resolve, id) => ({ id, type: 'research', req, resolve }), ctx.signal),
      trustWorkspace: (req, ctx) => this.enqueue<boolean>((resolve, id) => ({ id, type: 'trust', req, resolve }), ctx.signal),
      drawSvg: (a) => drawSvg(a.svg, a),
      officeFlush: (a) => this.officeEditors.flush(a.close),
      officeRun: (a) => this.officeEditors.run(a.path, a.code, a.open && this.state.settings.liveView),
      officeShowSlide: async (a) => this.officeEditors.showSlide(a.path, a.slide),
    });
    this.peer = peer;
    peer.onEvent((e) => this.onWorkerEvent(e));
    const [{ default: pdfWorkerSrc }] = await Promise.all([import('pdfjs-dist/build/pdf.worker.min.mjs?url')]);
    const res = await peer.call('init', {
      config,
      settings: this.runtimeSettings(settings),
      demo,
      pyodideURL: new URL('/pyodide/', location.href).href,
      pdfWorkerSrc: new URL(pdfWorkerSrc, location.href).href,
    });
    this.set({
      session: sessionFromSnapshot(res.session),
      sessions: res.sessions,
      folders: res.folders,
      skills: res.skills,
      extensions: res.extensions,
    });
    for (const w of res.warnings) this.toast(w, 'warning');
    if (res.folders.length) await this.reloadTree();
  }

  /** Rückfrage aus dem Worker in die Warteschlange; Abbruch zieht sie zurück. */
  private enqueue<T>(make: (resolve: (v: T) => void, id: string) => PendingRequest, signal: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const id = `r${++reqSeq}`;
      const done = (v: T) => {
        signal.removeEventListener('abort', onAbort);
        this.set((s) => ({ pending: s.pending.filter((p) => p.id !== id) }));
        resolve(v);
      };
      const onAbort = () => {
        this.set((s) => ({ pending: s.pending.filter((p) => p.id !== id) }));
        reject(new DOMException('Abgebrochen', 'AbortError'));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      const req = make(done, id);
      this.set((s) => ({ pending: [...s.pending, req] }));
      this.notify(req.type === 'permission' ? 'Rückfrage: Darf ich weitermachen?' : req.type === 'plan' || req.type === 'research' ? 'Ein Plan wartet auf deine Freigabe' : 'Ich habe eine Frage an dich');
    });
  }

  private call<K extends keyof WorkerApi & string>(method: K, arg: ArgOf<WorkerApi, K>, transfer?: Transferable[]) {
    if (!this.peer) return Promise.reject(new Error('Der Agent ist nicht gestartet.'));
    return this.peer.call(method, arg, { transfer });
  }

  private runtimeSettings(s: Settings) {
    return {
      defaultMode: s.defaultMode,
      outputStyle: s.outputStyle,
      officeDesign: s.officeDesign,
      modelId: s.modelId,
      planModelId: s.planModelId,
      thinking: s.thinking,
      personalInstructions: s.personalInstructions,
      personalSkills: s.personalSkills,
      personalCommands: s.personalCommands,
      personalAgents: s.personalAgents,
      personalStyles: s.personalStyles,
      userRules: s.userRules,
      trustedFolders: s.trustedFolders,
      assistants: this.state.assistants,
      knowledgeBases: this.state.knowledge.bases.map(({ id, name, description, myRole }) => ({ id, name, description, myRole })),
    };
  }

  private onWorkerEvent(e: WorkerEvent): void {
    switch (e.type) {
      case 'agent': {
        const ev = e.event;
        const { session, live } = reduceAgentEvent(this.state.session, this.state.live, ev);
        this.set({ session, live });
        this.followDocument(ev);
        if (this.state.config?.features.serverBrowser) this.followBrowser(ev);
        // Den Modellzugang nutzt der Agent direkt; auch dort kann das Gateway wegen eines Nutzerwechsels ablehnen
        if (ev.type === 'error') void this.checkUser();
        if (ev.type === 'error') this.notice(`Es ist ein Fehler aufgetreten: ${ev.message}`, 'error');
        if (ev.type === 'message' && ev.message.steered) this.set((s) => ({ steering: s.steering.slice(1) }));
        if (ev.type === 'jobs') {
          const started = ev.jobs.some((j) => j.status === 'running' && !this.state.jobs.some((o) => o.id === j.id));
          if (ev.jobs.some((j) => j.kind === 'recherche' && j.status === 'done' && this.state.jobs.some((o) => o.id === j.id && o.status === 'running'))) this.notify('Die Recherche ist fertig');
          this.set({ jobs: ev.jobs });
          if (started) this.set({ side: { open: true, tab: 'todos' } });
        }
        if (ev.type === 'hook') {
          const text = `Hook ${ev.event}${ev.source ? ` (${ev.source})` : ''}: ${ev.outcome === 'blocked' ? 'blockiert' : ev.outcome === 'warning' ? 'Warnung' : 'ausgeführt'}${ev.message ? ` – ${ev.message}` : ''}`;
          this.notice(text, ev.outcome === 'blocked' ? 'error' : ev.outcome === 'warning' ? 'warning' : 'hook');
        }
        if (ev.type === 'rules_changed') {
          if (ev.scope === 'user') {
            const r = this.state.settings.userRules;
            void this.updateSettings({ userRules: { ...r, [ev.kind]: [...new Set([...(r[ev.kind] ?? []), ev.rule])] } }, false);
          }
          this.toast(`Regel gespeichert: ${ev.rule} – ${ev.scope === 'user' ? 'gilt für dich überall' : 'gilt in diesem Ordner'}.`);
        }
        if (ev.type === 'workspace_trusted') void this.updateSettings({ trustedFolders: [...new Set([...this.state.settings.trustedFolders, ev.fingerprint])].slice(-200) }, false);
        if (ev.type === 'tools_activated') this.notice(`Werkzeuge geladen: ${ev.names.join(', ')}`, 'hook');
        if (ev.type === 'done') {
          if (ev.reason === 'aborted') this.notice('Abgebrochen.', 'info');
          this.set({ steering: [] });
          if (ev.reason === 'completed' || ev.reason === 'error') this.notify(ev.reason === 'error' ? 'Die Aufgabe wurde mit einem Fehler beendet' : 'Fertig – die Antwort ist da');
          void this.flushOutbox();
          void this.refreshQuota();
          const t = this.scheduledTitle;
          if (t && t.sessionId === this.state.session.id) {
            this.scheduledTitle = null;
            void this.renameSession(t.sessionId, t.name);
          }
          setTimeout(() => void this.runNextScheduled(), 1000);
        }
        if (ev.type === 'compaction') this.notice(`Der Verlauf wurde zusammengefasst (${formatTokens(ev.beforeTokens)} → ${formatTokens(ev.afterTokens)} Token).`, 'info');
        if (ev.type === 'todos' && ev.todos.length && !this.state.side.open) this.set({ side: { open: true, tab: 'todos' } });
        return;
      }
      case 'session': {
        const prevId = this.state.session.id;
        const session = sessionFromSnapshot(e.session);
        this.set((s) => ({
          session,
          live: e.session.running ? s.live : { ...IDLE },
          notices: prevId === session.id ? s.notices.filter((n) => n.afterIndex <= session.messages.length) : [],
          changed: prevId === session.id ? s.changed : {},
        }));
        return;
      }
      case 'sessions':
        this.set({ sessions: e.sessions });
        return;
      case 'folders':
        this.set({ folders: e.folders });
        void this.reloadTree();
        return;
      case 'files_changed':
        this.markChanged(e.paths);
        this.followWrites(e.paths);
        return;
      case 'office_changed':
        this.officeEditors.fileChanged(e.path);
        return;
      case 'knowledge_ocr':
        this.knowledgeUploader.progress(e.id, e.done, e.total);
        return;
      case 'index':
        this.set({ index: e.progress });
        if (e.progress.finished) {
          const r = e.progress.result;
          this.notice(
            e.progress.error
              ? `Der Suchindex konnte nicht aufgebaut werden: ${e.progress.error}`
              : `Suchindex aktualisiert: ${r?.indexed ?? 0} Dateien neu aufgenommen${r?.removed ? `, ${r.removed} entfernt` : ''}${r?.pending ? `, ${r.pending} stehen noch aus` : ''}.`,
            e.progress.error ? 'error' : 'info',
          );
          setTimeout(() => this.set({ index: null }), 1500);
        }
        return;
      case 'skills':
        this.set({ skills: e.skills });
        return;
      case 'extensions':
        this.set({ extensions: e.extensions });
        return;
      case 'warning':
        this.toast(e.message, 'warning');
    }
  }

  // ───────────────────────── Darstellung ─────────────────────────

  applyTheme(): void {
    const t = this.state.settings.theme;
    const dark = t === 'dark' || (t === 'system' && !!this.mediaQuery?.matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#0C0C0B' : '#FBFAF8');
    this.officeEditors.themeChanged();
  }

  go(view: View): void {
    if (view === 'admin' && !this.state.user?.roles.includes('admin')) return;
    this.set({ view });
    const hash = VIEW_HASH[view];
    if (location.hash !== hash) history.pushState(null, '', hash || location.pathname + location.search);
  }

  toast(text: string, tone: Toast['tone'] = 'info'): void {
    const id = ++toastSeq;
    this.set({ toast: { id, text, tone } });
    setTimeout(() => {
      if (this.state.toast?.id === id) this.set({ toast: null });
    }, tone === 'error' ? 9000 : 5000);
  }

  notice(text: string, tone: Notice['tone'] = 'info', markdown = false): void {
    const n: Notice = { id: `n${++noticeSeq}`, afterIndex: this.state.session.messages.length, text, tone, markdown };
    this.set((s) => ({ notices: [...s.notices, n] }));
  }

  dismissNotice(id: string): void {
    this.set((s) => ({ notices: s.notices.filter((n) => n.id !== id) }));
  }

  setSide(patch: Partial<AppState['side']>): void {
    const side = { ...this.state.side, ...patch };
    // Wer den Bereich während der Arbeit schließt oder umschaltet, will ihn in diesem Zug nicht wieder aufspringen sehen
    if (this.state.live.running && patch.open === false) this.liveMuted = 'closed';
    else if (this.state.live.running && patch.tab && patch.tab !== 'preview' && patch.tab !== 'browser') this.liveMuted ||= 'tab';
    this.set({ side });
    if (patch.open !== undefined && patch.open !== this.state.settings.sidePanelOpen) void this.updateSettings({ sidePanelOpen: patch.open });
  }

  openDialog(d: Dialog | null): void {
    this.set({ dialog: d });
  }

  /** Vom Eingabefeld aufgerufen, sobald es einen Einfüge-Auftrag übernommen hat — sonst würde er beim nächsten Einblenden erneut eingefügt */
  consumeComposerInsert(nonce: number): void {
    if (this.state.composerInsert?.nonce === nonce) this.set({ composerInsert: null });
  }

  insertIntoComposer(text: string): void {
    this.set({ composerInsert: { text, nonce: Date.now() + Math.random() } });
  }

  /** Befehl vor die Eingabe setzen; der Entwurf wird zu seinem Argument */
  insertCommandIntoComposer(name: string): void {
    this.set({ composerInsert: { text: name, nonce: Date.now() + Math.random(), command: true } });
  }

  // ───────────────────────── Browser auf dem Server ─────────────────────────

  readonly serverBrowser: ServerBrowserView = new ServerBrowserView({
    client: {
      browserSession: () => this.gateway.browserSession(),
      browserOpenSession: (w, h) => this.gateway.browserOpenSession(w, h),
      browserEndSession: (id) => this.gateway.browserEndSession(id),
      browserStream: (id, signal) => this.gateway.browserStream(id, signal),
      browserInput: (id, events) => this.gateway.browserInput(id, events),
      browserDownload: (id, downloadId) => this.gateway.browserDownload(id, downloadId),
      browserUpload: (id, files) => this.gateway.browserUpload(id, files),
    },
    changed: (browser) => this.set({ browser }),
  });

  async saveBrowserDownload(item: { id: string; filename: string }, toWorkspace: boolean): Promise<void> {
    const buf = await this.serverBrowser.fetchDownload(item.id);
    if (!buf) return;
    if (toWorkspace && this.state.folders.length) {
      try {
        const saved = await this.call('saveFile', { path: item.filename, data: buf }, [buf]);
        this.markChanged([saved]);
        this.serverBrowser.dismissDownload(item.id);
        this.toast(`Im Arbeitsordner gespeichert: ${saved}`);
      } catch (e) {
        this.toast((e as Error).message, 'error');
      }
      return;
    }
    this.offerDownload(buf, item.filename);
    this.serverBrowser.dismissDownload(item.id);
  }

  /** Live mitlaufen: den Reiter zeigen, wenn der Agent im Browser arbeitet */
  private followBrowser(e: AgentEvent): void {
    if (e.type !== 'tool_start' && e.type !== 'tool_end') return;
    const name = e.type === 'tool_start' ? e.call.name : this.state.session.tools[e.id]?.call?.name;
    if (!name?.startsWith('Browser')) return;
    void this.serverBrowser.refresh();
    // Beim Lesen nicht dazwischenfahren, wenn der Nutzer gerade etwas anderes ansieht
    if (name === 'BrowserRead' || this.liveMuted || !this.state.settings.liveView) return;
    if (this.state.view !== 'work' || !matchMedia('(min-width: 981px)').matches) return;
    if (!this.state.side.open || this.state.side.tab !== 'browser') this.set({ side: { open: true, tab: 'browser' } });
  }

  // ───────────────────────── Office-Editor ─────────────────────────

  readonly officeEditors = new OfficeEditors({
    open: (path) => this.call('officeOpen', { path, dark: document.documentElement.dataset.theme === 'dark' }),
    save: (path, opts) => this.call('officeSave', { path, ...opts }),
    close: (path, id) => this.call('officeClose', { path, id }),
    changed: (office) => this.set({ office }),
    notice: (text) => this.toast(text, 'warning'),
    dark: () => document.documentElement.dataset.theme === 'dark',
  });

  /** Was der Nutzer gerade vor sich hat: geht mit der nächsten Nachricht mit */
  officeContext(s: AppState = this.state): OfficeContext | null {
    const path = s.previewPath;
    if (!path || !s.side.open || s.side.tab !== 'preview' || s.view !== 'work' || s.office[path]?.status !== 'ready') return null;
    const context = { path, selection: s.office[path]!.selection ?? null };
    return JSON.stringify(context) === s.officeContextOff ? null : context;
  }

  dismissOfficeContext(): void {
    const c = this.officeContext();
    if (c) this.set({ officeContextOff: JSON.stringify(c) });
  }

  /** Auswahl aus der Live-Ansicht in die Eingabe übernehmen */
  askAboutSelection(path: string, where: string): void {
    const mention = /\s/.test(path) ? `@"${path}"` : `@${path}`;
    this.set({ composerInsert: { text: `${mention} (${where}): `, nonce: Date.now() + Math.random(), append: true } });
  }

  /** „@pfad“ an die Eingabe anhängen */
  insertIntoComposerMention(path: string): void {
    if (this.state.view !== 'work') this.go('work');
    const mention = /\s/.test(path) ? `@"${path}"` : `@${path}`;
    this.set({ composerInsert: { text: `${mention} `, nonce: Date.now() + Math.random(), append: true } });
  }

  conversation() {
    const s = this.state;
    return buildConversation(s.session, s.live, s.notices);
  }

  // ───────────────────────── Ordner ─────────────────────────

  /** Ordner wählen und dorthin wechseln; add nimmt ihn zum offenen dazu */
  async pickFolder(opts: { add?: boolean } = {}): Promise<void> {
    if (!this.state.fsSupported) {
      this.openDialog({ type: 'upload', add: opts.add });
      return;
    }
    let handle: FileSystemDirectoryHandle;
    try {
      const picker = (window as unknown as { showDirectoryPicker(o: unknown): Promise<FileSystemDirectoryHandle> }).showDirectoryPicker;
      handle = await picker({ id: 'arbeitsordner', mode: 'readwrite', startIn: 'documents' });
    } catch (e) {
      if ((e as DOMException)?.name !== 'AbortError') this.toast(`Der Ordner konnte nicht geöffnet werden: ${(e as Error).message}`, 'error');
      return;
    }
    const entry = await this.folderStore.remember(handle);
    if (opts.add || (await this.leaveFolders([entry.id]))) await this.mountNative(entry);
  }

  /** Zu einem bekannten Ordner wechseln; add nimmt ihn zum offenen dazu */
  async openRecent(f: RecentFolder, opts: { add?: boolean } = {}): Promise<void> {
    try {
      const { BrowserFs } = await import('@bh/fs/browser');
      const ok = await BrowserFs.ensurePermission(f.handle, 'readwrite', true);
      if (!ok) {
        this.toast(`Ohne deine Erlaubnis kann ich „${f.name}“ nicht öffnen.`, 'warning');
        return;
      }
    } catch (e) {
      this.toast(`„${f.name}“ ist nicht mehr erreichbar (verschoben oder gelöscht?). ${(e as Error).message}`, 'error');
      return;
    }
    await this.folderStore.touch(f.id);
    if (opts.add || (await this.leaveFolders([f.id]))) await this.mountNative(f);
  }

  /**
   * Projektwechsel: alle anderen Ordner lösen. Ein begonnenes Gespräch gehört zum bisherigen Projekt, deshalb geht es
   * danach mit einer neuen Sitzung weiter. false = es bleibt alles, wie es ist.
   */
  async leaveFolders(keep: string[] = []): Promise<boolean> {
    const s = this.state;
    const other = currentProject(s.folders, s.session.folders).some((f) => !keep.includes(f.id));
    const rest = s.folders.filter((f) => !keep.includes(f.id));
    if (!other && !rest.length) return true;
    if (s.live.running) {
      this.toast('Bitte warte, bis die aktuelle Aufgabe fertig ist, oder brich sie ab.', 'warning');
      return false;
    }
    const upload = rest.find((f) => f.kind === 'upload');
    if (upload && !confirm(`„${upload.name}“ ist nur hochgeladen. Änderungen, die du nicht heruntergeladen hast, gehen beim Wechsel verloren. Trotzdem wechseln?`)) return false;
    try {
      await this.saveDocuments();
      await this.closeViews();
      for (const f of rest) this.set({ folders: await this.call('unmountFolder', { id: f.id }) });
      if (s.session.messages.length) this.applySnapshot(await this.call('newSession', {}));
      this.set({ expanded: {}, sessionScope: 'project' });
      return true;
    } catch (e) {
      this.toast((e as Error).message, 'error');
      return false;
    }
  }

  async forgetRecent(id: string): Promise<void> {
    await this.folderStore.forget(id);
    this.set({ recent: await this.folderStore.list() });
  }

  private async mountNative(f: RecentFolder): Promise<void> {
    try {
      const folders = await this.call('mountFolder', { id: f.id, name: f.name, kind: 'native', handle: f.handle });
      this.set({ folders, recent: await this.folderStore.list(), view: this.state.view === 'start' ? 'work' : this.state.view });
      if (this.state.view === 'work' && location.hash !== VIEW_HASH.work) history.replaceState(null, '', VIEW_HASH.work);
    } catch (e) {
      this.toast((e as Error).message, 'error');
    }
  }

  /** Eingeschränkter Modus (Firefox/Safari): Ordner hochladen, Änderungen herunterladen */
  async uploadFolder(files: FileList | File[], opts: { add?: boolean } = {}): Promise<void> {
    const list = [...files];
    if (!list.length) return;
    const total = list.reduce((n, f) => n + f.size, 0);
    if (total > 300 * 1024 * 1024) {
      this.toast('Der Ordner ist zu groß zum Hochladen (mehr als 300 MB).', 'error');
      return;
    }
    const first = (list[0] as File & { webkitRelativePath?: string }).webkitRelativePath ?? '';
    const name = first.split('/')[0] || 'Hochgeladener Ordner';
    const uploaded: UploadedFile[] = [];
    for (const f of list) {
      const rel = ((f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name).split('/').slice(first ? 1 : 0).join('/');
      if (!rel) continue;
      uploaded.push({ path: rel, data: await f.arrayBuffer(), mtime: f.lastModified });
    }
    if (!opts.add && !(await this.leaveFolders())) return;
    try {
      const folders = await this.call('mountFolder', { id: newFolderId(), name, kind: 'upload', files: uploaded }, uploaded.map((u) => u.data));
      this.set({ folders, dialog: null, view: 'work' });
    } catch (e) {
      this.toast((e as Error).message, 'error');
    }
  }

  async startDemo(): Promise<void> {
    if (!(await this.leaveFolders(['demo']))) return;
    try {
      const folders = await this.call('mountFolder', { id: 'demo', name: 'Beispielordner', kind: 'demo' });
      this.set({ folders });
      this.go('work');
    } catch (e) {
      this.toast((e as Error).message, 'error');
    }
  }

  chatWithoutFolder(): void {
    this.go('work');
  }

  async unmount(id: string): Promise<void> {
    try {
      const folders = await this.call('unmountFolder', { id });
      this.set({ folders });
    } catch (e) {
      this.toast((e as Error).message, 'error');
    }
  }

  /** Geänderte Dateien aus einem hochgeladenen Ordner herunterladen */
  async downloadChanges(): Promise<void> {
    const changes = await this.call('sessionChanges', { full: false });
    const files = changes.filter((c) => c.change !== 'deleted' && c.change !== 'moved');
    if (!files.length) {
      this.toast('In dieser Sitzung wurden keine Dateien geändert.');
      return;
    }
    for (const c of files) {
      const buf = await this.call('readFile', { path: c.path });
      const url = URL.createObjectURL(new Blob([buf]));
      const a = document.createElement('a');
      a.href = url;
      a.download = c.path.split('/').pop() ?? 'datei';
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    }
  }

  async downloadFile(path: string): Promise<void> {
    this.offerDownload(await this.call('readFile', { path }), path.split('/').pop() ?? 'datei');
  }

  /** Office-Datei als PDF herunterladen */
  async downloadPdf(path: string): Promise<void> {
    this.toast('Das PDF wird erstellt …');
    try {
      // Was im Editor noch nicht gespeichert ist, gehört mit ins PDF
      await this.officeEditors.flush(false);
      this.offerDownload(await this.call('exportPdf', { path }), (path.split('/').pop() ?? 'datei').replace(/\.[^.]+$/, '.pdf'));
    } catch (e) {
      this.toast(`Das PDF konnte nicht erstellt werden: ${(e as Error).message}`);
    }
  }

  private offerDownload(buf: ArrayBuffer, name: string): void {
    const url = URL.createObjectURL(new Blob([buf]));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  // ───────────────────────── Dateibaum ─────────────────────────

  async loadDir(path: string): Promise<void> {
    try {
      const entries = await this.call('listDir', { path });
      this.set((s) => ({ tree: { ...s.tree, [path]: entries } }));
    } catch {
      this.set((s) => {
        const tree = { ...s.tree };
        delete tree[path];
        return { tree };
      });
    }
  }

  setSessionScope(sessionScope: AppState['sessionScope']): void {
    this.set({ sessionScope });
  }

  toggleSidebar(open?: boolean): void {
    const next = open ?? !this.state.sidebarOpen;
    this.set({ sidebarOpen: next });
    try {
      localStorage.setItem(SIDEBAR_KEY, next ? '1' : '0');
    } catch {
      /* egal */
    }
  }

  toggleDir(path: string): void {
    const open = !this.state.expanded[path];
    this.set((s) => ({ expanded: { ...s.expanded, [path]: open } }));
    if (open) void this.loadDir(path);
  }

  async reloadTree(): Promise<void> {
    const dirs = ['', ...Object.keys(this.state.expanded).filter((k) => this.state.expanded[k])];
    this.set({ tree: {} });
    await Promise.all(dirs.map((d) => this.loadDir(d)));
    this.scheduleFileIndex();
  }

  private markChanged(paths: string[]): void {
    this.set((s) => {
      const changed = { ...s.changed };
      for (const p of paths) changed[p] = true;
      return { changed, filesVersion: s.filesVersion + 1 };
    });
    for (const p of paths) {
      const parts = p.split('/');
      for (let i = 0; i < parts.length; i++) this.pendingTreeRefresh.add(parts.slice(0, i).join('/'));
    }
    if (this.treeTimer) clearTimeout(this.treeTimer);
    this.treeTimer = setTimeout(() => {
      const dirs = [...this.pendingTreeRefresh].filter((d) => d === '' || this.state.tree[d]);
      this.pendingTreeRefresh.clear();
      void Promise.all(dirs.map((d) => this.loadDir(d)));
    }, 250);
    this.scheduleFileIndex();
  }

  private scheduleFileIndex(): void {
    if (this.fileIndexTimer) clearTimeout(this.fileIndexTimer);
    this.fileIndexTimer = setTimeout(async () => {
      try {
        const { paths } = await this.call('listFiles', { limit: 20_000 });
        this.set({ fileIndex: paths });
      } catch {
        /* egal */
      }
    }, 400);
  }

  /** 'tab': nur neue Dateien dürfen den Reiter noch wechseln */
  private liveMuted: false | 'tab' | 'closed' = false;
  private liveFollowed = false;
  private liveTimer: ReturnType<typeof setTimeout> | undefined;
  /** Gerade geschriebene Dokumente; true = neu */
  private liveWritten = new Map<string, boolean>();

  private follow(path: unknown, fresh = false): void {
    if (typeof path !== 'string' || !isLiveDocument(path) || !this.state.settings.liveView) return;
    if (this.liveMuted === 'closed' || (this.liveMuted && !fresh)) return;
    // Schmal liegt der Seitenbereich über dem Chat und würde ihn verdecken
    if (this.state.view !== 'work' || !matchMedia('(min-width: 981px)').matches) return;
    this.liveFollowed = true;
    const p = path.replace(/^(\.?\/)+/, '');
    if (this.state.previewPath !== p || this.state.side.tab !== 'preview' || !this.state.side.open) this.openPreview(p);
  }

  /** Live-Ansicht: das Dokument zeigen, an dem der Agent gerade arbeitet */
  private followDocument(e: AgentEvent): void {
    if (e.type === 'turn_start') {
      // kommt je Zwischenschritt; nur der erste ist ein neuer Auftrag
      if (e.turn > 0) return;
      this.liveMuted = false;
      this.liveFollowed = false;
    } else if (e.type === 'tool_start') {
      // Beim Lesen nur die erste Datei zeigen, sonst blättert die Ansicht bei einer Suche durch den ganzen Ordner
      if (['OfficeEdit', 'OfficeScript', 'SlidesEdit'].includes(e.call.name) || (e.call.name === 'Read' && !this.liveFollowed)) this.follow(e.call.input.path);
    } else if (e.type === 'tool_end' && e.result.ok && this.state.session.tools[e.id]?.call?.name === 'CreateDocument') {
      this.follow(this.state.session.tools[e.id]!.call!.input.path);
    }
  }

  /** Neue Dokumente immer zeigen, geänderte nur bei Werkzeugen, deren Eingabe die Datei nicht nennt; bei vielen hintereinander zählt das letzte */
  private followWrites(paths: string[]): void {
    if (!this.state.live.running) return;
    const running = Object.values(this.state.session.tools).some((t) => !t.result && t.call && ['Python', 'Shell', 'InvoiceExport', 'Batch'].includes(t.call.name));
    for (const p of paths.filter(isLiveDocument)) {
      const fresh = this.liveWritten.get(p) || !this.state.fileIndex.includes(p);
      if (!fresh && !running) continue;
      this.liveWritten.delete(p);
      this.liveWritten.set(p, fresh);
    }
    if (!this.liveWritten.size) return;
    clearTimeout(this.liveTimer);
    this.liveTimer = setTimeout(() => void this.showWritten(), 300);
  }

  private async showWritten(): Promise<void> {
    const written = [...this.liveWritten];
    this.liveWritten.clear();
    // Zwischendateien sind oft schon wieder gelöscht
    const { paths } = await this.call('listFiles', { limit: 20_000 }).catch(() => ({ paths: [] as string[] }));
    const there = written.filter(([p]) => paths.includes(p));
    const next = there.filter(([, fresh]) => fresh).pop() ?? there.pop();
    if (next) this.follow(...next);
  }

  openPreview(path: string, target: { line?: number; page?: number } | null = null): void {
    this.set({ previewPath: path, previewTarget: target, side: { open: true, tab: 'preview' } });
  }

  /** Quelle öffnen: Datei → Vorschau an Zeile/Seite, Wissen → Eintrag, Web → neuer Tab */
  openSource(src: SourceRef): void {
    if (src.kind === 'file') {
      const loc = src.locator ?? '';
      const line = /zeile\s*(\d+)/i.exec(loc)?.[1];
      const page = /seiten?\s*(\d+)/i.exec(loc)?.[1];
      this.openPreview(src.ref, line || page ? { line: line ? Number(line) : undefined, page: page ? Number(page) : undefined } : null);
    } else if (src.kind === 'knowledge') {
      const [base, ...rest] = src.ref.split('/');
      this.set({ knowledgeTarget: { base: base ?? '', entry: rest.join('/') } });
      this.go('knowledge');
    } else if (src.kind === 'web') {
      window.open(src.ref, '_blank', 'noopener,noreferrer');
    }
  }

  /** Ist eine Quelle anklickbar? (Dateien nur, wenn es sie im Ordner gibt) */
  sourceAvailable(src: SourceRef): boolean {
    if (src.kind === 'file') return this.state.fileIndex.includes(src.ref.replace(/^\.\//, ''));
    if (src.kind === 'knowledge') return this.state.knowledge.status === 'ready';
    return src.kind === 'web';
  }

  // ───────────────────────── Versionen ─────────────────────────

  /** Fragt, ob Dateiänderungen ab einem Zug zurückgenommen werden sollen; null = abgebrochen */
  private async askRevert(turn: number, action: string): Promise<boolean | null> {
    const { paths } = await this.call('rewindPreview', { turn }).catch(() => ({ paths: [] as string[] }));
    if (!paths.length) return false;
    return new Promise((resolve) => this.openDialog({ type: 'revert', paths, action, resolve: (v) => {
      this.openDialog(null);
      resolve(v);
    } }));
  }

  async regenerate(turn?: number): Promise<void> {
    const t = turn ?? this.state.session.turns.at(-1)?.turn;
    if (t === undefined || this.state.live.running) return;
    const revert = await this.askRevert(t, 'Antwort neu erzeugen');
    if (revert === null) return;
    await this.runAgentTask(() => this.call('regenerate', { turn: t, revertFiles: revert }));
    if (revert) void this.refreshChanged();
  }

  async editMessage(turn: number, text: string): Promise<void> {
    if (!text.trim() || this.state.live.running) return;
    const revert = await this.askRevert(turn, 'Bearbeitete Nachricht senden');
    if (revert === null) return;
    await this.runAgentTask(() => this.call('editAndResend', { turn, text: text.trim(), revertFiles: revert }));
    if (revert) void this.refreshChanged();
  }

  async switchVersion(turn: number, n: number): Promise<void> {
    if (this.state.live.running) return;
    try {
      const snap = await this.call('switchVersion', { turn, n });
      this.set({ session: sessionFromSnapshot(snap), notices: [] });
      const { paths } = await this.call('rewindPreview', { turn }).catch(() => ({ paths: [] as string[] }));
      this.notice(`Version ${n} wird angezeigt.${paths.length ? ' Die Dateien bleiben im aktuellen Stand – nur das Gespräch wechselt.' : ''}`);
    } catch (e) {
      this.toast((e as Error).message, 'error');
    }
  }

  private async refreshChanged(): Promise<void> {
    const changes = await this.call('sessionChanges', { full: false }).catch(() => []);
    this.set({ changed: Object.fromEntries(changes.map((c) => [c.path, true as const])), filesVersion: this.state.filesVersion + 1 });
    void this.reloadTree();
  }

  // ───────────────────────── Assistenten ─────────────────────────

  async loadAssistants(): Promise<void> {
    let list = this.state.config?.assistants ?? [];
    try {
      list = (await this.gateway.assistantList()).assistants;
    } catch {
      /* Gateway ohne Assistenten-Verwaltung: Konfiguration genügt */
    }
    this.set({ assistants: list });
    if (this.peer) await this.call('configure', { assistants: list }).catch(() => undefined);
  }

  async saveAssistant(a: Omit<AssistantDef, 'source' | 'owner' | 'editable' | 'id'> & { id?: string }): Promise<AssistantDef> {
    const saved = await this.gateway.saveAssistant(a);
    await this.loadAssistants();
    return saved;
  }

  async deleteAssistant(id: string): Promise<void> {
    await this.gateway.deleteAssistant(id);
    if (this.state.session.assistantId === id) await this.setAssistant(null);
    await this.loadAssistants();
  }

  async setAssistant(id: string | null): Promise<void> {
    if (this.state.live.running) {
      this.toast('Der Assistent lässt sich wechseln, sobald die aktuelle Aufgabe fertig ist.', 'warning');
      return;
    }
    const snap = await this.call('setAssistant', { id });
    this.set({ session: sessionFromSnapshot(snap) });
  }

  /** Neue Sitzung mit Assistent (von der Startseite) */
  async startWithAssistant(id: string): Promise<void> {
    await this.newSession({ assistantId: id });
    this.go('work');
  }

  // ───────────────────────── Temporärer Chat ─────────────────────────

  async setTemporary(on: boolean): Promise<void> {
    if (this.state.live.running) return;
    if (on && this.state.session.messages.length && !confirm('Die aktuelle Sitzung wird dann nicht mehr gespeichert und ist beim Verlassen weg. Fortfahren?')) return;
    const snap = await this.call('setTemporary', { temporary: on });
    this.set({ session: sessionFromSnapshot(snap) });
  }

  // ───────────────────────── Sitzungen organisieren ─────────────────────────

  async loadSessionFolders(): Promise<void> {
    this.set({ sessionFolders: await this.call('sessionFolders', {}).catch(() => []) });
  }

  async updateSessionMeta(id: string, patch: { pinned?: boolean; archived?: boolean; folderId?: string | null }): Promise<void> {
    this.set({ sessions: await this.call('updateSessionMeta', { id, ...patch }) });
    if (patch.archived && id === this.state.session.id) await this.newSession();
  }

  async saveSessionFolder(name: string, id?: string): Promise<void> {
    this.set({ sessionFolders: await this.call('saveSessionFolder', { id, name }) });
  }

  async deleteSessionFolder(id: string): Promise<void> {
    const r = await this.call('deleteSessionFolder', { id });
    this.set({ sessionFolders: r.folders, sessions: r.sessions });
  }

  searchSessions(query: string): Promise<SessionSearchHit[]> {
    return this.call('searchSessions', { query });
  }

  // ───────────────────────── Ankündigungen ─────────────────────────

  activeAnnouncements(): Announcement[] {
    const now = Date.now();
    const dismissed = new Set(this.state.dismissedAnnouncements);
    return (this.state.config?.announcements ?? []).filter((a) => (!a.until || a.until > now) && (a.dismissible === false || a.level === 'wichtig' || !dismissed.has(a.id)));
  }

  dismissAnnouncement(id: string): void {
    const next = [...new Set([...this.state.dismissedAnnouncements, id])].slice(-200);
    this.set({ dismissedAnnouncements: next });
    try {
      localStorage.setItem(DISMISSED_KEY, JSON.stringify(next));
    } catch {
      /* egal */
    }
  }

  async saveAnnouncements(list: Announcement[]): Promise<void> {
    await this.gateway.setAnnouncements(list);
    await this.reloadConfig();
  }

  /** Nach Änderungen in der Verwaltung, damit sie auch in dieser Sitzung gelten */
  async reloadConfig(): Promise<void> {
    const config = await this.gateway.config();
    this.set({ config });
  }

  preview(path: string) {
    return this.call('preview', { path });
  }

  previewPdfPages(path: string, from: number, to: number) {
    return this.call('previewPdfPages', { path, from, to });
  }

  sessionChanges() {
    return this.call('sessionChanges', { full: true });
  }

  extractText(path: string) {
    return this.call('extractText', { path });
  }

  // ───────────────────────── Sitzungen ─────────────────────────

  async newSession(opts: { temporary?: boolean; assistantId?: string } = {}): Promise<void> {
    if (this.state.live.running) {
      this.toast('Bitte warte, bis die aktuelle Aufgabe fertig ist, oder brich sie ab.', 'warning');
      return;
    }
    try {
      // Einen Assistenten wählt man oft erst, wenn die Datei schon offen ist
      const keep = !!opts.assistantId && !this.state.session.messages.length;
      await this.saveDocuments();
      const snap = await this.call('newSession', { temporary: opts.temporary, assistantId: opts.assistantId });
      this.applySnapshot(snap);
      if (!keep) await this.closeViews();
      if (this.state.view !== 'work' && this.state.view !== 'start') this.go(this.state.folders.length ? 'work' : 'start');
    } catch (e) {
      this.toast((e as Error).message, 'error');
    }
  }

  /** Vor einem Sitzungswechsel, damit Eingaben noch zur alten Sitzung zählen */
  private async saveDocuments(): Promise<void> {
    await Promise.race([this.officeEditors.flush().catch(() => undefined), new Promise((r) => setTimeout(r, 5000))]);
  }

  /** Vorschau und Browser gehören zur Sitzung: beim Wechsel schließen, Seitenbereich wie beim Start */
  async closeViews(browser = true): Promise<void> {
    clearTimeout(this.liveTimer);
    this.liveWritten.clear();
    const { side, settings } = this.state;
    const shown = side.tab === 'preview' || side.tab === 'browser';
    this.set({ previewPath: null, previewTarget: null, ...(shown ? { side: { open: settings.sidePanelOpen, tab: 'todos' as const } } : {}) });
    if (browser && this.state.config?.features.serverBrowser) {
      void this.serverBrowser.closeTabs().then((kept) => {
        if (kept) this.toast(kept === 1 ? 'Eine Seite mit ungespeicherten Eingaben ist im Browser offen geblieben.' : `${kept} Seiten mit ungespeicherten Eingaben sind im Browser offen geblieben.`);
      });
    }
    await this.officeEditors.flush(true).catch(() => undefined);
  }

  private applySnapshot(snap: SessionSnapshot): void {
    this.set({ session: sessionFromSnapshot(snap), live: { ...IDLE, running: snap.running }, notices: [], changed: {}, outbox: [], filesVersion: this.state.filesVersion + 1 });
  }

  private sessionLoad: { id: string; done: Promise<void> } | null = null;

  /** Nacheinander: Ein Doppelklick lädt nur einmal, und bei schnellen Klicks gewinnt der letzte */
  async loadSession(id: string): Promise<void> {
    if (this.sessionLoad?.id === id) return this.sessionLoad.done;
    const before = this.sessionLoad?.done;
    const load: { id: string; done: Promise<void> } = { id, done: Promise.resolve() };
    this.sessionLoad = load;
    load.done = (async () => {
      await before;
      if (this.sessionLoad === load) await this.loadSessionNow(id);
    })().finally(() => {
      if (this.sessionLoad === load) this.sessionLoad = null;
    });
    return load.done;
  }

  private async loadSessionNow(id: string): Promise<void> {
    if (id === this.state.session.id) {
      this.go('work');
      return;
    }
    if (this.state.live.running) {
      this.toast('Bitte warte, bis die aktuelle Aufgabe fertig ist, oder brich sie ab.', 'warning');
      return;
    }
    try {
      await this.saveDocuments();
      // Ordner anderer Projekte lösen, sonst sammeln sie sich an und die Pfade verschieben sich
      const own = this.state.sessions.find((m) => m.id === id)?.folders ?? [];
      for (const f of foldersToClose(this.state.folders, own)) this.set({ folders: await this.call('unmountFolder', { id: f.id }) });
      const snap = await this.call('loadSession', { id });
      this.applySnapshot(snap);
      await this.closeViews();
      this.go('work');
      // Ordner der Sitzung wieder einbinden, sofern die Berechtigung noch besteht
      const missing = snap.folders.filter((f) => !this.state.folders.some((m) => m.id === f.id));
      for (const f of missing) {
        if (f.kind === 'demo') {
          await this.call('mountFolder', { id: 'demo', name: f.name, kind: 'demo' }).then((folders) => this.set({ folders }));
          continue;
        }
        const recent = await this.folderStore.get(f.id);
        if (!recent) continue;
        const { BrowserFs } = await import('@bh/fs/browser');
        if (await BrowserFs.ensurePermission(recent.handle, 'readwrite', false).catch(() => false)) await this.mountNative(recent);
      }
      const changes = await this.call('sessionChanges', { full: false }).catch(() => []);
      this.markChanged(changes.map((c) => c.path));
    } catch (e) {
      this.toast((e as Error).message, 'error');
    }
  }

  async deleteSession(id: string): Promise<void> {
    try {
      const current = id === this.state.session.id;
      if (current) await this.saveDocuments();
      const sessions = await this.call('deleteSession', { id });
      clearDraft(id);
      this.set({ sessions });
      if (current) await this.closeViews();
    } catch (e) {
      this.toast((e as Error).message, 'error');
    }
  }

  async renameSession(id: string, title: string): Promise<void> {
    try {
      this.set({ sessions: await this.call('renameSession', { id, title }) });
    } catch (e) {
      this.toast((e as Error).message, 'error');
    }
  }

  async pruneOldSessions(days: number, silent = false): Promise<number> {
    if (days <= 0) return 0;
    try {
      const { deleted, sessions } = await this.call('pruneSessions', { days });
      if (deleted > 0) this.set({ sessions });
      if (!silent) this.toast(deleted === 0 ? 'Es gab keine abgelaufenen Gespräche.' : deleted === 1 ? '1 altes Gespräch gelöscht.' : `${deleted} alte Gespräche gelöscht.`);
      return deleted;
    } catch (e) {
      if (!silent) this.toast((e as Error).message, 'error');
      return 0;
    }
  }

  // ───────────────────────── Gespräch ─────────────────────────

  /** Slash-Befehl (bekannt), #-Notiz oder nichts davon */
  commandKindOf(text: string): 'command' | 'note' | null {
    return commandKind(text, (t) => !!parseSlashCommand(t, this.state.skills, this.state.extensions.commands));
  }

  /**
   * Eingabe aus dem Eingabefeld: Slash-Befehl, #-Notiz oder Nachricht.
   * Während der Arbeit wird eine Nachricht eingesteuert (fließt beim nächsten Schritt ein);
   * mit `later` wartet sie, bis die Aufgabe fertig ist.
   */
  async submit(text: string, images: string[] = [], opts: { later?: boolean; attachments?: Attachment[] } = {}): Promise<void> {
    const attachments = opts.attachments ?? [];
    const plain = !images.length && !attachments.length;
    let trimmed = text.trim();
    if (!trimmed && plain) return;
    // Befehl oder Notiz mit Anhang: nicht als Nachricht senden (der Composer warnt schon vorher und behält die Eingabe)
    if (!plain && this.commandKindOf(trimmed)) {
      this.notice(COMMAND_WITH_ATTACHMENT_WARNING, 'warning');
      return;
    }
    if (!trimmed && attachments.length) trimmed = ATTACHMENT_ONLY_TEXT;
    if (trimmed.startsWith('/') && plain) {
      const cmd = parseSlashCommand(trimmed, this.state.skills, this.state.extensions.commands);
      if (cmd) {
        await this.runCommand(cmd);
        return;
      }
    }
    if (/^#(?!#)\s*\S/.test(trimmed) && plain) {
      try {
        const m = await this.call('quickMemory', { text: trimmed });
        if (m) this.notice(`Gemerkt: „${m.description}“. Ändern oder löschen kannst du es in den Einstellungen unter Gedächtnis.`, 'info');
      } catch (e) {
        this.notice(`Die Notiz konnte nicht gespeichert werden: ${(e as Error).message}`, 'error');
      }
      return;
    }
    const withContext = formatAttachments(await this.attachResources(trimmed), attachments) + officeContextBlock(this.officeContext()) + browserContextBlock(this.state.side.open && this.state.side.tab === 'browser' && this.state.view === 'work' ? this.state.browser : null);
    const display = withContext !== trimmed ? trimmed : undefined;
    const input: string | ContentPart[] = images.length
      ? [{ type: 'text', text: withContext || 'Siehe Bild.' }, ...images.map((url) => ({ type: 'image_url' as const, image_url: { url } }))]
      : withContext;
    await this.sendMessage(input, display, opts.later);
  }

  /** @server:uri-Erwähnungen von MCP-Ressourcen: Inhalt als Kontext anhängen */
  private async attachResources(text: string): Promise<string> {
    const res = this.state.extensions.resources;
    if (!res.length) return text;
    const found = res.filter((r) => text.includes(`@${r.server}:${r.uri}`));
    if (!found.length) return text;
    const parts: string[] = [];
    for (const r of found.slice(0, 5)) {
      try {
        const content = await this.call('readMcpResource', { server: r.server, uri: r.uri });
        parts.push(`<ressource server="${r.server}" uri="${r.uri}">\n${content.slice(0, 50_000)}\n</ressource>`);
      } catch (e) {
        this.notice(`${r.server}:${r.uri} konnte nicht gelesen werden: ${(e as Error).message}`, 'warning');
      }
    }
    return parts.length ? `${text}\n\n${parts.join('\n\n')}` : text;
  }

  async sendMessage(input: string | ContentPart[], display?: string, later = false): Promise<void> {
    if (this.state.view !== 'work') this.go('work');
    if (this.state.live.running) {
      if (!later) {
        const shown = display ?? (typeof input === 'string' ? input : (input.find((p) => p.type === 'text') as { text: string } | undefined)?.text ?? 'Bild');
        const ok = await this.call('steer', { input, display }).catch(() => false);
        if (ok) {
          this.set((s) => ({ steering: [...s.steering, shown] }));
          return;
        }
        if (this.state.live.running) {
          this.set((s) => ({ outbox: [...s.outbox, { input, display }] }));
          return;
        }
      } else {
        this.set((s) => ({ outbox: [...s.outbox, { input, display }] }));
        return;
      }
    }
    this.set((s) => ({ live: { ...s.live, running: true, status: null } }));
    try {
      await this.call('send', { input, display });
    } catch (e) {
      this.set({ live: { ...IDLE } });
      this.notice((e as Error).message, 'error');
    }
  }

  /** Arbeit im Worker, die selbst eine Agent-Runde startet (Befehle, /prüfen) */
  private async runAgentTask(fn: () => Promise<unknown>): Promise<void> {
    if (this.state.view !== 'work') this.go('work');
    if (this.state.live.running) {
      this.toast('Bitte warte, bis die aktuelle Aufgabe fertig ist, oder brich sie ab.', 'warning');
      return;
    }
    this.set((s) => ({ live: { ...s.live, running: true, status: null } }));
    try {
      await fn();
    } catch (e) {
      this.set({ live: { ...IDLE } });
      this.notice((e as Error).message, 'warning');
    }
  }

  private async flushOutbox(): Promise<void> {
    const [next, ...rest] = this.state.outbox;
    if (next === undefined) return;
    this.set({ outbox: rest });
    await this.sendMessage(next.input, next.display);
  }

  // ───────────────────────── Geplante Aufgaben ─────────────────────────

  private async startScheduler(): Promise<void> {
    this.set({ schedules: await this.scheduleStore.list().catch(() => []) });
    const tick = () => void this.scheduleTick();
    setInterval(tick, 30_000);
    document.addEventListener('visibilitychange', () => document.hidden || tick());
    tick();
  }

  async saveSchedule(d: ScheduleDraft): Promise<void> {
    const old = d.id ? this.state.schedules.find((t) => t.id === d.id) : undefined;
    const now = Date.now();
    const timingChanged = !old || old.time !== d.time || JSON.stringify(old.repeat) !== JSON.stringify(d.repeat) || (!old.enabled && d.enabled);
    const task: ScheduledTask = {
      ...d,
      id: old?.id ?? newScheduleId(),
      created: old?.created ?? now,
      lastRun: old?.lastRun,
      nextRun: timingChanged ? nextRunAfter(d.repeat, d.time, now) : old.nextRun,
    };
    this.set({ schedules: await this.scheduleStore.save(task) });
    this.clearScheduleIssue(task.id);
  }

  async setScheduleEnabled(id: string, enabled: boolean): Promise<void> {
    const t = this.state.schedules.find((x) => x.id === id);
    if (t) await this.saveSchedule({ ...t, enabled });
  }

  async deleteSchedule(id: string): Promise<void> {
    this.scheduleQueue = this.scheduleQueue.filter((q) => q.id !== id);
    this.set({ schedules: await this.scheduleStore.delete(id) });
    this.clearScheduleIssue(id);
  }

  /** Von Hand starten; der regelmäßige Termin bleibt, wie er ist */
  runScheduleNow(id: string): void {
    if (!this.scheduleQueue.some((q) => q.id === id)) this.scheduleQueue.push({ id, manual: true });
    if (this.state.live.running) this.toast('Startet, sobald die aktuelle Aufgabe fertig ist.');
    void this.runNextScheduled();
  }

  /** Ordner einer Aufgabe freigeben (braucht einen Klick, sonst lässt der Browser nicht fragen) */
  async grantScheduleFolder(id: string): Promise<void> {
    const t = this.state.schedules.find((x) => x.id === id);
    const recent = t?.folder ? await this.folderStore.get(t.folder.id) : undefined;
    if (!recent) {
      this.toast('Diesen Ordner kenne ich nicht mehr. Wähle ihn in der Aufgabe neu.', 'warning');
      return;
    }
    const { BrowserFs } = await import('@bh/fs/browser');
    if (await BrowserFs.ensurePermission(recent.handle, 'readwrite', true).catch(() => false)) {
      this.clearScheduleIssue(id);
      void this.scheduleTick();
    }
  }

  /** Braucht der Ordner der Aufgabe noch eine Freigabe? */
  async scheduleFolderNeedsGrant(t: ScheduledTask): Promise<boolean> {
    if (t.folder?.kind !== 'native' || this.state.folders.some((m) => m.id === t.folder!.id)) return false;
    const recent = await this.folderStore.get(t.folder.id);
    if (!recent) return true;
    const { BrowserFs } = await import('@bh/fs/browser');
    return !(await BrowserFs.ensurePermission(recent.handle, 'readwrite', false).catch(() => false));
  }

  private clearScheduleIssue(id: string): void {
    if (!(id in this.state.scheduleIssues)) return;
    const { [id]: _, ...rest } = this.state.scheduleIssues;
    this.set({ scheduleIssues: rest });
  }

  private async scheduleTick(): Promise<void> {
    if (this.state.phase !== 'ready') return;
    const now = Date.now();
    for (const t of this.state.schedules) {
      if (!t.enabled || t.nextRun > now || this.scheduleQueue.some((q) => q.id === t.id) || t.id in this.state.scheduleIssues) continue;
      if (isMissed(t, now) && !t.catchUp) {
        // verpasst und nicht nachholen: nur vermerken und auf den nächsten Termin setzen
        this.set({ schedules: await this.scheduleStore.save({ ...t, nextRun: nextRunAfter(t.repeat, t.time, now), lastRun: { at: t.nextRun, skipped: true } }) });
        continue;
      }
      this.scheduleQueue.push({ id: t.id });
    }
    await this.runNextScheduled();
  }

  /** Startet die nächste fällige Aufgabe, sobald nichts anderes läuft und nichts auf dich wartet */
  private async runNextScheduled(): Promise<void> {
    const s = this.state;
    if (this.scheduleStarting || s.phase !== 'ready' || s.live.running || s.pending.length || s.outbox.length) return;
    const item = this.scheduleQueue[0];
    if (!item) return;
    // Termine warten, solange Anhänge bereitliegen oder ein Dialog offen ist; der nächste Takt versucht es erneut
    if (!item.manual && (this.composerHasFiles || s.dialog)) return;
    const t = s.schedules.find((x) => x.id === item.id);
    if (!t) {
      this.scheduleQueue.shift();
      return void this.runNextScheduled();
    }
    this.scheduleStarting = true;
    try {
      if (t.folder && !(await this.mountScheduleFolder(t.folder))) {
        const issue = t.folder.kind === 'native' && !(await this.folderStore.get(t.folder.id)) ? 'Ordner nicht mehr bekannt' : 'Ordner braucht deine Freigabe';
        this.set((st) => ({ scheduleIssues: { ...st.scheduleIssues, [t.id]: issue } }));
        this.scheduleQueue.shift();
        this.toast(`„${t.name}“ wartet: ${issue}. Unter „Geplant“ kannst du ihn freigeben.`, 'warning');
        this.notify(`„${t.name}“ wartet auf die Freigabe des Ordners`);
        return;
      }
      const now = Date.now();
      const caughtUp = !item.manual && isMissed(t, now);
      await this.saveDocuments();
      const snap = await this.call('newSession', { mode: t.mode });
      this.applySnapshot(snap);
      // Von selbst gestartet: Seiten im Browser könnten gerade in Gebrauch sein
      await this.closeViews(!!item.manual);
      if (item.manual || this.state.view === 'start') this.go('work');
      if (!item.manual) {
        const updated = { ...t, nextRun: nextRunAfter(t.repeat, t.time, now), lastRun: { at: now, sessionId: snap.state.id, caughtUp } };
        this.set({ schedules: await this.scheduleStore.save(updated) });
      } else {
        this.set({ schedules: await this.scheduleStore.save({ ...t, lastRun: { at: now, sessionId: snap.state.id } }) });
      }
      this.scheduleQueue.shift();
      this.scheduledTitle = { sessionId: snap.state.id, name: t.name };
      this.notice(caughtUp ? `Geplante Aufgabe „${t.name}“, nachgeholt (Termin war ${new Date(t.nextRun).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })}).` : `Geplante Aufgabe „${t.name}“.`, 'info');
      this.set((st) => ({ live: { ...st.live, running: true, status: null } }));
      void this.call('send', { input: t.prompt, unattended: !item.manual }).catch((e) => {
        this.set({ live: { ...IDLE } });
        this.notice((e as Error).message, 'error');
      });
    } catch (e) {
      this.scheduleQueue.shift();
      this.toast(`„${t.name}“ konnte nicht starten: ${(e as Error).message}`, 'error');
    } finally {
      this.scheduleStarting = false;
    }
  }

  private async mountScheduleFolder(f: NonNullable<ScheduledTask['folder']>): Promise<boolean> {
    if (this.state.folders.some((m) => m.id === f.id)) return true;
    if (f.kind === 'demo') {
      this.set({ folders: await this.call('mountFolder', { id: 'demo', name: f.name, kind: 'demo' }) });
      return true;
    }
    const recent = await this.folderStore.get(f.id);
    if (!recent) return false;
    const { BrowserFs } = await import('@bh/fs/browser');
    if (!(await BrowserFs.ensurePermission(recent.handle, 'readwrite', false).catch(() => false))) return false;
    await this.mountNative(recent);
    return this.state.folders.some((m) => m.id === f.id);
  }

  // ───────────────────────── Benachrichtigungen ─────────────────────────

  /** Browser-Benachrichtigung, wenn der Tab im Hintergrund ist */
  notify(body: string): void {
    if (!this.state.settings.notifications || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    if (typeof document !== 'undefined' && !document.hidden) return;
    try {
      const n = new Notification('Browser Harness', { body, icon: '/icons/icon.svg', tag: 'bh-status' });
      n.onclick = () => {
        window.focus();
        n.close();
      };
    } catch {
      /* z. B. Richtlinie der IT */
    }
  }

  async enableNotifications(on: boolean): Promise<void> {
    if (on && typeof Notification !== 'undefined' && Notification.permission !== 'granted') {
      const p = await Notification.requestPermission();
      if (p !== 'granted') {
        this.toast('Der Browser erlaubt keine Benachrichtigungen für diese Seite.', 'warning');
        await this.updateSettings({ notifications: false }, false);
        return;
      }
    }
    await this.updateSettings({ notifications: on }, false);
  }

  // ───────────────────────── Weitere Sitzungsfunktionen ─────────────────────────

  async setThinking(mode: ThinkingMode): Promise<void> {
    await this.call('setThinking', { mode });
    await this.updateSettings({ thinking: mode }, false);
  }

  async fork(turn?: number, text?: string): Promise<void> {
    if (this.state.live.running) {
      this.toast('Abzweigen geht, sobald die aktuelle Aufgabe fertig ist.', 'warning');
      return;
    }
    try {
      const snap = await this.call('fork', { turn });
      this.applySnapshot(snap);
      this.go('work');
      this.notice(turn !== undefined ? 'Neue Sitzung abgezweigt – das Gespräch bis vor dieser Nachricht ist übernommen.' : 'Neue Sitzung abgezweigt – das bisherige Gespräch ist übernommen. Die ursprüngliche Sitzung bleibt unverändert.');
      if (text) this.insertIntoComposer(text);
    } catch (e) {
      this.toast((e as Error).message, 'error');
    }
  }

  /** Gespräch als Markdown herunterladen (ohne id: die aktuelle Sitzung) */
  async exportConversation(id?: string): Promise<void> {
    const other = id && id !== this.state.session.id ? id : undefined;
    const md = await this.call('exportMarkdown', other ? { id: other } : {});
    const title = other ? (this.state.sessions.find((m) => m.id === other)?.title ?? 'Sitzung') : this.state.session.title;
    const name = `${title.replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 60) || 'Sitzung'}.md`;
    const url = URL.createObjectURL(new Blob([md], { type: 'text/markdown;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    this.notice(`Gespräch als „${name}“ heruntergeladen.`);
  }

  overview(): Promise<Overview> {
    return this.call('overview', {});
  }

  contextBreakdown() {
    return this.call('contextBreakdown', {});
  }

  async editRule(scope: 'user' | 'workspace', kind: 'allow' | 'ask' | 'deny', rule: string, remove = false): Promise<Overview> {
    const o = await this.call('editRule', { scope, kind, rule, remove });
    if (scope === 'user') await this.updateSettings({ userRules: o.rules.user }, false);
    return o;
  }

  stopJob(id: string): void {
    void this.call('jobStop', { id });
  }

  finishJob(id: string): void {
    void this.call('jobFinish', { id });
  }

  removeFromOutbox(i: number): void {
    this.set((s) => ({ outbox: s.outbox.filter((_, k) => k !== i) }));
  }

  abort(): void {
    if (!this.state.live.running && !this.state.index) return;
    this.set({ outbox: [] });
    void this.call('abort', {});
  }

  async setMode(mode: PermissionMode): Promise<void> {
    await this.call('setMode', { mode });
    this.set((s) => ({ session: { ...s.session, mode } }));
  }

  async setModel(modelId: string): Promise<void> {
    if (this.state.live.running) {
      this.toast('Das Modell lässt sich wechseln, sobald die aktuelle Aufgabe fertig ist.', 'warning');
      return;
    }
    await this.call('setModel', { modelId });
    await this.updateSettings({ modelId }, false);
  }

  // ───────────────────────── Zurückspulen ─────────────────────────

  rewindPreview(turn: number) {
    return this.call('rewindPreview', { turn });
  }

  async rewind(turn: number, files: boolean, conversation: boolean): Promise<string | null> {
    try {
      const start = this.state.session.turns.find((t) => t.turn === turn);
      const turnText = start?.text ?? '';
      // Anhänge kommen nicht mit ins Eingabefeld zurück: darauf hinweisen statt sie still fallen zu lassen
      const userMsg = start ? this.state.session.messages[start.index] : undefined;
      const lostAttachments = conversation && userMsg?.role === 'user' ? attachmentNames(textOf(userMsg)) : [];
      const r = await this.call('rewind', { turn, files, conversation });
      this.set({ session: sessionFromSnapshot(r.session), live: { ...IDLE }, notices: [], dialog: null });
      if (conversation) this.insertIntoComposer(lostAttachments.length && turnText === ATTACHMENT_ONLY_TEXT ? '' : turnText);
      const parts = [files ? (r.restored.length ? `${r.restored.length} Datei${r.restored.length === 1 ? '' : 'en'} wiederhergestellt` : 'Keine Dateien zu ändern') : 'Dateien unverändert', conversation ? 'Gespräch zurückgesetzt' : 'Gespräch unverändert'];
      const reattach = reattachMessage(lostAttachments);
      const lines = [...r.warnings, ...(reattach ? [reattach] : [])];
      this.notice(`Zurückgespult: ${parts.join(', ')}.${lines.length ? `\n${lines.join('\n')}` : ''}`, lines.length ? 'warning' : 'info');
      const changes = await this.call('sessionChanges', { full: false }).catch(() => []);
      this.set({ changed: Object.fromEntries(changes.map((c) => [c.path, true as const])), filesVersion: this.state.filesVersion + 1 });
      void this.reloadTree();
      return null;
    } catch (e) {
      return (e as Error).message;
    }
  }

  // ───────────────────────── Slash-Befehle ─────────────────────────

  async compact(instructions?: string): Promise<void> {
    if (this.state.live.running) {
      this.toast('Bitte warte, bis die aktuelle Aufgabe fertig ist.', 'warning');
      return;
    }
    this.set((st) => ({ live: { ...st.live, status: 'Gesprächsverlauf wird zusammengefasst …' } }));
    try {
      const snap = await this.call('compact', { instructions: instructions || undefined });
      this.set({ session: sessionFromSnapshot(snap), live: { ...IDLE } });
    } catch (e) {
      this.set({ live: { ...IDLE } });
      this.notice((e as Error).message, 'warning');
    }
  }

  async runCommand(cmd: NonNullable<ReturnType<typeof parseSlashCommand>>): Promise<void> {
    if (cmd.kind === 'skill' || cmd.kind === 'command') {
      const name = cmd.kind === 'skill' ? cmd.skill : cmd.command;
      await this.runAgentTask(() => this.call('runCommand', { name, args: cmd.args }));
      return;
    }
    if (cmd.kind === 'unknown') {
      this.notice(`Den Befehl „/${cmd.name}“ kenne ich nicht. Mit **/hilfe** siehst du alle Befehle.`, 'warning', true);
      return;
    }
    const s = this.state;
    switch (cmd.name) {
      case 'neu':
        await this.newSession();
        return;
      case 'plan': {
        const on = s.session.mode !== 'plan';
        await this.setMode(on ? 'plan' : this.state.settings.defaultMode);
        this.notice(on ? 'Planmodus ist an: Ich sehe mir alles an und lege dir zuerst einen Plan vor.' : `Planmodus ist aus (${MODE_LABELS[this.state.settings.defaultMode]}).`);
        if (on && cmd.args) await this.sendMessage(cmd.args);
        return;
      }
      case 'modus': {
        const m = MODE_ALIASES[cmd.args.toLowerCase()];
        if (!cmd.args) {
          this.notice(`Aktueller Modus: **${MODE_LABELS[s.session.mode]}**. Wechseln mit \`/modus lesen\`, \`/modus fragen\`, \`/modus auto\` oder \`/modus plan\` – oder unten in der Statuszeile.`, 'info', true);
          return;
        }
        if (!m) {
          this.notice(`Unbekannter Modus „${cmd.args}“. Möglich sind: lesen, fragen, auto, plan.`, 'warning');
          return;
        }
        await this.setMode(m);
        this.notice(`Modus: ${MODE_LABELS[m]}.`);
        return;
      }
      case 'komprimieren':
        await this.compact(cmd.args || undefined);
        return;
      case 'zurück':
        if (!s.session.turns.length) {
          this.notice('Es gibt noch keinen Schritt, zu dem ich zurückkehren könnte.');
          return;
        }
        this.openDialog({ type: 'rewind-list' });
        return;
      case 'init':
        if (!s.folders.length) {
          this.notice('Für /init brauche ich einen freigegebenen Ordner.', 'warning');
          return;
        }
        await this.sendMessage(INIT_PROMPT);
        return;
      case 'ordner':
        await this.pickFolder();
        return;
      case 'gedächtnis':
        this.go('settings');
        setTimeout(() => document.getElementById('gedaechtnis')?.scrollIntoView({ behavior: 'smooth' }), 50);
        return;
      case 'skills':
        this.openDialog({ type: 'skills' });
        return;
      case 'stil': {
        const map: Record<string, OutputStyle> = { standard: 'standard', kurz: 'kurz', knapp: 'kurz', erklaerend: 'erklaerend', erklärend: 'erklaerend', ausfuehrlich: 'erklaerend', ausführlich: 'erklaerend' };
        const custom = s.extensions.styles.find((x) => x.name.toLowerCase() === cmd.args.toLowerCase());
        const style = custom?.name ?? map[cmd.args.toLowerCase()];
        if (!style) {
          const names = ['standard', 'kurz', 'erklaerend', ...s.extensions.styles.map((x) => x.name)];
          this.notice(`Ausgabestil: **${styleLabel(s.settings.outputStyle)}**. Wechseln mit ${names.map((n) => `\`/stil ${n}\``).join(', ')}.`, 'info', true);
          return;
        }
        await this.updateSettings({ outputStyle: style });
        this.notice(`Ausgabestil: ${styleLabel(style)}.`);
        return;
      }
      case 'kosten': {
        const u = s.session.usage;
        const pct = s.session.contextWindow ? Math.round((s.session.contextTokens / s.session.contextWindow) * 100) : 0;
        const quota = quotaLine(s.quota);
        this.notice(
          `**Verbrauch dieser Sitzung**\n\n- Anfragen ans Modell: ${u.requests}\n- Eingabe: ${formatTokens(u.promptTokens)} Token${u.cachedTokens ? ` (davon ${formatTokens(u.cachedTokens)} aus dem Zwischenspeicher)` : ''}\n- Ausgabe: ${formatTokens(u.completionTokens)} Token\n- Kontext zuletzt: ${formatTokens(s.session.contextTokens)} von ${formatTokens(s.session.contextWindow)} Token (${pct} %)${quota ? `\n\n${quota}` : ''}`,
          'info',
          true,
        );
        return;
      }
      case 'index':
        if (!s.config?.features.embeddings) {
          this.notice('Die Inhaltssuche ist auf diesem Server nicht eingerichtet (kein Embedding-Modell). Die normale Suche funktioniert trotzdem.', 'warning');
          return;
        }
        if (!s.folders.length) {
          this.notice('Gib zuerst einen Ordner frei.', 'warning');
          return;
        }
        this.set({ index: { done: 0, total: 0 } });
        void this.call('buildIndex', {}).catch(() => undefined);
        return;
      case 'hilfe':
        this.go('help');
        return;
      case 'kontext':
      case 'befehle':
      case 'agenten':
      case 'hooks':
      case 'rechte':
      case 'mcp':
      case 'aufgaben':
        this.openDialog({ type: 'overview', what: cmd.name });
        return;
      case 'export':
        if (!s.session.messages.length) {
          this.notice('Es gibt noch nichts zu exportieren.');
          return;
        }
        this.openDialog({ type: 'share' });
        return;
      case 'abzweigen':
        if (!s.session.messages.length) {
          this.notice('Es gibt noch kein Gespräch zum Abzweigen.');
          return;
        }
        await this.fork();
        return;
      case 'recherche':
        if (!cmd.args) {
          this.notice('Schreib deine Frage dahinter, z. B. `/recherche Welche Fristen gelten für die E-Rechnung?`. Kürzer oder länger geht mit `/recherche kurz: …` bzw. `gründlich: …`, eine abgebrochene Recherche setzt `/recherche weiter` fort.', 'info', true);
          this.insertIntoComposer('/recherche ');
          return;
        }
        await this.runAgentTask(() => this.call('research', { args: cmd.args }));
        return;
      case 'prüfen':
        await this.runAgentTask(() => this.call('review', {}));
        return;
      case 'denken': {
        const map: Record<string, ThinkingMode> = { an: 'on', ein: 'on', on: 'on', aus: 'off', off: 'off', auto: 'auto', automatisch: 'auto' };
        const mode = cmd.args ? map[cmd.args.toLowerCase()] : s.settings.thinking === 'on' ? 'off' : 'on';
        if (!mode) {
          this.notice('Möglich sind: `/denken an`, `/denken aus`, `/denken auto`.', 'warning', true);
          return;
        }
        await this.setThinking(mode);
        this.notice(`${THINKING_LABELS[mode]}.${mode === 'auto' ? ' Ich denke gründlich nach, wenn du es verlangst („denk gründlich nach“).' : ''}`);
        return;
      }
      case 'modell': {
        const models = s.config?.models ?? [];
        const q = cmd.args.toLowerCase();
        const m = q ? models.find((x) => x.id.toLowerCase() === q || x.label.toLowerCase() === q) ?? models.find((x) => x.id.toLowerCase().includes(q) || x.label.toLowerCase().includes(q)) : undefined;
        if (!m) {
          this.notice(`Modell: **${models.find((x) => x.id === s.session.modelId)?.label ?? s.session.modelId}**. Verfügbar: ${models.map((x) => `\`${x.id}\``).join(', ')}.`, 'info', true);
          return;
        }
        await this.setModel(m.id);
        this.notice(`Modell: ${m.label}.`);
        return;
      }
      case 'umbenennen':
        if (!cmd.args) {
          this.notice('Bitte einen Titel angeben, z. B. `/umbenennen Angebot Müller`.', 'warning', true);
          return;
        }
        if (!s.session.messages.length) {
          this.notice('Die Sitzung ist noch leer; sie bekommt ihren Titel mit der ersten Nachricht.');
          return;
        }
        await this.renameSession(s.session.id, cmd.args);
        this.notice(`Sitzung heißt jetzt „${cmd.args}“.`);
        return;
    }
  }

  // ───────────────────────── Einstellungen ─────────────────────────

  async updateSettings(patch: Partial<Settings>, pushToWorker = true): Promise<void> {
    const prev = this.state.settings;
    const next = { ...prev, ...patch };
    this.set({ settings: next });
    if ('theme' in patch) this.applyTheme();
    const remoteOk = await this.settingsStore.save(next, prev);
    this.set({ settingsRemoteOk: remoteOk });
    if (pushToWorker && this.peer) {
      const workerPatch: Record<string, unknown> = {};
      for (const k of ['defaultMode', 'outputStyle', 'officeDesign', 'personalInstructions', 'personalSkills', 'modelId'] as const) if (k in patch) workerPatch[k] = next[k];
      if (Object.keys(workerPatch).length) {
        const r = await this.call('configure', workerPatch);
        this.set({ skills: r.skills });
      }
    }
  }

  memoryList() {
    return this.call('memoryList', {});
  }
  memorySave(e: { name: string; description: string; content: string }) {
    return this.call('memorySave', e);
  }
  memoryDelete(name: string) {
    return this.call('memoryDelete', { name });
  }

  // ───────────────────────── Wissen ─────────────────────────

  async loadKnowledge(): Promise<void> {
    if (this.state.config && !this.state.config.features.knowledge) {
      this.set({ knowledge: { bases: [], status: 'unavailable', error: 'Wissenssammlungen sind auf diesem Server abgeschaltet.' } });
      return;
    }
    this.set((s) => ({ knowledge: { ...s.knowledge, status: s.knowledge.bases.length ? 'ready' : 'loading' } }));
    try {
      const { bases } = await this.gateway.knowledgeBases();
      this.set({ knowledge: { bases, status: 'ready' } });
      if (this.peer) await this.call('configure', { knowledgeBases: bases.map(({ id, name, description, myRole }) => ({ id, name, description, myRole })) });
    } catch (e) {
      const unavailable = e instanceof GatewayError && (e.status === 404 || e.status === 501);
      this.set({
        knowledge: {
          bases: [],
          status: unavailable ? 'unavailable' : 'error',
          error: unavailable ? 'Wissenssammlungen sind auf diesem Server noch nicht verfügbar.' : `Das Wissen konnte nicht geladen werden: ${(e as Error).message}`,
        },
      });
    }
  }

  readonly knowledgeUploader = new KnowledgeUploader({
    get: () => this.state.knowledgeUploads,
    set: (knowledgeUploads) => this.set({ knowledgeUploads }),
    existing: async (baseId) => (await this.gateway.knowledgeFiles(baseId)).files.map((f) => f.name),
    read: async (id, file, signal) => {
      // Vor dem Laden in den Arbeitsspeicher prüfen
      if (file.size > KNOWLEDGE_FILE_LIMITS.maxBytes) throw new Error(`Die Datei ist zu groß (höchstens ${KNOWLEDGE_FILE_LIMITS.maxBytes / 1024 / 1024} MB).`);
      const data = await file.arrayBuffer().catch(() => {
        throw new Error('Die Datei lässt sich nicht öffnen. Wurde sie verschoben oder geändert?');
      });
      if (!this.peer) throw new Error('Der Agent ist nicht gestartet.');
      return this.peer.call('readKnowledgeFile', { id, name: file.name, data }, { transfer: [data], signal });
    },
    save: async (baseId, input, signal) => {
      try {
        await this.gateway.saveKnowledgeFile(baseId, input, signal);
        return 'saved';
      } catch (e) {
        if (e instanceof GatewayError && e.type === 'file_exists') return 'exists';
        throw e;
      }
    },
    saved: () => void this.loadKnowledge(),
  });

  uploadKnowledge(baseId: string, files: File[], rejected?: { name: string; reason: string }[]): Promise<void> {
    return this.knowledgeUploader.add(baseId, files, rejected);
  }

  /** „Als Wissen speichern“ (aus dem Chat oder dem Dateibaum) */
  async openKnowledgeSaveForFile(path: string): Promise<void> {
    const title = (path.split('/').pop() ?? path).replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
    this.openDialog({ type: 'knowledge-save', title, content: '', source: `Datei: ${path}`, loading: true });
    if (this.state.knowledge.status !== 'ready') void this.loadKnowledge();
    try {
      const { text } = await this.extractText(path);
      const d = this.state.dialog;
      if (d?.type === 'knowledge-save' && d.source === `Datei: ${path}`) this.openDialog({ ...d, content: text.trim(), loading: false });
    } catch (e) {
      const d = this.state.dialog;
      if (d?.type === 'knowledge-save') this.openDialog({ ...d, loading: false, error: (e as Error).message });
    }
  }

  openKnowledgeSaveForText(content: string): void {
    const firstLine = content.split('\n').find((l) => l.trim())?.replace(/^#+\s*/, '').trim() ?? 'Notiz';
    if (this.state.knowledge.status !== 'ready') void this.loadKnowledge();
    this.openDialog({ type: 'knowledge-save', title: firstLine.slice(0, 80), content, source: `Gespräch: ${this.state.session.title}` });
  }

  // ───────────────────────── Sonstiges ─────────────────────────

  get isAdmin(): boolean {
    return !!this.state.user?.roles.includes('admin');
  }

  /** Für Tests und Vorführungen */
  get rpc() {
    return this.peer;
  }

  logout(): void {
    this.serverBrowser.hide();
    location.href = this.gateway.logoutUrl();
  }
}

export const app = new AppController();
