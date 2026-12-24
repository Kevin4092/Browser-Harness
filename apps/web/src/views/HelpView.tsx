import { Signpost } from '@phosphor-icons/react';
import { BUILTIN_COMMANDS } from '@bh/agent-core';
import { app } from '../state/app';
import { startTour } from '../state/features/tour';
import { PALETTE_SHORTCUT, useApp } from '../ui/hooks';

const SHORTCUTS: [string, string][] = [
  ['Enter', 'Senden – während ich arbeite: einsteuern'],
  ['Strg + Enter', 'Während ich arbeite: erst danach senden'],
  ['Umschalt + Enter', 'Neue Zeile'],
  ['Esc', 'Abbrechen'],
  ['@', 'Datei erwähnen'],
  ['/', 'Befehl wählen'],
  [PALETTE_SHORTCUT, 'Suchen und springen'],
];

const EXAMPLES = [
  'Fasse die Protokolle der letzten drei Monate zusammen und liste offene Aufgaben auf.',
  'Erstelle aus allen Rechnungen im Ordner Rechnungen eine Excel-Tabelle mit Nummer, Datum und Betrag.',
  'Suche in den Verträgen nach Kündigungsfristen und schreib sie in eine Übersicht.',
  'Mach aus @notiz.txt ein ordentliches Protokoll als Word-Datei.',
  'Vergleiche die beiden Vertragsfassungen und erkläre mir die Unterschiede.',
  'Prüfe die E-Rechnungen im Ordner Eingang und schreib sie in eine Excel-Liste.',
  'Geh alle Mietverträge einzeln durch und liste Mieter, Miete und Vertragsende auf.',
  'Kommentiere in @vertrag.docx die Stellen, die ich nachverhandeln sollte.',
  'Trag die Kündigungsfristen aus den Verträgen in eine Kalenderdatei für Outlook ein.',
  'Führe alle PDFs im Ordner zu einer Datei mit Seitenzahlen zusammen.',
];

/** Die Befehle, die man im Alltag braucht; alle übrigen stehen aufklappbar darunter */
const MAIN_COMMANDS = ['neu', 'plan', 'zurück', 'init', 'ordner', 'recherche', 'prüfen', 'export'];

