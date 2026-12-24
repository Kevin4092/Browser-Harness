import { MODE_LABELS, type PermissionMode } from '@bh/agent-core';
import type { ThinkingMode } from '@bh/agent-core';
import { app, THINKING_LABELS } from '../state/app';
import { QuotaMeter } from './features/QuotaMeter';
import { useApp } from './hooks';
import { MenuSelect } from './Menu';

export const MODE_DESCRIPTIONS: Record<PermissionMode, string> = {
  plan: 'Erst ansehen und planen, ändern erst nach deiner Freigabe',
  readonly: 'Darf lesen und suchen, aber nichts ändern',
  ask: 'Fragt vor jeder Änderung an deinen Dateien',
  auto: 'Ändert selbstständig, fragt nur vor dem Löschen',
};

const MODES: PermissionMode[] = ['plan', 'readonly', 'ask', 'auto'];

const THINKING_HINTS: Record<ThinkingMode, string> = {
  auto: 'Nur wenn du es verlangst, z. B. „denk gründlich nach“',
  on: 'Das Modell denkt vor jeder Antwort nach (langsamer, gründlicher)',
  off: 'Schnelle Antworten ohne Denkprozess',
};

export function StatusBar() {
  const mode = useApp((s) => s.session.mode);
  const modelId = useApp((s) => s.session.modelId);
  const models = useApp((s) => s.config?.models ?? []);
  const tokens = useApp((s) => s.session.contextTokens);
  const windowSize = useApp((s) => s.session.contextWindow);
  const live = useApp((s) => s.live);
  const index = useApp((s) => s.index);
  const thinking = useApp((s) => s.settings.thinking);
  // Während der Arbeit bricht der Stopp-Knopf der Eingabe ab; bei offener Rückfrage fehlt er
  const hasPrompt = useApp((s) => s.pending.length > 0);
  const pct = windowSize ? Math.min(100, Math.round((tokens / windowSize) * 100)) : 0;

  return (
    <div className="statusbar" role="group" aria-label="Status">
      <MenuSelect
        tour="modus"
        label="Modus"
        value={mode}
        options={MODES.map((m) => ({ value: m, label: MODE_LABELS[m], description: MODE_DESCRIPTIONS[m] }))}
        onChange={(m) => void app.setMode(m)}
      >
        <span className={`mode-dot is-${mode}`} aria-hidden />
        {MODE_LABELS[mode]}
      </MenuSelect>
      {models.length > 1 ? (
        <MenuSelect label="Modell" value={modelId} disabled={live.running} options={models.map((m) => ({ value: m.id, label: m.label }))} onChange={(id) => void app.setModel(id)} />
      ) : (
        <span className="status-item">{models[0]?.label ?? modelId}</span>
      )}
      <MenuSelect
        label="Denkmodus"
        value={thinking}
        options={(['auto', 'on', 'off'] as ThinkingMode[]).map((m) => ({ value: m, label: THINKING_LABELS[m], description: THINKING_HINTS[m] }))}
        onChange={(m) => void app.setThinking(m)}
      />
      <button
        type="button"
        className="status-item status-btn context"
        title={`Gesprächsspeicher: ${tokens.toLocaleString('de-DE')} von ${windowSize.toLocaleString('de-DE')} Token belegt. Klicken für Details und Zusammenfassen.`}
        onClick={() => app.openDialog({ type: 'overview', what: 'kontext' })}
      >
        <span className="context-bar" role="meter" aria-label="Kontextfüllung" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
          <span style={{ width: `${pct}%` }} className={pct > 80 ? 'is-full' : ''} />
        </span>
        Gespräch {pct} %
      </button>
      <QuotaMeter />
      {live.queuePos ? <span className="status-item">Warteschlange: Platz {live.queuePos}</span> : null}
      {index && !index.finished && (
        <span className="status-item index-progress">
          Suchindex {index.total ? `${index.done} / ${index.total}` : 'wird vorbereitet'}
          <span className="context-bar" aria-hidden>
            <span style={{ width: `${index.total ? Math.round((index.done / index.total) * 100) : 0}%` }} />
          </span>
        </span>
      )}
      <span className="status-spacer" />
      {((live.running && hasPrompt) || (index && !index.finished)) && (
        <button type="button" className="quiet-btn" onClick={() => app.abort()}>
          Abbrechen <kbd>Esc</kbd>
        </button>
      )}
    </div>
  );
}
