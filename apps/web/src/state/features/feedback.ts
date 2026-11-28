/**
 * Rückmeldung zu Antworten: Nutzlast bauen (ohne Häkchen kein Text), lokale Merkliste der Wertungen, Eval-Entwurf.
 * Reine Funktionen (in Node testbar); gesendet wird über app.gateway.feedback(…) in FeedbackButtons.
 *
 * Datenschutzgrenze: Ohne Häkchen gehen nur Wertung, Grund und Modell hinaus. Mit Häkchen zusätzlich die Frage wie
 * getippt (ohne Anhang- und Ressourcenblöcke), der Antworttext und die Namen der benutzten Werkzeuge – nie
 * Werkzeugeingaben, Dateiinhalte, Nutzer, Abteilung oder Sitzung.
 */
import type { FeedbackBody, FeedbackCase, FeedbackReason, GatewayClient } from '@bh/model-client';
import { textOf, type ConvItem, type SessionView } from '../conversation';
import { stripAttachments } from './attachment-format';

export const QUESTION_MAX = 8_000;
export const ANSWER_MAX = 32_000;

export const REASONS: readonly { id: FeedbackReason; label: string }[] = [
  { id: 'falsch', label: 'Falsch' },
  { id: 'unvollstaendig', label: 'Unvollständig' },
  { id: 'missverstanden', label: 'Aufgabe nicht verstanden' },
  { id: 'datei', label: 'Datei falsch bearbeitet' },
  { id: 'langsam', label: 'Zu langsam' },
  { id: 'sonstiges', label: 'Sonstiges' },
];

export function reasonLabel(reason: FeedbackReason | null | undefined): string {
  return REASONS.find((r) => r.id === reason)?.label ?? 'ohne Grund';
}

export type FeedbackCaseData = NonNullable<FeedbackBody['case']>;
/** Nutzlast an POST /api/feedback; `followUp` = Fall zu einer schon gezählten Wertung (zählt nicht noch einmal) */
export type FeedbackRequest = FeedbackBody & { followUp?: true };

type AssistantItem = Extract<ConvItem, { kind: 'assistant' }>;

/** Frage, Antwort und Werkzeugnamen des Zugs, zu dem die Antwort gehört (für Vorschau und Einreichen). */
export function feedbackCaseFor(session: SessionView, item: Pick<AssistantItem, 'index' | 'text' | 'turn'>): FeedbackCaseData | null {
  if (item.turn === undefined) return null;
  const start = session.turns.find((t) => t.turn === item.turn);
  const user = start ? session.messages[start.index] : undefined;
  if (!start || !user || user.role !== 'user') return null;
  const question = stripAttachments(user.display ?? textOf(user)).slice(0, QUESTION_MAX);
  const tools: string[] = [];
  for (let i = start.index + 1; i <= item.index && i < session.messages.length; i++) {
    const m = session.messages[i]!;
    if (m.role !== 'assistant') continue;
    for (const call of m.tool_calls ?? []) {
      const name = session.tools[call.id]?.call?.name ?? call.function.name;
      if (name && !tools.includes(name)) tools.push(name);
    }
  }
  const answer = item.text.trim().slice(0, ANSWER_MAX);
  // Nur-Anhang-Frage oder Zug ohne Antworttext: nichts zum Nachstellen
  if (!question.trim() || !answer) return null;
  return { question, answer, tools };
}

/** Baut die Nutzlast. Ohne Häkchen (`withCase`) enthält sie keinen Text. */
export function buildFeedbackBody(o: {
  rating: 'up' | 'down';
  reason?: FeedbackReason | null;
  model: string;
  withCase: boolean;
  caseData?: FeedbackCaseData | null;
  followUp?: boolean;
}): FeedbackRequest {
  const body: FeedbackRequest = { rating: o.rating, model: o.model };
  if (o.rating === 'down' && o.reason) body.reason = o.reason;
  const caseOk = !!(o.withCase && o.caseData && o.caseData.question.trim() && o.caseData.answer.trim());
  // Ein nachgereichter Fall darf nie als bloße Zählung hinausgehen (sonst doppelt gezählt)
  if (o.followUp && !caseOk) throw new Error('Ohne Frage und Antwort gibt es nichts einzureichen.');
  if (caseOk) {
    body.case = { question: o.caseData!.question, answer: o.caseData!.answer, tools: [...o.caseData!.tools] };
    if (o.followUp) body.followUp = true;
  }
  return body;
}

export async function sendFeedback(gateway: Pick<GatewayClient, 'feedback'>, body: FeedbackRequest): Promise<void> {
  await gateway.feedback(body);
}

// ───────────────────────── lokale Merkliste ─────────────────────────

export interface StoredRating {
  rating: 'up' | 'down';
  /** gezählt (endgültig) */
  submitted: boolean;
  /** als Fall eingereicht */
  caseSent?: boolean;
}

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>;

function defaultStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

/** FNV-1a, damit eine neu erzeugte Antwort am gleichen Platz eine eigene Wertung bekommt */
function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/** Schlüssel aus Sitzung und Nachricht (Platz und Prüfsumme des Texts) */
export function feedbackStorageKey(sessionId: string, item: Pick<AssistantItem, 'index' | 'text'>): string {
  return `bh.feedback:${sessionId}:${item.index}:${hash(item.text)}`;
}

export function readRating(key: string, storage: Storage | null = defaultStorage()): StoredRating | null {
  try {
    const raw = storage?.getItem(key);
    if (!raw) return null;
    const v = JSON.parse(raw);
    if (v && (v.rating === 'up' || v.rating === 'down')) return { rating: v.rating, submitted: v.submitted === true, ...(v.caseSent ? { caseSent: true } : {}) };
  } catch {
    /* kein oder kaputter Speicher */
  }
  return null;
}

export function writeRating(key: string, value: StoredRating, storage: Storage | null = defaultStorage()): void {
  try {
    storage?.setItem(key, JSON.stringify(value));
  } catch {
    /* privates Fenster, voller Speicher */
  }
}

// ───────────────────────── Eval-Entwurf ─────────────────────────

export interface EvalDraft {
  id: string;
  title: string;
  category: string;
  prompt: string;
  /** Notiz zur erwarteten Antwort; setup() und check() schreibt ein Entwickler von Hand (evals/README.md) */
  note: string;
}

export function evalDraft(c: FeedbackCase): EvalDraft {
  const firstLine = c.question.split('\n').find((l) => l.trim())?.trim() ?? 'Eingereichter Fall';
  const title = firstLine.length > 80 ? `${firstLine.slice(0, 79)}…` : firstLine;
  const verdict = c.rating === 'up' ? 'als gutes Beispiel eingereicht' : `als schlecht bewertet (${reasonLabel(c.reason)})`;
  const note = [
    `Rückmeldung vom ${c.day}, Modell ${c.model}, ${verdict}.`,
    c.tools.length ? `Benutzte Werkzeuge: ${c.tools.join(', ')}.` : 'Keine Werkzeuge benutzt.',
    c.rating === 'up' ? 'Die folgende Antwort war gut; die Aufgabe soll ein ähnliches Ergebnis prüfen:' : 'Die folgende Antwort war nicht gut; beschreibe hier, was stattdessen erwartet wird:',
    '',
    c.answer,
  ].join('\n');
  return { id: `rueckmeldung-${c.id.slice(0, 8).toLowerCase()}`, title, category: 'Rückmeldung', prompt: c.question, note };
}
