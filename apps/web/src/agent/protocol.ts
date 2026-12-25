/**
 * Vertrag zwischen Oberfläche (Hauptthread) und Agent-Worker.
 * Nur Typen – beide Seiten importieren diese Datei.
 */
import type {
  AgentEvent,
  DesignName,
  MemoryEntry,
  OfficeView,
  OutputStyle,
  PermissionDecision,
  PermissionMode,
  PermissionRequest,
  PlanApproval,
  Question,
  ResearchPlanDecision,
  ResearchPlanRequest,
  WorkspaceTrustRequest,
  SessionState,
  ToolCallView,
  ToolResultView,
} from '@bh/agent-core';
import type { FileStat } from '@bh/fs';
import type { ReadDocument } from '../state/features/knowledge-files';
import type { AgentDef, AssistantDef, CommandDef, ContentPart, GatewayConfig, HookDef, KnowledgeBase, McpResourceInfo, OutputStyleDef, PermissionRuleSet, Skill, SkillInfo } from '@bh/model-client';
import type { ContextBreakdown, JobView, Services, ThinkingMode } from '@bh/agent-core';

export type FolderKind = 'native' | 'upload' | 'demo';

/** Ein eingebundener Arbeitsordner */
export interface MountedFolder {
  /** Stabile ID (für zuletzt genutzte Ordner und Sitzungen) */
  id: string;
  /** Name im MountFs (Präfix bei mehreren Ordnern) */
  name: string;
  kind: FolderKind;
  readOnly?: boolean;
}

export interface UploadedFile {
  path: string;
  data: ArrayBuffer;
  mtime: number;
}

/** Ein Werkzeugaufruf mit Ergebnis, wie ihn die Oberfläche darstellt */
export interface ToolEntry {
  id: string;
  call?: ToolCallView;
  result?: ToolResultView;
  startedAt?: number;
  /** Unteragent (bei Task): eigene Werkzeugaufrufe und laufender Text */
  sub?: { description: string; tools: ToolEntry[]; text?: string; done?: boolean };
}

export interface SessionMeta {
  id: string;
  title: string;
  created: number;
  updated: number;
  folders: { id: string; name: string; kind: FolderKind }[];
  /** Erste Nutzernachricht (für die Suche) */
  preview?: string;
  messageCount: number;
  /** Organisation in der Seitenleiste */
  pinned?: boolean;
  archived?: boolean;
  folderId?: string;
}

/** Ordner für Sitzungen (nur zur Ordnung in der Seitenleiste) */
export interface SessionFolder {
  id: string;
  name: string;
  created: number;
}

export interface SessionSearchHit {
  id: string;
  title: string;
  updated: number;
  /** Ausschnitt rund um den Treffer */
  snippet: string;
  archived?: boolean;
}

/** Gespeicherte Sitzung */
export interface SessionRecord {
  state: SessionState;
  tools: Record<string, ToolEntry>;
  folders: { id: string; name: string; kind: FolderKind }[];
}

export interface SessionSnapshot extends SessionRecord {
  contextWindow: number;
  running: boolean;
  /** Temporärer Chat: wird nicht gespeichert */
  temporary?: boolean;
}

export interface RuntimeSettings {
  defaultMode: PermissionMode;
  outputStyle: OutputStyle;
  /** Bevorzugte eingebaute Office-Gestaltung ('' = Automatisch) */
  officeDesign?: DesignName | '';
  modelId: string;
  /** Modell für den Planmodus ('' = Vorgabe der Firma) */
  planModelId: string;
  thinking: ThinkingMode;
  personalInstructions: string;
  personalSkills: Skill[];
  personalCommands: CommandDef[];
  personalAgents: AgentDef[];
  personalStyles: OutputStyleDef[];
  /** Persönliche Berechtigungsregeln */
  userRules: PermissionRuleSet;
  /** Ordner-Einstellungen, denen der Nutzer vertraut */
  trustedFolders?: string[];
  knowledgeBases: Pick<KnowledgeBase, 'id' | 'name' | 'description' | 'myRole'>[];
  /** Verfügbare Assistenten (Firma, Abteilung, eigene) */
  assistants: AssistantDef[];
}

/** Ein Slash-Befehl für die Vervollständigung (eigener Befehl oder MCP-Prompt) */
export interface CommandEntry {
  name: string;
  description: string;
  argumentHint?: string;
  source: 'company' | 'workspace' | 'personal' | 'mcp';
}

