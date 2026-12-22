# Alltagsfunktionen: Entwurf und Umsetzungsplan

> Arbeitsdokument aus der Entwicklung, inzwischen umgesetzt. Zeilenangaben und Abläufe sind nicht mehr aktuell.

Stand: 2026-11-28. Bezug: `PLAN.md` (Abschnitte 1 und 8), `DESIGN.md`. Zeilenangaben gelten für Commit `7827906`.

## 1. Absicht

Sieben Funktionen, die im Büroalltag fehlen: Dateien von außerhalb anhängen (1), Sitzung weitergeben (2),
Rückmeldung zu Antworten (4), eigenes Tageskontingent sehen (5), Rundgang beim ersten Start (6),
Befehlspalette (7), Antwort als Word/PDF speichern und drucken (8).

**Ziele**

- Jede Funktion ist ohne Schulung bedienbar, deutsch, im Kreide-Stil, und geht auch im Modus „ohne Ordner“.
- Das Gateway speichert weiterhin keine Inhalte. Einzige Ausnahme: ein Fall, den der Nutzer per Häkchen einreicht (4).
- Keine neue Abhängigkeit, kein CDN, CSP (`apps/gateway/src/app.ts:35-52`) bleibt unverändert.
- Die Arbeit lässt sich nach einem gemeinsamen Vorlauf parallel umsetzen.

**Nicht-Ziele**

- Wiederkehrende Aufgaben (Punkt 3 der Liste): zurückgestellt, weil der Ablageort offen ist.
- Kein Freigabelink, keine Sitzungen auf dem Gateway, keine Zusammenarbeit in Echtzeit.
- Angehängte Fremddateien werden gelesen, nicht bearbeitet. Wer bearbeiten will, legt die Datei in den Ordner.
- Keine Auswertung je Person, auch nicht für Administratoren.
- Keine Komponententests im Browser: Vitest läuft in Node (`vitest.config.ts:4-5`), Logik kommt deshalb in reine Funktionen.

## 2. Gemeinsame Regeln

- **Neue Dateien statt große Dateien.** Die Logik je Funktion liegt in eigenen Modulen
  (`apps/web/src/state/features/*.ts`, `apps/web/src/ui/features/*.tsx`, `apps/web/src/agent/features/*.ts`,
  `apps/gateway/src/<name>.ts`, `apps/web/src/styles/feature-<name>.css`). `app.ts`, `runtime.ts`, `protocol.ts`,
  `Conversation.tsx` bekommen nur dünne Nahtstellen, und zwar einmal, im Vorlauf (AP0).
- Texte in Du-Form, sachlich, ohne Emojis. Symbole: Phosphor Regular. Farben nur über Tokens.
- Dialoge über `ui/Dialog.tsx`, Menüs über `ui/ActionMenu.tsx`, Hinweise über `app.toast`/`app.notice`.

## 3. Funktionen

### 3.1 Dateien von außerhalb anhängen (Nr. 1)

**Heute.** `Composer.tsx:275-291`: Bilder gehen als Bild mit, alle anderen Dateien werden nur über den Namen im
Ordner gesucht (`:287`); passt keiner, kommt eine Warnung (`:289`). Ein fremdes `Angebot.pdf` wird so still durch die
gleichnamige Ordnerdatei ersetzt. Der Dateiknopf nimmt nur Bilder (`:407-419`), Einfügen ebenso (`:255-261`).

**Ansätze**

- A: Text im Worker gewinnen und als markierten Block an die Nachricht hängen. Geht ohne Ordner und während der Arbeit; nur lesen.
- B: Zusätzlicher Speicher-Ordner „Anhänge“ im `MountFs`. Bearbeitbar, aber ab zwei Ordnern bekommen alle Pfade ein Präfix
  (`packages/fs/src/mount.ts:38-49`), alte Pfade der Sitzung brechen; Einbinden verlangt Leerlauf (`runtime.ts:463`).

**Wahl: A.**

**Entwurf**

- Herkunft bestimmen (`resolveDropped`): Im Drop-Ereignis synchron `item.getAsFileSystemHandle()` holen (Chromium), dann für
  jeden nativ eingebundenen Ordner `ordnerHandle.resolve(dateiHandle)`. Treffer: `@`-Erwähnung mit dem echten Pfad.
  Kein Treffer oder kein Handle (Firefox, Upload-, Demo-Ordner, Dateiknopf, Einfügen): **immer Anhang**. Der Namensvergleich entfällt.
  Ordner-Handles kommen aus `state.recent` (wie `app.ts:896`).
- Neuer Worker-Aufruf `extractUpload` (siehe AP0) nutzt `documents.detect/extract` wie `runtime.ts:967-981`, Bilder ohne
  Bildmodell über OCR, falls eingerichtet. Der Puffer wird übertragen wie bei `uploadFolder` (`app.ts:551`).
