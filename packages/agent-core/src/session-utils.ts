import type { ChatMessage } from '@bh/model-client';
import type { SessionState } from './agent.js';
import { isSyntheticUser, messageText } from './compaction.js';

/** Gespräch als Markdown (wie /export in Claude Code) */
export function exportMarkdown(state: SessionState): string {
  const lines: string[] = [`# ${state.title}`, '', `Exportiert am ${new Date().toLocaleString('de-DE')} · Modell: ${state.modelId}`, ''];
  const toolNames = new Map<string, string>();
  for (const m of state.messages) {
    if (m.role === 'user') {
      if (isSyntheticUser(m)) {
        lines.push(`> ${messageText(m).split('\n')[0]}`, '');
        continue;
      }
      lines.push('## Nutzer', '', m.display ?? messageText(m), '');
    } else if (m.role === 'assistant') {
      const t = typeof m.content === 'string' ? m.content : messageText({ ...m, tool_calls: undefined });
      if (t?.trim()) lines.push('## Assistent', '', t.trim(), '');
      for (const c of m.tool_calls ?? []) {
        toolNames.set(c.id, c.function.name);
        let args = c.function.arguments;
        if (args.length > 300) args = args.slice(0, 300) + '…';
        lines.push(`- **${c.function.name}** \`${args.replace(/`/g, "'")}\``);
      }
      if (m.tool_calls?.length) lines.push('');
    } else if (m.role === 'tool') {
      const t = messageText(m);
      lines.push(`<details><summary>Ergebnis ${toolNames.get(m.tool_call_id ?? '') ?? ''}</summary>`, '', '```', t.length > 3000 ? t.slice(0, 3000) + '\n…' : t, '```', '</details>', '');
    }
  }
  return lines.join('\n');
}

/** Neue Sitzung ab einem Zug abzweigen (Gespräch bis vor diesen Zug; ohne Zug: alles) */
export function forkState(state: SessionState, beforeTurn?: number): SessionState {
  const now = Date.now();
  const t = beforeTurn !== undefined ? state.turns.find((x) => x.turn === beforeTurn) : undefined;
  const cut = t && t.index >= 0 ? t.index : state.messages.length;
  const messages: ChatMessage[] = structuredClone(state.messages.slice(0, cut));
  const turns = state.turns.filter((x) => x.index >= 0 && x.index < cut).map((x) => ({ ...x }));
  return {
    ...structuredClone(state),
    id: `s_${now.toString(36)}${Math.random().toString(36).slice(2, 7)}`,
    title: `Abzweigung: ${state.title}`.slice(0, 80),
    created: now,
    updated: now,
    messages,
    turns,
    todos: [],
    loadedInstructions: [],
  };
}

/** "# Notiz" in der Eingabe → Gedächtniseintrag (wie # in Claude Code) */
export function parseQuickMemory(text: string): { name: string; description: string; content: string } | null {
  const m = /^#(?!#)\s*(.+)$/s.exec(text.trim());
  if (!m) return null;
  const content = m[1]!.trim();
  if (!content) return null;
  const name =
    content
      .toLowerCase()
      .replace(/[^a-z0-9äöüß]+/g, '-')
      .replace(/^-|-$/g, '')
      .split('-')
      .slice(0, 5)
      .join('-') || 'notiz';
  return { name, description: content.split('\n')[0]!.slice(0, 100), content };
}

export const REVIEW_PROMPT = (paths: string[]) =>
  `Prüfe sorgfältig alle Änderungen, die in dieser Sitzung an Dateien vorgenommen wurden${paths.length ? `:\n${paths.map((p) => `- ${p}`).join('\n')}` : '.'}

Lies jede geänderte Datei und prüfe:
1. Ist die Änderung inhaltlich richtig und vollständig umgesetzt, wie der Nutzer es wollte?
2. Gibt es Fehler (Zahlen, Namen, Daten, Rechtschreibung, Formatierung, kaputte Struktur)?
3. Wurde etwas geändert, das nicht hätte geändert werden sollen?
Ändere nichts. Berichte die Ergebnisse als Liste: zuerst Probleme (mit Datei und Stelle), dann was in Ordnung ist.`;
