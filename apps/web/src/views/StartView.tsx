import { Binoculars, Camera, ClipboardText, Envelope, EyeSlash, FilePdf, FolderOpen, MagnifyingGlass, Table, X } from '@phosphor-icons/react';
import { AssistantIcon } from '../ui/assistant-icons';
import { relativeTime } from '../agent/stores/folders';
import { app } from '../state/app';
import { useApp } from '../ui/hooks';

export const EXAMPLES = [
  { icon: FilePdf, text: 'Fasse alle PDFs in diesem Ordner zusammen.' },
  { icon: Table, text: 'Erstelle aus den Rechnungen eine Excel-Übersicht mit Nummer, Datum und Betrag.' },
  { icon: Camera, text: 'Benenne die Fotos nach dem Aufnahmedatum um.' },
  { icon: MagnifyingGlass, text: 'Finde alle Verträge mit einer Kündigungsfrist unter drei Monaten.' },
  { icon: Envelope, text: 'Entwirf eine Antwort auf die neueste E-Mail in diesem Ordner.' },
  { icon: ClipboardText, text: 'Mach aus meinen Notizen ein Protokoll als Word-Datei.' },
];

async function runExample(text: string) {
  if (!app.state.folders.length) {
    await app.pickFolder();
    if (!app.state.folders.length) return;
  }
  app.go('work');
  app.insertIntoComposer(text);
}

const RESEARCH_EXAMPLE = {
  label: 'Recherchiere gründlich, mit Quellen: Welche Regeln gelten für die E-Rechnung?',
  text: '/recherche Welche Regeln und Übergangsfristen gelten in Deutschland für die E-Rechnung zwischen Unternehmen?',
};

/** Braucht keinen Ordner */
function runResearchExample() {
  if (!app.state.folders.length) app.chatWithoutFolder();
  else app.go('work');
  app.insertIntoComposer(RESEARCH_EXAMPLE.text);
}

