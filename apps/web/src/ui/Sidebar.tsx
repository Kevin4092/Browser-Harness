/**
 * Seitenleiste: oben Projekt und Ziele, in der Mitte Sitzungen oder Dateien (je eigener Rollbereich, damit nichts
 * verrutscht), unten eine Zeile mit Einstellungen.
 */
import type { FileStat } from '@bh/fs';
import { ArrowsClockwise, At, Books, BookmarkSimple, CaretDown, CaretRight, Clock, Folder, FolderOpen, MagnifyingGlass, PencilSimple, PushPin, Robot, X } from '@phosphor-icons/react';
import { memo, useMemo, useRef, useState } from 'react';
import type { SessionMeta } from '../agent/protocol';
import { relativeTime } from '../agent/stores/folders';
import { app, type View } from '../state/app';
import { currentProject, groupByDay, inProject, projectLabel } from '../state/features/projects';
import { importSessionFile } from '../state/features/share';
import { ActionMenu, type ActionEntry } from './ActionMenu';
import { PALETTE_SHORTCUT, useApp } from './hooks';
import { fileIcon } from './icons';
import { ProjectMenu } from './ProjectMenu';

/** Zweiter Klick eines Doppelklicks: Ein Klick genügt überall, der zweite soll nichts rückgängig machen */
const isRepeat = (e: React.MouseEvent): boolean => e.detail > 1;

export function Sidebar() {
  const view = useApp((s) => s.view);
  const isAdmin = useApp((s) => !!s.user?.roles.includes('admin'));
  const waiting = useApp((s) => Object.keys(s.scheduleIssues).length > 0);
  // Ohne Sitzungen gibt es zuerst nur Dateien zu sehen; danach wechselt nur noch der Nutzer
  const [tab, setTab] = useState<'sessions' | 'files'>(() => (app.state.sessions.length || !app.state.folders.length ? 'sessions' : 'files'));
  return (
    <nav className="sidebar" aria-label="Seitenleiste">
      <div className="sidebar-top">
        <ProjectMenu />
        <button type="button" className="nav-btn" onClick={(e) => !isRepeat(e) && void app.newSession().then(() => app.go('work'))}>
          <PencilSimple size={18} aria-hidden />
          Neue Sitzung
        </button>
        <button type="button" className="nav-btn" data-tour="palette" onClick={() => app.openDialog({ type: 'palette' })}>
          <MagnifyingGlass size={18} aria-hidden />
          Suchen
          <kbd aria-label={`Tastenkürzel ${PALETTE_SHORTCUT}`}>{PALETTE_SHORTCUT}</kbd>
        </button>
        <NavButton view="knowledge" current={view} icon={<Books size={18} aria-hidden />} label="Wissen" />
        <NavButton view="assistants" current={view} icon={<Robot size={18} aria-hidden />} label="Assistenten" />
        <NavButton view="schedules" current={view} icon={<Clock size={18} aria-hidden />} label={waiting ? 'Geplant · wartet' : 'Geplant'} />
      </div>
      <div className="side-tabs">
        <button type="button" className={`tab${tab === 'sessions' ? ' is-active' : ''}`} aria-pressed={tab === 'sessions'} onClick={() => setTab('sessions')}>
          Sitzungen
        </button>
        <button type="button" className={`tab${tab === 'files' ? ' is-active' : ''}`} aria-pressed={tab === 'files'} onClick={() => setTab('files')}>
          Dateien
        </button>
        {tab === 'sessions' && <SessionsMenu />}
        {tab === 'files' && <RefreshFilesButton />}
      </div>
      {/* Beide bleiben eingehängt, damit Rollstand und aufgeklappte Gruppen beim Umschalten bleiben */}
      <section className="side-list" aria-label="Sitzungen" hidden={tab !== 'sessions'}>
        <Sessions />
      </section>
      <section className="side-list" aria-label="Dateien" hidden={tab !== 'files'}>
        <Files />
      </section>
      <div className="sidebar-foot">
        <FootButton view="settings" current={view} label="Einstellungen" />
        {isAdmin && <FootButton view="admin" current={view} label="Verwaltung" />}
        <FootButton view="help" current={view} label="Hilfe" tour="hilfe" />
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

function FootButton({ view, current, label, tour }: { view: View; current: View; label: string; tour?: string }) {
  return (
    <button type="button" className={`foot-btn${current === view ? ' is-active' : ''}`} aria-current={current === view ? 'page' : undefined} data-tour={tour} onClick={() => app.go(view)}>
      {label}
    </button>
  );
}

// ───────────────────────── Dateien ─────────────────────────

function RefreshFilesButton() {
  const hasFolders = useApp((s) => s.folders.length > 0);
  const [busy, setBusy] = useState(false);
  if (!hasFolders) return null;
  const refresh = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await app.reloadTree();
    } finally {
      setBusy(false);
    }
  };
  return (
    <button
      type="button"
      className={`icon-btn side-refresh${busy ? ' is-spinning' : ''}`}
      title="Ordner neu einlesen"
      aria-label="Ordner neu einlesen"
      disabled={busy}
      onClick={() => void refresh()}
    >
      <ArrowsClockwise size={15} aria-hidden />
    </button>
  );
}

