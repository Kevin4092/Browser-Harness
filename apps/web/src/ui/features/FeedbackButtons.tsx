/**
 * Daumen hoch/runter an einer Antwort, Gründe und freiwilliges Einreichen.
 * Nur an der letzten Antwort eines Zugs. Daumen hoch zählt sofort; Daumen runter öffnet ein kleines Feld mit Gründen.
 * Frage und Antwort gehen nur mit Häkchen hinaus (Vorgabe aus), und das Häkchen klappt die Vorschau des Gesendeten auf.
 * Häkchen und „Als gutes Beispiel einreichen“ gibt es nur, wenn das Gateway Fälle annimmt (features.feedbackCases).
 */
import type { FeedbackReason } from '@bh/model-client';
import { ThumbsDown, ThumbsUp } from '@phosphor-icons/react';
import { useEffect, useId, useMemo, useState } from 'react';
import { app } from '../../state/app';
import type { ConvItem } from '../../state/conversation';
import {
  buildFeedbackBody,
  feedbackCaseFor,
  feedbackStorageKey,
  readRating,
  REASONS,
  reasonLabel,
  sendFeedback,
  writeRating,
  type FeedbackCaseData,
  type StoredRating,
} from '../../state/features/feedback';
import { useApp } from '../hooks';

type AssistantItem = Extract<ConvItem, { kind: 'assistant' }>;

/** Nimmt das Gateway eingereichte Fälle an? (feedback.casesEnabled, Vorgabe aus) */
const casesEnabled = (s: { config?: { features?: unknown } | null }) => !!(s.config?.features as { feedbackCases?: boolean } | undefined)?.feedbackCases;