/** Kanal zwischen den Tabs: Hier hat sich jemand angemeldet, bitte prüfen, ob ihr noch zu eurem Nutzer gehört */
export const USER_CHANNEL = 'bh-nutzer';

export interface ExtensionsInfo {
  commands: CommandEntry[];
  agents: { name: string; description: string; source: string; tools?: string[]; model?: string }[];
  styles: { name: string; description: string; source: string }[];
  /** MCP-Ressourcen für @server:uri */
  resources: (McpResourceInfo & { server: string })[];
}

export interface Overview {
  hooks: (HookDef & { source: string })[];
  rules: { company: PermissionRuleSet; user: PermissionRuleSet; workspace: PermissionRuleSet; session: PermissionRuleSet };
  /** Ordner, in den Ordnerregeln geschrieben werden */
  workspaceRulesFile: string | null;
  /** Ordner, deren Erlaubnisse und Hooks mangels Vertrauen nicht gelten */
  untrustedFolders: string[];
  mcp: { name: string; description: string; tools: { name: string; description: string; deferred: boolean }[]; resources: { uri: string; name: string }[]; prompts: { name: string; description: string }[] }[];
  jobs: JobView[];
  activeTools: number;
  deferredTools: number;
}

export interface InitArgs {
  config: GatewayConfig;
  settings: RuntimeSettings;
  demo?: boolean;
  /** Pfad der Pyodide-Distribution */
  pyodideURL: string;
  /** URL des pdf.js-Workers */
  pdfWorkerSrc: string;
}

export interface InitResult {
  session: SessionSnapshot;
  sessions: SessionMeta[];
  folders: MountedFolder[];
  skills: SkillInfo[];
  extensions: ExtensionsInfo;
  warnings: string[];
}

export interface FileChange {
  path: string;
  change: 'created' | 'modified' | 'deleted' | 'moved';
  /** bei moved: Ziel */
  to?: string;
  before?: string;
  after?: string;
  binary?: boolean;
  /** Office-Datei, deren Text gleich blieb (nur Gestaltung oder Objekte geändert) */
  formatOnly?: boolean;
  /** keine Sicherung (zu groß) */
  noBackup?: boolean;
}

export type PreviewData =
  | { kind: 'text'; path: string; text: string; language?: string; truncated?: boolean; size: number }
  | { kind: 'markdown'; path: string; text: string; size: number }
  | { kind: 'image'; path: string; dataUrl: string; size: number }
  | { kind: 'pdf'; path: string; pages: { page: number; dataUrl: string }[]; pageCount: number; text?: string; size: number }
  | { kind: 'document'; path: string; format: string; markdown: string; sheets?: { name: string; rows: number; cols: number }[]; size: number; warnings?: string[] }
  /** Live-Ansicht; data = Word-Datei, die die Oberfläche selbst zeichnet */
  | { kind: 'office'; path: string; size: number; view: OfficeView; data?: ArrayBuffer }
  | { kind: 'html'; path: string; html: string; size: number }
  | { kind: 'binary'; path: string; size: number; message: string }
  | { kind: 'missing'; path: string };

export interface IndexProgressInfo {
  done: number;
  total: number;
  current?: string;
  finished?: boolean;
  result?: { indexed: number; pending: number; removed: number };
  error?: string;
}