function Files() {
  const folders = useApp((s) => s.folders);
  const running = useApp((s) => s.live.running);
  const fileIndex = useApp((s) => s.fileIndex);
  const changed = useApp((s) => s.changed);
  const [query, setQuery] = useState('');
  const [onlyChanged, setOnlyChanged] = useState(false);

  const changedPaths = useMemo(() => Object.keys(changed).sort((a, b) => a.localeCompare(b, 'de')), [changed]);
  const q = query.trim().toLowerCase();
  const activeChanged = onlyChanged && changedPaths.length > 0;
  const filtered = useMemo(() => {
    if (!q && !activeChanged) return null;
    const pool = activeChanged ? changedPaths : fileIndex;
    const hits = q ? pool.filter((p) => p.toLowerCase().includes(q)) : pool;
    return hits;
  }, [q, activeChanged, changedPaths, fileIndex]);

  if (!folders.length) return <p className="side-empty">Kein Ordner geöffnet.</p>;
  return (
    <>
      <div className="side-filter-bar">
        <label className="side-search">
          <MagnifyingGlass size={14} aria-hidden />
          <input
            type="search"
            placeholder="Dateien filtern …"
            aria-label="Dateien filtern"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button type="button" className="icon-btn" aria-label="Filter leeren" onClick={() => setQuery('')}>
              <X size={12} />
            </button>
          )}
        </label>
        {changedPaths.length > 0 && (
          <button
            type="button"
            className={`quiet-btn side-chip${activeChanged ? ' is-on' : ''}`}
            aria-pressed={activeChanged}
            onClick={() => setOnlyChanged((v) => !v)}
          >
            Nur geänderte ({changedPaths.length})
          </button>
        )}
      </div>
      {filtered ? (
        <FilteredFiles paths={filtered} />
      ) : (
        <Tree path="" depth={0} mounts={folders.length > 1 ? folders : undefined} running={running} />
      )}
    </>
  );
}