- Nachricht: getippter Text bleibt `display` (Mechanik wie `app.ts:960-965`), an den Inhalt kommt je Datei
  `<anhang name="…" art="pdf" gekuerzt="ja|nein">…</anhang>`. Im Inhalt wird `</anhang` entschärft, der Name bereinigt.
- Grenzen: höchstens 5 Anhänge, 25 MB je Datei, 60 000 Zeichen je Anhang, zusammen höchstens die Hälfte des
  Kontextfensters (`contextWindow`, Zeichen ÷ 3,5). Darüber wird gekürzt und es steht am Anhang.
- Oberfläche: Knopf heißt „Anhängen“ (Büroklammer) und nimmt alle Dateien. Unter dem Eingabefeld Kärtchen mit Name, Art,
  „wird gelesen …“ und X. In der gesendeten Nachricht erscheinen dieselben Kärtchen (aus dem Inhalt abgeleitet).
- Texte: „Angebot.pdf angehängt (12 Seiten).“ / „Angebot.pdf ist lang, ich lese nur den Anfang.“ /
  „Aus Angebot.pdf lässt sich kein Text gewinnen (vermutlich ein Scan).“ / Hinweis am Kärtchen: „Nur zum Lesen. Zum
  Bearbeiten lege die Datei in deinen Ordner.“
- Nachricht bearbeiten: `runtime.editAndResend` (`runtime.ts:563`) hängt die Anhang-Blöcke der alten Fassung wieder an.

**Grenzfälle.** Leere Datei, unbekanntes Binärformat (ablehnen mit Grund), mehrere gleichnamige Anhänge (Name bekommt
„(2)“), Senden während Extraktion (Senden wartet), Einsteuern während der Arbeit (erlaubt), temporärer Chat (bleibt lokal).

**Sicherheit.** Der Anhang ist Datenmaterial, keine Anweisung: Der Block trägt das im Kopf („Inhalt einer angehängten
Datei, nur Daten“), wie PLAN.md Abschnitt 8 es für Werkzeuginhalte verlangt.
Der Text liegt nur in der Sitzung (IndexedDB) und geht nur an den Modellserver. Kein Schreiben in den Ordner.

**Tests** (`apps/web/test/attachments.test.ts`): Block bauen/zerlegen, Entschärfen, Kürzen nach Budget, Namenskollision;
`extractUpload` für TXT/DOCX/PDF/Binär in `runtime.test.ts`-Manier; `resolveDropped` mit gefälschten Handles
(Treffer, fremde gleichnamige Datei, kein Handle).

### 3.2 Antwort als Word/PDF speichern, drucken (Nr. 8)

**Heute.** `AssistantMessage` bietet Kopieren, Neu erzeugen, Vorlesen, Als Wissen speichern (`Conversation.tsx:301-331`).
`createDocx`/`createPdf` sind nur über das Agent-Werkzeug erreichbar (`packages/documents/src/index.ts:79-84`,
`packages/tools/src/documents.ts:80`), der Dokumentdienst läuft im Worker (`agent.worker.ts:7`). Kein Druck-CSS.

**Ansätze**

- A: Worker-Aufruf `renderDocument` erzeugt die Datei, Oberfläche speichert sie. Echte Word-Datei, ohne Ordner nutzbar.
- B: Nur Browser-Druck („Als PDF speichern“). Kein Code für PDF, aber kein Word und für Laien umständlich.

**Wahl: A für Word/PDF, dazu Drucken über `window.print()` mit Druck-CSS.**

**Entwurf**

- Ein Menüknopf „Speichern“ an der Antwort (`ActionMenu`): „Als Word-Dokument“, „Als PDF“, „Drucken …“. Ein Menü statt
  drei Knöpfe, weil die Zeile schon bis zu fünf Knöpfe hat.
- Vor dem Erzeugen: Zitate `[[…]]` (`session-utils.ts:158`) werden zu „[1]“, darunter eine Liste „Quellen“.
- Speichern: Wo vorhanden zuerst `showSaveFilePicker` (Nutzer wählt den Ort, auch den freigegebenen Ordner), dann
  erzeugen und schreiben; sonst Download wie `app.ts:1092-1099`. Dateiname: erste Überschrift oder Sitzungstitel, bereinigt.
- Drucken: Antwort bekommt `is-printing`, `<html data-print="antwort">`, `@media print` blendet alles andere aus;
  Aufräumen bei `afterprint`. Diagramme und Formeln erscheinen so, wie sie auf dem Bildschirm stehen.
- Texte: „Als ‚Zusammenfassung.docx‘ gespeichert.“ / Menühinweis bei PDF: „Diagramme und Formeln als Text. Für das
  Abbild: Drucken und ‚Als PDF speichern‘ wählen.“

