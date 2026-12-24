import { EyeSlash, FolderOpen, MagnifyingGlass, PencilSimple, SidebarSimple } from '@phosphor-icons/react';
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { textOf } from '../state/conversation';
import { AssistantIcon } from '../ui/assistant-icons';
import { MenuSelect } from '../ui/Menu';
import { speak, useSpeechMode } from '../ui/speech';
import { app } from '../state/app';
import { readWidth, writeWidth } from '../state/features/side-width';
import { Composer } from '../ui/Composer';
import { QuotaBanner } from '../ui/features/QuotaMeter';
import { Conversation } from '../ui/Conversation';
import { useApp } from '../ui/hooks';
import { MissingFolders } from '../ui/ProjectMenu';
import { PromptPanel } from '../ui/Prompts';
import { SidePanel } from '../ui/SidePanel';
import { StatusBar } from '../ui/StatusBar';
import { EXAMPLES } from './StartView';

export function WorkView() {
  const title = useApp((s) => s.session.title);
  const empty = useApp((s) => s.session.messages.length === 0 && !s.live.running && s.notices.length === 0);
  const pending = useApp((s) => s.pending);
  const sideOpen = useApp((s) => s.side.open);
  // Dokumente und der Browser bekommen von selbst mehr Platz, für alle Dateien gleich viel
  const wide = useApp((s) => s.side.open && (s.side.tab === 'browser' || (s.side.tab === 'preview' && !!s.previewPath)));
  const side = useSideWidth();
  const big = useBigPreview();
  const temporary = useApp((s) => !!s.session.temporary);
  const sidebarOpen = useApp((s) => s.sidebarOpen);
  const sessionId = useApp((s) => s.session.id);
  const [searchOpen, setSearchOpen] = useState(false);
  useVoiceModeReadAloud();

  useEffect(() => {
    setSearchOpen(false);
  }, [sessionId, empty]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
        if (empty || app.state.dialog || document.querySelector('dialog[open]')) return;
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [empty]);

  return (
    <div
      className={`work${sideOpen ? ' has-side' : ''}${wide ? ' is-wide' : ''}${big.on ? ' is-big' : ''}`}
      data-own={side.own === null ? undefined : ''}
      style={side.own === null ? undefined : ({ '--side-own': `${side.own}px` } as CSSProperties)}
    >
      <main className="chat" aria-label="Gespräch">
        {temporary && (
          <p className="temp-banner" role="status">
            <EyeSlash size={16} aria-hidden /> Temporärer Chat – wird nicht gespeichert und ist beim Verlassen weg. Das Gedächtnis bleibt unberührt.
          </p>
        )}
        <header className="chat-head">
          <button
            type="button"
            className="icon-btn"
            aria-label={sidebarOpen ? 'Seitenleiste ausblenden' : 'Seitenleiste einblenden'}
            aria-pressed={sidebarOpen}
            title={sidebarOpen ? 'Seitenleiste ausblenden (Strg+B)' : 'Seitenleiste einblenden (Strg+B)'}
            onClick={() => app.toggleSidebar()}
          >
            <SidebarSimple size={18} aria-hidden />
          </button>
          <SessionTitle empty={empty} temporary={temporary} title={title} />
          <div className="chat-head-tools">
            {!empty && (
              <button
                type="button"
                className={`icon-btn${searchOpen ? ' is-on' : ''}`}
                aria-label="Im Gespräch suchen"
                aria-pressed={searchOpen}
                title="Im Gespräch suchen (Strg+Umschalt+F)"
                onClick={() => setSearchOpen((v) => !v)}
              >
                <MagnifyingGlass size={17} aria-hidden />
              </button>
            )}
            <AssistantPicker />
            <button type="button" className={`quiet-btn${temporary ? ' is-on' : ''}`} aria-pressed={temporary} onClick={() => void app.setTemporary(!temporary)} title="Temporärer Chat: nicht speichern">
              <EyeSlash size={16} aria-hidden /> Temporär
            </button>
          {!sideOpen && (
            <button type="button" className="quiet-btn" onClick={() => app.setSide({ open: true })} aria-label="Seitenbereich öffnen">
              <SidebarSimple size={18} aria-hidden mirrored /> Aufgaben und Vorschau
            </button>
          )}
          </div>
        </header>
        {empty ? <EmptyChat /> : <Conversation searchOpen={searchOpen} onCloseSearch={() => setSearchOpen(false)} />}
        <div className="chat-bottom">
          <QuotaBanner />
          <MissingFolders />
          {pending[0] ? <PromptPanel request={pending[0]} queued={pending.length - 1} /> : <Composer />}
          <StatusBar />
        </div>
      </main>
      <SidePanel big={big.on} onBig={big.set} onWidth={side.set} />
    </div>
  );
}

/** Sitzungstitel in der Kopfzeile: bei gespeicherten Sitzungen per Klick direkt umbenennbar */
function SessionTitle({ empty, temporary, title }: { empty: boolean; temporary: boolean; title: string }) {
  const sessionId = useApp((s) => s.session.id);
  const saved = useApp((s) => s.sessions.some((x) => x.id === s.session.id));
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title);
  const canRename = !empty && !temporary && saved;

  useEffect(() => {
    setEditing(false);
  }, [sessionId]);

  if (editing && canRename) {
    const commit = () => {
      setEditing(false);
      const next = draft.trim();
      if (next && next !== title) void app.renameSession(sessionId, next);
    };
    return (
      <input
        className="chat-title-input"
        autoFocus
        aria-label="Titel der Sitzung"
        value={draft}
        maxLength={120}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commit();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            setEditing(false);
          }
        }}
      />
    );
  }

  const label = empty ? (temporary ? 'Temporärer Chat' : 'Neue Sitzung') : title;
  if (!canRename) return <h1 className="chat-title">{label}</h1>;
  return (
    <h1 className="chat-title">
      <button
        type="button"
        className="chat-title-btn"
        title="Klicken zum Umbenennen"
        onClick={() => {
          setDraft(title);
          setEditing(true);
        }}
      >
        <span className="chat-title-text">{label}</span>
        <PencilSimple size={14} className="chat-title-edit" aria-hidden />
      </button>
    </h1>
  );
}