export function FeedbackButtons({ item }: { item: AssistantItem }) {
  const session = useApp((s) => s.session);
  const casesOn = useApp(casesEnabled);
  const key = feedbackStorageKey(session.id, item);
  const [stored, setStored] = useState<StoredRating | null>(() => readRating(key));
  const [panel, setPanel] = useState<null | 'up' | 'down'>(null);
  const [thanks, setThanks] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setStored(readRating(key));
    setPanel(null);
    setThanks(false);
  }, [key]);

  if (!item.lastOfTurn || item.streaming || item.turn === undefined) return null;

  const remember = (v: StoredRating) => {
    writeRating(key, v);
    setStored(v);
  };

  const send = async (rating: 'up' | 'down', opts: { reason?: FeedbackReason | null; caseData?: FeedbackCaseData | null; followUp?: boolean } = {}) => {
    setBusy(true);
    try {
      const body = buildFeedbackBody({ rating, reason: opts.reason, model: session.modelId, withCase: !!opts.caseData, caseData: opts.caseData, followUp: opts.followUp });
      const { caseStored } = await sendFeedback(app.gateway, body);
      if (body.case && !caseStored) app.toast('Deine Wertung ist gezählt. Den Fall hat der Server nicht gespeichert, heute ist die Grenze erreicht.', 'info');
      remember({ rating, submitted: true, ...(caseStored || stored?.caseSent ? { caseSent: true } : {}) });
      setPanel(null);
      setThanks(true);
      return true;
    } catch (e) {
      app.toast(`Die Rückmeldung wurde nicht gesendet: ${(e as Error).message}`, 'error');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const done = !!stored?.submitted;
  const canSubmitCase = casesOn && !!feedbackCaseFor(session, item);
  const up = stored?.rating === 'up';
  const down = stored?.rating === 'down';
  const doneTitle = 'Deine Rückmeldung ist gesendet.';

  return (
    <>
      <span className="feedback" role="group" aria-label="Rückmeldung zur Antwort">
        <button
          type="button"
          className={`quiet-btn feedback-btn${done && up ? ' is-on' : ''}`}
          aria-pressed={done && up}
          aria-label="Gute Antwort"
          title={done ? doneTitle : 'Gute Antwort'}
          disabled={busy || done}
          onClick={() => void send('up')}
        >
          <ThumbsUp size={14} aria-hidden />
        </button>
        <button
          type="button"
          className={`quiet-btn feedback-btn${(done && down) || panel === 'down' ? ' is-on' : ''}`}
          aria-pressed={(done && down) || panel === 'down'}
          aria-expanded={done ? undefined : panel === 'down'}
          aria-label="Schlechte Antwort"
          title={done ? doneTitle : 'Schlechte Antwort'}
          disabled={busy || done}
          onClick={() => setPanel(panel === 'down' ? null : 'down')}
        >
          <ThumbsDown size={14} aria-hidden />
        </button>
        {thanks && <span className="feedback-thanks" role="status">Danke.</span>}
        {done && up && !stored?.caseSent && canSubmitCase && panel !== 'up' && (
          <button type="button" className="feedback-link" onClick={() => setPanel('up')}>
            Als gutes Beispiel einreichen
          </button>
        )}
      </span>
      {panel && (
        <FeedbackPanel
          kind={panel}
          item={item}
          casesOn={casesOn}
          busy={busy}
          onCancel={() => setPanel(null)}
          onSend={(reason, caseData) => (panel === 'up' ? send('up', { caseData, followUp: true }) : send('down', { reason, caseData }))}
        />
      )}
    </>
  );
}

function FeedbackPanel({
  kind,
  item,
  casesOn,
  busy,
  onCancel,
  onSend,
}: {
  kind: 'up' | 'down';
  item: AssistantItem;
  casesOn: boolean;
  busy: boolean;
  onCancel(): void;
  onSend(reason: FeedbackReason | null, caseData: FeedbackCaseData | null): Promise<boolean>;
}) {
  const session = useApp((s) => s.session);
  const [reason, setReason] = useState<FeedbackReason | null>(null);
  const [withCase, setWithCase] = useState(false);
  const caseData = useMemo(() => (casesOn ? feedbackCaseFor(session, item) : null), [casesOn, session, item]);
  const id = useId();
  const canSend = !busy && (kind === 'down' || (withCase && !!caseData));

  return (
    <div
      className="feedback-panel"
      role="group"
      aria-labelledby={`${id}-h`}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onCancel();
        }
      }}
    >
      <p id={`${id}-h`} className="feedback-head">
        {kind === 'down' ? 'Was hat nicht gepasst?' : 'Als gutes Beispiel einreichen'}
      </p>
      {kind === 'down' && (
        <div className="feedback-reasons" role="radiogroup" aria-label="Grund">
          {REASONS.map((r) => (
            <button key={r.id} type="button" role="radio" aria-checked={reason === r.id} className={`feedback-reason${reason === r.id ? ' is-on' : ''}`} onClick={() => setReason(reason === r.id ? null : r.id)}>
              {r.label}
            </button>
          ))}
        </div>
      )}
      {caseData && (
        <label className="feedback-consent">
          <input type="checkbox" checked={withCase} onChange={(e) => setWithCase(e.target.checked)} />
          <span>Frage und Antwort mitsenden, damit das Team den Fall nachstellen kann. Ohne deinen Namen.</span>
        </label>
      )}
      {withCase && caseData && <FeedbackPreview kind={kind} reason={reason} model={session.modelId} data={caseData} />}
      <div className="feedback-actions">
        <button type="button" className="btn btn-primary" disabled={!canSend} onClick={() => void onSend(kind === 'down' ? reason : null, withCase ? caseData : null)}>
          Senden
        </button>
        <button type="button" className="btn btn-quiet" onClick={onCancel}>
          Abbrechen
        </button>
      </div>
    </div>
  );
}

function FeedbackPreview({ kind, reason, model, data }: { kind: 'up' | 'down'; reason: FeedbackReason | null; model: string; data: FeedbackCaseData }) {
  return (
    <div className="feedback-preview" aria-label="Vorschau dessen, was gesendet wird">
      <p className="feedback-preview-note">Das wird gesendet. Prüf, ob Namen oder Vertrauliches darin stehen.</p>
      <dl>
        <dt>Wertung</dt>
        <dd>
          {kind === 'up' ? 'Gute Antwort' : `Schlechte Antwort, ${reasonLabel(reason)}`} · Modell {model}
        </dd>
        <dt>Frage</dt>
        <dd>
          <pre>{data.question}</pre>
        </dd>
        <dt>Antwort</dt>
        <dd>
          <pre>{data.answer}</pre>
        </dd>
        <dt>Werkzeuge</dt>
        <dd>{data.tools.length ? data.tools.join(', ') : 'keine'}</dd>
      </dl>
      <p className="feedback-preview-note">
        Nicht gesendet werden dein Name, deine Abteilung, die Sitzung, deine Dateien und Werkzeugeingaben. Zitiert die Antwort aus einer Datei, geht dieses Zitat mit, so wie oben zu sehen.
      </p>
    </div>
  );
}
