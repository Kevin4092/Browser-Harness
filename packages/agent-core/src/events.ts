import type { ChatMessage, Usage } from '@bh/model-client';
import type { ChangePreview, ToolDisplay, ToolKind } from './tool.js';
import type { PermissionMode } from './permissions.js';

export interface TodoItem {
  content: string;
  status: 'pending' | 'in_progress' | 'completed';
  /** Verlaufsform, z. B. "Lese Rechnungen" */
  activeForm?: string;
}

export interface ToolCallView {
  id: string;
  name: string;
  label: string;
  title: string;
  input: Record<string, unknown>;
  kind: ToolKind;
}

export interface ToolResultView {
  ok: boolean;
  content: string;
  display?: ToolDisplay;
  durationMs: number;
  /** abgelehnt durch Nutzer oder Richtlinie */
  denied?: boolean;
}

export type AgentEvent =
  | { type: 'turn_start'; turn: number }
  | { type: 'text'; delta: string }
  | { type: 'reasoning'; delta: string }
  | { type: 'message'; message: ChatMessage; index: number }
  | { type: 'tool_start'; call: ToolCallView }
  | { type: 'tool_end'; id: string; result: ToolResultView }
  | { type: 'todos'; todos: TodoItem[] }
  | { type: 'mode'; mode: PermissionMode }
  /** Der Nutzer vertraut den Einstellungen eines Ordners (merken, damit nicht erneut gefragt wird) */
  | { type: 'workspace_trusted'; fingerprint: string }
  | { type: 'usage'; usage: Usage; contextTokens: number; contextWindow: number; total: SessionUsage }
  | { type: 'compaction'; beforeTokens: number; afterTokens: number }
  | { type: 'queued'; position: number }
  | { type: 'retry'; attempt: number; delayMs: number; reason: string }
  | { type: 'files_changed'; paths: string[] }
  | { type: 'subagent'; parentCallId: string; description: string; event: AgentEvent }
  | { type: 'status'; text: string }
  | { type: 'hook'; event: string; source?: string; outcome: 'ok' | 'blocked' | 'warning'; message?: string }
  | { type: 'jobs'; jobs: import('./jobs.js').JobView[] }
  | { type: 'rules_changed'; scope: 'user' | 'workspace'; kind: 'allow' | 'ask' | 'deny'; rule: string }
  | { type: 'tools_activated'; names: string[] }
  | { type: 'done'; reason: 'completed' | 'aborted' | 'max_turns' | 'error' }
  | { type: 'error'; message: string };

export interface SessionUsage {
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  requests: number;
}

export interface PermissionRequest {
  callId: string;
  toolName: string;
  toolLabel: string;
  kind: ToolKind;
  title: string;
  paths: string[];
  preview: ChangePreview | null;
  reason?: string;
  /** von einem Unteragenten */
  subagent?: string;
  /** Vorschlag für eine dauerhafte Regel, z. B. "Shell(ls *)" oder "Edit(Berichte/**)" */
  suggestedRule?: string;
  /** Muss jedes Mal einzeln bestätigt werden: keine Freigabe für die Sitzung, keine Dauerregel */
  always?: boolean;
}

export type PermissionDecision =
  | { decision: 'allow' }
  /** Für den Rest der Sitzung erlauben (dieses Werkzeug, optional nur in diesem Ordner) */
  | { decision: 'allow_session'; scope?: string }
  /** Dauerhaft erlauben: Regel im Ordner (.harness/einstellungen.json) oder für den Nutzer speichern */
  | { decision: 'allow_always'; rule: string; scope: 'workspace' | 'user' }
  | { decision: 'deny'; feedback?: string };

export interface Question {
  question: string;
  header: string;
  options: { label: string; description?: string }[];
  multiSelect?: boolean;
}

export interface PlanApproval {
  approved: boolean;
  /** Modus nach Freigabe */
  mode?: PermissionMode;
  feedback?: string;
}

/** Quellen einer Tiefen Recherche */
export type ResearchSourceKind = 'web' | 'dateien' | 'wissen' | 'browser';
export type ResearchDepth = 'kurz' | 'normal' | 'gründlich';

/** Plan einer Recherche, den der Nutzer ändern kann */
export interface ResearchPlan {
  subquestions: string[];
  /** Suchanfragen im Web */
  queries: string[];
  /** Suchbegriffe für Dateien und Wissen (gehen nie ins Web) */
  internalQueries: string[];
  sources: ResearchSourceKind[];
  depth: ResearchDepth;
  /** Zieldatei (.md oder .docx); leer = nur im Chat */
  output: string;
}

export interface ResearchPlanRequest {
  question: string;
  plan: ResearchPlan;
  available: ResearchSourceKind[];
  /** Obergrenze je Gründlichkeit */
  maxCalls: Record<ResearchDepth, number>;
  /** Fortsetzung eines früheren Laufs: schon gelesene Quellen */
  resume?: { read: number; calls: number };
}

export type ResearchPlanDecision = { approved: true; plan: ResearchPlan } | { approved: false; feedback?: string };

/** Was ein Ordner mitbringt und erst nach Zustimmung gilt */
export interface WorkspaceTrustRequest {
  folder: string;
  /** Regeln, die Rückfragen abschalten würden */
  allow: string[];
  /** Skripte, die automatisch laufen würden */
  hooks: { event: string; language: string; script: string }[];
  /** Befehle, die beim Aufruf Werkzeuge ohne Rückfrage benutzen würden */
  commands: { name: string; allowedTools: string[] }[];
}

/** Interaktive Rückfragen an die Oberfläche */
export interface HostCallbacks {
  /** `signal` (optional): Abbruch zieht die offene Rückfrage in der Oberfläche zurück */
  requestPermission(req: PermissionRequest, signal?: AbortSignal): Promise<PermissionDecision>;
  /** Antworten je Frage (Label oder Freitext) */
  askUser(questions: Question[], signal: AbortSignal): Promise<string[][]>;
  approvePlan(plan: string, signal: AbortSignal): Promise<PlanApproval>;
  /** Plan einer Recherche bestätigen; ohne diese Funktion wird approvePlan verwendet */
  approveResearch?(req: ResearchPlanRequest, signal: AbortSignal): Promise<ResearchPlanDecision>;
  /** Darf der Ordner eigene Erlaubnisse und Skripte mitbringen? Ohne diese Funktion: nein */
  trustWorkspace?(req: WorkspaceTrustRequest, signal: AbortSignal): Promise<boolean>;
}

/** Host ohne Oberfläche (Evals): erlaubt alles, beantwortet Fragen mit der ersten Option */
export const autoHost: HostCallbacks = {
  async requestPermission(req) {
    // Was immer einzeln bestätigt werden muss, braucht einen Menschen
    return req?.always ? { decision: 'deny', feedback: 'Ohne Nutzer nicht möglich.' } : { decision: 'allow' };
  },
  async askUser(questions) {
    return questions.map((q) => [q.options[0]?.label ?? '']);
  },
  async approvePlan() {
    return { approved: true, mode: 'auto' };
  },
};
