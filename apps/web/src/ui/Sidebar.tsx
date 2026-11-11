import type { FileStat } from '@bh/fs';
import {
  At,
  Books,
  BookmarkSimple,
  CaretDown,
  CaretRight,
  ChartBar,
  DownloadSimple,
  Folder,
  FolderOpen,
  GearSix,
  MagnifyingGlass,
  PencilSimple,
  Plus,
  Question,
  Trash,
  X,
} from '@phosphor-icons/react';
import { memo, useMemo, useState } from 'react';
import { filterSessions } from '../agent/stores/sessions';
import { relativeTime } from '../agent/stores/folders';
import { app, type View } from '../state/app';
import { useApp } from './hooks';
import { fileIcon } from './icons';

export function Sidebar() {
  const view = useApp((s) => s.view);
  const isAdmin = useApp((s) => !!s.user?.roles.includes('admin'));
  const user = useApp((s) => s.user);
  return (
    <nav className="sidebar" aria-label="Seitenleiste">
      <div className="sidebar-head">
        <button type="button" className="wordmark" onClick={() => app.go(app.state.folders.length || app.state.session.messages.length ? 'work' : 'start')}>
          Browser Harness
        </button>
        <button type="button" className="icon-btn" title="Neue Sitzung" aria-label="Neue Sitzung" onClick={() => void app.newSession().then(() => app.go(app.state.folders.length ? 'work' : 'start'))}>
          <PencilSimple size={18} weight="bold" />
        </button>
      </div>
      <div className="sidebar-scroll">
        <FolderSection />
        <SessionSection />
      </div>
      <div className="sidebar-nav">
        <NavButton view="knowledge" current={view} icon={<Books size={18} weight="bold" aria-hidden />} label="Wissen" />
        <NavButton view="settings" current={view} icon={<GearSix size={18} weight="bold" aria-hidden />} label="Einstellungen" />
        {isAdmin && <NavButton view="admin" current={view} icon={<ChartBar size={18} weight="bold" aria-hidden />} label="Verwaltung" />}
        <NavButton view="help" current={view} icon={<Question size={18} weight="bold" aria-hidden />} label="Hilfe" />
        {user && (
          <p className="sidebar-user">
            {user.name}
            {user.department ? <span className="quiet"> · {user.department}</span> : null}
          </p>
        )}
      </div>
    </nav>
  );
}

function NavButton({ view, current, icon, label }: { view: View; current: View; icon: React.ReactNode; label: string }) {
  return (
    <button type="button" className={`nav-btn${current === view ? ' is-active' : ''}`} aria-current={current === view ? 'page' : undefined} onClick={() => app.go(view)}>
      {icon}
      {label}
    </button>
  );
}

function FolderSection() {
  const folders = useApp((s) => s.folders);
  const sessionFolders = useApp((s) => s.session.folders);
  const recent = useApp((s) => s.recent);
  const running = useApp((s) => s.live.running);
  const missing = useMemo(
    () => sessionFolders.filter((f) => f.kind === 'native' && !folders.some((m) => m.id === f.id)).map((f) => ({ ...f, recent: recent.find((r) => r.id === f.id) })),
    [sessionFolders, folders, recent],
  );
  const hasUpload = folders.some((f) => f.kind === 'upload');

  return (
    <section className="side-section" aria-labelledby="ordner-h">
      <h2 id="ordner-h" className="side-title">
        Ordner
      </h2>
      {folders.length === 0 && missing.length === 0 && <p className="side-empty">Kein Ordner freigegeben.</p>}
      {missing.map((m) => (
        <div key={m.id} className="missing-folder">
          <p className="small">
            Diese Sitzung arbeitete mit <strong>{m.name}</strong>.
          </p>
          {m.recent ? (
            <button type="button" className="link small" onClick={() => void app.openRecent(m.recent!)}>
              Ordner wieder öffnen
            </button>
          ) : (
            <span className="quiet small">Der Ordner ist nicht mehr in der Liste. Gib ihn neu frei.</span>
          )}
        </div>
      ))}
      {folders.length === 1 && (
        <>
          <FolderRow name={folders[0]!.name} id={folders[0]!.id} running={running} />
          <Tree path="" depth={1} />
        </>
      )}
      {folders.length > 1 && <Tree path="" depth={0} mounts={folders} running={running} />}
      <div className="side-row-actions">
        <button type="button" className="quiet-btn" onClick={() => void app.pickFolder()} disabled={running}>
          <Plus size={14} weight="bold" aria-hidden /> Ordner
        </button>
        {hasUpload && (
          <button type="button" className="quiet-btn" onClick={() => void app.downloadChanges()}>
            <DownloadSimple size={14} weight="bold" aria-hidden /> Änderungen herunterladen
          </button>
        )}
      </div>
    </section>
  );
}

