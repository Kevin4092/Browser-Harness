import type { FeedbackCase, FeedbackCaseStatus, FeedbackSummary, PolicyRule } from '@bh/model-client';
import { DownloadSimple, Plus, Trash } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import type { Announcement } from '@bh/model-client';
import { app } from '../state/app';
import { useApp } from '../ui/hooks';
import { formatTokens } from '../state/tool-describe';
import { useAsync } from '../ui/hooks';
import { evalDraft, reasonLabel } from '../state/features/feedback';
import { adminStatsToCsv, triggerTextDownload } from '../state/features/markdown-copy';
import { adminApi } from './admin-api';
import { OfficeTemplates } from './OfficeTemplates';
import { ServicesAdmin } from './ServicesAdmin';

interface AdminStats {
  range: { from: string; to: string };
  hinweis?: string;
  minGroupSize?: number;
  totals: { requests: number; promptTokens: number; completionTokens: number; activeUsers: number };
  byDay: { day: string; requests: number; promptTokens: number; completionTokens: number; activeUsers: number }[];
  byDepartment: { department: string; requests: number; tokens: number; activeUsers: number }[];
  byModel: { model: string; requests: number; promptTokens: number; completionTokens: number }[];
  byTool: { tool: string; count: number; errors: number; avgMs: number }[];
}

interface AdminConfig {
  instructions: { company?: string; departments: Record<string, string> };
  policies: PolicyRule[];
}

const fmtDay = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString('de-DE', { day: 'numeric', month: 'short' });
const n = (x: number) => x.toLocaleString('de-DE');

const TABS = [
  ['dienste', 'Modelle und Dienste'],
  ['nutzung', 'Nutzung'],
  ['vorgaben', 'Vorgaben'],
] as const;

