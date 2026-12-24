import type { ChangePreview, PermissionRequest, Question } from '@bh/agent-core';
import { Check } from '@phosphor-icons/react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { PendingRequest } from '../state/app';
import { useApp } from './hooks';
import { Markdown } from './Markdown';
import { ResearchPrompt } from './ResearchPrompt';
import { TrackChanges } from './TrackChanges';

const base = (p: string) => p.split('/').filter(Boolean).pop() ?? p;

/** Überschrift der Erlaubnis-Rückfrage in Klartext */
export function permissionHeading(req: PermissionRequest): { node: ReactNode; danger: boolean } {
  const p = req.preview;
  const danger = req.kind === 'destructive' || p?.type === 'delete';
  const b = (s: string) => <strong>{s}</strong>;
  if (!p) return { node: <>Darf ich „{req.toolLabel}“ ausführen{req.title ? <>: {b(req.title)}</> : null}?</>, danger };
  switch (p.type) {
    case 'diff':
      return { node: <>Darf ich {b(base(p.path))} ändern?</>, danger };
    case 'create':
      return { node: <>Darf ich {b(base(p.path))} anlegen?</>, danger };
    case 'delete':
      return {
        node: p.paths.length === 1 ? <>Darf ich {b(base(p.paths[0]!))} in den Papierkorb verschieben?</> : <>Darf ich diese {p.paths.length} Einträge in den Papierkorb verschieben?</>,
        danger: true,
      };
    case 'move':
      return { node: <>Darf ich {b(base(p.from))} nach {b(p.to)} verschieben?</>, danger };
    case 'binary':
      return { node: p.exists ? <>Darf ich {b(base(p.path))} überschreiben?</> : <>Darf ich {b(base(p.path))} anlegen?</>, danger: danger || p.exists };
    case 'code':
      return {
        node:
          p.language === 'python'
            ? <>Darf ich dieses Python-Programm ausführen?</>
            : p.language === 'javascript'
              ? <>Darf ich {req.paths[0] ? b(base(req.paths[0])) : 'das Dokument'} ändern{p.description ? <>: {b(p.description)}</> : null}?</>
              : <>Darf ich diesen Befehl ausführen?</>,
        danger,
      };
    case 'text':
      if (req.toolName === 'BrowserAct') return { node: <>Darf ich das im Browser tun: {b(req.title)}?</>, danger: danger || !!req.always };
      if (req.toolName === 'BrowserFill') return { node: <>Darf ich diese Felder im Browser ausfüllen?</>, danger };
      if (req.toolName === 'BrowserWrite') return { node: <>Darf ich diesen Text in die Seite schreiben?</>, danger };
      if (req.toolName === 'BrowserOpen') return { node: <>Darf ich {b(req.title)} im Browser öffnen?</>, danger: danger || !!req.always };
      if (req.toolName === 'BrowserDownload') return { node: <>Darf ich {b(req.title)} aus dem Browser herunterladen?</>, danger: danger || !!req.always };
      if (req.toolName === 'BrowserUpload') return { node: <>Darf ich {b(req.title)} im Browser hochladen?</>, danger: true };
      if (req.toolName === 'MailMerge') return { node: <>Darf ich diese Dokumente aus {b(req.title)} erstellen?</>, danger };
      if (req.toolName === 'Batch') return { node: <>Darf ich diese Dateien nacheinander bearbeiten?</>, danger };
      if (req.toolName === 'PdfOcr') return { node: <>Darf ich diese Scans durchsuchbar machen?</>, danger };
      if (req.toolName === 'PdfExport') return { node: <>Darf ich {b(req.title)} als PDF speichern?</>, danger };
      if (req.toolName === 'Unpack') return { node: <>Darf ich {b(req.title)} entpacken?</>, danger };
      if (req.toolName === 'Copy') return { node: <>Darf ich {b(req.title)} kopieren?</>, danger };
      return { node: <>Darf ich „{req.toolLabel}“ ausführen{req.title ? <>: {b(req.title)}</> : null}?</>, danger };
  }
}

