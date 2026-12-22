# Browser Harness

Ein KI-Agent im Browser für die ganze Firma: Mitarbeiter öffnen eine interne Webseite,
geben einen Ordner auf ihrem Rechner frei und arbeiten mit dem firmeneigenen Modell
(geplant: Qwen 4) an ihren Dateien — **ohne Installation**. Dazu kommen geteilte
Wissenssammlungen und ein Office-Add-in für Word, Excel, PowerPoint und Outlook.

Konzept: [PLAN.md](PLAN.md) · Gestaltung: [DESIGN.md](DESIGN.md) (Designschema Kreide) · Betrieb: [deploy/BETRIEB.md](deploy/BETRIEB.md) ·
Abgleich mit Claude Code: [docs/ABGLEICH-CLAUDE-CODE.md](docs/ABGLEICH-CLAUDE-CODE.md) · Ideen für später: [docs/IDEEN.md](docs/IDEEN.md)

## Schnellstart (Entwicklung, ohne GPU)

```bash
npm install
npm run dev:gateway      # Gateway auf http://localhost:8787 (Entwicklungs-Anmeldung, Testmodell)
npm run dev:web          # Web-App auf http://localhost:5180
```

Dann <http://localhost:5180/?demo=1> öffnen — das bindet einen Beispielordner ein.
Ohne echtes Modell antwortet das **Testmodell** im Gateway regelbasiert und löst echte
Werkzeugaufrufe aus, z. B.: „liste die Dateien“, „lies notiz.txt“,
„ersetze "Dienstag" durch "Mittwoch" in notiz.txt“, „python: print(1+1)“,
„shell: ls -la“, „plane Umzug: A, B und C“, `/plan` und danach eine Aufgabe.

Ein echtes Modell (vLLM/SGLang mit OpenAI-API) wird in `apps/gateway/config.json`
eingetragen (Vorlage: `apps/gateway/config.example.json`).

## Was drin ist