function FilteredFiles({ paths }: { paths: string[] }) {
  const selectedPath = useApp((s) => s.previewPath);
  const changed = useApp((s) => s.changed);
  const knowledgeOk = useApp((s) => s.knowledge.status === 'ready');
  if (!paths.length) return <p className="side-empty">Keine passenden Dateien.</p>;
  const shown = paths.slice(0, 150);
  return (
    <>
      <ul className="tree" aria-label="Gefilterte Dateien">
        {shown.map((path) => {
          const slash = path.lastIndexOf('/');
          const name = slash >= 0 ? path.slice(slash + 1) : path;
          const dir = slash >= 0 ? path.slice(0, slash) : '';
          const Icon = fileIcon(name);
          const selected = selectedPath === path;
          return (
            <li key={path}>
              <div className={`tree-row${selected ? ' is-selected' : ''}`}>
                <button
                  type="button"
                  className="tree-btn"
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.setData('application/x-bh-path', path);
                    e.dataTransfer.setData('text/plain', `@${path}`);
                    e.dataTransfer.effectAllowed = 'copy';
                  }}
                  onClick={(e) => {
                    if (!isRepeat(e)) app.openPreview(path);
                  }}
                  title={path}
                >
                  <Icon size={16} aria-hidden className="tree-icon" />
                  <span className="tree-label">
                    <span className="tree-name">{name}</span>
                    {dir && <span className="tree-sub">{dir}</span>}
                  </span>
                  {changed[path] && (
                    <span className="changed-dot" title="In dieser Sitzung geändert">
                      <span className="sr-only">geändert</span>
                    </span>
                  )}
                </button>
                <span className="row-actions">
                  <button type="button" className="icon-btn" title="Im Chat erwähnen" aria-label={`${name} im Chat erwähnen`} onClick={() => app.insertIntoComposerMention(path)}>
                    <At size={14} />
                  </button>
                  {knowledgeOk && (
                    <button type="button" className="icon-btn" title="Als Wissen übernehmen" aria-label={`${name} als Wissen übernehmen`} onClick={() => void app.openKnowledgeSaveForFile(path)}>
                      <BookmarkSimple size={14} />
                    </button>
                  )}
                </span>
              </div>
            </li>
          );
        })}
      </ul>
      {paths.length > shown.length && <p className="side-empty">… und {paths.length - shown.length} weitere Treffer</p>}
    </>
  );
}

