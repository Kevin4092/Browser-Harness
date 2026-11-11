import { BUILTIN_COMMANDS } from '@bh/agent-core';
import { app } from '../state/app';
import { useApp } from '../ui/hooks';

const SHORTCUTS: [string, string][] = [
  ['Enter', 'Nachricht senden'],
  ['Umschalt + Enter', 'Neue Zeile'],
  ['Esc', 'Laufende Aufgabe abbrechen'],
  ['@', 'Datei aus dem Ordner erwähnen'],
  ['/', 'Befehl oder Skill auswählen'],
  ['Pfeiltasten, Tab', 'Vorschlag auswählen und übernehmen'],
  ['Enter in einer Rückfrage', 'Erlauben'],
];

const EXAMPLES = [
  'Fasse die Protokolle der letzten drei Monate zusammen und liste offene Aufgaben auf.',
  'Erstelle aus allen Rechnungen im Ordner Rechnungen eine Excel-Tabelle mit Nummer, Datum und Betrag.',
  'Suche in den Verträgen nach Kündigungsfristen und schreib sie in eine Übersicht.',
  'Benenne alle Fotos nach dem Schema JJJJ-MM-TT_Ort um.',
  'Prüfe das Angebot @Angebote/Angebot_Mueller.docx auf Rechtschreibung und schlage Verbesserungen vor.',
  'Mach aus @notiz.txt ein ordentliches Protokoll als Word-Datei.',
];

export function HelpView() {
  const skills = useApp((s) => s.skills);
  return (
    <main className="page help" aria-labelledby="hilfe-h">
      <h1 id="hilfe-h" className="page-title">
        Hilfe
      </h1>
      <section className="settings-section prose">
        <h2 className="section-title">So funktioniert es</h2>
        <p>Du gibst einen Ordner auf deinem Rechner frei. Ich kann die Dateien darin lesen, durchsuchen und – mit deiner Erlaubnis – ändern, umbenennen oder neue Dateien anlegen. Word, Excel, PDF und PowerPoint lese ich direkt; für Auswertungen und Umbauten nutze ich Python im Browser.</p>
        <p>Vor jeder Änderung zeige ich dir, was sich ändert: eingefügter Text grün unterstrichen, gelöschter Text rot durchgestrichen – wie „Änderungen nachverfolgen“ in Word. Jeder Schritt lässt sich mit „Hierhin zurück“ rückgängig machen; gelöschte Dateien landen im Ordner „.papierkorb“.</p>
        <p>Im Ordner kann eine Datei <strong>ANWEISUNGEN.md</strong> liegen. Was darin steht, beachte ich in jeder Sitzung. Mit /init lege ich sie für dich an.</p>
      </section>

      <section className="settings-section">
        <h2 className="section-title">Beispiele</h2>
        <ul className="help-examples">
          {EXAMPLES.map((e) => (
            <li key={e}>
              <button type="button" className="link" onClick={() => app.insertIntoComposer(e.replace(/@\S+/g, '@'))}>
                {e}
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section className="settings-section">
        <h2 className="section-title">Befehle</h2>
        <table className="table">
          <tbody>
            {BUILTIN_COMMANDS.map((c) => (
              <tr key={c.name}>
                <th scope="row">
                  /{c.name}
                  {c.args ? <span className="quiet"> {c.args}</span> : null}
                </th>
                <td>{c.description}</td>
              </tr>
            ))}
            {skills.map((s) => (
              <tr key={`skill-${s.name}`}>
                <th scope="row">/{s.name}</th>
                <td>Skill: {s.description}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="settings-section">
        <h2 className="section-title">Tastenkürzel</h2>
        <table className="table">
          <tbody>
            {SHORTCUTS.map(([k, v]) => (
              <tr key={k}>
                <th scope="row">
                  <kbd>{k}</kbd>
                </th>
                <td>{v}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="settings-section">
        <h2 className="section-title">Arbeitsweisen</h2>
        <dl className="defs">
          <dt>Planen</dt>
          <dd>Ich sehe mir alles an und lege dir zuerst einen Plan vor. Geändert wird erst nach deiner Freigabe.</dd>
          <dt>Nur lesen</dt>
          <dd>Ich darf lesen und suchen, aber nichts ändern.</dd>
          <dt>Vor Änderungen fragen</dt>
          <dd>Vor jeder Änderung an deinen Dateien fragst du mich frei. Das ist die Voreinstellung.</dd>
          <dt>Änderungen automatisch</dt>
          <dd>Ich ändere selbstständig und frage nur vor dem Löschen. Alles bleibt rückgängig zu machen.</dd>
        </dl>
      </section>

      <section className="settings-section prose">
        <h2 className="section-title">Grenzen</h2>
        <ul>
          <li>Ordner freigeben mit Schreibzugriff geht nur in Microsoft Edge und Google Chrome. In anderen Browsern kannst du einen Ordner hochladen und die Ergebnisse herunterladen.</li>
          <li>Ich kann keine Programme auf deinem Rechner starten: kein git, kein npm, keine installierten Anwendungen. Python und eine nachgebildete Kommandozeile laufen im Browser.</li>
          <li>Systemordner (Windows, Programme, Teile des Benutzerordners) sperrt der Browser. Gib Arbeitsordner frei, nicht das ganze Laufwerk.</li>
          <li>Ich arbeite nur, solange dieser Tab geöffnet ist.</li>
          <li>Gescannte Dokumente ohne Text lese ich per Texterkennung, falls der Server das anbietet.</li>
          <li>Ich kann mich irren. Prüfe wichtige Ergebnisse, bevor du sie weitergibst.</li>
        </ul>
      </section>
    </main>
  );
}
