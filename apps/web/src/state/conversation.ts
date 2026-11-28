/**
 * Gesprächsdarstellung: aus Verlauf (ChatMessage), Werkzeugeinträgen und Streaming-Zustand
 * werden die Elemente der Oberfläche. Rein funktional (testbar).
 */
import { type AgentEvent, isSyntheticUser, SUMMARY_PREFIX, TOOL_IMAGES_PREFIX, type SessionState } from '@bh/agent-core';
import type { ChatMessage } from '@bh/model-client';
import type { SessionSnapshot, ToolEntry } from '../agent/protocol';
import { applyToolEvent, type ToolMap } from '../agent/tool-entries';
import { parseAttachments, stripAttachments } from './features/attachment-format';

export interface SessionView {
  id: string;
  title: string;
  mode: SessionState['mode'];
  todos: SessionState['todos'];
  usage: SessionState['usage'];
  turns: SessionState['turns'];
  contextTokens: number;
  contextWindow: number;
  modelId: string;
  messages: ChatMessage[];
  tools: ToolMap;
  folders: SessionSnapshot['folders'];
  versions?: SessionState['versions'];
  liveVersion?: SessionState['liveVersion'];
  assistantId?: string;
  temporary?: boolean;
}

export interface LiveState {
  running: boolean;
  streamText: string;
  streamReasoning: string;
  queuePos: number | null;
  status: string | null;
  retry: { attempt: number; reason: string } | null;
}

export const IDLE: LiveState = { running: false, streamText: '', streamReasoning: '', queuePos: null, status: null, retry: null };

export interface Notice {
  id: string;
  /** erscheint nach so vielen Nachrichten */
  afterIndex: number;
  text: string;
  /** hook = leise Zeile (Hooks, geladene Werkzeuge) */
  tone: 'info' | 'warning' | 'error' | 'hook';
  /** Markdown erlaubt */
  markdown?: boolean;
}

export type ConvItem =
  | { kind: 'user'; key: string; index: number; turn?: number; text: string; images: string[]; attachments: { name: string; kind: string }[]; steered?: boolean; version?: { current: number; total: number } }
  | { kind: 'assistant'; key: string; index: number; text: string; reasoning?: string; streaming?: boolean; turn?: number; lastOfTurn?: boolean }
  | { kind: 'tools'; key: string; entries: ToolEntry[] }
  | { kind: 'summary'; key: string; text: string }
  /** Importierte Nachricht: wörtlich, ohne Markdown, ohne Anhangskärtchen, Aufrufe und Ergebnisse vollständig */
  | { kind: 'imported'; key: string; index: number; role: 'user' | 'assistant' | 'tool'; text: string; images: string[]; reasoning?: string; calls?: { name: string; arguments: string }[]; toolName?: string }
  | { kind: 'notice'; key: string; notice: Notice };

export function sessionFromSnapshot(s: SessionSnapshot): SessionView {
  const st = s.state;
  return {
    id: st.id,
    title: st.title,
    mode: st.mode,
    todos: st.todos,
    usage: st.usage,
    turns: st.turns,
    contextTokens: st.contextTokens,
    contextWindow: s.contextWindow,
    modelId: st.modelId,
    messages: st.messages,
    tools: s.tools,
    folders: s.folders,
    versions: st.versions,
    liveVersion: st.liveVersion,
    assistantId: st.assistantId,
    temporary: s.temporary,
  };
}

/** Versionen je Zug (wie Agent.versionInfo) */
export function versionInfo(session: Pick<SessionView, 'versions' | 'liveVersion' | 'turns'>): Map<number, { current: number; total: number }> {
  const out = new Map<number, { current: number; total: number }>();
  for (const [k, list] of Object.entries(session.versions ?? {})) {
    if (!list.length) continue;
    const turn = Number(k);
    if (!session.turns.some((t) => t.turn === turn)) continue;
    out.set(turn, { current: session.liveVersion?.[k] ?? list.length + 1, total: list.length + 1 });
  }
  return out;
}

export function textOf(m: ChatMessage): string {
  if (typeof m.content === 'string') return m.content;
  return (m.content ?? []).map((p) => (p.type === 'text' ? p.text : '')).join('\n');
}

function imagesOf(m: ChatMessage): string[] {
  if (typeof m.content === 'string' || !m.content) return [];
  return m.content.flatMap((p) => (p.type === 'image_url' ? [p.image_url.url] : []));
}

