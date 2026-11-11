/**
 * Werkzeugaufrufe aus Agent-Ereignissen zusammensetzen (Worker und Oberfläche nutzen dieselbe Logik).
 * Rein funktional: liefert ein neues Objekt, wenn sich etwas ändert, sonst dasselbe.
 */
import type { AgentEvent } from '@bh/agent-core';
import type { ToolEntry } from './protocol';

export type ToolMap = Record<string, ToolEntry>;

function applyToList(list: ToolEntry[], e: AgentEvent, now: number): ToolEntry[] {
  if (e.type === 'tool_start') {
    const i = list.findIndex((t) => t.id === e.call.id);
    if (i >= 0) return list.map((t, k) => (k === i ? { ...t, call: e.call } : t));
    return [...list, { id: e.call.id, call: e.call, startedAt: now }];
  }
  if (e.type === 'tool_end') {
    const i = list.findIndex((t) => t.id === e.id);
    if (i < 0) return [...list, { id: e.id, result: e.result }];
    return list.map((t, k) => (k === i ? { ...t, result: e.result } : t));
  }
  return list;
}

export function applyToolEvent(tools: ToolMap, e: AgentEvent, now = Date.now()): ToolMap {
  switch (e.type) {
    case 'tool_start': {
      const prev = tools[e.call.id];
      return { ...tools, [e.call.id]: { ...prev, id: e.call.id, call: e.call, startedAt: prev?.startedAt ?? now } };
    }
    case 'tool_end': {
      const prev = tools[e.id];
      return { ...tools, [e.id]: { ...prev, id: e.id, result: e.result } };
    }
    case 'subagent': {
      const prev = tools[e.parentCallId] ?? { id: e.parentCallId };
      const sub = prev.sub ?? { description: e.description, tools: [] };
      const inner = e.event;
      let next = sub;
      if (inner.type === 'tool_start' || inner.type === 'tool_end') next = { ...sub, tools: applyToList(sub.tools, inner, now) };
      else if (inner.type === 'text') next = { ...sub, text: (sub.text ?? '') + inner.delta };
      else if (inner.type === 'message' && inner.message.role === 'assistant') next = { ...sub, text: '' };
      else if (inner.type === 'done') next = { ...sub, done: true };
      else if (!prev.sub) next = sub;
      else return tools;
      return { ...tools, [e.parentCallId]: { ...prev, sub: next } };
    }
    default:
      return tools;
  }
}

/** Nur Einträge behalten, deren Aufruf noch im Verlauf steht (nach Zurückspulen/Komprimieren). */
export function pruneTools(tools: ToolMap, callIds: Iterable<string>): ToolMap {
  const keep = new Set(callIds);
  const out: ToolMap = {};
  for (const [k, v] of Object.entries(tools)) if (keep.has(k)) out[k] = v;
  return out;
}