| Teil | Ordner | Inhalt |
|---|---|---|
| Dateisystem | `packages/fs` | File System Access API (`BrowserFs`), mehrere Arbeitsordner (`MountFs`), Speicher- und Node-Variante, Glob |
| Modell-Client | `packages/model-client` | OpenAI-kompatibel mit Streaming, Tool-Calls, Qwen-Denkmodus, Wiederholung, Warteschlange; Gateway-Vertrag, fängt versehentlich chinesische Stellen (Qwen) ab und lässt sie auf Deutsch neu schreiben |
| Agent-Kern | `packages/agent-core` | Agent-Schleife, Berechtigungsmodi und Regeln (`Shell(ls *)`, `Write(Berichte/**)`), Hooks, eigene Befehle/Agenten/Ausgabestile (`.harness/` oder `.claude/`), Checkpoints/Zurückspulen, Papierkorb, Unteragenten, Planmodus, Einsteuern, Denkmodus, Hintergrundaufgaben, Kontext-Komprimierung, Skills, Gedächtnis, Slash-Befehle |
| Werkzeuge | `packages/tools` | Read (auch Notebooks), Write, Edit, MultiEdit, NotebookEdit, List, Glob, Grep (auch in PDF/Word/Excel), Move, Mkdir, Delete, CreateDocument, OfficeEdit (Word, Excel und PowerPoint gezielt ändern, in Word auch mit Änderungsverfolgung und Kommentaren), PDF-Formulare, PdfPages (PDFs zusammenführen, aufteilen, umsortieren, stempeln), MailMerge (Serienbriefe aus Word- oder PDF-Vorlage und Tabelle), Compare (zwei Dokumentfassungen), Batch (eine Aufgabe für viele Dateien, mit Wiederaufnahme), InvoiceRead/InvoiceExport (E-Rechnungen: XRechnung, ZUGFeRD/Factur-X), PdfOcr (Scans durchsuchbar machen), Calendar (Termine und Fristen als .ics), Unpack (ZIP, E-Mail-Anhänge), Zip, Copy, Python, Shell (auch im Hintergrund), JobOutput/JobStop, Todo, Ask, Task, ExitPlanMode, ToolSearch, Skill, Memory, Research, WebSearch, WebFetch, SemanticSearch, Knowledge*, MCP-Werkzeuge und -Ressourcen |
| Dokumente | `packages/documents` | PDF, DOCX, XLSX/XLS/ODS/CSV, PPTX, ODT, E-Mail (eml/msg), Bilder; Erzeugen von DOCX/PDF/XLSX/PPTX |
| Sandbox | `packages/sandbox` | Python (Pyodide, Web Worker) und simulierte Bash (just-bash) auf dem freigegebenen Ordner |
| Tiefe Recherche | `packages/tools/src/research` | `/recherche <Frage>`: Plan bestätigen, dann fest programmierte Suchrunden im Web, in Dateien, Wissen und offenen Browser-Tabs; jedes Zitat wird gegen die Quelle geprüft, der Bericht nennt nummerierte Quellen. Keine Unteragenten, normalerweise ein Modellaufruf gleichzeitig. Verbrauch und Einstellungen: [deploy/BETRIEB.md](deploy/BETRIEB.md), Abschnitt „Tiefe Recherche“ |
| Gateway | `apps/gateway` | Anmeldung (OIDC, Zitadel, GitHub, OAuth 2.0; auch mehrere Anbieter), Modell-Proxy mit Warteschlange und Kontingenten, Testmodell, Websuche, Webabruf mit SSRF-Schutz, OCR, Embeddings, Konvertierung, MCP-Proxy, Wissenssammlungen (FTS5 + Embeddings), Assistenten, Ankündigungen, Rückmeldungen (Zählung ohne Personenbezug, freiwillige Fälle), eigenes Tageskontingent, Bild-/Sprachdienste (OpenAI-kompatibel), HTML-Sandbox, Erweiterungen je Abteilung, Admin-Statistik |
| Web-App | `apps/web` | Hauptoberfläche (PWA), Agent im Web Worker, Rückfragen mit Vorschau, Live-Ansicht für Word, Excel und PowerPoint neben dem Chat (markiert Geändertes, rechnet Formeln nach, Auswahl in den Chat übernehmen), Wissen, Assistenten (eigene Systemprompts), Antworten neu erzeugen/bearbeiten mit Versionen, Quellenangaben, Sitzungsordner/Archiv/Volltextsuche, temporärer Chat, geplante Aufgaben (nur bei offenem Tab, Verpasstes wird nachgeholt), Dateien von außerhalb anhängen, Antwort als Word/PDF speichern und drucken, Sitzung als Datei weitergeben und importieren, Rückmeldung zu Antworten, eigenes Tageskontingent, Befehlspalette (Strg+K), Rundgang beim ersten Start, Mermaid/Formeln/HTML-Vorschau, Bildgenerierung, Spracheingabe und Vorlesen, Ankündigungsbanner, Einstellungen, Verwaltung |
| Office-Editor | `deploy`, `apps/gateway` | Optional: Word, Excel und PowerPoint direkt neben dem Chat bearbeiten (Euro-Office, selbst betrieben). Markierte Stellen gehen mit der Nachricht mit, gespeichert wird in den freigegebenen Ordner. Einrichtung: [deploy/BETRIEB.md](deploy/BETRIEB.md), Abschnitt „Office-Editor (Euro-Office)“ |
| Browser neben dem Chat | `deploy/browser`, `apps/gateway` | Optional: ein Browser auf dem Server, den der Nutzer live sieht und selbst bedient (Anmeldung inklusive). Der Agent liest freigegebene Seiten, bedient sie und schreibt formatiert hinein; Speichern, Senden und Löschen fragen immer nach. Einrichtung: [deploy/BETRIEB.md](deploy/BETRIEB.md), Abschnitt „Browser neben dem Chat“ |
| Office-Add-in | `apps/office-addin` | Task Pane für Word/Excel/PowerPoint, Outlook-Add-in (nur Entwürfe, nie selbst senden) |
| Headless | `apps/cli` | Agent ohne Oberfläche (wie `claude -p`), z. B. für automatische Läufe auf Netzlaufwerken |
| Evaluationen | `evals` | 16 Büroaufgaben mit Musterlösungen zum Vergleich von Modellen |
| Betrieb | `deploy` | Dockerfile, Compose (Gateway, SearXNG, Caddy, Office-Editor, vLLM-Beispiel), Browser-Gruppenrichtlinien, Betriebshandbuch |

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
- Das Office-Add-in ist gegen eine Office-Attrappe getestet, nicht in echtem Office.
- Docker-Image, Pyodide-Offline-Download und LibreOffice-Konvertierung sind geschrieben,
  aber noch nicht real durchgespielt.
