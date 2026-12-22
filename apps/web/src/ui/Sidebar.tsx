import type { FileStat } from '@bh/fs';
import {
  Archive,
  ArrowSquareIn,
  At,
  Books,
  FolderPlus,
  PushPin,
  Robot,
  BookmarkSimple,
  CaretDown,
  CaretRight,
  Clock,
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
import { memo, useEffect, useMemo, useState } from 'react';
import type { SessionMeta, SessionSearchHit } from '../agent/protocol';
import { ActionMenu } from './ActionMenu';
import { importSessionFile } from '../state/features/share';
import { filterSessions } from '../agent/stores/sessions';
import { relativeTime } from '../agent/stores/folders';
import { app, type View } from '../state/app';
import { PALETTE_SHORTCUT, useApp, useDebounced } from './hooks';
import { fileIcon } from './icons';

export function Sidebar() {
  const view = useApp((s) => s.view);
  const isAdmin = useApp((s) => !!s.user?.roles.includes('admin'));
  const user = useApp((s) => s.user);
  const waiting = useApp((s) => Object.keys(s.scheduleIssues).length > 0);
  return (
    <nav className="sidebar" aria-label="Seitenleiste">
      <div className="sidebar-head">
        <button type="button" className="quiet-btn new-session-btn" onClick={() => void app.newSession().then(() => app.go(app.state.folders.length ? 'work' : 'start'))}>
          <PencilSimple size={16} aria-hidden />
          Neue Sitzung
        </button>
      </div>
      <button type="button" className="nav-btn side-palette" data-tour="palette" onClick={() => app.openDialog({ type: 'palette' })}>
        <MagnifyingGlass size={18} aria-hidden />
        Suchen und springen
        <kbd aria-label={`Tastenkürzel ${PALETTE_SHORTCUT}`}>{PALETTE_SHORTCUT}</kbd>
      </button>
      <div className="sidebar-scroll">
        <FolderSection />
        <SessionSection />
      </div>
      <div className="sidebar-nav">
        <NavButton view="knowledge" current={view} icon={<Books size={18} aria-hidden />} label="Wissen" />
        <NavButton view="assistants" current={view} icon={<Robot size={18} aria-hidden />} label="Assistenten" />
        <NavButton view="schedules" current={view} icon={<Clock size={18} aria-hidden />} label={waiting ? 'Geplant · wartet' : 'Geplant'} />
        <NavButton view="settings" current={view} icon={<GearSix size={18} aria-hidden />} label="Einstellungen" />
        {isAdmin && <NavButton view="admin" current={view} icon={<ChartBar size={18} aria-hidden />} label="Verwaltung" />}
        <NavButton view="help" current={view} icon={<Question size={18} aria-hidden />} label="Hilfe" tour="hilfe" />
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

function NavButton({ view, current, icon, label, tour }: { view: View; current: View; icon: React.ReactNode; label: string; tour?: string }) {
  return (
    <button type="button" className={`nav-btn${current === view ? ' is-active' : ''}`} aria-current={current === view ? 'page' : undefined} data-tour={tour} onClick={() => app.go(view)}>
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
    <section className="side-section" aria-labelledby="ordner-h" data-tour="dateien">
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
          <Plus size={14} aria-hidden /> Ordner
        </button>
        {hasUpload && (
          <button type="button" className="quiet-btn" onClick={() => void app.downloadChanges()}>
            <DownloadSimple size={14} aria-hidden /> Änderungen herunterladen
          </button>
        )}
      </div>
    </section>
  );
}

function FolderRow({ name, id, running }: { name: string; id: string; running: boolean }) {
  return (
    <div className="folder-row">
      <FolderOpen size={18} aria-hidden />
      <span className="folder-name" title={name}>
        {name}
      </span>
      <button type="button" className="icon-btn row-action" aria-label={`Ordner ${name} schließen`} title="Ordner schließen" disabled={running} onClick={() => void app.unmount(id)}>
        <X size={14} />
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
          {isDir ? open ? <CaretDown size={12} className="tree-caret" aria-hidden /> : <CaretRight size={12} className="tree-caret" aria-hidden /> : <span className="tree-caret" />}
          <Icon size={16} aria-hidden className="tree-icon" />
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
              <At size={14} />
            </button>
            {knowledgeOk && (
              <button type="button" className="icon-btn" title="Als Wissen übernehmen" aria-label={`${entry.name} als Wissen übernehmen`} onClick={() => void app.openKnowledgeSaveForFile(entry.path)}>
                <BookmarkSimple size={14} />
              </button>
            )}
          </span>
        )}
        {mount && (
          <span className="row-actions">
            <button type="button" className="icon-btn" aria-label={`Ordner ${mount.name} schließen`} title="Ordner schließen" disabled={running} onClick={() => void app.unmount(mount.id)}>
              <X size={14} />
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
  const folders = useApp((s) => s.sessionFolders);
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim(), 300);
  const [hits, setHits] = useState<SessionSearchHit[] | null>(null);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  useEffect(() => {
    if (dq.length < 3) {
      setHits(null);
      return;
    }
    let alive = true;
    app.searchSessions(dq).then((h) => alive && setHits(h), () => alive && setHits([]));
    return () => {
      alive = false;
    };
  }, [dq, sessions]);

  const active = sessions.filter((m) => !m.archived);
  const archivedCount = sessions.length - active.length;
  const filtered = useMemo(() => filterSessions(active, q), [active, q]);
  const pinned = filtered.filter((m) => m.pinned);
  const byFolder = (id: string) => filtered.filter((m) => !m.pinned && m.folderId === id);
  const loose = filtered.filter((m) => !m.pinned && (!m.folderId || !folders.some((f) => f.id === m.folderId)));
  const contentHits = hits?.filter((h) => !filtered.some((m) => m.id === h.id)) ?? [];

  const dropProps = (folderId: string | null) => ({
    onDragOver: (e: React.DragEvent) => {
      if (e.dataTransfer.types.includes('application/x-bh-session')) {
        e.preventDefault();
        setDropTarget(folderId ?? '');
      }
    },
    onDragLeave: () => setDropTarget(null),
    onDrop: (e: React.DragEvent) => {
      const id = e.dataTransfer.getData('application/x-bh-session');
      setDropTarget(null);
      if (id) void app.updateSessionMeta(id, { folderId });
    },
  });

  return (
    <section className="side-section" aria-labelledby="sitzungen-h">
      <div className="side-title-row">
        <h2 id="sitzungen-h" className="side-title">
          Sitzungen
        </h2>
        <span className="side-title-actions">
          <button
            type="button"
            className="icon-btn"
            title="Neuer Ordner für Sitzungen"
            aria-label="Neuer Ordner für Sitzungen"
            onClick={() => {
              const name = prompt('Name des Ordners', 'Neuer Ordner');
              if (name?.trim()) void app.saveSessionFolder(name);
            }}
          >
            <FolderPlus size={16} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="Sitzung importieren"
            aria-label="Sitzung importieren"
            onClick={() => void importSessionFile().catch((e: Error) => app.toast(e.message, 'error'))}
          >
            <ArrowSquareIn size={16} />
          </button>
        </span>
      </div>
      {sessions.length > 0 && (
        <label className="side-search">
          <MagnifyingGlass size={14} aria-hidden />
          <input type="search" placeholder="Sitzungen durchsuchen" aria-label="Sitzungen durchsuchen (auch im Inhalt)" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
      )}
      {!sessions.length && <p className="side-empty">Noch keine Sitzungen.</p>}

      {pinned.length > 0 && (
        <>
          <p className="side-subtitle">
            <PushPin size={12} aria-hidden /> Angeheftet
          </p>
          <SessionList list={pinned} />
        </>
      )}

      {folders.map((f) => {
        const list = byFolder(f.id);
        if (q && !list.length) return null;
        const open = !collapsed[f.id];
        return (
          <div key={f.id} className={`session-folder${dropTarget === f.id ? ' is-drop' : ''}`} {...dropProps(f.id)}>
            <div className="session-folder-head">
              <button type="button" className="session-folder-btn" aria-expanded={open} onClick={() => setCollapsed((c) => ({ ...c, [f.id]: open }))}>
                {open ? <CaretDown size={12} aria-hidden /> : <CaretRight size={12} aria-hidden />}
                <Folder size={15} aria-hidden />
                <span className="session-title">{f.name}</span>
                <span className="session-count">{list.length}</span>
              </button>
              <ActionMenu
                label={`Ordner ${f.name}`}
                items={[
                  {
                    label: 'Umbenennen',
                    onSelect: () => {
                      const name = prompt('Neuer Name', f.name);
                      if (name?.trim()) void app.saveSessionFolder(name, f.id);
                    },
                  },
                  {
                    label: 'Ordner löschen',
                    danger: true,
                    onSelect: () => {
                      if (confirm(`Ordner „${f.name}“ löschen? Die Sitzungen darin bleiben erhalten.`)) void app.deleteSessionFolder(f.id);
                    },
                  },
                ]}
              />
            </div>
            {open && (list.length ? <SessionList list={list} /> : <p className="side-empty is-indent">Sitzungen hierher ziehen</p>)}
          </div>
        );
      })}

      {(folders.length > 0 || pinned.length > 0) && loose.length > 0 && (
        <p className={`side-subtitle${dropTarget === '' ? ' is-drop' : ''}`} {...dropProps(null)}>
          Weitere
        </p>
      )}
      <div {...dropProps(null)}>
        <SessionList list={loose.slice(0, 80)} />
      </div>
      {sessions.length > 0 && !filtered.length && !contentHits.length && <p className="side-empty">Nichts gefunden.</p>}

      {contentHits.length > 0 && (
        <>
          <p className="side-subtitle">Im Inhalt gefunden</p>
          <ul className="session-list">
            {contentHits.map((h) => (
              <li key={h.id} className="session-item">
                <button type="button" className="session-btn" onClick={() => void app.loadSession(h.id)}>
                  <span className="session-title">
                    {h.title}
                    {h.archived ? <span className="quiet"> · Archiv</span> : null}
                  </span>
                  <span className="session-snippet">{h.snippet}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      {archivedCount > 0 && (
        <button type="button" className="quiet-btn side-archive" onClick={() => app.go('archive')}>
          <Archive size={14} aria-hidden /> Archiv ({archivedCount})
        </button>
      )}
    </section>
  );
}

function SessionList({ list }: { list: SessionMeta[] }) {
  const current = useApp((s) => s.session.id);
  const view = useApp((s) => s.view);
  const folders = useApp((s) => s.sessionFolders);
  const [editing, setEditing] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  return (
    <ul className="session-list">
      {list.map((m) => (
        <li
          key={m.id}
          className={`session-item${m.id === current && view === 'work' ? ' is-active' : ''}`}
          draggable={editing !== m.id}
          onDragStart={(e) => {
            e.dataTransfer.setData('application/x-bh-session', m.id);
            e.dataTransfer.effectAllowed = 'move';
          }}
        >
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
                <ActionMenu
                  label={`Aktionen für „${m.title}“`}
                  items={[
                    { label: m.pinned ? 'Nicht mehr anheften' : 'Anheften', onSelect: () => void app.updateSessionMeta(m.id, { pinned: !m.pinned }) },
                    {
                      label: 'Umbenennen',
                      onSelect: () => {
                        setTitle(m.title);
                        setEditing(m.id);
                      },
                    },
                    ...(folders.length
                      ? [
                          { heading: 'Verschieben nach' },
                          ...folders.map((f) => ({ label: f.name, indent: true, disabled: m.folderId === f.id, onSelect: () => void app.updateSessionMeta(m.id, { folderId: f.id }) })),
                          ...(m.folderId ? [{ label: 'Ohne Ordner', indent: true, onSelect: () => void app.updateSessionMeta(m.id, { folderId: null }) }] : []),
                        ]
                      : []),
                    { label: 'Weitergeben …', onSelect: () => app.openDialog({ type: 'share', sessionId: m.id }) },
                    { label: 'Archivieren', onSelect: () => void app.updateSessionMeta(m.id, { archived: true }) },
                    {
                      label: 'Löschen',
                      danger: true,
                      onSelect: () => {
                        if (confirm(`Sitzung „${m.title}“ löschen? Gespräch und Sicherungskopien dieser Sitzung werden entfernt; deine Dateien bleiben unverändert.`)) void app.deleteSession(m.id);
                      },
                    },
                  ]}
                />
              </span>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}
