import { CaretDown, CaretRight, Copy, FileText } from '@phosphor-icons/react';
import { useState } from 'react';
import type { ToolEntry } from '../agent/protocol';
import { app } from '../state/app';
import { bundleReads, describeTool, formatDuration } from '../state/tool-describe';
import { TOOL_ICONS } from './icons';
import { Markdown } from './Markdown';
import { TrackChanges } from './TrackChanges';
import { useApp } from './hooks';
import { ResearchProgress } from './ResearchProgress';

export function ToolGroup({ entries }: { entries: ToolEntry[] }) {
  const rows = bundleReads(entries);
  return (
    <div className="tools">
      {rows.map((r) => (r.kind === 'reads' ? <ReadBundle key={r.entries[0]!.id} entries={r.entries} /> : <ToolLine key={r.entry.id} entry={r.entry} />))}
    </div>
  );
}

function ReadBundle({ entries }: { entries: ToolEntry[] }) {
  const [open, setOpen] = useState(false);
  const total = entries.reduce((n, e) => n + (e.result?.durationMs ?? 0), 0);
  return (
    <div className="tool">
      <button type="button" className="tool-line" aria-expanded={open} onClick={() => setOpen(!open)}>
        <FileText size={18} className="tool-icon" aria-hidden />
        <span className="tool-text">
          Hat <strong>{entries.length} Dateien</strong> gelesen
        </span>
        <span className="tool-time">{formatDuration(total)}</span>
      </button>
      {open && (
        <ul className="tool-files">
          {entries.map((e) => {
            const p = String(e.call?.input.path ?? '');
            return (
              <li key={e.id}>
                <button type="button" className="link" onClick={() => app.openPreview(p)}>
                  {p}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export function ToolLine({ entry }: { entry: ToolEntry }) {
  const running = !entry.result;
  const [open, setOpen] = useState(false);
  const [subOpen, setSubOpen] = useState<boolean | null>(null);
  const d = describeTool(entry);
  const Icon = TOOL_ICONS[d.icon];
  const r = entry.result;
  const denied = !!r?.denied;
  const failed = !!r && !r.ok && !denied;
  const expandable = !!r && hasDetails(entry);
  const sub = entry.sub;
  const showSub = sub && (subOpen ?? !sub.done);

  return (
    <div className={`tool${running ? ' is-running' : ''}${denied ? ' is-denied' : ''}`}>
      <button
        type="button"
        className="tool-line"
        aria-expanded={expandable ? open : undefined}
        disabled={!expandable && !sub}
        onClick={() => (sub ? setSubOpen(!showSub) : setOpen(!open))}
      >
        <Icon size={18} className="tool-icon" aria-hidden />
        <span className="tool-text">
          {d.verb}
          {d.object ? (
            <>
              {' '}
              <strong>{d.object}</strong>
            </>
          ) : null}
          {d.suffix ? ` ${d.suffix}` : ''}
          {running ? <span className="sr-only"> (läuft)</span> : null}
        </span>
        {denied && <span className="tool-flag">abgelehnt</span>}
        {failed && <span className="tool-flag is-error">nicht geklappt</span>}
        <span className="tool-time">{r ? formatDuration(r.durationMs) : ''}</span>
        {(expandable || sub) && (showSub || open ? <CaretDown size={14} className="tool-caret" aria-hidden /> : <CaretRight size={14} className="tool-caret" aria-hidden />)}
      </button>
      {sub && showSub && (
        <div className="subagent" aria-label={entry.call?.name === 'Batch' ? sub.description : `Unteragent: ${sub.description}`}>
          {sub.tools.length ? <ToolGroup entries={sub.tools} /> : <p className="quiet small">Startet …</p>}
          {sub.text && !sub.done && <p className="subagent-text">{sub.text.slice(-400)}</p>}
          {r && (
            <details className="subagent-report">
              <summary>{entry.call?.name === 'Batch' ? 'Ergebnis' : 'Bericht des Unteragenten'}</summary>
              <Markdown text={r.content} />
            </details>
          )}
        </div>
      )}
      {r?.ok && r.display?.type === 'research' && <ResearchState research={r.display.ref} />}
      {open && r && <ToolDetails entry={entry} />}
      {!open && r?.ok && ['GenerateImage', 'DrawImage'].includes(entry.call?.name ?? '') && r.display?.type === 'images' && <ImageStrip images={r.display.images} />}
    </div>
  );
}

/** Live-Stand der Recherche unter der Verlaufszeile; nach einem Neuladen gibt es die Aufgabe nicht mehr */
function ResearchState({ research }: { research: string }) {
  const job = useApp((s) => s.jobs.find((j) => j.ref === research));
  if (job?.status === 'running') return <ResearchProgress job={job} />;
  if (job?.status === 'done') return null;
  return <p className="research-note quiet small">Läuft nicht mehr. Ist der Bericht noch nicht da, geht es mit „/recherche weiter“ dort weiter.</p>;
}

function ImageStrip({ images, label = 'Bild' }: { images: string[]; label?: string }) {
  return (
    <div className="tool-details tool-images">
      {images.map((src, i) => (
        <button key={i} type="button" className="image-btn" aria-label={`${label} ${i + 1} groß anzeigen`} onClick={() => app.openDialog({ type: 'image', src, title: `${label} ${i + 1}` })}>
          <img src={src} alt={`${label} ${i + 1}`} />
        </button>
      ))}
    </div>
  );
}

function hasDetails(e: ToolEntry): boolean {
  const r = e.result!;
  if (e.call?.name === 'Todo') return false;
  if (r.display) return true;
  return !!r.content.trim();
}

export function ToolDetails({ entry }: { entry: ToolEntry }) {
  const r = entry.result!;
  const d = r.display;
  if (!r.ok && !d) return <div className="tool-details"><p className="tool-out">{r.content}</p></div>;
  switch (d?.type) {
    case 'diff':
      return (
        <div className="tool-details">
          <TrackChanges before={d.before} after={d.after} maxHeight={420} />
          <button type="button" className="link small" onClick={() => app.openPreview(d.path)}>
            {d.path} in der Vorschau öffnen
          </button>
        </div>
      );
    case 'files':
      return (
        <div className="tool-details">
          {d.paths.length ? (
            <ul className="tool-files">
              {d.paths.slice(0, 200).map((p) => (
                <li key={p}>
                  <button type="button" className="link" onClick={() => app.openPreview(p)}>
                    {p}
                  </button>
                </li>
              ))}
              {d.paths.length > 200 && <li className="quiet">… und {d.paths.length - 200} weitere</li>}
            </ul>
          ) : (
            <p className="quiet">Keine Dateien.</p>
          )}
        </div>
      );
    case 'images':
      return <ImageStrip images={d.images} />;
    case 'code-run':
      return <CodeRunDetails code={d.code} stdout={d.stdout} stderr={d.stderr} images={d.images} />;
    case 'search':
      return (
        <div className="tool-details">
          <ol className="search-results">
            {d.results.map((s, i) => (
              <li key={i}>
                <a href={s.url} target="_blank" rel="noopener noreferrer">
                  {s.title || s.url}
                </a>
                <span className="quiet small">{s.url.replace(/^https?:\/\//, '').slice(0, 80)}</span>
                <p>{s.snippet}</p>
              </li>
            ))}
          </ol>
        </div>
      );
    case 'document':
      return (
        <div className="tool-details">
          <p className="tool-out">{r.content}</p>
          <button type="button" className="link small" onClick={() => app.openPreview(d.path)}>
            {d.path} in der Vorschau öffnen
          </button>
        </div>
      );
    case 'text':
      return (
        <div className="tool-details">
          <p className="tool-out">{d.text}</p>
        </div>
      );
    default:
      return (
        <div className="tool-details">
          <p className="tool-out">{r.content.length > 6000 ? `${r.content.slice(0, 6000)}\n…` : r.content}</p>
        </div>
      );
  }
}

function CopySmall({ text, label }: { text: string; label: string }) {
  const [ok, setOk] = useState(false);
  return (
    <button
      type="button"
      className="quiet-btn tool-copy-btn"
      aria-label={label}
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setOk(true);
          setTimeout(() => setOk(false), 1400);
        });
      }}
    >
      <Copy size={13} aria-hidden /> {ok ? 'Kopiert' : 'Kopieren'}
    </button>
  );
}

function CodeRunDetails({ code, stdout, stderr, images }: { code: string; stdout: string; stderr: string; images?: string[] }) {
  const out = `${stdout.trimEnd()}${stderr.trim() ? `\n${stderr.trimEnd()}` : ''}`;
  return (
    <div className="tool-details">
      <div className="tool-block-head">
        <p className="tool-label">Code</p>
        <CopySmall text={code} label="Code kopieren" />
      </div>
      <pre className="code">
        <code>{code}</code>
      </pre>
      {out.trim() && (
        <>
          <div className="tool-block-head">
            <p className="tool-label">Ausgabe</p>
            <CopySmall text={out} label="Ausgabe kopieren" />
          </div>
          <pre className="code code-out">
            <code>{out}</code>
          </pre>
        </>
      )}
      {images?.length ? <ImageStrip images={images} label="Diagramm" /> : null}
    </div>
  );
}
