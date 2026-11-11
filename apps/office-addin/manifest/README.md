# Office-Add-in „Assistent“ — Manifeste und Bereitstellung

Zwei Manifeste (Add-in-Only-XML), beide zeigen auf das Gateway, das die gebaute App unter
`/office/` ausliefert:

| Datei | Typ | Programme |
|---|---|---|
| `manifest.xml` | `TaskPaneApp` | Word, Excel, PowerPoint — Knopf **Assistent** auf der Registerkarte *Start* |
| `manifest-outlook.xml` | `MailApp` | Outlook — Knopf **Assistent** beim Lesen und beim Verfassen einer E-Mail |

Alle Adressen sind Platzhalter der Form `https://HARNESS.FIRMA.LOCAL/office/…`.

## 1. Vor jeder Bereitstellung: Servernamen eintragen

In **beiden** Dateien `HARNESS.FIRMA.LOCAL` durch den echten Servernamen des Gateways ersetzen
(auch bei `AppDomain`). Beispiel:

```sh
sed -i '' 's/HARNESS.FIRMA.LOCAL/harness.meinefirma.de/g' manifest.xml manifest-outlook.xml   # macOS
sed -i 's/HARNESS.FIRMA.LOCAL/harness.meinefirma.de/g' manifest.xml manifest-outlook.xml      # Linux
```

Voraussetzungen am Server:

- **HTTPS mit einem Zertifikat, dem die Büro-PCs vertrauen** (Firmen-CA). Office lädt Add-ins nur über HTTPS.
- Das Gateway liefert `apps/office-addin/dist` unter `/office/` aus (`npm run build -w @bh/office-addin`).
- Das Gateway erlaubt für `/office/*` das Script `https://appsforoffice.microsoft.com` (Office.js) und das
  Einbetten in einen Rahmen (`security.officeScriptSrc`, Standard ist bereits gesetzt).
- Die Anmeldung läuft über **denselben Ursprung** (Cookie des Gateways). Nutzt die Firma einen
  externen Anmeldedienst (Entra ID, Keycloak), dessen Adresse zusätzlich als `<AppDomain>` ins
  Manifest eintragen — sonst blockiert Office die Weiterleitung im Anmeldedialog.

## 2. Verteilung an alle Mitarbeiter (empfohlen)

**Microsoft 365 Admin Center → Einstellungen → Integrierte Apps → „Apps hochladen“ →
„Benutzerdefinierte Apps hochladen“** (Zentrale Bereitstellung):

1. `manifest.xml` hochladen, Nutzer oder Gruppen wählen (z. B. „Alle“ oder eine Pilotgruppe), bereitstellen.
2. Dasselbe mit `manifest-outlook.xml`.
3. Der Knopf erscheint nach einigen Minuten bis wenigen Stunden (Neustart der Office-Programme hilft;
   bei Outlook ggf. neu anmelden). Eine Änderung des Manifests erreicht die Nutzer entsprechend verzögert.

Nur für Konten mit Microsoft-365-Verzeichnis und Exchange Online. Bei lokalem Exchange (On-Premises)
Outlook-Add-ins über das Exchange Admin Center bzw. `New-App -FileData` bereitstellen.

### Alternative ohne Microsoft 365: freigegebener Netzwerkordner („Katalog vertrauenswürdiger Add-ins“)

1. Ordner auf einem Dateiserver als Netzwerkfreigabe anlegen, z. B. `\\server\addins`, Lesezugriff für alle,
   `manifest.xml` hineinlegen. (Outlook wird so nicht bereitgestellt — dort das Admin Center oder Sideloading nutzen.)
2. In Word/Excel/PowerPoint: *Datei → Optionen → Trust Center → Einstellungen für das Trust Center →
   Kataloge vertrauenswürdiger Add-Ins* → Pfad `\\server\addins` eintragen, **„Im Menü anzeigen“** ankreuzen.
3. Neu starten, dann *Start → Add-Ins → Meine Add-Ins → Freigegebener Ordner* → **Assistent**.

Für viele PCs per Gruppenrichtlinie verteilen (Registry unter
`HKCU\Software\Microsoft\Office\16.0\WEF\TrustedCatalogs\{GUID}`: `Id`, `Url`, `Flags=3`).

