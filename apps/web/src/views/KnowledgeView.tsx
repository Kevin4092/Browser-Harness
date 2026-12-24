import { uploadedFileName, type DirectoryUser, type KnowledgeBase, type KnowledgeEntry, type KnowledgeMember, type KnowledgeVisibility } from '@bh/model-client';
import { ArrowLeft, Books, Buildings, Lock, MagnifyingGlass, PencilSimple, Plus, ShareNetwork, Trash, UploadSimple, Users, UsersThree } from '@phosphor-icons/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { relativeTime } from '../agent/stores/folders';
import { app } from '../state/app';
import { Dialog } from '../ui/Dialog';
import { UPLOAD_ACCEPT, UploadArea, UploadList } from '../ui/features/KnowledgeUploads';
import { useApp, useAsync, useDebounced } from '../ui/hooks';
import { Markdown } from '../ui/Markdown';

export const VISIBILITY_LABELS: Record<KnowledgeVisibility, string> = {
  private: 'Nur ich',
  shared: 'Ausgewählte Kollegen',
  department: 'Meine Abteilung',
  company: 'Ganze Firma',
};

const VISIBILITY_HINTS: Record<KnowledgeVisibility, string> = {
  private: 'Niemand sonst sieht diese Sammlung.',
  shared: 'Nur die Kollegen, die du einlädst.',
  department: 'Alle in deiner Abteilung, dazu eingeladene Kollegen.',
  company: 'Alle in der Firma, dazu eingeladene Kollegen.',
};

