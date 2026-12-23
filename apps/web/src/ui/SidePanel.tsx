import { ArrowsIn, ArrowsOut, At, BookmarkSimple, Check, DownloadSimple, FilePdf, X } from '@phosphor-icons/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { JobView } from '@bh/agent-core';
import type { FileChange, PreviewData } from '../agent/protocol';
import { app, isLiveDocument, type SideTab } from '../state/app';
import { BrowserView } from './BrowserView';
import { useApp, useAsync } from './hooks';
import { Markdown } from './Markdown';
import { EditorSlot } from './office/EditorSlot';
import { OfficePreview } from './office/OfficePreview';
import { isEditable, type OfficeDocState } from '../state/office-editors';
import { TrackChanges } from './TrackChanges';
import { ResearchProgress } from './ResearchProgress';
import { SideGrip } from './SideGrip';

const TABS: { id: SideTab; label: string }[] = [
  { id: 'todos', label: 'Aufgaben' },
  { id: 'preview', label: 'Vorschau' },
  { id: 'changes', label: 'Änderungen' },
  { id: 'browser', label: 'Browser' },
];

interface Big {
  big: boolean;
  onBig(big: boolean): void;
}

export function SidePanel({ big, onBig, onWidth }: Big & { onWidth(width: number | null): void }) {
  const side = useApp((s) => s.side);
  const todos = useApp((s) => s.session.todos);
  const changedCount = useApp((s) => Object.keys(s.changed).length);
  const runningJobs = useApp((s) => s.jobs.filter((j) => j.status === 'running').length);
  // Nur, wenn der Server einen Browser eingerichtet hat
  const hasBrowser = useApp((s) => !!s.config?.features.serverBrowser);
  if (!side.open) return null;
  const jobsRunning = runningJobs === 1 ? '1 Hintergrundaufgabe läuft' : `${runningJobs} Hintergrundaufgaben laufen`;
  return (
    <aside className="sidepanel" aria-label="Seitenbereich" data-tour="seitenbereich">
      <SideGrip onWidth={onWidth} />
      <div className="sidepanel-head">
        <div className="tabs" role="tablist" aria-label="Seitenbereich">
          {TABS.filter((t) => t.id !== 'browser' || hasBrowser).map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              id={`tab-${t.id}`}
              aria-selected={side.tab === t.id}
              aria-controls={`panel-${t.id}`}
              className={`tab${side.tab === t.id ? ' is-active' : ''}`}
              onClick={() => app.setSide({ tab: t.id })}
            >
              {t.label}
              {t.id === 'todos' && todos.length > 0 && <span className="tab-count">{todos.filter((x) => x.status === 'completed').length}/{todos.length}</span>}
              {t.id === 'todos' && runningJobs > 0 && <span className="tab-running" title={jobsRunning}>
                  <span className="sr-only">{jobsRunning}</span>
                </span>}
              {t.id === 'changes' && changedCount > 0 && <span className="tab-count">{changedCount}</span>}
            </button>
          ))}
        </div>
        <button type="button" className="icon-btn" aria-label="Seitenbereich schließen" onClick={() => app.setSide({ open: false })}>
          <X size={16} />
        </button>
      </div>
      <div className="sidepanel-body" role="tabpanel" id={`panel-${side.tab}`} aria-labelledby={`tab-${side.tab}`}>
        {side.tab === 'todos' && <Todos />}
        {side.tab === 'preview' && <Preview big={big} onBig={onBig} />}
        {side.tab === 'changes' && <Changes />}
        {side.tab === 'browser' && hasBrowser && <BrowserView />}
      </div>
    </aside>
  );
}

const JOB_STATUS: Record<JobView['status'], string> = { running: 'läuft', done: 'fertig', failed: 'fehlgeschlagen', stopped: 'abgebrochen' };