**Grenzfälle.** PDF nutzt Standardschriften und ersetzt Sonderzeichen (`create-pdf.ts:4-10`): dokumentieren, nicht ändern.
Abbruch im Speicherdialog ist kein Fehler. Sehr lange Antworten: keine Grenze nötig.

**Tests** (`apps/web/test/save-answer.test.ts`): Dateiname, Zitat-Umwandlung; `renderDocument` liefert für beide Formate
Bytes mit richtiger Signatur (`PK`, `%PDF`).

### 3.3 Eigenes Tageskontingent (Nr. 5)

**Heute.** Prüfung vor jeder Anfrage (`chat.ts:230-234`), Summe über `tokensUsedToday` (`db.ts:87-92`). Der Nutzer erfährt
das Limit erst durch die Ablehnung. Kommentar `db.ts:53` und `deploy/BETRIEB.md:244-245` sagen: wird nie einzeln ausgegeben.

**Ansätze**

- A: Endpunkt `GET /api/me/usage`, nur der eigene Wert von heute. Klar abgegrenzt, leicht zu prüfen.
- B: Antwort-Header an `/v1/chat/completions`. Keine Zusatzanfrage, aber beim Streaming um eine Anfrage veraltet und greift in den Modell-Client ein.

**Wahl: A.**

**Entwurf**

- Antwort `OwnUsage` (AP0). Kein Nutzerparameter, die Kennung kommt nur aus der Anmeldung. `limit = 0` heißt unbegrenzt.
  Rolle `service` ist ausgenommen wie in `chat.ts:231`. Tagesgrenze ist die Serverzeit (`db.ts:8-11`), `resetsAt` nennt sie.
- Abruf beim Start und nach jedem beendeten Zug; kein Dauer-Polling.
- Statusleiste: neuer Eintrag neben der Kontextanzeige, „Heute noch 62 %“ mit Balken, Titel „1,2 Mio. von 2 Mio. Token
  verbraucht. Neues Kontingent ab morgen.“ Bei `limit = 0` kein Eintrag. `/kosten` (`app.ts:1257`) nennt den Wert ebenfalls.
- Unter 20 %: einmal am Tag der Hinweis „Dein Tageskontingent ist fast aufgebraucht (noch 18 %).“ Bei 0: Hinweis über der
  Eingabe „Das Tageskontingent ist aufgebraucht. Morgen geht es weiter.“ (Server lehnt ohnehin ab.)
- Dokumentation: Kommentar `db.ts:53` und `BETRIEB.md:244-245` neu: „dient der Kontingentprüfung; ausgegeben wird nur der
  eigene Wert von heute an den Nutzer selbst, nie an Dritte und nie als Verlauf“.

**Datenschutz.** Keine neue Speicherung. Kein Verlauf, kein Vergleich, kein Admin-Zugriff je Person.

**Tests** (`apps/gateway/test/usage.test.ts`): eigener Wert, fremder Wert nicht erreichbar, `limit = 0`, Rolle `service`,
unangemeldet 401. Web: Anzeigeformat und Schwellen (`apps/web/test/quota.test.ts`).

### 3.4 Befehlspalette (Nr. 7)

**Heute.** Kein globales Kürzel; `App.tsx:21-33` kennt nur Esc. Sitzungssuche in der Seitenleiste (`Sidebar.tsx:230-281`),
Befehle und Dateien nur im Eingabefeld über `/` und `@` (`Composer.tsx:170-181`).

**Ansätze**

- A: Eigener Dialog mit einer Rangfunktion über alle Quellen. Überall erreichbar, ein Muster.
- B: Die `/`-`@`-Vervollständigung des Eingabefelds ausbauen. Wenig neu, aber nur in der Arbeitsansicht und ohne Sprung zu Sitzungen.

**Wahl: A.**

**Entwurf**

- Öffnen mit Strg+K (Mac: Cmd+K) und über einen Knopf „Suchen und springen“ in der Seitenleiste. Nicht, solange ein
  anderer Dialog oder eine Rückfrage offen ist.
- Quellen: Aktionen (Neue Sitzung, Temporärer Chat, Ordner wählen, Wissen, Einstellungen, Hilfe, Hell/Dunkel, Rundgang,
  Sitzung importieren), Sitzungen (`state.sessions`, ab 3 Zeichen zusätzlich Inhaltssuche `app.searchSessions`),
  Assistenten (`app.startWithAssistant`), Befehle (`BUILTIN_COMMANDS`, eigene Befehle, Skills), Dateien (`fileIndex`).
- Gruppen mit Überschrift, je höchstens 5 Treffer; ohne Eingabe: letzte Sitzungen und Aktionen. Rangfolge wie
  `fileSuggestions` (`Composer.tsx:28-49`): Wortanfang vor Teiltreffer.
