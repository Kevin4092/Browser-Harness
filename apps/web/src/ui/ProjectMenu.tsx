/** Projektauswahl oben in der Seitenleiste: offener Ordner, zuletzt genutzte, neuer Ordner */
import { CaretUpDown, Check, DownloadSimple, Folder, FolderOpen, FolderPlus, Plus, X } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { relativeTime } from '../agent/stores/folders';
import { app } from '../state/app';
import { currentProject, projectLabel } from '../state/features/projects';
import { useApp } from './hooks';

/** Ab so vielen Projekten lohnt ein Suchfeld */
const FILTER_FROM = 8;

export function ProjectMenu() {
  const folders = useApp((s) => s.folders);
  const sessionFolders = useApp((s) => s.session.folders);
  const recent = useApp((s) => s.recent);
  const running = useApp((s) => s.live.running);
  const fsSupported = useApp((s) => s.fsSupported);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  const project = currentProject(folders, sessionFolders);
  const waiting = !folders.length && project.length > 0;
  // Beispiel- und hochgeladene Ordner stehen nicht unter „zuletzt genutzt“
  const extra = folders.filter((f) => !recent.some((r) => r.id === f.id));
  const q = query.trim().toLowerCase();
  const isOpen = (id: string) => folders.some((f) => f.id === id);
  const matches = recent.filter((r) => r.name.toLowerCase().includes(q));
  const shown = [...matches.filter((r) => isOpen(r.id)), ...matches.filter((r) => !isOpen(r.id))];

  useEffect(() => {
    if (!open) return;
    setQuery('');
    const onDown = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    root.current?.querySelector<HTMLElement>('.project-pop input, .project-pop [data-item]:not(:disabled)')?.focus();
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const run = (fn: () => unknown) => {
    setOpen(false);
    trigger.current?.focus();
    void fn();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!open) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const all = [...(root.current?.querySelectorAll<HTMLElement>('.project-pop input, .project-pop [data-item]:not(:disabled)') ?? [])];
      const i = all.indexOf(document.activeElement as HTMLElement);
      all[(i + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus();
    }
  };

  return (
    <div className="project" ref={root} data-tour="dateien" onKeyDown={onKeyDown} onBlur={(e) => e.relatedTarget && !root.current?.contains(e.relatedTarget) && setOpen(false)}>
      <button ref={trigger} type="button" className="project-btn" aria-haspopup="dialog" aria-expanded={open} aria-label={`Projekt: ${projectLabel(project)}`} title={project.map((f) => f.name).join(', ') || undefined} onClick={() => setOpen(!open)}>
        <span className="project-text">
          <span className="project-kicker">{waiting ? 'Projekt, noch nicht freigegeben' : 'Projekt'}</span>
          <span className="project-name">{projectLabel(project)}</span>
        </span>
        <CaretUpDown size={16} aria-hidden />
      </button>
      {open && (
        <div className="project-pop" role="dialog" aria-label="Projekt wählen">
          {recent.length >= FILTER_FROM && <input type="search" className="project-filter" placeholder="Projekt suchen" aria-label="Projekt suchen" value={query} onChange={(e) => setQuery(e.target.value)} />}
          {(extra.length > 0 || shown.length > 0) && (
            <ul className="project-list">
              {!q &&
                extra.map((f) => (
                  <li key={f.id} className="project-item is-current">
                    <button type="button" data-item disabled={running} onClick={() => run(() => app.leaveFolders([f.id]))}>
                      <Check size={16} aria-label="Geöffnet" />
                      <span className="project-item-name">{f.name}</span>
                    </button>
                    {folders.length > 1 && <CloseFolder id={f.id} name={f.name} running={running} />}
                  </li>
                ))}
              {shown.map((r) => {
                const current = isOpen(r.id);
                return (
                  <li key={r.id} className={`project-item${current ? ' is-current' : ''}`}>
                    <button type="button" data-item disabled={running} title={r.name} onClick={() => run(() => app.openRecent(r))}>
                      {current ? <Check size={16} aria-label="Geöffnet" /> : <Folder size={16} aria-hidden />}
                      <span className="project-item-name">{r.name}</span>
                      <span className="project-item-time">{relativeTime(r.lastUsed)}</span>
                    </button>
                    {current ? (
                      folders.length > 1 && <CloseFolder id={r.id} name={r.name} running={running} />
                    ) : (
                      <button type="button" className="icon-btn" aria-label={`${r.name} aus der Liste entfernen`} title="Aus der Liste entfernen" onClick={() => void app.forgetRecent(r.id)}>
                        <X size={14} />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {q && !shown.length && <p className="side-empty">Nichts gefunden.</p>}
          <div className="project-actions">
            <button type="button" data-item disabled={running} onClick={() => run(() => app.pickFolder())}>
              <FolderPlus size={16} aria-hidden /> {fsSupported ? 'Ordner öffnen …' : 'Ordner hochladen …'}
            </button>
            {folders.length > 0 && (
              <button type="button" data-item disabled={running} onClick={() => run(() => app.pickFolder({ add: true }))}>
                <Plus size={16} aria-hidden /> Weiteren Ordner dazunehmen …
              </button>
            )}
            {folders.some((f) => f.kind === 'upload') && (
              <button type="button" data-item onClick={() => run(() => app.downloadChanges())}>
                <DownloadSimple size={16} aria-hidden /> Änderungen herunterladen
              </button>
            )}
            {project.length > 0 && (
              <button type="button" data-item disabled={running} onClick={() => run(() => app.leaveFolders())}>
                <X size={16} aria-hidden /> Ohne Projekt arbeiten
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function CloseFolder({ id, name, running }: { id: string; name: string; running: boolean }) {
  return (
    <button type="button" className="icon-btn" disabled={running} aria-label={`Ordner ${name} schließen`} title="Ordner schließen" onClick={() => void app.unmount(id)}>
      <X size={14} />
    </button>
  );
}

/** Die geladene Sitzung arbeitete mit Ordnern, die der Browser erst wieder freigeben muss */
export function MissingFolders() {
  const folders = useApp((s) => s.folders);
  const sessionFolders = useApp((s) => s.session.folders);
  const recent = useApp((s) => s.recent);
  const missing = sessionFolders.filter((f) => f.kind === 'native' && !folders.some((m) => m.id === f.id));
  if (!missing.length) return null;
  return (
    <div className="missing-folders">
      {missing.map((f) => {
        const known = recent.find((r) => r.id === f.id);
        return (
          <p key={f.id} className="missing-folder">
            <span>
              Diese Sitzung arbeitet mit <strong>{f.name}</strong>.
            </span>
            <button type="button" className="btn" onClick={() => void (known ? app.openRecent(known, { add: true }) : app.pickFolder({ add: true }))}>
              <FolderOpen size={16} aria-hidden /> {known ? 'Ordner öffnen' : 'Ordner wählen'}
            </button>
          </p>
        );
      })}
    </div>
  );
}
