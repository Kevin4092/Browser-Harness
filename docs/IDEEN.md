# Ideen für später

Festgehalten, aber weder beschlossen noch eingeplant. Was umgesetzt wird, wandert in [PLAN.md](../PLAN.md).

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