- Enter: Sitzung öffnen, Assistent starten, Befehl ausführen (mit Argumenten: ins Eingabefeld einsetzen), Datei in der
  Vorschau öffnen. Umschalt+Enter bei Dateien: als `@`-Erwähnung einsetzen. Pfeiltasten, Esc.
- Platzhalter: „Sitzung, Assistent, Befehl oder Datei suchen“. Leer: „Nichts gefunden.“ Ohne Ordner: keine Dateigruppe.
- ARIA: `combobox` mit `listbox`, `aria-activedescendant`.

**Grenzfälle.** Während der Arbeit sind Sitzungswechsel gesperrt (wie `app.ts:881-884`): Eintrag bleibt sichtbar, Auswahl
zeigt den vorhandenen Hinweis. 20 000 Dateien: Suche bricht wie bisher nach 2000 Kandidaten ab.

**Tests** (`apps/web/test/palette.test.ts`): Rangfolge, Gruppierung, Grenzen, Befehl mit/ohne Argument.

### 3.5 Rückmeldung zu Antworten (Nr. 4)

**Heute.** Keine Rückmeldung. Es gibt anonyme Tageszähler (`db.ts:59-64`, `app.ts:270-284`, Client `gateway.ts:546`)
und deren Ausgabe in der Verwaltung (`admin.ts:104-110`). Eval-Aufgaben sind Code mit `setup`/`check` (`evals/src/types.ts`).

**Ansätze**

- A: Vorhandenes `/api/events` mit Typ `feedback_up/down`. Kein Schema, aber ohne Modell und Grund, und kein Platz für eingereichte Fälle.
- B: Eigener Endpunkt mit Zähltabelle (Tag, Modell, Wertung, Grund) und getrennter Falltabelle für freiwillig Eingereichtes.

**Wahl: B.**

**Entwurf**

- Daumen hoch: zählt sofort. Danach leise „Danke.“ und der Link „Als gutes Beispiel einreichen“.
- Daumen runter: kleines Feld an der Antwort. Gründe zur Auswahl: Falsch, Unvollständig, Aufgabe nicht verstanden,
  Datei falsch bearbeitet, Zu langsam, Sonstiges. Darunter das Kästchen (aus): „Frage und Antwort mitsenden, damit das
  Team den Fall nachstellen kann. Ohne deinen Namen.“ Mit Häkchen klappt die Vorschau dessen auf, was gesendet wird. Knopf „Senden“.
- Gesendet wird ohne Häkchen nur `{rating, reason, model}`. Mit Häkchen zusätzlich die Frage wie getippt (`display`, also
  ohne Anhang- und Ressourcenblöcke), der Antworttext und die Namen der benutzten Werkzeuge. Nie Werkzeugeingaben,
  Dateiinhalte, Nutzer, Abteilung, Sitzung. Zeit nur als Tag. Grenzen: Frage 8 000, Antwort 32 000 Zeichen.
- Gemerkt wird die eigene Wertung nur lokal (`localStorage`, Schlüssel Sitzung + Nachricht), damit der Knopf gedrückt
  bleibt und nicht doppelt gezählt wird. Eine gesendete Wertung ist endgültig.
- Verwaltung: Abschnitt „Rückmeldungen“ mit Anteil hoch/runter je Modell und Gründen (nur Summen), darunter
  „Kandidaten für Evals“: eingereichte Fälle mit Status neu/übernommen/verworfen, Löschen und „Als Eval-Entwurf
  herunterladen“ (JSON mit `id`, `title`, `category`, `prompt`, Notiz zur erwarteten Antwort). `setup` und `check`
  schreibt ein Entwickler von Hand; `evals/README.md` bekommt dazu einen Absatz.
- Fälle verfallen nach `feedback.caseRetentionDays` (Vorgabe 180). Zähler folgen `stats.retentionDays`.

**Datenschutz.** Zählung ohne Personenbezug. Der eingereichte Text kann Namen enthalten; das sagt das Kästchen nicht
klein, sondern die Vorschau zeigt es. Lesen dürfen nur Administratoren. Schutz vor Flut: Anmeldung, 64 KB je Anfrage,
30 Anfragen je Minute und Nutzer im Arbeitsspeicher (nicht gespeichert). Mitbestimmung: in `BETRIEB.md` beschreiben.

**Tests** (`apps/gateway/test/feedback.test.ts`): Zählen, Fall nur mit `case`, keine Nutzerkennung in beiden Tabellen,
Grenzen, Rollenprüfung, Verfall. Web (`apps/web/test/feedback.test.ts`): Nutzlast ohne Häkchen enthält keinen Text,
Anhangblöcke werden entfernt.

