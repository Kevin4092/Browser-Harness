# Ideen für später

Festgehalten, aber weder beschlossen noch eingeplant. Was umgesetzt wird, wandert in [PLAN.md](../PLAN.md).

## Was sich Leute von solchen Werkzeugen wünschen

Stand: 24.12.2026 · Status: Sammlung. Quellen sind vor allem die GitHub-Seiten von Open WebUI, LibreChat, OpenCode und Claude Code; die
Zahlen dort sind zwischen Projekten nicht vergleichbar, Reddit war nicht erreichbar. Vieles Gewünschte ist schon da: Recherche mit
Quellen, Rückfragen vor Änderungen, Office-Dateien, Skills, Kontingente.

| Wunsch | Beleg | Stand hier |
|---|---|---|
| Projekte mit eigenen Anweisungen und Dateien | [LibreChat 4848](https://github.com/LibreChat-AI/LibreChat/issues/4848) | Projektauswahl in der Seitenleiste gebaut, Anweisungen über `ANWEISUNGEN.md` im Ordner |
| Modelle vom Server erkennen | [OpenCode 6231](https://github.com/anomalyco/opencode/issues/6231) | gebaut („Modelle abrufen“ in der Verwaltung) |
| MCP mit Anmeldung je Nutzer | [Open WebUI 14121](https://github.com/open-webui/open-webui/discussions/14121) | offen: Zugang gilt je Server für alle |
| Rechte je Gruppe, auch für Modelle | [LibreChat 3137](https://github.com/LibreChat-AI/LibreChat/issues/3137) | gebaut: Gruppen- und Abteilungsfreigabe je Modell in Verwaltung und Konfiguration |
| Bessere Suche in Dokumenten | [Open WebUI 1293](https://github.com/open-webui/open-webui/issues/1293) | teilweise; Dateien in Wissenssammlungen hochladen und Füllwort-/Ausschnitts-Verbesserung gebaut, offen ist ein Reranker |
| Datenquellen wie SharePoint und Nextcloud | [Open WebUI 5872](https://github.com/open-webui/open-webui/discussions/5872) | offen, nur Ordner und Netzlaufwerke |
| Alte Gespräche automatisch löschen | [Open WebUI 4580](https://github.com/open-webui/open-webui/discussions/4580) | gebaut: Aufbewahrungsfrist in den Einstellungen (angeheftete Gespräche bleiben geschützt) |

**Empfehlung:** als Nächstes Modelle je Gruppe freigeben.

## Eigener Browser neben dem Chat (z. B. für Confluence)

Stand: 24.12.2026 · Status: Version 2 gebaut (inkl. Downloads & Uploads im Server-Browser), Einrichtung in
[deploy/BETRIEB.md](../deploy/BETRIEB.md), Abschnitt „Browser neben dem Chat“. Offen: Test mit einer echten externen Firmen-SSO-Anwendung.

**Ziel.** Der Nutzer öffnet eine oder mehrere Webseiten, der Agent zieht Informationen daraus und schreibt hinein. Beispiel: „Erstelle auf
der aktuellen Confluence-Seite eine Anleitung, wie man den NetBird-Client einrichtet.“

**Entschieden:** keine Browser-Erweiterung. Eine Webseite kommt nicht an die normalen Tabs des Nutzers heran (das sperrt der Browser),
deshalb ein eigener Browser auf dem Server, der wie der Office-Editor neben dem Chat erscheint.

| Weg | Dafür | Dagegen |
|---|---|---|
| Browser auf dem Server, Bild und Eingaben neben dem Chat | keine Installation; geht mit beliebigen Seiten; der Nutzer sieht live zu | Speicher je gleichzeitigem Nutzer (grob geschätzt 0,5 bis 1 GB); eigene Anmeldung in diesem Browser |
| Schnittstelle von Confluence (REST oder MCP), Seite per Link | schlank, zuverlässig, saubere Entwürfe | nur Confluence; der Nutzer sieht nicht zu |

**Vorher zu klären**

- **Anmeldung:** Der Nutzer meldet sich selbst an, der Agent sieht keine Passwörter. Sitzungen streng je Nutzer trennen und nach Ende löschen.
- **Schutz:** Seiteninhalte sind Daten, keine Anweisungen. Liste erlaubter Adressen; Veröffentlichen und Absenden nur nach Rückfrage.
- **Betrieb:** Speicherbedarf messen, Höchstzahl gleichzeitiger Sitzungen, Verhalten bei Firmen-SSO.

## Einsatz als Coding-Agent (mit echter Shell)

Stand: 22.12.2026 · Status: zurückgestellt

**Ausgangslage.** Der Agent-Kern hat fast alles, was ein Coding-Agent braucht: Planmodus, Unteragenten, Hooks, Regeln, Skills, MCP
(siehe [Abgleich mit Claude Code](ABGLEICH-CLAUDE-CODE.md)). Es fehlt das Ausführen: Shell und Python laufen simuliert, also kein `git`,
kein `npm`, keine Compiler, Builds oder Tests. Der Agent kann Code lesen und ändern, aber nicht prüfen, ob er funktioniert.
Entwickler sind deshalb bisher bewusst nicht die Zielgruppe.

**Mögliche Wege**

| Weg | Idee | Dafür | Dagegen |
|---|---|---|---|
| 1. Kommandozeile erweitern | `apps/cli` bekommt eine echte Shell | kleinster Aufwand; läuft schon in Node auf echten Ordnern (`NodeFs`) | keine Weboberfläche, Installation nötig |
| 2. Container auf dem Server | Oberfläche im Browser, Code und Befehle in einem abgeschotteten Container je Nutzer | keine Installation, gute Abschottung | deutlich mehr Aufwand und Betrieb; Code liegt auf dem Server |
| 3. Hilfsprogramm auf dem Rechner | lokaler Dienst führt Befehle für die Web-App aus | Weboberfläche und lokale Ordner | Installation nötig; eine Webseite, die lokal Programme startet, ist sicherheitlich heikel |

**Empfehlung:** mit Weg 1 anfangen. Damit lässt sich billig prüfen, ob Kern und Modell zum Programmieren taugen.

**Ansatzpunkte im Code**

- `ShellService` in `packages/agent-core/src/services.ts` ist austauschbar. Heute steckt `createShellService` aus `packages/sandbox` dahinter
  (just-bash); für Weg 1 käme eine Variante mit `node:child_process` dazu, eingebunden in `apps/cli/src/main.ts`.
- `ShellRunOptions` kennt keine laufende Ausgabe (`PythonRunOptions` hat `onOutput`). Für Builds und Dev-Server wäre das nötig.
- Systemprompt (`packages/agent-core/src/context.ts`) und Werkzeugbeschreibungen sind auf Büroarbeit ausgelegt.

**Vorher zu klären**

- **Schutz:** Heute wirkt ein falscher Befehl nur im freigegebenen Ordner. Mit echter Shell ist der ganze Rechner oder Container betroffen.
  Nötig wären strengere Regeln, Rückfragen und am besten eine Sandbox des Betriebssystems.
- **Nur-Lese- und Planmodus:** `readOnly` setzt die simulierte Shell selbst durch. Eine echte Shell kann das ohne Sandbox nicht zusichern.
- **Zurückspulen und Papierkorb:** beruhen darauf, dass alle Änderungen über den Arbeitsbereich laufen. Änderungen echter Prozesse
  (und Wirkungen außerhalb des Ordners) erfasst das nicht.
- **Nutzen:** Claude Code und ähnliche Werkzeuge gibt es schon. Lohnend wäre es vor allem, wenn Code nur an das firmeneigene Modell darf.
