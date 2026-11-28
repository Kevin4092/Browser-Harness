/**
 * Tageskontingent: Eintrag in der Statusleiste (QuotaMeter) und Hinweis über der Eingabe bei 0 (QuotaBanner).
 * Zustand: AppState.quota; bei limit = 0 erscheint beides nicht.
 */
import { Gauge } from '@phosphor-icons/react';
import { quotaView } from '../../state/features/quota';
import { useApp } from '../hooks';

export function QuotaMeter() {
  const quota = useApp((s) => s.quota);
  const view = quotaView(quota);
  if (!view) return null;
  return (
    <span className={`status-item quota${view.low ? ' is-low' : ''}`} title={view.title}>
      <span className="context-bar" role="meter" aria-label="Tageskontingent" aria-valuemin={0} aria-valuemax={100} aria-valuenow={view.percent} aria-valuetext={view.label}>
        <span style={{ width: `${view.percent}%` }} />
      </span>
      {view.label}
    </span>
  );
}

export function QuotaBanner() {
  const exhausted = useApp((s) => quotaView(s.quota)?.exhausted ?? false);
  if (!exhausted) return null;
  return (
    <p className="quota-banner" role="status">
      <Gauge size={16} aria-hidden /> Das Tageskontingent ist aufgebraucht. Morgen geht es weiter.
    </p>
  );
}