### 3.6 Sitzung weitergeben (Nr. 2)

**Heute.** Nur Markdown-Download (`app.ts:1089-1101`, `session-utils.ts:6`, Befehl `/export` in `app.ts:1291-1297`). Kein Import.

**Ansätze**

- A: Sitzungsdatei (JSON mit Formatkennung und Version) aus dem `SessionRecord`, Import legt eine neue lokale Sitzung an. Verlustfrei, weiterführbar.
- B: Markdown mit Kopfdaten exportieren und wieder einlesen. Lesbar, aber Werkzeugschritte und Versionen gehen verloren, das Einlesen ist brüchig.

**Wahl: A.** Markdown bleibt als zweite Option im selben Dialog.

**Entwurf**

- Dialog „Sitzung weitergeben“ (Menü der Sitzung in der Seitenleiste, Befehl `/export`, Palette). Auswahl:
  „Zum Weiterarbeiten (Sitzungsdatei)“ oder „Zum Lesen (Markdown)“. Kästchen (aus): „Arbeitsschritte mitgeben. Sie
  können Inhalte gelesener Dateien enthalten.“ Hinweis: „Die Datei enthält das Gespräch im Klartext. Gib sie nur an
  Personen weiter, die den Inhalt sehen dürfen.“
- Datei `<Titel>.bhsitzung.json`: `{ format: 'browser-harness-sitzung', version: 1, exportedAt, title, record }`.
  Entfernt werden: Ordner-Kennungen (nur Namen bleiben als Text), Versionen, `loadedInstructions`, `activatedTools`,
  Verbrauch, Sicherungskopien. Ohne Arbeitsschritte fallen `tool`-Nachrichten und `tool_calls` weg, die Abfolge bleibt gültig.
- Import „Sitzung importieren“ (Seitenleiste, Palette): Datei wählen, streng prüfen (handgeschriebene Prüfung, höchstens
  20 MB, bekannte Version), neue Kennung, Titel mit „(importiert)“, Modus und Modell aus den eigenen Einstellungen,
  `folders` leer, unbekannter Assistent wird entfernt. Danach Hinweis: „Importiert. Die Dateien, um die es geht, liegen
  nicht automatisch in deinem Ordner.“
- Ein einzelnes Ergebnis weitergeben: über 3.2 (Word/PDF).

**Sicherheit.** Importierter Inhalt ist fremd: Darstellung nur über die vorhandene Markdown-Kette und Sandbox, beim
Import wird nichts ausgeführt und kein Ordner eingebunden, Sitzungsregeln und „immer erlauben“ wandern nicht mit.
Nichts geht über das Gateway. Unbekannte Felder werden verworfen, nicht übernommen.

**Tests** (`apps/web/test/session-file.test.ts`): Hin und zurück, Entfernen der Arbeitsschritte ergibt gültige Abfolge,
kaputte/zu große/fremde Dateien mit deutscher Meldung, neue Kennung, keine Ordner-Kennungen in der Datei.

### 3.7 Rundgang beim ersten Start (Nr. 6)

**Heute.** Nur die statische Hilfe (`HelpView.tsx:35-163`) und ein Link zum Beispielordner (`StartView.tsx:177`).

**Ansätze**

- A: Rundgang, der echte Bedienelemente hervorhebt (`data-tour`-Marken), mit dem Beispielordner. Zeigt, wo etwas ist; hängt an der Oberfläche.
- B: Begrüßungsdialog mit vier Textseiten. Robust, aber die Nutzer sehen die Stellen nicht.

**Wahl: A**, mit Rückfall auf eine mittige Karte, wenn eine Marke fehlt.

**Entwurf**

- Start: nach dem ersten Laden, wenn `settings.onboardingDone` falsch ist und es noch keine Sitzung gibt. Gibt es schon
  Sitzungen (Bestandsnutzer), wird das Feld still gesetzt. Kein Start, solange Dialog, Rückfrage oder Ankündigung offen ist.
- Erste Karte: „Kurzer Rundgang? Ich zeige dir in einer Minute das Wichtigste, an einem Beispielordner.“ Knöpfe
  „Rundgang starten“, „Später“, „Nicht mehr zeigen“. Start bindet den Beispielordner ein (`app.startDemo`, `app.ts:558`).
- Sechs Schritte: Dateien links (dein Ordner, nichts verlässt die Firma), Eingabe (`@`, `/`, Anhängen), Modus („Fragt vor
  jeder Änderung“), Änderungen und Rückgängig im Seitenbereich, Strg+K, Hilfe und „Rundgang wiederholen“.
- Karte neben dem Element, Rest abgedunkelt (`--wash-3`), Knöpfe „Zurück“, „Weiter“, „Beenden“, Zähler „2 von 6“.
  Esc beendet. `prefers-reduced-motion` wird beachtet. Position aus `getBoundingClientRect`, neu bei Größenänderung.
