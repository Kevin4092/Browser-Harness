import { BUILTIN_COMMANDS } from '@bh/agent-core';
import { app } from '../state/app';
import { useApp } from '../ui/hooks';

const SHORTCUTS: [string, string][] = [
  ['Enter', 'Nachricht senden – während ich arbeite: einsteuern'],
  ['Strg + Enter (während der Arbeit)', 'Nachricht erst nach Abschluss senden (Warteschlange)'],
  ['Umschalt + Enter', 'Neue Zeile'],
  ['Esc', 'Laufende Aufgabe abbrechen'],
  ['@', 'Datei, Ordner oder Ressource eines Firmensystems erwähnen'],
  ['#', 'Am Anfang der Eingabe: Notiz direkt ins Gedächtnis'],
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
  const commands = useApp((s) => s.extensions.commands);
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
            {commands.map((c) => (
              <tr key={`cmd-${c.name}`}>
                <th scope="row">
                  /{c.name}
                  {c.argumentHint ? <span className="quiet"> {c.argumentHint}</span> : null}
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

      <section className="settings-section prose">
        <h2 className="section-title">Während ich arbeite</h2>
        <ul>
          <li><strong>Einsteuern:</strong> Schreib einfach weiter und drück Enter. Die Nachricht fließt beim nächsten Arbeitsschritt ein („nimm lieber die Zahlen von 2025“), ohne dass ich neu anfange. Im Gespräch ist sie als „eingesteuert“ markiert.</li>
          <li><strong>Nach Abschluss senden:</strong> Mit Strg+Enter wartet die Nachricht, bis die aktuelle Aufgabe fertig ist.</li>
          <li><strong>Abbrechen:</strong> Esc oder der Stopp-Knopf.</li>
          <li><strong>Hintergrundaufgaben:</strong> Lange Python- oder Shell-Läufe starte ich auf Wunsch im Hintergrund („im Hintergrund python: …“). Sie stehen rechts unter Aufgaben, mit letzter Ausgabe und „Abbrechen“; /aufgaben zeigt sie ebenfalls.</li>
          <li><strong>Benachrichtigungen:</strong> In den Einstellungen einschalten – dann meldet sich der Browser, wenn eine Antwort fertig ist oder eine Rückfrage wartet und du gerade in einem anderen Tab bist.</li>
        </ul>
      </section>

      <section className="settings-section prose">
        <h2 className="section-title">Mehr Kontrolle</h2>
        <ul>
          <li><strong>Denkmodus</strong> (Statuszeile oder /denken): automatisch (nur wenn du „denk gründlich nach“ schreibst), an oder aus. Den Denkprozess kannst du über jeder Antwort aufklappen.</li>
          <li><strong>Immer erlauben:</strong> In einer Rückfrage speicherst du eine Regel wie „Write(Berichte/**)“ für diesen Ordner (in .harness/einstellungen.json) oder für dich überall. Danach frage ich dafür nicht mehr. Alle Regeln: /rechte oder Einstellungen.</li>
          <li><strong>Eigene Befehle, Agenten und Stile</strong> kommen von der Firma, aus dem Ordner (.harness/befehle, .harness/agenten, .harness/stile) oder aus deinen Einstellungen. Übersicht mit /befehle und /agenten.</li>
          <li><strong>Hooks</strong> sind Prüfskripte der Firma oder des Ordners, z. B. nach dem Schreiben einer CSV-Datei. Was sie melden, erscheint als leise Zeile im Gespräch; /hooks listet sie.</li>
          <li><strong>Firmensysteme (MCP):</strong> /mcp zeigt Werkzeuge, Ressourcen und Prompts. Ressourcen erwähnst du mit @system:adresse, Prompts startest du wie Befehle.</li>
          <li><strong>Kontext:</strong> /kontext zeigt, was den Platz im Gespräch belegt; /komprimieren schafft Platz.</li>
          <li><strong>Abzweigen:</strong> /abzweigen oder „Ab hier abzweigen“ an einer deiner Nachrichten beginnt eine neue Sitzung mit dem bisherigen Gespräch – die alte bleibt unverändert.</li>
          <li><strong>Prüfen und Exportieren:</strong> /prüfen lässt mich alle Änderungen dieser Sitzung kontrollieren, /export lädt das Gespräch als Markdown-Datei herunter.</li>
          <li><strong>#-Notiz:</strong> „# Berichte immer mit Quellenangabe“ landet sofort im Gedächtnis, ohne Modellaufruf.</li>
        </ul>
      </section>

      <section className="settings-section prose">
        <h2 className="section-title">Antworten, Versionen und Quellen</h2>
        <ul>
          <li><strong>Neu erzeugen</strong> unter einer Antwort und <strong>Bearbeiten</strong> an deiner Nachricht starten den Schritt neu. Die bisherige Fassung bleibt als Version erhalten; mit ‹ 2/3 › an deiner Nachricht wechselst du zwischen den Versionen. Hat die alte Antwort Dateien geändert, frage ich vorher, ob ich diese Änderungen zurücknehmen soll. Beim Wechseln der Version bleiben die Dateien, wie sie sind.</li>
          <li><strong>Quellen</strong>: Unter jeder Antwort stehen die Dateien, Wissenseinträge und Webseiten, die ich benutzt habe. Nummern im Text verweisen darauf; ein Klick öffnet die Datei an der Stelle, den Wissenseintrag oder die Webseite.</li>
          <li><strong>Diagramme und Formeln</strong>: Mermaid-Diagramme, Formeln (z. B. $a^2+b^2=c^2$) und HTML-/SVG-Vorschauen werden direkt angezeigt. HTML läuft abgeschottet in einem eigenen Rahmen.</li>
          <li><strong>Bilder</strong>: Wenn der Server es anbietet, erzeuge ich Bilder („male ein Bild von …“) und lege sie im Ordner ab.</li>
        </ul>
      </section>

      <section className="settings-section prose">
        <h2 className="section-title">Sitzungen, Assistenten, Sprache</h2>
        <ul>
          <li><strong>Ordnung</strong>: Sitzungen lassen sich anheften, in Ordner ziehen und archivieren (Menü ⋯ an der Sitzung). Die Suche findet auch Wörter im Gesprächsinhalt.</li>
          <li><strong>Temporärer Chat</strong>: wird nicht gespeichert und nichts landet im Gedächtnis. Gut für schnelle oder vertrauliche Fragen.</li>
          <li><strong>Assistenten</strong> sind der Agent mit eigener Rolle, festen Wissenssammlungen und ausgewählten Werkzeugen. Auswahl oben im Chat oder auf der Startseite; eigene legst du unter „Assistenten“ an.</li>
          <li><strong>Sprechen</strong>: Mit dem Mikrofon-Knopf diktierst du; der Text landet in der Eingabe. Im Sprachmodus (Einstellungen) wird sofort gesendet und die Antwort vorgelesen. Vorlesen nutzt den Firmenserver oder eine lokale deutsche Stimme – nie Online-Stimmen.</li>
        </ul>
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
