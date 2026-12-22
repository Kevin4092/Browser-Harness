import type { JobView } from '@bh/agent-core';
import { app } from '../state/app';

/** Stand einer laufenden Recherche: Phase, Runde, Quellen, aktuelle Teilfrage und die beiden Knöpfe */
export function ResearchProgress({ job }: { job: JobView }) {
  const p = job.progress;
  const running = job.status === 'running';
  return (
    <div className="research-progress" role="group" aria-label={job.title}>
      {p && (
        <>
          <p className="small" aria-live="polite">
            {running ? p.phase : 'Stand'}
            {p.round ? ` · Runde ${p.round} von höchstens ${p.rounds}` : ''} · {p.sources} {p.sources === 1 ? 'Quelle' : 'Quellen'} · {p.calls} von {p.maxCalls} Modellaufrufen
          </p>
          <progress max={p.maxCalls} value={p.calls} aria-label="Verbrauchte Modellaufrufe" />
          {running && p.current && <p className="quiet small">Gerade offen: {p.current}</p>}
        </>
      )}
      {running && (
        <div className="research-buttons">
          <button type="button" className="btn" disabled={job.finishing} onClick={() => app.finishJob(job.id)}>
            {job.finishing ? 'Schließt ab …' : 'Jetzt abschließen'}
          </button>
          <button type="button" className="btn btn-quiet" onClick={() => app.stopJob(job.id)}>
            Abbrechen
          </button>
        </div>
      )}
    </div>
  );
}
