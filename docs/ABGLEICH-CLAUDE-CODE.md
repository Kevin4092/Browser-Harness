# Abgleich mit Claude Code

Stand 11.11.2026. Ziel: so viel wie möglich von Claude Code übernehmen. Legende:
✅ vorhanden · 🔧 Lücke, wird nachgebaut · 🟡 bewusst anders gelöst · ❌ im Browser nicht möglich

## Werkzeuge

| Claude Code | Browser Harness | Status | Anmerkung |
|---|---|---|---|
| Read (Text, Bilder, PDF) | Read | ✅ | zusätzlich Word/Excel/PowerPoint/E-Mail, OCR für Scans |
| Read für Notebooks (.ipynb) | Read | 🔧 | Zellen + Ausgaben lesen |
| NotebookEdit | NotebookEdit | 🔧 | Zellen ersetzen/einfügen/löschen |
| Write / Edit / MultiEdit | Write / Edit / MultiEdit | ✅ | Kodierung und Zeilenenden bleiben erhalten |
| Glob / Grep / LS | Glob / Grep / List | ✅ | Grep auch in Dokumenten |
| Grep `type`-Filter | Grep `type` | 🔧 | Dateiarten wie pdf, word, excel, text |
| Bash | Shell + Python | 🟡 | simuliert im Browser, kein echter Prozess |
| Bash `run_in_background`, BashOutput, KillShell | Hintergrundaufgaben | 🔧 | lange Python-/Shell-Läufe im Hintergrund, Ausgabe abholen, beenden |
| WebFetch mit `prompt` | WebFetch `prompt` | 🔧 | Seite wird vom (kleinen) Modell gezielt ausgewertet statt roh zurückgegeben |
| WebSearch `allowed_domains` / `blocked_domains` | WebSearch | 🔧 | |
| TodoWrite | Todo | ✅ | |
| Task (Unteragenten) | Task | ✅ | parallel, recherche/allgemein |
| Task mit `subagent_type` (eigene Agenten) | Task `agent` | 🔧 | eigene Agenten aus `.harness/agenten/*.md` und vom Gateway (Systemprompt, Werkzeuge, Modell) |
| ExitPlanMode | ExitPlanMode | ✅ | |
| AskUserQuestion | Ask | ✅ | |
| Skill | Skill | ✅ | |
| SlashCommand (Modell ruft eigene Befehle auf) | — | 🔧 | über eigene Befehle, s. u. |
| ToolSearch (MCP-Werkzeuge erst bei Bedarf laden) | ToolSearch | 🔧 | wichtig für lokale Modelle mit knappem Kontext |
| ListMcpResources / ReadMcpResource | McpResources | 🔧 | MCP-Ressourcen lesen, mit `@` erwähnen |
| — | CreateDocument, PdfForm*, SemanticSearch, Knowledge*, Memory | ✅ | zusätzlich zu Claude Code |

## Steuerung und Kontext