const Tree = memo(function Tree({ path, depth, mounts, running }: { path: string; depth: number; mounts?: { id: string; name: string }[]; running?: boolean }) {
  const entries = useApp((s) => s.tree[path]);
  if (!entries) return depth <= 1 ? <p className="side-empty">Wird geladen …</p> : null;
  if (!entries.length) return <p className="side-empty" style={path ? { paddingLeft: depth * 14 + 22 } : undefined}>Leer</p>;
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
          onClick={(e) => {
            if (isRepeat(e)) return;
            if (isDir) app.toggleDir(entry.path);
            else app.openPreview(entry.path);
          }}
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

// ───────────────────────── Sitzungen ─────────────────────────

/** So viele Sitzungen zeigt die Liste auf einmal */
const PAGE = 80;

function useProject() {
  const folders = useApp((s) => s.folders);
  const sessionFolders = useApp((s) => s.session.folders);
  return useMemo(() => currentProject(folders, sessionFolders), [folders, sessionFolders]);
}

function newGroup() {
  const name = prompt('Name der Gruppe', 'Neue Gruppe');
  if (name?.trim()) void app.saveSessionFolder(name);
}

function SessionsMenu() {
  const project = useProject();
  const scope = useApp((s) => s.sessionScope);
  const archived = useApp((s) => s.sessions.filter((m) => m.archived).length);
  const items: ActionEntry[] = [
    ...(project.length ? [scope === 'all' ? { label: `Nur ${projectLabel(project)}`, onSelect: () => app.setSessionScope('project') } : { label: 'Alle Projekte zeigen', onSelect: () => app.setSessionScope('all') }] : []),
    { label: 'Neue Gruppe …', onSelect: newGroup },
    { label: 'Sitzung importieren …', onSelect: () => void importSessionFile().catch((e: Error) => app.toast(e.message, 'error')) },
    ...(archived ? [{ label: `Archiv (${archived})`, onSelect: () => app.go('archive') }] : []),
  ];
  return <ActionMenu label="Sitzungen verwalten" items={items} />;
}

function Sessions() {
  const sessions = useApp((s) => s.sessions);
  const groups = useApp((s) => s.sessionFolders);
  const scope = useApp((s) => s.sessionScope);
  const project = useProject();
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [limit, setLimit] = useState(PAGE);
  const [query, setQuery] = useState('');

  const all = scope === 'all' || !project.length;
  const active = useMemo(() => sessions.filter((m) => !m.archived), [sessions]);
  const projectShown = useMemo(() => (all ? active : active.filter((m) => inProject(m, project))), [active, all, project]);
  const q = query.trim().toLowerCase();
  const shown = useMemo(
    () => (q ? projectShown.filter((m) => m.title.toLowerCase().includes(q) || m.folders.some((f) => f.name.toLowerCase().includes(q))) : projectShown),
    [projectShown, q],
  );
  const pinned = shown.filter((m) => m.pinned);
  const inGroup = (id: string, list: SessionMeta[]) => list.filter((m) => !m.pinned && m.folderId === id);
  const loose = shown.filter((m) => !m.pinned && !groups.some((g) => g.id === m.folderId));
  const elsewhere = active.length - projectShown.length;

  const dropProps = (groupId: string | null) => ({
    onDragOver: (e: React.DragEvent) => {
      if (e.dataTransfer.types.includes('application/x-bh-session')) {
        e.preventDefault();
        setDropTarget(groupId ?? '');
      }
    },
    onDragLeave: () => setDropTarget(null),
    onDrop: (e: React.DragEvent) => {
      const id = e.dataTransfer.getData('application/x-bh-session');
      setDropTarget(null);
      if (id) void app.updateSessionMeta(id, { folderId: groupId });
    },
  });

  return (
    <>
      {(projectShown.length >= 3 || query) && (
        <div className="side-filter-bar">
          <label className="side-search">
            <MagnifyingGlass size={14} aria-hidden />
            <input
              type="search"
              placeholder="Sitzungen filtern …"
              aria-label="Sitzungen filtern"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button type="button" className="icon-btn" aria-label="Filter leeren" onClick={() => setQuery('')}>
                <X size={12} />
              </button>
            )}
          </label>
        </div>
      )}
      {pinned.length > 0 && (
        <>
          <h3 className="side-subtitle">
            <PushPin size={12} aria-hidden /> Angeheftet
          </h3>
          <SessionList list={pinned} all={all} />
        </>
      )}

      {groups.map((g) => {
        const list = inGroup(g.id, shown);
        // Gruppen anderer Projekte ausblenden, leere bleiben als Ziel zum Hineinziehen
        if (!list.length && inGroup(g.id, active).length) return null;
        const open = !collapsed[g.id];
        return (
          <div key={g.id} className={`session-folder${dropTarget === g.id ? ' is-drop' : ''}`} {...dropProps(g.id)}>
            <div className="session-folder-head">
              <button type="button" className="session-folder-btn" aria-expanded={open} onClick={(e) => !isRepeat(e) && setCollapsed((c) => ({ ...c, [g.id]: open }))}>
                {open ? <CaretDown size={12} aria-hidden /> : <CaretRight size={12} aria-hidden />}
                <span className="session-title">{g.name}</span>
                <span className="session-count">{list.length}</span>
              </button>
              <ActionMenu
                label={`Gruppe ${g.name}`}
                items={[
                  {
                    label: 'Umbenennen …',
                    onSelect: () => {
                      const name = prompt('Neuer Name', g.name);
                      if (name?.trim()) void app.saveSessionFolder(name, g.id);
                    },
                  },
                  {
                    label: 'Gruppe löschen',
                    danger: true,
                    onSelect: () => {
                      if (confirm(`Gruppe „${g.name}“ löschen? Die Sitzungen darin bleiben erhalten.`)) void app.deleteSessionFolder(g.id);
                    },
                  },
                ]}
              />
            </div>
            {open && (list.length ? <SessionList list={list} all={all} /> : <p className="side-empty is-indent">Sitzungen hierher ziehen</p>)}
          </div>
        );
      })}

      <div className={dropTarget === '' ? 'is-drop' : undefined} {...dropProps(null)}>
        {groupByDay(loose.slice(0, limit)).map((d) => (
          <div key={d.label}>
            <h3 className="side-subtitle">{d.label}</h3>
            <SessionList list={d.items} all={all} />
          </div>
        ))}
      </div>
      {loose.length > limit && (
        <button type="button" className="quiet-btn side-more" onClick={() => setLimit(limit + PAGE)}>
          Ältere zeigen
        </button>
      )}
      {!shown.length && <p className="side-empty">{q ? 'Keine passenden Sitzungen.' : all ? 'Noch keine Sitzungen.' : 'Noch keine Sitzungen in diesem Projekt.'}</p>}
      {elsewhere > 0 && (
        <button type="button" className="quiet-btn side-more" onClick={() => app.setSessionScope('all')}>
          {elsewhere === 1 ? '1 Sitzung' : `${elsewhere} Sitzungen`} in anderen Projekten
        </button>
      )}
    </>
  );
}

