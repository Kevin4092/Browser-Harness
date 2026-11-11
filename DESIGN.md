# Browser Harness — Gestaltung

Verbindlich für Web-App und Office-Add-in. Ziel: ein Werkzeug, das sich wie ein gutes
Büroprogramm anfühlt — ruhig, klar, mit Charakter — und **nicht** wie ein typisches KI-Produkt.

## Vorbilder und was wir übernehmen

- **Things 3** (Aufgaben-App): Typografie trägt die Hierarchie, viel Luft, keine Rahmen,
  Abschnitte durch Abstand und Schriftgröße statt durch Kästen. Erledigtes wird leiser.
- **Papier und Tinte** (Schreibtisch statt Raumschiff): warmes, helles Papierweiß als Fläche,
  fast schwarze „Tinte“ als Text, *eine* kräftige Akzentfarbe wie ein Füller — Königsblau.
- **Microsoft Word „Änderungen nachverfolgen“**: Einfügungen und Löschungen sind Büroleuten
  vertraut — genau diese Sprache nutzen wir für Diffs (unterstrichen grün / durchgestrichen rot,
  farbig hinterlegt), nicht die Entwickler-Diffs mit `+`/`-` in Monospace.

## Schrift

Selbst gehostet über `@fontsource-variable/*` (kein CDN, CSP `font-src 'self'`).

| Rolle | Schrift | Einsatz |
|---|---|---|
| Überschriften | **Bricolage Grotesque** (Variable, 600–750) | Seitentitel, Begrüßung, Abschnittstitel, große Zahlen |
| Text | **Atkinson Hyperlegible Next** (Variable, 400/600) | Alles andere: Chat, Menüs, Buttons, Tabellen |
| Code | JetBrains Mono | **Nur** in Code-Blöcken (Python/Shell). Niemals für Zahlen, Labels, Pfade im Fließtext |

Größen (rem bei 16 px): Begrüßung 2.6 · Seitentitel 1.75 · Abschnitt 1.2 (600) · Text 1.0 ·
klein 0.875. **Keine** Versal-Überschriften mit Sperrung. Abschnittsüberschriften normal
geschrieben, fett, etwas größer.

## Farben

```css
:root {
  --papier: #F6F4EF;        /* Grundfläche */
  --papier-2: #ECE8E0;      /* Seitenleiste, abgesetzte Flächen */
  --papier-3: #E2DDD2;      /* Hover, gewählte Zeile */
  --blatt: #FFFFFF;         /* Eingabefeld, Vorschau, Dialoge */
  --tinte: #1B1A17;         /* Text */
  --tinte-2: #55524A;       /* Nebentext */
  --tinte-3: #8A867C;       /* Hinweise, Platzhalter */
  --koenigsblau: #2A3FD6;   /* Akzent: Hauptbutton, Fokus, Rückfrage, Links */
  --koenigsblau-dunkel: #1D2CA3;
  --koenigsblau-hell: #E3E7FF;
  --einfuegen: #1F7A47;  --einfuegen-bg: #DDF2E3;
  --loeschen: #B42318;   --loeschen-bg: #FBE3E0;
  --warnung: #9A5B00;    --warnung-bg: #FFF1D6;   /* nur für echte Warnungen, nicht als Deko */
  --radius: 10px;
  --schatten: 0 1px 2px rgb(27 26 23 / .06), 0 8px 24px rgb(27 26 23 / .08);
}
[data-theme="dark"] {
  --papier: #1A1917; --papier-2: #222120; --papier-3: #2D2B29; --blatt: #262523;
  --tinte: #F1EEE7; --tinte-2: #BDB8AD; --tinte-3: #8A867C;
  --koenigsblau: #7D8CFF; --koenigsblau-dunkel: #A5B0FF; --koenigsblau-hell: #2A2F5C;
  --einfuegen: #6FD39A; --einfuegen-bg: #1E3A2A; --loeschen: #FF8A80; --loeschen-bg: #4A2320;
  --warnung: #F4B860; --warnung-bg: #3D2F14;
}
```

Königsblau, weil es die Farbe der Tinte ist — das Werkzeug arbeitet mit Dokumenten.
Hell ist Standard; Dunkel nur auf Wunsch (Einstellung, sonst `prefers-color-scheme`).

## Hauptansicht