/** Methoden des Workers (Aufruf aus der Oberfläche) */
export interface WorkerApi {
  init(arg: InitArgs): Promise<InitResult>;
  configure(arg: Partial<RuntimeSettings>): Promise<{ skills: SkillInfo[] }>;
  mountFolder(arg: { id: string; name: string; kind: FolderKind; handle?: FileSystemDirectoryHandle; files?: UploadedFile[] }): Promise<MountedFolder[]>;
  unmountFolder(arg: { id: string }): Promise<MountedFolder[]>;
  listDir(arg: { path: string }): Promise<FileStat[]>;
  listFiles(arg: { limit?: number }): Promise<{ paths: string[]; truncated: boolean }>;
  /** unattended: geplante Aufgabe ohne Nutzer (Pflicht-Rückfragen werden abgelehnt) */
  send(arg: { input: string | ContentPart[]; display?: string; unattended?: boolean }): Promise<void>;
  /** Nachricht während der Arbeit einsteuern; false, wenn der Agent nicht (mehr) arbeitet */
  steer(arg: { input: string | ContentPart[]; display?: string }): boolean;
  /** Eigener Befehl, MCP-Prompt oder Skill */
  runCommand(arg: { name: string; args: string }): Promise<void>;
  setThinking(arg: { mode: ThinkingMode }): void;
  contextBreakdown(arg: Record<string, never>): Promise<ContextBreakdown>;
  /** Gespräch als Markdown (ohne id: die aktuelle Sitzung) */
  exportMarkdown(arg: { id?: string }): Promise<string>;
  fork(arg: { turn?: number }): Promise<SessionSnapshot>;
  review(arg: Record<string, never>): Promise<void>;
  quickMemory(arg: { text: string }): Promise<{ name: string; description: string } | null>;
  overview(arg: Record<string, never>): Promise<Overview>;
  editRule(arg: { scope: 'user' | 'workspace'; kind: 'allow' | 'ask' | 'deny'; rule: string; remove?: boolean }): Promise<Overview>;
  jobStop(arg: { id: string }): boolean;
  /** Recherche „Jetzt abschließen“ */
  jobFinish(arg: { id: string }): boolean;
  /** /recherche <Frage> | weiter */
  research(arg: { args: string }): Promise<void>;
  readMcpResource(arg: { server: string; uri: string }): Promise<string>;
  abort(arg: Record<string, never>): void;
  setMode(arg: { mode: PermissionMode }): void;
  setModel(arg: { modelId: string }): void;
  newSession(arg: { mode?: PermissionMode; temporary?: boolean; assistantId?: string }): Promise<SessionSnapshot>;
  regenerate(arg: { turn?: number; revertFiles: boolean }): Promise<void>;
  editAndResend(arg: { turn: number; text: string; revertFiles: boolean }): Promise<void>;
  switchVersion(arg: { turn: number; n: number }): SessionSnapshot;
  setAssistant(arg: { id: string | null }): SessionSnapshot;
  setTemporary(arg: { temporary: boolean }): Promise<SessionSnapshot>;
  updateSessionMeta(arg: { id: string; pinned?: boolean; archived?: boolean; folderId?: string | null }): Promise<SessionMeta[]>;
  sessionFolders(arg: Record<string, never>): Promise<SessionFolder[]>;
  saveSessionFolder(arg: { id?: string; name: string }): Promise<SessionFolder[]>;
  deleteSessionFolder(arg: { id: string }): Promise<{ folders: SessionFolder[]; sessions: SessionMeta[] }>;
  searchSessions(arg: { query: string }): Promise<SessionSearchHit[]>;
  loadSession(arg: { id: string }): Promise<SessionSnapshot>;
  deleteSession(arg: { id: string }): Promise<SessionMeta[]>;
  pruneSessions(arg: { days: number }): Promise<{ deleted: number; sessions: SessionMeta[] }>;
  renameSession(arg: { id: string; title: string }): Promise<SessionMeta[]>;
  listSessions(arg: Record<string, never>): Promise<SessionMeta[]>;
  rewindPreview(arg: { turn: number }): Promise<{ paths: string[]; conversationExact: boolean }>;
  rewind(arg: { turn: number; files: boolean; conversation: boolean }): Promise<{ restored: string[]; warnings: string[]; session: SessionSnapshot }>;
  compact(arg: { instructions?: string }): Promise<SessionSnapshot>;
  sessionChanges(arg: { full?: boolean }): Promise<FileChange[]>;
  preview(arg: { path: string }): Promise<PreviewData>;
  previewPdfPages(arg: { path: string; from: number; to: number }): Promise<{ page: number; dataUrl: string }[]>;
  extractText(arg: { path: string }): Promise<{ text: string; kind: string }>;
  readFile(arg: { path: string }): Promise<ArrayBuffer>;
  /** Datei im Arbeitsordner sichern (z. B. Download aus dem Server-Browser); liefert den tatsächlichen Pfad */
  saveFile(arg: { path: string; data: ArrayBuffer }): Promise<string>;
  exportPdf(arg: { path: string }): Promise<ArrayBuffer>;
  buildIndex(arg: Record<string, never>): Promise<{ indexed: number; pending: number; removed: number }>;
  memoryList(arg: Record<string, never>): Promise<MemoryEntry[]>;
  memorySave(arg: { name: string; description: string; content: string }): Promise<MemoryEntry[]>;
  memoryDelete(arg: { name: string }): Promise<MemoryEntry[]>;
  /** Text aus einer angehängten Fremddatei gewinnen (Puffer wird übertragen) */
  extractUpload(arg: { name: string; data: ArrayBuffer }): Promise<{ text: string; kind: string; truncated: boolean; pages?: number }>;
  /** Datei für eine Wissenssammlung vollständig lesen, Scans mit Texterkennung (Puffer wird übertragen, abbrechbar) */
  readKnowledgeFile(arg: { id: string; name: string; data: ArrayBuffer }): Promise<ReadDocument>;
  /** Antwort als Word- oder PDF-Datei erzeugen */
  renderDocument(arg: { format: 'docx' | 'pdf'; markdown: string; title?: string }): Promise<ArrayBuffer>;
  /** Inhalt der Sitzungsdatei (ohne id: die aktuelle Sitzung) */
  exportSession(arg: { id?: string; withSteps: boolean }): Promise<string>;
  /** Sitzungsdatei als neue lokale Sitzung anlegen und öffnen */
  importSession(arg: { json: string }): Promise<SessionSnapshot>;
  officeOpen(arg: { path: string; dark: boolean }): Promise<OfficeSession>;
  /** copy = nach einem Konflikt als neue Datei neben dem Original sichern */
  officeSave(arg: { path: string; copy?: boolean; byAgent?: boolean }): Promise<{ result: OfficeSaveResult; path: string }>;
  officeClose(arg: { path: string; id?: string }): Promise<void>;
  /** Prüft, ob offene Dokumente außerhalb geändert wurden */
  officeCheck(arg: Record<string, never>): Promise<void>;
}