export function StartView() {
  const fsSupported = useApp((s) => s.fsSupported);
  const recent = useApp((s) => s.recent);
  const sessions = useApp((s) => s.sessions);
  const assistants = useApp((s) => s.assistants);
  const user = useApp((s) => s.user);
  const canSearch = useApp((s) => !!s.config?.features.webSearch);
  const isAdmin = useApp((s) => !!s.user?.roles.includes('admin'));
  const firstName = user?.name.split(' ')[0];

  return (
    <div className="start">
      <header className="start-top">
        <nav aria-label="Hauptnavigation" className="start-nav">
          {sessions.length > 0 && (
            <button type="button" className="quiet-btn" onClick={() => app.go('work')}>
              Sitzungen
            </button>
          )}
          <button type="button" className="quiet-btn" onClick={() => app.go('knowledge')}>
            Wissen
          </button>
          <button type="button" className="quiet-btn" onClick={() => app.go('assistants')}>
            Assistenten
          </button>
          <button type="button" className="quiet-btn" onClick={() => app.go('settings')}>
            Einstellungen
          </button>
          {isAdmin && (
            <button type="button" className="quiet-btn" onClick={() => app.go('admin')}>
              Verwaltung
            </button>
          )}
          <button type="button" className="quiet-btn" onClick={() => app.go('help')}>
            Hilfe
          </button>
        </nav>
      </header>

      <main className="start-main">
        <h1 className="greeting">{firstName && firstName !== 'Entwickler' ? `${firstName}, woran arbeiten wir heute?` : 'Woran arbeiten wir heute?'}</h1>
        <p className="start-lead">Gib einen Ordner frei. Ich lese, durchsuche und bearbeite die Dateien darin – jede Änderung siehst du vorher und kannst sie zurücknehmen.</p>

        {!fsSupported && (
          <p className="warning-text start-warning">
            Dein Browser kann Ordner nicht direkt freigeben. Am besten öffnest du diese Seite in Microsoft Edge oder Google Chrome. Hier kannst du einen Ordner hochladen und die Ergebnisse herunterladen.
          </p>
        )}

        <div className="start-actions">
          <button type="button" className="btn btn-primary btn-large" onClick={() => void app.pickFolder()}>
            <FolderOpen size={22} aria-hidden />
            {fsSupported ? 'Ordner freigeben' : 'Ordner hochladen'}
          </button>
          <button type="button" className="btn btn-quiet btn-large" onClick={() => app.chatWithoutFolder()}>
            Ohne Ordner chatten
          </button>
          <button
            type="button"
            className="btn btn-quiet btn-large"
            onClick={async () => {
              await app.newSession({ temporary: true });
              app.go('work');
            }}
          >
            <EyeSlash size={20} aria-hidden /> Temporärer Chat
          </button>
        </div>

        {assistants.length > 0 && (
          <section className="start-section" aria-labelledby="assistenten-start-h">
            <h2 id="assistenten-start-h" className="section-title">
              Assistenten
            </h2>
            <ul className="examples">
              {assistants.slice(0, 6).map((a) => (
                <li key={a.id}>
                  <button type="button" className="example" onClick={() => void app.startWithAssistant(a.id)}>
                    <span className="example-icon">
                      <AssistantIcon name={a.icon} size={24} />
                    </span>
                    <strong>{a.name}</strong>
                    <span className="quiet small">{a.description}</span>
                  </button>
                </li>
              ))}
            </ul>
            {assistants.length > 6 && (
              <p className="start-demo">
                <button type="button" className="link" onClick={() => app.go('assistants')}>
                  Alle {assistants.length} Assistenten
                </button>
              </p>
            )}
          </section>
        )}

        {fsSupported && recent.length > 0 && (
          <section className="start-section" aria-labelledby="zuletzt-h">
            <h2 id="zuletzt-h" className="section-title">
              Zuletzt genutzt
            </h2>
            <ul className="recent">
              {recent.slice(0, 6).map((f) => (
                <li key={f.id}>
                  <button type="button" className="recent-btn" onClick={() => void app.openRecent(f)}>
                    <FolderOpen size={20} aria-hidden />
                    <span className="recent-name">{f.name}</span>
                    <span className="recent-time">{relativeTime(f.lastUsed)}</span>
                  </button>
                  <button type="button" className="icon-btn row-action" aria-label={`${f.name} aus der Liste entfernen`} title="Aus der Liste entfernen" onClick={() => void app.forgetRecent(f.id)}>
                    <X size={14} />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {sessions.length > 0 && (
          <section className="start-section" aria-labelledby="weiter-h">
            <h2 id="weiter-h" className="section-title">
              Weiterarbeiten
            </h2>
            <ul className="recent">
              {sessions.filter((m) => !m.archived).slice(0, 3).map((m) => (
                <li key={m.id}>
                  <button type="button" className="recent-btn" onClick={() => void app.loadSession(m.id)}>
                    <span className="recent-name">{m.title}</span>
                    <span className="recent-time">{relativeTime(m.updated)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="start-section" aria-labelledby="beispiele-h">
          <h2 id="beispiele-h" className="section-title">
            Zum Beispiel
          </h2>
          <ul className="examples">
            {canSearch && (
              <li>
                <button type="button" className="example" onClick={() => runResearchExample()}>
                  <Binoculars size={24} aria-hidden className="example-icon" />
                  <span>{RESEARCH_EXAMPLE.label}</span>
                </button>
              </li>
            )}
            {EXAMPLES.map(({ icon: Icon, text }) => (
              <li key={text}>
                <button type="button" className="example" onClick={() => void runExample(text)}>
                  <Icon size={24} aria-hidden className="example-icon" />
                  <span>{text}</span>
                </button>
              </li>
            ))}
          </ul>
          <p className="start-demo">
            <button type="button" className="link" onClick={() => void app.startDemo()}>
              Mit einem Beispielordner ausprobieren
            </button>
          </p>
        </section>
      </main>
    </div>
  );
}
