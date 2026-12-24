# Betriebshandbuch: Browser-Harness-Gateway

Dieses Dokument richtet sich an die IT. Es beschreibt Einrichtung, Konfiguration, Anmeldung, Modellanbindung,
Kapazität, Datenschutz, Updates und Fehlersuche des Gateways (`apps/gateway`).

## 1. Überblick

```
Mitarbeiter-PC (Edge/Chrome)  ──HTTPS──►  Caddy (TLS)  ──►  Gateway  ──►  Modellserver (vLLM, intern)
                                                              │  ├──►  SearXNG (Websuche)
                                                              │  ├──►  OCR-/Embedding-Modell (optional)
                                                              │  ├──►  MCP-Server (optional)
                                                              │  └──►  Office-Editor (optional, Euro-Office, im Container)
                                                              └── SQLite (/data/gateway.db) oder PostgreSQL: Nutzerdaten, Verbrauch, Wissenssammlungen, Vorlagen
```

Das Gateway liefert außerdem die Web-App (`/`), das Office-Add-in (`/office/`) und Pyodide (`/pyodide/`) aus.
Die Agent-Schleife läuft im Browser; das Gateway sieht Modellanfragen, speichert aber **keine Gesprächs- oder Dateiinhalte**.

## 2. Schnellstart

### Lokal entwickeln (ohne Docker, ohne GPU)

```bash
npx tsx apps/gateway/src/main.ts        # Port 8787, Entwicklungsmodus, Testmodell
npm run dev -w @bh/web                  # Web-App über Vite auf Port 5180
```

Im Entwicklungsmodus ist jeder automatisch als „Entwickler“ mit der Rolle Administrator angemeldet und das Gateway lauscht
nur auf `127.0.0.1`. Das **Testmodell** (`testmodell`) ist eine regelbasierte Simulation ohne KI; es genügt, um die Oberfläche
ohne GPU durchzuspielen. Vite leitet `/api`, `/v1` und `/auth` an `http://localhost:8787` weiter.

### Produktion mit Docker Compose

```bash
cd deploy
cp .env.example .env            # ausfüllen (Hostname, Geheimnisse, OIDC)
docker compose up -d --build    # baut Web-App, Office-Add-in und holt Pyodide
docker compose logs -f gateway
```

1. DNS: `BH_HOSTNAME` (z. B. `ki.firma.example`) auf den Server zeigen lassen.
2. `.env` ausfüllen. `BH_SESSION_SECRET` und `SEARXNG_SECRET` mit `openssl rand -hex 32` erzeugen.
3. `config/gateway-config.json` anpassen (Abschnitt 3). Sie enthält nur ungefährliche Einstellungen; Geheimnisse kommen aus `.env`.
4. Zertifikat: Standard ist die interne CA von Caddy. Besser ein Zertifikat der Firmen-CA unter `deploy/zertifikate/` ablegen und im
   `Caddyfile` die Zeile `tls /zertifikate/server.crt /zertifikate/server.key` aktivieren.
5. Browser-Richtlinien ausrollen (`browser-richtlinien/LIESMICH.md`).
6. Prüfen: `https://ki.firma.example/healthz` liefert `{"status":"ok"}`.

Ohne Internet beim Bauen: `FETCH_PYODIDE=0` in der `.env` setzen und Pyodide später selbst nach `/app/pyodide` bringen.
Das Image enthält alle Abhängigkeiten (einschließlich der Entwicklungswerkzeuge von `tsx`), ist deshalb groß, aber einfach zu pflegen.

## 3. Konfiguration

Die Datei wird über `BH_CONFIG` gewählt (im Container `/config/config.json`, sonst `apps/gateway/config.json`). Ein vollständiges
Beispiel steht in `apps/gateway/config.example.json`. In Zeichenketten wird `${NAME}` durch die Umgebungsvariable `NAME` ersetzt.
Relative Pfade gelten relativ zur Konfigurationsdatei.

| Schlüssel | Bedeutung |
|---|---|
| `port`, `host`, `publicUrl` | Port (8787), Bindeadresse (Entwicklung `127.0.0.1`, OIDC `0.0.0.0`), öffentliche Adresse. Bei `https://` werden Cookies als `Secure` gesetzt und HSTS gesendet |
| `dataDir` | Ordner der SQLite-Datei (`BH_DATA_DIR`) |
| `database.url` | PostgreSQL statt SQLite (`BH_DATABASE_URL` geht vor), siehe „PostgreSQL“ in Abschnitt 8. Dazu optional `database.schema` (`BH_DATABASE_SCHEMA`) und `database.poolMax` (Verbindungen je Instanz, Standard 10) |
| `auth.mode` | `dev` oder `oidc`; alles andere verhindert den Start. `dev` macht jeden zum Administrator und läuft deshalb nur auf dem eigenen Rechner (`127.0.0.1`). Muss es für einen Test von außen erreichbar sein, etwa im Container, zusätzlich `BH_DEV_OFFEN=1` setzen. Aufrufe unter einem anderen Namen als `localhost` oder dem aus `publicUrl` lehnt `dev` ab |
| `auth.type` | Art des Anbieters: `oidc` (Standard), `zitadel`, `github` oder `oauth2` (siehe Abschnitt 4) |
| `auth.issuer`, `clientId`, `clientSecret`, `scopes` | Zugangsdaten beim Anbieter |
| `auth.clientAuth` | Ausweis am Token-Endpunkt: `auto` (Standard, probiert Post und Basic), `basic`, `post`, `none` (nur PKCE) |
| `auth.groupsClaim`, `departmentClaim`, `adminGroup` | Namen der Claims für Gruppen und Abteilung, auch als Pfad (`realm_access.roles`); Mitglieder der `adminGroup` erhalten die Rolle `admin` |
| `auth.allowedGroups`, `allowedDomains`, `allowedUsers` | Zugang einschränken: Es genügt, wenn eine Liste passt. `allowedUsers` enthält bestätigte E-Mail-Adressen oder Nutzerkennungen. Alle leer: jeder, den der Anbieter anmeldet |
| `auth.label`, `auth.providers` | Beschriftung und weitere Anbieter; bei mehreren zeigt die Anmeldung eine Auswahl. `companyAccess` je weiterem Anbieter: Zugriff auf firmenweite Inhalte (Standard `false`, siehe Abschnitt 4) |
| `auth.sessionHours` | Lebensdauer der Sitzung (Standard 8) |
| `serviceTokens` | Bearer-Tokens für Evals und Überwachung: `{ name, token (mind. 16 Zeichen), roles, department }`. Rolle `metrics` erlaubt `/metrics`, `admin` die Verwaltung |
| `models` | Liste `{ id, label, baseUrl, apiKey, model, headers, profile }`; `profile` entspricht `ModelProfile` (`contextWindow`, `maxOutputTokens`, `vision`, `temperature`, `topP`, `thinking`, `textToolCalls`) |
| `defaultModel`, `smallModel` | Standardmodell, kleineres Modell für Unteragenten und Zusammenfassungen |
| `testModel.enabled` | Testmodell neben den echten Modellen anbieten (ohne Upstream immer aktiv) |
| `instructions.company`/`companyFile`, `departments`/`departmentFiles` | Firmen- und Abteilungsanweisungen als Text oder Datei. Zusätzlich im Admin-Endpunkt änderbar (in der Datenbank, hat Vorrang) |
| `policies` | `PolicyRule[]` (`pattern`, `action` = `deny`/`ask`/`allow`, `kinds`, `reason`); ebenfalls per Admin-Endpunkt überschreibbar |
| `skillsDir`, `extensionsDir` | Ordner mit Firmen-Skills (`<name>/SKILL.md`) bzw. Erweiterungen (siehe unten) |
| `permissions`, `hooks`, `planModel` | Firmenweite Berechtigungsregeln (`allow`/`ask`/`deny`), Hooks und Modell für den Planmodus |
| `mcpServers` | `{ name, description, url, headers }`; Streamable HTTP |
| `searxngUrl` | SearXNG-Adresse, JSON-Format muss aktiviert sein |
| `webSearch` | `cacheMinutes` (Standard 10): gleiche Suchanfragen so lange aus dem Arbeitsspeicher beantworten. `minIntervalMs` (Standard 1500): Mindestabstand zwischen Suchen der Recherche über alle Nutzer |
| `research` | `parallel` (1 oder 2, Standard 1): gleichzeitige Modellaufrufe je Recherche |
| `embedding` | `{ baseUrl, apiKey, model }` für `POST {baseUrl}/embeddings` |
| `ocr` | Adapter `openai-vision` (`baseUrl`, `apiKey`, `model`, `prompt`) oder `http` (`url`, `headers`; Anfrage `{data, mimeType}`, Antwort `{text}` oder `{pages:[{text}]}`) |
| `webFetch` | `allowlist`, `blocklist` (Domains inkl. Subdomains), `maxBytes`, `timeoutMs`, `maxRedirects` |
| `quotas` | `tokensPerDayPerUser` (0 = unbegrenzt), `maxConcurrent`, `maxConcurrentBackground` (Standard: die Hälfte von `maxConcurrent`, mindestens 1), `maxConcurrentPerUser`, `maxQueue`, `maxQueuePerUser` (wartende Anfragen je Nutzer, Standard 20), `maxWaitMs` |
| `limits` | Größenlimits für Anfragen und Nutzerdaten; `officeHeldBytes`: Dokumente, die das Gateway für den Office-Editor zusammen im Arbeitsspeicher hält (Standard 512 MB) |
| `static` | `webDir`, `officeDir`, `pyodideDir`, `fontsDir` (Hausschriften) |
| `officeEditor` | `url` (aus Sicht des Browsers), `internalUrl` (aus Sicht des Gateways), `gatewayUrl` (Gateway aus Sicht des Editors), `secret` (mind. 32 Zeichen). Ohne `url` ist der Editor aus. Siehe Abschnitt „Office-Editor (Euro-Office)“ |
| `editServices` | `false`: Modelle und Dienste gelten nur aus dieser Datei und lassen sich in der Verwaltung nicht ändern (Standard `true`) |
| `cors.origins` | Standard leer (kein CORS). Nur füllen, wenn eine andere Herkunft zugreifen muss |
| `stats` | `minGroupSize` (Abteilungen unter dieser Personenzahl werden zusammengefasst), `retentionDays` (gilt auch für die Zählung der Rückmeldungen) |
| `feedback` | `casesEnabled`: Nutzer dürfen Fälle (Frage und Antwort) einreichen (Standard `false`; erst nach Freigabe durch Betriebsrat und Datenschutz einschalten, siehe Abschnitt 7). Das anonyme Zählen ist davon unabhängig immer an. `caseRetentionDays`: Tage, nach denen eingereichte Rückmeldefälle gelöscht werden (Standard 180, mindestens 1) |

