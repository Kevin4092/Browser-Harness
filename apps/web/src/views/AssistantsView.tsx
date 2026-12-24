import { type BuiltinOutputStyle, OUTPUT_STYLE_LABELS } from '@bh/agent-core';
import type { AssistantDef } from '@bh/model-client';
import { ChatCircle, Copy, PencilSimple, Plus, Trash } from '@phosphor-icons/react';
import { useState } from 'react';
import { app } from '../state/app';
import { ASSISTANT_ICONS, AssistantIcon } from '../ui/assistant-icons';
import { useApp } from '../ui/hooks';

export const TOOL_GROUPS: { label: string; hint: string; tools: string[] }[] = [
  { label: 'Lesen und suchen', hint: 'Dateien lesen, Ordner ansehen, suchen, Fassungen vergleichen, E-Rechnungen prüfen', tools: ['Read', 'List', 'Glob', 'Grep', 'SemanticSearch', 'Compare', 'InvoiceRead', 'DocumentView'] },
  { label: 'Dateien ändern', hint: 'Schreiben, bearbeiten, verschieben, Dokumente erzeugen', tools: ['Write', 'Edit', 'OfficeScript', 'MultiEdit', 'Move', 'Copy', 'Mkdir', 'Delete', 'CreateDocument', 'SlidesEdit', 'OfficeEdit', 'NotebookEdit', 'PdfFormFields', 'PdfFormFill', 'PdfPages', 'PdfOcr', 'PdfExport', 'MailMerge', 'InvoiceExport', 'Calendar', 'Batch', 'Unpack', 'Zip'] },
  { label: 'Python und Shell', hint: 'Auswertungen, Massenänderungen, Hintergrundaufgaben', tools: ['Python', 'Shell', 'JobOutput', 'JobStop'] },
  { label: 'Web', hint: 'Websuche und Webseiten abrufen', tools: ['WebSearch', 'WebFetch'] },
  {
    label: 'Browser',
    hint: 'Webseiten im Server-Browser öffnen, lesen, ausfüllen, herunter- und hochladen',
    tools: ['BrowserOpen', 'BrowserRead', 'BrowserAct', 'BrowserFill', 'BrowserTable', 'BrowserWrite', 'BrowserDownload', 'BrowserUpload'],
  },
  { label: 'Wissen', hint: 'Wissenssammlungen durchsuchen und ergänzen', tools: ['KnowledgeSearch', 'KnowledgeRead', 'KnowledgeSave'] },
  { label: 'Bilder', hint: 'Grafiken zeichnen, Bilder erzeugen', tools: ['DrawImage', 'GenerateImage'] },
  { label: 'Helfer', hint: 'Unteragenten, Skills, Gedächtnis', tools: ['Task', 'Skill', 'Memory'] },
];

const VIS_LABELS = { private: 'Nur ich', department: 'Meine Abteilung', company: 'Ganze Firma' } as const;

type Draft = Omit<AssistantDef, 'source' | 'owner' | 'editable' | 'id'> & { id?: string };

const EMPTY: Draft = { name: '', description: '', icon: 'Robot', systemPrompt: '', knowledgeBases: [], tools: [], starters: [], outputStyle: '', visibility: 'private' };

function groupOf(a: AssistantDef): string {
  if (a.source === 'company' && !a.visibility) return 'Firma';
  if (a.visibility === 'company') return 'Firma';
  if (a.visibility === 'department') return 'Abteilung';
  return a.editable ? 'Eigene' : 'Mit mir geteilt';
}

