import { ArrowCounterClockwise, Trash } from '@phosphor-icons/react';
import { useMemo } from 'react';
import { relativeTime } from '../agent/stores/folders';
import { app } from '../state/app';
import { useApp } from '../ui/hooks';

export function ArchiveView() {
  const sessions = useApp((s) => s.sessions);
  const archived = useMemo(() => sessions.filter((m) => m.archived), [sessions]);
  return (
    <main className="page" aria-labelledby="archiv-h">
      <h1 id="archiv-h" className="page-title">
        Archiv
      </h1>
      <p className="quiet">Archivierte Sitzungen verschwinden aus der Seitenleiste, bleiben aber erhalten und durchsuchbar.</p>
      {!archived.length && <p className="quiet">Das Archiv ist leer.</p>}
      <ul className="plain-list">
        {archived.map((m) => (
          <li key={m.id} className="plain-item">
            <button type="button" className="link archive-title" onClick={() => void app.loadSession(m.id)}>
              {m.title}
            </button>
            <span className="quiet small">{relativeTime(m.updated)}</span>
            <span className="row-actions is-visible">
              <button type="button" className="quiet-btn" onClick={() => void app.updateSessionMeta(m.id, { archived: false })}>
                <ArrowCounterClockwise size={14} weight="bold" aria-hidden /> Wiederherstellen
              </button>
              <button
                type="button"
                className="quiet-btn"
                onClick={() => {
                  if (confirm(`Sitzung „${m.title}“ endgültig löschen?`)) void app.deleteSession(m.id);
                }}
              >
                <Trash size={14} weight="bold" aria-hidden /> Löschen
              </button>
            </span>
          </li>
        ))}
      </ul>
    </main>
  );
}