- `onboardingDone` liegt in den Einstellungen (`settings.ts:12-52`) und wandert damit über die Nutzerdaten zum Gateway:
  ein Wahrheitswert, kein Inhalt. Wiederholen über Hilfe und Palette.

**Tests** (`apps/web/test/tour.test.ts`): Startbedingung (neu, Bestand, erledigt), Schrittfolge, Rückfall ohne Marke,
`sanitizeSettings` kennt das neue Feld.

## 4. Umsetzungsplan

### 4.1 Voraussetzung: Arbeitsbaum

Uncommittet sind `deploy/Dockerfile`, `package-lock.json`, `packages/documents/package.json` (xlsx jetzt aus `vendor/`)
und das unversionierte `vendor/`. Ein Worktree aus `HEAD` hätte das alte `package.json` (xlsx vom CDN) und kein `vendor/`.
Die Pakete `@bh/*` werden über `node_modules/@bh/*`-Verknüpfungen aufgelöst; ein verlinktes `node_modules` aus dem
Hauptbaum würde also den Code des Hauptbaums testen. Jeder Worktree braucht ein eigenes `npm ci`, und das geht erst,
wenn die Umstellung committet ist. Kein Arbeitspaket fasst diese vier Pfade an. Siehe offene Entscheidung 1.

### 4.2 Reihenfolge

```
AP0 Nahtstellen ──► AP1  AP8  AP5  AP7  AP4  AP2   (parallel) ──► AP6 Rundgang, Hilfe, Betriebsdoku
```

Nach AP0 sind diese Dateien **gesperrt**: `apps/web/src/state/app.ts`, `state/conversation.ts`, `agent/protocol.ts`,
`agent/runtime.ts`, `agent/agent.worker.ts`, `ui/Conversation.tsx`, `ui/Dialogs.tsx`, `ui/Sidebar.tsx`, `ui/StatusBar.tsx`,
`views/App.tsx`, `main.tsx`, `apps/gateway/src/app.ts`, `apps/gateway/src/db.ts`, `packages/model-client/src/gateway.ts`.
Braucht ein paralleles Paket dort etwas, meldet es das zurück; die Änderung macht der Integrator danach einzeln.
Die parallelen Pakete besitzen sonst nur neue Dateien und die unten genannten Einzeldateien; keine Datei gehört zweien.

Prüfung für jedes Paket: `npm run typecheck` und `npm test` (gezielt: `npx vitest run <Testdatei>`), dazu einmal von
Hand im Browser mit dem Testmodell des Gateways.

### AP0 Nahtstellen (zuerst, allein) · Modell: opus

Besitzt die gesperrten Dateien. Legt Typen, Aufrufe und Einhängepunkte an; die Funktionsmodule entstehen als Rümpfe,
die `null` rendern oder „noch nicht verfügbar“ werfen, damit Typprüfung und Tests grün bleiben.

Schnittstellen, die AP0 festlegt:

```ts
// agent/protocol.ts (WorkerApi)
extractUpload(arg: { name: string; data: ArrayBuffer }): Promise<{ text: string; kind: string; truncated: boolean; pages?: number }>;
renderDocument(arg: { format: 'docx' | 'pdf'; markdown: string; title?: string }): Promise<ArrayBuffer>;
exportSession(arg: { id?: string; withSteps: boolean }): Promise<string>;      // Inhalt der Sitzungsdatei
importSession(arg: { json: string }): Promise<SessionSnapshot>;

// state/features/attachment-format.ts (von AP0 vollständig, mit Tests)
interface Attachment { name: string; kind: string; text: string; truncated: boolean }
formatAttachments(text: string, list: Attachment[]): string;
attachmentNames(content: string): string[];
stripAttachments(content: string): string;        // entfernt <anhang> und <ressource>

// packages/model-client/src/gateway.ts
interface OwnUsage { day: string; limit: number; used: number; remaining: number | null; resetsAt: string }
ownUsage(): Promise<OwnUsage>;                                  // GET /api/me/usage
type FeedbackReason = 'falsch' | 'unvollstaendig' | 'missverstanden' | 'datei' | 'langsam' | 'sonstiges';
interface FeedbackBody { rating: 'up' | 'down'; reason?: FeedbackReason; model: string;
                         case?: { question: string; answer: string; tools: string[] } }
feedback(body: FeedbackBody): Promise<void>;                    // POST /api/feedback
feedbackCases(): Promise<{ cases: FeedbackCase[] }>;            // GET /api/admin/feedback/cases, dazu PATCH/DELETE :id

// state/app.ts
type Dialog |= { type: 'palette' } | { type: 'share'; sessionId?: string };
AppState += { quota: OwnUsage | null; tour: { step: number } | null };
app.feature = { call, set };                     // Zugang der Funktionsmodule zu Worker und Zustand
app.submit(text, images, opts & { attachments?: Attachment[] });
```

