# @bh/evals – Qualität messen

Ein lokaler Agent steht und fällt mit dem Modell. Dieses Paket enthält **realistische Büroaufgaben** mit
anonymisierten Beispieldaten, die ein Modell über den echten Agent-Kern (`@bh/agent-core`, Werkzeuge aus
`@bh/tools`, Dokumentdienst, Shell, Python) löst. Ein Check prüft das Ergebnis automatisch. So wird der Umstieg
auf ein anderes Modell (z. B. Qwen 4) eine Messung statt eines Bauchgefühls (siehe PLAN.md, Abschnitt 10).

Das Gerüst läuft vollständig ohne Modell: Jede Aufgabe hat eine **Musterlösung** (Drehbuch für `ScriptedModel`),
die von den Tests und von `--reference` ausgeführt wird. Damit ist belegt, dass Aufgaben und Checks korrekt sind.

## Schnellstart

```bash
# Gerüst prüfen (kein Modell nötig): alle Musterlösungen müssen bestehen
npx tsx evals/src/run.ts --reference
npx vitest run evals

# Modell über das Gateway messen (Token der Gateway-Rolle „evals“)
npx tsx evals/src/run.ts --gateway http://localhost:8787 --token "$BH_EVAL_TOKEN" --model qwen4

# vLLM direkt, drei Wiederholungen je Aufgabe (Streuung), zwei Läufe parallel
npx tsx evals/src/run.ts --base-url http://gpu-server:8000/v1 --model qwen4 --repeat 3 --concurrency 2

# Zwei Modelle vergleichen, nur einige Aufgaben
npx tsx evals/src/run.ts --gateway http://localhost:8787 --token "$BH_EVAL_TOKEN" \
  --model qwen4 --model qwen3.8-flash-next --tasks rechnungen-excel,csv-windows-1252

# Aufgaben auflisten
npx tsx evals/src/run.ts --list
```

Auch über das Wurzelverzeichnis: `npm run evals -- --reference` (Argumente nach `--`).

## Optionen

| Option | Bedeutung |
|---|---|
| `--gateway <url>` | Gateway; das Modell wird über `<url>/v1` angesprochen (`OpenAIClient`) |
| `--token <bearer>` | Bearer-Token (`Authorization: Bearer …`); bei `--base-url` als API-Schlüssel |
| `--base-url <url>` | OpenAI-kompatibler Server direkt, z. B. vLLM (`http://host:8000/v1`; ohne Pfad wird `/v1` ergänzt) |
| `--model <id>` | Modell-ID; mehrfach angeben → Vergleich im Bericht. Das Profil kommt aus `profileFor(id)` |
| `--thinking on\|off` | Denkmodus erzwingen (Standard: laut Modellprofil) |
| `--tasks <id,id>` | nur diese Aufgaben |
| `--repeat <n>` | jede Aufgabe n-mal (Streuung; Bericht zeigt Bestanden/Läufe und Standardabweichung des Scores) |
| `--reference` | Musterlösungen statt Modell (Test des Gerüsts; Exit-Code 1, wenn eine Aufgabe nicht besteht) |
| `--concurrency <n>` | parallele Läufe (jeder mit eigenem Arbeitsordner und eigenem Python); Standard 1 |
| `--disk` | Arbeitsordner als echter Temp-Ordner (`NodeFs`) statt `MemoryFs` |
| `--timeout <sek>` | Zeitlimit je Lauf (Standard 600), Abbruchgrund `timeout` |
| `--max-turns <n>` | Modellanfragen je Aufgabe (Standard: Wert der Aufgabe, meist 40) |
| `--python-packages a,b` | Pyodide-Pakete für das Werkzeug `Python`, z. B. `pandas,openpyxl,python-docx`. Standard: keine (nur Standardbibliothek, offline und reproduzierbar). Pakete werden beim ersten Mal aus dem Netz geladen. |
| `--out <ordner>` | Ausgabeordner (Standard `evals/results/`, wird von Git ignoriert) |

Je Durchlauf entsteht ein Unterordner `<out>/<Zeitstempel>/` mit

- `report.md` – Markdown-Bericht,
- `results.json` – alle Rohdaten (`meta` + `records`, ein Eintrag je Lauf),
- `transcripts/<modell>__<aufgabe>__<n>.jsonl` – Transkript je Lauf: Aufgabe und Startdateien, Systemprompt,
  alle Nachrichten (inkl. Werkzeugaufrufe), Ergebnisse der Werkzeuge, Token je Anfrage, Fehler, am Ende das Ergebnis.

## Was gemessen wird (je Lauf)

| Wert | Bedeutung |
|---|---|
| `pass`, `score` | Aufgabe bestanden? Teilpunkte 0..1 |
| `toolCalls`, `toolErrors` | Werkzeugaufrufe gesamt / davon mit Fehlerergebnis (auch abgelehnte) |
| `invalidCalls` (`invalidByKind`) | **ungültige Aufrufe**: unbekanntes Werkzeug, kaputtes JSON, Verstoß gegen das Parameterschema |
| `requests` | Modellanfragen |
| `promptTokens`, `completionTokens`, `cachedTokens` | Token laut Server (`usage`); `cachedTokens` nur, wenn der Server sie meldet (vLLM) |
| `durationMs` | Laufzeit inkl. Check |
| `stopReason` | `completed`, `max_turns`, `timeout`, `error` (z. B. Modellserver nicht erreichbar), `aborted` |

