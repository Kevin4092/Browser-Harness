# Browser Harness

[English](README.md) · **Deutsch**

Ein KI-Agent im Browser für die ganze Firma: Mitarbeiter öffnen eine interne Webseite,
geben einen Ordner auf ihrem Rechner frei und arbeiten mit einem selbst
betriebenen Modell an ihren Dateien — **ohne Installation**. Dazu kommen geteilte
Wissenssammlungen und ein Office-Add-in für Word, Excel, PowerPoint und Outlook.

![Browser Harness fragt vor einer Dateiänderung nach und zeigt sie als nachverfolgte Änderung](docs/images/approval.png)

> **Stand:** frühe Fassung (0.1). Vor dem Einsatz bitte die [Grenzen](#grenzen) lesen. Oberfläche und Dokumentation sind deutsch.

Konzept: [PLAN.md](PLAN.md) · Gestaltung: [DESIGN.md](DESIGN.md) (Designschema Kreide) · Betrieb: [deploy/BETRIEB.md](deploy/BETRIEB.md) ·
Abgleich mit Claude Code: [docs/ABGLEICH-CLAUDE-CODE.md](docs/ABGLEICH-CLAUDE-CODE.md) · Ideen für später: [docs/IDEEN.md](docs/IDEEN.md) ·
Plugins: [docs/PLUGINS.md](docs/PLUGINS.md)

## Schnellstart (Entwicklung, ohne GPU)

Voraussetzung: Node.js 22 oder neuer, empfohlen 26 (so läuft es auch im Docker-Image).

```bash
git clone https://github.com/Kevin4092/Browser-Harness.git
cd Browser-Harness
npm install
npm run dev:gateway      # Terminal 1: Gateway auf http://localhost:8787 (Entwicklungs-Anmeldung, Testmodell)
npm run dev:web          # Terminal 2: Web-App auf http://localhost:5180
```

Dann <http://localhost:5180/?demo=1> öffnen — das bindet einen Beispielordner ein.
Ohne echtes Modell antwortet das **Testmodell** im Gateway regelbasiert und löst echte
Werkzeugaufrufe aus, z. B.: „liste die Dateien“, „lies notiz.txt“,
„ersetze "Dienstag" durch "Mittwoch" in notiz.txt“, „python: print(1+1)“,
„shell: ls -la“, „plane Umzug: A, B und C“, `/plan` und danach eine Aufgabe.

Im Entwicklungsmodus ist jeder als Administrator angemeldet, und das Gateway lauscht nur auf `127.0.0.1`.
Diesen Modus nie im Netz erreichbar machen.

Ein echtes Modell (vLLM/SGLang mit OpenAI-API) wird in `apps/gateway/config.json`
eingetragen (Vorlage: `apps/gateway/config.example.json`). Die Vorlage ist für den Produktivbetrieb gedacht:
lokal `auth.mode` auf `dev` setzen, `publicUrl` entfernen und nicht vorhandene Dienste löschen.

Betrieb für die ganze Firma mit Docker Compose: [deploy/BETRIEB.md](deploy/BETRIEB.md).

## Was drin ist

| Teil | Ordner | Inhalt |
|---|---|---|
| Dateisystem | `packages/fs` | File System Access API (`BrowserFs`), mehrere Arbeitsordner (`MountFs`), Speicher- und Node-Variante, Glob |
| Modell-Client | `packages/model-client` | OpenAI-kompatibel mit Streaming, Tool-Calls, Qwen-Denkmodus, Wiederholung, Warteschlange; Gateway-Vertrag, fängt versehentlich chinesische Stellen (Qwen) ab und lässt sie auf Deutsch neu schreiben |
| Agent-Kern | `packages/agent-core` | Agent-Schleife, Berechtigungsmodi und Regeln (`Shell(ls *)`, `Write(Berichte/**)`), Hooks, eigene Befehle/Agenten/Ausgabestile (`.harness/` oder `.claude/`), Checkpoints/Zurückspulen, Papierkorb, Unteragenten, Planmodus, Einsteuern, Denkmodus, Hintergrundaufgaben, Kontext-Komprimierung, Skills, Gedächtnis, Slash-Befehle |
| Werkzeuge | `packages/tools` | Read (auch Notebooks), Write, Edit, MultiEdit, NotebookEdit, List, Glob, Grep (auch in PDF/Word/Excel), Move, Mkdir, Delete, CreateDocument, OfficeEdit (Word, Excel und PowerPoint gezielt ändern, in Word auch mit Änderungsverfolgung und Kommentaren), PDF-Formulare, PdfPages (PDFs zusammenführen, aufteilen, umsortieren, stempeln), MailMerge (Serienbriefe aus Word- oder PDF-Vorlage und Tabelle), Compare (zwei Dokumentfassungen), Batch (eine Aufgabe für viele Dateien, mit Wiederaufnahme), InvoiceRead/InvoiceExport (E-Rechnungen: XRechnung, ZUGFeRD/Factur-X), PdfOcr (Scans durchsuchbar machen), PdfExport (Word, Excel und PowerPoint als PDF, mit Office-Editor), Calendar (Termine und Fristen als .ics), Unpack (ZIP, E-Mail-Anhänge), Zip, Copy, Python, Shell (auch im Hintergrund), JobOutput/JobStop, Todo, Ask, Task, ExitPlanMode, ToolSearch, Skill, Memory, Research, WebSearch, WebFetch, SemanticSearch, Knowledge*, MCP-Werkzeuge und -Ressourcen |
| Dokumente | `packages/documents` | PDF, DOCX, XLSX/XLS/ODS/CSV, PPTX, ODT, E-Mail (eml/msg), Bilder; Erzeugen von DOCX/PDF/XLSX/PPTX |
| Sandbox | `packages/sandbox` | Python (Pyodide, Web Worker) und simulierte Bash (just-bash) auf dem freigegebenen Ordner |
| Gateway | `apps/gateway` | Anmeldung (OIDC, Zitadel, GitHub, OAuth 2.0; auch mehrere Anbieter), Modell-Proxy mit Warteschlange und Kontingenten, Testmodell, Websuche, Webabruf mit SSRF-Schutz, OCR, Embeddings, MCP-Proxy, Wissenssammlungen (FTS5 + Embeddings), Assistenten, Ankündigungen, Rückmeldungen (Zählung ohne Personenbezug, freiwillige Fälle), eigenes Tageskontingent, Bild-/Sprachdienste (OpenAI-kompatibel), HTML-Sandbox, Erweiterungen je Abteilung, Admin-Statistik |
| Web-App | `apps/web` | Hauptoberfläche (PWA), Agent im Web Worker, Rückfragen mit Vorschau, Live-Ansicht für Word, Excel und PowerPoint neben dem Chat (markiert Geändertes, rechnet Formeln nach, Auswahl in den Chat übernehmen), Wissen (auch Dateien hochladen), Assistenten (eigene Systemprompts), Antworten neu erzeugen/bearbeiten mit Versionen, Quellenangaben, Projekte, Sitzungsgruppen/Archiv/Volltextsuche, temporärer Chat, geplante Aufgaben (nur bei offenem Tab, Verpasstes wird nachgeholt), Dateien von außerhalb anhängen, Antwort als Word/PDF speichern und drucken, Sitzung als Datei weitergeben und importieren, Rückmeldung zu Antworten, eigenes Tageskontingent, Befehlspalette (Strg+K), Rundgang beim ersten Start, Mermaid/Formeln/HTML-Vorschau, Bildgenerierung, Spracheingabe und Vorlesen, Ankündigungsbanner, Einstellungen, Verwaltung (Modelle und Dienste eintragen und testen, Nutzung, Vorgaben) |
| Office-Editor | `deploy`, `apps/gateway` | Optional: Word, Excel und PowerPoint direkt neben dem Chat bearbeiten (Euro-Office, selbst betrieben). Markierte Stellen gehen mit der Nachricht mit, gespeichert wird in den freigegebenen Ordner. Einrichtung: [deploy/BETRIEB.md](deploy/BETRIEB.md), Abschnitt „Office-Editor (Euro-Office)“ |
| Tiefe Recherche | `packages/tools/src/research` | `/recherche <Frage>`: Plan bestätigen, dann fest programmierte Suchrunden im Web, in Dateien, Wissen und offenen Browser-Tabs; jedes Zitat wird gegen die Quelle geprüft, der Bericht nennt nummerierte Quellen. Keine Unteragenten, normalerweise ein Modellaufruf gleichzeitig. Verbrauch und Einstellungen: [deploy/BETRIEB.md](deploy/BETRIEB.md), Abschnitt „Tiefe Recherche“ |
| Browser neben dem Chat | `deploy/browser`, `apps/gateway` | Optional: ein Browser auf dem Server, den der Nutzer live sieht und selbst bedient (Anmeldung inklusive). Der Agent liest freigegebene Seiten, bedient sie und schreibt formatiert hinein; Speichern, Senden und Löschen fragen immer nach. Einrichtung: [deploy/BETRIEB.md](deploy/BETRIEB.md), Abschnitt „Browser neben dem Chat“ |
| Office-Add-in | `apps/office-addin` | Task Pane für Word/Excel/PowerPoint, Outlook-Add-in (nur Entwürfe, nie selbst senden) |
| Headless | `apps/cli` | Agent ohne Oberfläche (wie `claude -p`), z. B. für automatische Läufe auf Netzlaufwerken. Python ist aus (`--python` schaltet es ein), Erlaubnisse und Hooks aus dem Ordner gelten nur mit `--vertraue-ordner` |
| Evaluationen | `evals` | 16 Büroaufgaben mit Musterlösungen zum Vergleich von Modellen |
| Betrieb | `deploy` | Dockerfile, Compose (Gateway, SearXNG, Caddy, Office-Editor, vLLM-Beispiel), Browser-Gruppenrichtlinien, Betriebshandbuch |

## Plugins

Browser Harness ist auf lokale Modelle ausgelegt und bleibt es. Wer etwas Eigenes braucht, baut es als Plugin ein, statt den
Quellcode zu ändern. Ein Plugin ist ein Ordner mit `plugin.json` und einem JavaScript-Modul außerhalb dieses Repositorys. Es kann

- weitere Modelle anbieten, der Zugangsschlüssel lässt sich im laufenden Betrieb ändern,
- eigene Seiten unter `/plugins/<name>/` zeigen, mit der normalen Anmeldung und ohne Angabe nur für Administratoren,
- kleine Werte speichern, Geheimnisse verschlüsselt.

`BH_PLUGINS_DIR` zeigt auf den Ordner mit den Plugins; ohne die Einstellung ändert sich nichts. Modelle, die Daten an fremde
Dienste schicken, sind als extern gekennzeichnet, und ein Modell aus einem Plugin wird nie zum Standardmodell.

**Eigene Plugins und trotzdem Updates:** Lass deinen Mirror oder Fork unverändert, halte die Plugins in einem eigenen
Repository oder Branch und lege sie beim Bau in ein abgeleitetes Image. Ein Update ist dann: Mirror nachziehen, Gateway-Image
bauen, abgeleitetes Image bauen.

Plugins sind vertrauenswürdiger Servercode mit allen Rechten des Gateways. Lege nur ab, was du selbst geprüft hast.
Schnittstelle, Beispiel und Dockerfile: [docs/PLUGINS.md](docs/PLUGINS.md).

## Befehle

```bash
npm test                  # alle Tests (Vitest)
npm run typecheck         # TypeScript
npm run build             # Web-App und Office-Add-in bauen
npm run bh -- -p "Fasse alle PDFs zusammen" --ordner ./ablage --base-url http://gpu:8000 --modell qwen4
npm run evals -- --reference                          # Bewertungsgerüst mit Musterlösungen prüfen
npm run evals -- --base-url http://gpu:8000 --model qwen4   # Modell messen
```

## Grenzen

- Schreibzugriff auf lokale Ordner nur in Chromium-Browsern (Edge, Chrome); Firefox/Safari
  im eingeschränkten Upload-Modus.
- Keine echten Programme (kein git, npm, Systembefehle) — Python und Shell laufen simuliert
  im Browser.
- Geplante Aufgaben und Recherchen laufen nur, solange der Tab offen ist.
- Der Browser auf dem Server ist mit Beispielseiten getestet, noch nicht mit einem echten Confluence oder einer Firmen-Anmeldung.
  Herunterladen, Hochladen und WebGL gehen darin nicht. Welche Knöpfe etwas auslösen, erkennt er an der Beschriftung: eine
  Vorsichtsmaßnahme, keine Garantie.
- Rechercheberichte können Fehler enthalten. Die Belegprüfung zeigt nur, dass es in der Quelle steht, nicht, dass es stimmt.
- Dateien und Webseiten können Text enthalten, der den Agenten manipulieren soll (Prompt-Injection). Rückfragen
  senken das Risiko, beseitigen es aber nicht.
- Das Office-Add-in ist gegen eine Office-Attrappe getestet, nicht in echtem Office.
- Das Docker-Image des Gateways ist gebaut und getestet (Node 26, samt Pyodide). Das vollständige
  Compose-Setup mit Anmeldung, TLS und echtem Modell ist noch wenig erprobt: vor dem Einsatz selbst testen.

## Mitmachen

Hinweise stehen in [CONTRIBUTING.md](CONTRIBUTING.md) (englisch, Beiträge gern auch auf Deutsch).
Sicherheitslücken bitte nicht öffentlich melden, sondern wie in [SECURITY.md](SECURITY.md) beschrieben.

## Lizenz

[Apache License 2.0](LICENSE). Schriften und mitgelieferte Bibliotheken behalten ihre eigenen Lizenzen, siehe
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

Dieses Projekt hat nichts mit [browser-use/browser-harness](https://github.com/browser-use/browser-harness) zu tun, mit dem
Coding-Agenten einen Chrome-Browser steuern. Es steht auch in keiner Verbindung zu Anthropic.
