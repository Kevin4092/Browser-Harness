---
name: excel-bericht
description: Eine bestehende Excel-Tabelle auswerten und einen Bericht mit Kennzahlen, Auffälligkeiten und Diagramm erstellen, ohne die Originaldatei zu verändern.
---

# Excel-Bericht

Nutze diesen Skill, wenn der Nutzer eine Tabelle (xlsx, csv) auswerten lassen möchte.

## Vorgehen

1. Lies die Datei zuerst nur im Überblick: Blätter, Spaltennamen, Zeilenanzahl (`Python` mit pandas, `df.head()` und `df.describe()`). Lies nicht die ganze Tabelle in den Chat.
2. Prüfe die Datenqualität: leere Zellen, doppelte Zeilen, Zahlen als Text, Ausreißer. Notiere, was du gefunden hast.
3. Frage mit `Ask` nach, was im Bericht wichtig ist, wenn die Aufgabe offen formuliert war (zum Beispiel Zeitraum, Gruppierung, Vergleichswert).
4. Berechne die gewünschten Kennzahlen mit pandas. Runde erst bei der Ausgabe.
5. Erstelle mit `CreateDocument` eine **neue** Datei `Bericht_<Originalname>.xlsx` mit
   - Blatt `Zusammenfassung` (Kennzahlen, drei bis fünf Kernaussagen als Text),
   - Blatt `Auswertung` (Tabellen),
   - einem Diagramm, das die wichtigste Aussage zeigt (`charts` am Blatt, Säulen, Balken oder Linie).
6. Die Originaldatei bleibt unverändert.
7. Nenne im Chat die drei wichtigsten Erkenntnisse und die gefundenen Datenprobleme.

## Regeln

- Formeln statt fester Werte, wo Nutzer später selbst weiterrechnen werden.
- Zahlen als Zahlen und Anteile als 0.21 übergeben; Formate, Farben und Spaltenbreiten setzt das Werkzeug.
- Keine Aussage ohne Beleg in den Daten. Fehlt die Grundlage, sag das offen.
