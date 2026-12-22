/**
 * Befehlspalette: Quellen sammeln, Rangfolge, Gruppierung und Ausführen.
 * Ohne Zugriff auf den AppController (er wird beim Ausführen übergeben), damit alles in Node testbar ist.
 */
import { BUILTIN_COMMANDS } from '@bh/agent-core';
import type { AssistantDef, SkillInfo } from '@bh/model-client';
import type { CommandEntry, SessionMeta, SessionSearchHit } from '../../agent/protocol';
import { relativeTime } from '../../agent/stores/folders';
import { fileSuggestions } from '../../ui/Composer';

export type PaletteGroup = 'actions' | 'sessions' | 'assistants' | 'commands' | 'files';

export type PaletteAction = 'new' | 'temporary' | 'folder' | 'knowledge' | 'schedules' | 'settings' | 'help' | 'theme' | 'tour' | 'import';

export type PaletteTarget =
  | { kind: 'action'; action: PaletteAction }
  | { kind: 'session'; id: string }
  | { kind: 'assistant'; id: string }
  | { kind: 'command'; name: string; takesArgs: boolean }
  | { kind: 'file'; path: string };

export interface PaletteEntry {
  id: string;
  label: string;
  hint?: string;
  /** Symbol des Assistenten */
  icon?: string;
  target: PaletteTarget;
}

export interface PaletteSection {
  group: PaletteGroup;
  title: string;
  entries: PaletteEntry[];
}

export interface PaletteSources {
  sessions: SessionMeta[];
  /** Treffer der Inhaltssuche zur aktuellen Eingabe */
  contentHits: SessionSearchHit[];
  assistants: AssistantDef[];
  commands: CommandEntry[];
  skills: SkillInfo[];
  files: string[];
  hasFolder: boolean;
}

export const PALETTE_GROUP_MAX = 5;
export const CONTENT_SEARCH_MIN = 3;

const TITLES: Record<PaletteGroup, string> = { actions: 'Aktionen', sessions: 'Sitzungen', assistants: 'Assistenten', commands: 'Befehle', files: 'Dateien' };

const ACTIONS: { action: PaletteAction; label: string; keywords: string[] }[] = [
  { action: 'new', label: 'Neue Sitzung', keywords: ['neuer chat'] },
  { action: 'temporary', label: 'Temporärer Chat', keywords: ['vertraulich', 'nicht speichern'] },
  { action: 'folder', label: 'Ordner wählen', keywords: ['verzeichnis öffnen', 'freigeben'] },
  { action: 'knowledge', label: 'Wissen', keywords: ['wissensdatenbank'] },
  { action: 'settings', label: 'Einstellungen', keywords: ['optionen', 'gedächtnis'] },
  { action: 'help', label: 'Hilfe', keywords: ['beispiele'] },
  { action: 'schedules', label: 'Geplante Aufgaben', keywords: ['zeitplan', 'termin', 'wiederkehrend'] },
  { action: 'theme', label: 'Hell/Dunkel', keywords: ['dunkelmodus', 'darstellung', 'design', 'theme'] },
  { action: 'tour', label: 'Rundgang', keywords: ['einführung', 'tour'] },
  { action: 'import', label: 'Sitzung importieren', keywords: ['datei laden'] },
];

/** Trefferwert: 4 Anfang, 3 Wortanfang, 2 Teiltreffer, 1 nur Stichwort, 0 kein Treffer */
export function matchScore(query: string, label: string, keywords: string[] = []): number {
  const q = query.toLowerCase();
  const text = label.toLowerCase();
  if (text.startsWith(q)) return 4;
  for (let at = text.indexOf(q); at > 0; at = text.indexOf(q, at + 1)) {
    if (!/[\p{L}\p{N}]/u.test(text[at - 1]!)) return 3;
  }
  if (text.includes(q)) return 2;
  return keywords.some((k) => k.toLowerCase().includes(q)) ? 1 : 0;
}

interface Scored {
  entry: PaletteEntry;
  score: number;
}

/** Beste Treffer zuerst; bei Gleichstand bleibt die Reihenfolge der Quelle (Sortierung ist stabil) */
function best(list: Scored[]): Scored[] {
  return list.filter((s) => s.score > 0).sort((a, b) => b.score - a.score).slice(0, PALETTE_GROUP_MAX);
}

