# Browser Harness: Gestaltung

Web-App und Office-Add-in folgen **Kreide**, Kevins Designschema für alle Apps
(privates Repo `Kevin4092/design-system`, dort `DESIGN.md`). Die Regeln stehen dort und
sind verbindlich. Diese Datei beschreibt nur, wie Kreide hier eingebaut ist und was
für dieses Werkzeug dazukommt.

## Einbau

- `packages/kreide/css/fonts.css` und `tokens.css` sind eine Kopie aus dem Designschema,
  dazu die Schrift Hanken Grotesk in `packages/kreide/fonts/`. Nicht hier ändern, sondern im
  Designschema, und dann neu kopieren.
- Beide Apps binden diese zwei Dateien zuerst ein (`apps/web/src/main.tsx`,
  `apps/office-addin/src/main.tsx`), danach ihr eigenes CSS.
- `kreide.css` aus dem Designschema wird **nicht** eingebunden, weil sich Klassennamen
  überschneiden (`.dialog`, `.menu`, `.tab`, `.toast` …). Die Bausteine der App sind stattdessen
  nach den Werten von `kreide.css` gebaut: gleiche Höhen, Rundungen, Schleier und Stärken.
- Eigenes CSS verwendet nur Tokens (`--bg`, `--wash-1…3`, `--pop`, `--line`, `--line-2`,
  `--ink`, `--ink-2`, `--ink-3`, `--danger`, `--fs-*`, `--r-*`, `--h-*`, `--s-*`). Keine festen
  Farben. Ausnahme: weißer Grund hinter fremden Inhalten (Bilder, PDF-Seiten, HTML-Vorschau)
  und die festen Graustufen für Mermaid in `apps/web/src/ui/Markdown.tsx`, weil Mermaid
  `light-dark()` nicht lesen kann.
- Symbole: Phosphor (`@phosphor-icons/react`) in der Stärke Regular, also ohne `weight`.
- Code-Blöcke dürfen JetBrains Mono nutzen, sonst gilt überall Hanken Grotesk.
- Modus: Ohne Einstellung folgt die App dem System. Die Einstellung setzt `data-theme`
  am `<html>`, das schaltet `color-scheme` und damit alle `light-dark()`-Tokens um.

## Was für dieses Werkzeug dazukommt

- **Werkzeugaufrufe** sind eine Zeile: Symbol, Verb und das Objekt etwas kräftiger
  („Liest **Angebot_2026.xlsx**“), rechts leise die Dauer. Klick klappt Details auf.
- **Änderungen** im Stil „Änderungen nachverfolgen“, aber in Graustufen: Eingefügtes in
  Textfarbe, unterstrichen, auf `--wash-3`. Gelöschtes durchgestrichen in Warnrot (Löschen ist
  eine der Bedeutungen von Warnrot, die Durchstreichung trägt die Bedeutung mit).
- **Rückfrage** ersetzt die Eingabe: eine Fläche (`--wash-1`, Rundung 14) mit großer Frage,
  darunter die Vorschau zwischen zwei Linien, darunter die Buttons. „Erlauben“ ist der eine
  gefüllte Button. Fragen zum Löschen haben die Überschrift in Warnrot.
- **Antwortmöglichkeiten** in Rückfragen: aus ist ein Umriss, an ist eine hellere Stufe mit
  Umriss in Textfarbe, das Kästchen gefüllt.
- **„Arbeitet …“** hat einen Punkt in Warnrot („läuft“), ebenso laufende Hintergrundaufgaben
  und das Mikrofon während der Aufnahme.
- **Verwaltung**: Kennzahlen frei ohne Kachel, im Verlauf ist nur der jüngste Tag gefüllt.

## Ton

Sachlich, freundlich, Du-Form. Keine KI-Floskeln („Magie“, „Ich bin Ihr KI-Assistent“),
keine Emojis in der Oberfläche.