/** Methoden der Oberfläche (Rückfragen aus dem Worker) */
export interface HostApi {
  requestPermission(arg: PermissionRequest): Promise<PermissionDecision>;
  askUser(arg: { questions: Question[] }): Promise<string[][]>;
  approvePlan(arg: { plan: string }): Promise<PlanApproval>;
  approveResearch(arg: ResearchPlanRequest): Promise<ResearchPlanDecision>;
  trustWorkspace(arg: WorkspaceTrustRequest): Promise<boolean>;
  /** Ungesicherte Eingaben aus dem Office-Editor sichern; close = danach alle Dokumente schließen */
  officeFlush(arg: { close?: boolean }): Promise<void>;
  /** Skript im offenen Dokument ausführen; null = nicht offen bzw. Editor nicht nutzbar */
  officeRun(arg: { path: string; code: string; open: boolean }): Promise<{ result: unknown; changed: boolean } | null>;
  /** Folie (ab 1) im offenen Editor zeigen */
  officeShowSlide(arg: { path: string; slide: number }): Promise<void>;
  /** SVG rendern (im Worker geht das nicht) */
  drawSvg(arg: { svg: string; width: number; background?: string }): ReturnType<NonNullable<Services['drawSvg']>>;
}

export interface OfficeSession {
  id: string;
  /** Adresse der Editor-Bibliothek */
  script: string;
  config: Record<string, unknown>;
  /** Skript, das die Auswahl des Nutzers liefert */
  selection: string;
}

/** conflict = die Datei wurde inzwischen von einem anderen Programm geändert, nichts überschrieben */
export type OfficeSaveResult = 'saved' | 'unchanged' | 'conflict';

export type WorkerEvent =
  | { type: 'agent'; event: AgentEvent }
  | { type: 'session'; session: SessionSnapshot }
  | { type: 'sessions'; sessions: SessionMeta[] }
  | { type: 'folders'; folders: MountedFolder[] }
  | { type: 'files_changed'; paths: string[] }
  /** Eine im Office-Editor offene Datei hat jetzt einen anderen Inhalt als der Editor */
  | { type: 'office_changed'; path: string }
  | { type: 'index'; progress: IndexProgressInfo }
  /** Texterkennung einer Datei fürs Wissen: Seite done von total */
  | { type: 'knowledge_ocr'; id: string; done: number; total: number }
  | { type: 'skills'; skills: SkillInfo[] }
  | { type: 'extensions'; extensions: ExtensionsInfo }
  | { type: 'warning'; message: string };