function PreviewBody({ preview }: { preview: ChangePreview }) {
  switch (preview.type) {
    case 'diff':
      return <TrackChanges before={preview.before} after={preview.after} maxHeight={340} />;
    case 'create':
      return <TrackChanges before="" after={preview.content} maxHeight={340} />;
    case 'delete':
      return (
        <ul className="prompt-list">
          {preview.paths.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      );
    case 'move':
      return (
        <p className="prompt-move">
          {preview.from} <span aria-hidden>→</span>
          <span className="sr-only">nach</span> {preview.to}
        </p>
      );
    case 'binary':
      return <p className="prompt-text">{preview.summary}</p>;
    case 'code':
      if (preview.language === 'javascript')
        return (
          <details className="prompt-details">
            <summary>Technische Einzelheiten</summary>
            <pre className="code prompt-code">
              <code>{preview.code}</code>
            </pre>
          </details>
        );
      return (
        <>
          {preview.description && <p>{preview.description}</p>}
          <pre className="code prompt-code">
            <code>{preview.code}</code>
          </pre>
        </>
      );
    case 'text':
      return <p className="prompt-text">{preview.text}</p>;
  }
}

export function PromptPanel({ request, queued }: { request: PendingRequest; queued: number }) {
  return (
    <section className="prompt" aria-live="assertive" aria-label="Rückfrage">
      {request.type === 'permission' && <PermissionPrompt key={request.id} request={request} />}
      {request.type === 'ask' && <AskPrompt key={request.id} request={request} />}
      {request.type === 'plan' && <PlanPrompt key={request.id} request={request} />}
      {request.type === 'trust' && <TrustPrompt key={request.id} request={request} />}
      {request.type === 'research' && <ResearchPrompt key={request.id} request={request} />}
      {queued > 0 && <p className="prompt-queued">Danach {queued === 1 ? 'wartet noch eine weitere Rückfrage' : `warten noch ${queued} weitere Rückfragen`}.</p>}
    </section>
  );
}

/** Ein Ordner bringt eigene Erlaubnisse oder Skripte mit: erst zeigen, dann gelten lassen */
function TrustPrompt({ request }: { request: Extract<PendingRequest, { type: 'trust' }> }) {
  const { folder, allow, hooks, commands } = request.req;
  return (
    <div className="prompt-inner">
      <h2 className="prompt-title">Vertraust du dem Ordner „{folder}“?</h2>
      <p className="prompt-reason">
        Darin liegen Einstellungen, die Rückfragen abschalten oder von selbst Skripte starten. Sag nur ja, wenn du weißt, woher sie kommen. Bei Nein arbeite ich ganz normal weiter, nur ohne sie.
      </p>
      <div className="prompt-preview">
        {allow.length > 0 && (
          <>
            <p className="prompt-text">Ohne Rückfrage erlaubt:</p>
            <pre>{allow.join('\n')}</pre>
          </>
        )}
        {hooks.map((h, i) => (
          <div key={i}>
            <p className="prompt-text">
              Läuft von selbst ({HOOK_LABELS[h.event] ?? h.event}, {h.language === 'python' ? 'Python' : 'Shell'}):
            </p>
            <pre>{h.script}</pre>
          </div>
        ))}
        {commands.length > 0 && (
          <>
            <p className="prompt-text">Befehle, die Werkzeuge ohne Rückfrage benutzen:</p>
            <pre>{commands.map((c) => `/${c.name}: ${c.allowedTools.join(', ')}`).join('\n')}</pre>
          </>
        )}
      </div>
      <div className="prompt-actions">
        <button type="button" className="btn btn-primary" onClick={() => request.resolve(false)}>
          Nein, ohne sie arbeiten
        </button>
        <button type="button" className="btn" onClick={() => request.resolve(true)}>
          Ja, ich vertraue dem Ordner
        </button>
      </div>
    </div>
  );
}

const HOOK_LABELS: Record<string, string> = {
  SessionStart: 'beim Start einer Sitzung',
  UserPromptSubmit: 'bei jeder Nachricht von dir',
  PreToolUse: 'vor jedem Werkzeug',
  PostToolUse: 'nach jedem Werkzeug',
  Stop: 'am Ende jeder Antwort',
};

function PermissionPrompt({ request }: { request: Extract<PendingRequest, { type: 'permission' }> }) {
  const req = request.req;
  const [denying, setDenying] = useState(false);
  const [always, setAlways] = useState(false);
  const [rule, setRule] = useState(req.suggestedRule ?? req.toolName);
  const hasFolder = useApp((s) => s.folders.length > 0);
  const [scope, setScope] = useState<'workspace' | 'user'>(hasFolder ? 'workspace' : 'user');
  const [feedback, setFeedback] = useState('');
  const allowRef = useRef<HTMLButtonElement>(null);
  const { node, danger } = permissionHeading(req);

  useEffect(() => {
    // Was nach außen wirkt, soll ein versehentliches Enter nicht bestätigen
    if (!req.always) allowRef.current?.focus({ preventScroll: true });
  }, []);

  return (
    <div className="prompt-inner">
      {req.subagent && <p className="prompt-sub">Der Unteragent „{req.subagent}“ fragt:</p>}
      <h2 className={`prompt-title${danger ? ' is-danger' : ''}`}>{node}</h2>
      {req.reason && <p className="prompt-reason">{req.reason}</p>}
      {req.preview && (
        <div className="prompt-preview">
          <PreviewBody preview={req.preview} />
        </div>
      )}
      {always ? (
        <form
          className="prompt-deny"
          onSubmit={(e) => {
            e.preventDefault();
            if (rule.trim()) request.resolve({ decision: 'allow_always', rule: rule.trim(), scope });
          }}
        >
          <label htmlFor={`rule-${request.id}`}>Diese Regel künftig ohne Rückfrage erlauben:</label>
          <input id={`rule-${request.id}`} autoFocus value={rule} onChange={(e) => setRule(e.target.value)} />
          <p className="quiet small">
            Vor dem Löschen frage ich trotzdem immer.
          </p>
          <div className="scope-choice" role="radiogroup" aria-label="Gültigkeit">
            <label className={`choice${scope === 'workspace' ? ' is-on' : ''}${!hasFolder ? ' is-disabled' : ''}`}>
              <input type="radio" name={`scope-${request.id}`} disabled={!hasFolder} checked={scope === 'workspace'} onChange={() => setScope('workspace')} />
              <span>
                <span className="choice-label">In diesem Ordner</span>
                <span className="choice-desc">Wird in .harness/einstellungen.json gespeichert und gilt für alle, die den Ordner nutzen.</span>
              </span>
            </label>
            <label className={`choice${scope === 'user' ? ' is-on' : ''}`}>
              <input type="radio" name={`scope-${request.id}`} checked={scope === 'user'} onChange={() => setScope('user')} />
              <span>
                <span className="choice-label">Für mich überall</span>
                <span className="choice-desc">Gilt in allen Ordnern; änderbar in den Einstellungen.</span>
              </span>
            </label>
          </div>
          <div className="prompt-actions">
            <button type="submit" className="btn btn-primary" disabled={!rule.trim()}>
              Immer erlauben
            </button>
            <button type="button" className="btn btn-quiet" onClick={() => setAlways(false)}>
              Zurück
            </button>
          </div>
        </form>
      ) : !denying ? (
        <div className="prompt-actions">
          <button ref={allowRef} type="button" className="btn btn-primary" onClick={() => request.resolve({ decision: 'allow' })}>
            Erlauben {!req.always && <kbd>Enter</kbd>}
          </button>
          {!req.always && (
            <button type="button" className="btn" onClick={() => request.resolve({ decision: 'allow_session' })}>
              Für diese Sitzung erlauben
            </button>
          )}
          {!req.always && req.kind !== 'destructive' && (
            <button type="button" className="btn" onClick={() => setAlways(true)}>
              Immer erlauben …
            </button>
          )}
          <button type="button" className="btn btn-quiet" onClick={() => setDenying(true)}>
            Ablehnen …
          </button>
        </div>
      ) : (
        <form
          className="prompt-deny"
          onSubmit={(e) => {
            e.preventDefault();
            request.resolve({ decision: 'deny', feedback: feedback.trim() || undefined });
          }}
        >
          <label htmlFor={`deny-${request.id}`}>Was soll ich stattdessen tun?</label>
          <textarea
            id={`deny-${request.id}`}
            autoFocus
            rows={2}
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                request.resolve({ decision: 'deny', feedback: feedback.trim() || undefined });
              }
            }}
            placeholder="Optional, z. B. „Lass die Datei, leg lieber eine Kopie an.“"
          />
          <div className="prompt-actions">
            <button type="submit" className="btn btn-primary">
              Ablehnen
            </button>
            <button type="button" className="btn btn-quiet" onClick={() => setDenying(false)}>
              Zurück
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

function AskPrompt({ request }: { request: Extract<PendingRequest, { type: 'ask' }> }) {
  const qs = request.questions;
  const [answers, setAnswers] = useState<string[][]>(() => qs.map(() => []));
  const [other, setOther] = useState<string[]>(() => qs.map(() => ''));
  const [otherOn, setOtherOn] = useState<boolean[]>(() => qs.map(() => false));
  const firstRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    firstRef.current?.focus({ preventScroll: true });
  }, []);

  const toggle = (qi: number, label: string, multi?: boolean) => {
    setAnswers((a) => a.map((cur, k) => (k !== qi ? cur : multi ? (cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label]) : [label])));
    if (!multi) setOtherOn((o) => o.map((v, k) => (k === qi ? false : v)));
  };

  const final = () => qs.map((q, i) => [...answers[i]!, ...(otherOn[i] && other[i]!.trim() ? [other[i]!.trim()] : [])]);
  const complete = final().every((a) => a.length > 0);

  return (
    <form
      className="prompt-inner"
      onSubmit={(e) => {
        e.preventDefault();
        if (complete) request.resolve(final());
      }}
    >
      {qs.map((q: Question, qi) => (
        <fieldset key={qi} className="ask">
          <legend>
            {q.header && q.header !== q.question.slice(0, 12) && <span className="ask-header">{q.header}</span>}
            <span className="prompt-title">{q.question}</span>
            {q.multiSelect && <span className="quiet small"> Mehrere Antworten möglich.</span>}
          </legend>
          <div className="choices" role={q.multiSelect ? 'group' : 'radiogroup'}>
            {q.options.map((o, oi) => {
              const on = answers[qi]!.includes(o.label);
              return (
                <button
                  key={oi}
                  ref={qi === 0 && oi === 0 ? firstRef : undefined}
                  type="button"
                  role={q.multiSelect ? 'checkbox' : 'radio'}
                  aria-checked={on}
                  className={`choice${on ? ' is-on' : ''}`}
                  onClick={() => toggle(qi, o.label, q.multiSelect)}
                >
                  <span className={`choice-mark${q.multiSelect ? ' is-box' : ''}`} aria-hidden>
                    {on ? <Check size={12} /> : null}
                  </span>
                  <span>
                    <span className="choice-label">{o.label}</span>
                    {o.description && <span className="choice-desc">{o.description}</span>}
                  </span>
                </button>
              );
            })}
            <div className={`choice is-other${otherOn[qi] ? ' is-on' : ''}`}>
              <button
                type="button"
                role={q.multiSelect ? 'checkbox' : 'radio'}
                aria-checked={otherOn[qi]}
                className="choice-other-toggle"
                onClick={() => {
                  setOtherOn((o) => o.map((v, k) => (k === qi ? !v : v)));
                  if (!q.multiSelect) setAnswers((a) => a.map((cur, k) => (k === qi ? [] : cur)));
                }}
              >
                <span className={`choice-mark${q.multiSelect ? ' is-box' : ''}`} aria-hidden>
                  {otherOn[qi] ? <Check size={12} /> : null}
                </span>
                <span className="choice-label">Andere Antwort</span>
              </button>
              {otherOn[qi] && (
                <input
                  autoFocus
                  aria-label="Andere Antwort"
                  value={other[qi]}
                  onChange={(e) => setOther((o) => o.map((v, k) => (k === qi ? e.target.value : v)))}
                  placeholder="Deine Antwort"
                />
              )}
            </div>
          </div>
        </fieldset>
      ))}
      <div className="prompt-actions">
        <button type="submit" className="btn btn-primary" disabled={!complete}>
          Antworten
        </button>
        <button type="button" className="btn btn-quiet" onClick={() => request.resolve(qs.map(() => ['(Der Nutzer hat die Frage übersprungen.)']))}>
          Überspringen
        </button>
      </div>
    </form>
  );
}