export function Jobs() {
  const jobs = useApp((s) => s.jobs);
  if (!jobs.length) return null;
  return (
    <section className="jobs" aria-labelledby="jobs-h">
      <h2 id="jobs-h" className="side-title">
        Hintergrundaufgaben
      </h2>
      <ul>
        {[...jobs].reverse().map((j) => (
          <li key={j.id} className={`job is-${j.status}`}>
            <div className="job-head">
              <span className="job-title">{j.title}</span>
              <span className="job-status">{JOB_STATUS[j.status]}</span>
              {j.status === 'running' && j.kind !== 'recherche' && (
                <button type="button" className="quiet-btn" onClick={() => app.stopJob(j.id)}>
                  Abbrechen
                </button>
              )}
            </div>
            <p className="quiet small">
              {j.id} · {j.kind === 'python' ? 'Python' : j.kind === 'recherche' ? 'Recherche' : 'Shell'} · seit {new Date(j.started).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}
            </p>
            {j.kind === 'recherche' && <ResearchProgress job={j} />}
            {j.kind !== 'recherche' && j.tail.trim() && <pre className="code job-tail">{j.tail.trim().split('\n').slice(-8).join('\n')}</pre>}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Todos() {
  const todos = useApp((s) => s.session.todos);
  const hasJobs = useApp((s) => s.jobs.length > 0);
  if (!todos.length) {
    return (
      <>
        {!hasJobs && (
          <div className="empty-panel">
            <p>Noch keine Aufgaben.</p>
            <p className="quiet small">Bei größeren Arbeiten erscheint hier eine Checkliste.</p>
          </div>
        )}
        <Jobs />
      </>
    );
  }
  return (
    <>
    <ul className="todos">
      {todos.map((t, i) => (
        <li key={i} className={`todo is-${t.status}`}>
          <span className="todo-box" aria-hidden>
            {t.status === 'completed' ? <Check size={11} /> : null}
          </span>
          <span className="todo-text">
            {t.status === 'in_progress' ? t.activeForm || t.content : t.content}
            <span className="sr-only">{t.status === 'completed' ? ' (erledigt)' : t.status === 'in_progress' ? ' (in Arbeit)' : ''}</span>
          </span>
        </li>
      ))}
    </ul>
    <Jobs />
    </>
  );
}

const CODE_EXT = new Set(['py', 'js', 'mjs', 'ts', 'tsx', 'jsx', 'json', 'sh', 'bat', 'ps1', 'sql', 'yaml', 'yml', 'toml', 'ini', 'xml', 'css', 'java', 'c', 'cpp', 'cs', 'go', 'rs', 'rb', 'php', 'r']);

/** Fließtext in Lesebreite; CSV, Protokolle und Unbekanntes behalten die volle Breite */
const PROSE_EXT = new Set(['txt', 'text', 'md', 'markdown']);

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1).replace('.', ',')} KB`;
  return `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
}

function Preview({ big, onBig }: Big) {
  const path = useApp((s) => s.previewPath);
  const version = useApp((s) => s.filesVersion);
  const knowledgeOk = useApp((s) => s.knowledge.status === 'ready');
  const live = useApp((s) => s.settings.liveView);
  const working = useApp((s) => s.live.running && Object.values(s.session.tools).some((t) => !t.result && ['OfficeEdit', 'OfficeScript', 'SlidesEdit'].includes(t.call?.name ?? '') && String(t.call!.input.path ?? '').replace(/^(\.?\/)+/, '') === s.previewPath));
  const editor = useApp((s) => !!s.config?.features.officeEditor && !!path && isEditable(path) && s.office[path]?.status !== 'failed');
  const pdf = useApp((s) => !!s.config?.features.officeEditor && !!path && isEditable(path));
  const doc = useApp((s) => (path ? s.office[path] : undefined));
  const { data, error, loading } = useAsync<PreviewData | null>(() => (path && !editor ? app.preview(path) : Promise.resolve(null)), [path, version, editor]);
  if (!path) {
    return (
      <div className="empty-panel">
        <p>Keine Datei ausgewählt.</p>
        <p className="quiet small">Klicke auf eine Datei, um sie hier anzusehen.</p>
      </div>
    );
  }
  const name = path.split('/').pop() ?? path;
  const document = isLiveDocument(path);
  return (
    <div className={`preview${editor ? ' is-editor' : ''}`}>
      <header className="preview-head">
        <div className="preview-name">
          <h2 className="preview-title" title={path}>
            {name}
          </h2>
          <p className="quiet small">
            {path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : 'Arbeitsordner'}
            {data && 'size' in data && !editor ? ` · ${formatBytes(data.size)}` : ''}
            {editor && <span role="status"> · {officeStatusText(doc, working)}</span>}
          </p>
        </div>
        {doc?.status === 'failed' && <p className="quiet small">Der Office-Editor ist gerade nicht nutzbar, deshalb nur die Ansicht. {doc.error}</p>}
        {working && !editor && (
          <p className="live-state" role="status">
            Ich arbeite gerade daran …
          </p>
        )}
        <div className="preview-actions">
          <button type="button" className="quiet-btn" onClick={() => app.insertIntoComposerMention(path)}>
            <At size={14} aria-hidden /> Erwähnen
          </button>
          {knowledgeOk && (
            <button type="button" className="quiet-btn" onClick={() => void app.openKnowledgeSaveForFile(path)}>
              <BookmarkSimple size={14} aria-hidden /> Als Wissen
            </button>
          )}
          <button type="button" className="quiet-btn" onClick={() => void app.downloadFile(path)}>
            <DownloadSimple size={14} aria-hidden /> Herunterladen
          </button>
          {pdf && (
            <button type="button" className="quiet-btn" onClick={() => void app.downloadPdf(path)}>
              <FilePdf size={14} aria-hidden /> Als PDF
            </button>
          )}
          <button type="button" className="quiet-btn" data-big-toggle title={big ? 'Zurück (Esc)' : 'Über die ganze Arbeitsfläche'} onClick={() => onBig(!big)}>
            {big ? <ArrowsIn size={14} aria-hidden /> : <ArrowsOut size={14} aria-hidden />} {big ? 'Verkleinern' : 'Groß ansehen'}
          </button>
          {document && (
            <label className="live-toggle" title="Zeigt von selbst das Dokument, an dem ich gerade arbeite">
              <input type="checkbox" checked={live} onChange={(e) => void app.updateSettings({ liveView: e.target.checked }, false)} /> Live mitlaufen
            </label>
          )}
        </div>
      </header>
      {editor && <EditorSlot key={path} path={path} />}
      {loading && !editor && !data && <p className="quiet">Wird geladen …</p>}
      {error && <p className="error-text">Die Vorschau ist nicht möglich: {error}</p>}
      {/* Beim Wechsel der Datei nicht kurz den alten Inhalt unter dem neuen Namen zeigen */}
      {data && !editor && data.path === path && <PreviewBody data={data} />}
    </div>
  );
}

function officeStatusText(doc: OfficeDocState | undefined, working: boolean): string {
  if (!doc || doc.status === 'loading') return 'wird geöffnet …';
  if (doc.error) return doc.error;
  if (working) return 'ich arbeite gerade daran …';
  if (doc.refreshing) return 'wird aktualisiert …';
  return doc.saving ? 'wird gespeichert …' : 'wird von selbst gespeichert';
}

function PreviewBody({ data }: { data: PreviewData }) {
  const [source, setSource] = useState(false);
  const target = useApp((s) => s.previewTarget);
  switch (data.kind) {
    case 'missing':
      return <p className="quiet">Die Datei gibt es nicht (mehr).</p>;
    case 'binary':
      return <p className="quiet">{data.message}</p>;
    case 'image':
      return <img className="preview-image" src={data.dataUrl} alt={data.path} />;
    case 'markdown':
      return (
        <>
          <button type="button" className="link small" onClick={() => setSource(!source)}>
            {source ? 'Formatiert anzeigen' : 'Quelltext anzeigen'}
          </button>
          {source || target?.line ? <LineNumbered text={data.text} prose highlight={target?.line} /> : <Markdown text={data.text} className="preview-doc" />}
        </>
      );
    case 'office':
      return <OfficePreview key={data.path} path={data.path} view={data.view} data={data.data} />;
    case 'html':
      return <iframe className="preview-frame" title={data.path} sandbox="" srcDoc={data.html} />;
    case 'text':
      return (
        <>
          <LineNumbered text={data.text} code={CODE_EXT.has(data.language ?? '')} prose={PROSE_EXT.has(data.language ?? '')} highlight={target?.line} />
          {data.truncated && <p className="quiet small">Nur der Anfang der Datei wird angezeigt.</p>}
        </>
      );
    case 'pdf':
      return <PdfPreview data={data} targetPage={target?.page} />;
    case 'document':
      return (
        <>
          {data.sheets && data.sheets.length > 1 && <p className="quiet small">Tabellenblätter: {data.sheets.map((s) => s.name).join(', ')}</p>}
          {data.warnings?.map((w, i) => (
            <p key={i} className="quiet small">
              {w}
            </p>
          ))}
          <Markdown text={data.markdown} className={`preview-doc is-${data.format}`} />
        </>
      );
  }
}

const PDF_PAGE_STEP = 5;

function PdfPreview({ data, targetPage }: { data: Extract<PreviewData, { kind: 'pdf' }>; targetPage?: number }) {
  const [pages, setPages] = useState(data.pages);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const pdfRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setPages(data.pages);
    setLoadingMore(false);
    setMoreError(null);
  }, [data]);

  const loadedMax = pages.at(-1)?.page ?? 0;

  // Zitat auf einer späteren Seite: fehlende Seiten automatisch nachladen
  useEffect(() => {
    if (!targetPage || !pages.length || targetPage > data.pageCount) return;
    if (targetPage <= loadedMax) {
      pdfRef.current?.querySelector(`[data-page="${targetPage}"]`)?.scrollIntoView({ block: 'start' });
      return;
    }
    let alive = true;
    setLoadingMore(true);
    setMoreError(null);
    (async () => {
      const added: { page: number; dataUrl: string }[] = [];
      for (let from = loadedMax + 1; from <= targetPage; from += 10) {
        const chunk = await app.previewPdfPages(data.path, from, Math.min(targetPage, from + 9));
        if (!alive) return;
        added.push(...chunk);
        if (!chunk.length) break;
      }
      if (!alive) return;
      if (added.length) {
        setPages((prev) => {
          const seen = new Set(prev.map((p) => p.page));
          return [...prev, ...added.filter((p) => !seen.has(p.page))].sort((a, b) => a.page - b.page);
        });
      }
      setLoadingMore(false);
    })().catch((e) => {
      if (!alive) return;
      setMoreError((e as Error).message);
      setLoadingMore(false);
    });
    return () => {
      alive = false;
    };
  }, [data.path, data.pageCount, loadedMax, pages.length, targetPage]);

  const loadMore = async () => {
    if (loadingMore || loadedMax >= data.pageCount) return;
    const from = loadedMax + 1;
    const to = Math.min(data.pageCount, from + PDF_PAGE_STEP - 1);
    setLoadingMore(true);
    setMoreError(null);
    try {
      const next = await app.previewPdfPages(data.path, from, to);
      setPages((prev) => {
        const seen = new Set(prev.map((p) => p.page));
        return [...prev, ...next.filter((p) => !seen.has(p.page))].sort((a, b) => a.page - b.page);
      });
    } catch (e) {
      setMoreError((e as Error).message);
    } finally {
      setLoadingMore(false);
    }
  };

  const nextFrom = loadedMax + 1;
  const nextTo = Math.min(data.pageCount, nextFrom + PDF_PAGE_STEP - 1);

  return (
    <div className="preview-pdf" ref={pdfRef}>
      {pages.length ? (
        <>
          {pages.map((p) => (
            <figure key={p.page} data-page={p.page} className={targetPage === p.page ? 'is-target' : undefined}>
              <img src={p.dataUrl} alt={`Seite ${p.page}`} />
              <figcaption className="quiet small">Seite {p.page} von {data.pageCount}</figcaption>
            </figure>
          ))}
          {loadedMax < data.pageCount && (
            <div className="preview-pdf-more">
              <button type="button" className="btn" disabled={loadingMore} onClick={() => void loadMore()}>
                {loadingMore
                  ? 'Weitere Seiten werden geladen …'
                  : nextFrom === nextTo
                    ? `Seite ${nextFrom} laden (von ${data.pageCount})`
                    : `Weitere Seiten laden (${nextFrom}–${nextTo} von ${data.pageCount})`}
              </button>
              {moreError && <p className="error-text small">{moreError}</p>}
            </div>
          )}
        </>
      ) : (
        <p className="preview-plain">{data.text || 'Kein Text gefunden (vermutlich ein Scan).'}</p>
      )}
    </div>
  );
}

