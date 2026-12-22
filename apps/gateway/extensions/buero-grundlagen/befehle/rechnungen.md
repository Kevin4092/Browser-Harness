---
description: E-Rechnungen prüfen und in eine Excel-Liste schreiben
argument-hint: <Dateien oder Ordner>
allowed-tools: Read, Glob, List, InvoiceRead
---
Prüfe die Rechnungen: $ARGUMENTS

Gehe so vor:
1. Suche die Rechnungen (.xml und .pdf). Ist der Ordner nicht genannt, nimm den Arbeitsordner.
2. Prüfe sie mit `InvoiceRead`. Rechnungen ohne Rechnungsdaten (gewöhnliche PDFs) liest du mit `Read`.
3. Nenne zuerst, was der Nutzer klären muss: falsche Summen, fehlende Angaben, Doppelungen, bald fällige Rechnungen.
4. Frage, ob du die Liste mit `InvoiceExport` als Excel-Datei speichern sollst.
