# Browser Harness: Gestaltung

Web-App und Office-Add-in folgen **Kreide**, einem Designschema, das in einem eigenen Projekt
gepflegt wird. Alles, was man hier davon braucht, liegt in `packages/kreide`. Diese Datei beschreibt
die wichtigsten Regeln, wie Kreide eingebaut ist und was für dieses Werkzeug dazukommt.

## Grundregeln

- Nur Graustufen. Die einzige Farbe ist Warnrot (`--danger`) für Löschen, Fehler und „läuft“.
- Eine Schrift: Hanken Grotesk. Keine Serifen.
- Flächen statt Rahmen und Schatten, wenig gerundete Buttons, je Ansicht höchstens ein gefüllter Button.
- Wenig Text: nur erklären, was man sonst nicht versteht.

## Einbau

- `packages/kreide/css/fonts.css` und `tokens.css` sind eine Kopie aus dem Designschema,
  dazu die Schrift Hanken Grotesk in `packages/kreide/fonts/`. Änderungen an den Tokens bitte erst
  in einem Issue besprechen, weil sie auch im Designschema nachgezogen werden müssen.
- Beide Apps binden diese zwei Dateien zuerst ein (`apps/web/src/main.tsx`,
  `apps/office-addin/src/main.tsx`), danach ihr eigenes CSS.
- Die fertigen Bausteine des Designschemas (`kreide.css`) werden **nicht** eingebunden, weil sich Klassennamen
  überschneiden (`.dialog`, `.menu`, `.tab`, `.toast` …). Die App hat eigene Bausteine mit denselben
  Höhen, Rundungen, Schleiern und Stärken.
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
- **Seitenleiste**: oben die Projektauswahl, darunter die Ziele, dann „Sitzungen“ oder „Dateien“ mit eigenem Rollbereich,
  unten eine Zeile aus Wörtern. Ein Klick genügt überall; der zweite Klick eines Doppelklicks tut nichts.
- **Verwaltung**: Kennzahlen frei ohne Kachel, im Verlauf ist nur der jüngste Tag gefüllt.

## Ton

Sachlich, freundlich, Du-Form. Keine KI-Floskeln („Magie“, „Ich bin Ihr KI-Assistent“),
keine Emojis in der Oberfläche.