function PlanPrompt({ request }: { request: Extract<PendingRequest, { type: 'plan' }> }) {
  const [revising, setRevising] = useState(false);
  const [feedback, setFeedback] = useState('');
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    first.current?.focus({ preventScroll: true });
  }, []);
  return (
    <div className="prompt-inner">
      <h2 className="prompt-title">Mein Vorschlag, wie ich vorgehe</h2>
      <div className="prompt-preview plan">
        <Markdown text={request.plan} />
      </div>
      {!revising ? (
        <div className="prompt-actions">
          <button ref={first} type="button" className="btn btn-primary" onClick={() => request.resolve({ approved: true, mode: 'ask' })}>
            Umsetzen – vor Änderungen fragen
          </button>
          <button type="button" className="btn" onClick={() => request.resolve({ approved: true, mode: 'auto' })}>
            Umsetzen – automatisch
          </button>
          <button type="button" className="btn btn-quiet" onClick={() => setRevising(true)}>
            Überarbeiten …
          </button>
        </div>
      ) : (
        <form
          className="prompt-deny"
          onSubmit={(e) => {
            e.preventDefault();
            request.resolve({ approved: false, feedback: feedback.trim() || undefined });
          }}
        >
          <label htmlFor={`plan-${request.id}`}>Was soll ich am Plan ändern?</label>
          <textarea id={`plan-${request.id}`} autoFocus rows={3} value={feedback} onChange={(e) => setFeedback(e.target.value)} />
          <div className="prompt-actions">
            <button type="submit" className="btn btn-primary" disabled={!feedback.trim()}>
              Plan überarbeiten lassen
            </button>
            <button type="button" className="btn btn-quiet" onClick={() => setRevising(false)}>
              Zurück
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