Umgebungsvariablen: `BH_CONFIG`, `BH_PORT`, `BH_HOST`, `BH_PUBLIC_URL`, `BH_DATA_DIR`, `BH_AUTH_MODE`, `BH_SESSION_SECRET`,
`BH_OIDC_TYPE`, `BH_OIDC_ISSUER`, `BH_OIDC_CLIENT_ID`, `BH_OIDC_CLIENT_SECRET`, `BH_SEARXNG_URL`, `BH_PYODIDE_DIR`,
`BH_FONTS_DIR`, `BH_OFFICE_URL`, `BH_OFFICE_INTERNAL_URL`, `BH_OFFICE_GATEWAY_URL`, `BH_OFFICE_JWT_SECRET`, `BH_DEV_OFFEN`.

Eigene Erweiterungen des Betreibers (`BH_PLUGINS_DIR`, `BH_PLUGINS_KEY`, `BH_PLUGINS_DATA_DIR`): siehe `docs/PLUGINS.md`. Die Werte der
Plugins liegen unter `<dataDir>/plugins` und gehören zur Sicherung, `BH_PLUGINS_KEY` ebenfalls, aber getrennt davon aufbewahren.

### Modelle und Dienste in der Verwaltung

Modelle, Embedding, Websuche, OCR, Sprache, Bilder und MCP-Server lassen sich auch in der Web-App eintragen und testen: **Verwaltung →
Modelle und Dienste** (Rolle `admin`). Das gilt sofort, ohne Neustart, bei mehreren Instanzen nach wenigen Sekunden. Offene Fenster
übernehmen es beim nächsten Laden.

- **Vorrang:** Was in der Verwaltung gespeichert ist, geht vor der Datei (und vor `BH_SEARXNG_URL`), und zwar bereichsweise: alle Modelle
  zusammen, jeder Dienst einzeln, alle MCP-Server zusammen. Spätere Änderungen an diesem Bereich in der Datei wirken erst wieder nach
  „Auf Konfigurationsdatei zurücksetzen“ bzw. „Zurücksetzen“. Die Seite zeigt, was aus der Datei kommt.
- **Schlüssel** liegen in der Datenbank, verschlüsselt mit einem aus `BH_SESSION_SECRET` abgeleiteten Schlüssel, und werden nie wieder
  angezeigt. Ändert sich `BH_SESSION_SECRET`, müssen sie neu eingetragen werden. Im Entwicklungsmodus ohne dieses Geheimnis liegen sie
  unverschlüsselt. Zeigt eine Adresse auf einen anderen Server, verlangt die Seite den Schlüssel neu. `${NAME}` wird hier nicht ersetzt.
- **Testen** schickt eine echte Anfrage, bei Bildern wird also ein Bild erzeugt. Bei Modellen prüft der Test auch Werkzeugaufrufe.
- **Anderes Embedding-Modell:** Das Gateway berechnet die Vektoren aller Wissenseinträge neu. Den Index freigegebener Ordner erneuert die
  Web-App bei der nächsten Suche oder mit `/index`.
- **Nur die Datei:** Wer `admin` ist, kann damit festlegen, an welchen Server Gespräche gehen. Soll das allein der Betrieb entscheiden, setz
  `"editServices": false`. Dann gilt ausschließlich die Datei, und die Seite zeigt die Werte nur an.

Änderungen an der Konfigurationsdatei werden nach einem Neustart wirksam (`docker compose restart gateway`). Anweisungsdateien und
Skills werden bei jeder Anfrage neu gelesen.

## Erweiterungen (Befehle, Agenten, Stile, Hooks, Rechte)

Erweiterungen entsprechen den Plugins von Claude Code. Jede Erweiterung ist ein Ordner unter `extensionsDir` (Standard `apps/gateway/extensions`,
im Container per Volume einbindbar). Das Gateway liest die Ordner bei jeder Anfrage neu, ein Neustart ist nicht nötig.

```
extensions/<erweiterung>/
  erweiterung.json     { "name", "description", "departments": ["Buchhaltung"] }   (leer oder fehlend = alle Abteilungen)
  befehle/*.md         Slash-Befehle; Frontmatter: description, argument-hint, model, allowed-tools; Rest = Vorlage mit $ARGUMENTS, $1 …
  agenten/*.md         Unteragenten; Frontmatter: name, description, tools (Komma-Liste), model; Rest = Systemprompt
  stile/*.md           Ausgabestile; Frontmatter: name, description; Rest = Anweisung
  skills/<name>/SKILL.md
  hooks.json           Liste von Hooks (event, matcher, language shell|python, script, timeoutSeconds)
  rechte.json          { "allow": [], "ask": [], "deny": ["Delete(Belege/**)"] }
```

- `GET /api/config` führt nur die Erweiterungen zusammen, die für die Abteilung des angemeldeten Nutzers gelten (Listen, Hooks und Rechte werden
  vereinigt). Die Inhalte holt die Web-App einzeln über `/api/commands/:name`, `/api/agents/:name`, `/api/output-styles/:name` und `/api/skills/:name`;
  für nicht gültige Erweiterungen antworten diese mit 404. Bei gleichen Namen gewinnt die alphabetisch erste Erweiterung.
- Firmenweit, unabhängig von Erweiterungen: die Schlüssel `permissions`, `hooks` und `planModel` in der Konfigurationsdatei; Hooks und Rechte beider Quellen werden vereinigt.
- Hooks laufen **nicht** im Gateway, sondern in der Sandbox im Browser des Nutzers. Das Gateway liefert nur die Definitionen.
- Beispiele: `buero-grundlagen` (für alle) und `buchhaltung` (nur Abteilung „Buchhaltung“). Im Admin-Endpunkt `GET /api/admin/config` werden die Erweiterungen nur
  aufgelistet; geändert werden sie als Dateien.

### Einstellungen, die in einem Ordner liegen

Ein freigegebener Ordner kann unter `.harness/` oder `.claude/` eigene Regeln, Hooks, Befehle und Skills mitbringen. Wer in den Ordner
schreiben darf, könnte darüber Rückfragen abschalten oder Skripte starten. Deshalb gilt:

- **Verbote** aus dem Ordner gelten immer. **Erlaubnisse, Hooks** und Befehle mit eigenen Werkzeugrechten gelten erst, wenn der Nutzer
  dem Ordner vertraut. Die Web-App zeigt sie dazu im Wortlaut. Ändern sie sich, fragt sie erneut. Die Entscheidung bleibt auf dem Rechner.
- Befehle, Agenten und Skills aus dem Ordner ersetzen keine gleichnamigen der Firma oder des Nutzers.
- Änderungen an diesen Einstellungsdateien fragt der Agent immer nach, auch im automatischen Modus.
- Verbote für Pfade (`Read(Personal/**)`) gelten auch für Shell und Python. Eine Erlaubnis für die Shell (`Shell(ls *)`) gilt nur, wenn
  jeder Teil eines zusammengesetzten Befehls erlaubt ist.
- MCP-Server liefern zusätzlich Ressourcen und Prompts (`/api/mcp/:server/resources/list|read`, `prompts/list|get`).

## Assistenten, Ankündigungen, Bilder und Sprache

**Dateien in Wissenssammlungen:** Wer in einer Sammlung schreiben darf, lädt dort PDF-, Office-, OpenDocument-, E-Mail-, Bild- und
Textdateien hoch (je höchstens 50 MB). Den Text liest der Browser aus; das Gateway bekommt nur ihn, nicht die Datei.
- Lange Dokumente werden in Einträge von rund 24.000 Zeichen geteilt, bei PDFs nach Seiten. Eine Sammlung fasst 5000 Einträge.
- Alle Einträge einer Datei tragen die Quelle „Hochgeladene Datei: <Name>“ und werden zusammen gespeichert, ersetzt oder gelöscht. Beim
  Ersetzen gehen von Hand geänderte Einträge dieser Datei verloren; andere Einträge der Sammlung bleiben.
- PDF-Seiten ohne Text gehen einzeln durch die Texterkennung (`ocr`), höchstens 500 je Datei. Ohne `ocr` lehnt die App reine Scans ab.
- Mit `embedding` berechnet das Gateway die Vektoren danach im Hintergrund, einen Eintrag nach dem anderen.

**Assistenten** sind eigene Systemprompts (Rolle, Ton, Vorgehen) mit optionalen Wissenssammlungen, Werkzeugen und Startvorschlägen.
- Nutzer legen eigene (`private`) oder Abteilungsassistenten (`department`, Abteilung des Besitzers) an; Firmenassistenten (`company`) nur Administratoren.
  Ändern und Löschen dürfen nur der Besitzer und bei Firmenassistenten jeder Administrator. Gespeichert wird in der Datenbank (`/api/assistants`).
- Aus Erweiterungen kommen Assistenten als `<erweiterung>/assistenten/*.md` (Frontmatter `name`, `description`, `icon`, `knowledge`, `tools`,
  `starters` mit `|` getrennt, `outputStyle`; Rest = Systemprompt). Sie sind nicht editierbar. `knowledge` nennt Sammlungen per ID oder Name;
  aufgelöst werden nur Sammlungen, die der jeweilige Nutzer lesen darf. Beispiele: „Vertragsprüfer“ und „Briefe & E-Mails“ in `buero-grundlagen`.

**Ankündigungen** (Banner für alle): Schlüssel `announcements` in der Konfiguration (`id`, `text`, `level` = info|warnung|wichtig, `until` in ms seit 1970,
`dismissible`). Administratoren überschreiben die Liste mit `PUT /api/admin/announcements` (`{ "announcements": [...] }`, in der Datenbank, hat Vorrang;
eine leere Liste blendet alles aus). Abgelaufene Einträge werden nicht ausgeliefert.

**Bildgenerierung** (`images`: `baseUrl`, `apiKey`, `model`, `size`, `tokenCost`): Das Gateway ruft `POST {baseUrl}/images/generations` mit
`response_format: b64_json` auf. Geeignet sind OpenAI-kompatible Server wie LocalAI, vLLM-Omni oder ein Proxy vor ComfyUI. Der Dienst muss
`b64_json` unterstützen. Jedes Bild zählt pauschal `tokenCost` (Standard 1000) zum Tageskontingent. Zeitlimit 180 s. Ohne Konfiguration: 501.