Unteragenten (Werkzeug `Task`) werden nicht einzeln gezählt; ihre Arbeit erscheint nur als Dauer des `Task`-Aufrufs.

## So liest man den Bericht

- **Erfolgsquote** ist der härteste Wert: Anteil der Läufe, in denen *alle Pflichtkriterien* erfüllt sind. Der
  **Ø Score** zeigt, wie nah ein Modell auch bei Fehlschlägen war (Teilpunkte). Ein Modell mit 40 % Erfolg und
  Score 0,85 ist „fast richtig, aber unsauber“; bei 40 % und Score 0,40 versteht es die Aufgaben nicht.
- **Ungültige Aufrufe** und **fehlerhafte Aufrufe** zeigen die Werkzeugtauglichkeit. Viele ungültige Aufrufe
  (kaputtes JSON, erfundene Werkzeuge) deuten auf Probleme mit dem Tool-Call-Format oder dem Tool-Parser des
  Servers hin, nicht unbedingt auf zu wenig „Intelligenz“.
- **Ø Anfragen / Aufrufe / Token / Laufzeit** sind Effizienzwerte. Gleiche Erfolgsquote bei weniger Aufrufen ist besser.
- **Streuung** (`--repeat 3` oder mehr): Bei Sampling mit Temperatur > 0 schwankt dasselbe Modell. Mit nur einem Lauf
  je Aufgabe sind Unterschiede unter etwa einer Aufgabe (bei 16 Aufgaben ≈ 6 Prozentpunkte) Rauschen. Für
  Modellvergleiche mindestens 3 Wiederholungen verwenden.
- **Schwächste Aufgaben** nennen die Hinweise des Checks (`✗` = Pflichtkriterium verfehlt, `~` = Zusatzkriterium)
  und den Pfad zum Transkript. Dort sieht man, *warum* ein Lauf scheiterte (falsches Werkzeug, aufgegeben,
  Antwort ohne Handlung, Schleife bis `max_turns` …).
- Die Aufgaben sind klein. 100 % in der Evaluation heißt nicht, dass das Modell in jedem Büroalltag besteht – umgekehrt ist
  eine niedrige Quote ein deutliches Warnsignal. Neue Fehlerbilder aus der Praxis gehören als Aufgabe hierher.

## Aufgaben schreiben

Aufgaben liegen in `src/tasks/*.ts` und sind in `src/tasks/index.ts` in `ALL_TASKS` eingetragen. Format (`src/types.ts`):

```ts
export const meineAufgabe: EvalTask = {
  id: 'kurze-kennung',                 // kebab-case, stabil halten (Vergleich über die Zeit)
  title: 'Was die Aufgabe prüft',
  category: 'Dateiverwaltung',         // für die Auswertung je Kategorie
  prompt: 'Auftrag so, wie ihn ein Mensch schreiben würde …',
  mode: 'auto',                        // 'auto' (Standard) oder 'ask' (Änderungen laufen über die Freigabe, der autoHost erlaubt alles)
  maxTurns: 40,                        // optional
  async setup(fs, docs) {              // Beispieldateien anlegen
    await fs.writeFile('Ordner/notiz.txt', 'Text …');
    await putDoc(fs, docs, 'Ordner/angebot.docx', { format: 'docx', markdown: '# Angebot …' });  // Office/PDF per documents.create
  },
  async check(fs, run) {               // nur das Ergebnis prüfen, nicht den Lösungsweg
    const s = new Scorer();
    s.must(await fs.stat('Ergebnis.txt') !== null, 'Ergebnis.txt fehlt');   // Pflicht → bestimmt bestanden/durchgefallen
    s.nice(contains(run.finalText, 'Summe'), 'Antwort nennt keine Summe');   // Zusatz → nur Score
    return s.result();                 // { pass, score, notes }
  },
  reference: [                         // Musterlösung als Drehbuch für ScriptedModel
    call(tool('Read', { path: 'Ordner/notiz.txt' })),
    call(tool('Write', { path: 'Ergebnis.txt', content: '…' })),
    'Abschlussantwort des Modells.',
  ],
};
```

Regeln für gute Aufgaben und Checks:

1. **Ergebnis prüfen, nicht den Weg.** Ob ein Modell `Edit`, `Python` oder `CreateDocument` benutzt, ist egal.
   Der Check liest den Endzustand (`fs`) und die Antwort (`run.finalText`). Aus `run.toolCalls` darf man nur
   schließen, was die Aufgabe verlangt (z. B. „erst fragen, dann ändern“).
