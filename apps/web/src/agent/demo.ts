/**
 * Beispielordner für Vorführungen und Tests (`?demo=1` bzw. „Mit Beispielordner ausprobieren“).
 * Liegt nur im Arbeitsspeicher; Word/Excel-Dateien erzeugt der Dokumentdienst beim Einbinden.
 */
import type { CreateDocumentSpec, DocumentService } from '@bh/agent-core';
import { MemoryFs } from '@bh/fs';

export const DEMO_FOLDER_NAME = 'Beispielordner';

export const DEMO_TEXT_FILES: Record<string, string> = {
  'notiz.txt': `Notizen zum Kundentermin Müller GmbH

Termin: Dienstag, 14:00 Uhr
Ansprechpartner: Frau Weber (Einkauf)
Themen: Rahmenvertrag verlängern, neue Preisliste, Lieferzeiten

Offene Punkte:
- Angebot bis Freitag schicken
- Rabattstaffel prüfen
`,
  'ANWEISUNGEN.md': `# Hinweise für den Assistenten

Dieser Ordner enthält Unterlagen zur Kundenbetreuung.

- Angebote liegen unter \`Angebote/\`, Protokolle unter \`Protokolle/\`.
- Dateinamen nach dem Schema \`JJJJ-MM-TT_Titel\`.
- Preise immer netto mit zwei Nachkommastellen angeben.
`,
  'Protokolle/2026-11-04_Teamrunde.md': `# Teamrunde 4. November 2026

**Anwesend:** Anna, Ben, Carla, David

## Themen

1. Messeplanung Frühjahr: Standgröße 24 m², Budget wird bis Ende November festgelegt.
2. Neue Preisliste: gilt ab 1. Januar 2027, Erhöhung im Schnitt 3,5 %.
3. Urlaubsplanung: Bitte bis 20. November eintragen.

## Aufgaben

- Anna: Angebot Messebau einholen
- Ben: Preisliste an Vertrieb verteilen
- Carla: Urlaubsliste aktualisieren
`,
  'Protokolle/2026-10-21_Kundengespraech.md': `# Kundengespräch Müller GmbH, 21. Oktober 2026

Frau Weber wünscht eine Verlängerung des Rahmenvertrags um zwei Jahre.
Die Kündigungsfrist beträgt bisher drei Monate zum Quartalsende.
Sie bittet um eine Rabattstaffel ab 500 Stück.
`,
  'Angebote/Preisliste_2027.csv': `Artikel;Bezeichnung;Preis netto;Einheit
A-100;Schraube M6;0,12;Stück
A-200;Mutter M6;0,08;Stück
B-310;Winkel verzinkt;1,45;Stück
C-020;Montageschiene 2 m;12,90;Stück
`,
  'Angebote/Angebot_Mueller_Entwurf.md': `# Angebot für die Müller GmbH

Sehr geehrte Frau Weber,

vielen Dank für das freundliche Gespräch. Gerne bieten wir Ihnen folgende Konditionen an:

| Menge | Rabatt |
|---|---|
| ab 500 Stück | 3 % |
| ab 1.000 Stück | 5 % |

Die Lieferzeit beträgt zwei Wochen ab Auftragseingang.

Mit freundlichen Grüßen
Ihr Vertriebsteam
`,
  'Darstellung.md': `# Darstellung im Assistenten

Formel inline: $E = mc^2$ und als Block:

$$
\\sum_{k=1}^{n} k = \\frac{n(n+1)}{2}
$$

Ablauf als Diagramm:

\`\`\`mermaid
flowchart LR
  A[Rechnung eingegangen] --> B{Betrag > 1000 €?}
  B -- ja --> C[Freigabe Abteilungsleitung]
  B -- nein --> D[Direkt buchen]
\`\`\`

HTML-Vorschau:

\`\`\`html
<div style="font-family:sans-serif;padding:12px;border-radius:8px;background:#F2F1EE;color:#151513">
  <strong>Angebot Müller</strong><br>Summe: <span id="s">0</span> €
  <script>document.getElementById('s').textContent = (1240 + 980.5).toFixed(2);</script>
</div>
\`\`\`
`,
  'Rechnungen/2026-09_Rechnung_4711.txt': `Rechnung Nr. 4711
Datum: 30.09.2026
Kunde: Müller GmbH
Betrag netto: 1.240,00 EUR
USt. 19 %: 235,60 EUR
Gesamt: 1.475,60 EUR
`,
  'Rechnungen/2026-10_Rechnung_4752.txt': `Rechnung Nr. 4752
Datum: 31.10.2026
Kunde: Müller GmbH
Betrag netto: 980,50 EUR
USt. 19 %: 186,30 EUR
Gesamt: 1.166,80 EUR
`,
};

export const DEMO_DOCUMENTS: { path: string; spec: CreateDocumentSpec }[] = [
  {
    path: 'Angebote/Rahmenvertrag.docx',
    spec: {
      format: 'docx',
      title: 'Rahmenvertrag',
      markdown: `# Rahmenvertrag

## § 1 Gegenstand
Der Lieferant liefert Befestigungsmaterial nach der jeweils gültigen Preisliste.

## § 2 Laufzeit
Der Vertrag läuft bis zum 31. Dezember 2026. Er verlängert sich um ein Jahr, wenn er nicht mit einer Frist von drei Monaten zum Quartalsende gekündigt wird.

## § 3 Preise
Es gelten die Preise der aktuellen Preisliste zuzüglich Umsatzsteuer.`,
    },
  },
  {
    path: 'Rechnungen/Uebersicht_2026.xlsx',
    spec: {
      format: 'xlsx',
      sheets: [
        {
          name: 'Rechnungen',
          rows: [
            ['Nummer', 'Datum', 'Kunde', 'Netto', 'Brutto'],
            [4711, '30.09.2026', 'Müller GmbH', 1240, 1475.6],
            [4752, '31.10.2026', 'Müller GmbH', 980.5, 1166.8],
          ],
        },
      ],
    },
  },
  {
    path: 'Angebote/Vorstellung.pptx',
    spec: {
      format: 'pptx',
      slides: [
        { title: 'Angebot für Müller GmbH', bullets: ['Befestigungsmaterial aus einer Hand', 'Lieferung innerhalb von zwei Tagen', 'Feste Preise bis Ende 2026'] },
        { title: 'Nächste Schritte', bullets: ['Rahmenvertrag prüfen', 'Erste Bestellung im Oktober'], notes: 'Nach dem Ansprechpartner im Einkauf fragen.' },
      ],
    },
  },
];

/** Erzeugt den Beispielordner; Dokumente nur, wenn ein Dokumentdienst da ist. */
export async function createDemoFs(documents?: DocumentService): Promise<MemoryFs> {
  const fs = new MemoryFs(DEMO_FOLDER_NAME, DEMO_TEXT_FILES);
  if (documents) {
    for (const d of DEMO_DOCUMENTS) {
      try {
        fs.writeSync(d.path, await documents.create(d.spec));
      } catch {
        /* Dokument ist nur Beiwerk */
      }
    }
  }
  return fs;
}