export function AdminView() {
  const [tab, setTab] = useState<(typeof TABS)[number][0]>('dienste');
  return (
    <main className="page admin" aria-labelledby="verwaltung-h">
      <h1 id="verwaltung-h" className="page-title">
        Verwaltung
      </h1>
      <div className="tabs admin-tabs">
        {TABS.map(([id, label]) => (
          <button key={id} type="button" className={`tab${tab === id ? ' is-active' : ''}`} aria-pressed={tab === id} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>
      {/* Alle bleiben eingehängt, damit beim Umschalten keine Eingaben verloren gehen */}
      <div hidden={tab !== 'dienste'}>
        <ServicesAdmin />
      </div>
      <div hidden={tab !== 'nutzung'}>
        <UsageSection />
        <FeedbackSection />
      </div>
      <div hidden={tab !== 'vorgaben'}>
        <AnnouncementEditor />
        <ConfigEditor />
        <OfficeTemplates />
      </div>
    </main>
  );
}

const RANGE_OPTIONS = [7, 30, 90] as const;

function rangeQuery(days: number): string {
  const to = new Date();
  const from = new Date(to.getTime() - (days - 1) * 86_400_000);
  const fmt = (d: Date) => d.toISOString().slice(0, 10);
  return `?from=${fmt(from)}&to=${fmt(to)}`;
}

function UsageSection() {
  const [days, setDays] = useState<(typeof RANGE_OPTIONS)[number]>(30);
  const stats = useAsync(() => adminApi<AdminStats>('GET', `/api/admin/stats${rangeQuery(days)}`), [days]);
  return (
    <section className="settings-section" aria-labelledby="nutzung-h">
      <div className="usage-head">
        <h2 id="nutzung-h" className="section-title">
          Nutzung
        </h2>
        <div className="usage-controls">
          <div className="segmented" role="radiogroup" aria-label="Zeitraum">
            {RANGE_OPTIONS.map((d) => (
              <button key={d} type="button" role="radio" aria-checked={days === d} className={days === d ? 'is-on' : ''} onClick={() => setDays(d)}>
                {d} Tage
              </button>
            ))}
          </div>
          {stats.data && (
            <button
              type="button"
              className="btn"
              onClick={() => triggerTextDownload(`nutzung-${stats.data!.range.from}-bis-${stats.data!.range.to}.csv`, adminStatsToCsv(stats.data!))}
            >
              <DownloadSimple size={15} aria-hidden /> Als CSV
            </button>
          )}
        </div>
      </div>
      {stats.loading && <p className="quiet">Wird geladen …</p>}
      {stats.error && <p className="error-text">{stats.error}</p>}
      {stats.data && <Stats s={stats.data} />}
    </section>
  );
}

function Bars({ items, unit }: { items: { label: string; value: number; note?: string }[]; unit: (v: number) => string }) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return (
    <ul className="hbars">
      {items.map((i) => (
        <li key={i.label}>
          <span className="hbar-label">{i.label}</span>
          <span className="hbar-track" aria-hidden>
            <span style={{ width: `${(i.value / max) * 100}%` }} />
          </span>
          <span className="hbar-value">
            {unit(i.value)}
            {i.note ? <span className="quiet"> · {i.note}</span> : null}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Alle Tage des Zeitraums, auch ohne Nutzung (sonst füllt ein einzelner Tag die ganze Breite) */
export function fillDays(from: string, to: string, byDay: AdminStats['byDay']): AdminStats['byDay'] {
  const map = new Map(byDay.map((d) => [d.day, d]));
  const out: AdminStats['byDay'] = [];
  const end = new Date(`${to}T12:00:00Z`).getTime();
  for (let t = new Date(`${from}T12:00:00Z`).getTime(), i = 0; t <= end && i < 400; t += 86_400_000, i++) {
    const day = new Date(t).toISOString().slice(0, 10);
    out.push(map.get(day) ?? { day, requests: 0, promptTokens: 0, completionTokens: 0, activeUsers: 0 });
  }
  return out.length ? out : byDay;
}

function Stats({ s: raw }: { s: AdminStats }) {
  const s = { ...raw, byDay: raw.byDay.length ? fillDays(raw.range.from, raw.range.to, raw.byDay) : [] };
  const t = s.totals;
  const maxDay = Math.max(1, ...s.byDay.map((d) => d.requests));
  return (
    <>
      <p className="quiet small">
        {fmtDay(s.range.from)} bis {fmtDay(s.range.to)} · {s.hinweis ?? 'Aggregierte Metadaten, keine Inhalte, keine Auswertung je Person.'}
      </p>
      <dl className="figures">
        <div>
          <dt>Anfragen ans Modell</dt>
          <dd>{n(t.requests)}</dd>
        </div>
        <div>
          <dt>Token</dt>
          <dd>{formatTokens(t.promptTokens + t.completionTokens)}</dd>
        </div>
        <div>
          <dt>Aktive Nutzer</dt>
          <dd>{n(t.activeUsers)}</dd>
        </div>
      </dl>

      {s.byDay.length > 0 && (
        <>
          <h3 className="sub-title">Anfragen pro Tag</h3>
          <div className="vbars" role="img" aria-label={`Anfragen pro Tag, höchstens ${n(maxDay)}`}>
            {s.byDay.map((d) => (
              <span key={d.day} className="vbar" title={`${fmtDay(d.day)}: ${n(d.requests)} Anfragen, ${n(d.activeUsers)} aktive Nutzer`}>
                <span style={{ height: `${(d.requests / maxDay) * 100}%` }} />
              </span>
            ))}
          </div>
          <p className="vbars-axis quiet small">
            <span>{fmtDay(s.byDay[0]!.day)}</span>
            <span>{fmtDay(s.byDay[s.byDay.length - 1]!.day)}</span>
          </p>
        </>
      )}

      {s.byDepartment.length > 0 && (
        <>
          <h3 className="sub-title">Abteilungen</h3>
          <p className="quiet small">Gruppen unter {s.minGroupSize ?? 5} Personen sind zusammengefasst.</p>
          <Bars items={s.byDepartment.map((d) => ({ label: d.department, value: d.tokens, note: `${n(d.activeUsers)} aktiv` }))} unit={(v) => `${formatTokens(v)} Token`} />
        </>
      )}

      {s.byModel.length > 0 && (
        <>
          <h3 className="sub-title">Modelle</h3>
          <Bars items={s.byModel.map((m) => ({ label: m.model, value: m.requests }))} unit={(v) => `${n(v)} Anfragen`} />
        </>
      )}

      {s.byTool.length > 0 && (
        <>
          <h3 className="sub-title">Werkzeuge</h3>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Werkzeug</th>
                <th scope="col">Aufrufe</th>
                <th scope="col">Fehler</th>
                <th scope="col">Dauer im Schnitt</th>
              </tr>
            </thead>
            <tbody>
              {s.byTool.map((x) => (
                <tr key={x.tool}>
                  <td>{x.tool}</td>
                  <td>{n(x.count)}</td>
                  <td>
                    {n(x.errors)}
                    {x.count ? <span className="quiet"> ({Math.round((x.errors / x.count) * 100)} %)</span> : null}
                  </td>
                  <td>{(x.avgMs / 1000).toFixed(1).replace('.', ',')} s</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {!s.byDay.length && <p className="quiet">Im Zeitraum gab es noch keine Nutzung.</p>}
    </>
  );
}

const CASE_STATUS: Record<FeedbackCaseStatus, string> = { neu: 'Neu', uebernommen: 'Übernommen', verworfen: 'Verworfen' };

/** Anteil hoch/runter je Modell (aus den Tagessummen) */
export function feedbackByModel(rows: FeedbackSummary['rows']): { model: string; up: number; down: number }[] {
  const map = new Map<string, { model: string; up: number; down: number }>();
  for (const r of rows) {
    const m = map.get(r.model) ?? { model: r.model, up: 0, down: 0 };
    m[r.rating] += r.count;
    map.set(r.model, m);
  }
  return [...map.values()].sort((a, b) => b.up + b.down - (a.up + a.down));
}

function downloadJson(name: string, data: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2) + '\n'], { type: 'application/json;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function FeedbackSection() {
  const summary = useAsync(() => app.gateway.feedbackSummary(30), []);
  const cases = useAsync(() => app.gateway.feedbackCases(), []);
  const [list, setList] = useState<FeedbackCase[]>([]);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (cases.data) setList(cases.data.cases);
  }, [cases.data]);

  const setStatus = async (c: FeedbackCase, status: FeedbackCaseStatus) => {
    setError(undefined);
    try {
      await app.gateway.updateFeedbackCase(c.id, status);
      setList((l) => l.map((x) => (x.id === c.id ? { ...x, status } : x)));
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const remove = async (c: FeedbackCase) => {
    if (!confirm('Diesen Fall endgültig löschen? Das lässt sich nicht rückgängig machen.')) return;
    setError(undefined);
    try {
      await app.gateway.deleteFeedbackCase(c.id);
      setList((l) => l.filter((x) => x.id !== c.id));
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const s = summary.data;
  const byModel = s ? feedbackByModel(s.rows) : [];
  const reasons = new Map<string, number>();
  for (const r of s?.rows ?? []) if (r.rating === 'down') reasons.set(reasonLabel(r.reason), (reasons.get(reasonLabel(r.reason)) ?? 0) + r.count);

  return (
    <section className="settings-section" aria-labelledby="rueckmeldungen-h">
      <h2 id="rueckmeldungen-h" className="section-title">
        Rückmeldungen
      </h2>
      {summary.loading && <p className="quiet">Wird geladen …</p>}
      {summary.error && <p className="error-text">{summary.error}</p>}
      {s && (
        <>
          <p className="quiet small">Letzte {s.days} Tage · Nur Summen, ohne Personenbezug.</p>
          {byModel.length ? (
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Modell</th>
                  <th scope="col">Hoch</th>
                  <th scope="col">Runter</th>
                  <th scope="col">Anteil hoch</th>
                </tr>
              </thead>
              <tbody>
                {byModel.map((m) => (
                  <tr key={m.model}>
                    <td>{m.model}</td>
                    <td>{n(m.up)}</td>
                    <td>{n(m.down)}</td>
                    <td className="feedback-share">{Math.round((m.up / Math.max(1, m.up + m.down)) * 100)} %</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="quiet">Im Zeitraum gab es noch keine Rückmeldungen.</p>
          )}
          {reasons.size > 0 && (
            <>
              <h3 className="sub-title">Gründe bei Daumen runter</h3>
              <Bars items={[...reasons].sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ label, value }))} unit={n} />
            </>
          )}
        </>
      )}

      <h3 className="sub-title">Kandidaten für Evals</h3>
      <p className="quiet small">Freiwillig eingereichte Fälle, ohne Namen. Sie verfallen automatisch. Prüf vor dem Übernehmen, ob Namen oder Vertrauliches im Text stehen.</p>
      {cases.loading && <p className="quiet">Wird geladen …</p>}
      {cases.error && <p className="error-text">{cases.error}</p>}
      {error && <p className="error-text">{error}</p>}
      {cases.data && !list.length && <p className="quiet">Es wurden noch keine Fälle eingereicht.</p>}
      {list.length > 0 && (
        <ul className="feedback-cases">
          {list.map((c) => (
            <li key={c.id} className={`feedback-case is-${c.status}`}>
              <div className="feedback-case-meta">
                <span>{fmtDay(c.day)}</span>
                <span>{c.model}</span>
                <span>{c.rating === 'up' ? 'Gutes Beispiel' : `Daumen runter, ${reasonLabel(c.reason)}`}</span>
                {c.tools.length > 0 && <span>Werkzeuge: {c.tools.join(', ')}</span>}
                <select aria-label="Status" value={c.status} onChange={(e) => void setStatus(c, e.target.value as FeedbackCaseStatus)}>
                  {(Object.keys(CASE_STATUS) as FeedbackCaseStatus[]).map((k) => (
                    <option key={k} value={k}>
                      {CASE_STATUS[k]}
                    </option>
                  ))}
                </select>
              </div>
              <p className="feedback-case-q">{c.question.length > 300 ? `${c.question.slice(0, 299)}…` : c.question}</p>
              <details>
                <summary>Frage und Antwort ganz anzeigen</summary>
                <p className="quiet small">Frage</p>
                <pre>{c.question}</pre>
                <p className="quiet small">Antwort</p>
                <pre>{c.answer}</pre>
              </details>
              <div className="feedback-case-actions">
                <button type="button" className="quiet-btn" onClick={() => downloadJson(`${evalDraft(c).id}.json`, evalDraft(c))}>
                  <DownloadSimple size={14} aria-hidden /> Als Eval-Entwurf herunterladen
                </button>
                <button type="button" className="quiet-btn" onClick={() => void remove(c)}>
                  <Trash size={14} aria-hidden /> Löschen
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const ACTION_LABELS: Record<PolicyRule['action'], string> = { deny: 'Verbieten', ask: 'Immer nachfragen', allow: 'Ohne Rückfrage erlauben' };
const KIND_LABELS = { read: 'Lesen', write: 'Ändern', destructive: 'Löschen' } as const;

function ConfigEditor() {
  const cfg = useAsync(() => adminApi<AdminConfig>('GET', '/api/admin/config'), []);
  const [company, setCompany] = useState('');
  const [departments, setDepartments] = useState<{ name: string; text: string }[]>([]);
  const [policies, setPolicies] = useState<PolicyRule[]>([]);
  const [state, setState] = useState<{ busy?: boolean; ok?: boolean; error?: string }>({});

  useEffect(() => {
    const c = cfg.data;
    if (!c) return;
    setCompany(c.instructions.company ?? '');
    setDepartments(Object.entries(c.instructions.departments ?? {}).map(([name, text]) => ({ name, text })));
    setPolicies(c.policies ?? []);
  }, [cfg.data]);

  const save = async () => {
    setState({ busy: true });
    try {
      const body = {
        instructions: { company, departments: Object.fromEntries(departments.filter((d) => d.name.trim()).map((d) => [d.name.trim(), d.text])) },
        policies: policies.filter((p) => p.pattern.trim()),
      };
      await adminApi('PUT', '/api/admin/config', body);
      setState({ ok: true });
    } catch (e) {
      setState({ error: (e as Error).message });
    }
  };

  return (
    <section className="settings-section" aria-labelledby="vorgaben-h">
      <h2 id="vorgaben-h" className="section-title">
        Vorgaben für alle
      </h2>
      {cfg.loading && <p className="quiet">Wird geladen …</p>}
      {cfg.error && <p className="error-text">{cfg.error}</p>}
      {cfg.data && (
        <div className="form">
          <label className="field">
            <span>Anweisungen der Firma</span>
            <textarea rows={6} value={company} onChange={(e) => setCompany(e.target.value)} placeholder="Gilt für alle Mitarbeiter, z. B. Tonfall, Formate, Dinge, die nie geändert werden dürfen." />
          </label>

          <div className="field">
            <span className="field-legend">Anweisungen der Abteilungen</span>
            {departments.map((d, i) => (
              <div key={i} className="dept-row">
                <input aria-label="Abteilung" value={d.name} placeholder="Abteilung, z. B. Buchhaltung" onChange={(e) => setDepartments(departments.map((x, k) => (k === i ? { ...x, name: e.target.value } : x)))} />
                <textarea aria-label={`Anweisungen für ${d.name || 'die Abteilung'}`} rows={3} value={d.text} onChange={(e) => setDepartments(departments.map((x, k) => (k === i ? { ...x, text: e.target.value } : x)))} />
                <button type="button" className="quiet-btn" onClick={() => setDepartments(departments.filter((_, k) => k !== i))}>
                  <Trash size={14} aria-hidden /> Entfernen
                </button>
              </div>
            ))}
            <button type="button" className="quiet-btn" onClick={() => setDepartments([...departments, { name: '', text: '' }])}>
              <Plus size={14} aria-hidden /> Abteilung hinzufügen
            </button>
          </div>

          <div className="field">
            <span className="field-legend">Richtlinien für Dateien</span>
            <p className="quiet small">Muster wie bei Dateisuchen: „Buchhaltung/**/*.xlsx“ trifft alle Excel-Dateien unter Buchhaltung, „**/Personal/**“ alle Ordner namens Personal.</p>
            {policies.map((p, i) => (
              <div key={i} className="policy-row">
                <input aria-label="Muster" value={p.pattern} placeholder="Muster" onChange={(e) => setPolicies(policies.map((x, k) => (k === i ? { ...x, pattern: e.target.value } : x)))} />
                <select aria-label="Regel" value={p.action} onChange={(e) => setPolicies(policies.map((x, k) => (k === i ? { ...x, action: e.target.value as PolicyRule['action'] } : x)))}>
                  {(Object.keys(ACTION_LABELS) as PolicyRule['action'][]).map((a) => (
                    <option key={a} value={a}>
                      {ACTION_LABELS[a]}
                    </option>
                  ))}
                </select>
                <span className="policy-kinds" role="group" aria-label="Gilt für">
                  {(Object.keys(KIND_LABELS) as (keyof typeof KIND_LABELS)[]).map((k) => (
                    <label key={k}>
                      <input
                        type="checkbox"
                        checked={!p.kinds?.length || p.kinds.includes(k)}
                        onChange={(e) => {
                          const all: (keyof typeof KIND_LABELS)[] = ['read', 'write', 'destructive'];
                          const cur = p.kinds?.length ? p.kinds : all;
                          const next = e.target.checked ? [...new Set([...cur, k])] : cur.filter((x) => x !== k);
                          setPolicies(policies.map((x, j) => (j === i ? { ...x, kinds: next.length === 3 ? undefined : next } : x)));
                        }}
                      />
                      {KIND_LABELS[k]}
                    </label>
                  ))}
                </span>
                <input aria-label="Begründung" value={p.reason ?? ''} placeholder="Begründung (wird angezeigt)" onChange={(e) => setPolicies(policies.map((x, k) => (k === i ? { ...x, reason: e.target.value || undefined } : x)))} />
                <button type="button" className="icon-btn" aria-label="Regel entfernen" onClick={() => setPolicies(policies.filter((_, k) => k !== i))}>
                  <Trash size={16} />
                </button>
              </div>
            ))}
            <button type="button" className="quiet-btn" onClick={() => setPolicies([...policies, { pattern: '', action: 'ask' }])}>
              <Plus size={14} aria-hidden /> Regel hinzufügen
            </button>
          </div>

          <div className="kb-actions">
            <button type="button" className="btn btn-primary" disabled={state.busy} onClick={() => void save()}>
              {state.busy ? 'Wird gespeichert …' : 'Vorgaben speichern'}
            </button>
            {state.ok && <span className="quiet small">Gespeichert. Gilt ab der nächsten Anmeldung bzw. dem nächsten Neuladen.</span>}
            {state.error && <span className="error-text">{state.error}</span>}
          </div>
        </div>
      )}
    </section>
  );
}

const LEVELS: Record<Announcement['level'], string> = { info: 'Hinweis', warnung: 'Warnung', wichtig: 'Wichtig (nicht wegklickbar)' };

function AnnouncementEditor() {
  const current = useApp((s) => s.config?.announcements ?? []);
  const [list, setList] = useState<Announcement[]>(current);
  const [state, setState] = useState<{ busy?: boolean; ok?: boolean; error?: string }>({});
  useEffect(() => setList(current), [current]);
  const day = (ms?: number) => (ms ? new Date(ms).toISOString().slice(0, 10) : '');
  const upd = (i: number, p: Partial<Announcement>) => setList(list.map((a, k) => (k === i ? { ...a, ...p } : a)));

  return (
    <section className="settings-section" aria-labelledby="ankuendigungen-h">
      <h2 id="ankuendigungen-h" className="section-title">
        Ankündigungen
      </h2>
      <p className="quiet">Erscheinen oben für alle Nutzer, z. B. Wartungsfenster oder neue Funktionen.</p>
      {list.map((a, i) => (
        <div key={a.id} className="dept-row announcement-row">
          <textarea aria-label="Text der Ankündigung" rows={2} value={a.text} onChange={(e) => upd(i, { text: e.target.value })} placeholder="z. B. Am Freitag ab 18 Uhr ist der Assistent wegen Wartung nicht erreichbar." />
          <div className="announcement-fields">
            <select aria-label="Stufe" value={a.level} onChange={(e) => upd(i, { level: e.target.value as Announcement['level'] })}>
              {(Object.keys(LEVELS) as Announcement['level'][]).map((l) => (
                <option key={l} value={l}>
                  {LEVELS[l]}
                </option>
              ))}
            </select>
            <label className="inline-field">
              bis
              <input type="date" aria-label="Anzeigen bis" value={day(a.until)} onChange={(e) => upd(i, { until: e.target.value ? new Date(`${e.target.value}T23:59:59`).getTime() : undefined })} />
            </label>
            <label className="toggle">
              <input type="checkbox" disabled={a.level === 'wichtig'} checked={a.level !== 'wichtig' && a.dismissible !== false} onChange={(e) => upd(i, { dismissible: e.target.checked })} />
              <span>wegklickbar</span>
            </label>
            <button type="button" className="quiet-btn" onClick={() => setList(list.filter((_, k) => k !== i))}>
              <Trash size={14} aria-hidden /> Entfernen
            </button>
          </div>
        </div>
      ))}
      <button type="button" className="quiet-btn" onClick={() => setList([...list, { id: `a_${Date.now().toString(36)}`, text: '', level: 'info', dismissible: true }])}>
        <Plus size={14} aria-hidden /> Ankündigung hinzufügen
      </button>
      <div className="kb-actions">
        <button
          type="button"
          className="btn btn-primary"
          disabled={state.busy}
          onClick={async () => {
            setState({ busy: true });
            try {
              await app.saveAnnouncements(list.filter((a) => a.text.trim()));
              setState({ ok: true });
            } catch (e) {
              setState({ error: (e as Error).message });
            }
          }}
        >
          {state.busy ? 'Wird gespeichert …' : 'Ankündigungen speichern'}
        </button>
        {state.ok && <span className="quiet small">Gespeichert.</span>}
        {state.error && <span className="error-text">{state.error}</span>}
      </div>
    </section>
  );
}