2. **Robust gegen Formulierungen.** Hilfsfunktionen in `src/helpers.ts`: `contains` (Kleinschreibung, Umlaute,
   Satzzeichen egal), `hasNumber` (1.234,50 / 1234.5 / „6 956,91“ / Zahlwörter bis zwanzig), `isoDatesIn`/`hasDate`
   (05.03.2024, 5. März 2024, 2024-03-05), `hasDayMonth` (7.6., 07.06.), `parseNumber` für Tabellenzellen,
   `readSheets` (xlsx als Zeilen), `docText` (Text aus docx/pdf/…), `mentionedPositively` (Falschnennungen in Listen
   erkennen, ohne Verneinungen zu bestrafen), `diffAgainstInitial` (Änderungen gegenüber dem Ausgangszustand),
   `findByContent` (umbenannte Datei über ihren Inhalt finden), `findOutput` (Ausgabedatei unter erwartetem
   Namen oder irgendeine neue Datei mit passender Endung).
3. **Teilpunkte.** Zerlege das Ziel in Kriterien: `must` (Pflicht, Gewicht optional) und `nice` (nur Score).
   Score = erreichtes Gewicht / Gesamtgewicht. Bestanden heißt: kein `must` verfehlt.
4. **Fallen einbauen.** Eine ähnliche, aber andere Datei (Beinahe-Duplikat), eine Kundenadresse, die stehen bleiben muss,
   eine `.bak`-Datei, die nicht gelöscht werden darf. Nur dort zeigt sich Sorgfalt.
5. **Anonymisiert und deutsch.** Erfundene Namen/Firmen, `.example`-Adressen, keine echten Daten.
6. **Musterlösung muss fehlerfrei laufen:** `evals/test/reference.test.ts` verlangt `pass: true`, Score 1,
   keine ungültigen und keine fehlerhaften Aufrufe. Außerdem muss ein „leeres“ Modell (antwortet nur mit Text) bei
   jeder Aufgabe durchfallen. Schreibt der Check zu großzügig, fällt das dort auf.

Nach dem Anlegen: `npx vitest run evals` und `npx tsx evals/src/run.ts --reference --tasks <id>`.

### Aufgaben aus Rückmeldungen

Unter **Verwaltung → Rückmeldungen → Kandidaten für Evals** stehen Fälle, die Nutzer freiwillig mit Frage und Antwort
eingereicht haben (ohne Namen, nur für Administratoren, Verfall nach `feedback.caseRetentionDays`, Vorgabe 180 Tage).
„Als Eval-Entwurf herunterladen“ liefert eine JSON-Datei mit `id`, `title`, `category` („Rückmeldung“), `prompt`
(die Frage wie getippt) und `note` (Wertung, Grund, benutzte Werkzeuge und die damalige Antwort). Das ist nur ein
Anfang: Ein Entwickler schreibt daraus von Hand eine Aufgabe in `src/tasks/*.ts`, anonymisiert dabei Namen und Firmen
(Regel 5), legt in `setup` erfundene Beispieldateien an, die den Fall nachstellen (Dateiinhalte werden nie eingereicht),
formuliert `check` nach der Notiz und ergänzt eine `reference`. `category` passt er an die vorhandenen Kategorien an.
Danach den Fall in der Verwaltung auf „Übernommen“ setzen (oder löschen).

## Aufgaben im Überblick

`npx tsx evals/src/run.ts --list` zeigt die aktuelle Liste. Derzeit: Rechnungsdaten aus PDFs in Excel,
Adresse in Word-Vorlagen ersetzen, Verträge mit kurzer Kündigungsfrist finden, Dateien nach `JJJJ-MM-TT_Titel`
umbenennen, CSV in Windows-1252 korrigieren, Protokoll aus Notizen als docx, Summen je Kostenstelle, Duplikate finden,
E-Mail zusammenfassen und Antwort entwerfen, Ordner nach Jahr aufräumen, Tippfehler mit `Edit` korrigieren,
Fragen beantworten ohne Änderung, Rückfrage bei mehrdeutigem Auftrag, Löschen nur des Erlaubten, CSV-Dateien
zusammenführen, Präsentation aus Konzepttext.

## Aufbau

```
evals/
  src/types.ts      Aufgabenformat, RunInfo, Messwerte
  src/helpers.ts    Normalisierung, Datei-/Dokument-Helfer, Scorer, Drehbuch-Kürzel
  src/tasks/        Aufgaben (Setup, Check, Musterlösung)
  src/harness.ts    ein Lauf: frischer Arbeitsordner, Agent (autoHost), Messung, Check
  src/services.ts   Dokumentdienst, Shell, Node-Python (startet erst bei Bedarf)
  src/report.ts     Markdown-Bericht, Konsolenzusammenfassung
  src/run.ts        CLI
  test/             Vitest: Musterlösungen, leeres Modell, Check-Robustheit, Zähler
```

Hinweise zur Umgebung: Der Agent läuft mit `autoHost` (erlaubt alles, beantwortet `Ask` mit der ersten Option) und ohne
Web-, Wissens-, Gedächtnis- und Skills-Werkzeuge (kein Gateway-Dienst vorhanden). Das Werkzeug `Python` läuft als
Pyodide in einem Node-Worker; der erste Start einer Pyodide-Installation kann Kernpakete aus dem Netz nachladen.
