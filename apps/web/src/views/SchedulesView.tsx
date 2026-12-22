import { MODE_LABELS, type PermissionMode } from '@bh/agent-core';
import { Clock, PencilSimple, Play, Plus } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import { formatWhen, type Repeat, repeatLabel, type ScheduledTask, WEEKDAYS } from '../agent/stores/schedules';
import { app, type ScheduleDraft } from '../state/app';
import { ActionMenu } from '../ui/ActionMenu';
import { useApp } from '../ui/hooks';

const MODES: PermissionMode[] = ['ask', 'readonly', 'auto'];

export function SchedulesView() {
  const schedules = useApp((s) => s.schedules);
  const issues = useApp((s) => s.scheduleIssues);
  const notifications = useApp((s) => s.settings.notifications);
  const folders = useApp((s) => s.folders);
  const [draft, setDraft] = useState<ScheduleDraft | null>(null);
  const [needsGrant, setNeedsGrant] = useState<Record<string, boolean>>({});

  // Ordner, die nach dem Öffnen des Tabs noch eine Freigabe brauchen
  useEffect(() => {
    let alive = true;
    void Promise.all(schedules.map(async (t) => [t.id, await app.scheduleFolderNeedsGrant(t)] as const)).then((r) => alive && setNeedsGrant(Object.fromEntries(r)));
    return () => {
      alive = false;
    };
  }, [schedules, folders, issues]);

  if (draft) return <ScheduleEditor draft={draft} onDone={() => setDraft(null)} />;

  const first = folders.find((f) => f.kind === 'native' || f.kind === 'demo');
  const empty: ScheduleDraft = {
    name: '',
    prompt: '',
    repeat: { kind: 'weekly', day: 1 },
    time: '09:00',
    folder: first ? { id: first.id, name: first.name, kind: first.kind as 'native' | 'demo' } : null,
    mode: 'ask',
    catchUp: true,
    enabled: true,
  };

  return (
    <main className="page assistants" aria-labelledby="geplant-h">
      <h1 id="geplant-h" className="page-title">
        Geplant
      </h1>
      <p className="quiet prose">
        Aufgaben, die regelmäßig von selbst starten. Das klappt nur, solange dieser Tab offen und der Rechner wach ist. Verpasste Termine hole ich beim nächsten Öffnen nach.
        {!notifications && (
          <>
            {' '}
            <button type="button" className="link" onClick={() => void app.enableNotifications(true)}>
              Benachrichtigen, wenn eine Aufgabe fertig ist
            </button>
          </>
        )}
      </p>
      <div className="kb-actions">
        <button type="button" className="btn btn-primary" onClick={() => setDraft(empty)}>
          <Plus size={16} aria-hidden /> Aufgabe planen
        </button>
      </div>
      {!schedules.length && <p className="quiet">Noch nichts geplant. Zum Beispiel: jeden Montag um 9 Uhr den Wochenbericht aus den Protokollen der letzten Woche.</p>}
      {!!schedules.length && (
        <ul className="assistant-cards schedule-list">
          {schedules.map((t) => (
            <ScheduleCard key={t.id} t={t} issue={issues[t.id] ?? (needsGrant[t.id] ? 'Ordner braucht deine Freigabe' : undefined)} onEdit={() => setDraft({ ...t })} />
          ))}
        </ul>
      )}
    </main>
  );
}

function ScheduleCard({ t, issue, onEdit }: { t: ScheduledTask; issue?: string; onEdit(): void }) {
  const last = t.lastRun;
  return (
    <li className={`assistant-card schedule-card${t.enabled ? '' : ' is-paused'}`}>
      <span className="assistant-icon">
        <Clock size={22} aria-hidden />
      </span>
      <span className="assistant-body">
        <strong>{t.name}</strong>
        <span className="quiet small">
          {repeatLabel(t.repeat, t.time)}
          {t.folder ? ` · ${t.folder.name}` : ''} · {MODE_LABELS[t.mode]}
        </span>
        <span className="quiet small">
          {t.enabled ? `Nächster Lauf: ${formatWhen(t.nextRun)}` : 'Pausiert'}
          {last && (
            <>
              {' · Zuletzt: '}
              {last.sessionId ? (
                <button type="button" className="link" onClick={() => void app.loadSession(last.sessionId!)}>
                  {formatWhen(last.at)}
                </button>
              ) : (
                formatWhen(last.at)
              )}
              {last.caughtUp ? ' (nachgeholt)' : last.skipped ? ' (verpasst)' : ''}
            </>
          )}
        </span>
        {issue && (
          <span className="schedule-issue small">
            <span>{issue}.</span>
            {t.folder?.kind === 'native' && (
              <button type="button" className="link" onClick={() => void app.grantScheduleFolder(t.id)}>
                Freigeben
              </button>
            )}
          </span>
        )}
      </span>
      <span className="assistant-actions">
        <button type="button" className="quiet-btn" onClick={() => app.runScheduleNow(t.id)}>
          <Play size={14} aria-hidden /> Jetzt ausführen
        </button>
        <button type="button" className="quiet-btn" onClick={onEdit}>
          <PencilSimple size={14} aria-hidden /> Bearbeiten
        </button>
        <ActionMenu
          label={`Weitere Aktionen für „${t.name}“`}
          items={[
            { label: t.enabled ? 'Pausieren' : 'Fortsetzen', onSelect: () => void app.setScheduleEnabled(t.id, !t.enabled) },
            {
              label: 'Löschen',
              danger: true,
              onSelect: () => {
                if (confirm(`„${t.name}“ löschen?`)) void app.deleteSchedule(t.id);
              },
            },
          ]}
        />
      </span>
    </li>
  );
}