function actionEntry(a: (typeof ACTIONS)[number]): PaletteEntry {
  return { id: `action-${a.action}`, label: a.label, target: { kind: 'action', action: a.action } };
}

function sessionEntry(m: { id: string; title: string }, hint: string): PaletteEntry {
  return { id: `session-${m.id}`, label: m.title, hint, target: { kind: 'session', id: m.id } };
}

function recentSessions(sessions: SessionMeta[]): SessionMeta[] {
  return sessions.filter((m) => !m.archived).sort((a, b) => b.updated - a.updated);
}

function sessionMatches(query: string, src: PaletteSources): Scored[] {
  const byTitle = recentSessions(src.sessions).map((m) => ({
    entry: sessionEntry(m, relativeTime(m.updated)),
    score: matchScore(query, m.title, m.preview ? [m.preview] : []),
  }));
  if (query.length < CONTENT_SEARCH_MIN) return byTitle;
  const known = new Set(byTitle.filter((s) => s.score > 0).map((s) => s.entry.id));
  const byContent = src.contentHits
    .map((h) => ({ entry: sessionEntry(h, h.archived ? `Archiv · ${h.snippet}` : h.snippet), score: 1 }))
    .filter((s) => !known.has(s.entry.id));
  // Titel ohne Treffer (Wert 0) fallen in best() heraus; ihre Inhaltstreffer bleiben
  return [...byTitle, ...byContent];
}

function commandMatches(query: string, src: PaletteSources): Scored[] {
  const q = query.replace(/^\//, '');
  // gleiche Rangfolge wie beim Ausführen (parseSlashCommand): eingebaut, eigener Befehl, Skill
  const all = [
    ...BUILTIN_COMMANDS.map((c) => ({ name: c.name, aliases: c.aliases ?? [], description: c.description, args: c.args })),
    ...src.commands.map((c) => ({ name: c.name, aliases: [], description: c.description, args: c.argumentHint })),
    ...src.skills.map((s) => ({ name: s.name, aliases: [], description: `Skill: ${s.description}`, args: '[Auftrag]' })),
  ];
  const seen = new Set<string>();
  const out: Scored[] = [];
  for (const c of all) {
    const key = c.name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      entry: {
        id: `command-${c.name}`,
        label: `/${c.name}`,
        hint: c.args ? `${c.args} · ${c.description}` : c.description,
        target: { kind: 'command', name: c.name, takesArgs: !!c.args },
      },
      score: matchScore(q, c.name, [...c.aliases, c.description]),
    });
  }
  return out;
}

/** Dateien: Auswahl und Reihenfolge wie bei „@“ im Eingabefeld (bricht nach 2000 Kandidaten ab) */
function fileMatches(query: string, files: string[]): Scored[] {
  return fileSuggestions(files, query, PALETTE_GROUP_MAX).map((f) => {
    const name = f.label.toLowerCase();
    const q = query.toLowerCase();
    return {
      entry: { id: `file-${f.value}`, label: f.label, hint: f.hint, target: { kind: 'file', path: f.value } as const },
      score: name.startsWith(q) ? 4 : name.includes(q) ? 2 : 1,
    };
  });
}