**Sprache**
- Spracheingabe (`stt`: `baseUrl`, `apiKey`, `model`): `POST {baseUrl}/audio/transcriptions` (multipart: `file`, `model`, `language`). Passt zu
  speaches (faster-whisper-server) und anderen Whisper-Servern mit OpenAI-Schnittstelle. Aufnahmen bis 25 MB.
- Sprachausgabe (`tts`: `baseUrl`, `apiKey`, `model`, `voice`): `POST {baseUrl}/audio/speech` mit `response_format: mp3`. Piper oder Kokoro laufen über
  OpenAI-kompatible Server (z. B. Kokoro-FastAPI, speaches). Text bis 4000 Zeichen. Ohne `tts` nutzt die Web-App die Stimmen des Browsers.
- Audio und Texte werden weder gespeichert noch protokolliert.
- Beispieldienste stehen auskommentiert in `docker-compose.yml`.

**Testbetrieb ohne Server:** Ist nur das Testmodell aktiv (kein echter Modell-Upstream), liefern Bild, Transkription und Sprache Attrappen
(blaues Testbild, „(Testtranskript) Bitte liste die Dateien.“, stille WAV-Datei) mit dem Header `X-BH-Test: 1`; die Funktionen erscheinen dann als verfügbar.
Sobald ein echtes Modell konfiguriert ist, gibt es keine Attrappen mehr und nicht eingerichtete Dienste antworten mit 501.

**Vorschau-Sandbox:** `GET /sandbox/html` liefert die Seite für HTML-Vorschauen, Mermaid-Diagramme und Formeln im Chat. Die Web-App bettet sie als
`<iframe sandbox="allow-scripts">` (ohne `allow-same-origin`) ein. Nur diese Route hat eine eigene CSP (`default-src 'none'`, Inline-Skripte und -Styles
erlaubt, `connect-src 'none'`, `form-action 'none'`, `frame-ancestors 'self'`). Die normale App-CSP erlaubt zusätzlich `style-src 'unsafe-inline'`, Skripte bleiben auf `'self'` beschränkt.

## Office-Vorlagen

Administratoren laden unter **Verwaltung → Office-Vorlagen** Word- und PowerPoint-Vorlagen hoch (`.docx`, `.dotx`, `.pptx`, `.potx`).
Neue Dateien, die der Assistent erstellt, verwenden die Standardvorlage ihrer Art; ohne Standardvorlage gilt die eingebaute Gestaltung.

- Die erste Vorlage einer Art wird Standard. Gleicher Dateiname und gleiche Art ersetzen die Datei.
- Grenzen: 30 MB je Datei, 30 Vorlagen. Dateien mit Makros und alte Formate werden abgelehnt.
- Alle Nutzer mit Firmenzugriff können die Vorlagen lesen: nichts Vertrauliches hineinschreiben, auch nicht in Eigenschaften oder Kommentare.
- Gespeichert wird in der Datenbank (gehört damit zur Sicherung). Ein Proxy vor dem Gateway muss Anfragen bis 30 MB durchlassen.

## Office-Editor (Euro-Office)

Der Editor zeigt Word-, Excel- und PowerPoint-Dateien (docx, xlsx, pptx) neben dem Chat und lässt sie dort bearbeiten. Er ist
optional. Ohne ihn zeigt die Web-App ihre eigene Live-Ansicht.

Euro-Office ist eine quelloffene Abspaltung (Fork) von ONLYOFFICE, die unter anderem von IONOS und Nextcloud vorangetrieben wird.
Die Lizenz ist die AGPL: Sie verlangt im Kern, dass wer das Programm verändert und anderen über das Netz zur Nutzung anbietet,
ihnen auch den veränderten Quelltext zugänglich macht. Hier läuft das unveränderte Abbild als eigener Dienst; ob das für deinen
Einsatz genügt, klärst du bei Bedarf mit deiner Rechtsberatung.

### Einrichten

1. Geheimnis erzeugen: `openssl rand -hex 32`.
2. In der `.env` eintragen:
   ```
   COMPOSE_PROFILES=office
   BH_OFFICE_JWT_SECRET=<das Geheimnis>
   BH_OFFICE_PORT=8443
   ```
3. `docker compose up -d --build`. Beim ersten Mal wird das Abbild (mehrere GB) geladen; der Start dauert einige Minuten, weil der
   Editor dabei die Schriften einliest.
4. Prüfen: `docker compose ps office` zeigt `healthy`, und `https://ki.firma.example:8443/healthcheck` antwortet im Browser mit `true`.

Die beiden Einträge gehören zusammen. Ohne Profil, aber mit Geheimnis, bietet die Web-App einen Editor an, den es nicht gibt.
Ist das Geheimnis kürzer als 32 Zeichen, startet das Gateway nicht.

### Netz, Port und Zertifikat

- Der Editor läuft unter demselben Namen auf einem eigenen Port (`BH_OFFICE_PORT`, Standard 8443). Diesen Port in der Firewall für
  die Arbeitsplätze freigeben. Caddy leitet dorthin auch die WebSocket-Verbindungen weiter.
- Das Zertifikat ist dasselbe wie für die Web-App. Nutzt du ein Zertifikat der Firmen-CA, die `tls`-Zeile im `Caddyfile` an
  **beiden** Stellen ändern. Bei der internen CA von Caddy muss deren Wurzelzertifikat auf den Arbeitsplätzen verteilt sein.
- Der Container hängt nur am Netz `office`, das keinen Zugang nach außen hat (`internal: true`). Er erreicht Gateway und Caddy,
  sonst nichts. Bilder oder Daten von Internetadressen lädt er deshalb nicht. Diese Trennung nicht aufheben.
- Im Editor laufen auch Skripte, die das KI-Modell schreibt. Die Sicherheitsrichtlinie (CSP) im `Caddyfile` legt fest, wohin der
  Browser dabei Verbindungen aufbauen darf. Nicht lockern.
- Von außen gesperrt sind unter anderem die Befehls- und Konvertierungsschnittstellen, die Beispiel-, Info- und Verwaltungsseiten
  sowie der KI-Proxy des Editors.
- Läuft vor Caddy ein weiterer Proxy, muss er den Port, WebSockets und den ursprünglichen `Host` durchreichen und darf die
  Kopfzeilen nicht ersetzen.

### Speicher

Der Container ist auf 4 GB begrenzt (`mem_limit`). Im Leerlauf braucht er grob 1 GB, mit offenen und großen Dokumenten mehr.
Plane das zusätzlich zum Gateway ein. Bei vielen gleichzeitigen Nutzern vorher mit echten Dateien testen; die Grenze lässt sich in
`docker-compose.yml` anheben.

### Schriften

Schriften aus `deploy/schriften/` stehen im Editor, in der Live-Ansicht und bei der Umwandlung nach PDF bereit
(siehe [schriften/README.md](schriften/README.md)). Nach Änderungen: `docker compose restart gateway office`.
Alles kommt vom eigenen Server, Google Fonts wird nicht verwendet.

### Als PDF speichern

Mit eingerichtetem Editor speichert die App Word-, Excel- und PowerPoint-Dateien als PDF: über „Als PDF“ in der Vorschau oder auf
Bitte des Agenten (Werkzeug `PdfExport`, auch für viele Dateien). Umgewandelt wird im Editor-Container, pro Datei dauert das meist etwa
eine Sekunde. Jeder Nutzer kann zwei Dateien gleichzeitig umwandeln. Ein eigenes Programm wie LibreOffice braucht es dafür nicht.
Ohne Editor erstellt der Agent PDFs weiterhin selbst aus Text; diese sehen einfacher aus.
Alte Formate (`.doc`, `.ppt`) wandelt die App nicht um: in Office öffnen und neu speichern.

### Was mit den Dokumenten passiert

- Beim Öffnen schickt der Browser die Datei an das Gateway. Es hält sie nur im Arbeitsspeicher, bis der Editor sie geholt hat.
- Der Editor hält die geöffnete Datei vorübergehend auf dem eigenen Server; dieser Ordner liegt im Arbeitsspeicher (tmpfs) und ist
  nach einem Neustart leer. Seine interne Datenbank kann Änderungen am Dokument zwischenzeitlich auch im Container auf der Platte
  ablegen. `docker compose up -d --force-recreate office` verwirft den Container samt diesen Resten.
- Gespeichert wird zurück in den Ordner auf dem Rechner des Nutzers. Auf dem Server bleibt keine Ablage.
- Die Dokumente verlassen das Firmennetz dabei nicht. Unabhängig davon geht, was der Agent liest, wie immer an den eingerichteten
  Modellserver.
- Gateway und Editor signieren ihren Austausch mit `BH_OFFICE_JWT_SECRET`.

### Updates und Ausschalten

- **Update:** Die Version steht fest in `docker-compose.yml`. Zum Aktualisieren die Versionsnummer ändern, dann
  `docker compose pull office && docker compose up -d office`. Vorher die offenen Dokumente schließen lassen und danach Öffnen,
  Speichern und Änderungen durch den Agenten ausprobieren; prüfe auch, ob sich gesperrte Schnittstellen geändert haben.
- **Ausschalten:** `COMPOSE_PROFILES` und `BH_OFFICE_JWT_SECRET` in der `.env` leeren, dann
  `docker compose --profile office rm -sf office && docker compose up -d`. Der Port 8443 antwortet danach nur noch mit Fehlern;
  er kann in der Firewall wieder geschlossen werden.

### Fehlersuche

| Symptom | Ursache und Abhilfe |
|---|---|
| `office` ist `unhealthy` oder startet neu | `docker compose logs office`. Der erste Start dauert einige Minuten. Häufig ist der Speicher zu knapp. Im Container: `docker compose exec office curl -s http://127.0.0.1/healthcheck` |
| „Der Office-Editor ist nicht erreichbar.“ | Port in der Firewall gesperrt, Profil `office` nicht aktiv, oder der Container läuft nicht |
| Der Browser lädt den Editor nicht, die Konsole nennt ein Zertifikat | Zertifikat für den Port 8443 nicht vertrauenswürdig oder `tls`-Zeilen im `Caddyfile` unterschiedlich. `https://ki.firma.example:8443/healthcheck` direkt öffnen |
| Konsole zeigt CSP-Fehler | Adresse im Browser weicht von `BH_HOSTNAME` ab. Web-App und Editor müssen unter genau diesem Namen aufgerufen werden |
| Fehlermeldung beim Öffnen (Sicherheitstoken, Download fehlgeschlagen) | Geheimnis in Gateway und Editor verschieden: nach Änderungen `docker compose up -d`, damit beide neu erstellt werden. Sonst: Der Editor erreicht das Gateway nicht, prüfen mit `docker compose exec office curl -s http://gateway:8787/healthz` |
| „Der Office-Editor konnte nicht speichern“ oder „nicht rechtzeitig gespeichert“ | Protokolle von `gateway` und `office` prüfen; meist Geheimnis oder Netz zwischen den beiden |

