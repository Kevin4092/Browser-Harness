# Browser Harness — Konzept und Plan

Ein **Agent-Harness im Browser**: Mitarbeiter öffnen eine interne Webseite, geben einen
Ordner auf ihrem Rechner frei und arbeiten dort mit dem firmeneigenen Modell (geplant:
Qwen 4) an ihren Dateien — lesen, durchsuchen, zusammenfassen, umbauen, neue Dateien
erzeugen. **Keine Installation**, kein Terminal, keine Konfigurationsdatei.

Der Funktionsumfang orientiert sich an Claude Code: Werkzeuge für Dateien, Suche,
Bearbeiten mit Diff, Todo-Liste, Planmodus, Unteragenten, Skills, Projektanweisungen,
Checkpoints, Berechtigungsmodi. Was im Browser nicht geht, wird ehrlich benannt und
wo möglich nachgebildet (Abschnitt 5).

Später soll daraus eine **Suite** werden (Office-Add-ins, Plugins für andere Programme).
Deshalb wird der Agent-Kern von Anfang an als eigenständiges Paket gebaut, das nicht
an die Weboberfläche gebunden ist.

> Stand: umgesetzt (siehe [README.de.md](README.de.md)). Konzept vom 11.11.2026, ergänzt um Wissenssammlungen. Es erklärt,
> warum das Projekt so gebaut ist; Zeitpläne, offene Fragen und Modellangaben stammen aus der Planungszeit. Was heute gilt,
> steht im README und im [Betriebshandbuch](deploy/BETRIEB.md).

---

## 1. Ziele

1. **Ohne Installation.** Link öffnen, mit Firmenkonto anmelden, Ordner wählen, loslegen.
2. **Daten bleiben in der Firma.** Dateiinhalte gehen nur an den eigenen Modellserver.
   Kein Cloud-Dienst, keine Telemetrie nach außen.
3. **Für Nicht-Entwickler verständlich.** Deutsche Oberfläche, klare Rückfragen
   („Darf ich `Angebot_2026.xlsx` überschreiben?“), Vorschau vor jeder Änderung.
4. **Nichts geht verloren.** Jede Änderung ist rückgängig zu machen. Löschen heißt
   „in den Papierkorb verschieben“.
5. **So viel Claude-Code-Funktionalität wie möglich.** Siehe Funktionsmatrix.
6. **Wissen teilen.** Mitarbeiter legen Wissenssammlungen an und teilen sie mit Kollegen,
   der Abteilung oder der ganzen Firma; der Agent durchsucht und nutzt sie (Abschnitt 6.8).
7. **Modellunabhängig.** Qwen 4 ist das Ziel, aber alles läuft über eine
   OpenAI-kompatible Schnittstelle, damit heute schon mit einem anderen Modell
   entwickelt und getestet werden kann.

## 2. Die Kernfrage: Kann der Browser auf lokale Dateien zugreifen?

**Ja — in Chromium-Browsern (Chrome, Edge).** Die *File System Access API* erlaubt einer
Webseite nach Zustimmung des Nutzers:

| Fähigkeit | API | Anmerkung |
|---|---|---|
| Ordner auswählen | `showDirectoryPicker({ mode: 'readwrite' })` | Nutzer wählt einen Ordner, Seite bekommt einen Handle |
| Ordner rekursiv durchlaufen | `dirHandle.entries()` | Nur innerhalb des gewählten Ordners |
| Dateien lesen | `fileHandle.getFile()` | Liefert `File` (Blob) inkl. Größe und Änderungsdatum |
| Dateien schreiben | `fileHandle.createWritable()` | Schreibt in eine Schattenkopie, übernimmt beim `close()` — praktisch atomar |
| Anlegen / Löschen / Umbenennen | `getFileHandle({create})`, `removeEntry()`, `move()` | |
| Zugriff merken | Handles in IndexedDB speichern | Seit Chrome 122 kann der Nutzer „bei jedem Besuch erlauben“ wählen → keine erneute Nachfrage |
| Änderungen beobachten | `FileSystemObserver` | Experimentell, nicht standardisiert — nur als Optimierung nutzen, nie voraussetzen |

**Grenzen, die das Konzept prägen:**

- **Nur Chromium.** Firefox und Safari haben keinen `showDirectoryPicker` mit Schreibzugriff.
  Für sie gibt es höchstens einen eingeschränkten Modus (Ordner hochladen per
  `<input webkitdirectory>`, Ergebnis herunterladen). In einer Firma mit Edge/Chrome als
  Standardbrowser ist das kein Problem.
- **HTTPS ist Pflicht** (Secure Context). Der interne Server braucht ein Zertifikat der
  Firmen-CA.
- **Systemordner sind gesperrt.** Chrome verweigert z. B. das Windows-Verzeichnis,
  Programme, AppData und Teile des Benutzerordners. Freigegeben werden Arbeitsordner
  (z. B. `Dokumente\Projekte\Kunde X`), nicht „die ganze Festplatte“. Das ist für die
  Sicherheit sogar gewünscht.
