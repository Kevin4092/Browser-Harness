---
description: Fristen aus Verträgen suchen und als Kalenderdatei speichern
argument-hint: <Verträge oder Ordner>
allowed-tools: Read, Glob, Grep, List
---
Suche die Fristen in: $ARGUMENTS

Gehe so vor:
1. Lies die Dokumente vollständig. Achte auf Laufzeit, Verlängerung, Kündigungsfrist, Zahlungsziele und Fristen für Widerspruch oder Gewährleistung.
2. Zeige eine Tabelle mit Datei, Frist, Fundstelle und Datum. Trenne, was wörtlich im Vertrag steht und was sich daraus ergibt. Fehlt eine Angabe, sag das.
3. Frage, welche Fristen in den Kalender sollen und wie lange vorher erinnert werden soll.
4. Erstelle erst danach die Datei mit `Calendar`. Rechne Fristen mit `offset` aus, nicht im Kopf, und schreibe die Fundstelle in `description`.
5. Bitte den Nutzer, die berechneten Daten zu prüfen.