type RepeatKind = Repeat['kind'];
const REPEAT_LABELS: Record<RepeatKind, string> = { daily: 'Täglich', weekdays: 'Montag bis Freitag', weekly: 'Wöchentlich', monthly: 'Monatlich' };

function ScheduleEditor({ draft: initial, onDone }: { draft: ScheduleDraft; onDone(): void }) {
  const [d, setD] = useState<ScheduleDraft>(initial);
  const [busy, setBusy] = useState(false);
  const mounted = useApp((s) => s.folders);
  const recent = useApp((s) => s.recent);

  // Ordner zur Auswahl: eingebundene (ohne hochgeladene) und zuletzt genutzte
  const options = new Map<string, NonNullable<ScheduleDraft['folder']>>();
  if (d.folder) options.set(d.folder.id, d.folder);
  for (const f of mounted) if (f.kind === 'native' || f.kind === 'demo') options.set(f.id, { id: f.id, name: f.name, kind: f.kind });
  for (const r of recent) options.set(r.id, { id: r.id, name: r.name, kind: 'native' });

  const setRepeat = (kind: RepeatKind) => {
    const r: Repeat = kind === 'weekly' ? { kind, day: 1 } : kind === 'monthly' ? { kind, day: 1 } : { kind };
    setD({ ...d, repeat: r });
  };

  const save = async () => {
    setBusy(true);
    try {
      await app.saveSchedule({ ...d, name: d.name.trim(), prompt: d.prompt.trim() });
      onDone();
    } catch (e) {
      app.toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="page assistants" aria-labelledby="planen-h">
      <h1 id="planen-h" className="page-title">
        {initial.id ? 'Aufgabe bearbeiten' : 'Aufgabe planen'}
      </h1>
      <div className="form assistant-form">
        <label className="field">
          <span>Name</span>
          <input value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} placeholder="z. B. Wochenbericht" />
        </label>
        <label className="field">
          <span>Auftrag</span>
          <textarea rows={6} value={d.prompt} onChange={(e) => setD({ ...d, prompt: e.target.value })} placeholder="Fasse die Protokolle der letzten Woche zusammen und lege den Bericht als Word-Datei unter Berichte ab." />
        </label>
        <div className="schedule-when">
          <label className="field">
            <span>Wiederholung</span>
            <select value={d.repeat.kind} onChange={(e) => setRepeat(e.target.value as RepeatKind)}>
              {(Object.keys(REPEAT_LABELS) as RepeatKind[]).map((k) => (
                <option key={k} value={k}>
                  {REPEAT_LABELS[k]}
                </option>
              ))}
            </select>
          </label>
          {d.repeat.kind === 'weekly' && (
            <label className="field">
              <span>Tag</span>
              <select value={d.repeat.day} onChange={(e) => setD({ ...d, repeat: { kind: 'weekly', day: Number(e.target.value) } })}>
                {[1, 2, 3, 4, 5, 6, 0].map((i) => (
                  <option key={i} value={i}>
                    {WEEKDAYS[i]}
                  </option>
                ))}
              </select>
            </label>
          )}
          {d.repeat.kind === 'monthly' && (
            <label className="field">
              <span>Tag im Monat</span>
              <select value={d.repeat.day} onChange={(e) => setD({ ...d, repeat: { kind: 'monthly', day: Number(e.target.value) } })}>
                {Array.from({ length: 31 }, (_, i) => i + 1).map((n) => (
                  <option key={n} value={n}>
                    {n}.
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="field">
            <span>Uhrzeit</span>
            <input type="time" value={d.time} onChange={(e) => setD({ ...d, time: e.target.value || '09:00' })} />
          </label>
        </div>
        <label className="field">
          <span>Ordner</span>
          <select value={d.folder?.id ?? ''} onChange={(e) => setD({ ...d, folder: options.get(e.target.value) ?? null })}>
            <option value="">Ohne Ordner</option>
            {[...options.values()].map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Arbeitsweise</span>
          <select value={d.mode} onChange={(e) => setD({ ...d, mode: e.target.value as PermissionMode })}>
            {MODES.map((m) => (
              <option key={m} value={m}>
                {MODE_LABELS[m]}
              </option>
            ))}
          </select>
          {d.mode === 'ask' && <span className="quiet small">Bei einer Rückfrage wartet die Aufgabe, bis du antwortest.</span>}
        </label>
        <label className="toggle">
          <input type="checkbox" checked={d.catchUp} onChange={(e) => setD({ ...d, catchUp: e.target.checked })} />
          <span>Verpasste Termine nachholen</span>
        </label>
      </div>
      <div className="kb-actions">
        <button type="button" className="btn btn-primary" disabled={busy || !d.name.trim() || !d.prompt.trim()} onClick={() => void save()}>
          {busy ? 'Wird gespeichert …' : 'Speichern'}
        </button>
        <button type="button" className="btn btn-quiet" onClick={onDone}>
          Abbrechen
        </button>
      </div>
    </main>
  );
}