/** Markdown-Zeichen aus Vorschautexten entfernen */
export function plainSnippet(s: string): string {
  return s.replace(/[*_`#>]+/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\s+/g, ' ').trim();
}

const ROLE_LABELS = { owner: 'Besitzer', editor: 'Bearbeiten', reader: 'Lesen' } as const;

const VIS_ICON = { private: Lock, shared: Users, department: UsersThree, company: Buildings } as const;

function groupBases(bases: KnowledgeBase[]) {
  const groups: { title: string; items: KnowledgeBase[] }[] = [
    { title: 'Eigene', items: bases.filter((b) => b.myRole === 'owner') },
    { title: 'Mit mir geteilt', items: bases.filter((b) => b.myRole !== 'owner' && b.visibility === 'shared') },
    { title: 'Abteilung', items: bases.filter((b) => b.myRole !== 'owner' && b.visibility === 'department') },
    { title: 'Firma', items: bases.filter((b) => b.myRole !== 'owner' && b.visibility === 'company') },
  ];
  return groups.filter((g) => g.items.length);
}

type Mode = { kind: 'base' } | { kind: 'entry'; id: string } | { kind: 'edit'; id?: string };

export function KnowledgeView() {
  const knowledge = useApp((s) => s.knowledge);
  const [selected, setSelected] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>({ kind: 'base' });
  const [q, setQ] = useState('');
  const [baseDialog, setBaseDialog] = useState<{ base?: KnowledgeBase; share?: boolean } | null>(null);
  const groups = useMemo(() => groupBases(knowledge.bases), [knowledge.bases]);
  const base = knowledge.bases.find((b) => b.id === selected) ?? null;

  useEffect(() => {
    if (knowledge.status === 'idle') void app.loadKnowledge();
  }, [knowledge.status]);
  useEffect(() => {
    if (!selected && knowledge.bases.length) setSelected(knowledge.bases[0]!.id);
  }, [knowledge.bases, selected]);

  // Sprungziel aus einer Quellenangabe im Chat
  const target = useApp((s) => s.knowledgeTarget);
  useEffect(() => {
    if (!target || !knowledge.bases.length) return;
    const b = knowledge.bases.find((x) => x.id === target.base) ?? knowledge.bases.find((x) => x.name.toLowerCase() === target.base.toLowerCase());
    if (b) {
      setSelected(b.id);
      setMode(target.entry ? { kind: 'entry', id: target.entry } : { kind: 'base' });
      setQ('');
    }
    app.store.set({ knowledgeTarget: null });
  }, [target, knowledge.bases]);

  if (knowledge.status === 'unavailable' || knowledge.status === 'error') {
    return (
      <main className="page" aria-labelledby="wissen-h">
        <h1 id="wissen-h" className="page-title">
          Wissen
        </h1>
        <p className="warning-text">{knowledge.error}</p>
        <p className="quiet">Sobald der Server Wissenssammlungen anbietet, findest du hier geteiltes Wissen deiner Abteilung und der Firma.</p>
        {knowledge.status === 'error' && (
          <button type="button" className="btn" onClick={() => void app.loadKnowledge()}>
            Erneut laden
          </button>
        )}
      </main>
    );
  }

  return (
    <div className="knowledge">
      <aside className="kb-list" aria-label="Sammlungen">
        <h1 className="page-title">Wissen</h1>
        <label className="side-search">
          <MagnifyingGlass size={14} aria-hidden />
          <input type="search" placeholder="Im ganzen Wissen suchen" aria-label="Im ganzen Wissen suchen" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <button type="button" className="quiet-btn" onClick={() => setBaseDialog({})}>
          <Plus size={14} aria-hidden /> Neue Sammlung
        </button>
        {knowledge.status === 'loading' && <p className="quiet">Wird geladen …</p>}
        {knowledge.status === 'ready' && !knowledge.bases.length && <p className="quiet small">Noch keine Sammlungen.</p>}
        {groups.map((g) => (
          <section key={g.title} className="kb-group">
            <h2 className="side-title">{g.title}</h2>
            <ul>
              {g.items.map((b) => {
                const Icon = VIS_ICON[b.visibility];
                return (
                  <li key={b.id}>
                    <button
                      type="button"
                      className={`kb-item${b.id === selected && !q ? ' is-active' : ''}`}
                      aria-current={b.id === selected ? 'true' : undefined}
                      onClick={() => {
                        setSelected(b.id);
                        setMode({ kind: 'base' });
                        setQ('');
                      }}
                    >
                      <Icon size={16} aria-hidden />
                      <span className="kb-item-name">{b.name}</span>
                      <span className="kb-item-count">{b.entryCount}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </aside>
      <main className="kb-main" aria-label="Inhalt der Sammlung">
        {q.trim() ? (
          <SearchResults
            q={q}
            onOpen={(baseId, entryId) => {
              setSelected(baseId);
              setMode({ kind: 'entry', id: entryId });
              setQ('');
            }}
          />
        ) : base ? (
          mode.kind === 'base' ? (
            <BaseView base={base} onOpen={(id) => setMode({ kind: 'entry', id })} onNew={() => setMode({ kind: 'edit' })} onEdit={() => setBaseDialog({ base })} onShare={() => setBaseDialog({ base, share: true })} />
          ) : mode.kind === 'entry' ? (
            <EntryView base={base} entryId={mode.id} onBack={() => setMode({ kind: 'base' })} onEdit={() => setMode({ kind: 'edit', id: mode.id })} />
          ) : (
            <EntryEditor base={base} entryId={mode.id} onDone={(id) => setMode(id ? { kind: 'entry', id } : { kind: 'base' })} />
          )
        ) : (
          <div className="empty-panel">
            <Books size={32} className="example-icon" aria-hidden />
            <p>Wähle links eine Sammlung oder lege eine neue an.</p>
          </div>
        )}
      </main>
      {baseDialog && (
        <BaseDialog
          base={baseDialog.base}
          shareOnly={baseDialog.share}
          onClose={() => setBaseDialog(null)}
          onSaved={(b) => {
            setBaseDialog(null);
            if (b) setSelected(b.id);
            void app.loadKnowledge();
          }}
        />
      )}
    </div>
  );
}

function SearchResults({ q, onOpen }: { q: string; onOpen(baseId: string, entryId: string): void }) {
  const dq = useDebounced(q.trim(), 300);
  const { data, error, loading } = useAsync(() => app.gateway.searchKnowledge(dq, { limit: 25 }), [dq]);
  return (
    <section aria-live="polite">
      <h2 className="section-title">Suchergebnisse für „{dq}“</h2>
      {loading && <p className="quiet">Wird gesucht …</p>}
      {error && <p className="error-text">{error}</p>}
      {data && !data.results.length && <p className="quiet">Nichts gefunden.</p>}
      <ul className="entries">
        {data?.results.map((r) => (
          <li key={`${r.baseId}:${r.entryId}`}>
            <button type="button" className="entry-btn" onClick={() => onOpen(r.baseId, r.entryId)}>
              <span className="entry-title">{r.title}</span>
              <span className="entry-meta">{r.baseName}</span>
              <span className="entry-snippet">{plainSnippet(r.snippet)}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function visibilityText(b: KnowledgeBase): string {
  if (b.visibility === 'department') return `Abteilung ${b.department ?? ''}`.trim();
  if (b.visibility === 'shared') return `${b.members.length} ${b.members.length === 1 ? 'Kollege' : 'Kollegen'}`;
  return VISIBILITY_LABELS[b.visibility];
}

function BaseView({ base, onOpen, onNew, onEdit, onShare }: { base: KnowledgeBase; onOpen(id: string): void; onNew(): void; onEdit(): void; onShare(): void }) {
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim(), 300);
  const { data, error, loading, reload } = useAsync(() => app.gateway.knowledgeEntries(base.id, dq || undefined), [base.id, dq, base.updated]);
  const canWrite = base.myRole !== 'reader';
  const isOwner = base.myRole === 'owner';
  const picker = useRef<HTMLInputElement>(null);
  return (
    <UploadArea base={base} enabled={canWrite}>
      <header className="kb-head">
        <h2 className="page-title">{base.name}</h2>
        {base.description && <p className="kb-desc">{base.description}</p>}
        <p className="quiet small">
          Sichtbar für: {visibilityText(base)} · Besitzer: {base.owner.name} · Deine Rolle: {ROLE_LABELS[base.myRole]}
          {base.visibility === 'department' || base.visibility === 'company' ? ` · Alle dürfen ${base.defaultRole === 'editor' ? 'bearbeiten' : 'lesen'}` : ''}
        </p>
        <div className="kb-actions">
          {canWrite && (
            <button type="button" className="btn btn-primary" onClick={onNew}>
              <Plus size={16} aria-hidden /> Neuer Eintrag
            </button>
          )}
          {canWrite && (
            <>
              <button type="button" className="btn" onClick={() => picker.current?.click()}>
                <UploadSimple size={16} aria-hidden /> Dateien hochladen
              </button>
              <input
                ref={picker}
                type="file"
                multiple
                hidden
                accept={UPLOAD_ACCEPT}
                onChange={(e) => {
                  void app.uploadKnowledge(base.id, [...(e.target.files ?? [])]);
                  e.target.value = '';
                }}
              />
            </>
          )}
          {isOwner && (
            <button type="button" className="btn" onClick={onShare}>
              <ShareNetwork size={16} aria-hidden /> Teilen
            </button>
          )}
          {isOwner && (
            <button type="button" className="btn btn-quiet" onClick={onEdit}>
              <PencilSimple size={16} aria-hidden /> Bearbeiten
            </button>
          )}
          {isOwner && (
            <button
              type="button"
              className="btn btn-quiet is-danger"
              onClick={async () => {
                if (!confirm(`Sammlung „${base.name}“ mit allen ${base.entryCount} Einträgen löschen? Das betrifft alle, mit denen sie geteilt ist.`)) return;
                try {
                  await app.gateway.deleteKnowledgeBase(base.id);
                  app.toast(`„${base.name}“ wurde gelöscht.`);
                  void app.loadKnowledge();
                } catch (e) {
                  app.toast((e as Error).message, 'error');
                }
              }}
            >
              <Trash size={16} aria-hidden /> Löschen
            </button>
          )}
        </div>
      </header>
      <UploadList baseId={base.id} />
      <label className="side-search kb-search">
        <MagnifyingGlass size={14} aria-hidden />
        <input type="search" placeholder={`In „${base.name}“ suchen`} aria-label={`In ${base.name} suchen`} value={q} onChange={(e) => setQ(e.target.value)} />
      </label>
      {loading && !data && <p className="quiet">Wird geladen …</p>}
      {error && (
        <p className="error-text">
          {error}{' '}
          <button type="button" className="link" onClick={reload}>
            Erneut versuchen
          </button>
        </p>
      )}
      {data && !data.entries.length && <p className="quiet">{dq ? 'Nichts gefunden.' : canWrite ? 'Noch leer. Leg einen Eintrag an oder zieh Dateien hierher.' : 'Noch leer.'}</p>}
      <ul className="entries">
        {data?.entries.map((e) => (
          <li key={e.id}>
            <button type="button" className="entry-btn" onClick={() => onOpen(e.id)}>
              <span className="entry-title">{e.title}</span>
              <span className="entry-meta">
                {e.author.name} · {relativeTime(e.updated)}
                {e.tags.length ? ` · ${e.tags.join(', ')}` : ''}
              </span>
              {e.snippet && <span className="entry-snippet">{plainSnippet(e.snippet)}</span>}
            </button>
          </li>
        ))}
      </ul>
    </UploadArea>
  );
}

function EntryView({ base, entryId, onBack, onEdit }: { base: KnowledgeBase; entryId: string; onBack(): void; onEdit(): void }) {
  const { data, error, loading } = useAsync(() => app.gateway.knowledgeEntry(base.id, entryId), [base.id, entryId]);
  const canWrite = base.myRole !== 'reader';
  return (
    <article>
      <button type="button" className="quiet-btn" onClick={onBack}>
        <ArrowLeft size={14} aria-hidden /> {base.name}
      </button>
      {loading && <p className="quiet">Wird geladen …</p>}
      {error && <p className="error-text">{error}</p>}
      {data && (
        <>
          <h2 className="page-title entry-heading">{data.title}</h2>
          <p className="quiet small">
            {data.author.name} · Stand {new Date(data.updated).toLocaleDateString('de-DE', { day: 'numeric', month: 'long', year: 'numeric' })}
            {data.source ? ` · Quelle: ${data.source}` : ''}
          </p>
          {data.tags.length > 0 && (
            <ul className="tags">
              {data.tags.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          )}
          <Markdown text={data.content} className="entry-content" />
          <div className="kb-actions">
            {canWrite && (
              <button type="button" className="btn" onClick={onEdit}>
                <PencilSimple size={16} aria-hidden /> Bearbeiten
              </button>
            )}
            {canWrite && (
              <button
                type="button"
                className="btn btn-quiet is-danger"
                onClick={async () => {
                  if (!confirm(`Eintrag „${data.title}“ löschen?`)) return;
                  try {
                    await app.gateway.deleteKnowledgeEntry(base.id, entryId);
                    void app.loadKnowledge();
                    onBack();
                  } catch (e) {
                    app.toast((e as Error).message, 'error');
                  }
                }}
              >
                <Trash size={16} aria-hidden /> Löschen
              </button>
            )}
            {canWrite && <DeleteFile base={base} source={data.source} onDone={onBack} />}
          </div>
        </>
      )}
    </article>
  );
}

/** Eine Datei kann viele Einträge haben: alle auf einmal löschen */
function DeleteFile({ base, source, onDone }: { base: KnowledgeBase; source?: string; onDone(): void }) {
  const name = uploadedFileName(source);
  const { data } = useAsync(() => (name === null ? Promise.resolve(null) : app.gateway.knowledgeFiles(base.id)), [base.id, name]);
  const count = data?.files.find((f) => f.name === name)?.entries ?? 0;
  if (name === null || count < 2) return null;
  return (
    <button
      type="button"
      className="btn btn-quiet is-danger"
      onClick={async () => {
        if (!confirm(`„${name}“ mit allen ${count} Einträgen löschen?`)) return;
        try {
          await app.gateway.deleteKnowledgeFile(base.id, name);
          void app.loadKnowledge();
          onDone();
        } catch (e) {
          app.toast((e as Error).message, 'error');
        }
      }}
    >
      <Trash size={16} aria-hidden /> Ganze Datei löschen
    </button>
  );
}

function EntryEditor({ base, entryId, onDone }: { base: KnowledgeBase; entryId?: string; onDone(id?: string): void }) {
  const existing = useAsync<KnowledgeEntry | null>(() => (entryId ? app.gateway.knowledgeEntry(base.id, entryId) : Promise.resolve(null)), [base.id, entryId]);
  const [title, setTitle] = useState('');
  const [tags, setTags] = useState('');
  const [content, setContent] = useState('');
  const [source, setSource] = useState('');
  const [tab, setTab] = useState<'write' | 'preview'>('write');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const e = existing.data;
    if (!e) return;
    setTitle(e.title);
    setTags(e.tags.join(', '));
    setContent(e.content);
    setSource(e.source ?? '');
  }, [existing.data]);

  return (
    <form
      className="form entry-editor"
      onSubmit={async (ev) => {
        ev.preventDefault();
        setBusy(true);
        setErr(null);
        try {
          const saved = await app.gateway.saveKnowledgeEntry(
            base.id,
            { title: title.trim(), content, tags: tags.split(',').map((t) => t.trim()).filter(Boolean), source: source.trim() || undefined },
            entryId,
          );
          void app.loadKnowledge();
          onDone(saved.id);
        } catch (e) {
          setErr((e as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <h2 className="page-title">{entryId ? 'Eintrag bearbeiten' : 'Neuer Eintrag'}</h2>
      <p className="quiet small">in {base.name}</p>
      <label className="field">
        <span>Titel</span>
        <input value={title} onChange={(e) => setTitle(e.target.value)} required />
      </label>
      <label className="field">
        <span>Schlagworte</span>
        <input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="durch Kommas getrennt" />
      </label>
      <div className="field">
        <div className="tabs is-small" role="tablist" aria-label="Inhalt">
          <button type="button" role="tab" aria-selected={tab === 'write'} className={`tab${tab === 'write' ? ' is-active' : ''}`} onClick={() => setTab('write')}>
            Schreiben
          </button>
          <button type="button" role="tab" aria-selected={tab === 'preview'} className={`tab${tab === 'preview' ? ' is-active' : ''}`} onClick={() => setTab('preview')}>
            Vorschau
          </button>
        </div>
        {tab === 'write' ? (
          <textarea rows={16} value={content} onChange={(e) => setContent(e.target.value)} aria-label="Inhalt (Markdown)" placeholder="Schreib so, dass Kollegen den Eintrag ohne weiteren Zusammenhang verstehen." />
        ) : (
          <div className="md-preview">{content.trim() ? <Markdown text={content} /> : <p className="quiet">Noch nichts geschrieben.</p>}</div>
        )}
      </div>
      <label className="field">
        <span>Quelle (optional)</span>
        <input value={source} onChange={(e) => setSource(e.target.value)} placeholder="z. B. Datei: Verträge/Rahmenvertrag.pdf" />
      </label>
      {err && <p className="error-text">{err}</p>}
      <div className="kb-actions">
        <button type="submit" className="btn btn-primary" disabled={busy || !title.trim() || !content.trim()}>
          {busy ? 'Wird gespeichert …' : 'Speichern'}
        </button>
        <button type="button" className="btn btn-quiet" onClick={() => onDone(entryId)}>
          Abbrechen
        </button>
      </div>
    </form>
  );
}

function BaseDialog({ base, shareOnly, onClose, onSaved }: { base?: KnowledgeBase; shareOnly?: boolean; onClose(): void; onSaved(b?: KnowledgeBase): void }) {
  const user = useApp((s) => s.user);
  const [name, setName] = useState(base?.name ?? '');
  const [description, setDescription] = useState(base?.description ?? '');
  const [visibility, setVisibility] = useState<KnowledgeVisibility>(base?.visibility ?? 'private');
  const [defaultRole, setDefaultRole] = useState<'reader' | 'editor'>(base?.defaultRole ?? 'reader');
  const [members, setMembers] = useState<KnowledgeMember[]>(base?.members ?? []);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      const input = { name: name.trim(), description: description.trim(), visibility, defaultRole, members: visibility === 'private' ? [] : members };
      const b = base ? await app.gateway.updateKnowledgeBase(base.id, shareOnly ? { visibility, defaultRole, members: input.members } : input) : await app.gateway.createKnowledgeBase(input);
      onSaved(b);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={shareOnly ? `„${base?.name}“ teilen` : base ? 'Sammlung bearbeiten' : 'Neue Sammlung'}
      wide
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-primary" disabled={busy || !name.trim()} onClick={() => void save()}>
            {busy ? 'Wird gespeichert …' : base ? 'Speichern' : 'Anlegen'}
          </button>
          <button type="button" className="btn btn-quiet" onClick={onClose}>
            Abbrechen
          </button>
        </>
      }
    >
      <div className="form">
        {!shareOnly && (
          <>
            <label className="field">
              <span>Name</span>
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="z. B. Vertrieb – Kundenwissen" autoFocus />
            </label>
            <label className="field">
              <span>Beschreibung</span>
              <textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Wofür ist diese Sammlung da?" />
            </label>
          </>
        )}
        <fieldset className="radio-group">
          <legend className="field-legend">Wer darf sie sehen?</legend>
          {(Object.keys(VISIBILITY_LABELS) as KnowledgeVisibility[]).map((v) => (
            <label key={v} className={`choice${visibility === v ? ' is-on' : ''}`}>
              <input type="radio" name="vis" checked={visibility === v} onChange={() => setVisibility(v)} />
              <span>
                <span className="choice-label">
                  {VISIBILITY_LABELS[v]}
                  {v === 'department' && user?.department ? ` (${user.department})` : ''}
                </span>
                <span className="choice-desc">{VISIBILITY_HINTS[v]}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {(visibility === 'department' || visibility === 'company') && (
          <label className="field">
            <span>Was dürfen alle anderen?</span>
            <select value={defaultRole} onChange={(e) => setDefaultRole(e.target.value as 'reader' | 'editor')}>
              <option value="reader">Lesen</option>
              <option value="editor">Lesen und bearbeiten</option>
            </select>
          </label>
        )}
        {visibility !== 'private' && <MemberEditor members={members} onChange={setMembers} ownerId={base?.owner.id ?? user?.id} />}
        {err && <p className="error-text">{err}</p>}
      </div>
    </Dialog>
  );
}

function MemberEditor({ members, onChange, ownerId }: { members: KnowledgeMember[]; onChange(m: KnowledgeMember[]): void; ownerId?: string }) {
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim(), 250);
  const [results, setResults] = useState<DirectoryUser[]>([]);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (dq.length < 2) {
      setResults([]);
      return;
    }
    let alive = true;
    app.gateway.searchUsers(dq).then(
      (r) => {
        if (!alive) return;
        setErr(null);
        setResults(r.users.filter((u) => u.id !== ownerId));
      },
      (e) => {
        if (!alive) return;
        setResults([]);
        setErr((e as { status?: number }).status === 404 ? 'Die Kollegensuche ist auf diesem Server noch nicht verfügbar.' : (e as Error).message);
      },
    );
    return () => {
      alive = false;
    };
  }, [dq, ownerId]);

  return (
    <div className="field members">
      <span className="field-legend">Kollegen einladen</span>
      <label className="side-search">
        <MagnifyingGlass size={14} aria-hidden />
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name eingeben" aria-label="Kollegen suchen" />
      </label>
      {err && <p className="warning-text small">{err}</p>}
      {!err && dq.length >= 2 && !results.length && <p className="quiet small">Niemand gefunden. Kollegen erscheinen hier, sobald sie sich einmal angemeldet haben.</p>}
      {results.length > 0 && (
        <ul className="user-results">
          {results.map((u) => {
            const already = members.some((m) => m.userId === u.id);
            return (
              <li key={u.id}>
                <span>
                  {u.name}
                  {u.department && <span className="quiet"> · {u.department}</span>}
                </span>
                <button type="button" className="quiet-btn" disabled={already} onClick={() => onChange([...members, { userId: u.id, name: u.name, role: 'reader' }])}>
                  {already ? 'Eingeladen' : 'Hinzufügen'}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {members.length > 0 ? (
        <ul className="member-list">
          {members.map((m) => (
            <li key={m.userId}>
              <span>{m.name ?? m.userId}</span>
              <select aria-label={`Rolle von ${m.name ?? m.userId}`} value={m.role} onChange={(e) => onChange(members.map((x) => (x.userId === m.userId ? { ...x, role: e.target.value as 'reader' | 'editor' } : x)))}>
                <option value="reader">Lesen</option>
                <option value="editor">Bearbeiten</option>
              </select>
              <button type="button" className="quiet-btn" onClick={() => onChange(members.filter((x) => x.userId !== m.userId))}>
                Entfernen
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="quiet small">Noch niemand eingeladen.</p>
      )}
    </div>
  );
}