## Browser neben dem Chat

Ein Chromium, das auf dem Server läuft und im Seitenbereich als Reiter „Browser“ erscheint. Die Nutzer sehen das Livebild, bedienen
es mit Maus und Tastatur und melden sich selbst an. Der Agent kann freigegebene Seiten lesen, bedienen und Text hineinschreiben
(Wiki, Ticketsystem, Intranet, Verwaltungsmasken und andere Webanwendungen). Die Funktion ist optional; ohne Konfiguration ist sie
nirgends zu sehen. Eine Browser-Erweiterung ist nicht nötig.

### Einrichten mit Docker Compose

1. In der `.env` eintragen:
   ```
   COMPOSE_PROFILES=browser            # mit Office-Editor: office,browser
   BH_BROWSER=1
   BH_BROWSER_ALLOW=wiki.firma.example,tickets.firma.example:8443,login.microsoftonline.com
   ```
2. Braucht eine Seite die Firmen-CA, deren Zertifikat als PEM-Datei mit Endung `.crt` nach `deploy/zertifikate/browser/` legen.
3. `docker compose up -d --build`
4. Prüfen: `docker compose ps browser` zeigt `healthy`, und in der Web-App gibt es im Seitenbereich den Reiter „Browser“.

### Ohne Docker

Das Gateway kann ein lokal installiertes Chromium selbst starten (Block in `config.json`, die Werte gehen auch als `BH_BROWSER_*`):

```json
"serverBrowser": {
  "executable": "/usr/bin/chromium",
  "allow": ["wiki.firma.example", "*.intern.firma.example", "tickets:8443"],
  "publicInternet": false,
  "maxSessions": 4,
  "idleMinutes": 15
}
```

Statt `executable` kann `cdpUrl` (z. B. `http://browser:9222`) auf ein Chromium in einem eigenen Container zeigen. Dann gibt
`proxy` an, wo das Gateway den Ausgangs-Proxy öffnet und unter welcher Adresse der Browser ihn erreicht:
`"proxy": { "host": "0.0.0.0", "port": 8788, "url": "http://gateway:8788" }`. Umgebungsvariablen: `BH_BROWSER_CDP_URL`,
`BH_BROWSER_EXECUTABLE`, `BH_BROWSER_ALLOW`, `BH_BROWSER_PUBLIC_INTERNET`, `BH_BROWSER_MAX_SESSIONS`, `BH_BROWSER_IDLE_MINUTES`,
`BH_BROWSER_PROXY_HOST`, `BH_BROWSER_PROXY_PORT`, `BH_BROWSER_PROXY_URL`.

### Freigabeliste

- Ein Eintrag ist ein Host, optional mit Port: `intern.firma.example` (nur 80 und 443), `intern:8443` (nur dieser Port),
  `*.firma.example` (alle Unterdomains, nicht die Domain selbst), IP-Adressen ebenso. Ohne `http://` und ohne Pfad.
- Gelistete Hosts dürfen auf private Adressen zeigen. Liste deshalb nur, was die Nutzer im Browser wirklich brauchen.
- **Anmeldung (SSO):** Auch die Hosts des Anmeldedienstes eintragen (z. B. `login.microsoftonline.com` und die dort nachgeladenen
  Hosts wie `*.msauth.net`, oder dein Keycloak). Fehlt einer, zeigt der Browser „nicht freigegeben“ oder die Anmeldeseite bleibt leer.
- Viele Anwendungen laden Schriften oder Skripte von anderen Hosts. Was nicht gelistet ist, wird nicht geladen.
- `publicInternet: true` erlaubt zusätzlich alle öffentlichen Adressen auf 80 und 443. Private Adressen bleiben gesperrt, solange sie
  nicht gelistet sind; geprüft wird beim Verbindungsaufbau (auch gegen DNS-Rebinding). Öffnet der Agent dann eine neue Website, fragt er nach.
- Das Gateway selbst ist aus dem Browser nie erreichbar, auch wenn es gelistet wäre.
- Nach Änderungen: `docker compose up -d`.

### Speicher

Gemessen mit Chromium ohne Oberfläche und einfachen Testseiten (Proportional Set Size): rund 500 MB für den Browser mit einem Nutzer
und einem Tab, je weiterem Tab etwa 20 bis 30 MB, je weiterem Nutzer etwa 100 MB. Große Webanwendungen brauchen deutlich mehr, oft
mehrere hundert MB je Tab. Plane je gleichzeitigem Nutzer bis zu 1 GB und miss mit deinen Anwendungen nach. Grenzen:
`maxSessions` (Standard 4), höchstens 8 Tabs je Nutzer, `idleMinutes` (Standard 15), `mem_limit` in `docker-compose.yml` (4 GB).

### Sicherheit

- **Ausgang:** Der Container hängt nur an einem Netz ohne Internet (`internal: true`). Der einzige Weg hinaus ist der Proxy des
  Gateways, und dort gilt die Freigabeliste. Diese Trennung nicht aufheben.
- **Debug-Schnittstelle:** Wer Port 9222 erreicht, steuert alle Sitzungen. Nie veröffentlichen und keine weiteren Dienste in das Netz
  `browser` hängen.
- **Sandbox:** Die Chromium-Sandbox bleibt an. Sie braucht Benutzer-Namensräume, die das Standard-Seccomp-Profil
  von Docker sperrt. Deshalb nutzt der Container ein eigenes Profil (`deploy/browser/seccomp.json`): Es erlaubt sie und sperrt andere
  gefährliche Systemaufrufe (Einhängen, Kernelmodule, `bpf`, `io_uring`, `ptrace` u. a.). Anders als Dockers Standardprofil ist es
  eine Sperrliste, neue Systemaufrufe künftiger Kernel sind also erlaubt, bis sie dort stehen. Manche Systeme sperren die nötigen
  Benutzer-Namensräume zusätzlich (AppArmor, z. B. Ubuntu ab 23.10: `kernel.apparmor_restrict_unprivileged_userns`); dann startet
  Chromium nicht (`docker compose logs browser`). `--no-sandbox` ist keine Abhilfe.
- **Image:** Basis ist Alpine, weil dessen neuester Zweig ein aktuelles Chromium liefert. Das fertige Image enthält nur, was
  Chromium ohne Bildschirm lädt (rund 140 Pakete, 500 MB), ohne Paketmanager und Grafiktreiber. Die Paketliste liegt für
  Schwachstellen-Scanner unter `/lib/apk/db/installed`. WebGL (3D-Grafik) geht darin nicht.
- **Aktuell halten:** Das ist hier der wichtigste Schutz, denn Chromium bekommt fast wöchentlich Sicherheitsupdates. Baue das Image
  mindestens wöchentlich neu, am besten automatisch: `docker compose --profile browser build --pull --no-cache browser`, danach
  `docker compose --profile browser up -d browser`. Hebe bei jedem neuen Alpine-Zweig die Version in `deploy/browser/Dockerfile` an;
  ältere Zweige bekommen neue Chromium-Versionen nicht zuverlässig.
- **Zertifikate:** Zertifikatsfehler lassen sich nicht übergehen: Auf Fehler- und Warnseiten von Chromium nimmt das Gateway
  weder vom Agenten noch vom Nutzer Klicks und Tasten an. Interne Seiten mit eigener CA funktionieren über
  `deploy/zertifikate/browser/*.crt`; das Skript `start.sh` übernimmt sie beim Start. Ohne Docker gehört die CA in den
  Zertifikatsspeicher des Benutzers, unter dem das Gateway läuft (`certutil -d sql:$HOME/.pki/nssdb`).
- **Sitzungen:** Jeder Nutzer hat einen eigenen Browser-Kontext. Cookies liegen nur im Arbeitsspeicher und werden beim Beenden, bei
  Leerlauf, beim Abmelden und beim Neustart gelöscht.
- **Agent:** Seiteninhalte gelten als Daten, nicht als Anweisungen. Je Tab lässt sich die Freigabe für den Agenten abschalten.
  Solange ein Passwort- oder Einmalcode-Feld zu sehen ist, ist der Tab für ihn gesperrt; Werte solcher Felder und von
  Feldern für Kreditkarten, PIN und API-Schlüssel liest und schreibt er nie. Absenden, Speichern, Veröffentlichen, Löschen, Senden,
  Kaufen und Bestätigen fragen jedes Mal nach, auch im automatischen Modus, ebenso Schalter und Knöpfe, deren Beschriftung nach einer
  Wirkung klingt (deutsche Verben außer einer Liste harmloser wie „Öffnen“ oder „Bearbeiten“) oder nur aus einem Symbol besteht; ohne Nutzer (geplante Aufgaben, Unteragenten) wird abgelehnt. Diese Einstufung richtet
  sich nach Beschriftung, Art des Elements und Adresse. Sie ist eine Vorsichtsmaßnahme, keine Garantie: Eine Seite, die schon beim
  Tippen speichert oder einen harmlos beschrifteten Knopf (auch „Weiter“) oder ein Kästchen mit sofortiger Wirkung hat, erkennt sie nicht. Für heikle Anwendungen nur lesen lassen
  oder die Freigabe abschalten.
- **Protokolle:** keine Adressen, Inhalte oder Eingaben; nur das übliche Zugriffsprotokoll und Zähler.
- **Keine Tarnung:** Der Browser gibt sich als Chromium ohne Oberfläche zu erkennen und umgeht keine Captchas. Manche öffentliche
  Seiten weisen ihn deshalb ab. Der Agent erkennt das, sucht auf einer anderen Website weiter und sagt es dem Nutzer.
- Damit niemand über Python im Browser an diesen Regeln vorbeikommt, hat Python in der Web-App keinen Netzzugriff.

- **Zwischenablage:** Jede Sitzung hat ihre eigene. Seiten können sie nicht lesen; „Kopieren“-Knöpfe der Seiten und die mittlere
  Maustaste wirken dort nicht.

### Grenzen

- Herunterladen und Hochladen von Dateien geht noch nicht.
- Ton, Video mit Kopierschutz, Kamera, Sicherheitsschlüssel (WebAuthn) und Client-Zertifikate funktionieren nicht.
- Geschlossene Shadow-Roots und Inhalte fremder eingebetteter Seiten liest der Agent nicht. Auf Zeichenflächen (z. B. manche
  Tabellen- oder Zeichenprogramme) sieht er keinen Text.
