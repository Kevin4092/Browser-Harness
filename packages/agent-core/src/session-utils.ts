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
    versions: {},
    liveVersion: {},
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

export interface SourceRef {
  kind: 'file' | 'knowledge' | 'web' | 'mcp';
  /** Pfad, "base/entry", URL oder "server:uri" */
  ref: string;
  /** Anzeige, z. B. "Rahmenvertrag.pdf · Seiten 2–3" */
  label: string;
  /** Zusatz: Seiten- bzw. Zeilenangabe */
  locator?: string;
}

/**
 * Welche Quellen hat der Agent für die Antwort auf einen Nutzer-Zug benutzt?
 * Ausgewertet werden die Werkzeugaufrufe (unabhängig davon, ob das Modell zitiert).
 */
export function sourcesForTurn(state: SessionState, turn: number): SourceRef[] {
  const t = state.turns.find((x) => x.turn === turn);
  if (!t || t.index < 0) return [];
  const next = state.turns.find((x) => x.turn > turn && x.index >= 0);
  const msgs = state.messages.slice(t.index, next ? next.index : undefined);
  const out = new Map<string, SourceRef>();
  const add = (s: SourceRef) => {
    const key = `${s.kind}:${s.ref}:${s.locator ?? ''}`;
    if (!out.has(key)) out.set(key, s);
  };
  const results = new Map(msgs.filter((m) => m.role === 'tool').map((m) => [m.tool_call_id, messageText(m)]));
  for (const m of msgs) {
    for (const c of m.tool_calls ?? []) {
      let a: any = {};
      try {
        a = JSON.parse(c.function.arguments || '{}');
      } catch {
        continue;
      }
      const res = results.get(c.id) ?? '';
      if (/^(Fehler|Nicht erlaubt|Der Nutzer hat|Datei nicht gefunden|Von einem Hook)/.test(res)) continue;
      const base = (p: string) => p.split('/').pop() ?? p;
      switch (c.function.name) {
        case 'Read': {
          if (!a.path) break;
          const locator = a.pages ? `Seiten ${a.pages}` : a.offset ? `ab Zeile ${a.offset}` : a.sheet ? `Blatt ${a.sheet}` : undefined;
          add({ kind: 'file', ref: a.path, label: `${base(a.path)}${locator ? ` · ${locator}` : ''}`, locator });
          break;
        }
        case 'Grep':
        case 'SemanticSearch': {
          const paths = new Set<string>();
          for (const line of res.split('\n')) {
            const g = /^([^\s:][^:\n]*?):(\d+)[:-]/.exec(line);
            if (g) paths.add(g[1]!);
            const s = /^\d+\.\s+(\S.*\S)$/.exec(line);
            if (s && c.function.name === 'SemanticSearch') paths.add(s[1]!);
          }
          for (const p of [...paths].slice(0, 10)) add({ kind: 'file', ref: p, label: base(p) });
          break;
        }
        case 'KnowledgeRead':
          if (a.base && a.entry) {
            const title = /^# (.+)$/m.exec(res)?.[1] ?? a.entry;
            add({ kind: 'knowledge', ref: `${a.base}/${a.entry}`, label: title });
          }
          break;
        case 'WebFetch':
          if (a.url) {
            const title = /^# (.+)$/m.exec(res)?.[1] ?? /^Quelle: \S+ \((.+)\)$/m.exec(res)?.[1];
            add({ kind: 'web', ref: a.url, label: title || a.url });
          }
          break;
        case 'McpResource':
          if (a.action === 'read' && a.server && a.uri) add({ kind: 'mcp', ref: `${a.server}:${a.uri}`, label: `${a.server}: ${a.uri}` });
          break;
      }
    }
  }
  return [...out.values()];
}

/** Zitate im Antworttext: [[pfad]], [[pfad#Seite 3]], [[wissen:base/entry]], [[https://…]] */
export function parseCitations(text: string): { raw: string; source: SourceRef }[] {
  const out: { raw: string; source: SourceRef }[] = [];
  for (const m of text.matchAll(/\[\[([^\]\n]{1,300})\]\]/g)) {
    const inner = m[1]!.trim();
    let source: SourceRef;
    if (/^https?:\/\//.test(inner)) source = { kind: 'web', ref: inner, label: inner.replace(/^https?:\/\//, '') };
    else if (inner.startsWith('wissen:')) source = { kind: 'knowledge', ref: inner.slice(7), label: inner.slice(7) };
    else {
      const [path, loc] = inner.split('#');
      source = { kind: 'file', ref: path!.trim(), label: `${path!.trim().split('/').pop()}${loc ? ` · ${loc.trim()}` : ''}`, locator: loc?.trim() };
    }
    out.push({ raw: m[0], source });
  }
  return out;
}
