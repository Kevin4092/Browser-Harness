import { useEffect } from 'react';
import { app } from '../state/app';
import { isAbortKey } from '../state/features/tour';
import { Dialogs } from '../ui/Dialogs';
import { useApp } from '../ui/hooks';
import { Sidebar } from '../ui/Sidebar';
import { AdminView } from './AdminView';
import { ArchiveView } from './ArchiveView';
import { AssistantsView } from './AssistantsView';
import { Announcements } from '../ui/Announcements';
import { Tour } from '../ui/features/Tour';
import { HelpView } from './HelpView';
import { KnowledgeView } from './KnowledgeView';
import { SettingsView } from './SettingsView';
import { StartView } from './StartView';
import { WorkView } from './WorkView';

export function App() {
  const phase = useApp((s) => s.phase);
  const view = useApp((s) => s.view);
  const message = useApp((s) => s.bootMessage);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Strg+K (Mac: Cmd+K): Befehlspalette – nicht, solange ein Dialog oder eine Rückfrage offen ist
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        const s = app.state;
        if (s.phase !== 'ready') return;
        e.preventDefault();
        if (!s.dialog && !s.pending.length && !s.tour && !document.querySelector('dialog[open]')) app.openDialog({ type: 'palette' });
        return;
      }
      if (!isAbortKey(e)) return;
      if (document.querySelector('dialog[open]')) return;
      const s = app.state;
      if (s.live.running || (s.index && !s.index.finished)) {
        e.preventDefault();
        app.abort();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (phase === 'booting') {
    return (
      <div className="boot" aria-busy="true">
        <p className="wordmark">Browser Harness</p>
        <p className="quiet">Wird gestartet …</p>
      </div>
    );
  }
  if (phase === 'offline' || phase === 'error') {
    return (
      <div className="boot">
        <p className="wordmark">Browser Harness</p>
        <h1 className="boot-title">{phase === 'offline' ? 'Der Server ist gerade nicht erreichbar.' : 'Das hat nicht geklappt.'}</h1>
        <p className="quiet">{phase === 'offline' ? 'Prüfe deine Verbindung zum Firmennetz und versuche es noch einmal.' : message}</p>
        {phase === 'offline' && message && <p className="quiet small">{message}</p>}
        <button type="button" className="btn btn-primary" onClick={() => void app.boot()}>
          Erneut versuchen
        </button>
      </div>
    );
  }

  return (
    <>
      <Announcements />
      {view === 'start' ? (
        <StartView />
      ) : (
        <div className="shell">
          <Sidebar />
          {view === 'work' && <WorkView />}
          {view === 'knowledge' && <KnowledgeView />}
          {view === 'settings' && <SettingsView />}
          {view === 'admin' && <AdminView />}
          {view === 'help' && <HelpView />}
          {view === 'archive' && <ArchiveView />}
          {view === 'assistants' && <AssistantsView />}
        </div>
      )}
      <Dialogs />
      <Tour />
      <Toast />
    </>
  );
}

function Toast() {
  const toast = useApp((s) => s.toast);
  if (!toast) return null;
  return (
    <div className={`toast is-${toast.tone}`} role={toast.tone === 'error' ? 'alert' : 'status'}>
      {toast.text}
    </div>
  );
}
