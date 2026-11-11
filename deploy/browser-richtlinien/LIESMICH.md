# Browser-Richtlinien für den Browser Harness

Diese Dateien sind **Beispiele**. Die Adresse `https://ki.firma.example` muss durch die echte Adresse
des Gateways ersetzt werden (genau dieser Ursprung, ohne Pfad, ohne abschließenden Schrägstrich bei den `AskForUrls`).

| Datei | Verwendung |
|---|---|
| `edge-richtlinien.reg`, `chrome-richtlinien.reg` | Windows-Registrierung (zum Testen; für den Rollout Gruppenrichtlinie oder Intune nutzen) |
| `edge-richtlinien.json`, `chrome-richtlinien.json` | Richtlinienwerte als JSON. Unter Linux in `/etc/opt/edge/policies/managed/` bzw. `/etc/opt/chrome/policies/managed/` ablegen; unter Windows/Intune als Vorlage für den Einstellungskatalog bzw. eine ADMX-Einstellung |

## Was die Richtlinien bewirken

- `DefaultFileSystemReadGuardSetting` / `DefaultFileSystemWriteGuardSetting` = `2`: Alle Webseiten dürfen **nicht** einmal nach
  Datei- und Ordnerzugriff fragen. Der Wert `3` (Standard) würde das Nachfragen für jede Seite erlauben.
- `FileSystemReadAskForUrls` / `FileSystemWriteAskForUrls`: Ausnahme nur für die interne Adresse. Dort darf die Seite weiterhin
  den Ordnerauswahldialog öffnen. Der Mitarbeiter wählt den Ordner selbst aus und bestätigt den Schreibzugriff; die Richtlinie
  erteilt keinen Zugriff im Voraus.
- `WebAppInstallForceList`: Die Seite wird als installierte App (eigenes Fenster, Startmenü-Eintrag) bereitgestellt.

Systemordner (Windows-Verzeichnis, Programme, AppData u. a.) bleiben unabhängig davon vom Browser gesperrt.

## Secure Context und Firmen-Zertifizierungsstelle

Die File System Access API funktioniert nur in einem **sicheren Kontext**, also über `https://` (oder `localhost`).

1. Das Gateway wird über HTTPS bereitgestellt (Caddy in `docker-compose.yml`).
2. Das Zertifikat muss von den Arbeitsplätzen als vertrauenswürdig erkannt werden:
   - **Firmeneigene CA:** Das Wurzelzertifikat per Gruppenrichtlinie in „Vertrauenswürdige Stammzertifizierungsstellen“ verteilen
     (Computerkonfiguration → Windows-Einstellungen → Sicherheitseinstellungen → Richtlinien für öffentliche Schlüssel).
     Edge und Chrome nutzen unter Windows den Windows-Zertifikatspeicher; unter macOS den Schlüsselbund.
   - **Interne CA von Caddy (`tls internal`):** Das Wurzelzertifikat liegt im Volume `caddy-data` unter
     `pki/authorities/local/root.crt` und wird wie oben verteilt. Besser ist ein Zertifikat der Firmen-CA (`tls <crt> <key>`).
3. Wichtig: Zertifikatswarnungen dürfen nicht weggeklickt werden müssen. Mit Warnung ist die Seite nicht in einem sicheren
   Kontext nutzbar, und die Web-App-Installation scheitert.

Notbehelf für reine Testumgebungen ohne HTTPS: die Richtlinie `OverrideSecurityRestrictionsOnInsecureOrigin` (Chrome und Edge)
mit der Adresse als Wert. Das ist **nicht** für den Produktivbetrieb gedacht.

## Prüfen

- Edge: `edge://policy`, Chrome: `chrome://policy` → „Richtlinien neu laden“. Die Werte müssen mit Status „OK“ erscheinen.
- Auf einem Test-PC die Seite öffnen und den Ordner wählen. Auf einer beliebigen anderen Seite darf `showDirectoryPicker()` nicht
  funktionieren.
- Firefox und Safari kennen die benötigte API nicht (kein Schreibzugriff auf Ordner). Dafür gibt es nur den eingeschränkten Modus.