function LineNumbered({ text, code, prose, highlight }: { text: string; code?: boolean; prose?: boolean; highlight?: number }) {
  const lines = useMemo(() => text.replace(/\r\n/g, '\n').split('\n').slice(0, 5000), [text]);
  const ref = useRef<HTMLOListElement>(null);
  useEffect(() => {
    if (highlight) ref.current?.children[highlight - 1]?.scrollIntoView({ block: 'center' });
  }, [highlight, text]);
  return (
    <ol className={`lines${code ? ' is-code' : ''}${prose ? ' is-prose' : ''}`} ref={ref}>
      {lines.map((l, i) => (
        <li key={i} className={highlight === i + 1 ? 'is-target' : undefined}>
          <span>{l || ' '}</span>
        </li>
      ))}
    </ol>
  );
}

const CHANGE_LABEL: Record<FileChange['change'], string> = { created: 'neu', modified: 'geändert', deleted: 'gelöscht', moved: 'verschoben' };

function Changes() {
  const version = useApp((s) => s.filesVersion);
  const sessionId = useApp((s) => s.session.id);
  const { data, error, loading } = useAsync(() => app.sessionChanges(), [version, sessionId]);
  const [open, setOpen] = useState<string | null>(null);
  if (error) return <p className="error-text">{error}</p>;
  if (loading && !data) return <p className="quiet">Wird geladen …</p>;
  if (!data?.length) {
    return (
      <div className="empty-panel">
        <p>In dieser Sitzung wurde noch nichts geändert.</p>
        <p className="quiet small">Jede Änderung wird vorher gesichert und lässt sich mit „Hierhin zurück“ rückgängig machen.</p>
      </div>
    );
  }
  return (
    <ul className="changes">
      {data.map((c) => {
        const key = `${c.path}:${c.change}`;
        const expandable = !c.binary && (c.before !== undefined || c.after !== undefined);
        return (
          <li key={key} className="change">
            <button type="button" className="change-btn" aria-expanded={expandable ? open === key : undefined} onClick={() => (expandable ? setOpen(open === key ? null : key) : app.openPreview(c.to ?? c.path))}>
              <span className="change-name">{c.path}</span>
              <span className={`change-kind is-${c.change}`}>{CHANGE_LABEL[c.change]}</span>
            </button>
            {c.change === 'moved' && <p className="quiet small">nach {c.to}</p>}
            {c.change === 'deleted' && c.to && <p className="quiet small">liegt im Papierkorb: {c.to}</p>}
            {c.binary && c.change === 'modified' && (
              <p className="quiet small">
                {c.noBackup
                  ? 'Zu groß für eine Sicherung.'
                  : c.formatOnly
                    ? 'Nur Gestaltung oder Objekte geändert – Vorschau öffnen, um die Datei anzusehen.'
                    : 'Kein Text – Vorschau öffnen, um die Datei anzusehen.'}
              </p>
            )}
            {open === key && expandable && (
              <div className="change-diff">
                <TrackChanges before={c.before ?? ''} after={c.after ?? ''} maxHeight={480} />
                {c.change !== 'deleted' && (
                  <button type="button" className="link small" onClick={() => app.openPreview(c.path)}>
                    Vorschau öffnen
                  </button>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