```
┌──────────────┬─────────────────────────────────────────┬───────────────┐
│ Seitenleiste │  Gespräch (max. 760 px, zentriert)       │ Seitenbereich │
│ 280 px       │                                          │ 360 px,       │
│ --papier-2   │  Nutzer: rechtsbündig, --papier-3 Fläche │ einklappbar   │
│              │  Assistent: linksbündig, ohne Fläche     │               │
│ Ordner       │  Werkzeugzeilen (siehe unten)            │ Aufgaben      │
│  Dateibaum   │                                          │ Vorschau      │
│ Sitzungen    │                                          │ Wissen        │
│ Wissen       │  ┌ Eingabe (Blatt, Schatten) ─────────┐  │               │
│ Einstellungen│  │ @Datei  /Befehl  Bild einfügen      │  │               │
│              │  └ Modus · Kontextfüllung ────────────┘  │               │
└──────────────┴─────────────────────────────────────────┴───────────────┘
```

- **Keine Rahmenlinien.** Flächen trennen sich durch Tonwert (`--papier` / `--papier-2` / `--blatt`)
  und Abstand. Schatten nur für schwebende Dinge (Eingabe, Dialoge, Menüs).
- **Werkzeugaufrufe** sind *eine Zeile*: Phosphor-Icon (bold, 18 px, `--tinte-2`), Verb in
  Klartext und das Objekt fett: „Liest **Angebot_2026.xlsx**“, „Sucht nach **Kündigungsfrist**
  in 34 Dateien“, „Ändert **bericht.md**“. Rechts leise die Dauer. Klick klappt Details auf
  (Ergebnis, Diff, Code-Ausgabe). Mehrere Lesezugriffe hintereinander werden zu einer Zeile
  gebündelt („Hat 6 Dateien gelesen“). Laufendes Werkzeug: Icon pulsiert in Königsblau.
- **Änderungen** im Stil „Änderungen nachverfolgen“: eingefügter Text `--einfuegen` auf
  `--einfuegen-bg` mit Unterstreichung, gelöschter Text `--loeschen` auf `--loeschen-bg`
  durchgestrichen; Wortgenau für Fließtext, zeilenweise für lange Dateien. Unveränderte
  Bereiche eingeklappt („… 40 unveränderte Zeilen“).
- **Rückfrage (das wichtigste Element)**: ersetzt die Eingabe, solange sie offen ist.
  Fläche `--koenigsblau-hell`, links ein 4 px breiter Balken in Königsblau ist *nicht* erlaubt —
  stattdessen ist die Überschrift groß und in Königsblau: „Darf ich **Angebot.xlsx** ändern?“.
  Darunter die Vorschau (Diff / Code / Liste der Dateien), darunter drei Knöpfe:
  **Erlauben** (gefüllt Königsblau, Enter), **Für diese Sitzung erlauben**, **Ablehnen …**
  (öffnet ein Feld „Was soll ich stattdessen tun?“). Löschen: Überschrift in `--loeschen`.
- **Startseite ohne Ordner**: großer Satz in Bricolage „Woran arbeiten wir heute?“, darunter
  ein großer königsblauer Knopf „Ordner freigeben“, daneben leiser „Ohne Ordner chatten“.
  Darunter zuletzt genutzte Ordner (Icon + Name + „vor 2 Tagen“) und 6 Beispielaufgaben als
  Kacheln *ohne Rahmen* (Fläche `--papier-2`, Icon groß in Königsblau, Satz darunter).
- **Aufgabenliste** (Things-Stil): runde Kästchen, erledigte Punkte grau und durchgestrichen,
  der aktive Punkt fett mit seiner Verlaufsform („Lese Rechnungen aus …“).

## Icons

**Phosphor Icons** (`@phosphor-icons/react`), Gewicht `bold` für Bedienelemente, `duotone`
für große Kacheln/Leerzustände. Keine Emojis, keine eigenen Glanz-Icons.

## Verbote

1. Keine Rahmenlinien um Panels/Karten, keine halbtransparenten dunklen Kästen.
2. Keine Versal-Überschriften mit Sperrung, keine Monospace-Schrift außerhalb von Code.
3. Keine Verläufe, kein Glühen, keine Glas-Effekte.
4. Keine weitere Akzentfarbe neben Königsblau (Grün/Rot nur für Einfügen/Löschen, Gelb nur für Warnungen).
5. Keine KI-Floskeln in der Oberfläche („✨ Magie“, „Ich bin Ihr KI-Assistent“). Ton: sachlich, freundlich, Du-Form.

Kontrast: Text mindestens WCAG AA (4.5:1), Bedienelemente erkennbar mit Fokusring in Königsblau.
