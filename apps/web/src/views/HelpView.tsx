import { BUILTIN_COMMANDS } from '@bh/agent-core';
import { Signpost } from '@phosphor-icons/react';
import { app } from '../state/app';
import { startTour } from '../state/features/tour';
import { PALETTE_SHORTCUT, useApp } from '../ui/hooks';

const SHORTCUTS: [string, string][] = [
  ['Enter', 'Nachricht senden – während ich arbeite: einsteuern'],
  ['Strg + Enter (während der Arbeit)', 'Nachricht erst nach Abschluss senden (Warteschlange)'],
  ['Umschalt + Enter', 'Neue Zeile'],
  ['Esc', 'Laufende Aufgabe abbrechen'],
  ['@', 'Datei, Ordner oder Ressource eines Firmensystems erwähnen'],
  ['#', 'Am Anfang der Eingabe: Notiz direkt ins Gedächtnis'],
  ['/', 'Befehl oder Skill auswählen'],
  ['Pfeiltasten, Tab', 'Vorschlag auswählen und übernehmen'],
  [PALETTE_SHORTCUT, 'Suchen und springen: Sitzungen, Assistenten, Befehle, Dateien und Aktionen'],
  ['Umschalt + Enter in „Suchen und springen“', 'Gefundene Datei mit @ in die Eingabe setzen'],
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
        <p>
          <button type="button" className="btn btn-quiet" onClick={() => startTour()}>
            <Signpost size={18} aria-hidden /> Rundgang wiederholen
          </button>
        </p>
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
        <h2 className="section-title">Dateien anhängen</h2>
        <ul>
          <li><strong>Von außerhalb:</strong> Mit dem Knopf „Anhängen“, durch Ziehen oder Einfügen gibst du mir Dateien, die nicht in deinem Ordner liegen, auch ganz ohne Ordner. Höchstens 5 pro Nachricht, je bis 25 MB.</li>
          <li><strong>Nur zum Lesen:</strong> Zum Bearbeiten lege die Datei in deinen Ordner. Der gelesene Text geht mit deiner Nachricht an den Modellserver und bleibt in der Sitzung.</li>
          <li><strong>Lange Dateien</strong> lese ich nur am Anfang; das sage ich dann. Aus gescannten PDFs gewinne ich beim Anhängen keinen Text. Bilder sehe ich direkt, wenn das Modell das kann, sonst per Texterkennung, falls der Server sie anbietet.</li>
          <li><strong>Aus deinem Ordner:</strong> Ziehst du in Edge oder Chrome eine Datei aus dem freigegebenen Ordner herein, erwähne ich sie mit @, statt sie anzuhängen.</li>
        </ul>
      </section>

      <section className="settings-section prose">
        <h2 className="section-title">Antworten speichern und drucken</h2>
        <ul>
          <li><strong>Speichern</strong> unter einer Antwort: „Als Word-Dokument“, „Als PDF“ oder „Drucken …“. Quellenverweise werden zu Nummern mit einer Liste „Quellen“.</li>
          <li>In Word und PDF erscheinen Diagramme und Formeln als Text, und das PDF ersetzt manche Sonderzeichen. Für das Abbild wählst du „Drucken …“ und dort „Als PDF speichern“.</li>
        </ul>
      </section>

      <section className="settings-section prose">
        <h2 className="section-title">Rückmeldung zu Antworten</h2>
        <ul>
          <li><strong>Daumen</strong> unter der letzten Antwort eines Auftrags: Daumen hoch zählt sofort. Beim Daumen runter fragt ein Feld, was nicht gepasst hat; der Grund ist freiwillig, gesendet wird mit „Senden“.</li>
          <li><strong>Gezählt</strong> werden nur Tag, Modell, Wertung und Grund – ohne deinen Namen und ohne Inhalte.</li>
          <li><strong>Frage und Antwort</strong> gehen nur mit, wenn du das Häkchen setzt (es ist aus). Das Häkchen gibt es nur, wenn deine Organisation das Einreichen eingeschaltet hat. Vorher siehst du genau, was gesendet wird, auch die Namen der benutzten Werkzeuge. Deine Dateien und die Eingaben der Werkzeuge gehen nicht mit; zitiert die Antwort aus einer Datei, geht dieses Zitat aber mit, so wie in der Vorschau zu sehen. Die Administratoren können den Fall lesen; nach einer festgelegten Frist wird er gelöscht. Nach einem Daumen hoch geht das über „Als gutes Beispiel einreichen“.</li>
          <li>Eine gesendete Rückmeldung lässt sich nicht zurücknehmen.</li>
        </ul>
      </section>

      <section className="settings-section prose">
        <h2 className="section-title">Sitzung weitergeben</h2>
        <ul>
          <li><strong>Weitergeben:</strong> Menü ⋯ an der Sitzung → „Weitergeben …“ oder /export. „Zum Weiterarbeiten (Sitzungsdatei)“ lässt sich importieren, „Zum Lesen (Markdown)“ öffnet jeder Editor.</li>
          <li>Es gibt keinen Link: Du lädst eine Datei herunter und schickst sie selbst. Sie enthält das Gespräch im Klartext.</li>
          <li><strong>Arbeitsschritte:</strong> In der Sitzungsdatei sind sie nur dabei, wenn du „Arbeitsschritte mitgeben“ ankreuzt (es ist aus). Ohne sie fehlen auch Zusammenfassungen des Verlaufs und eingebundene Ressourcen. Die Markdown-Datei enthält sie immer, mit gekürzten Ergebnissen. Sie können Inhalte gelesener Dateien enthalten.</li>
          <li><strong>Angehängte Dateien:</strong> Ihr Text gehört zu deiner Nachricht und steht in der Sitzungsdatei, auch ohne Arbeitsschritte.</li>
          <li><strong>Importieren:</strong> „Sitzung importieren“ (Symbol bei den Sitzungen in der Seitenleiste) oder über {PALETTE_SHORTCUT}. Der bisherige Verlauf erscheint als reiner Text ohne Formatierung. Beim Import wird nichts ausgeführt, und die Dateien, um die es ging, kommen nicht mit.</li>
        </ul>
      </section>

      <section className="settings-section prose">
        <h2 className="section-title">Suchen und springen, Tageskontingent</h2>
        <ul>
          <li><strong>Suchen und springen</strong> ({PALETTE_SHORTCUT} oder der Knopf in der Seitenleiste): Tipp ein paar Buchstaben und wähle mit Pfeiltasten und Enter eine Sitzung, einen Assistenten, einen Befehl, eine Datei oder eine Aktion.</li>
          <li><strong>Tageskontingent:</strong> Hat die Firma eine Tagesgrenze eingerichtet, steht unter der Eingabe, wie viel heute noch übrig ist; /kosten nennt die Zahlen. Wird es knapp, weise ich dich darauf hin. Ist es aufgebraucht, geht es am nächsten Tag weiter.</li>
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
          <li><strong>Prüfen:</strong> /prüfen lässt mich alle Änderungen dieser Sitzung kontrollieren.</li>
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
