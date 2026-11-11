---
name: rechnungen-auswerten
description: Rechnungen (PDF, Scan, Bild) im Ordner auslesen und als Excel-Übersicht mit Rechnungsnummer, Datum, Lieferant und Beträgen zusammenstellen.
---

# Rechnungen auswerten

Nutze diesen Skill, wenn der Nutzer aus mehreren Rechnungen eine Übersicht haben möchte.

## Vorgehen

1. Lege mit `Todo` eine kurze Aufgabenliste an.
2. Finde die Rechnungen mit `Glob` (`**/*.pdf`, `**/*.jpg`, `**/*.png`). Frage bei mehr als 50 Dateien kurz nach, ob wirklich alle gemeint sind.
3. Lies jede Datei mit `Read`. Hat ein PDF keinen Text, ist es ein Scan: Das Werkzeug nutzt dann die Texterkennung (OCR).
4. Ziehe pro Rechnung folgende Felder heraus. Fehlt etwas, trage `?` ein und erfinde nichts:
   - Rechnungsnummer
   - Rechnungsdatum (Format `TT.MM.JJJJ`)
   - Lieferant
   - Nettobetrag, Umsatzsteuer, Bruttobetrag (Zahlen mit Komma als Dezimaltrenner)
   - Dateiname (damit man die Quelle wiederfindet)
5. Schreibe die Tabelle mit `Python` (pandas, openpyxl) in `Rechnungsuebersicht.xlsx`. Die Vorlage `vorlage-spalten.md` beschreibt Spaltennamen und Formate.
6. Füge unten eine Summenzeile mit Formeln hinzu, keine festen Werte.
7. Nenne dem Nutzer am Ende: Anzahl der gelesenen Rechnungen, Anzahl unsicherer Felder und die Summe.

## Regeln

- Originaldateien nie verändern oder verschieben.
- Bei doppelten Rechnungsnummern beide Zeilen behalten und die Zeile in einer Spalte `Hinweis` markieren.
- Beträge in Fremdwährung nicht umrechnen, sondern Währung in eine eigene Spalte schreiben.
