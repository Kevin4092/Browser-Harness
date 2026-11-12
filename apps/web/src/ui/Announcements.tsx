import { Info, Warning, WarningCircle, X } from '@phosphor-icons/react';
import { useMemo } from 'react';
import { app } from '../state/app';
import { useApp } from './hooks';

/** Ankündigungen der Verwaltung oben in der App (wichtig = nicht wegklickbar) */
export function Announcements() {
  const config = useApp((s) => s.config);
  const dismissed = useApp((s) => s.dismissedAnnouncements);
  const list = useMemo(() => app.activeAnnouncements(), [config, dismissed]);
  if (!list.length) return null;
  return (
    <div className="announcements" role="region" aria-label="Ankündigungen">
      {list.map((a) => {
        const Icon = a.level === 'wichtig' ? WarningCircle : a.level === 'warnung' ? Warning : Info;
        const canDismiss = a.level !== 'wichtig' && a.dismissible !== false;
        return (
          <div key={a.id} className={`announcement is-${a.level}`} role={a.level === 'info' ? 'status' : 'alert'}>
            <Icon size={18} weight="bold" aria-hidden />
            <p>{a.text}</p>
            {canDismiss && (
              <button type="button" className="icon-btn" aria-label="Ankündigung ausblenden" onClick={() => app.dismissAnnouncement(a.id)}>
                <X size={14} weight="bold" />
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