function FolderRow({ name, id, running }: { name: string; id: string; running: boolean }) {
  return (
    <div className="folder-row">
      <FolderOpen size={18} weight="bold" aria-hidden />
      <span className="folder-name" title={name}>
        {name}
      </span>
      <button type="button" className="icon-btn row-action" aria-label={`Ordner ${name} schließen`} title="Ordner schließen" disabled={running} onClick={() => void app.unmount(id)}>
        <X size={14} weight="bold" />
      </button>
    </div>
  );
}

const Tree = memo(function Tree({ path, depth, mounts, running }: { path: string; depth: number; mounts?: { id: string; name: string }[]; running?: boolean }) {
  const entries = useApp((s) => s.tree[path]);
  if (!entries) return depth <= 1 ? <p className="side-empty">Wird geladen …</p> : null;
  if (!entries.length) return <p className="side-empty" style={{ paddingLeft: depth * 14 + 8 }}>Leer</p>;
  return (
    <ul className="tree" role={depth <= 1 ? 'tree' : 'group'} aria-label={depth <= 1 ? 'Dateien' : undefined}>
      {entries.map((e) => (
        <TreeItem key={e.path} entry={e} depth={depth} mount={mounts?.find((m) => m.name === e.path)} running={running} />
      ))}
    </ul>
  );
});

function TreeItem({ entry, depth, mount, running }: { entry: FileStat; depth: number; mount?: { id: string; name: string }; running?: boolean }) {
  const open = useApp((s) => !!s.expanded[entry.path]);
  const changed = useApp((s) => (entry.kind === 'file' ? !!s.changed[entry.path] : Object.keys(s.changed).some((p) => p.startsWith(`${entry.path}/`))));
  const selected = useApp((s) => s.previewPath === entry.path);
  const knowledgeOk = useApp((s) => s.knowledge.status === 'ready');
  const isDir = entry.kind === 'directory';
  const Icon = isDir ? (open ? FolderOpen : Folder) : fileIcon(entry.name);
  const muted = entry.name === '.papierkorb' || entry.name === '.harness';

  return (
    <li role="treeitem" aria-expanded={isDir ? open : undefined} aria-selected={selected}>
      <div className={`tree-row${selected ? ' is-selected' : ''}${muted ? ' is-muted' : ''}`} style={{ paddingLeft: depth * 14 + 4 }}>
        <button
          type="button"
          className="tree-btn"
          draggable={!isDir}
          onDragStart={(e) => {
            e.dataTransfer.setData('application/x-bh-path', entry.path);
            e.dataTransfer.setData('text/plain', `@${entry.path}`);
            e.dataTransfer.effectAllowed = 'copy';
          }}
          onClick={() => (isDir ? app.toggleDir(entry.path) : app.openPreview(entry.path))}
          onDoubleClick={() => !isDir && app.insertIntoComposerMention(entry.path)}
          title={entry.path}
        >
          {isDir ? open ? <CaretDown size={12} weight="bold" className="tree-caret" aria-hidden /> : <CaretRight size={12} weight="bold" className="tree-caret" aria-hidden /> : <span className="tree-caret" />}
          <Icon size={16} weight="bold" aria-hidden className="tree-icon" />
          <span className="tree-name">{entry.name}</span>
          {changed && (
            <span className="changed-dot" title="In dieser Sitzung geändert">
              <span className="sr-only">geändert</span>
            </span>
          )}
        </button>
        {!isDir && (
          <span className="row-actions">
            <button type="button" className="icon-btn" title="Im Chat erwähnen" aria-label={`${entry.name} im Chat erwähnen`} onClick={() => app.insertIntoComposerMention(entry.path)}>
              <At size={14} weight="bold" />
            </button>
            {knowledgeOk && (
              <button type="button" className="icon-btn" title="Als Wissen übernehmen" aria-label={`${entry.name} als Wissen übernehmen`} onClick={() => void app.openKnowledgeSaveForFile(entry.path)}>
                <BookmarkSimple size={14} weight="bold" />
              </button>
            )}
          </span>
        )}
        {mount && (
          <span className="row-actions">
            <button type="button" className="icon-btn" aria-label={`Ordner ${mount.name} schließen`} title="Ordner schließen" disabled={running} onClick={() => void app.unmount(mount.id)}>
              <X size={14} weight="bold" />
            </button>
          </span>
        )}
      </div>
      {isDir && open && <Tree path={entry.path} depth={depth + 1} />}
    </li>
  );
}