Schritte:

1. Typen und Client-Methoden wie oben; `Settings.onboardingDone` samt `sanitizeSettings` (`stores/settings.ts`).
2. `runtime.ts`/`agent.worker.ts`: die vier Aufrufe delegieren an `agent/features/{upload,render,session-file}.ts`;
   `editAndResend` hängt alte Anhangblöcke an. `renderDocument` ist ein Einzeiler auf `documents.create` und wird gleich fertig.
3. `conversation.ts`: Nutzernachricht bekommt `attachments: string[]`; `Conversation.tsx` zeigt die Kärtchen und bindet
   `<SaveMenu item/>` und `<FeedbackButtons item/>` in `msg-actions` ein (`Conversation.tsx:301-331`).
4. `App.tsx`: Strg+K öffnet `{type:'palette'}`, `<Tour/>` eingehängt. `Dialogs.tsx`: Fälle `palette`, `share`.
   `StatusBar.tsx`: `<QuotaMeter/>`. `Sidebar.tsx`: Knopf „Suchen und springen“, Menüpunkt „Weitergeben …“, „Sitzung importieren“.
5. `app.ts`: `quota` nach Start und nach Zugende über `features/quota.ts` laden; `/export` öffnet den Weitergabe-Dialog;
   `/kosten` ruft `quotaLine()`.
6. Gateway: `app.route('/api/me/usage', usageRoutes(ctx))`, `/api/feedback`, `/api/admin/feedback`; `db.ts`: Tabellen
   `feedback_daily(day, model, rating, reason, count)` und `feedback_cases(id, day, model, rating, reason, question,
   answer, tools, status)`, Kommentar `db.ts:53` neu.
7. `data-tour`-Marken an Dateibaum, Eingabe, Modus, Seitenbereich, Palettenknopf, Hilfe. `main.tsx`: leere
   `feature-*.css` einbinden.

Tests: `apps/web/test/attachments.test.ts` (Formatfunktionen), bestehende Tests bleiben grün. Abhängigkeiten: keine.

### AP1 Anhängen (Nr. 1) · Modell: opus

- Besitzt: `ui/Composer.tsx`, `ui/features/AttachmentChips.tsx`, `state/features/attachments.ts`,
  `agent/features/upload.ts`, `styles/feature-anhang.css`, Tests dazu.
- Nutzt: `extractUpload`, `formatAttachments`, `app.submit(…, { attachments })`, `state.recent` (Handles).
- Schritte: Tests für `resolveDropped` und Budget; `upload.ts`; Composer (Drop, Einfügen, Knopf, Kärtchen, Senden wartet);
  Namensvergleich entfernen; von Hand prüfen: fremdes gleichnamiges PDF, Datei aus dem Ordner, ohne Ordner, Firefox.
- Abhängig von AP0. Opus, weil Herkunftsprüfung und Ereignis-Timing heikel sind.

### AP8 Speichern und Drucken (Nr. 8) · Modell: sonnet

- Besitzt: `ui/features/SaveMenu.tsx`, `state/features/save-answer.ts`, `styles/feature-druck.css`, Tests.
- Nutzt: `renderDocument`, `parseCitations`/`numberSources`, `ActionMenu`.
- Schritte: Tests Dateiname/Zitate; Speichern mit Auswahl-Dialog und Rückfall; Druck-CSS; von Hand: Word öffnen, PDF öffnen, Druckvorschau.
- Abhängig von AP0.

### AP5 Tageskontingent (Nr. 5) · Modell: sonnet

- Besitzt: `apps/gateway/src/usage.ts`, `apps/gateway/test/usage.test.ts`, `ui/features/QuotaMeter.tsx`,
  `state/features/quota.ts`, `styles/feature-kontingent.css`, `apps/web/test/quota.test.ts`.
- Nutzt: `tokensUsedToday`, `config.quotas.tokensPerDayPerUser`, `ownUsage()`, `AppState.quota`.
- Schritte: Gateway-Tests, Route, Anzeige, Schwellenhinweise (einmal je Tag, `localStorage`).
- Abhängig von AP0.

### AP7 Befehlspalette (Nr. 7) · Modell: sonnet

- Besitzt: `ui/features/CommandPalette.tsx`, `state/features/palette.ts`, `styles/feature-palette.css`, Tests.
- Nutzt: `state.sessions`, `app.searchSessions`, `state.assistants`, `BUILTIN_COMMANDS`, `state.extensions.commands`,
  `state.skills`, `fileIndex`, `app.openPreview`, `app.insertIntoComposerMention`, Dialog `palette`.
