/**
 * Vertrag zwischen Oberfläche (Hauptthread) und Agent-Worker.
 * Nur Typen – beide Seiten importieren diese Datei.
 */
import type {
  AgentEvent,
  MemoryEntry,
  OutputStyle,
  PermissionDecision,
  PermissionMode,
  PermissionRequest,
  PlanApproval,
  Question,
  SessionState,
  ToolCallView,
  ToolResultView,
} from '@bh/agent-core';
import type { FileStat } from '@bh/fs';
import type { ContentPart, GatewayConfig, KnowledgeBase, Skill, SkillInfo } from '@bh/model-client';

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
}

export interface RuntimeSettings {
  defaultMode: PermissionMode;
  outputStyle: OutputStyle;
  modelId: string;
  personalInstructions: string;
  personalSkills: Skill[];
  knowledgeBases: Pick<KnowledgeBase, 'id' | 'name' | 'description' | 'myRole'>[];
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
  /** keine Sicherung (zu groß) */
  noBackup?: boolean;
}

export type PreviewData =
  | { kind: 'text'; path: string; text: string; language?: string; truncated?: boolean; size: number }
  | { kind: 'markdown'; path: string; text: string; size: number }
  | { kind: 'image'; path: string; dataUrl: string; size: number }
  | { kind: 'pdf'; path: string; pages: { page: number; dataUrl: string }[]; pageCount: number; text?: string; size: number }
  | { kind: 'document'; path: string; format: string; markdown: string; sheets?: { name: string; rows: number; cols: number }[]; size: number; warnings?: string[] }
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
  send(arg: { input: string | ContentPart[] }): Promise<void>;
  abort(arg: Record<string, never>): void;
  setMode(arg: { mode: PermissionMode }): void;
  setModel(arg: { modelId: string }): void;
  newSession(arg: { mode?: PermissionMode }): Promise<SessionSnapshot>;
  loadSession(arg: { id: string }): Promise<SessionSnapshot>;
  deleteSession(arg: { id: string }): Promise<SessionMeta[]>;
  renameSession(arg: { id: string; title: string }): Promise<SessionMeta[]>;
  listSessions(arg: Record<string, never>): Promise<SessionMeta[]>;
  rewindPreview(arg: { turn: number }): Promise<{ paths: string[]; conversationExact: boolean }>;
  rewind(arg: { turn: number; files: boolean; conversation: boolean }): Promise<{ restored: string[]; warnings: string[]; session: SessionSnapshot }>;
  compact(arg: { instructions?: string }): Promise<SessionSnapshot>;
  sessionChanges(arg: Record<string, never>): Promise<FileChange[]>;
  preview(arg: { path: string }): Promise<PreviewData>;
  extractText(arg: { path: string }): Promise<{ text: string; kind: string }>;
  readFile(arg: { path: string }): Promise<ArrayBuffer>;
  buildIndex(arg: Record<string, never>): Promise<{ indexed: number; pending: number; removed: number }>;
  memoryList(arg: Record<string, never>): Promise<MemoryEntry[]>;
  memorySave(arg: { name: string; description: string; content: string }): Promise<MemoryEntry[]>;
  memoryDelete(arg: { name: string }): Promise<MemoryEntry[]>;
}

/** Methoden der Oberfläche (Rückfragen aus dem Worker) */
export interface HostApi {
  requestPermission(arg: PermissionRequest): Promise<PermissionDecision>;
  askUser(arg: { questions: Question[] }): Promise<string[][]>;
  approvePlan(arg: { plan: string }): Promise<PlanApproval>;
}

export type WorkerEvent =
  | { type: 'agent'; event: AgentEvent }
  | { type: 'session'; session: SessionSnapshot }
  | { type: 'sessions'; sessions: SessionMeta[] }
  | { type: 'folders'; folders: MountedFolder[] }
  | { type: 'files_changed'; paths: string[] }
  | { type: 'index'; progress: IndexProgressInfo }
  | { type: 'skills'; skills: SkillInfo[] }
  | { type: 'warning'; message: string };