/** Gruppen zur Eingabe, je höchstens 5 Einträge; die Gruppe mit dem besten Treffer steht oben */
export function rankPalette(input: string, src: PaletteSources): PaletteSection[] {
  const query = input.trim();
  if (!query) {
    const recent = recentSessions(src.sessions)
      .slice(0, PALETTE_GROUP_MAX)
      .map((m) => sessionEntry(m, relativeTime(m.updated)));
    const sections: PaletteSection[] = [
      { group: 'sessions', title: 'Letzte Sitzungen', entries: recent },
      { group: 'actions', title: TITLES.actions, entries: ACTIONS.slice(0, PALETTE_GROUP_MAX).map(actionEntry) },
    ];
    return sections.filter((s) => s.entries.length);
  }

  const groups: [PaletteGroup, Scored[]][] = [
    ['actions', ACTIONS.map((a) => ({ entry: actionEntry(a), score: matchScore(query, a.label, a.keywords) }))],
    ['sessions', sessionMatches(query, src)],
    [
      'assistants',
      src.assistants.map((a) => ({
        entry: { id: `assistant-${a.id}`, label: a.name, hint: a.description, icon: a.icon, target: { kind: 'assistant', id: a.id } },
        score: matchScore(query, a.name, [a.description]),
      })),
    ],
    ['commands', commandMatches(query, src)],
    ['files', src.hasFolder ? fileMatches(query, src.files) : []],
  ];
  return groups
    .map(([group, list]) => ({ group, hits: best(list) }))
    .filter((g) => g.hits.length)
    .sort((a, b) => b.hits[0]!.score - a.hits[0]!.score)
    .map((g) => ({ group: g.group, title: TITLES[g.group], entries: g.hits.map((h) => h.entry) }));
}

// ───────────────────────── Ausführen ─────────────────────────

/** Der Ausschnitt des AppControllers, den die Palette braucht */
export interface PaletteApp {
  readonly state: { view: string; folders: readonly unknown[]; live: { running: boolean } };
  go(view: 'work' | 'start' | 'knowledge' | 'schedules' | 'settings' | 'help'): void;
  toast(text: string, tone?: 'info' | 'warning' | 'error'): void;
  newSession(opts?: { temporary?: boolean }): Promise<void>;
  pickFolder(): Promise<void>;
  updateSettings(patch: { theme: 'light' | 'dark' }): Promise<void>;
  loadSession(id: string): Promise<void>;
  startWithAssistant(id: string): Promise<void>;
  submit(text: string): Promise<void>;
  insertCommandIntoComposer(name: string): void;
  insertIntoComposerMention(path: string): void;
  openPreview(path: string): void;
}

export interface PaletteHost {
  app: PaletteApp;
  startTour(): void;
  importSessionFile(): Promise<void>;
  isDark(): boolean;
}

/**
 * Auswahl ausführen. `mention` (Umschalt+Enter) setzt eine Datei als „@“-Erwähnung ein.
 * Bis zum ersten `await` läuft alles synchron, damit Datei- und Ordnerwahl die Nutzeraktion noch sehen.
 */
export async function runPaletteEntry(target: PaletteTarget, host: PaletteHost, mention = false): Promise<void> {
  const { app } = host;
  const toWork = () => {
    if (app.state.view !== 'work') app.go('work');
  };
  try {
    switch (target.kind) {
      case 'session':
        await app.loadSession(target.id);
        return;
      case 'assistant':
        await app.startWithAssistant(target.id);
        return;
      case 'file':
        if (mention) {
          app.insertIntoComposerMention(target.path);
          return;
        }
        toWork();
        app.openPreview(target.path);
        return;
      case 'command':
        if (target.takesArgs) {
          toWork();
          app.insertCommandIntoComposer(target.name);
          return;
        }
        // Hinweise der Befehle erscheinen im Verlauf; die Ordnerwahl braucht keinen Wechsel
        if (target.name !== 'ordner') toWork();
        await app.submit(`/${target.name}`);
        return;
      case 'action':
        await runAction(target.action, host);
    }
  } catch (e) {
    app.toast((e as Error).message, 'error');
  }
}

async function runAction(action: PaletteAction, host: PaletteHost): Promise<void> {
  const { app } = host;
  switch (action) {
    case 'new':
    case 'temporary': {
      // während der Arbeit lehnt newSession mit einem Hinweis ab; dann bleibt die Ansicht stehen
      const running = app.state.live.running;
      if (action === 'new') await app.newSession();
      else await app.newSession({ temporary: true });
      if (!running) app.go(action === 'temporary' || app.state.folders.length ? 'work' : 'start');
      return;
    }
    case 'folder':
      await app.pickFolder();
      return;
    case 'knowledge':
    case 'schedules':
    case 'settings':
    case 'help':
      app.go(action);
      return;
    case 'theme':
      await app.updateSettings({ theme: host.isDark() ? 'light' : 'dark' });
      return;
    case 'tour':
      host.startTour();
      return;
    case 'import':
      await host.importSessionFile();
  }
}
