import { BUILTIN_COMMANDS } from '@bh/agent-core';
import { app } from '../state/app';
import { useApp } from '../ui/hooks';

const SHORTCUTS: [string, string][] = [
  ['Enter', 'Senden – während ich arbeite: einsteuern'],
  ['Strg + Enter', 'Während ich arbeite: erst danach senden'],
  ['Umschalt + Enter', 'Neue Zeile'],
  ['Esc', 'Abbrechen'],
  ['@', 'Datei erwähnen'],
  ['/', 'Befehl wählen'],
];

const EXAMPLES = [
  'Fasse die Protokolle der letzten drei Monate zusammen und liste offene Aufgaben auf.',
  'Erstelle aus allen Rechnungen im Ordner Rechnungen eine Excel-Tabelle mit Nummer, Datum und Betrag.',
  'Suche in den Verträgen nach Kündigungsfristen und schreib sie in eine Übersicht.',
  'Mach aus @notiz.txt ein ordentliches Protokoll als Word-Datei.',
];

/** Die Befehle, die man im Alltag braucht; alle übrigen stehen aufklappbar darunter */
const MAIN_COMMANDS = ['neu', 'plan', 'zurück', 'init', 'ordner', 'prüfen', 'export'];

export function HelpView() {
  const skills = useApp((s) => s.skills);
  const commands = useApp((s) => s.extensions.commands);
  const main = MAIN_COMMANDS.map((n) => BUILTIN_COMMANDS.find((c) => c.name === n)).filter((c) => !!c);
  return (
    <main className="page help" aria-labelledby="hilfe-h">
      <h1 id="hilfe-h" className="page-title">
        Hilfe
      </h1>
      <section className="settings-section prose">
        <h2 className="section-title">So funktioniert es</h2>
        <p>Du gibst einen Ordner frei. Ich lese, durchsuche und bearbeite die Dateien darin – Word, Excel, PDF und PowerPoint.</p>
        <p>Vor jeder Änderung zeige ich dir, was sich ändert, wie „Änderungen nachverfolgen“ in Word. Mit „Hierhin zurück“ machst du jeden Schritt rückgängig.</p>
        <p>Liegt im Ordner eine Datei <strong>ANWEISUNGEN.md</strong>, halte ich mich daran. Mit /init lege ich sie an.</p>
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
        <h2 className="section-title">Arbeitsweisen</h2>
        <dl className="defs">
          <dt>Vor Änderungen fragen</dt>
          <dd>Vor jeder Änderung frage ich dich. Das ist die Voreinstellung.</dd>
          <dt>Nur lesen</dt>
          <dd>Ich lese und suche, ändere aber nichts.</dd>
          <dt>Änderungen automatisch</dt>
          <dd>Ich ändere selbstständig und frage nur vor dem Löschen.</dd>
          <dt>Planen</dt>
          <dd>Ich lege dir zuerst einen Plan vor und ändere erst nach deiner Freigabe.</dd>
        </dl>
      </section>

      <section className="settings-section prose">
        <h2 className="section-title">Während ich arbeite</h2>
        <ul>
          <li><strong>Einsteuern:</strong> Schreib einfach weiter. Ich berücksichtige es beim nächsten Schritt, ohne neu anzufangen.</li>
          <li><strong>Abbrechen:</strong> Esc oder der Stopp-Knopf.</li>
          <li><strong>Neu erzeugen</strong> und <strong>Bearbeiten</strong> starten einen Schritt neu; die alte Fassung bleibt als Version erhalten.</li>
        </ul>
      </section>

      <section className="settings-section">
        <h2 className="section-title">Wichtige Befehle</h2>
        <CommandTable rows={main.map((c) => ({ name: c.name, args: c.args, description: c.description }))} />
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

      <section className="settings-section prose">
        <h2 className="section-title">Grenzen</h2>
        <ul>
          <li>Ordner freigeben geht nur in Microsoft Edge und Google Chrome. In anderen Browsern kannst du einen Ordner hochladen.</li>
          <li>Ich arbeite nur, solange dieser Tab offen ist. Das gilt auch für geplante Aufgaben.</li>
          <li>Programme auf deinem Rechner kann ich nicht starten.</li>
          <li>Ich kann mich irren. Prüfe wichtige Ergebnisse, bevor du sie weitergibst.</li>
        </ul>
      </section>

      <details className="settings-advanced">
        <summary>Alle Befehle</summary>
        <CommandTable
          rows={[
            ...BUILTIN_COMMANDS.map((c) => ({ name: c.name, args: c.args, description: c.description })),
            ...commands.map((c) => ({ name: c.name, args: c.argumentHint, description: c.description })),
            ...skills.map((s) => ({ name: s.name, description: s.description })),
          ]}
        />
      </details>

      <details className="settings-advanced">
        <summary>Für Fortgeschrittene</summary>
        <div className="prose">
          <ul>
            <li><strong>Immer erlauben:</strong> In einer Rückfrage speicherst du eine Regel, danach frage ich dafür nicht mehr. Alle Regeln: /rechte.</li>
            <li><strong>Gedächtnis:</strong> „# Berichte immer mit Quellenangabe“ am Anfang der Eingabe merke ich mir sofort.</li>
            <li><strong>Abzweigen:</strong> „Ab hier abzweigen“ an einer Nachricht startet eine neue Sitzung mit dem bisherigen Gespräch.</li>
            <li><strong>Quellen:</strong> Die Nummern im Text verweisen auf die benutzten Dateien und Webseiten unter der Antwort.</li>
            <li><strong>Temporärer Chat:</strong> wird nicht gespeichert.</li>
            <li><strong>Eigene Befehle, Agenten und Stile</strong> kommen von der Firma, aus dem Ordner (.harness/) oder aus deinen Einstellungen.</li>
            <li><strong>Firmensysteme:</strong> /mcp zeigt angebundene Systeme, /hooks die Prüfskripte.</li>
            <li><strong>Gesprächsspeicher:</strong> /kontext zeigt, was ihn füllt, /komprimieren schafft Platz.</li>
          </ul>
        </div>
      </details>
    </main>
  );
}

function CommandTable({ rows }: { rows: { name: string; args?: string; description: string }[] }) {
  return (
    <table className="table">
      <tbody>
        {rows.map((c, i) => (
          <tr key={`${i}-${c.name}`}>
            <th scope="row">
              /{c.name}
              {c.args ? <span className="quiet"> {c.args}</span> : null}
            </th>
            <td>{c.description}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
