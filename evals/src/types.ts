import type { DocumentService, PermissionMode } from '@bh/agent-core';
import type { FileSystem } from '@bh/fs';
import type { ChatMessage, ScriptStep } from '@bh/model-client';

export type { ScriptStep };

/** Ein Werkzeugaufruf des Modells, wie ihn der Agent ausgeführt hat */
export interface ToolCallRecord {
  id: string;
  name: string;
  input: Record<string, unknown>;
  /** Ergebnis ohne Fehler? */
  ok: boolean;
  /** Vom Nutzer/der Richtlinie abgelehnt */
  denied: boolean;
  /** Ungültiger Aufruf: unbekanntes Werkzeug, kaputtes JSON oder Schemaverstoß */
  invalid: null | 'unknown-tool' | 'bad-json' | 'schema';
  /** Dauer in ms */
  ms: number;
}

/** Alles, was ein Check über den Lauf wissen darf (zusätzlich zum Dateisystem) */
export interface RunInfo {
  /** Dokumentdienst, um Office-Dateien und PDFs im Ergebnis zu lesen */
  docs: DocumentService;
  /** Letzte Textantwort des Modells (ohne Werkzeugaufrufe) */
  finalText: string;
  /** Alle Textantworten des Modells zusammen */
  assistantText: string;
  messages: ChatMessage[];
  toolCalls: ToolCallRecord[];
  /** Das Werkzeug "Ask" wurde benutzt */
  asked: boolean;
  /** Dateien direkt nach setup(): Pfad → Bytes */
  initial: Map<string, Uint8Array>;
  stopReason: StopReason;
}

export type StopReason = 'completed' | 'max_turns' | 'error' | 'timeout' | 'aborted';

export interface CheckResult {
  pass: boolean;
  /** 0..1 — Teilpunkte */
  score: number;
  notes: string[];
}

export interface EvalTask {
  /** kurze, eindeutige Kennung in Kleinbuchstaben (kebab-case) */
  id: string;
  title: string;
  category: string;
  /** Auftrag an den Agenten, so wie ein Mensch ihn schreiben würde */
  prompt: string;
  /** Legt die Beispieldateien an (Office-Dateien per documents.create) */
  setup(fs: FileSystem, docs: DocumentService): Promise<void>;
  /** Prüft das Ergebnis — nur den Zustand, nicht den Lösungsweg */
  check(fs: FileSystem, run: RunInfo): Promise<CheckResult>;
  /** Musterlösung als Drehbuch für ScriptedModel */
  reference?: ScriptStep[];
  mode?: Extract<PermissionMode, 'auto' | 'ask'>;
  /** Modellanfragen pro Aufgabe (Standard 40) */
  maxTurns?: number;
}

/** Gemessene Werte eines einzelnen Laufs */
export interface RunRecord {
  model: string;
  taskId: string;
  category: string;
  /** Wiederholung, 1-basiert */
  repeat: number;
  pass: boolean;
  score: number;
  notes: string[];
  toolCalls: number;
  toolErrors: number;
  deniedCalls: number;
  invalidCalls: number;
  invalidByKind: { unknownTool: number; badJson: number; schema: number };
  requests: number;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  durationMs: number;
  stopReason: StopReason;
  /** Fehlermeldung bei stopReason "error" */
  error?: string;
  /** Pfad des Transkripts relativ zum Ausgabeordner */
  transcript?: string;
  /** Antwort des Agenten (gekürzt) für den Bericht */
  finalText: string;
}
