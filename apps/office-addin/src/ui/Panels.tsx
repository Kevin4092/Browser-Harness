import type { PermissionDecision, PermissionRequest, Question, TodoItem } from '@bh/agent-core';
import { CaretDown, CaretRight, Check, Circle, CheckCircle } from '@phosphor-icons/react';
import { useState } from 'react';
import type { HostKind } from '../office/host.js';
import { PreviewView } from './Preview.js';

/** Überschrift der Rückfrage, z. B. „Darf ich Angebot.docx ändern?“ */
export function permissionHeading(req: PermissionRequest, docName: string, kind: HostKind): { before: string; strong: string; after: string } {
  switch (req.toolName) {
    case 'MailDraftReply':
      return { before: 'Darf ich einen ', strong: 'Antwortentwurf', after: ' öffnen?' };
    case 'MailInsert':
      return { before: 'Darf ich Text in die ', strong: 'E-Mail', after: ' einfügen?' };
    case 'ExcelAddSheet':
      return { before: 'Darf ich in ', strong: docName, after: ' ein Blatt anlegen?' };
    case 'ExcelChart':
      return { before: 'Darf ich in ', strong: docName, after: ' ein Diagramm erstellen?' };
    case 'PptAddSlide':
      return { before: 'Darf ich in ', strong: docName, after: ' eine Folie hinzufügen?' };
    case 'WordComment':
      return { before: 'Darf ich in ', strong: docName, after: ' einen Kommentar einfügen?' };
    case 'WordTrackChanges':
      return { before: 'Darf ich bei ', strong: docName, after: ' die Nachverfolgung umstellen?' };
  }
  if (/^(Word|Excel|Ppt)/.test(req.toolName)) return { before: 'Darf ich ', strong: docName, after: ' ändern?' };
  void kind;
  return { before: 'Darf ich ', strong: req.title, after: ' ausführen?' };
}

export function PermissionPanel({ req, docName, kind, onDecide }: { req: PermissionRequest; docName: string; kind: HostKind; onDecide: (d: PermissionDecision) => void }) {
  const [rejecting, setRejecting] = useState(false);
  const [feedback, setFeedback] = useState('');
  const h = permissionHeading(req, docName, kind);
  return (
    <section className={`ask ${req.kind === 'destructive' ? 'ask-danger' : ''}`} aria-label="Rückfrage">
      <h2 className="ask-title">
        {h.before}
        <strong>{h.strong}</strong>
        {h.after}
      </h2>
      <p className="ask-sub">{req.title}</p>
      {req.reason && <p className="ask-sub">{req.reason}</p>}
      <PreviewView preview={req.preview} />
      {rejecting ? (
        <div className="ask-reject">
          <label htmlFor="fb">Was soll ich stattdessen tun?</label>
          <textarea id="fb" autoFocus rows={2} value={feedback} onChange={(e) => setFeedback(e.target.value)} />
          <div className="btn-row">
            <button className="btn btn-primary" onClick={() => onDecide({ decision: 'deny', feedback: feedback.trim() || undefined })}>
              Ablehnen
            </button>
            <button className="btn btn-quiet" onClick={() => setRejecting(false)}>
              Zurück
            </button>
          </div>
        </div>
      ) : (
        <div className="btn-row">
          <button className="btn btn-primary" autoFocus onClick={() => onDecide({ decision: 'allow' })}>
            Erlauben
          </button>
          <button className="btn btn-quiet" onClick={() => onDecide({ decision: 'allow_session' })}>
            Für diese Sitzung erlauben
          </button>
          <button className="btn btn-quiet" onClick={() => setRejecting(true)}>
            Ablehnen …
          </button>
        </div>
      )}
    </section>
  );
}

export function QuestionPanel({ questions, onAnswer }: { questions: Question[]; onAnswer: (a: string[][]) => void }) {
  const [answers, setAnswers] = useState<string[][]>(() => questions.map(() => []));
  const [free, setFree] = useState<string[]>(() => questions.map(() => ''));
  const toggle = (qi: number, label: string, multi: boolean) =>
    setAnswers((prev) => prev.map((a, i) => (i !== qi ? a : multi ? (a.includes(label) ? a.filter((x) => x !== label) : [...a, label]) : [label])));
  const ready = questions.every((_, i) => answers[i]!.length > 0 || free[i]!.trim());
  const submit = () => onAnswer(questions.map((_, i) => (free[i]!.trim() ? [...answers[i]!, free[i]!.trim()] : answers[i]!)));
  return (
    <section className="ask" aria-label="Frage">
      {questions.map((q, qi) => (
        <div key={qi} className="q">
          <h2 className="ask-title">{q.question}</h2>
          <div className="opts" role={q.multiSelect ? 'group' : 'radiogroup'}>
            {q.options.map((o) => {
              const on = answers[qi]!.includes(o.label);
              return (
                <button key={o.label} className={`opt ${on ? 'on' : ''}`} role={q.multiSelect ? 'checkbox' : 'radio'} aria-checked={on} onClick={() => toggle(qi, o.label, !!q.multiSelect)}>
                  <span className="opt-mark">{on ? <CheckCircle weight="fill" size={20} /> : <Circle size={20} />}</span>
                  <span>
                    <strong>{o.label}</strong>
                    {o.description && <small>{o.description}</small>}
                  </span>
                </button>
              );
            })}
          </div>
          <input className="free" placeholder="Eigene Antwort …" value={free[qi]} onChange={(e) => setFree((f) => f.map((x, i) => (i === qi ? e.target.value : x)))} />
        </div>
      ))}
      <div className="btn-row">
        <button className="btn btn-primary" disabled={!ready} onClick={submit}>
          Weiter
        </button>
      </div>
    </section>
  );
}

export function TodoPanel({ todos }: { todos: TodoItem[] }) {
  const [open, setOpen] = useState(false);
  if (!todos.length) return null;
  const done = todos.filter((t) => t.status === 'completed').length;
  const active = todos.find((t) => t.status === 'in_progress');
  return (
    <section className="todos" aria-label="Aufgaben">
      <button className="todos-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <CaretDown size={14} weight="bold" /> : <CaretRight size={14} weight="bold" />}
        <span className="todos-active">{active ? (active.activeForm ?? active.content) : done === todos.length ? 'Alles erledigt' : 'Aufgaben'}</span>
        <span className="todos-count">
          {done} von {todos.length}
        </span>
      </button>
      {open && (
        <ul>
          {todos.map((t, i) => (
            <li key={i} className={t.status}>
              <span className="todo-mark">{t.status === 'completed' ? <Check size={11} weight="bold" /> : null}</span>
              <span>{t.status === 'in_progress' ? (t.activeForm ?? t.content) : t.content}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