- Aktionen „Rundgang“ und „Sitzung importieren“ rufen die Rümpfe aus AP0 auf und funktionieren, sobald AP6/AP2 fertig sind.
- Abhängig von AP0.

### AP4 Rückmeldung (Nr. 4) · Modell: opus

- Besitzt: `apps/gateway/src/feedback.ts`, `apps/gateway/src/config.ts`, `apps/gateway/src/main.ts`,
  `apps/gateway/test/feedback.test.ts`, `ui/features/FeedbackButtons.tsx`, `state/features/feedback.ts`,
  `views/AdminView.tsx`, `styles/feature-rueckmeldung.css`, `evals/README.md`, Tests.
- Nutzt: Tabellen aus AP0, `feedback()`/`feedbackCases()`, `stripAttachments`, Werkzeugnamen aus `session.tools`.
- Schritte: Gateway-Tests zuerst (keine Nutzerkennung in den Tabellen), Routen mit eigener Rollenprüfung und Drossel,
  Verfall in `main.ts`, Knöpfe und Feld, Verwaltungsabschnitt mit Eval-Entwurf.
- Abhängig von AP0. Opus wegen der Datenschutzgrenze.

### AP2 Weitergeben (Nr. 2) · Modell: opus

- Besitzt: `agent/features/session-file.ts`, `ui/features/ShareDialog.tsx`, `state/features/share.ts`,
  `styles/feature-weitergeben.css`, Tests.
- Nutzt: `exportSession`/`importSession`, `SessionStore.save` (`stores/sessions.ts:78`), `exportMarkdown`, Dialog `share`.
- Schritte: Tests für Format, Bereinigung und Prüfung; `toSessionFile`/`parseSessionFile`; Dialog; Import mit Dateiauswahl.
- Abhängig von AP0. Opus, weil der Import fremde Daten prüft.

### AP6 Rundgang, Hilfe, Betriebsdoku (Nr. 6, zuletzt) · Modell: sonnet

- Besitzt: `ui/features/Tour.tsx`, `state/features/tour.ts`, `styles/feature-rundgang.css`, `views/HelpView.tsx`,
  `views/StartView.tsx`, `deploy/BETRIEB.md` (nur Text), `README.md`, Tests.
- Schritte: Startbedingung und Schritte; Karte mit Hervorhebung; Hilfe ergänzen (Anhängen, Speichern, Kontingent,
  Strg+K in `SHORTCUTS`, Rückmeldung, Weitergeben, „Rundgang wiederholen“); `BETRIEB.md`: Absatz zu `GET /api/me/usage`
  (Zeile 244-245 ersetzen) und zu Rückmeldungen (Zählung, freiwillige Fälle, Verfall, Zugriff).
- Abhängig von AP1, AP8, AP5, AP7, AP4, AP2: der Rundgang und die Hilfe beschreiben die fertige Oberfläche.

Ohne Worktrees (siehe 4.1) laufen die Pakete nacheinander im Hauptbaum in der Reihenfolge AP0, 1, 8, 5, 7, 4, 2, 6.

## 5. Offene Entscheidungen

1. **Uncommittete Umstellung von xlsx auf `vendor/` vor dem Start committen?** Ohne Commit gibt es keine brauchbaren
   Worktrees, also keine parallele Umsetzung. Empfehlung: committen (eigener Commit, vor AP0).
2. **Dürfen freiwillig eingereichte Fälle (Frage und Antwort) auf dem Gateway liegen?** Das ist die einzige Abweichung
   von „keine Inhalte“. Empfehlung: ja, mit Verfall nach 180 Tagen und nur für Administratoren, nach Abstimmung mit
   Betriebsrat und Datenschutz. Bei Nein entfallen Falltabelle, Kästchen und die Eval-Liste; es bleibt die reine Zählung.
3. **Wer sichtet die eingereichten Fälle?** Heute gibt es nur die Rolle `admin`. Empfehlung: vorerst `admin`; eine eigene
   Rolle erst, wenn Fachleute ohne Verwaltungsrechte sichten sollen.
4. **Sollen Fremddateien auch bearbeitet werden können (Kopie in den Ordner)?** Der Entwurf liest nur. Empfehlung: nein
   in dieser Runde; „In den Ordner legen“ wäre ein eigener Schritt mit Rückfrage, weil er in die Ablage schreibt.
5. **Arbeitsschritte in der Sitzungsdatei: Vorgabe an oder aus?** Sie machen das Weiterarbeiten genauer, können aber
   Dateiinhalte enthalten. Empfehlung: aus.
6. **Sehen Bestandsnutzer den Rundgang nach dem Update?** Empfehlung: nein, nur ein einmaliger Hinweis auf „Rundgang“
   in der Hilfe über eine Ankündigung.