## 3. Sideloading zum Testen

| Umgebung | Vorgehen |
|---|---|
| **Office im Web** (Word/Excel/PowerPoint) | *Start → Add-Ins → Weitere Add-Ins → Meine Add-Ins → Benutzerdefiniertes Add-In hinzufügen → Aus Datei* → `manifest.xml` |
| **Windows (Desktop)** | Ordner freigeben und als vertrauenswürdigen Katalog eintragen (Abschnitt 2), Add-in unter *Freigegebener Ordner* wählen |
| **Mac (Desktop)** | `manifest.xml` nach `~/Library/Containers/com.microsoft.Word/Data/Documents/wef/` kopieren (für Excel `com.microsoft.Excel`, für PowerPoint `com.microsoft.Powerpoint`), Programm neu starten, *Einfügen → Add-Ins → Meine Add-Ins* |
| **Outlook** (Web und neu) | *E-Mail öffnen → … → Add-Ins abrufen → Meine Add-Ins → Benutzerdefinierte Add-Ins → Aus Datei hinzufügen* → `manifest-outlook.xml` |

Entwicklung gegen den lokalen Dev-Server (Port 5181): Manifest kopieren und `https://HARNESS.FIRMA.LOCAL`
durch `https://localhost:5181` ersetzen. Zertifikate dafür:

```sh
npx office-addin-dev-certs install        # einmalig; legt ~/.office-addin-dev-certs/ an
npm run dev -w @bh/office-addin           # https://localhost:5181/office/
```

Gateway parallel starten (`npm run dev:gateway`, Port 8787); der Dev-Server leitet `/api`, `/v1` und
`/auth` dorthin weiter. Ohne Office öffnet die Seite einen **Demo-Modus** mit simuliertem Dokument
(`?host=excel`, `?host=powerpoint`, `?host=outlook` wählen ein anderes Programm).

## 4. Office-Versionen und Requirement-Sets

Das Manifest verlangt bewusst keine Sets (sonst würde Excel das Word-Set vermissen). Die Werkzeuge
fangen fehlende Funktionen ab und melden dem Nutzer einen lesbaren Fehler. Empfohlen ist
**Microsoft 365 (aktueller Kanal / Monatskanal Enterprise)** oder Office im Web. Benötigte Sets:

| Programm | Funktion | Set |
|---|---|---|
| Word | Lesen, Suchen, Ersetzen, Einfügen, Tabellen | WordApi 1.3 |
| Word | Kommentare, „Änderungen nachverfolgen“ | WordApi 1.4 |
| Excel | Blätter, Bereiche lesen/schreiben, Formatierung, Tabellen, Diagramme | ExcelApi 1.1–1.4 (Auswahl, benutzter Bereich), Dateiname ab 1.7 |
| PowerPoint | Folien und Text lesen/ersetzen, Folien hinzufügen | PowerPointApi 1.4 (Folien, Formen), 1.3 (Folien anlegen) |
| Outlook | E-Mail lesen, Antwortfenster, Text im Entwurf, angeheftete Seitenleiste | Mailbox 1.5 (Sidebar anheften), `displayReplyForm` ab 1.0 |

Office 2019/2021 (Kaufversionen) unterstützen weniger Sets als Microsoft 365; Word 2016 und älter
sowie Outlook 2013 sind nicht geeignet. Der **klassische Windows-Outlook** braucht für das
Add-in-Only-Manifest mit angehefteter Seitenleiste ein aktuelles Microsoft 365.

## 5. Sicherheit auf einen Blick

- Berechtigung `ReadWriteDocument` (Word/Excel/PowerPoint) bzw. `ReadWriteItem` (Outlook).
- Der Assistent **sendet nie E-Mails**: Es gibt kein Sende-Werkzeug; Antworten werden nur als Entwurfsfenster
  geöffnet (`displayReplyForm`), der Nutzer sendet selbst.
- Änderungen in Word laufen mit eingeschalteter Nachverfolgung; jede Änderung wird vorher als Vorschau gezeigt
  (Modus „Vor Änderungen fragen“, Standard).
