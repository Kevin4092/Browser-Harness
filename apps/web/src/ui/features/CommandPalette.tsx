/**
 * Befehlspalette (Strg+K, Dialog { type: 'palette' }): Eingabefeld als combobox über einer listbox.
 * Rangfolge und Ausführen liegen in state/features/palette.ts.
 */
import {
  ArrowSquareIn,
  Books,
  ChatCircle,
  CircleHalf,
  Clock,
  EyeSlash,
  FolderPlus,
  GearSix,
  type Icon,
  PencilSimple,
  Question,
  Signpost,
  Terminal,
} from '@phosphor-icons/react';
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import type { SessionSearchHit } from '../../agent/protocol';
import { app } from '../../state/app';
import { CONTENT_SEARCH_MIN, type PaletteAction, type PaletteEntry, rankPalette, runPaletteEntry } from '../../state/features/palette';
import { importSessionFile } from '../../state/features/share';
import { startTour } from '../../state/features/tour';
import { AssistantIcon } from '../assistant-icons';
import { Dialog } from '../Dialog';
import { useApp, useDebounced } from '../hooks';
import { fileIcon } from '../icons';

const PLACEHOLDER = 'Sitzung, Assistent, Befehl oder Datei suchen';
const LIST_ID = 'palette-list';
const MENTION_ID = 'palette-mention-hint';

const ACTION_ICONS: Record<PaletteAction, Icon> = {
  new: PencilSimple,
  temporary: EyeSlash,
  folder: FolderPlus,
  knowledge: Books,
  settings: GearSix,
  help: Question,
  schedules: Clock,
  theme: CircleHalf,
  tour: Signpost,
  import: ArrowSquareIn,
};

export function CommandPalette({ onClose }: { onClose(): void }) {
  const sessions = useApp((s) => s.sessions);
  const assistants = useApp((s) => s.assistants);
  const commands = useApp((s) => s.extensions.commands);
  const skills = useApp((s) => s.skills);
  const files = useApp((s) => s.fileIndex);
  const hasFolder = useApp((s) => s.folders.length > 0);
  const [query, setQuery] = useState('');
  const [activeId, setActiveId] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  // vor dem Öffnen des Dialogs merken, wohin der Fokus beim Abbrechen zurückgeht
  const [opener] = useState(() => document.activeElement as HTMLElement | null);

  // Inhaltssuche ab 3 Zeichen; Treffer gelten nur für die Eingabe, zu der sie gesucht wurden
  const q = query.trim();
  const debounced = useDebounced(q, 250);
  const [content, setContent] = useState<{ query: string; hits: SessionSearchHit[] }>({ query: '', hits: [] });
  useEffect(() => {
    if (debounced.length < CONTENT_SEARCH_MIN) return;
    let alive = true;
    app.searchSessions(debounced).then(
      (hits) => alive && setContent({ query: debounced, hits }),
      () => alive && setContent({ query: debounced, hits: [] }),
    );
    return () => {
      alive = false;
    };
  }, [debounced]);
  const searching = q.length >= CONTENT_SEARCH_MIN && content.query !== q;

  const sections = useMemo(
    () => rankPalette(q, { sessions, contentHits: content.query === q ? content.hits : [], assistants, commands, skills, files, hasFolder }),
    [q, sessions, content, assistants, commands, skills, files, hasFolder],
  );
  const entries = sections.flatMap((s) => s.entries);
  const active = entries.find((e) => e.id === activeId) ?? entries[0];
  // je Eintrag eindeutig (Vorlesegeräte merken den Wechsel); kodiert, weil Kennungen keine Leerzeichen dürfen
  const domId = (e: PaletteEntry) => `palette-opt-${encodeURIComponent(e.id)}`;
  const activeDomId = active ? domId(active) : undefined;
  const hasFiles = sections.some((s) => s.group === 'files');

  // nach dem Dialog (Kind-Effekt zuerst): showModal setzt den Fokus sonst auf „Schließen“
  useEffect(() => input.current?.focus(), []);

  useEffect(() => {
    if (activeDomId) document.getElementById(activeDomId)?.scrollIntoView({ block: 'nearest' });
  }, [activeDomId]);

  function dismiss() {
    onClose();
    requestAnimationFrame(() => {
      if (opener?.isConnected) opener.focus();
    });
  }

  function choose(entry: PaletteEntry, mention: boolean) {
    onClose();
    void runPaletteEntry(entry.target, { app, startTour, importSessionFile, isDark: () => document.documentElement.dataset.theme === 'dark' }, mention);
  }

  function move(step: number) {
    if (!active) return;
    const next = entries[(entries.indexOf(active) + step + entries.length) % entries.length];
    if (next) setActiveId(next.id);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      move(e.key === 'ArrowDown' ? 1 : -1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (active && !e.repeat) choose(active, e.shiftKey);
    }
  }

  return (
    <Dialog title="Suchen und springen" onClose={dismiss}>
      <div className="palette">
        <input
          ref={input}
          type="text"
          className="palette-input"
          role="combobox"
          aria-label={PLACEHOLDER}
          aria-expanded={entries.length > 0}
          aria-controls={LIST_ID}
          aria-activedescendant={activeDomId}
          aria-describedby={hasFiles ? MENTION_ID : undefined}
          aria-autocomplete="list"
          autoComplete="off"
          spellCheck={false}
          placeholder={PLACEHOLDER}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActiveId(null);
            if (list.current) list.current.scrollTop = 0;
          }}
          onKeyDown={onKeyDown}
        />
        <div ref={list} id={LIST_ID} className="palette-list" role="listbox" aria-label="Treffer">
          {sections.map((section) => (
            <div key={section.group} role="group" aria-labelledby={`palette-group-${section.group}`}>
              <div id={`palette-group-${section.group}`} className="palette-heading" role="presentation">
                {section.title}
              </div>
              {section.entries.map((entry) => (
                <div
                  key={entry.id}
                  id={domId(entry)}
                  role="option"
                  aria-selected={entry === active}
                  className={`palette-option${entry === active ? ' is-active' : ''}`}
                  // der Fokus bleibt im Eingabefeld
                  onMouseDown={(e) => e.preventDefault()}
                  // nur echte Mausbewegung wählt aus, nicht das Scrollen unter dem Zeiger
                  onMouseMove={() => setActiveId(entry.id)}
                  onClick={(e) => choose(entry, e.shiftKey)}
                >
                  <span className="palette-icon" aria-hidden>
                    <EntryIcon entry={entry} />
                  </span>
                  <span className="palette-label">{entry.label}</span>
                  {entry.hint && <span className="palette-hint">{entry.hint}</span>}
                </div>
              ))}
            </div>
          ))}
        </div>
        <p className="palette-empty" role="status">
          {q && !entries.length && !searching ? 'Nichts gefunden.' : ''}
        </p>
        {hasFiles && (
          <p id={MENTION_ID} className="palette-foot">
            <kbd>Umschalt</kbd> + <kbd>Enter</kbd> setzt eine Datei als @-Erwähnung ein.
          </p>
        )}
      </div>
    </Dialog>
  );
}

function EntryIcon({ entry }: { entry: PaletteEntry }) {
  const target = entry.target;
  if (target.kind === 'assistant') return <AssistantIcon name={entry.icon} size={18} />;
  const Symbol =
    target.kind === 'action' ? ACTION_ICONS[target.action] : target.kind === 'session' ? ChatCircle : target.kind === 'command' ? Terminal : fileIcon(target.path);
  return <Symbol size={18} />;
}
