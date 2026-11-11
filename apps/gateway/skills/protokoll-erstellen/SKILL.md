---
name: protokoll-erstellen
description: Aus Notizen, Stichpunkten oder einem Transkript ein sauberes Besprechungsprotokoll mit Beschlüssen und Aufgabenliste als Word-Dokument erstellen.
---

# Protokoll erstellen

Nutze diesen Skill, wenn der Nutzer Notizen oder ein Transkript einer Besprechung hat und ein Protokoll braucht.

## Vorgehen

1. Lies die Notizen oder das Transkript (`Read`). Gibt es mehrere Dateien, frage nach, welche zur Besprechung gehören.
2. Klärt sich Titel, Datum, Ort oder Teilnehmerliste nicht aus dem Text, frage mit `Ask` nach. Erfinde keine Namen.
3. Gliedere nach `aufbau.md` in diesem Skill-Ordner.
4. Trenne **Beschlüsse** (was wurde entschieden) strikt von **Aufgaben** (wer macht was bis wann). Eine Aufgabe ohne Verantwortlichen oder Frist bekommt `offen`.
5. Erzeuge das Dokument mit `CreateDocument` (Format `docx`) im Ordner des Nutzers, Dateiname `Protokoll_JJJJ-MM-TT_Thema.docx`.
6. Fasse am Ende in zwei bis drei Sätzen zusammen und nenne die Zahl der Beschlüsse und offenen Aufgaben.

## Stil

- Sachlich, kurze Sätze, Vergangenheit für Berichtetes, Gegenwart für Beschlüsse.
- Keine Wertungen, keine wörtlichen Zitate, außer der Nutzer wünscht es.
- Namen so schreiben, wie sie in den Notizen stehen.
