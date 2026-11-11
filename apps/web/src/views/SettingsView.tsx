import { MODE_LABELS, type MemoryEntry, OUTPUT_STYLE_LABELS, type OutputStyle, type PermissionMode } from '@bh/agent-core';
import type { Skill } from '@bh/model-client';
import { Desktop, Moon, Plus, Sun } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import { skillName, type Theme } from '../agent/stores/settings';
import { app } from '../state/app';
import { useApp, useAsync } from '../ui/hooks';
import { MODE_DESCRIPTIONS } from '../ui/StatusBar';

const STYLE_DESCRIPTIONS: Record<OutputStyle, string> = {
  standard: 'Sachlich und vollständig.',
  kurz: 'Nur das Nötigste, Ergebnisse als knappe Liste.',
  erklaerend: 'Erklärt Schritte und Ergebnisse ausführlich, ohne Fachbegriffe.',
};

export function SettingsView() {
  const settings = useApp((s) => s.settings);
  const config = useApp((s) => s.config);
  const remoteOk = useApp((s) => s.settingsRemoteOk);
  const user = useApp((s) => s.user);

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
          <legend className="field-legend">Wie viel darf ich ohne Rückfrage tun? (für neue Sitzungen)</legend>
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
        <p className="quiet small">Löschen frage ich immer nach; gelöschte Dateien landen im Ordner „.papierkorb“. Den Planmodus schaltest du pro Sitzung mit /plan ein.</p>

        <fieldset className="radio-group">
          <legend className="field-legend">Ausgabestil</legend>
          {(Object.keys(OUTPUT_STYLE_LABELS) as OutputStyle[]).map((s) => (
            <label key={s} className={`choice${settings.outputStyle === s ? ' is-on' : ''}`}>
              <input type="radio" name="style" checked={settings.outputStyle === s} onChange={() => void app.updateSettings({ outputStyle: s })} />
              <span>
                <span className="choice-label">{OUTPUT_STYLE_LABELS[s]}</span>
                <span className="choice-desc">{STYLE_DESCRIPTIONS[s]}</span>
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
              <Icon size={18} weight="bold" aria-hidden /> {label}
            </button>
          ))}
        </div>
      </section>

      <Instructions />
      <PersonalSkills />
      <MemorySection />

      <section className="settings-section" aria-labelledby="datenschutz-h">
        <h2 id="datenschutz-h" className="section-title">
          Datenschutz
        </h2>
        <div className="prose">
          <p>Deine Dateien bleiben auf deinem Rechner. Zum Modell gehen nur die Inhalte, die ich für eine Aufgabe lese – und zwar ausschließlich an den Modellserver der Firma, nicht an Cloud-Dienste.</p>
          <p>Der Server protokolliert keine Inhalte, nur Metadaten wie Zeitpunkt, Anzahl der Token und welche Werkzeuge genutzt wurden. Statistiken werden nur zusammengefasst ausgewertet, nicht pro Person.</p>
          <p>Sitzungen, Sicherungskopien und der Suchindex liegen in diesem Browser. Persönliche Anweisungen, Skills und das Gedächtnis werden zusätzlich auf dem Firmenserver gespeichert, damit sie auf jedem Rechner gelten.</p>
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
      <p className="quiet">Gelten in allen Sitzungen, zusätzlich zu den Vorgaben der Firma und den Hinweisen im Ordner (ANWEISUNGEN.md).</p>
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
      <p className="quiet">Arbeitsanleitungen, die du immer wieder brauchst. Du startest sie mit /name, oder ich lade sie selbst, wenn die Beschreibung passt.</p>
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
          <Plus size={14} weight="bold" aria-hidden /> Skill anlegen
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
      <p className="quiet">Was ich mir über dich und deine Arbeit gemerkt habe – sitzungsübergreifend. Du kannst Einträge ändern oder löschen.</p>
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
          <Plus size={14} weight="bold" aria-hidden /> Eintrag hinzufügen
        </button>
      )}
    </section>
  );
}
