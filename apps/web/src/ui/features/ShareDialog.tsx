/**
 * Dialog „Sitzung weitergeben“ (Dialog { type: 'share'; sessionId? }).
 * Sitzungsdatei zum Weiterarbeiten (Arbeitsschritte nur auf Wunsch) oder Markdown zum Lesen (Arbeitsschritte immer).
 */
import { DownloadSimple } from '@phosphor-icons/react';
import { useState } from 'react';
import { shareSession, type ShareFormat } from '../../state/features/share';
import { Dialog } from '../Dialog';
import { useApp } from '../hooks';

export function ShareDialog({ sessionId, onClose }: { sessionId?: string; onClose(): void }) {
  const title = useApp((s) => (!sessionId || sessionId === s.session.id ? s.session.title : (s.sessions.find((m) => m.id === sessionId)?.title ?? 'Sitzung')));
  const [format, setFormat] = useState<ShareFormat>('session');
  const [withSteps, setWithSteps] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const run = async () => {
    setBusy(true);
    setErr(null);
    try {
      await shareSession(sessionId, format, format === 'session' && withSteps);
      onClose();
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <Dialog
      title="Sitzung weitergeben"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void run()}>
            <DownloadSimple size={16} />
            {busy ? 'Wird erstellt …' : 'Herunterladen'}
          </button>
          <button type="button" className="btn btn-quiet" onClick={onClose}>
            Abbrechen
          </button>
        </>
      }
    >
      <p className="share-title quiet">{title}</p>
      <fieldset className="radio-group">
        <legend className="sr-only">Wofür ist die Datei?</legend>
        <label className={`choice${format === 'session' ? ' is-on' : ''}`}>
          <input type="radio" name="share-format" checked={format === 'session'} onChange={() => setFormat('session')} />
          <span>
            <span className="choice-label">Zum Weiterarbeiten (Sitzungsdatei)</span>
            <span className="choice-desc">Lässt sich in Browser Harness importieren und fortsetzen.</span>
          </span>
        </label>
        <label className={`choice${format === 'markdown' ? ' is-on' : ''}`}>
          <input type="radio" name="share-format" checked={format === 'markdown'} onChange={() => setFormat('markdown')} />
          <span>
            <span className="choice-label">Zum Lesen (Markdown)</span>
            <span className="choice-desc">Eine Textdatei, die sich mit jedem Editor öffnen lässt.</span>
          </span>
        </label>
      </fieldset>
      {format === 'session' ? (
        <>
          <label className="toggle share-steps">
            <input type="checkbox" checked={withSteps} onChange={(e) => setWithSteps(e.target.checked)} />
            <span>Arbeitsschritte mitgeben. Sie können Inhalte gelesener Dateien enthalten.</span>
          </label>
          <p className="quiet small share-hint">Der Text angehängter Dateien gehört zu deiner Nachricht und steht auch ohne Arbeitsschritte in der Sitzungsdatei.</p>
        </>
      ) : (
        <p className="warning-text share-hint">Die Markdown-Datei enthält immer die Arbeitsschritte mit gekürzten Ergebnissen und damit möglicherweise Inhalte gelesener Dateien.</p>
      )}
      <p className="warning-text share-hint">Die Datei enthält das Gespräch im Klartext. Gib sie nur an Personen weiter, die den Inhalt sehen dürfen.</p>
      {err && <p className="error-text">{err}</p>}
    </Dialog>
  );
}