- Die Übertragung schickt Einzelbilder (JPEG). Über langsame Leitungen wirkt die Bedienung träge.
- Läuft vor dem Gateway ein weiterer Proxy, darf er den Bildstrom (`/api/browser/session/…/stream`) nicht puffern.
- Mehrere Gateway-Instanzen teilen sich keine Sitzungen; ein Nutzer muss immer dieselbe erreichen.

## 4. Anmeldung (OIDC und OAuth 2.0)

Das Gateway nutzt den Authorization-Code-Flow mit PKCE (S256) und prüft das ID-Token gegen die Schlüssel des Anbieters. Die Sitzung
liegt in einem signierten Cookie (`HttpOnly`, `Secure`, `SameSite=Lax`); es gibt keine serverseitige Sitzungstabelle. Rückleitung
(Redirect-URI): `https://<hostname>/auth/callback`. Abmeldung: `/auth/logout`.

Das Gateway liest `name`, `email`, die Abteilung (`departmentClaim`) und die Gruppen (`groupsClaim`). Fehlt eine dieser Angaben
im ID-Token, wird zusätzlich der Userinfo-Endpunkt gefragt.

### Zitadel

1. Im Projekt eine Anwendung vom Typ **Web** anlegen, Umleitungs-URI `https://ki.firma.example/auth/callback`, Post-Logout-URI
   `https://ki.firma.example/`. Als Authentifizierung passen „Basic“, „Post“ und „PKCE“ (dann `clientSecret` weglassen).
2. Im Projekt Rollen anlegen (z. B. `ki-admin`, `ki-nutzer`) und den Nutzern zuweisen.
3. Konfiguration:

   ```json
   "auth": {
     "mode": "oidc",
     "type": "zitadel",
     "issuer": "https://<instanz>.zitadel.cloud",
     "clientId": "<CLIENT-ID>",
     "clientSecret": "${BH_OIDC_CLIENT_SECRET}",
     "adminGroup": "ki-admin",
     "allowedGroups": ["ki-admin", "ki-nutzer"]
   }
   ```

   Ohne `allowedGroups` darf sich jeder Nutzer der Instanz anmelden.
4. Abteilung: am Nutzer den Metadaten-Eintrag `department` setzen. Das Gateway fordert die Metadaten an und dekodiert sie.

`type: "zitadel"` setzt `groupsClaim`, `departmentClaim` und die nötigen Scopes selbst. Eigene Angaben für diese Schlüssel haben Vorrang;
wer von einer bestehenden OIDC-Konfiguration umstellt, entfernt sie deshalb.

### Microsoft Entra ID

1. App-Registrierung anlegen: Plattform „Web“, Umleitungs-URI `https://ki.firma.example/auth/callback`.
2. Unter „Zertifikate & Geheimnisse“ einen geheimen Clientschlüssel erzeugen (Wert in `BH_OIDC_CLIENT_SECRET`).
3. `issuer` = `https://login.microsoftonline.com/<Verzeichnis-ID>/v2.0`, `clientId` = Anwendungs-ID.
4. Administratoren: Unter „Token-Konfiguration“ den Gruppenanspruch hinzufügen (Gruppen-ID im ID-Token) und in `auth.adminGroup`
   die **Objekt-ID** der Gruppe eintragen. Bei Nutzern mit sehr vielen Gruppen liefert Entra statt der Liste nur einen Verweis; dann
   stattdessen eine **App-Rolle** `admin` definieren und `groupsClaim` auf `roles` sowie `adminGroup` auf `admin` setzen.
5. Abteilung: Entra liefert `department` nicht automatisch im ID-Token. Möglich sind ein Claims-Mapping bzw. optionale Ansprüche
   (abhängig von der Lizenz); bleibt der Anspruch leer, gelten nur die Firmenanweisungen ohne Abteilungsanteil.

### Keycloak

1. Client anlegen: Typ OpenID Connect, „Client authentication“ an, „Standard flow“ an, Gültige Umleitungs-URI
   `https://ki.firma.example/auth/callback`.
2. Unter „Advanced“ die PKCE-Methode `S256` erzwingen.
3. `issuer` = `https://keycloak.firma.example/realms/<Realm>`, Clientgeheimnis aus dem Tab „Credentials“.
4. Mapper im Client-Scope: **Group Membership** (Claim `groups`, „Full group path“ aus, „Add to ID token“ an) und ein
   **User Attribute**-Mapper `department` → Claim `department`, „Add to ID token“ an.
5. `adminGroup` auf den Gruppennamen setzen (z. B. `ki-admins`).

### GitHub

GitHub bietet kein OIDC für Anmeldungen, deshalb gibt es einen eigenen Typ. OAuth-App mit der Callback-URL
`https://ki.firma.example/auth/callback` anlegen und eintragen:

```json
{ "id": "github", "type": "github", "clientId": "…", "clientSecret": "${GITHUB_SECRET}", "allowedGroups": ["<Organisation>"] }
```

Die Organisationen des Nutzers gelten als Gruppen. Verlangt die Organisation eine Freigabe für OAuth-Apps, muss sie die App erst zulassen.
In `allowedUsers` steht die numerische Nutzer-ID oder die bestätigte Hauptadresse, nicht der Anmeldename (der lässt sich ändern).

### Andere Anbieter

- **OIDC** (Authentik, Authelia, GitLab, Google, Auth0, Okta …): `type` weglassen, `issuer` und `clientId` genügen meist.
- **OAuth 2.0 ohne OIDC:** `type: "oauth2"` mit `authorizationEndpoint`, `tokenEndpoint`, `userinfoEndpoint` und, falls abweichend von `sub`,
  `idClaim` (muss unveränderlich sein). Gehört der Anbieter der Firma, `"public": false` setzen.
- **Öffentliche Anbieter:** Bei GitHub, Google, gitlab.com und `oauth2` kann sich in der Regel jeder ein Konto anlegen. Das Gateway startet
  dann nur, wenn `allowedGroups`, `allowedDomains` oder `allowedUsers` gesetzt ist. E-Mail-Adressen zählen nur, wenn der Anbieter sie als
  bestätigt meldet.

### Mehrere Anbieter

Der Anbieter direkt unter `auth` ist der Hauptanbieter. Weitere stehen in `auth.providers`, jeweils mit eigener `id` (Kleinbuchstaben, Ziffern,
Bindestrich) und optional `label`. Die Umleitungs-URI ist für alle gleich.

```json
"auth": {
  "mode": "oidc", "type": "zitadel", "label": "Firmenkonto", "issuer": "…", "clientId": "…",
  "providers": [{ "id": "partner", "label": "Partnerfirma", "issuer": "…", "clientId": "…", "clientSecret": "${PARTNER_SECRET}" }]
}
```

Nutzerkennungen weiterer Anbieter erhalten die `id` als Präfix (`partner:4711`), damit sich Konten nicht überschneiden. Dieselbe Person hat
über zwei Anbieter also zwei getrennte Konten. Die `id` nicht nachträglich ändern, sonst fehlen den Nutzern ihre gespeicherten Daten.
`adminGroup` und die Listen gelten je Anbieter und werden nicht vererbt.

Nutzer weiterer Anbieter gelten als extern (Rolle `extern`):

- Firmenweite Wissenssammlungen, Assistenten, Skills, Anweisungen, Ankündigungen und das Nutzerverzeichnis sehen sie nicht. Gehören sie
  zur eigenen Firma, beim Anbieter `"companyAccess": true` setzen. Verbote und Hooks der Firma gelten immer.
- Ihre Abteilung bekommt ebenfalls die `id` als Präfix (`partner:Einkauf`). So muss sie auch in `instructions.departments` und in
  Erweiterungen stehen.
- **Nicht** eingeschränkt sind Modelle, Websuche und MCP-Server. Liegt hinter einem MCP-Server Internes, etwa das Firmen-Wiki, sollten
  Externe kein Konto auf diesem Gateway bekommen.
- Mit gesetzter `adminGroup` können auch Nutzer eines weiteren Anbieters Administrator werden. Sie dort nur bewusst setzen.

**Gemeinschaftsrechner:** Teilen sich mehrere Personen ein Browserprofil, hat jedes Konto dort seinen eigenen lokalen Speicher. Meldet
sich in einem weiteren Tab jemand anderes an, laden sich die übrigen Tabs neu; Anfragen aus einem noch offenen alten Tab lehnt das
Gateway ab. Lokale Daten aus der Zeit vor dieser Trennung bekommt, wer sich als Erstes anmeldet. An solchen Rechnern deshalb vor dem
Update die Browserdaten der App löschen (betrifft Sitzungen und Sicherungskopien, nicht die Dateien in den Ordnern).

Prüfen: Anmelden und `https://ki.firma.example/api/me` aufrufen. Dort stehen Name, Abteilung und Rollen.

## 5. Modelle anbinden

Alles läuft über die OpenAI-kompatible Chat-Schnittstelle. Beispiel für vLLM (Ausschnitt in `docker-compose.yml`):

```bash
vllm serve Qwen/Qwen3-30B-A3B-Instruct-2507 \
  --api-key $VLLM_API_KEY --max-model-len 131072 \
  --enable-auto-tool-choice --tool-call-parser hermes --enable-prefix-caching
```

- `--enable-auto-tool-choice --tool-call-parser hermes` ist für das Werkzeugaufruf-Format von Qwen nötig. Für Qwen3-Coder-Modelle heißt der
  Parser `qwen3_coder`. Ohne Parser kann in der Modellkonfiguration `"textToolCalls": true` gesetzt werden (Notlösung).
- `--enable-prefix-caching` ist wichtig: Systemprompt, Werkzeugdefinitionen und Anweisungen bleiben bei jeder Runde gleich und werden
  dadurch nicht erneut berechnet.

Eintrag in `models`:

```json
{ "id": "qwen", "label": "Qwen (Firmenmodell)", "baseUrl": "http://vllm:8000/v1", "apiKey": "${VLLM_API_KEY}",
  "model": "Qwen/Qwen3-30B-A3B-Instruct-2507",
  "profile": { "contextWindow": 131072, "maxOutputTokens": 8192, "vision": false, "temperature": 0.6, "topP": 0.95, "thinking": false } }
```

Statt in der Datei geht das auch unter **Verwaltung → Modelle und Dienste**, samt Verbindungstest. In der Datei danach `defaultModel` auf `qwen` setzen, Gateway neu starten und in der Web-App eine Aufgabe ausprobieren. Der Eintrag `smallModel` kann
auf ein kleineres, schnelleres Modell zeigen. Das Testmodell bleibt wählbar, solange `testModel.enabled` nicht auf `false` steht.

