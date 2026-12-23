---
name: rechnungen-auswerten
description: Rechnungen (PDF, Scan, Bild) im Ordner auslesen und als Excel-Übersicht mit Rechnungsnummer, Datum, Lieferant und Beträgen zusammenstellen.
---

# Rechnungen auswerten

Nutze diesen Skill, wenn der Nutzer aus mehreren Rechnungen eine Übersicht haben möchte.

## Vorgehen

1. Lege mit `Todo` eine kurze Aufgabenliste an.
2. Finde die Rechnungen mit `List`; es können PDF, Bilder, XML, Text- oder Word-Dateien sein. Frage bei mehr als 50 Dateien kurz nach, ob wirklich alle gemeint sind.
3. Lies jede Datei mit `Read`. Hat ein PDF keinen Text, ist es ein Scan: Das Werkzeug nutzt dann die Texterkennung (OCR).
4. Ziehe pro Rechnung folgende Felder heraus. Fehlt etwas, trage `?` ein und erfinde nichts:
   - Rechnungsnummer
   - Rechnungsdatum
   - Lieferant
   - Nettobetrag, Umsatzsteuer, Bruttobetrag; weicht der Bruttobetrag auf der Rechnung von Netto + USt ab, gehört das in den Hinweis
   - Dateiname (damit man die Quelle wiederfindet)
5. Erstelle `Rechnungsuebersicht.xlsx` mit `CreateDocument` (ein Blatt, eine Zeile je Rechnung). Spalten: Rechnungsnummer (Text), Datum (als `"2026-01-31"`), Lieferant, Netto, USt, Brutto (Formel aus Netto + USt), Währung, Datei; Hinweis nur, wenn es etwas zu vermerken gibt. Nennt der Nutzer andere Spalten, gelten seine. Zahlenformate, Farben und Spaltenbreiten setzt das Werkzeug.
6. Die letzte Zeile ist die Summenzeile mit `=SUM(...)`, keine festen Werte.
7. Nenne dem Nutzer am Ende: Anzahl der gelesenen Rechnungen, Anzahl unsicherer Felder und die Summe.

## Regeln

- Originaldateien nie verändern oder verschieben.
- Bei doppelten Rechnungsnummern beide Zeilen behalten und die Zeile in einer Spalte `Hinweis` markieren.
- Beträge in Fremdwährung nicht umrechnen, sondern Währung in eine eigene Spalte schreiben.