/** Selbst gewählte Breite des Seitenbereichs */
function useSideWidth() {
  const userId = useApp((s) => s.user?.id ?? '');
  const [own, setOwn] = useState(() => readWidth(userId));
  const set = (width: number | null) => {
    setOwn(width);
    writeWidth(userId, width);
  };
  return { own, set };
}

/** „Groß ansehen“: endet von selbst, sobald es nichts anzusehen gibt oder ich im Gespräch eine Rückfrage habe */
function useBigPreview() {
  const possible = useApp((s) => s.side.open && s.side.tab === 'preview' && !!s.previewPath && !s.pending.length);
  const sessionId = useApp((s) => s.session.id);
  const [wanted, set] = useState(false);
  const on = wanted && possible;
  useEffect(() => set(false), [possible, sessionId]);
  useEffect(() => {
    if (!on) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('dialog[open], [role="menu"], [role="listbox"]:not(.completion)')) return;
      // Vor der App drankommen: Escape soll hier nur verkleinern, nicht den laufenden Auftrag abbrechen
      e.preventDefault();
      set(false);
      document.querySelector<HTMLElement>('[data-big-toggle]')?.focus();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [on]);
  return { on, set };
}

function AssistantPicker() {
  const assistants = useApp((s) => s.assistants);
  const id = useApp((s) => s.session.assistantId ?? '');
  const running = useApp((s) => s.live.running);
  if (!assistants.length) return null;
  const current = assistants.find((a) => a.id === id);
  return (
    <MenuSelect
      label="Assistent"
      placement="down"
      value={id}
      disabled={running}
      options={[{ value: '', label: 'Ohne Assistent', description: 'Der Agent mit deinen Einstellungen' }, ...assistants.map((a) => ({ value: a.id, label: a.name, description: a.description }))]}
      onChange={(v) => void app.setAssistant(v || null)}
    >
      {current ? <AssistantIcon name={current.icon} size={16} /> : null}
      {current ? current.name : 'Ohne Assistent'}
    </MenuSelect>
  );
}

/** Sprachmodus: fertige Antworten automatisch vorlesen */
function useVoiceModeReadAloud() {
  const running = useApp((s) => s.live.running);
  const voiceMode = useApp((s) => s.settings.voiceMode);
  const mode = useSpeechMode();
  const was = useRef(running);
  useEffect(() => {
    if (was.current && !running && voiceMode && mode) {
      const msgs = app.state.session.messages;
      const last = [...msgs].reverse().find((m) => m.role === 'assistant' && textOf(m).trim());
      if (last) void speak(`auto-${msgs.length}`, textOf(last), mode);
    }
    was.current = running;
  }, [running, voiceMode, mode]);
}

function EmptyChat() {
  const folders = useApp((s) => s.folders);
  const fsSupported = useApp((s) => s.fsSupported);
  const assistants = useApp((s) => s.assistants);
  const assistantId = useApp((s) => s.session.assistantId);
  const assistant = useMemo(() => assistants.find((a) => a.id === assistantId), [assistants, assistantId]);
  if (assistant) {
    return (
      <div className="conversation">
        <div className="conversation-inner empty-chat">
          <span className="assistant-icon is-large">
            <AssistantIcon name={assistant.icon} size={28} />
          </span>
          <h2 className="empty-title">{assistant.name}</h2>
          {assistant.description && <p className="quiet">{assistant.description}</p>}
          {!!assistant.starters?.length && (
            <ul className="examples is-compact">
              {assistant.starters.map((t) => (
                <li key={t}>
                  <button type="button" className="example" onClick={() => app.insertIntoComposer(t)}>
                    <span>{t}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    );
  }
  return (
    <div className="conversation">
      <div className="conversation-inner empty-chat">
        <h2 className="empty-title">Woran arbeiten wir?</h2>
        {folders.length ? (
          <p className="quiet">
            Ich habe Zugriff auf {folders.length === 1 ? <strong>{folders[0]!.name}</strong> : <>{folders.length} Ordner</>}.
          </p>
        ) : (
          <>
            <p className="quiet">Ohne Ordner kann ich nur chatten. Für die Arbeit an Dateien gib einen Ordner frei.</p>
            <p>
              <button type="button" className="btn" onClick={() => void app.pickFolder()}>
                <FolderOpen size={18} aria-hidden /> {fsSupported ? 'Ordner freigeben' : 'Ordner hochladen'}
              </button>
            </p>
          </>
        )}
        {folders.length > 0 && (
          <ul className="examples is-compact">
            {EXAMPLES.slice(0, 4).map(({ icon: Icon, text }) => (
              <li key={text}>
                <button type="button" className="example" onClick={() => app.insertIntoComposer(text)}>
                  <Icon size={22} aria-hidden className="example-icon" />
                  <span>{text}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