Der Umstieg auf ein neues Modell (z. B. Qwen 4) ist ein neuer Eintrag mit eigenem Profil und danach ein Evaluationslauf (`npm run evals`).

**OCR** (`ocr`): Mit dem Adapter `openai-vision` wird das Bild an ein Vision-Chatmodell geschickt (z. B. Qwen-VL). PDF-Seiten rendert die
Web-App vorher zu Bildern. **Embeddings** (`embedding`): jeder Dienst mit `POST /v1/embeddings` (z. B. bge-m3 in vLLM oder TEI).

## 6. Kapazität

Eine Agent-Aufgabe besteht aus vielen Modellaufrufen (20 bis 100) mit jeweils großem, überwiegend gleichbleibendem Kontext.
Typisch sind 50.000 bis 500.000 Eingabe-Token je Aufgabe.

- **Gleichzeitigkeit begrenzen:** `quotas.maxConcurrent` auf die Zahl der Anfragen setzen, die der GPU-Server wirklich parallel schafft
  (bei vLLM entspricht das grob `--max-num-seqs`, bei anderen Servern die Zahl der Plätze, oft nur 4 bis 8). Ist der Wert höher als die
  echte Platzzahl, staut sich die Arbeit im Modellserver, wo weder Vorrang noch die Hintergrundgrenze wirken. Überzählige Anfragen
  warten; die Web-App zeigt die Position an. Interaktive Anfragen (Hauptagent) werden vor Hintergrundanfragen (Unteragenten, Stapel,
  Recherche) bedient.
- **Plätze für den Chat frei halten:** `quotas.maxConcurrentBackground` begrenzt, wie viele Plätze Hintergrundanfragen aller Nutzer
  zusammen belegen (Standard: die Hälfte von `maxConcurrent`, abgerundet, mindestens 1). Der Rest bleibt für den Chat. Bei
  `maxConcurrent: 1` teilen sich beide den einen Platz; ein wartender Chat kommt als Nächstes dran. Aktuell laufende
  Hintergrundanfragen zeigt die Metrik `bh_chat_active_background`.
  Ein freier Platz heißt nicht, dass der Modellserver sofort antwortet: In einem Test mit einem einzelnen Rechner stieg die Zeit bis zum
  ersten Zeichen im Chat von 0,1 auf im Mittel 6 Sekunden, während zwei Rechercheanfragen liefen, und auf 14 Sekunden, als noch
  Unteragenten dazukamen. Bei nur einem Modellserver deshalb mit `maxConcurrentBackground: 1` anfangen und nachmessen.
- **Je Nutzer begrenzen:** `quotas.maxConcurrentPerUser` (Standard 4), damit einzelne Nutzer mit vielen Unteragenten nicht alles belegen.
- **Tageskontingent:** `quotas.tokensPerDayPerUser` (Eingabe plus Ausgabe). Bei Überschreitung antwortet das Gateway mit 403 und einer
  verständlichen Meldung. Dienst-Tokens sind ausgenommen. Nutzer sehen ihren eigenen Stand von heute in der Web-App
  (`GET /api/me/usage`): Anzeige unter der Eingabe und in `/kosten`, Hinweis unter 20 % Rest.
- **Speicher der GPU:** Der KV-Cache begrenzt, wie viele lange Kontexte gleichzeitig Platz haben. Als Richtwert gilt: gleichzeitige
  Sitzungen ≈ KV-Cache-Kapazität in Token ÷ mittlere Kontextlänge. Den Wert für das eigene Modell aus dem vLLM-Start-Log
  („GPU KV cache size“) ablesen.
- **Lasttest vor dem Rollout:** mit realistischer Nutzerzahl und den Evaluationsaufgaben (`evals/`). Beobachten:
  Wartezeit (`bh_chat_queue_wait_seconds`), wartende Anfragen (`bh_chat_waiting`), Fehlerquote.
- **Prometheus:** `GET /metrics` mit einem Dienst-Token der Rolle `metrics` (`Authorization: Bearer …`). Die Metriken enthalten keine
  Nutzerkennungen.

### Tiefe Recherche

`/recherche <Frage>` (oder „recherchiere gründlich …“) läuft nach einem festen Ablauf ohne Unteragenten: Plan, Suchrunden, je Quelle
ein kurzer Aufruf, Bericht, Belegprüfung. Alle Aufrufe haben niedrige Priorität, ohne Denkmodus, mit kleinem Kontext (meist unter
4.000 Token Eingabe) und, falls `smallModel` gesetzt ist, für Auswertung und Belegprüfung mit dem kleinen Modell.

| Gründlichkeit | höchstens Modellaufrufe | höchstens Suchrunden | Suchanfragen je Runde | Quellen je Runde |
|---|---|---|---|---|
| kurz | 12 | 2 | 3 | 5 |
| normal (Standard) | 30 | 3 | 4 | 6 |
| gründlich | 60 | 5 | 5 | 8 |

- **Modellplätze:** Jede laufende Recherche belegt `research.parallel` Plätze (Standard 1, höchstens 2). Mehrere Recherchen
  verschiedener Nutzer teilen sich `maxConcurrentBackground` und warten sonst. Je Tab läuft höchstens eine.
- **Dauer:** hängt vom Modell ab. In Tests mit einem lokalen Qwen-Modell brauchte „kurz“ unter einer Minute, „normal“ eine bis gut
  zwei Minuten. Bei ausgelasteten Plätzen entsprechend länger.
- **Suchdienste:** Öffentliche Suchmaschinen sperren SearXNG bei zu vielen Anfragen. Gleiche Anfragen kommen aus dem
  Zwischenspeicher, Recherche-Suchen halten `webSearch.minIntervalMs` Abstand. Ausgefallene Dienste stehen am Ende des Berichts.
  Fallen viele aus, sinkt die Qualität der Treffer spürbar.
- **Stand und Fortsetzen:** Der Zwischenstand liegt im freigegebenen Ordner unter `.harness/recherche/` (enthält Frage, Plan,
  Quellen und Zitate, auch aus internen Unterlagen). Ohne Ordner nur im Arbeitsspeicher des Tabs. `/recherche weiter` setzt fort. Die
  Recherche läuft nur, solange der Tab offen ist.
- **Vertraulichkeit:** Suchanfragen fürs Web entstehen nur aus Frage, bestätigtem Plan und Funden aus dem Web, nie aus Inhalten von
  Dateien, Wissen oder Browser. Geladen werden nur Suchtreffer und Adressen, die der Nutzer selbst genannt hat. Die Regeln für
  `WebSearch`, `WebFetch`, `Read`, `Knowledge*` und `BrowserRead` gelten auch hier. Frage und Teilfragen selbst können ins Web
  gehen: Der Nutzer sieht die Suchanfragen vor dem Start. Das Gateway protokolliert weder Fragen noch Suchanfragen noch Inhalte.
- **Geplante Aufgaben:** Eine Aufgabe `/recherche …` läuft ohne Rückfrage nur, wenn die Berechtigungen die Websuche ohnehin erlauben.

Eine einzelne Gateway-Instanz genügt für einige hundert Nutzer, weil sie Anfragen nur durchreicht. Die Warteschlange liegt im Arbeitsspeicher;
für mehrere Instanzen hinter einem Verteiler müsste sie ausgelagert werden (derzeit nicht vorgesehen).

## 7. Datenschutz und Betriebsrat

**Was das Gateway verarbeitet**

- Modellanfragen werden an den eigenen Modellserver weitergereicht und **nicht gespeichert oder protokolliert**. Das Zugriffsprotokoll
  enthält nur Methode, Pfad (ohne Query), Statuscode und Dauer.
- In der Datenbank stehen: persönliche Daten, die Nutzer selbst ablegen (Gedächtnis, Einstellungen), Wissenssammlungen samt Einträgen (von Nutzern
  angelegt, mit Freigaben), ein Verzeichnis von Name und Abteilung für die Kollegensuche, Verbrauchszähler, die Zählung der
  Rückmeldungen, die in der Verwaltung eingetragenen Modelle und Dienste und die freiwillig eingereichten Rückmeldefälle (die einzige
  Stelle, an der Gesprächsinhalte auf dem Gateway liegen).
- Verbrauchszähler je Nutzer und Tag (Token, Anzahl Anfragen) dienen der Kontingentprüfung. Ausgegeben wird davon einzeln nur der eigene
  Wert von heute an den Nutzer selbst (`GET /api/me/usage`), nie an Dritte und nie als Verlauf.
- Ist der Office-Editor eingeschaltet, laufen geöffnete Dokumente vorübergehend über Gateway und Editor (siehe Abschnitt
  „Office-Editor (Euro-Office)“).
- Ist der Browser neben dem Chat eingeschaltet, laufen Bild und Eingaben über das Gateway. Es speichert weder Bilder noch Adressen
  noch Eingaben; Cookies liegen nur im Arbeitsspeicher des Browsers. Was der Agent dort liest, geht an den Modellserver (siehe
  Abschnitt „Browser neben dem Chat“).
- Angehängte Dateien liest der Browser selbst. Ihr Text steht in der Sitzung im Browser und geht mit der Nachricht an den Modellserver
  (Bilder ohne Bildmodell an die eingerichtete Texterkennung).
- Weitergegebene Sitzungen laufen nicht über das Gateway, und es gibt keine Freigabelinks: Der Nutzer lädt eine Datei im Klartext herunter
  und verschickt sie selbst. In der Sitzungsdatei sind die Arbeitsschritte (mit möglichen Dateiinhalten) nur auf Wunsch enthalten; ohne
  sie fallen auch Denkprozess, Verlaufszusammenfassungen (ersetzt durch einen Platzhalter), eingebundene Ressourcen und Hinweise von
  Hooks weg. Der Text angehängter Dateien gehört zur Nachricht des Nutzers und steht immer darin, auch ohne Arbeitsschritte. Der
  Markdown-Export enthält
  immer alle Werkzeugaufrufe und von jedem Ergebnis bis zu 3000 Zeichen, also möglicherweise Dateiinhalte. Beim Import wird nichts
  ausgeführt; der übernommene Verlauf erscheint als reiner Text ohne Formatierung. Wer solche Dateien verschicken darf, regelt die Firma.
- Ob jemand den Rundgang schon beantwortet oder gesehen hat, liegt als einzelner Wahrheitswert bei den persönlichen Daten auf dem
  Gateway (Schlüssel `onboarding`), damit die Frage auf einem zweiten Rechner nicht erneut erscheint. Ist das Gateway dabei nicht
  erreichbar, wird der Wert beim nächsten Start nachgetragen.

**Rückmeldungen zu Antworten**

