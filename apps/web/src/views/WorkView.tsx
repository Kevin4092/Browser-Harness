import { FolderOpen, SidebarSimple } from '@phosphor-icons/react';
import { app } from '../state/app';
import { Composer } from '../ui/Composer';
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

  return (
    <div className={`work${sideOpen ? ' has-side' : ''}`}>
      <main className="chat" aria-label="Gespräch">
        <header className="chat-head">
          <h1 className="chat-title">{empty ? 'Neue Sitzung' : title}</h1>
          {!sideOpen && (
            <button type="button" className="quiet-btn" onClick={() => app.setSide({ open: true })} aria-label="Seitenbereich öffnen">
              <SidebarSimple size={18} weight="bold" aria-hidden mirrored /> Aufgaben und Vorschau
            </button>
          )}
        </header>
        {empty ? <EmptyChat /> : <Conversation />}
        <div className="chat-bottom">
          {pending[0] ? <PromptPanel request={pending[0]} queued={pending.length - 1} /> : <Composer />}
          <StatusBar />
        </div>
      </main>
      <SidePanel />
    </div>
  );
}

function EmptyChat() {
  const folders = useApp((s) => s.folders);
  const fsSupported = useApp((s) => s.fsSupported);
  return (
    <div className="conversation">
      <div className="conversation-inner empty-chat">
        <h2 className="empty-title">Woran arbeiten wir?</h2>
        {folders.length ? (
          <p className="quiet">
            Ich habe Zugriff auf {folders.length === 1 ? <strong>{folders[0]!.name}</strong> : <>{folders.length} Ordner</>}. Beschreib, was ich tun soll – mit <strong>@</strong> verweist du auf eine Datei, mit <strong>/</strong> auf einen Befehl.
          </p>
        ) : (
          <>
            <p className="quiet">Ohne Ordner kann ich nur chatten. Für die Arbeit an Dateien gib einen Ordner frei.</p>
            <p>
              <button type="button" className="btn" onClick={() => void app.pickFolder()}>
                <FolderOpen size={18} weight="bold" aria-hidden /> {fsSupported ? 'Ordner freigeben' : 'Ordner hochladen'}
              </button>
            </p>
          </>
        )}
        {folders.length > 0 && (
          <ul className="examples is-compact">
            {EXAMPLES.slice(0, 4).map(({ icon: Icon, text }) => (
              <li key={text}>
                <button type="button" className="example" onClick={() => app.insertIntoComposer(text)}>
                  <Icon size={26} weight="duotone" aria-hidden className="example-icon" />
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
