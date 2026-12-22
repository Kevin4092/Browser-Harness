import { EyeSlash, FolderOpen, SidebarSimple } from '@phosphor-icons/react';
import { useEffect, useMemo, useRef } from 'react';
import { textOf } from '../state/conversation';
import { AssistantIcon } from '../ui/assistant-icons';
import { MenuSelect } from '../ui/Menu';
import { speak, useSpeechMode } from '../ui/speech';
import { app, isLiveDocument } from '../state/app';
import { Composer } from '../ui/Composer';
import { QuotaBanner } from '../ui/features/QuotaMeter';
import { Conversation } from '../ui/Conversation';
import { useApp } from '../ui/hooks';
import { PromptPanel } from '../ui/Prompts';
import { SidePanel } from '../ui/SidePanel';
import { StatusBar } from '../ui/StatusBar';
import { EXAMPLES } from './StartView';

export function WorkView() {
  const title = useApp((s) => s.session.title);
  const empty = useApp((s) => s.session.messages.length === 0 && !s.live.running && s.notices.length === 0);
  const pending = useApp((s) => s.pending);
  const sideOpen = useApp((s) => s.side.open);
  const wide = useApp(
    (s) => s.side.open && !s.sideNarrow && (s.side.tab === 'browser' || (s.side.tab === 'preview' && !!s.previewPath && (isLiveDocument(s.previewPath) || /\.pdf$/i.test(s.previewPath)))),
  );
  const temporary = useApp((s) => !!s.session.temporary);
  useVoiceModeReadAloud();

  return (
    <div className={`work${sideOpen ? ' has-side' : ''}${wide ? ' is-wide' : ''}`}>
      <main className="chat" aria-label="Gespräch">
        {temporary && (
          <p className="temp-banner" role="status">
            <EyeSlash size={16} aria-hidden /> Temporärer Chat – wird nicht gespeichert und ist beim Verlassen weg. Das Gedächtnis bleibt unberührt.
          </p>
        )}
        <header className="chat-head">
          <h1 className="chat-title">{empty ? (temporary ? 'Temporärer Chat' : 'Neue Sitzung') : title}</h1>
          <div className="chat-head-tools">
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
        {empty ? <EmptyChat /> : <Conversation />}
        <div className="chat-bottom">
          <QuotaBanner />
          {pending[0] ? <PromptPanel request={pending[0]} queued={pending.length - 1} /> : <Composer />}
          <StatusBar />
        </div>
      </main>
      <SidePanel />
    </div>
  );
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