| Claude Code | Browser Harness | Status | Anmerkung |
|---|---|---|---|
| CLAUDE.md (Projekt) | ANWEISUNGEN.md / AGENTS.md / CLAUDE.md | ✅ | |
| CLAUDE.md in Unterordnern (wird beim Arbeiten dort nachgeladen) | verschachtelte Anweisungen | 🔧 | |
| `@pfad`-Importe in CLAUDE.md | Importe | 🔧 | |
| Nutzer-/Firmen-CLAUDE.md | persönliche / Firmen- / Abteilungsanweisungen | ✅ | |
| `#` Notiz schnell ins Gedächtnis | `#` in der Eingabe | 🔧 | |
| Auto-Memory | Memory | ✅ | |
| Eigene Slash-Befehle (`.claude/commands`, `$ARGUMENTS`) | `.harness/befehle/*.md` + Gateway | 🔧 | mit `$ARGUMENTS`, `$1…`, Beschreibung, Modell |
| Eigene Unteragenten (`.claude/agents`) | `.harness/agenten/*.md` + Gateway | 🔧 | |
| Skills | Skills | ✅ | Firma, Ordner, persönlich |
| Plugins / Marktplatz | Erweiterungen vom Gateway | 🔧 | Bündel aus Befehlen, Agenten, Skills, Hooks je Abteilung |
| Hooks (PreToolUse, PostToolUse, UserPromptSubmit, Stop, SessionStart) | Hooks | 🔧 | laufen als Shell-/Python-Skript in der Sandbox, JSON auf stdin, Exit-Code 2 blockiert |
| Ausgabestile (eigene) | Ausgabestile | 🔧 | eingebaute ✅, eigene aus `.harness/stile/` und Gateway 🔧 |
| Einstellungs-Hierarchie (verwaltet > Nutzer > Projekt) | Firma > Nutzer > Ordner (`.harness/einstellungen.json`) | 🔧 | Berechtigungsregeln, Standardmodus, Hooks |
| Berechtigungsregeln mit Mustern (`Bash(npm run *)`, `Edit(src/**)`) | Regeln `Shell(ls *)`, `Write(Berichte/**)` | 🔧 | heute nur Pfad-Richtlinien |
| „Nicht mehr fragen“ dauerhaft speichern | dauerhafte Regel im Ordner/Nutzer | 🔧 | heute nur für die Sitzung |
| Modi default / acceptEdits / plan / bypass | ask / auto / plan / readonly | 🟡 | bypass bewusst nicht (Firmenumgebung) |
| Denkmodus („think hard“, Tab) | Denken an/aus/automatisch | 🔧 | Qwen `enable_thinking`, Schlüsselwörter „denk gründlich nach“ |
| /compact mit Anweisungen, Auto-Compact | /komprimieren, automatisch | ✅ | |
| /context (Aufteilung des Kontexts) | /kontext | 🔧 | Systemprompt, Werkzeuge, Anweisungen, Verlauf |
| /cost | /kosten | ✅ | |
| /model, Plan mit großem Modell („opusplan“) | Modellwahl ✅, Planmodell 🔧 | 🔧 | optional anderes Modell im Planmodus |
| Nachrichten während der Arbeit (Steuern) | Warteschlange ✅, Einsteuern 🔧 | 🔧 | Nachricht fließt beim nächsten Schritt ein statt erst danach |
| Esc unterbrechen | Abbrechen / Esc | ✅ | |
| Checkpoints / Zurückspulen (Code und/oder Gespräch) | Hierhin zurück | ✅ | |
| Sitzung fortsetzen / umbenennen | Sitzungsliste | ✅ | |
| Sitzung abzweigen (fork) | Abzweigen | 🔧 | ab einer Nachricht neue Sitzung |
| /export | /export | 🔧 | als Markdown herunterladen |
| /init | /init | ✅ | |
| /review, /security-review | /pruefen | 🔧 | Änderungen der Sitzung prüfen lassen |
| /add-dir | /ordner | ✅ | |
| /memory, /agents, /hooks, /mcp, /permissions | /gedächtnis ✅, /agenten, /hooks, /mcp, /rechte 🔧 | 🔧 | Übersichten |
| Statuszeile | Statuszeile | ✅ | Modus, Modell, Kontext, Warteschlange |
| Benachrichtigung, wenn fertig | Browser-Benachrichtigung | 🔧 | wenn der Tab im Hintergrund ist |
| Bilder einfügen/ziehen | ✅ | ✅ | große Bilder verkleinern 🔧 |
| `@`-Erwähnung von Dateien | ✅ | ✅ | Ordner und MCP-Ressourcen 🔧 |
| MCP-Prompts als Slash-Befehle | MCP-Prompts | 🔧 | |
| Headless (`claude -p`), SDK | Headless-Aufruf | 🔧 | Kommandozeile für Automatisierung auf Servern/Netzlaufwerken |
| IDE-Integration, git, Build/Test | — | ❌ | bewusst nicht Zielgruppe |
| bypassPermissions | — | ❌ | bewusst nicht |

## Umsetzung

1. **Agent-Kern und Werkzeuge**: Einsteuern, Denkmodus, verschachtelte Anweisungen mit Importen,
   Ordner-Einstellungen mit Berechtigungsregeln, Hooks, eigene Befehle/Agenten/Ausgabestile,
   Hintergrundaufgaben, ToolSearch, WebFetch-Auswertung, WebSearch-Domänen, Grep-Typen,
   Notebooks, Planmodell, Kontextaufteilung, Export.
2. **Gateway**: Erweiterungen (Befehle, Agenten, Ausgabestile, Hooks je Abteilung), MCP-Ressourcen
   und -Prompts.
3. **Web-App**: Bedienung für alles oben (Denken-Schalter, /kontext, /export, Abzweigen,
   Benachrichtigungen, `#`-Notiz, dauerhafte Regeln, Hintergrundaufgaben, Übersichten).
4. **Headless**: `npx tsx apps/cli/src/main.ts -p "…" --ordner <pfad>`.