export function AssistantsView() {
  const assistants = useApp((s) => s.assistants);
  const [draft, setDraft] = useState<Draft | null>(null);
  const groups = ['Eigene', 'Abteilung', 'Firma', 'Mit mir geteilt']
    .map((g) => ({ g, list: assistants.filter((a) => groupOf(a) === g) }))
    .filter((x) => x.list.length);

  const duplicateOf = (a: AssistantDef): Draft => ({
    ...EMPTY,
    ...a,
    id: undefined,
    name: `${a.name} (Kopie)`,
    visibility: 'private',
  });

  if (draft) return <AssistantEditor draft={draft} onDone={() => setDraft(null)} onDuplicate={(a) => setDraft(duplicateOf(a))} />;

  return (
    <main className="page assistants" aria-labelledby="assistenten-h">
      <h1 id="assistenten-h" className="page-title">
        Assistenten
      </h1>
      <p className="quiet prose">
        Ein Assistent hat eine feste Rolle mit eigenen Anweisungen und eigenem Wissen. Du wählst ihn oben im Chat.
      </p>
      <div className="kb-actions">
        <button type="button" className="btn btn-primary" onClick={() => setDraft({ ...EMPTY })}>
          <Plus size={16} aria-hidden /> Assistent anlegen
        </button>
      </div>
      {!assistants.length && <p className="quiet">Noch keine Assistenten.</p>}
      {groups.map(({ g, list }) => (
        <section key={g} className="settings-section">
          <h2 className="section-title">{g}</h2>
          <ul className="assistant-cards">
            {list.map((a) => (
              <li key={a.id} className="assistant-card">
                <span className="assistant-icon">
                  <AssistantIcon name={a.icon} size={22} />
                </span>
                <span className="assistant-body">
                  <strong>{a.name}</strong>
                  <span className="quiet small">{a.description || 'Ohne Beschreibung'}</span>
                  <span className="quiet small">
                    {a.tools?.length ? `${a.tools.length} Werkzeuge` : 'Alle Werkzeuge'}
                    {a.knowledgeBases?.length ? ` · ${a.knowledgeBases.length} Wissenssammlung${a.knowledgeBases.length === 1 ? '' : 'en'}` : ''}
                    {a.owner && !a.editable ? ` · von ${a.owner.name}` : ''}
                  </span>
                </span>
                <span className="assistant-actions">
                  <button type="button" className="quiet-btn" onClick={() => void app.startWithAssistant(a.id)}>
                    <ChatCircle size={14} aria-hidden /> Chat beginnen
                  </button>
                  {a.editable ? (
                    <>
                      <button type="button" className="quiet-btn" onClick={() => setDraft({ ...EMPTY, ...a })}>
                        <PencilSimple size={14} aria-hidden /> Bearbeiten
                      </button>
                      <button type="button" className="quiet-btn" onClick={() => setDraft(duplicateOf(a))}>
                        <Copy size={14} aria-hidden /> Kopieren
                      </button>
                      <button
                        type="button"
                        className="quiet-btn"
                        onClick={async () => {
                          if (!confirm(`Assistent „${a.name}“ löschen?`)) return;
                          try {
                            await app.deleteAssistant(a.id);
                          } catch (e) {
                            app.toast((e as Error).message, 'error');
                          }
                        }}
                      >
                        <Trash size={14} aria-hidden /> Löschen
                      </button>
                    </>
                  ) : (
                    <>
                      <button type="button" className="quiet-btn" onClick={() => setDraft({ ...EMPTY, ...a, id: a.id })}>
                        Ansehen
                      </button>
                      <button type="button" className="quiet-btn" onClick={() => setDraft(duplicateOf(a))}>
                        <Copy size={14} aria-hidden /> Kopieren
                      </button>
                    </>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </main>
  );
}

function AssistantEditor({ draft: initial, onDone, onDuplicate }: { draft: Draft; onDone(): void; onDuplicate(a: AssistantDef): void }) {
  const [d, setD] = useState<Draft>(initial);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const bases = useApp((s) => s.knowledge.bases);
  const styles = useApp((s) => s.extensions.styles);
  const isAdmin = useApp((s) => !!s.user?.roles.includes('admin'));
  const hasBrowser = useApp((s) => !!s.config?.features.serverBrowser);
  const assistants = useApp((s) => s.assistants);
  const existing = initial.id ? assistants.find((a) => a.id === initial.id) : undefined;
  const readOnly = !!existing && !existing.editable;
  const tools = d.tools ?? [];
  const all = !tools.length;
  const visibleGroups = TOOL_GROUPS.filter((g) => g.label !== 'Browser' || hasBrowser || g.tools.some((t) => tools.includes(t)));

  const toggleGroup = (g: (typeof TOOL_GROUPS)[number], on: boolean) => {
    const allVisible = visibleGroups.flatMap((x) => x.tools);
    const base = all ? allVisible : tools;
    const next = on ? [...new Set([...base, ...g.tools])] : base.filter((t) => !g.tools.includes(t));
    setD({ ...d, tools: allVisible.every((t) => next.includes(t)) ? [] : next });
  };

  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      await app.saveAssistant({ ...d, name: d.name.trim(), starters: (d.starters ?? []).map((x) => x.trim()).filter(Boolean), outputStyle: d.outputStyle || undefined });
      onDone();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="page assistants" aria-labelledby="editor-h">
      <h1 id="editor-h" className="page-title">
        {readOnly ? d.name : initial.id ? 'Assistent bearbeiten' : 'Neuer Assistent'}
      </h1>
      {readOnly && <p className="quiet">Dieser Assistent wird von {existing?.owner?.name ?? 'der Firma'} gepflegt; du kannst ihn nur ansehen und nutzen.</p>}
      <fieldset className="form assistant-form" disabled={readOnly}>
        <label className="field">
          <span>Name</span>
          <input value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} placeholder="z. B. Vertragsprüfer" />
        </label>
        <div className="field">
          <span className="field-legend">Symbol</span>
          <div className="icon-picker" role="radiogroup" aria-label="Symbol">
            {Object.keys(ASSISTANT_ICONS).map((n) => (
              <button key={n} type="button" role="radio" aria-checked={d.icon === n} aria-label={n} className={d.icon === n ? 'is-on' : ''} onClick={() => setD({ ...d, icon: n })}>
                <AssistantIcon name={n} size={20} />
              </button>
            ))}
          </div>
        </div>
        <label className="field">
          <span>Beschreibung</span>
          <input value={d.description} onChange={(e) => setD({ ...d, description: e.target.value })} placeholder="Wofür ist der Assistent da?" />
        </label>
        <label className="field">
          <span>Anweisungen (Systemprompt)</span>
          <textarea rows={8} value={d.systemPrompt} onChange={(e) => setD({ ...d, systemPrompt: e.target.value })} placeholder="Du prüfst Verträge auf Laufzeiten, Kündigungsfristen und Haftung. Antworte mit einer Tabelle …" />
        </label>
        <div className="field">
          <span className="field-legend">Wissenssammlungen (sucht dort zuerst)</span>
          {bases.length ? (
            <div className="check-list">
              {bases.map((b) => (
                <label key={b.id} className="toggle">
                  <input
                    type="checkbox"
                    checked={(d.knowledgeBases ?? []).includes(b.id)}
                    onChange={(e) => setD({ ...d, knowledgeBases: e.target.checked ? [...(d.knowledgeBases ?? []), b.id] : (d.knowledgeBases ?? []).filter((x) => x !== b.id) })}
                  />
                  <span>{b.name}</span>
                </label>
              ))}
            </div>
          ) : (
            <p className="quiet small">Keine Wissenssammlungen verfügbar.</p>
          )}
        </div>
        <div className="field">
          <span className="field-legend">Werkzeuge</span>
          <label className="toggle">
            <input type="checkbox" checked={all} onChange={(e) => setD({ ...d, tools: e.target.checked ? [] : TOOL_GROUPS[0]!.tools })} />
            <span>Alle Werkzeuge</span>
          </label>
          {!all && (
            <div className="check-list">
              {visibleGroups.map((g) => {
                const on = g.tools.every((t) => tools.includes(t));
                return (
                  <label key={g.label} className="toggle">
                    <input type="checkbox" checked={on} onChange={(e) => toggleGroup(g, e.target.checked)} />
                    <span>
                      <strong>{g.label}</strong> <span className="quiet small">– {g.hint}</span>
                    </span>
                  </label>
                );
              })}
            </div>
          )}
        </div>
        <label className="field">
          <span>Startvorschläge (einer pro Zeile)</span>
          <textarea rows={4} value={(d.starters ?? []).join('\n')} onChange={(e) => setD({ ...d, starters: e.target.value.split('\n') })} placeholder={'Prüfe den Vertrag @…\nFasse die Kündigungsfristen zusammen'} />
        </label>
        <label className="field">
          <span>Ausgabestil</span>
          <select value={d.outputStyle ?? ''} onChange={(e) => setD({ ...d, outputStyle: e.target.value })}>
            <option value="">Wie in meinen Einstellungen</option>
            {(Object.keys(OUTPUT_STYLE_LABELS) as BuiltinOutputStyle[]).map((k) => (
              <option key={k} value={k}>
                {OUTPUT_STYLE_LABELS[k]}
              </option>
            ))}
            {styles.map((x) => (
              <option key={x.name} value={x.name}>
                {x.name}
              </option>
            ))}
          </select>
        </label>
        <fieldset className="radio-group">
          <legend className="field-legend">Wer kann ihn nutzen?</legend>
          {(Object.keys(VIS_LABELS) as (keyof typeof VIS_LABELS)[]).map((v) => (
            <label key={v} className={`choice${d.visibility === v ? ' is-on' : ''}`}>
              <input type="radio" name="vis" disabled={v === 'company' && !isAdmin} checked={d.visibility === v} onChange={() => setD({ ...d, visibility: v })} />
              <span>
                <span className="choice-label">{VIS_LABELS[v]}</span>
                {v === 'company' && !isAdmin && <span className="choice-desc">Nur Administratoren</span>}
              </span>
            </label>
          ))}
        </fieldset>
      </fieldset>
      {err && <p className="error-text">{err}</p>}
      <div className="kb-actions">
        {!readOnly && (
          <button type="button" className="btn btn-primary" disabled={busy || !d.name.trim() || !d.systemPrompt.trim()} onClick={() => void save()}>
            {busy ? 'Wird gespeichert …' : 'Speichern'}
          </button>
        )}
        {readOnly && existing && (
          <button type="button" className="btn btn-primary" onClick={() => onDuplicate(existing)}>
            <Copy size={15} aria-hidden /> Als Kopie übernehmen
          </button>
        )}
        <button type="button" className="btn btn-quiet" onClick={onDone}>
          {readOnly ? 'Zurück' : 'Abbrechen'}
        </button>
      </div>
    </main>
  );
}