/** Wendet ein Agent-Ereignis auf Sitzung und Live-Zustand an. */
export function reduceAgentEvent(session: SessionView, live: LiveState, e: AgentEvent): { session: SessionView; live: LiveState } {
  switch (e.type) {
    case 'turn_start':
      return { session, live: { ...live, running: true, streamText: '', streamReasoning: '', status: null } };
    case 'text':
      return { session, live: { ...live, streamText: live.streamText + e.delta, queuePos: null, retry: null } };
    case 'reasoning':
      return { session, live: { ...live, streamReasoning: live.streamReasoning + e.delta, queuePos: null, retry: null } };
    case 'message': {
      const messages = [...session.messages.slice(0, e.index), e.message];
      const next = { ...session, messages };
      if (e.message.role === 'user' && !isSyntheticUser(e.message) && !session.turns.some((t) => t.index === e.index)) {
        const shown = e.message.display ?? textOf(e.message);
        if (!e.message.steered) next.turns = [...session.turns, { turn: session.turns.length, index: e.index, text: shown.slice(0, 200), time: Date.now() }];
        if (next.title === 'Neue Sitzung' && shown.trim()) next.title = shown.trim().replace(/\s+/g, ' ').slice(0, 60);
      }
      return { session: next, live: e.message.role === 'assistant' ? { ...live, streamText: '', streamReasoning: '' } : live };
    }
    case 'tool_start':
    case 'tool_end':
    case 'subagent':
      return { session: { ...session, tools: applyToolEvent(session.tools, e) }, live: e.type === 'tool_start' ? { ...live, queuePos: null } : live };
    case 'todos':
      return { session: { ...session, todos: e.todos }, live };
    case 'mode':
      return { session: { ...session, mode: e.mode }, live };
    case 'usage':
      return { session: { ...session, contextTokens: e.contextTokens, contextWindow: e.contextWindow, usage: e.total }, live };
    case 'queued':
      return { session, live: { ...live, queuePos: e.position } };
    case 'retry':
      return { session, live: { ...live, retry: { attempt: e.attempt, reason: e.reason }, status: `Verbindung gestört, neuer Versuch (${e.attempt}) …` } };
    case 'status':
      return { session, live: { ...live, status: e.text } };
    case 'compaction':
      return { session, live: { ...live, status: null } };
    case 'done':
      return { session, live: { ...IDLE } };
    default:
      return { session, live };
  }
}

/** Baut die Elemente des Gesprächs. */
export function buildConversation(session: SessionView, live: LiveState, notices: Notice[] = []): ConvItem[] {
  const items: ConvItem[] = [];
  const turnByIndex = new Map(session.turns.filter((t) => t.index >= 0).map((t) => [t.index, t.turn]));
  const versions = versionInfo(session);
  const turnStarts = session.turns.filter((t) => t.index >= 0).sort((a, b) => a.index - b.index);
  const turnOf = (i: number) => [...turnStarts].reverse().find((t) => t.index <= i)?.turn;
  const sortedNotices = [...notices].sort((a, b) => a.afterIndex - b.afterIndex);
  let n = 0;
  const flushNotices = (upTo: number) => {
    while (n < sortedNotices.length && sortedNotices[n]!.afterIndex <= upTo) {
      const notice = sortedNotices[n++]!;
      items.push({ kind: 'notice', key: `n:${notice.id}`, notice });
    }
  };

  const callNames = new Map<string, string>();
  session.messages.forEach((m, i) => {
    flushNotices(i);
    if (m.imported && m.role !== 'system') {
      for (const c of m.tool_calls ?? []) callNames.set(c.id, c.function.name);
      items.push({
        kind: 'imported',
        key: `m:${i}`,
        index: i,
        role: m.role,
        text: textOf(m),
        images: imagesOf(m),
        reasoning: m.reasoning || undefined,
        calls: m.tool_calls?.map((c) => ({ name: c.function.name, arguments: c.function.arguments })),
        toolName: m.role === 'tool' ? (callNames.get(m.tool_call_id ?? '') ?? m.name) : undefined,
      });
      return;
    }
    if (m.role === 'user') {
      const text = textOf(m);
      if (text.startsWith(SUMMARY_PREFIX)) {
        items.push({ kind: 'summary', key: `m:${i}`, text: text.slice(SUMMARY_PREFIX.length).trim() });
        return;
      }
      if (text.startsWith(TOOL_IMAGES_PREFIX)) return;
      const turn = turnByIndex.get(i);
      items.push({ kind: 'user', key: `m:${i}`, index: i, turn, text: m.display ?? stripAttachments(text), images: imagesOf(m), attachments: parseAttachments(text).map(({ name, kind }) => ({ name, kind })), steered: m.steered || undefined, version: turn !== undefined ? versions.get(turn) : undefined });
      return;
    }
    if (m.role === 'assistant') {
      const text = textOf(m).trim();
      if (text || m.reasoning?.trim()) items.push({ kind: 'assistant', key: `m:${i}`, index: i, text, reasoning: m.reasoning?.trim() || undefined, turn: turnOf(i) });
      const calls = m.tool_calls ?? [];
      if (!calls.length) return;
      const entries = calls.map((c) => session.tools[c.id] ?? { id: c.id, call: { id: c.id, name: c.function.name, label: c.function.name, title: '', input: {}, kind: 'meta' as const } });
      const last = items[items.length - 1];
      if (last?.kind === 'tools' && !text) items[items.length - 1] = { ...last, entries: [...last.entries, ...entries] };
      else items.push({ kind: 'tools', key: `t:${i}`, entries });
    }
  });
  flushNotices(session.messages.length);
  // letzte Antwort je Zug markieren (für „Neu erzeugen“ und Quellen)
  const seen = new Set<number>();
  for (let k = items.length - 1; k >= 0; k--) {
    const it = items[k]!;
    if (it.kind === 'assistant' && it.turn !== undefined && !seen.has(it.turn)) {
      seen.add(it.turn);
      items[k] = { ...it, lastOfTurn: true };
    }
  }
  if (live.streamText || live.streamReasoning) {
    items.push({ kind: 'assistant', key: 'stream', index: session.messages.length, text: live.streamText, reasoning: live.streamReasoning || undefined, streaming: true });
  }
  flushNotices(Number.MAX_SAFE_INTEGER);
  return items;
}

/** Läuft gerade ein Werkzeug (ohne Ergebnis)? */
export function isRunning(e: ToolEntry): boolean {
  return !e.result;
}
