import { useSyncExternalStore } from 'react';
import type { AgentEvent, PermissionDecision, PermissionRequest, Question, TodoItem, ToolKind } from '@bh/agent-core';

export type ChatItem =
  | { id: number; type: 'user'; text: string }
  | { id: number; type: 'assistant'; text: string }
  | {
      id: number;
      type: 'tool';
      callId: string;
      name: string;
      label: string;
      title: string;
      kind: ToolKind;
      status: 'running' | 'ok' | 'error' | 'denied';
      content?: string;
      display?: unknown;
      durationMs?: number;
    }
  | { id: number; type: 'notice'; tone: 'info' | 'error'; text: string; login?: boolean };

export type Pending =
  | { type: 'permission'; req: PermissionRequest; resolve: (d: PermissionDecision) => void }
  | { type: 'question'; questions: Question[]; resolve: (a: string[][]) => void };

export interface ChatState {
  items: ChatItem[];
  todos: TodoItem[];
  pending: Pending | null;
  running: boolean;
  status: string;
}

const initial = (): ChatState => ({ items: [], todos: [], pending: null, running: false, status: '' });

/** Hält den Gesprächsverlauf der Oberfläche; wird mit den Ereignissen des Agenten gefüttert. */
export class ChatStore {
  private state: ChatState = initial();
  private listeners = new Set<() => void>();
  private seq = 0;
  private currentAssistant: number | null = null;

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
  getSnapshot = () => this.state;

  private set(patch: Partial<ChatState>) {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l();
  }

  reset() {
    this.currentAssistant = null;
    this.set(initial());
  }

  addUser(text: string) {
    this.currentAssistant = null;
    this.set({ items: [...this.state.items, { id: ++this.seq, type: 'user', text }], running: true });
  }

  notice(text: string, tone: 'info' | 'error' = 'info', login = false) {
    this.set({ items: [...this.state.items, { id: ++this.seq, type: 'notice', tone, text, login }] });
  }

  setPending(p: Pending | null) {
    this.set({ pending: p });
  }

  requestPermission(req: PermissionRequest): Promise<PermissionDecision> {
    return new Promise((resolve) => this.setPending({ type: 'permission', req, resolve: (d) => (this.setPending(null), resolve(d)) }));
  }

  askUser(questions: Question[], signal?: AbortSignal): Promise<string[][]> {
    return new Promise((resolve) => {
      const done = (a: string[][]) => (this.setPending(null), resolve(a));
      signal?.addEventListener('abort', () => done(questions.map(() => [])), { once: true });
      this.setPending({ type: 'question', questions, resolve: done });
    });
  }

  private updateItem(id: number, fn: (i: ChatItem) => ChatItem) {
    this.set({ items: this.state.items.map((i) => (i.id === id ? fn(i) : i)) });
  }

  handleEvent = (e: AgentEvent) => {
    switch (e.type) {
      case 'text': {
        if (this.currentAssistant === null) {
          const id = ++this.seq;
          this.currentAssistant = id;
          this.set({ items: [...this.state.items, { id, type: 'assistant', text: e.delta }], status: '' });
        } else {
          this.updateItem(this.currentAssistant, (i) => (i.type === 'assistant' ? { ...i, text: i.text + e.delta } : i));
        }
        break;
      }
      case 'tool_start': {
        this.currentAssistant = null;
        this.set({
          items: [
            ...this.state.items,
            { id: ++this.seq, type: 'tool', callId: e.call.id, name: e.call.name, label: e.call.label, title: e.call.title, kind: e.call.kind, status: 'running' },
          ],
        });
        break;
      }
      case 'tool_end': {
        const item = this.state.items.find((i) => i.type === 'tool' && i.callId === e.id);
        if (item)
          this.updateItem(item.id, (i) =>
            i.type === 'tool' ? { ...i, status: e.result.denied ? 'denied' : e.result.ok ? 'ok' : 'error', content: e.result.content, display: e.result.display, durationMs: e.result.durationMs } : i,
          );
        break;
      }
      case 'turn_start':
        this.currentAssistant = null;
        break;
      case 'todos':
        this.set({ todos: e.todos });
        break;
      case 'status':
        this.set({ status: e.text });
        break;
      case 'retry':
        this.set({ status: `Modell antwortet nicht (Versuch ${e.attempt}) …` });
        break;
      case 'queued':
        this.set({ status: `In der Warteschlange (Platz ${e.position}) …` });
        break;
      case 'error': {
        const login = /\b401\b|nicht angemeldet/i.test(e.message);
        this.notice(login ? 'Die Anmeldung ist abgelaufen. Bitte melde dich neu an.' : e.message, 'error', login);
        break;
      }
      case 'done':
        this.currentAssistant = null;
        this.set({ running: false, status: '', pending: null });
        break;
    }
  };
}

export function useChat(store: ChatStore): ChatState {
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}
