import { type BuiltinOutputStyle, DESIGN_CATALOG, type DesignName, MODE_LABELS, type MemoryEntry, OUTPUT_STYLE_LABELS, type PermissionMode, type ThinkingMode } from '@bh/agent-core';
import type { OfficeTemplate, Skill } from '@bh/model-client';
import { Desktop, Moon, Plus, Sun } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import { skillName, type Theme } from '../agent/stores/settings';
import { app } from '../state/app';
import { useApp, useAsync } from '../ui/hooks';
import { Rules, SOURCE_LABELS } from '../ui/Overview';
import { MODE_DESCRIPTIONS } from '../ui/StatusBar';

const STYLE_DESCRIPTIONS: Record<BuiltinOutputStyle, string> = {
  standard: 'Sachlich und vollständig.',
  kurz: 'Nur das Nötigste, Ergebnisse als knappe Liste.',
  erklaerend: 'Erklärt Schritte und Ergebnisse ausführlich, ohne Fachbegriffe.',
};

export function SettingsView() {
  const settings = useApp((s) => s.settings);
  const config = useApp((s) => s.config);
  const remoteOk = useApp((s) => s.settingsRemoteOk);
  const user = useApp((s) => s.user);
  const styles = useApp((s) => s.extensions.styles);
  const sessions = useApp((s) => s.sessions);
  const activeSessionId = useApp((s) => s.session.id);
  const retentionCutoff = settings.sessionRetentionDays > 0 ? Date.now() - settings.sessionRetentionDays * 86_400_000 : 0;
  const expiredCount = retentionCutoff ? sessions.filter((s) => !s.pinned && s.id !== activeSessionId && s.updated < retentionCutoff).length : 0;

  return (
    <main className="page settings" aria-labelledby="einstellungen-h">
      <h1 id="einstellungen-h" className="page-title">
        Einstellungen
      </h1>
      {!remoteOk && <p className="warning-text">Der Server ist gerade nicht erreichbar. Änderungen werden nur in diesem Browser gespeichert.</p>}

      <section className="settings-section" aria-labelledby="arbeitsweise-h">
        <h2 id="arbeitsweise-h" className="section-title">
          Arbeitsweise
        </h2>
        <fieldset className="radio-group">
          <legend className="field-legend">Wie viel darf ich ohne Rückfrage tun?</legend>
          {(['readonly', 'ask', 'auto'] as PermissionMode[]).map((m) => (
            <label key={m} className={`choice${settings.defaultMode === m ? ' is-on' : ''}`}>
              <input type="radio" name="mode" checked={settings.defaultMode === m} onChange={() => void app.updateSettings({ defaultMode: m })} />
              <span>
                <span className="choice-label">{MODE_LABELS[m]}</span>
                <span className="choice-desc">{MODE_DESCRIPTIONS[m]}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <p className="quiet small">Vor dem Löschen frage ich immer. Gelöschtes landet im Ordner „.papierkorb“.</p>

        <fieldset className="radio-group">
          <legend className="field-legend">Ausgabestil</legend>
          {[
            ...(Object.keys(OUTPUT_STYLE_LABELS) as BuiltinOutputStyle[]).map((s) => ({ name: s as string, label: OUTPUT_STYLE_LABELS[s], desc: STYLE_DESCRIPTIONS[s] })),
            ...styles.map((x) => ({ name: x.name, label: x.description || prettyName(x.name), desc: x.source === 'personal' ? 'Eigener Stil' : `Von: ${SOURCE_LABELS[x.source] ?? x.source}` })),
          ].map((s) => (
            <label key={s.name} className={`choice${settings.outputStyle === s.name ? ' is-on' : ''}`}>
              <input type="radio" name="style" checked={settings.outputStyle === s.name} onChange={() => void app.updateSettings({ outputStyle: s.name })} />
              <span>
                <span className="choice-label">{s.label}</span>
                <span className="choice-desc">{s.desc}</span>
              </span>
            </label>
          ))}
        </fieldset>

        {config && config.models.length > 0 && (
          <label className="field">
            <span>Modell</span>
            <select value={settings.modelId || config.defaultModel} onChange={(e) => void app.setModel(e.target.value)}>
              {config.models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                  {m.id === config.defaultModel ? ' (Standard)' : ''}
                </option>
              ))}
            </select>
          </label>
        )}

        {config && config.models.length > 0 && (
          <label className="field">
            <span>Modell im Planmodus</span>
            <select value={settings.planModelId} onChange={(e) => void app.updateSettings({ planModelId: e.target.value })}>
              <option value="">{config.planModel ? `Vorgabe der Firma (${config.models.find((m) => m.id === config.planModel)?.label ?? config.planModel})` : 'Wie das normale Modell'}</option>
              {config.models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </label>
        )}

        <label className="field">
          <span>Denkmodus</span>
          <select value={settings.thinking} onChange={(e) => void app.setThinking(e.target.value as ThinkingMode)}>
            <option value="auto">Automatisch – nur wenn ich darum bitte („denk gründlich nach“)</option>
            <option value="on">An – gründlicher, aber langsamer</option>
            <option value="off">Aus – schnelle Antworten</option>
          </select>
        </label>
      </section>

      <section className="settings-section" aria-labelledby="live-h">
        <h2 id="live-h" className="section-title">
          Live-Ansicht
        </h2>
        <label className="toggle">
          <input type="checkbox" checked={settings.liveView} onChange={(e) => void app.updateSettings({ liveView: e.target.checked }, false)} />
          <span>Word-, Excel-, PowerPoint- und PDF-Dateien neben dem Chat zeigen, während ich daran arbeite</span>
        </label>
      </section>

      <OfficeDesignSection value={settings.officeDesign} onChange={(officeDesign) => void app.updateSettings({ officeDesign })} />

      <section className="settings-section" aria-labelledby="sprache-h">
        <h2 id="sprache-h" className="section-title">
          Sprache
        </h2>
        <label className="toggle">
          <input type="checkbox" checked={settings.voiceMode} onChange={(e) => void app.updateSettings({ voiceMode: e.target.checked }, false)} />
          <span>Diktiertes sofort senden und Antworten vorlesen</span>
        </label>
        {config?.features && !(config.features as { stt?: boolean }).stt && <p className="quiet small">Spracheingabe ist auf diesem Server nicht eingerichtet.</p>}
      </section>

      <section className="settings-section" aria-labelledby="benachrichtigungen-h">
        <h2 id="benachrichtigungen-h" className="section-title">
          Benachrichtigungen
        </h2>
        <label className="toggle">
          <input type="checkbox" checked={settings.notifications} onChange={(e) => void app.enableNotifications(e.target.checked)} />
          <span>Benachrichtigen, wenn ich fertig bin oder eine Frage habe (nur wenn der Tab im Hintergrund ist)</span>
        </label>
        {typeof Notification !== 'undefined' && Notification.permission === 'denied' && <p className="warning-text small">Der Browser blockiert Benachrichtigungen für diese Seite (änderbar in den Website-Einstellungen).</p>}
      </section>

      <section className="settings-section" aria-labelledby="darstellung-h">
        <h2 id="darstellung-h" className="section-title">
          Darstellung
        </h2>
        <div className="segmented" role="radiogroup" aria-label="Farbschema">
          {(
            [
              ['light', 'Hell', Sun],
              ['dark', 'Dunkel', Moon],
              ['system', 'Wie das System', Desktop],
            ] as [Theme, string, typeof Sun][]
          ).map(([v, label, Icon]) => (
            <button key={v} type="button" role="radio" aria-checked={settings.theme === v} className={settings.theme === v ? 'is-on' : ''} onClick={() => void app.updateSettings({ theme: v })}>
              <Icon size={18} aria-hidden /> {label}
            </button>
          ))}
        </div>
      </section>

      <section className="settings-section" aria-labelledby="verlauf-h">
        <h2 id="verlauf-h" className="section-title">
          Gesprächsverlauf
        </h2>
        <label className="field">
          <span>Alte Gespräche automatisch löschen</span>
          <select
            value={settings.sessionRetentionDays}
            onChange={(e) => {
              const days = Number(e.target.value) || 0;
              void app.updateSettings({ sessionRetentionDays: days }, false);
            }}
          >
            <option value={0}>Nie (Standard)</option>
            <option value={30}>Nach 30 Tagen</option>
            <option value={90}>Nach 90 Tagen</option>
            <option value={180}>Nach 180 Tagen</option>
          </select>
        </label>
        <p className="quiet small">Gespräche liegen nur in diesem Browser. Angeheftete Gespräche und das laufende Gespräch bleiben immer erhalten.</p>
        {expiredCount > 0 && (
          <button
            type="button"
            className="btn"
            onClick={() => {
              if (confirm(`${expiredCount === 1 ? '1 altes Gespräch' : `${expiredCount} alte Gespräche`} (älter als ${settings.sessionRetentionDays} Tage) endgültig löschen?`)) {
                void app.pruneOldSessions(settings.sessionRetentionDays);
              }
            }}
          >
            {expiredCount === 1 ? '1 altes Gespräch jetzt löschen' : `${expiredCount} alte Gespräche jetzt löschen`}
          </button>
        )}
      </section>

      <Instructions />
      <MemorySection />

      <details className="settings-advanced">
        <summary>Für Fortgeschrittene</summary>
      <PersonalSkills />
      <PersonalList
        id="befehle"
        title="Eigene Befehle"
        intro="Gespeicherte Aufträge, die du mit /name startest."
        items={settings.personalCommands as unknown as Item[]}
        fields={[
          { key: 'description', label: 'Beschreibung', placeholder: 'z. B. Fasst eine Besprechung als Protokoll zusammen' },
          { key: 'argumentHint', label: 'Hinweis zu den Angaben (optional)', placeholder: 'z. B. <Datei>' },
          { key: 'allowedTools', label: 'Ohne Rückfrage erlaubt (optional, durch Kommas getrennt)', placeholder: 'z. B. Read, Grep', list: true },
          { key: 'content', label: 'Auftrag', placeholder: 'Schreib aus $ARGUMENTS ein Protokoll mit Teilnehmern, Beschlüssen und Aufgaben. ($ARGUMENTS = was hinter dem Befehl steht)', area: true },
        ]}
        empty={{ name: '', description: '', content: '', source: 'personal' }}
        onSave={(list) => app.updateSettings({ personalCommands: list as unknown as typeof settings.personalCommands })}
      />
      <PersonalList
        id="agenten"
        title="Eigene Agenten"
        intro="Helfer mit eigener Anleitung, die ich für passende Teilaufgaben einsetze."
        items={settings.personalAgents.map((a) => ({ ...a, content: a.prompt })) as unknown as Item[]}
        fields={[
          { key: 'description', label: 'Wann einsetzen?', placeholder: 'z. B. Prüft Texte auf Rechtschreibung und Verständlichkeit' },
          { key: 'tools', label: 'Werkzeuge (optional, durch Kommas getrennt; leer = alle)', placeholder: 'z. B. Read, Grep, Glob', list: true },
          { key: 'content', label: 'Anleitung für den Agenten', placeholder: 'Du bist ein sorgfältiger Korrekturleser …', area: true },
        ]}
        empty={{ name: '', description: '', content: '', source: 'personal' }}
        onSave={(list) => app.updateSettings({ personalAgents: list.map(({ content, ...a }) => ({ ...a, prompt: String(content ?? '') })) as unknown as typeof settings.personalAgents })}
      />
      <PersonalList
        id="stile"
        title="Eigene Ausgabestile"
        intro="Wie ich antworten soll, z. B. „immer mit Tabelle“."
        items={settings.personalStyles as unknown as Item[]}
        fields={[
          { key: 'description', label: 'Beschreibung', placeholder: 'z. B. Einfache Sprache ohne Fachbegriffe' },
          { key: 'content', label: 'Anweisung', placeholder: 'Antworte in kurzen Sätzen …', area: true },
        ]}
        empty={{ name: '', description: '', content: '', source: 'personal' }}
        onSave={(list) => app.updateSettings({ personalStyles: list as unknown as typeof settings.personalStyles })}
      />
      <section className="settings-section" id="regeln" aria-labelledby="regeln-h">
        <h2 id="regeln-h" className="section-title">
          Berechtigungsregeln
        </h2>
        <Rules />
      </section>
      </details>

      <section className="settings-section" aria-labelledby="datenschutz-h">
        <h2 id="datenschutz-h" className="section-title">
          Datenschutz
        </h2>
        <div className="prose">
          <p>Deine Dateien bleiben auf deinem Rechner. Was ich für eine Aufgabe lese, geht nur an den Modellserver der Firma – nie an Cloud-Dienste.</p>
          <p>Der Server protokolliert keine Inhalte, nur Zeitpunkt, Umfang und genutzte Werkzeuge. Ausgewertet wird nie pro Person.</p>
          <p>Eine Ausnahme: Reichst du bei einer Rückmeldung freiwillig Frage und Antwort ein, können die Administratoren beides lesen, bis es nach einer festgelegten Frist gelöscht wird.</p>
          <p>Sitzungen und Sicherungskopien liegen in diesem Browser. Persönliche Anweisungen, Skills, das Gedächtnis und der Vermerk zum Rundgang liegen auch auf dem Firmenserver, damit sie auf jedem Rechner gelten.</p>
        </div>
      </section>

      {user && (
        <section className="settings-section" aria-labelledby="konto-h">
          <h2 id="konto-h" className="section-title">
            Konto
          </h2>
          <p>
            Angemeldet als <strong>{user.name}</strong>
            {user.email ? ` (${user.email})` : ''}
            {user.department ? `, Abteilung ${user.department}` : ''}.
          </p>
          <button type="button" className="btn btn-quiet" onClick={() => app.logout()}>
            Abmelden
          </button>
        </section>
      )}
    </main>
  );
}

function Instructions() {
  const saved = useApp((s) => s.settings.personalInstructions);
  const [text, setText] = useState(saved);
  const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle');
  useEffect(() => setText(saved), [saved]);
  return (
    <section className="settings-section" aria-labelledby="anweisungen-h">
      <h2 id="anweisungen-h" className="section-title">
        Persönliche Anweisungen
      </h2>
      <p className="quiet">Gelten in allen Sitzungen, zusätzlich zu den Vorgaben der Firma.</p>
      <textarea
        rows={6}
        value={text}
        aria-labelledby="anweisungen-h"
        onChange={(e) => {
          setText(e.target.value);
          setState('idle');
        }}
        placeholder="z. B. „Ich arbeite im Einkauf. Beträge immer netto angeben. Antworte kurz.“"
      />
      <div className="kb-actions">
        <button
          type="button"
          className="btn btn-primary"
          disabled={text === saved || state === 'saving'}
          onClick={async () => {
            setState('saving');
            await app.updateSettings({ personalInstructions: text });
            setState('saved');
          }}
        >
          Speichern
        </button>
        {state === 'saved' && text === saved && <span className="quiet small">Gespeichert.</span>}
      </div>
    </section>
  );
}

function PersonalSkills() {
  const skills = useApp((s) => s.settings.personalSkills);
  const [editing, setEditing] = useState<{ index: number; skill: Skill } | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const save = async () => {
    if (!editing) return;
    const name = skillName(editing.skill.name);
    if (!name) {
      setErr('Bitte gib einen Namen an.');
      return;
    }
    if (skills.some((s, i) => s.name === name && i !== editing.index)) {
      setErr(`Es gibt schon einen Skill „${name}“.`);
      return;
    }
    const next = [...skills];
    const s: Skill = { ...editing.skill, name, source: 'personal' };
    if (editing.index >= 0) next[editing.index] = s;
    else next.push(s);
    await app.updateSettings({ personalSkills: next });
    setEditing(null);
    setErr(null);
  };

  return (
    <section className="settings-section" aria-labelledby="skills-h">
      <h2 id="skills-h" className="section-title">
        Persönliche Skills
      </h2>
      <p className="quiet">Arbeitsanleitungen, die du immer wieder brauchst. Start mit /name.</p>
      {skills.length > 0 && (
        <ul className="plain-list">
          {skills.map((s, i) => (
            <li key={s.name} className="plain-item">
              <span>
                <strong>/{s.name}</strong>
                <span className="quiet"> – {s.description || 'ohne Beschreibung'}</span>
              </span>
              <span className="row-actions is-visible">
                <button type="button" className="quiet-btn" onClick={() => setEditing({ index: i, skill: { ...s } })}>
                  Bearbeiten
                </button>
                <button
                  type="button"
                  className="quiet-btn"
                  onClick={() => {
                    if (confirm(`Skill „${s.name}“ löschen?`)) void app.updateSettings({ personalSkills: skills.filter((_, k) => k !== i) });
                  }}
                >
                  Löschen
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {editing ? (
        <div className="form skill-form">
          <label className="field">
            <span>Name (wird zum Befehl)</span>
            <input value={editing.skill.name} onChange={(e) => setEditing({ ...editing, skill: { ...editing.skill, name: e.target.value } })} placeholder="z. B. angebot-pruefen" />
            {editing.skill.name && <span className="quiet small">Befehl: /{skillName(editing.skill.name)}</span>}
          </label>
          <label className="field">
            <span>Beschreibung (wann passt der Skill?)</span>
            <input value={editing.skill.description} onChange={(e) => setEditing({ ...editing, skill: { ...editing.skill, description: e.target.value } })} placeholder="z. B. Prüft Angebote auf Vollständigkeit und Preise" />
          </label>
          <label className="field">
            <span>Anleitung</span>
            <textarea rows={8} value={editing.skill.content} onChange={(e) => setEditing({ ...editing, skill: { ...editing.skill, content: e.target.value } })} placeholder="Schritt für Schritt: was soll ich tun, worauf achten, wie sieht das Ergebnis aus?" />
          </label>
          {err && <p className="error-text">{err}</p>}
          <div className="kb-actions">
            <button type="button" className="btn btn-primary" onClick={() => void save()}>
              Speichern
            </button>
            <button
              type="button"
              className="btn btn-quiet"
              onClick={() => {
                setEditing(null);
                setErr(null);
              }}
            >
              Abbrechen
            </button>
          </div>
        </div>
      ) : (
        <button type="button" className="quiet-btn" onClick={() => setEditing({ index: -1, skill: { name: '', description: '', content: '', source: 'personal' } })}>
          <Plus size={14} aria-hidden /> Skill anlegen
        </button>
      )}
    </section>
  );
}

function MemorySection() {
  const { data, error, loading, reload } = useAsync(() => app.memoryList(), []);
  const [list, setList] = useState<MemoryEntry[] | null>(null);
  const [edit, setEdit] = useState<{ original?: string; name: string; description: string; content: string } | null>(null);
  const entries = list ?? data ?? [];

  return (
    <section className="settings-section" id="gedaechtnis" aria-labelledby="gedaechtnis-h">
      <h2 id="gedaechtnis-h" className="section-title">
        Gedächtnis
      </h2>
      <p className="quiet">Was ich mir über dich und deine Arbeit gemerkt habe.</p>
      {loading && !data && <p className="quiet">Wird geladen …</p>}
      {error && (
        <p className="error-text">
          {error}{' '}
          <button type="button" className="link" onClick={reload}>
            Erneut versuchen
          </button>
        </p>
      )}
      {data && !entries.length && !edit && <p className="quiet small">Noch leer. Sag zum Beispiel „Merk dir, dass ich Berichte immer mit Quellenangabe möchte.“</p>}
      {entries.length > 0 && (
        <ul className="plain-list">
          {entries.map((m) => (
            <li key={m.name} className="plain-item is-stacked">
              <span>
                <strong>{m.description || m.name}</strong>
                <span className="quiet small"> · {new Date(m.updated).toLocaleDateString('de-DE')}</span>
              </span>
              <span className="memory-content">{m.content}</span>
              <span className="row-actions is-visible">
                <button type="button" className="quiet-btn" onClick={() => setEdit({ original: m.name, name: m.name, description: m.description, content: m.content })}>
                  Bearbeiten
                </button>
                <button
                  type="button"
                  className="quiet-btn"
                  onClick={async () => {
                    try {
                      setList(await app.memoryDelete(m.name));
                    } catch (e) {
                      app.toast((e as Error).message, 'error');
                    }
                  }}
                >
                  Vergessen
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {edit ? (
        <form
          className="form skill-form"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              const name = skillName(edit.name) || `notiz-${Date.now().toString(36)}`;
              if (edit.original && edit.original !== name) await app.memoryDelete(edit.original);
              setList(await app.memorySave({ name, description: edit.description.trim() || edit.content.slice(0, 80), content: edit.content }));
              setEdit(null);
            } catch (err) {
              app.toast((err as Error).message, 'error');
            }
          }}
        >
          <label className="field">
            <span>Kurzname</span>
            <input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder="z. B. berichte-quellen" />
          </label>
          <label className="field">
            <span>Beschreibung</span>
            <input value={edit.description} onChange={(e) => setEdit({ ...edit, description: e.target.value })} />
          </label>
          <label className="field">
            <span>Inhalt</span>
            <textarea rows={4} value={edit.content} onChange={(e) => setEdit({ ...edit, content: e.target.value })} required />
          </label>
          <div className="kb-actions">
            <button type="submit" className="btn btn-primary" disabled={!edit.content.trim()}>
              Speichern
            </button>
            <button type="button" className="btn btn-quiet" onClick={() => setEdit(null)}>
              Abbrechen
            </button>
          </div>
        </form>
      ) : (
        <button type="button" className="quiet-btn" onClick={() => setEdit({ name: '', description: '', content: '' })}>
          <Plus size={14} aria-hidden /> Eintrag hinzufügen
        </button>
      )}
    </section>
  );
}

interface FieldSpec {
  key: string;
  label: string;
  placeholder?: string;
  area?: boolean;
  /** Komma-Liste ↔ string[] */
  list?: boolean;
}

type Item = { name: string; [k: string]: unknown };

/** Liste persönlicher Erweiterungen (Befehle, Agenten, Stile) mit Bearbeiten */
function PersonalList({ id, title, intro, items, fields, empty, onSave }: { id: string; title: string; intro: string; items: Item[]; fields: FieldSpec[]; empty: Item; onSave(list: Item[]): Promise<void> }) {
  const [editing, setEditing] = useState<{ index: number; item: Item } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const val = (it: Item, f: FieldSpec) => (f.list ? ((it[f.key] as string[] | undefined) ?? []).join(', ') : String(it[f.key] ?? ''));
  const set = (f: FieldSpec, v: string) =>
    editing && setEditing({ ...editing, item: { ...editing.item, [f.key]: f.list ? v.split(',').map((x) => x.trim()).filter(Boolean) : v } });

  const save = async () => {
    if (!editing) return;
    const name = skillName(editing.item.name);
    if (!name) return setErr('Bitte gib einen Namen an.');
    if (items.some((s, i) => s.name === name && i !== editing.index)) return setErr(`„${name}“ gibt es schon.`);
    const next = [...items];
    const it = { ...editing.item, name };
    if (editing.index >= 0) next[editing.index] = it;
    else next.push(it);
    await onSave(next);
    setEditing(null);
    setErr(null);
  };

  return (
    <section className="settings-section" id={id} aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`} className="section-title">
        {title}
      </h2>
      <p className="quiet">{intro}</p>
      {items.length > 0 && (
        <ul className="plain-list">
          {items.map((s, i) => (
            <li key={s.name} className="plain-item">
              <span>
                <strong>{id === 'befehle' ? `/${s.name}` : s.name}</strong>
                <span className="quiet"> – {String(s.description ?? '') || 'ohne Beschreibung'}</span>
              </span>
              <span className="row-actions is-visible">
                <button type="button" className="quiet-btn" onClick={() => setEditing({ index: i, item: { ...s } })}>
                  Bearbeiten
                </button>
                <button
                  type="button"
                  className="quiet-btn"
                  onClick={() => {
                    if (confirm(`„${s.name}“ löschen?`)) void onSave(items.filter((_, k) => k !== i));
                  }}
                >
                  Löschen
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {editing ? (
        <div className="form skill-form">
          <label className="field">
            <span>Name</span>
            <input value={editing.item.name} onChange={(e) => setEditing({ ...editing, item: { ...editing.item, name: e.target.value } })} />
            {editing.item.name && id === 'befehle' && <span className="quiet small">Befehl: /{skillName(editing.item.name)}</span>}
          </label>
          {fields.map((f) => (
            <label key={f.key} className="field">
              <span>{f.label}</span>
              {f.area ? <textarea rows={7} value={val(editing.item, f)} placeholder={f.placeholder} onChange={(e) => set(f, e.target.value)} /> : <input value={val(editing.item, f)} placeholder={f.placeholder} onChange={(e) => set(f, e.target.value)} />}
            </label>
          ))}
          {err && <p className="error-text">{err}</p>}
          <div className="kb-actions">
            <button type="button" className="btn btn-primary" onClick={() => void save()}>
              Speichern
            </button>
            <button
              type="button"
              className="btn btn-quiet"
              onClick={() => {
                setEditing(null);
                setErr(null);
              }}
            >
              Abbrechen
            </button>
          </div>
        </div>
      ) : (
        <button type="button" className="quiet-btn" onClick={() => setEditing({ index: -1, item: { ...empty } })}>
          <Plus size={14} aria-hidden /> Hinzufügen
        </button>
      )}
    </section>
  );
}

/** „mein-stil“ → „Mein stil“ (nur als Ersatz, wenn keine Beschreibung da ist) */
function prettyName(name: string): string {
  const t = name.replace(/[-_]+/g, ' ');
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** Auswahl der eingebauten Office-Gestaltung (Word, Excel, PowerPoint) + Übersicht zentraler Firmenvorlagen */
function OfficeDesignSection({ value, onChange }: { value: DesignName | ''; onChange(next: DesignName | ''): void }) {
  const loaded = useAsync(() => app.gateway.officeTemplates().catch(() => ({ templates: [] as OfficeTemplate[] })), []);
  const templates = loaded.data?.templates ?? [];
  const hasStandard = templates.some((t) => t.standard);

  return (
    <section className="settings-section" aria-labelledby="office-gestaltung-h">
      <h2 id="office-gestaltung-h" className="section-title">
        Office-Gestaltung &amp; Vorlagen
      </h2>
      <p className="quiet">
        Wähle deinen bevorzugten Stil für neue Word-, Excel- und PowerPoint-Dateien. Im Chat kannst du jederzeit einen anderen Stil oder eine Firmenvorlage beim Namen nennen (z. B. „im Stil Nordisch“).
      </p>

      {templates.length > 0 && (
        <>
          <h3 className="sub-title">Zentrale Firmenvorlagen</h3>
          <ul className="template-summary">
            {templates.map((t) => (
              <li key={t.id}>
                <strong>{t.name}</strong>
                <span className="quiet small">{t.kind === 'docx' ? 'Word' : 'PowerPoint'}</span>
                {t.standard && <span className="quiet small">· Standard</span>}
                {t.description && <span className="quiet small">· {t.description}</span>}
              </li>
            ))}
          </ul>
          {hasStandard && (
            <p className="quiet small">
              Ist eine zentrale Vorlage als Standard gesetzt, hat sie Vorrang vor der eingebauten Gestaltung – außer du schreibst im Chat „ohne Firmenvorlage“.
            </p>
          )}
        </>
      )}

      <div className="design-grid" role="radiogroup" aria-label="Bevorzugte Office-Gestaltung">
        <button
          type="button"
          role="radio"
          aria-checked={value === ''}
          className={`design-card${value === '' ? ' is-on' : ''}`}
          onClick={() => onChange('')}
        >
          <span className="design-swatch" style={{ background: '#FFFFFF' }} aria-hidden>
            <span className="design-swatch-cover" style={{ background: '#0F2A5F' }}>
              <span className="design-swatch-bar" style={{ background: '#FFFFFF' }} />
            </span>
            <span className="design-swatch-body" style={{ background: '#EFF3FA' }}>
              <span className="design-swatch-lines">
                <span style={{ background: '#0F172A', width: '78%' }} />
                <span style={{ background: '#51607A', width: '56%' }} />
              </span>
              <span className="design-swatch-dots">
                <span style={{ background: '#2563EB' }} />
                <span style={{ background: '#0E9AA7' }} />
                <span style={{ background: '#7C3AED' }} />
              </span>
            </span>
          </span>
          <span className="design-card-head">
            <span className="design-card-name">Automatisch</span>
            <span className="design-card-tag">Standard</span>
          </span>
          <span className="design-card-desc">Firmenvorlage oder „Klar“, sonst frei nach Thema</span>
        </button>

        {DESIGN_CATALOG.map((d) => (
          <button
            key={d.name}
            type="button"
            role="radio"
            aria-checked={value === d.name}
            className={`design-card${value === d.name ? ' is-on' : ''}`}
            onClick={() => onChange(d.name)}
          >
            <span className="design-swatch" style={{ background: `#${d.background}` }} aria-hidden>
              <span className="design-swatch-cover" style={{ background: `#${d.cover}` }}>
                <span className="design-swatch-bar" style={{ background: '#FFFFFF' }} />
              </span>
              <span className="design-swatch-body" style={{ background: `#${d.background}` }}>
                <span className="design-swatch-lines">
                  <span style={{ background: `#${d.text}`, width: '76%' }} />
                  <span style={{ background: `#${d.muted}`, width: '52%' }} />
                </span>
                <span className="design-swatch-dots">
                  <span style={{ background: `#${d.accents[0]}` }} />
                  <span style={{ background: `#${d.accents[1]}` }} />
                  <span style={{ background: `#${d.accents[2]}` }} />
                </span>
              </span>
            </span>
            <span className="design-card-head">
              <span className="design-card-name">{d.label}</span>
              <span className="design-card-tag">{d.dark ? 'Dunkel' : 'Hell'}</span>
            </span>
            <span className="design-card-desc">{d.description}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