function SessionList({ list, all }: { list: SessionMeta[]; all: boolean }) {
  const current = useApp((s) => s.session.id);
  const view = useApp((s) => s.view);
  const groups = useApp((s) => s.sessionFolders);
  const [editing, setEditing] = useState<string | null>(null);

  const open = (e: React.MouseEvent, id: string) => {
    if (isRepeat(e)) return;
    // Aus der Liste aller Sitzungen heraus soll sie nicht unter dem Zeiger auf ein Projekt zusammenschrumpfen
    if (all) app.setSessionScope('all');
    void app.loadSession(id);
  };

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
            <RenameField title={m.title} onDone={(title) => {
              setEditing(null);
              if (title) void app.renameSession(m.id, title);
            }} />
          ) : (
            <>
              <button
                type="button"
                className="session-btn"
                title={`${m.title}\n${relativeTime(m.updated)}`}
                aria-current={m.id === current ? 'true' : undefined}
                onClick={(e) => open(e, m.id)}
                onKeyDown={(e) => e.key === 'F2' && setEditing(m.id)}
              >
                <span className="session-title">{m.title}</span>
                {all && m.folders.length > 0 && <span className="session-meta">{m.folders.map((f) => f.name).join(', ')}</span>}
              </button>
              <span className="row-actions">
                <ActionMenu
                  label={`Aktionen für „${m.title}“`}
                  items={[
                    { label: m.pinned ? 'Nicht mehr anheften' : 'Anheften', onSelect: () => void app.updateSessionMeta(m.id, { pinned: !m.pinned }) },
                    { label: 'Umbenennen', onSelect: () => setEditing(m.id) },
                    ...(groups.length
                      ? [
                          { heading: 'In Gruppe' },
                          ...groups.map((g) => ({ label: g.name, indent: true, disabled: m.folderId === g.id, onSelect: () => void app.updateSessionMeta(m.id, { folderId: g.id }) })),
                          ...(m.folderId ? [{ label: 'Ohne Gruppe', indent: true, onSelect: () => void app.updateSessionMeta(m.id, { folderId: null }) }] : []),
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

/** Eingabe und Klick daneben übernehmen, Esc verwirft */
function RenameField({ title, onDone }: { title: string; onDone(title: string | null): void }) {
  const [value, setValue] = useState(title);
  const done = useRef(false);
  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    const next = value.trim();
    onDone(save && next && next !== title ? next : null);
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        finish(true);
      }}
    >
      <input
        autoFocus
        aria-label="Titel der Sitzung"
        value={value}
        onFocus={(e) => e.target.select()}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => finish(true)}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return;
          e.preventDefault();
          e.stopPropagation();
          finish(false);
        }}
      />
    </form>
  );
}