export function HelpView() {
  const skills = useApp((s) => s.skills);
  const commands = useApp((s) => s.extensions.commands);
  const editor = useApp((s) => !!s.config?.features.officeEditor);
  const hasBrowser = useApp((s) => !!s.config?.features.serverBrowser);
  const hasTemplate = useApp((s) => !!s.config?.templates?.some((t) => t.standard));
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
        {hasTemplate && <p>Neue Word- und PowerPoint-Dateien bekommen die Vorlage, die deine Administratoren hinterlegt haben.</p>}
        <p>Bringt ein Ordner eigene Erlaubnisse oder Skripte mit, zeige ich sie dir und frage, ob du ihm vertraust. Auch bevor ich eine Internetadresse öffne, die ich weder von dir noch aus einer Suche habe, frage ich.</p>
        <p>Liegt im Ordner eine Datei <strong>ANWEISUNGEN.md</strong>, halte ich mich daran. Mit /init lege ich sie an.</p>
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

      {editor ? (
        <section className="settings-section prose">
          <h2 className="section-title">Word, Excel und PowerPoint neben dem Chat</h2>
          <p>Docx-, xlsx- und pptx-Dateien öffnen sich rechts neben dem Chat im Editor. Du kannst dort selbst tippen. Gespeichert wird von selbst, direkt in deinen Ordner.</p>
          <p>Markiere Text oder Zellen und schreib mir, was sich ändern soll. Die Stelle geht mit deiner Nachricht mit. Meine Änderungen machst du im Editor mit Strg + Z rückgängig.</p>
          <p>Mit „Als PDF“ über dem Dokument lädst du es als PDF herunter. Für mehrere Dateien sag zum Beispiel: „Speichere alle Angebote als PDF“.</p>
          <p>Ändert ein anderes Programm die Datei, während du ungespeicherte Änderungen hast, fragt die Ansicht, welche Fassung bleibt.</p>
        </section>
      ) : (
        <section className="settings-section prose">
          <h2 className="section-title">Live-Ansicht</h2>
          <p>Arbeite ich an einer Word-, Excel- oder PowerPoint-Datei, erscheint sie neben dem Chat. Geändertes ist markiert, und die Ansicht springt an die Stelle. Excel-Formeln rechne ich gleich mit.</p>
          <p>Markiere Text oder Zellen und wähle „Dazu schreiben“, dann weiß ich, welche Stelle du meinst. Zum Tippen im Dokument öffnest du es wie gewohnt in Office. Die Ansicht ist nah am Original, aber nicht in jedem Detail gleich; Diagramme zeigt sie nicht.</p>
        </section>
      )}

      <section className="settings-section prose">
        <h2 className="section-title">Vorschau größer machen</h2>
        <p>Zieh den Rand zwischen Chat und Vorschau, um sie breiter oder schmaler zu machen. Die Breite merke ich mir, ein Doppelklick auf den Rand setzt sie zurück. „Groß ansehen“ zeigt die Datei über die ganze Fläche, mit Escape geht es zurück.</p>
      </section>

      {hasBrowser && (
        <section className="settings-section prose">
          <h2 className="section-title">Webseiten: der Browser neben dem Chat</h2>
          <p>Im Seitenbereich gibt es den Reiter „Browser“. Er läuft auf dem Server der Firma; du siehst die Seite live und bedienst sie mit Maus und Tastatur. Anmelden musst du dich darin selbst. Mit „Beenden“ werden Anmeldungen und Cookies gelöscht.</p>
          <p>Ich kann freigegebene Seiten lesen, ausfüllen und formatierten Text hineinschreiben, zum Beispiel: „Trag die Daten aus diesem Ticket in die Maske im anderen Tab ein“ oder „Schreib auf der aktuellen Wiki-Seite eine Anleitung“.</p>
          <p>Vor Speichern, Senden, Löschen oder Bestätigen frage ich immer. Solange ein Anmeldefeld zu sehen ist, bleibt der Tab für mich gesperrt, und mit „Für den Agenten freigegeben“ entscheidest du je Tab, ob ich ihn überhaupt sehe.</p>
          <p>Aus dem Livebild kommst du mit der Tastatur wieder heraus, indem du zweimal Escape drückst. Herunter- und Hochladen von Dateien geht dort noch nicht.</p>
        </section>
      )}

      <section className="settings-section prose">
        <h2 className="section-title">Tiefe Recherche</h2>
        <p>
          Schreib <strong>/recherche</strong> und deine Frage, oder sag „recherchiere gründlich …“. Ich lege dir zuerst einen Plan vor: Teilfragen, Quellen und die Suchanfragen, die ins Web gehen. Du kannst ihn ändern, starten oder ablehnen.
        </p>
        <p>Dann suche und lese ich in Runden. Jede Angabe braucht ein wörtliches Zitat, das in der Quelle wirklich steht; was sich nicht belegen lässt, fällt weg oder ist gekennzeichnet. Am Ende steht ein Bericht mit nummerierten Quellen im Ordner „Recherchen“ und eine Kurzfassung im Chat.</p>
        <p>Das läuft im Hintergrund, du kannst weiterschreiben. Unter der Verlaufszeile und bei den Hintergrundaufgaben kannst du „Jetzt abschließen“ oder „Abbrechen“. Eine abgebrochene Recherche setzt <strong>/recherche weiter</strong> fort. Mit <strong>/recherche kurz:</strong> oder <strong>gründlich:</strong> stellst du den Aufwand ein.</p>
        <p>Der Bericht kann trotzdem irren: Prüfe wichtige Aussagen an der verlinkten Quelle.</p>
      </section>

      <section className="settings-section prose">
        <h2 className="section-title">Serienbriefe</h2>
        <p>Schreib in deine Word-Vorlage Platzhalter in doppelten geschweiften Klammern, zum Beispiel {'{{Nachname}}'}. Leg eine Excel- oder CSV-Tabelle dazu, deren Überschriften genauso heißen.</p>
        <p>Sag mir dann, welche Vorlage und welche Tabelle ich nehmen soll. Für jede Zeile entsteht eine eigene Datei. Word-Seriendruckfelder und PDF-Formulare gehen auch.</p>
      </section>

      <section className="settings-section prose">
        <h2 className="section-title">Viele Dateien, E-Rechnungen und Scans</h2>
        <p>
          <strong>Viele Dateien:</strong> Sag „geh alle Dateien einzeln durch“. Jede bekommt einen eigenen Durchgang, das Ergebnis steht in einer Excel-Tabelle. Brichst du ab oder gibt es Fehler, mache ich beim nächsten Mal nur mit dem Rest weiter. Den Stand speichere ich im Ordner .harness/stapel.
        </p>
        <p>
          <strong>E-Rechnungen:</strong> XRechnung und ZUGFeRD lese ich mit den genauen Werten aus und prüfe Summen, Umsatzsteuer, Pflichtangaben und IBAN. Eine amtliche Prüfung ersetzt das nicht.
        </p>
        <p>
          <strong>Scans:</strong> Auf Wunsch lege ich den erkannten Text unsichtbar in eine Kopie des PDFs. Danach kannst du darin suchen. Die Seite stimmt, die Markierung liegt nur ungefähr richtig.
        </p>
        <p>
          <strong>Termine:</strong> Fristen speichere ich als Kalenderdatei, die du in Outlook importierst. Prüfe berechnete Fristen, bevor du dich darauf verlässt.
        </p>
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

      <section className="settings-section prose">
        <h2 className="section-title">Projekte und Sitzungen</h2>
        <p>Ein Projekt ist der Ordner, in dem ich arbeite. Oben links wechselst du es; darunter stehen seine Sitzungen und Dateien. Ein Gespräch bleibt bei seinem Projekt, beim Wechsel beginnt ein neues.</p>
        <p>Über das Menü ⋯ neben „Sitzungen“ zeigst du alle Projekte, legst Gruppen an oder öffnest das Archiv.</p>
      </section>

      <section className="settings-section prose">
        <h2 className="section-title">Dateien ins Wissen übernehmen</h2>
        <p>Unter „Wissen“ ziehst du PDF-, Office-, E-Mail- und Textdateien in eine Sammlung oder wählst „Dateien hochladen“. Ich übernehme den Text, nicht die Datei selbst. Lange Dokumente werden zu mehreren Einträgen, bei PDFs mit Seitenangabe.</p>
        <p>Eine geänderte Datei lädst du einfach noch einmal hoch und wählst „Ersetzen“. Der Tab muss offen bleiben, bis alles übernommen ist.</p>
      </section>

      <section className="settings-section prose">
        <h2 className="section-title">Anhängen, speichern, weitergeben</h2>
        <ul>
          <li><strong>Anhängen:</strong> Dateien von außerhalb deines Ordners gibst du mir mit „Anhängen“, durch Ziehen oder Einfügen. Ich lese sie nur; zum Bearbeiten lege sie in den Ordner.</li>
          <li><strong>Speichern:</strong> Unter jeder Antwort sicherst du sie als Word-Dokument oder PDF, oder du druckst sie.</li>
          <li><strong>Weitergeben:</strong> Über das Menü ⋯ an der Sitzung oder /export lädst du sie als Datei herunter. Kollegen öffnen sie mit „Sitzung importieren“.</li>
          <li><strong>Rückmeldung:</strong> Der Daumen unter einer Antwort zählt ohne deinen Namen und ohne Inhalte.</li>
          <li><strong>Suchen und springen</strong> ({PALETTE_SHORTCUT}) findet Sitzungen, Assistenten, Befehle, Dateien und Aktionen.</li>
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
        <summary>Was beim Anhängen, Weitergeben und Rückmelden mitgeht</summary>
        <div className="prose">
          <ul>
            <li><strong>Anhänge:</strong> Höchstens 5 pro Nachricht, je bis 25 MB. Der gelesene Text geht mit deiner Nachricht an den Modellserver und bleibt in der Sitzung. Lange Dateien lese ich nur am Anfang; das sage ich dann. Aus gescannten PDFs gewinne ich beim Anhängen keinen Text.</li>
            <li><strong>Bilder</strong> sehe ich direkt, wenn das Modell das kann, sonst per Texterkennung, falls der Server sie anbietet.</li>
            <li><strong>Word und PDF:</strong> Diagramme und Formeln erscheinen als Text. Für das genaue Abbild wählst du „Drucken …“ und dort „Als PDF speichern“.</li>
            <li><strong>Sitzungsdatei:</strong> Sie enthält das Gespräch im Klartext, auch den Text angehängter Dateien. Arbeitsschritte sind nur dabei, wenn du „Arbeitsschritte mitgeben“ ankreuzt. Die Markdown-Datei enthält sie immer, mit gekürzten Ergebnissen; darin können Inhalte gelesener Dateien stehen.</li>
            <li><strong>Import:</strong> Der bisherige Verlauf erscheint als reiner Text. Ausgeführt wird nichts, und die Dateien, um die es ging, kommen nicht mit.</li>
            <li><strong>Rückmeldung:</strong> Gezählt werden nur Tag, Modell, Wertung und Grund. Frage und Antwort gehen nur mit, wenn du das Häkchen setzt und deine Organisation das Einreichen eingeschaltet hat. Vorher siehst du genau, was gesendet wird. Die Administratoren können den Fall lesen; nach einer festgelegten Frist wird er gelöscht. Zurücknehmen lässt sich eine Rückmeldung nicht.</li>
          </ul>
        </div>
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
            <li><strong>Tageskontingent:</strong> Hat die Firma eine Tagesgrenze eingerichtet, steht unter der Eingabe, wie viel heute noch übrig ist; /kosten nennt die Zahlen.</li>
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