- **Netzlaufwerke:** Gemappte Laufwerke (`S:\`) lassen sich in der Regel wählen, sind aber
  langsamer — früh testen (Spike, Abschnitt 11).
- **Kein Prozessstart.** Der Browser kann keine Programme, kein `git`, kein `python.exe`
  ausführen. Ersatz: WebAssembly-Laufzeiten im Browser (Abschnitt 6.4).
- **Nur solange der Tab offen ist.** Keine Hintergrundjobs bei geschlossenem Browser.
- **IT-Richtlinien:** Chrome/Edge kennen Gruppenrichtlinien wie `FileSystemReadAskForUrls`,
  `FileSystemWriteAskForUrls` bzw. `...BlockedForUrls`. Die IT kann die API damit für die
  interne Adresse ausdrücklich erlauben (und für alle anderen Seiten sperren).

**Fazit:** Der Ansatz trägt. Ein Agent mit Lese-, Such- und Schreibwerkzeugen auf einem
freigegebenen Ordner ist im Browser vollständig umsetzbar.

## 3. Architektur

### 3.1 Grundentscheidung: Wo läuft die Agent-Schleife?

| Variante | Beschreibung | Bewertung |
|---|---|---|
| **A: Schleife im Browser** | Browser ruft das Modell (über das Gateway) auf, führt Werkzeuge lokal aus, schickt Ergebnisse zurück | **Empfohlen.** Dateien verlassen den Rechner nur als Modell-Eingabe; Werkzeuge laufen ohne Umweg; Server bleibt zustandsarm |
| B: Schleife auf dem Server | Server ruft Modell auf und schickt Werkzeugaufrufe per WebSocket an den Browser | Mehr Server-Zustand, jede Dateioperation ein Netzwerk-Rundlauf, Abbrüche bei Verbindungsverlust |

Variante A, mit einem schlanken **Gateway** auf dem Server für alles, was der Browser
nicht kann oder nicht darf (Anmeldung, Kontingente, Websuche, OCR, Protokoll).

### 3.2 Bausteine

```
┌────────────────────────── Browser (Edge/Chrome, Mitarbeiter-PC) ──────────────────────────┐
│                                                                                           │
│  Weboberfläche (PWA)                         Agent-Kern (TypeScript, Web Worker)          │
│  ├─ Chat, Diff-/Vorschau-Ansicht      ◄────► ├─ Agent-Schleife, Kontextverwaltung         │
│  ├─ Dateibaum des Arbeitsordners             ├─ Werkzeuge (Read, Edit, Grep, …)           │
│  ├─ Todo-Liste, Plan, Rückfragen             ├─ Berechtigungen, Checkpoints               │
│  └─ Einstellungen, Skills                    └─ Unteragenten                              │
│                                                    │                                      │
│  Lokale Speicher                                   │ Laufzeiten (WASM, Worker)            │
│  ├─ IndexedDB: Sitzungen, Ordner-Handles,          ├─ Pyodide (Python + pandas, openpyxl) │
│  │   Textcache, Suchindex                          ├─ just-bash (simulierte Shell)        │
│  └─ OPFS: Checkpoints / Sicherungskopien           └─ pdf.js, SheetJS, mammoth …         │
│                                                                                           │
│  File System Access API ──► freigegebener Ordner auf der Festplatte / dem Netzlaufwerk    │
└───────────────────────────────────────────┬───────────────────────────────────────────────┘
                                            │ HTTPS (OIDC-Token)
┌───────────────────────────────────────────▼──────────── Firmenserver ─────────────────────┐
│  Gateway (Node/Hono oder Python/FastAPI)                                                  │
│  ├─ /auth      Anmeldung per OIDC (Entra ID / Keycloak)                                   │
│  ├─ /v1/chat   Proxy zum Modell: Kontingent, Warteschlange, Metriken (ohne Inhalte)        │
│  ├─ /tools     Websuche (SearXNG), Web-Abruf, OCR, Embeddings, Dokumentkonvertierung      │
│  ├─ /mcp       Proxy zu internen MCP-Servern (später: ERP, Wiki, Ticketsystem …)           │
│  ├─ /config    zentrale Anweisungen, Skills, Richtlinien, Modellliste                      │
│  └─ /admin     Verwaltung, Nutzungsstatistik                                              │
│                                                                                           │
│  Modellserver (vLLM / SGLang)   Qwen 4  ·  Embedding-Modell  ·  OCR-Modell                │
└───────────────────────────────────────────────────────────────────────────────────────────┘
```

### 3.3 Warum ein Gateway und nicht direkt zum Modellserver?

- **Anmeldung:** Nur Mitarbeiter, über das Firmenkonto. Der Modellserver bleibt intern.
- **Fairness:** Viele Agent-Schleifen gleichzeitig erzeugen viel Last. Das Gateway
  verteilt Kontingente pro Nutzer und priorisiert interaktive Anfragen vor Unteragenten.
- **CORS und Geheimnisse:** API-Schlüssel für Modell, Suche, MCP-Server liegen nur auf
  dem Server.
- **Server-Werkzeuge:** Websuche, Webseitenabruf (mit Domänenfilter), OCR, Embeddings,
  Konvertierung (z. B. LibreOffice headless für `.doc` → `.docx` → PDF).
- **Zentrale Konfiguration:** Firmenweite Anweisungen und Skills an einer Stelle pflegen.

Das Gateway **speichert standardmäßig keine Dateiinhalte**. Protokolliert werden nur
Metadaten (wer, wann, wie viele Token, welche Werkzeuge) — Details siehe Datenschutz.

## 4. Modell: Qwen 4 und die Alternativen bis dahin

**Stand November 2026:** Alibaba hat Qwen 4 angekündigt (im Training, Varianten bis hin zu
einer offenen 27B-Stufe genannt), aber **kein Veröffentlichungsdatum und keine Lizenz**
bestätigt. Als Vorschau auf die Architektur gibt es Qwen3.8-Flash-Next.

Konsequenzen für den Plan:

- **Alles über die OpenAI-kompatible Chat-API** mit nativem Tool-Calling (vLLM/SGLang mit
  dem passenden Tool-Parser). Kein modellspezifischer Code im Agent-Kern außer einem
  dünnen „Modellprofil“ (Kontextlänge, Bildfähigkeit, Tool-Format-Eigenheiten,
  empfohlene Temperatur, Denkmodus an/aus).
- **Entwicklung mit dem heute besten lokalen Qwen** (z. B. Qwen3.x/3.8-Preview), Umstieg
  auf Qwen 4 = neues Modellprofil + Evaluationslauf (Abschnitt 10).
- **Anforderungen an das Modell**, die vor dem Umstieg geprüft werden:
  - zuverlässiges Tool-Calling über viele Runden (20–100 Werkzeugaufrufe pro Aufgabe),
  - Kontextfenster ≥ 128k Token (besser 256k), sonst häufiger komprimieren,
  - Bildeingabe (für Screenshots, Scans, Fotos — sonst übernimmt das OCR-Modell),
  - Deutsch in guter Qualität.
- **Kapazität:** Eine Agent-Aufgabe verbraucht schnell 50k–500k Eingabe-Token. Deshalb:
  - **Prefix-Caching** im vLLM einschalten und den Prompt so bauen, dass der Anfang
    (Systemprompt, Werkzeugdefinitionen, Anweisungen) stabil bleibt,
  - Werkzeugausgaben kürzen (Abschnitt 6.6),
  - Lasttest mit realistischer Mitarbeiterzahl vor dem Rollout.

### Brauchen wir Embedding- und OCR-Modell?

| Modell | Notwendig? | Wofür |
|---|---|---|
| **OCR** | **Ja, ab Phase 2.** | Gescannte PDFs und Fotos von Dokumenten haben keinen Text. Ohne OCR „sieht“ der Agent dort nichts. Wenn Qwen 4 Bilder gut versteht, kann es Teile davon selbst übernehmen; OCR bleibt für Massenverarbeitung (100 Scans) günstiger. |
| **Embedding** | **Nein für den Start, ja für große Ablagen.** | Claude Code kommt ohne semantische Suche aus (Glob + Grep reichen bei Code). Büroablagen sind anders: Tausende PDFs/Word-Dateien, Fragen wie „Wo steht etwas zur Kündigungsfrist?“. Dafür ein optionales Werkzeug `SemanticSearch` (Phase 4). |

## 5. Funktionsmatrix: Claude Code → Browser Harness

Legende: ✅ vollständig · 🟡 nachgebildet/eingeschränkt · ❌ nicht möglich

| Claude Code | Browser Harness | Status | Umsetzung |
|---|---|---|---|
| `Read` (Text, Bilder, PDF, Notebooks) | `Read` | ✅ | Text direkt; PDF über pdf.js; Bilder an das Modell; DOCX/XLSX/PPTX über Extraktoren |
| `Write` | `Write` | ✅ | `createWritable()`, vorher Sicherung in OPFS |
| `Edit` (exakter Textersatz) | `Edit`, `MultiEdit` | ✅ | Gleiche Semantik: `old_string` muss eindeutig sein; Diff-Ansicht vor dem Schreiben |
| `Glob` | `Glob` | ✅ | Eigener Dateiindex (Pfad, Größe, Änderungsdatum) in IndexedDB, Glob-Matching mit picomatch |
| `Grep` | `Grep` | ✅ | Regex-Suche im Web Worker; nutzt Textcache, damit auch PDF/DOCX durchsuchbar sind |
| `LS` | `List` | ✅ | |
| `Bash` | `Shell` + `Python` | 🟡 | Keine echte Shell. Ersatz: **just-bash** (simulierte Bash in TypeScript mit ~50 Unix-Befehlen, Pipes, Schleifen) und **Pyodide** (Python mit pandas, openpyxl, python-docx; Ordner per `mountNativeFS` direkt eingebunden). Kein `git`, kein `npm`, keine nativen Programme |
| `WebFetch` | `WebFetch` | ✅ | Über Gateway (CORS), HTML → Markdown, Domänen-Allowlist |
| `WebSearch` | `WebSearch` | ✅ | Über Gateway mit SearXNG (selbst gehostet) |
| `TodoWrite` | `Todo` | ✅ | Sichtbare Aufgabenliste im Seitenbereich |
| Planmodus | Planmodus | ✅ | Nur Lesewerkzeuge; Agent legt Plan vor; Nutzer gibt frei |
| Unteragenten (`Task`) | `Task` | ✅ | Weitere Agent-Schleifen im Browser mit eigenem Kontext und eingeschränkten Werkzeugen; laufen parallel (Gateway drosselt) |
| Berechtigungsmodi | Berechtigungsmodi | ✅ | „Nur lesen“ · „Vor jeder Änderung fragen“ · „Änderungen automatisch, Löschen fragen“ |
| Rückfragen (`AskUserQuestion`) | `Ask` | ✅ | Auswahlkarten im Chat |
| Checkpoints / Zurückspulen | Checkpoints | ✅ | Vor jeder Schreiboperation Original in OPFS; „Zurück zu Schritt X“ stellt Dateien und Gesprächsstand wieder her |
| `CLAUDE.md` | `ANWEISUNGEN.md` (bzw. `AGENTS.md`) | ✅ | Ebenen: Firma (Gateway) → Abteilung (Gateway) → Ordner (Datei im Arbeitsordner) → persönlich |
| Gedächtnis (Memory) | Gedächtnis | ✅ | Persönliche Notizen des Agents, lokal in IndexedDB, optional serverseitig synchronisiert |
| Skills | Skills | ✅ | `SKILL.md`-Ordner, zentral im Gateway (Firmen-Skills) und lokal im Arbeitsordner; Laden bei Bedarf wie bei Claude Code |
| Slash-Befehle | Slash-Befehle | ✅ | `/neu`, `/plan`, `/komprimieren`, `/zurück`, `/init` + Skill-Befehle |
| Kontext-Komprimierung | Komprimierung | ✅ | Automatisch bei ~80 % Kontext, Zusammenfassung durch das Modell |
| Sitzungen fortsetzen | Sitzungsliste | ✅ | IndexedDB; Ordnerzugriff wird beim Fortsetzen erneut bestätigt, falls nötig |
| `@datei`-Erwähnungen | `@`-Erwähnungen | ✅ | Autovervollständigung aus dem Dateiindex |
| Bilder einfügen | Einfügen / Drag & Drop | ✅ | Zwischenablage-API, Drag & Drop (auch ganze Dateien in den Chat) |
| — (kein Gegenstück) | Wissenssammlungen | ✅ | Geteiltes Wissen auf dem Gateway: `KnowledgeSearch`, `KnowledgeRead`, `KnowledgeSave`; Teilen mit Kollegen/Abteilung/Firma |
| MCP-Server | MCP | 🟡 | Remote-MCP (Streamable HTTP) über Gateway-Proxy. Keine lokalen stdio-MCP-Server |
| Hooks | Richtlinien | 🟡 | Keine beliebigen Skripte; stattdessen deklarative Regeln vom Gateway („`*.xlsx` in `Buchhaltung/` nie überschreiben“, „vor Löschen immer fragen“) |
| Statuszeile / Kosten | Verbrauchsanzeige | ✅ | Kontextfüllung, Token, Warteschlangenplatz |
| Vorschau (Artifacts) | Vorschau | ✅ | Markdown, HTML, Diagramme (Mermaid), Tabellen in sandboxed iframe |
| Ausgabestile | Ausgabestile | ✅ | z. B. „kurz“, „ausführlich erklären“ |
| `git`, Builds, Tests | — | ❌ | Kein Prozessstart. Für Entwickler bleibt Claude Code/OpenCode das richtige Werkzeug |
| Headless / CI / Zeitpläne | — | ❌ | Braucht einen offenen Tab. Später evtl. serverseitige Jobs für Dateien auf Netzlaufwerken |
| Ganze Festplatte | — | ❌ | Nur freigegebene Ordner (bewusst so) |
| Firefox/Safari | Upload-Modus | 🟡 | Nur lesen + Ergebnis herunterladen |

**Zielgruppe ist damit klar:** Wissensarbeit an Dateien (Dokumente, Tabellen, Texte,
Ablagen, Datenauswertung). Für Software-Entwicklung mit Builds/Git ist ein echter
Harness besser — das ist kein Ziel dieses Projekts.

## 6. Agent-Kern im Detail

### 6.1 Schleife

```
Nutzer-Nachricht
  → Kontext bauen (Systemprompt, Anweisungen, Skills-Übersicht, Gedächtnis, Verlauf)
  → Modell (Streaming) ──► Text an UI
                       └─► Werkzeugaufrufe
                             → Berechtigung prüfen (Modus, Richtlinien, ggf. Rückfrage)
                             → ausführen (Worker), Ergebnis kürzen
                             → Checkpoint bei Schreiboperationen
                             → Ergebnis an Modell, nächste Runde
  → bis keine Werkzeugaufrufe mehr / Abbruch durch Nutzer / Rundenlimit
```

- Läuft in einem **Web Worker**, damit die Oberfläche flüssig bleibt.
- **Abbrechen** jederzeit (AbortController bis zum Gateway durchgereicht).
- **Parallele Werkzeugaufrufe**: Lesewerkzeuge parallel, Schreibwerkzeuge nacheinander.
- **Wiederholungen** bei Gateway-Fehlern/Warteschlange mit Rückmeldung in der UI.

### 6.2 Dateisystem-Abstraktion

Ein Interface `FileSystem` mit drei Implementierungen:

1. `BrowserFs` — File System Access API (Produktion),
2. `MemoryFs` — für Tests und Demos,
3. `NodeFs` — für Evaluationsläufe auf dem Server und spätere Clients.

Alle Pfade intern relativ zum Arbeitsordner mit `/`. **Mehrere Arbeitsordner** pro
Sitzung möglich (wie `--add-dir`), jeweils mit eigenem Präfix.

### 6.3 Dokumentformate

Büroarbeit heißt: PDF, Word, Excel, PowerPoint, E-Mails. Pro Format zwei Richtungen:

| Format | Lesen | Schreiben / Ändern |
|---|---|---|
| PDF | pdf.js (Text + Seitenbilder); ohne Text → OCR | Neu erzeugen (pdf-lib, oder HTML → PDF über Gateway); Formulare ausfüllen mit pdf-lib |
| DOCX | mammoth (→ Markdown) | python-docx in Pyodide (Formatierung bleibt erhalten) oder docx.js für neue Dokumente |
| XLSX/CSV | SheetJS (→ Tabelle/Markdown, pro Blatt) | openpyxl in Pyodide (Formeln, Formate bleiben), pandas für Auswertungen |
| PPTX | JSZip + XML-Text | python-pptx in Pyodide |
| MSG/EML | msgreader / Mail-Parser | — |
| Bilder | direkt ans Modell (wenn bildfähig), sonst OCR | — |
| `.doc`, `.xls` (alt) | Konvertierung über Gateway (LibreOffice headless) | — |

Extrahierter Text landet im **Textcache** (IndexedDB, Schlüssel: Pfad + Änderungsdatum + Größe),
damit `Grep` und spätere semantische Suche nicht jedes Mal neu parsen müssen.

### 6.4 Code-Ausführung

- **Pyodide** im eigenen Worker: Python 3 mit pandas, numpy, openpyxl, python-docx,
  python-pptx, matplotlib. Der Arbeitsordner wird mit `pyodide.mountNativeFS()` eingebunden —
  Python liest und schreibt dann direkt die echten Dateien. Damit kann das Modell Aufgaben
  lösen wie „Füge alle Monatsdateien zu einer Jahresübersicht zusammen“.
- **just-bash** (Vercel, Apache-2.0, Beta) als `Shell`-Werkzeug: `ls`, `cat`, `grep`, `sed`,
  `awk`, `find`, `sort`, `uniq`, `wc`, Pipes, Schleifen. Modelle sind stark auf Bash
  trainiert; eine vertraute Shell senkt Fehlerquoten. Anbindung über einen eigenen
  Dateisystem-Adapter auf `BrowserFs` (Machbarkeit im Spike prüfen).
- **Kein Netzwerk** aus der Sandbox: Worker bekommen per CSP nur Zugriff aufs Gateway;
  Pyodide-Pakete werden vom eigenen Server ausgeliefert.
- **Zeit- und Speicherlimits**, Abbruch durch Beenden des Workers.

### 6.5 Berechtigungen und Sicherheit der Aktionen

- Jedes Werkzeug ist als **lesend**, **schreibend** oder **zerstörend** markiert.
- **Löschen** verschiebt in `.papierkorb/` im Arbeitsordner (plus Kopie in OPFS).
  Endgültig löschen nur per Klick des Nutzers.
- **Schreiben** zeigt Diff (Text) bzw. Vorher/Nachher-Vorschau (Tabelle, Dokument).
- **Python/Shell** zeigt das Skript vor der Ausführung (im Modus „fragen“) und meldet
  danach, welche Dateien sich geändert haben (Vergleich Dateiindex vorher/nachher).
- **Richtlinien vom Gateway** können Pfade sperren oder Rückfragen erzwingen.

### 6.6 Kontextverwaltung

- Werkzeugausgaben begrenzen (z. B. `Read` max. 2000 Zeilen, `Grep` max. N Treffer,
  Tabellen als Ausschnitt mit Hinweis „…weitere 4.812 Zeilen“).
- Große Dateien seitenweise lesen (`offset`/`limit`, bei PDF Seitenbereiche).
- Automatische Komprimierung, wenn der Kontext ~80 % erreicht.
- Unteragenten für Recherche, damit der Hauptkontext sauber bleibt.

### 6.7 Prompt-Aufbau

Stabiler Präfix (für Prefix-Caching): Systemprompt → Werkzeugdefinitionen →
Firmen-/Abteilungsanweisungen → Skills-Übersicht. Danach variabel: Ordneranweisungen,
Gedächtnis, Umgebungsinfo (Ordnername, Dateianzahl, Datum), Verlauf.

### 6.8 Wissenssammlungen (geteiltes Wissen)

Neben dem persönlichen Gedächtnis (nur für den eigenen Agenten) gibt es **Wissenssammlungen**
auf dem Gateway — gemeinsames Wissen, das Menschen und Agent nutzen:

- **Sammlung** = Name, Beschreibung, Besitzer, Sichtbarkeit: *nur ich* · *ausgewählte Kollegen*
  · *meine Abteilung* · *ganze Firma*; Rollen *Lesen* / *Bearbeiten* (Standardrolle für
  Abteilung/Firma plus einzeln eingeladene Kollegen). Kollegen findet man über ein
  Nutzerverzeichnis aller, die sich schon einmal angemeldet haben.
- **Eintrag** = Titel, Markdown-Inhalt, Schlagworte, Quelle (z. B. Datei), Autor, Stand.
- **Anlegen**: in der Oberfläche (Editor), aus einer Datei („Datei als Wissen übernehmen“ —
  Text wird im Browser extrahiert), aus einer Chat-Antwort („Als Wissen speichern“) oder
  durch den Agenten auf Wunsch („merk dir das für die Abteilung“, mit Rückfrage).
- **Suche**: Volltext (SQLite FTS5) und — wenn ein Embedding-Modell angebunden ist —
  semantisch, kombiniert per Reciprocal Rank Fusion. Der Agent sieht im Systemprompt,
  welche Sammlungen es gibt, und sucht dort, bevor er bei internen Fragen rät.
- **Rechte** werden ausschließlich auf dem Server geprüft; Einträge enthalten nur, was
  Menschen bewusst speichern (keine automatische Übernahme von Dateien).

## 7. Oberfläche

- **Startseite:** „Arbeitsordner wählen“ + zuletzt genutzte Ordner + Beispielaufgaben
  („Fasse alle PDFs in diesem Ordner zusammen“, „Erstelle aus den Rechnungen eine
  Excel-Übersicht“, „Benenne die Fotos nach Aufnahmedatum um“).
- **Arbeitsansicht:** links Dateibaum (geänderte Dateien markiert), Mitte Chat, rechts
  Todo-Liste / Plan / Vorschau.
- **Änderungen:** Diff-Ansicht für Text, Tabellenvergleich für Excel, Vorschau für Word/PDF.
  „Übernehmen“, „Ablehnen“, „Alle übernehmen“.
- **Verlauf:** Sitzungsliste, „Zurück zu diesem Schritt“.
- **Einstellungen:** Berechtigungsmodus, Ausgabestil, persönliche Anweisungen, Skills.
- **PWA:** Installierbar als „App“ (Startmenü-Eintrag, eigenes Fenster) — ohne Installer,
  einfach über den Browser. Die IT kann sie per Richtlinie für alle verteilen.
- Optik nach den Projektregeln: nicht generisch, eigenständig, ruhig (siehe spätere DESIGN.md).

## 8. Datenschutz, Sicherheit, Betrieb

**Datenschutz / Mitbestimmung**

- Dateiinhalte verlassen den Rechner nur Richtung eigener Modellserver.
- Gateway protokolliert standardmäßig **keine Inhalte**, nur Metadaten. Inhaltsprotokolle
  höchstens zur Fehlersuche, befristet, per Einstellung.
- Ein Werkzeug, das Nutzung je Mitarbeiter protokolliert, ist in Deutschland
  **mitbestimmungspflichtig** (§ 87 Abs. 1 Nr. 6 BetrVG). Betriebsrat und
  Datenschutzbeauftragten früh einbinden; Statistik möglichst aggregiert.

**Prompt-Injection** (Dateien oder Webseiten enthalten Anweisungen an das Modell)

- Ausgehende Kanäle minimieren: `WebFetch` nur mit Allowlist bzw. ohne Dateiinhalte in
  URLs; Sandbox ohne Netzwerk; keine automatischen E-Mails o. Ä.
- Zerstörende Aktionen immer mit Rückfrage, Papierkorb statt Löschen.
- Inhalte aus Werkzeugen im Prompt klar als Daten markieren.

**Web-Sicherheit**

- Strikte CSP, alle Bibliotheken selbst gehostet (kein CDN), Subresource Integrity.
- Vorschau-Inhalte (HTML vom Modell) nur in `sandbox`-iframes ohne Skriptzugriff auf die App.
- Ursprung (Origin) nur für diese App — keine anderen Anwendungen auf derselben Domain,
  da Ordnerberechtigungen am Origin hängen.

**Betrieb**

- Docker Compose: Gateway, SearXNG, OCR, Embedding, Konvertierung; vLLM separat auf dem GPU-Server.
- Metriken: Wartezeit, Token pro Nutzer/Abteilung, Fehlerquote der Werkzeugaufrufe.
- Rollout schrittweise: Pilotgruppe → Abteilung → Firma.

## 9. Technik und Projektstruktur

- **Sprache:** TypeScript durchgehend (Kern, Oberfläche, Gateway) — ein Agent-Kern für
  Browser, Node und später Office-Add-ins (die ebenfalls HTML/JS sind).
- **Oberfläche:** Vite + React (oder Svelte — Entscheidung im Spike), PWA.
- **Gateway:** Node mit Hono; OIDC; Weiterleitung an vLLM (oder LiteLLM davor, falls
  mehrere Modelle/Server).
- **Tests:** Vitest für Kern und Werkzeuge (gegen `MemoryFs`), Playwright für die
  Oberfläche (Chromium unterstützt die API; Ordnerauswahl wird im Test gemockt).

```
browser-harness/
├─ packages/
│  ├─ agent-core/      Schleife, Kontext, Komprimierung, Berechtigungen, Unteragenten
│  ├─ fs/              FileSystem-Interface + BrowserFs, MemoryFs, NodeFs
│  ├─ tools/           Read, Write, Edit, Glob, Grep, List, Todo, Task, Ask, WebFetch …
│  ├─ documents/       Extraktion und Erzeugung von PDF/DOCX/XLSX/PPTX
│  ├─ sandbox/         Pyodide- und just-bash-Worker
│  └─ model-client/    OpenAI-kompatibler Client, Modellprofile, Streaming
├─ apps/
│  ├─ web/             Weboberfläche (PWA)
│  └─ gateway/         Server
├─ evals/              Aufgaben + Bewertung für Modellvergleiche
└─ deploy/             Docker Compose, Beispielkonfiguration, Gruppenrichtlinien
```

## 10. Qualität messen: Evaluationen

Ein lokaler Agent steht und fällt mit dem Modell. Deshalb von Anfang an ein Satz
**realistischer Aufgaben** mit Beispielordnern (anonymisiert), z. B.:

- „Erstelle eine Tabelle mit Rechnungsnummer, Datum, Betrag aus allen PDFs in `Rechnungen/`.“
- „Ersetze in allen Word-Vorlagen die alte Adresse durch die neue.“
- „Finde alle Verträge mit einer Kündigungsfrist unter 3 Monaten.“
- „Benenne die Dateien nach dem Schema `JJJJ-MM-TT_Titel` um.“

Läuft headless mit `NodeFs` gegen das Gateway. Gemessen: Erfolg (automatisch prüfbar),
Anzahl Werkzeugaufrufe, Token, Laufzeit, fehlerhafte Tool-Calls. So wird der Umstieg
auf Qwen 4 eine Messung statt eines Bauchgefühls.

## 11. Umsetzungsphasen

### Phase 0 — Spike (ca. 1–2 Wochen)

Ziel: die riskanten Annahmen prüfen, bevor gebaut wird.

- [ ] File System Access API auf den echten Firmenrechnern: Edge-Version, Richtlinien,
      persistente Berechtigung, Netzlaufwerke, OneDrive-Ordner, Geschwindigkeit bei
      10.000+ Dateien.
- [ ] Tool-Calling-Qualität des aktuell besten lokalen Qwen über vLLM: 30 Runden ohne Fehler?
- [ ] Pyodide mit `mountNativeFS` auf freigegebenem Ordner: openpyxl ändert eine echte Excel-Datei.
- [ ] just-bash mit eigenem Dateisystem-Adapter.
- [ ] Durchsatz: Wie viele gleichzeitige Agent-Sitzungen trägt der GPU-Server?

### Phase 1 — MVP

- Gateway mit OIDC und Modell-Proxy
- Ordner wählen und merken, Dateibaum
- Werkzeuge: `List`, `Glob`, `Grep`, `Read` (Text), `Write`, `Edit`, `Todo`, `Ask`
- Diff-Ansicht, Berechtigungsmodi, Papierkorb, Checkpoints
- Sitzungen in IndexedDB, Abbrechen, Streaming
- Ordneranweisungen (`ANWEISUNGEN.md`), `/init`
- Evaluationsgerüst mit 10 Aufgaben

### Phase 2 — Bürodokumente

- PDF/DOCX/XLSX/PPTX lesen, Textcache, Grep über Dokumente
- OCR über Gateway, Bilder an das Modell
- Pyodide-Werkzeug `Python` (Excel/Word schreiben, Auswertungen, Diagramme)
- Vorschau für Tabellen und Dokumente

### Phase 3 — Claude-Code-Komfort

- Planmodus, Unteragenten (`Task`), Kontext-Komprimierung
- Skills (zentral + lokal), Slash-Befehle, Gedächtnis
- `Shell` (just-bash), `WebSearch`, `WebFetch`
- Zentrale Anweisungen und Richtlinien im Gateway, Admin-Oberfläche

### Phase 4 — Große Ablagen und Anbindungen

- Semantische Suche (Embedding-Modell, Index lokal im Browser, hybrid mit Volltext)
- Wissenssammlungen: anlegen, teilen, durchsuchen (Abschnitt 6.8)
- MCP-Proxy zu internen Systemen
- Nutzungsstatistik (aggregiert), Lasttests, Rollout

### Phase 5 — Suite

- **Office-Add-ins** (Word, Excel, Outlook): gleicher Agent-Kern, Dokument statt Ordner
  als „Dateisystem“
- weitere Clients (z. B. Browser-Erweiterung für Webanwendungen, VS-Code-Erweiterung)
- Gateway wird zur zentralen KI-Plattform der Firma (Modelle, Skills, MCP, Richtlinien)

## 12. Risiken

| Risiko | Auswirkung | Gegenmaßnahme |
|---|---|---|
| Qwen 4 erscheint später, ohne offene Gewichte oder mit ungünstiger Lizenz | Zielmodell fehlt | Modellprofile; Entwicklung mit aktuellem Qwen; Evals entscheiden |
| Tool-Calling des lokalen Modells unzuverlässig | Agent bricht ab, Fehler in Dateien | Robuste Parser, Wiederholung bei ungültigen Aufrufen, einfache Werkzeugschemata, Checkpoints |
| GPU-Kapazität reicht nicht | Wartezeiten | Kontingente, Prefix-Caching, Ausgaben kürzen, kleinere Modelle für Unteragenten |
| Firmenbrowser/Richtlinien blockieren die API | Kernfunktion fehlt | Im Spike klären, Gruppenrichtlinie mit der IT abstimmen |
| Netzlaufwerke langsam | Suche träge | Dateiindex + Textcache, Suche im Worker, Hinweis in der UI |
| Formatverlust beim Ändern von Word/Excel | Vertrauensverlust | Bibliotheken, die Formatierung erhalten (openpyxl, python-docx); Vorschau vor dem Speichern; Original im Papierkorb |
| Prompt-Injection über Dokumente | Ungewollte Aktionen | Kein Netzwerk aus der Sandbox, Allowlists, Rückfragen bei Schreib-/Löschaktionen |
| Mitbestimmung/Datenschutz | Verzögerter Rollout | Betriebsrat früh einbinden, keine Inhaltsprotokolle |

## 13. Offene Fragen

1. Welcher Browser ist Firmenstandard (Edge? Version?) und wer verwaltet die Richtlinien?
2. Windows, macOS oder gemischt? Liegen Arbeitsdateien lokal, auf Netzlaufwerken, in OneDrive/SharePoint?
3. Welcher Identitätsanbieter (Entra ID, Keycloak, …)?
4. Welche Inferenz-Software läuft heute (vLLM, SGLang, Ollama, llama.cpp)? Welche GPUs?
5. Welche Embedding- und OCR-Modelle laufen bereits, mit welcher API?
6. Wie viele Mitarbeiter sollen es gleichzeitig nutzen können?
7. Welche drei bis fünf Aufgaben sind für die Pilotgruppe am wichtigsten? (→ Evals)
8. Gibt es interne Systeme (ERP, DMS, Wiki), die später per MCP angebunden werden sollen?

## Quellen

- [MDN: File System API](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API)
- [Chrome: Persistente Berechtigungen für die File System Access API](https://developer.chrome.com/blog/persistent-permissions-for-the-file-system-access-api?hl=de)
- [MDN: FileSystemObserver](https://developer.mozilla.org/docs/Web/API/FileSystemObserver)
- [vercel-labs/just-bash](https://github.com/vercel-labs/just-bash)
- [Pyodide: Zugriff auf lokale Dateisysteme (`mountNativeFS`)](https://pyodide.org/en/stable/usage/accessing-files.html)
- [Qwen 4: Stand der Veröffentlichung (qcode.cc)](https://qcode.cc/en/qwen-4-release-date)
- [Qwen3.8-Flash-Next als Vorschau der Qwen-4-Architektur](https://rits.shanghai.nyu.edu/ai/qwen3-8-flash-next-qwen4-preview/)
