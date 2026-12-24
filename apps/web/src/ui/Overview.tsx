import type { PermissionRuleSet } from '@bh/model-client';
import { Trash } from '@phosphor-icons/react';
import { type ReactNode, useEffect, useState } from 'react';
import type { Overview } from '../agent/protocol';
import { app, type OverviewKind } from '../state/app';
import { formatTokens } from '../state/tool-describe';
import { Dialog } from './Dialog';
import { useApp, useAsync } from './hooks';
import { Jobs } from './SidePanel';

const TITLES: Record<OverviewKind, string> = {
  befehle: 'Eigene Befehle',
  agenten: 'Eigene Agenten',
  hooks: 'Hooks',
  mcp: 'Angebundene Systeme (MCP)',
  rechte: 'Berechtigungsregeln',
  aufgaben: 'Hintergrundaufgaben',
  kontext: 'Was den Kontext füllt',
};

export const SOURCE_LABELS: Record<string, string> = { company: 'Firma', workspace: 'Ordner', personal: 'Persönlich', mcp: 'MCP' };

export function OverviewDialog({ what, onClose }: { what: OverviewKind; onClose(): void }) {
  return (
    <Dialog title={TITLES[what]} wide onClose={onClose}>
      {what === 'befehle' && <Commands onClose={onClose} />}
      {what === 'agenten' && <Agents />}
      {what === 'hooks' && <Hooks />}
      {what === 'mcp' && <Mcp />}
      {what === 'rechte' && <Rules />}
      {what === 'aufgaben' && <JobsOverview />}
      {what === 'kontext' && <ContextView onClose={onClose} />}
    </Dialog>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="quiet">{children}</p>;
}

function Commands({ onClose }: { onClose(): void }) {
  const commands = useApp((s) => s.extensions.commands);
  return (
    <>
      <p className="quiet">Eigene Befehle sind gespeicherte Aufträge. Sie kommen von der Firma, aus dem Ordner (.harness/befehle/*.md) oder aus deinen Einstellungen.</p>
      {!commands.length && <Empty>Keine eigenen Befehle eingerichtet.</Empty>}
      <ul className="choice-list">
        {commands.map((c) => (
          <li key={c.name}>
            <button
              type="button"
              className="choice"
              onClick={() => {
                app.insertIntoComposer(`/${c.name} `);
                onClose();
              }}
            >
              <span>
                <span className="choice-label">
                  /{c.name}
                  {c.argumentHint ? <span className="quiet"> {c.argumentHint}</span> : null}
                </span>
                <span className="choice-desc">
                  {c.description} · {SOURCE_LABELS[c.source] ?? c.source}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

function Agents() {
  const agents = useApp((s) => s.extensions.agents);
  return (
    <>
      <p className="quiet">Eigene Agenten sind spezialisierte Unteragenten. Ich setze sie selbst ein, wenn die Aufgabe passt – oder du schreibst „lass den Korrekturleser drüberschauen“.</p>
      {!agents.length && <Empty>Keine eigenen Agenten eingerichtet.</Empty>}
      <ul className="plain-list">
        {agents.map((a) => (
          <li key={a.name} className="plain-item is-stacked">
            <span>
              <strong>{a.name}</strong>
              <span className="quiet small"> · {SOURCE_LABELS[a.source] ?? a.source}</span>
            </span>
            <span className="memory-content">{a.description}</span>
            <span className="quiet small">
              Werkzeuge: {a.tools?.length ? a.tools.join(', ') : 'alle'}
              {a.model ? ` · Modell: ${a.model}` : ''}
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}

function Hooks() {
  const { data, error, loading } = useAsync(() => app.overview(), []);
  return (
    <>
      <p className="quiet">Hooks sind kleine Skripte, die bei Ereignissen laufen, z. B. nach dem Schreiben einer Datei. Sie kommen von der Firma oder aus .harness/einstellungen.json im Ordner.</p>
      {loading && <p className="quiet">Wird geladen …</p>}
      {error && <p className="error-text">{error}</p>}
      {data && !data.hooks.length && <Empty>Keine Hooks aktiv.</Empty>}
      {data && data.hooks.length > 0 && (
        <table className="table">
          <thead>
            <tr>
              <th scope="col">Ereignis</th>
              <th scope="col">Werkzeuge</th>
              <th scope="col">Sprache</th>
              <th scope="col">Herkunft</th>
            </tr>
          </thead>
          <tbody>
            {data.hooks.map((h, i) => (
              <tr key={i}>
                <td>{h.event}</td>
                <td>{h.matcher ?? 'alle'}</td>
                <td>{h.language === 'python' ? 'Python' : 'Shell'}</td>
                <td>{SOURCE_LABELS[h.source] ?? h.source}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

function Mcp() {
  const { data, error, loading } = useAsync(() => app.overview(), []);
  return (
    <>
      {loading && <p className="quiet">Wird geladen …</p>}
      {error && <p className="error-text">{error}</p>}
      {data && !data.mcp.length && <Empty>Es sind keine Firmensysteme über MCP angebunden.</Empty>}
      {data && (
        <p className="quiet small">
          {data.activeTools} Werkzeuge sind geladen{data.deferredTools ? `, ${data.deferredTools} weitere lade ich bei Bedarf über die Werkzeugsuche` : ''}.
        </p>
      )}
      {data?.mcp.map((m) => (
        <section key={m.name} className="overview-block">
          <h3 className="sub-title">{m.name}</h3>
          {m.description && <p className="quiet">{m.description}</p>}
          <p className="small">
            <strong>Werkzeuge:</strong> {m.tools.length ? m.tools.map((t) => `${t.name.replace(/^mcp__[^_]+__/, '')}${t.deferred ? ' (bei Bedarf)' : ''}`).join(', ') : 'keine'}
          </p>
          <p className="small">
            <strong>Ressourcen:</strong> {m.resources.length ? m.resources.map((r) => `@${m.name}:${r.uri}`).join(', ') : 'keine'}
          </p>
          <p className="small">
            <strong>Prompts:</strong> {m.prompts.length ? m.prompts.map((p) => `/${p.name}`).join(', ') : 'keine'}
          </p>
        </section>
      ))}
    </>
  );
}

const KIND_LABELS = { allow: 'Erlauben', ask: 'Nachfragen', deny: 'Verbieten' } as const;
type Kind = keyof typeof KIND_LABELS;

function RuleList({ set, onRemove }: { set: PermissionRuleSet; onRemove?(kind: Kind, rule: string): void }) {
  const rows = (Object.keys(KIND_LABELS) as Kind[]).flatMap((k) => (set[k] ?? []).map((r) => ({ k, r })));
  if (!rows.length) return <p className="quiet small">Keine Regeln.</p>;
  return (
    <ul className="rule-list">
      {rows.map(({ k, r }) => (
        <li key={`${k}:${r}`}>
          <span className={`rule-kind is-${k}`}>{KIND_LABELS[k]}</span>
          <span className="rule-text">{r}</span>
          {onRemove && (
            <button type="button" className="icon-btn" aria-label={`Regel ${r} entfernen`} onClick={() => onRemove(k, r)}>
              <Trash size={14} />
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

export function Rules() {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [scope, setScope] = useState<'user' | 'workspace'>('user');
  const [kind, setKind] = useState<Kind>('allow');
  const [rule, setRule] = useState('');

  useEffect(() => {
    app.overview().then(setData, (e) => setError((e as Error).message));
  }, []);

  const edit = async (s: 'user' | 'workspace', k: Kind, r: string, remove: boolean) => {
    try {
      setData(await app.editRule(s, k, r, remove));
      setError(null);
      if (!remove) setRule('');
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div className="rules">
      <p className="quiet">
        Was ohne Rückfrage erlaubt, immer nachgefragt oder verboten ist. Verbote der Firma gehen immer vor.
      </p>
      {error && <p className="error-text">{error}</p>}
      {data && (
        <>
          <h3 className="sub-title">Firma</h3>
          <RuleList set={data.rules.company} />
          <h3 className="sub-title">Für mich überall</h3>
          <RuleList set={data.rules.user} onRemove={(k, r) => void edit('user', k, r, true)} />
          <h3 className="sub-title">In diesem Ordner {data.workspaceRulesFile ? <span className="quiet small">({data.workspaceRulesFile})</span> : null}</h3>
          {data.workspaceRulesFile ? <RuleList set={data.rules.workspace} onRemove={(k, r) => void edit('workspace', k, r, true)} /> : <p className="quiet small">Kein Ordner freigegeben.</p>}
          {data.untrustedFolders.length > 0 && (
            <p className="quiet small">
              Erlaubnisse und Hooks aus {data.untrustedFolders.map((f) => `„${f}“`).join(', ')} gelten nicht, weil du dem Ordner nicht vertraust. Nach dem Neuladen der Seite frage ich erneut.
            </p>
          )}
          {(data.rules.session.allow?.length ?? 0) > 0 && (
            <>
              <h3 className="sub-title">Nur in dieser Sitzung</h3>
              <RuleList set={data.rules.session} />
            </>
          )}
          <form
            className="rule-add"
            onSubmit={(e) => {
              e.preventDefault();
              if (rule.trim()) void edit(scope, kind, rule.trim(), false);
            }}
          >
            <select aria-label="Art der Regel" value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
              {(Object.keys(KIND_LABELS) as Kind[]).map((k) => (
                <option key={k} value={k}>
                  {KIND_LABELS[k]}
                </option>
              ))}
            </select>
            <input aria-label="Regel" value={rule} onChange={(e) => setRule(e.target.value)} placeholder="z. B. Write(Berichte/**)" />
            <select aria-label="Gültigkeit" value={scope} onChange={(e) => setScope(e.target.value as 'user' | 'workspace')}>
              <option value="user">für mich überall</option>
              <option value="workspace" disabled={!data.workspaceRulesFile}>
                in diesem Ordner
              </option>
            </select>
            <button type="submit" className="btn" disabled={!rule.trim()}>
              Hinzufügen
            </button>
          </form>
        </>
      )}
    </div>
  );
}

function JobsOverview() {
  const jobs = useApp((s) => s.jobs);
  return (
    <>
      <p className="quiet">Lange Python- oder Shell-Läufe kann ich im Hintergrund starten und währenddessen weiterarbeiten. Sie laufen, solange dieser Tab offen ist.</p>
      {!jobs.length && <Empty>Keine Hintergrundaufgaben in dieser Sitzung.</Empty>}
      <Jobs />
    </>
  );
}

function ContextView({ onClose }: { onClose(): void }) {
  const { data, error, loading } = useAsync(() => app.contextBreakdown(), []);
  const running = useApp((s) => s.live.running);
  const hasMessages = useApp((s) => s.session.messages.length >= 2);
  const max = data ? Math.max(1, ...data.parts.map((p) => p.tokens)) : 1;
  return (
    <>
      {loading && <p className="quiet">Wird berechnet …</p>}
      {error && <p className="error-text">{error}</p>}
      {data && (
        <>
          <p>
            Belegt sind etwa <strong>{formatTokens(data.total)}</strong> von {formatTokens(data.window)} Token ({Math.round((data.total / data.window) * 100)} %). Ab etwa 80 % fasse ich den Verlauf automatisch zusammen.
          </p>
          <ul className="hbars">
            {data.parts.map((p) => (
              <li key={p.label}>
                <span className="hbar-label" title={p.label}>
                  {p.label}
                </span>
                <span className="hbar-track" aria-hidden>
                  <span style={{ width: `${(p.tokens / max) * 100}%` }} />
                </span>
                <span className="hbar-value">{formatTokens(p.tokens)}</span>
              </li>
            ))}
            <li>
              <span className="hbar-label">Frei</span>
              <span className="hbar-track" aria-hidden>
                <span className="is-free" style={{ width: `${Math.min(100, (Math.max(0, data.window - data.total) / Math.max(max, data.window - data.total)) * 100)}%` }} />
              </span>
              <span className="hbar-value">{formatTokens(Math.max(0, data.window - data.total))}</span>
            </li>
          </ul>
          <p className="quiet small">Schätzung nach Zeichen; die genaue Zählung macht der Modellserver.</p>
          {hasMessages && (
            <p>
              <button
                type="button"
                className="btn"
                disabled={running}
                onClick={() => {
                  onClose();
                  void app.compact();
                }}
              >
                Verlauf jetzt zusammenfassen
              </button>
            </p>
          )}
        </>
      )}
    </>
  );
}