> **Fälle erst nach Freigabe einschalten:** Das Einreichen von Fällen ist abgeschaltet (`feedback.casesEnabled: false`, auch in
> `deploy/config/gateway-config.json`). Erst einschalten, wenn Betriebsrat und Datenschutzbeauftragte zugestimmt haben. Solange es
> aus ist, zeigt die Oberfläche weder das Häkchen noch „Als gutes Beispiel einreichen“, und das Gateway speichert keine Fälle
> (eine mitgeschickte Wertung zählt weiter, ein nachgereichter Fall wird mit 404 abgewiesen). Auch die anonyme Zählung sollte
> den beiden Stellen bekannt sein.

- **Zählung:** Jede Rückmeldung (Daumen hoch oder runter, optional ein Grund) erhöht einen Zähler je Tag, Modell, Wertung und Grund.
  Er enthält keine Nutzerkennung, keine Abteilung und keine Inhalte. Bei sehr wenigen Nutzern kann ein einzelner Zählerstand trotzdem
  Rückschlüsse zulassen; eine Mindestgruppengröße gibt es hier nicht. Aufbewahrung: `stats.retentionDays`. Wertungen für ein Modell,
  das nicht mehr eingerichtet ist, zählen unter `unbekannt`.
- **Freiwillige Fälle:** Nur wenn `feedback.casesEnabled` an ist, der Nutzer das Häkchen setzt (Vorgabe aus) und die Vorschau sieht, speichert das Gateway Frage,
  Antwort, Namen der benutzten Werkzeuge, Tag, Modell, Wertung und Grund. Ohne Nutzerkennung und ohne Uhrzeit. Blöcke angehängter
  Dateien und Ressourcen werden aus der Frage entfernt. Frage und Antwort selbst können Namen, Dateiinhalte (als Zitat oder
  Zusammenfassung) und andere personenbezogene Daten enthalten.
- **Verfall:** Fälle werden nach `feedback.caseRetentionDays` Tagen gelöscht (Standard 180), beim Start und danach täglich; abgelaufene
  Fälle zeigt die Verwaltung auch vorher nicht mehr an. Sicherungen der Datenbank und heruntergeladene Eval-Entwürfe erfasst der
  Verfall **nicht**; dafür braucht es eigene Löschfristen.
- **Zugriff:** nur die Rolle `admin` unter **Verwaltung → Rückmeldungen** (Zählung der letzten 30 Tage je Modell, Gründe, Fälle). Dort lassen
  sich Fälle als übernommen oder verworfen markieren, als Eval-Entwurf herunterladen (siehe `evals/README.md`) und löschen.
  Eine eigene Rolle zum Sichten gibt es nicht.
- **Auskunft und Löschung:** Weil Fälle keine Nutzerkennung tragen, kann ein Nutzer eine Einsendung nicht selbst zurückziehen. Auf Bitte
  sucht ein Administrator den Fall am Inhalt heraus und löscht ihn.
- **Missbrauchsschutz:** höchstens 30 Rückmeldungen je Nutzer und Minute (nur im Arbeitsspeicher geführt), höchstens 64 KB je Meldung.
  Höchstens 20 Fälle je Nutzer und Tag (ebenfalls nur im Arbeitsspeicher, nach einem Neustart neu gezählt) und höchstens 5000 Fälle
  insgesamt; darüber zählt eine Wertung weiter, der Fall wird nicht gespeichert (die Oberfläche sagt das dem Nutzer).
  Wer nach einem Daumen hoch noch ein gutes Beispiel einreicht, wird nicht doppelt gezählt (`followUp`); ohne Nutzerbezug kann das
  Gateway das nicht nachprüfen.

**Statistik für Administratoren** (`GET /api/admin/stats`): Aggregation nach Tag, Abteilung, Modell und Werkzeug. Es gibt keine Inhalte, keine
Rangliste und keine Auswertung je Person. Nutzerzahlen erscheinen nur als Summen. Abteilungen mit weniger als `stats.minGroupSize`
aktiven Personen (Standard 5) werden zu einer Sammelgruppe zusammengefasst, damit niemand indirekt erkennbar wird. Werkzeugstatistiken
werden gar nicht nach Abteilung getrennt. Aufbewahrung: `stats.retentionDays` (Standard 400 Tage), danach werden die Zähler gelöscht.

**Mitbestimmung:** Ein System, das Verhalten oder Leistung von Beschäftigten technisch überwachen *könnte*, unterliegt in Deutschland der
Mitbestimmung (§ 87 Abs. 1 Nr. 6 BetrVG). Empfohlen: Betriebsrat und Datenschutzbeauftragten früh einbinden, die Punkte oben als
Betriebsvereinbarung festhalten (keine Inhaltsprotokolle, keine Personenauswertung, Mindestgruppengröße, Aufbewahrungsfristen,
freiwillige Rückmeldefälle samt Zweck und Verfall, Zugriff auf `/api/admin` nur für benannte Administratoren) und das Verzeichnis der Verarbeitungstätigkeiten ergänzen.
Eine Datenschutz-Folgenabschätzung ist je nach Einsatzzweck zu prüfen.

**Weitere Schutzmaßnahmen im Gateway:** Sicherheitsheader (CSP, HSTS bei HTTPS, `nosniff`, Frame-Schutz), kein CORS, Größenlimits, Prüfung des
Ursprungs bei schreibenden Anfragen, SSRF-Schutz beim Webabruf (nur http/https, nur öffentliche Adressen, Prüfung beim Verbindungsaufbau und
bei jeder Weiterleitung, Freigabe-/Sperrliste). Der Webabruf erreicht deshalb keine internen Dienste. Interne Wissensquellen binden
Sie über MCP-Server an, nicht über den Webabruf.

## 8. Updates, Sicherung, Betrieb

- **Update:** neuen Stand holen, dann `docker compose build --pull && docker compose up -d`. Das Image des Gateways beruht auf Node 26
  (Alpine) und holt beim Bauen aktuelle Sicherheitsupdates; auch ohne neuen Stand alle paar Wochen neu bauen. SearXNG und Caddy stehen
  mit fester Version in `docker-compose.yml`, diese regelmäßig anheben. Die SQLite-Datenbank liegt im Volume `gateway-data` und bleibt erhalten;
  neue Tabellen legt das Gateway beim Start selbst an (Schema mit Versionsstand, auch bei PostgreSQL).
- **Vor größeren Updates:** Datenbank sichern (PostgreSQL: siehe unten), bei SQLite z. B. `docker compose exec gateway sh -c 'cp /data/gateway.db /data/gateway.db.bak'` oder das
  Volume sichern. Die Datei `gateway.db-wal` gehört dazu, solange das Gateway läuft. Sicherungen enthalten auch eingereichte
  Rückmeldefälle (Abschnitt 7) und müssen entsprechend geschützt und befristet werden.
- **Modellwechsel:** neuer Eintrag in `models`, dann `defaultModel` umstellen. Vorher Evals laufen lassen.
- **Skills und Anweisungen** ohne Neustart ändern: Dateien in `skillsDir` bzw. Anweisungsdateien bearbeiten, oder Anweisungen und
  Richtlinien über `PUT /api/admin/config` setzen.
- **Zertifikate:** Caddy erneuert die interne CA automatisch. Bei eigenem Zertifikat Ablaufdatum überwachen.
- **Protokolle:** `docker compose logs gateway` (keine Inhalte). Für längere Aufbewahrung an die zentrale Protokollierung anbinden.

### PostgreSQL

SQLite ist die Vorgabe und für eine Instanz die richtige Wahl; bestehende Installationen ändern nichts. PostgreSQL braucht,
wer das Gateway in mehreren Instanzen betreiben oder die Daten in einer vorhandenen Datenbankumgebung halten will.

**Einrichten.** Eine leere Datenbank (UTF-8) und einen Benutzer anlegen, der darin Tabellen erzeugen darf, dann
`BH_DATABASE_URL=postgres://benutzer:passwort@db.firma.example:5432/bh` setzen. Sonderzeichen im Passwort URL-kodieren.
Das Schema legt das Gateway selbst an; starten mehrere Instanzen gleichzeitig, migriert nur eine. Erweiterungen wie
pgvector sind nicht nötig.

- **TLS:** `?sslmode=verify-full` an die Adresse hängen, bei eigener CA zusätzlich `&sslrootcert=/pfad/ca.crt` (Datei in den
  Container einbinden). Ohne `sslmode` ist die Verbindung unverschlüsselt. Das Gateway schaltet die Zertifikatsprüfung nie
  selbst ab. `require` und `verify-ca` prüft der Treiber derzeit wie `verify-full` und warnt beim Start.
- **Mit Docker Compose** (Datenbank im selben Verbund): in der `.env` `BH_DB_PASSWORD` (z. B. `openssl rand -hex 24`) und
  `COMPOSE_PROFILES=postgres` setzen. Für eine externe Datenbank stattdessen nur `BH_DATABASE_URL` setzen.
- **Start und Ausfall:** Beim Start versucht das Gateway 30-mal im Abstand von 2 Sekunden zu verbinden und beendet sich
  dann mit einer Meldung. Im Betrieb übersteht es Verbindungsabbrüche; `/healthz` antwortet währenddessen mit 503. Das
  Protokoll nennt nur Fehlercodes, nie Adresse oder Passwort.

**Vorhandene Daten übernehmen.** Die Reihenfolge ist wichtig: Sobald das Gateway einmal mit der leeren Datenbank gelaufen
ist und benutzt wurde, ist das Ziel nicht mehr leer und die Übernahme bricht ab.

```bash
docker compose stop gateway
# gateway.db sichern, dann die .env ergänzen (BH_DB_PASSWORD, COMPOSE_PROFILES=postgres bzw. BH_DATABASE_URL)
docker compose up -d postgres      # nur bei der Datenbank aus dem Verbund
docker compose run --rm gateway node_modules/.bin/tsx apps/gateway/src/db-umzug.ts /data/gateway.db
docker compose up -d
```

Ohne Docker: `BH_DATABASE_URL=… npx tsx apps/gateway/src/db-umzug.ts /pfad/gateway.db`. Die Datei wird nur gelesen, alles
läuft in einer Transaktion, und am Ende werden die Zeilenzahlen je Tabelle verglichen. Zurück zu SQLite geht es, indem man
die Einstellung entfernt; was inzwischen in PostgreSQL entstanden ist, wandert nicht zurück.

**Sicherung.** `pg_dump`, z. B. `docker compose exec postgres pg_dump -U bh -Fc bh > bh.dump`; Wiederherstellen mit
`pg_restore` in eine leere Datenbank. Für die Sicherungen gilt dasselbe wie bei SQLite (eingereichte Rückmeldefälle).

