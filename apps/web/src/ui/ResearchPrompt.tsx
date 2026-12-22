import type { ResearchDepth, ResearchSourceKind } from '@bh/agent-core';
import { useEffect, useRef, useState } from 'react';
import type { PendingRequest } from '../state/app';

const SOURCE_LABELS: Record<ResearchSourceKind, string> = { web: 'Websuche', dateien: 'Dateien im Ordner', wissen: 'Wissen der Firma', browser: 'Offene Seiten im Browser' };
const DEPTH_LABELS: Record<ResearchDepth, string> = { kurz: 'Kurz', normal: 'Normal', gründlich: 'Gründlich' };

const lines = (s: string) => s.split('\n').map((l) => l.trim()).filter(Boolean);

/** Plan der Tiefen Recherche: ansehen, ändern, starten oder ablehnen */
export function ResearchPrompt({ request }: { request: Extract<PendingRequest, { type: 'research' }> }) {
  const { req, id } = request;
  const [subquestions, setSubquestions] = useState(req.plan.subquestions.join('\n'));
  const [queries, setQueries] = useState(req.plan.queries.join('\n'));
  const [internal, setInternal] = useState(req.plan.internalQueries.join('\n'));
  const [sources, setSources] = useState<ResearchSourceKind[]>(req.plan.sources);
  const [depth, setDepth] = useState<ResearchDepth>(req.plan.depth);
  const [output, setOutput] = useState(req.plan.output);
  const [revising, setRevising] = useState(false);
  const [feedback, setFeedback] = useState('');
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    first.current?.focus({ preventScroll: true });
  }, []);

  const web = sources.includes('web');
  const inner = sources.some((s) => s !== 'web');
  const ready = sources.length > 0 && lines(subquestions).length > 0;
  const start = () =>
    request.resolve({ approved: true, plan: { subquestions: lines(subquestions), queries: web ? lines(queries) : [], internalQueries: inner ? lines(internal) : [], sources, depth, output: output.trim() } });
  const rows = (s: string) => Math.min(8, Math.max(3, s.split('\n').length + 1));

  return (
    <form
      className="prompt-inner research-plan"
      onSubmit={(e) => {
        e.preventDefault();
        if (revising) request.resolve({ approved: false, feedback: feedback.trim() || undefined });
        else if (ready) start();
      }}
    >
      <h2 className="prompt-title">So würde ich recherchieren</h2>
      <p className="prompt-sub">{req.question}</p>
      {req.resume && <p className="quiet small">Fortsetzung: {req.resume.read} Quellen sind schon ausgewertet, {req.resume.calls} Modellaufrufe verbraucht.</p>}

      <label htmlFor={`${id}-sub`}>Teilfragen (eine je Zeile)</label>
      <textarea id={`${id}-sub`} rows={rows(subquestions)} value={subquestions} onChange={(e) => setSubquestions(e.target.value)} />

      {web && (
        <>
          <label htmlFor={`${id}-web`}>Diese Suchanfragen gehen ins Web (eine je Zeile)</label>
          <textarea id={`${id}-web`} rows={rows(queries)} value={queries} onChange={(e) => setQueries(e.target.value)} />
          <p className="quiet small">Weitere Suchanfragen entstehen unterwegs nur aus der Frage, diesem Plan und dem, was im Web stand, nie aus Dateien oder Wissen.</p>
        </>
      )}
      {inner && (
        <>
          <label htmlFor={`${id}-int`}>Begriffe für die interne Suche (eine je Zeile)</label>
          <textarea id={`${id}-int`} rows={rows(internal)} value={internal} onChange={(e) => setInternal(e.target.value)} />
        </>
      )}

      <fieldset className="research-sources">
        <legend>Quellen</legend>
        {req.available.map((s) => (
          <label key={s}>
            <input type="checkbox" checked={sources.includes(s)} onChange={(e) => setSources(e.target.checked ? [...sources, s] : sources.filter((x) => x !== s))} />
            {SOURCE_LABELS[s]}
          </label>
        ))}
      </fieldset>

      <div className="research-row">
        <label htmlFor={`${id}-depth`}>Gründlichkeit</label>
        <select id={`${id}-depth`} value={depth} onChange={(e) => setDepth(e.target.value as ResearchDepth)}>
          {(Object.keys(DEPTH_LABELS) as ResearchDepth[]).map((d) => (
            <option key={d} value={d}>
              {DEPTH_LABELS[d]} (höchstens {req.maxCalls[d]} Modellaufrufe)
            </option>
          ))}
        </select>
        <label htmlFor={`${id}-out`}>Bericht speichern als</label>
        <input id={`${id}-out`} type="text" value={output} placeholder="nur im Chat" onChange={(e) => setOutput(e.target.value)} />
      </div>

      {!revising ? (
        <div className="prompt-actions">
          <button ref={first} type="submit" className="btn btn-primary" disabled={!ready}>
            Recherche starten
          </button>
          <button type="button" className="btn btn-quiet" onClick={() => setRevising(true)}>
            Ablehnen …
          </button>
        </div>
      ) : (
        <div className="prompt-deny">
          <label htmlFor={`${id}-deny`}>Was soll anders sein? (leer = gar nicht recherchieren)</label>
          <textarea id={`${id}-deny`} autoFocus rows={2} value={feedback} onChange={(e) => setFeedback(e.target.value)} />
          <div className="prompt-actions">
            <button type="submit" className="btn btn-primary">
              Ablehnen
            </button>
            <button type="button" className="btn btn-quiet" onClick={() => setRevising(false)}>
              Zurück
            </button>
          </div>
        </div>
      )}
    </form>
  );
}
