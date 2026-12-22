---
description: Aus einer Vorlage und einer Tabelle Serienbriefe erstellen
argument-hint: <Vorlage und Tabelle>
allowed-tools: Read, Glob, List
---
Erstelle Serienbriefe: $ARGUMENTS

Gehe so vor:
1. Lies Vorlage und Tabelle. Sind sie nicht eindeutig genannt, suche im Ordner und frage mit `Ask` nach.
2. Prüfe, ob jeder Platzhalter eine Spalte hat. Fehlt eine, schlage eine Zuordnung vor und frage nach. Erfinde keine Werte.
3. Erstelle mit `MailMerge` und `rows: "1"` eine Probe, lies sie und nenne Auffälligkeiten (leere Felder, falsche Anrede).
4. Frage, ob die Probe passt. Erstelle erst danach die übrigen Briefe mit einem sprechenden Dateinamen.
5. Nenne am Ende Anzahl, Zielordner und Datensätze mit leeren Feldern.