**Unterschiede zu SQLite.** Die Volltextsuche findet dieselben Wörter (gleiche Faltung von Umlauten, Wortanfänge), die
Rangfolge kann aber leicht abweichen (`ts_rank` statt bm25). Die Vektorsuche rechnet wie bisher im Gateway und lädt dafür
die Vektoren aller durchsuchten Sammlungen aus der Datenbank; bei sehr großen Beständen die Antwortzeit beobachten.
NUL-Zeichen in Texten werden entfernt.

### Mehrere Instanzen (Kubernetes)

Nur mit PostgreSQL. Zwei SQLite-Instanzen auf demselben Volume sind nicht unterstützt. Geprüft sind die gleichzeitigen
Zugriffe zweier Instanzen auf die Datenbank; der Betrieb in einem Kubernetes-Cluster ist **nicht** erprobt.

Alle Instanzen brauchen dieselbe Konfiguration, dieselben Ordner für Skills, Erweiterungen und Anweisungen und dasselbe
`BH_SESSION_SECRET`. Anmeldung und Sitzung stecken in signierten Cookies und funktionieren auf jeder Instanz. Wissen,
Assistenten, Vorlagen, Einstellungen, Verbrauch und Rückmeldungen liegen in der Datenbank.

Im Arbeitsspeicher einer Instanz bleibt:

| Was | Folge bei mehreren Instanzen |
|---|---|
| Office-Editor: geöffnete Dokumente und wartende Speichervorgänge | Session-Affinität **und** je Instanz eine eigene `BH_OFFICE_GATEWAY_URL` (siehe unten) |
| Browser neben dem Chat | Session-Affinität; jede Instanz braucht ihren eigenen Browser-Container (z. B. als Sidecar). Fällt die Instanz weg, ist die Sitzung verloren |
| Warteschlange (`maxConcurrent`, `maxConcurrentPerUser`, `maxQueue` …) | gilt je Instanz: Werte durch die Zahl der Instanzen teilen |
| Tageskontingent | zählt gemeinsam; geprüft wird wie bisher vor der Anfrage, laufende Anfragen können es überziehen |
| Drossel der Rückmeldungen (je Minute, Fälle je Nutzer und Tag) | gilt je Instanz; die Gesamtgrenze der Fälle gilt gemeinsam |
| Websuche: Zwischenspeicher und Mindestabstand | je Instanz, die Suchdienste sehen entsprechend mehr Anfragen |
| `/metrics` | je Instanz; jede einzeln abfragen |
| Verbindungen zu MCP-Servern, Anmeldeschlüssel der Anbieter | je Instanz, ohne Folgen |

- **Session-Affinität** am Ingress per Cookie einschalten.
- **Office-Editor:** Er ruft das Gateway selbst auf (Datei holen, Speichern melden), ohne Cookie. Damit das bei der Instanz
  ankommt, die das Dokument hält, bekommt jeder Pod seine eigene Adresse:

  ```yaml
  env:
    - name: POD_IP
      valueFrom: { fieldRef: { fieldPath: status.podIP } }
    - name: BH_OFFICE_GATEWAY_URL
      value: "http://$(POD_IP):8787"
  ```

  Netzregeln müssen dem Editor die Pods erlauben. Wird eine Instanz beendet, sind nicht gespeicherte Änderungen in ihren
  geöffneten Dokumenten nicht mehr zurückzuholen; die Datei neu öffnen.
- **Probes:** `/healthz` als `readinessProbe`. Nicht als `livenessProbe` (dort z. B. `tcpSocket`), sonst startet bei einem
  Datenbankausfall alles neu.
- **Verbindungen:** Instanzen × `database.poolMax` muss unter `max_connections` der Datenbank bleiben.

## 9. Fehlersuche

| Symptom | Ursache und Abhilfe |
|---|---|
| Anmeldung läuft in einer Schleife | `publicUrl` stimmt nicht mit der Adresse im Browser überein, oder der Proxy leitet `Host`/`X-Forwarded-*` falsch weiter. Cookie `bh_session` im Browser prüfen (muss gesetzt werden) |
| „Ungültiger oder abgelaufener Anmeldevorgang“ | Mehr als 10 Minuten zwischen Anmeldeseite und Rückkehr, oder Cookies blockiert. Erneut anmelden |
| „Kein Zugang“ (403) nach der Anmeldung | Konto passt auf keine der Listen `allowedGroups`, `allowedDomains`, `allowedUsers`, oder der Anbieter liefert Rolle bzw. bestätigte E-Mail nicht mit |
| Rückruf scheitert (401) | Grund steht im Protokoll des Gateways. Häufig: Clientgeheimnis falsch, `clientAuth` passt nicht zur Anwendung, Umleitungs-URI nicht exakt eingetragen, Uhrzeit des Servers weicht ab (Toleranz 60 s), `issuer` ohne `/v2.0` bei Entra |
| Nutzer ist kein Administrator | Gruppenanspruch fehlt im ID-Token oder `adminGroup` stimmt nicht exakt mit dem Wert im Token überein; Claim-Namen und Werte im ID-Token prüfen |
| Antworten erscheinen erst am Ende | Ein Proxy puffert Server-Sent-Events. Im Caddyfile `flush_interval -1`; bei anderen Proxys Pufferung für `/v1/` abschalten |
| 502 „Modellserver nicht erreichbar“ | `baseUrl` und Netz prüfen: `docker compose exec gateway wget -qO- http://vllm:8000/v1/models` |
| 403 „Tageskontingent aufgebraucht“ | `quotas.tokensPerDayPerUser` anheben; Zähler gelten pro Kalendertag (Serverzeit, `TZ`) |
| Lange Wartezeit, Position wird angezeigt | Das Gateway ist an `maxConcurrent` gesättigt. GPU-Auslastung prüfen, Wert anpassen |
| Websuche liefert 501 | `searxngUrl` fehlt. 502: In SearXNG ist das Format `json` nicht aktiviert (`search.formats` in `settings.yml`) |
| Webabruf liefert 403 „interne Adressen“ | Gewollt (SSRF-Schutz). Interne Quellen über MCP anbinden. Bei Freigabeliste: Domain in `webFetch.allowlist` aufnehmen |
| „Als PDF“ fehlt | Der Office-Editor ist nicht eingerichtet (siehe „Office-Editor“) |
| Start bricht ab: „Entwicklungsmodus“ | `auth.mode` steht auf `dev`, das Gateway ist aber von außen erreichbar. Anmeldung einrichten, nur für Tests `BH_DEV_OFFEN=1` |
| Ordnerauswahl im Browser blockiert | Richtlinien prüfen (`edge://policy`), HTTPS-Zertifikat vertrauenswürdig?, Adresse in `FileSystem…AskForUrls` exakt |
| Seite lädt, aber leer, Konsole zeigt CSP-Fehler | Die App versucht, Ressourcen von fremden Servern zu laden. Alle Bibliotheken müssen vom Gateway selbst kommen (CSP erlaubt nur `'self'`) |
| Office-Add-in lädt nicht | Unter `/office/` muss `apps/office-addin/dist` existieren (Build). Skripte von `appsforoffice.microsoft.com` erlaubt `security.officeScriptSrc` |
| `/pyodide/…` liefert 404 | Pyodide wurde nicht geladen. `node packages/sandbox/scripts/fetch-pyodide.mjs /app/pyodide` ausführen oder neu bauen |
| „Datenbank nicht erreichbar“, `/healthz` liefert 503 | Der Code im Protokoll nennt den Grund (z. B. `ECONNREFUSED`, `ENOTFOUND`, `28P01` = Passwort, Zertifikatscodes bei TLS). `BH_DATABASE_URL`, Netz und Datenbankserver prüfen |
| Start bricht ab: „BH_SESSION_SECRET“ | Im OIDC-Modus ist ein Geheimnis mit mindestens 32 Zeichen Pflicht |

## 10. Schnittstellenübersicht (Kurzfassung)

| Pfad | Zweck |
|---|---|
| `GET /healthz`, `GET /metrics` | Zustand, Prometheus-Metriken (Rolle `admin` oder `metrics`) |
| `GET /auth/login?returnTo=`, `/auth/callback`, `/auth/logout` | Anmeldung |
| `GET /api/me`, `GET /api/config` | Nutzer; Konfiguration (Modelle, Anweisungen, Richtlinien, Skills, MCP, Funktionen) |
| `GET /api/me/usage` | Eigenes Tageskontingent von heute |
| `POST /api/feedback` | Rückmeldung zu einer Antwort (Zählung, auf Wunsch mit Fall) |
| `GET /api/skills/:name` | Skill samt Zusatzdateien |
| `GET /v1/models`, `POST /v1/chat/completions` | Modellzugang (OpenAI-kompatibel, Streaming, Warteschlange über `X-BH-Priority`) |
| `POST /api/tools/web-search`, `web-fetch`, `ocr`, `embed` | Server-Werkzeuge |
| `POST /api/office-editor/pdf?name=` | Word, Excel oder PowerPoint als PDF (nur mit Office-Editor) |
| `POST /api/mcp/:server/tools/list`, `/tools/call` | MCP-Proxy |
| `GET/PUT /api/user-data/:key`, `POST /api/events` | Nutzerdaten, Nutzungsereignisse (nur Metadaten) |
| `/api/knowledge…`, `GET /api/users?q=` | Wissenssammlungen und Kollegensuche |
| `GET/PUT/DELETE /api/knowledge/:id/files` | Hochgeladene Dateien einer Sammlung: auflisten, speichern (`replace: true` ersetzt, sonst 409 `file_exists`), löschen (`?name=`) |
| `GET /api/admin/stats`, `GET/PUT /api/admin/config` | Verwaltung (Rolle `admin`) |
| `GET /api/admin/services`, `PUT/DELETE /api/admin/services/:bereich`, `POST …/:bereich/test`, `POST …/discover`, `POST …/vectors` | Modelle und Dienste: anzeigen, ändern, zurücksetzen, testen, Modelle abrufen, Vektoren neu berechnen (Rolle `admin`) |
| `GET /api/templates`, `/api/templates/:id/file` | Office-Vorlagen: Liste und Datei |
| `POST /api/admin/templates?name=`, `PATCH`/`DELETE /api/admin/templates/:id` | Vorlagen verwalten (Rolle `admin`) |
| `GET /api/admin/feedback/summary`, `/cases`; `PATCH`/`DELETE /api/admin/feedback/cases/:id` | Rückmeldungen (Rolle `admin`) |