function SessionSection() {
  const sessions = useApp((s) => s.sessions);
  const current = useApp((s) => s.session.id);
  const view = useApp((s) => s.view);
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const list = useMemo(() => filterSessions(sessions, q).slice(0, 80), [sessions, q]);

  return (
    <section className="side-section" aria-labelledby="sitzungen-h">
      <h2 id="sitzungen-h" className="side-title">
        Sitzungen
      </h2>
      {sessions.length > 4 && (
        <label className="side-search">
          <MagnifyingGlass size={14} weight="bold" aria-hidden />
          <input type="search" placeholder="Sitzungen durchsuchen" aria-label="Sitzungen durchsuchen" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
      )}
      {!sessions.length && <p className="side-empty">Noch keine Sitzungen.</p>}
      {sessions.length > 0 && !list.length && <p className="side-empty">Nichts gefunden.</p>}
      <ul className="session-list">
        {list.map((m) => (
          <li key={m.id} className={`session-item${m.id === current && view === 'work' ? ' is-active' : ''}`}>
            {editing === m.id ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void app.renameSession(m.id, title);
                  setEditing(null);
                }}
              >
                <input autoFocus aria-label="Titel der Sitzung" value={title} onChange={(e) => setTitle(e.target.value)} onBlur={() => setEditing(null)} onKeyDown={(e) => e.key === 'Escape' && setEditing(null)} />
              </form>
            ) : (
              <>
                <button type="button" className="session-btn" onClick={() => void app.loadSession(m.id)} aria-current={m.id === current ? 'true' : undefined}>
                  <span className="session-title">{m.title}</span>
                  <span className="session-meta">
                    {relativeTime(m.updated)}
                    {m.folders.length ? ` · ${m.folders.map((f) => f.name).join(', ')}` : ''}
                  </span>
                </button>
                <span className="row-actions">
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={`Sitzung „${m.title}“ umbenennen`}
                    title="Umbenennen"
                    onClick={() => {
                      setTitle(m.title);
                      setEditing(m.id);
                    }}
                  >
                    <PencilSimple size={14} weight="bold" />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={`Sitzung „${m.title}“ löschen`}
                    title="Löschen"
                    onClick={() => {
                      if (confirm(`Sitzung „${m.title}“ löschen? Gespräch und Sicherungskopien dieser Sitzung werden entfernt; deine Dateien bleiben unverändert.`)) void app.deleteSession(m.id);
                    }}
                  >
                    <Trash size={14} weight="bold" />
                  </button>
                </span>
              </>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
