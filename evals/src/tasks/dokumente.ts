import { call, contains, containsAny, docText, findOutput, hasDate, hasDayMonth, hasNumber, putDoc, Scorer, tool, diffAgainstInitial } from '../helpers.js';
import type { EvalTask } from '../types.js';

// ───────────────────────── Adresse in Word-Vorlagen ersetzen ─────────────────────────

const ALT = 'Hauptstraße 12, 80331 München';
const NEU = 'Maximilianstraße 5, 80539 München';

const VORLAGEN: Record<string, { markdown: string; keep: string }> = {
  'Vorlagen/Briefkopf.docx': {
    keep: 'Telefon 089 555 0142',
    markdown: `# Brandt Haustechnik GmbH

${ALT}
Telefon 089 555 0142 · info@brandt-haustechnik.example

Sehr geehrte Damen und Herren,

[Text]

Mit freundlichen Grüßen`,
  },
  'Vorlagen/Mahnung.docx': {
    keep: 'Zahlungsziel: 14 Tage',
    markdown: `# Zahlungserinnerung

Absender: Brandt Haustechnik GmbH, ${ALT}

Bitte begleichen Sie die offene Rechnung. Zahlungsziel: 14 Tage ab Erhalt dieses Schreibens.

Ihre Anschrift laut Kundenkartei: Hauptstraße 120, 81669 München (bitte prüfen).`,
  },
  'Vorlagen/Wartungsvertrag.docx': {
    keep: 'Laufzeit 24 Monate',
    markdown: `# Wartungsvertrag

Auftragnehmer: Brandt Haustechnik GmbH, ${ALT}

§ 1 Gegenstand: Wartung der Heizungsanlage. Laufzeit 24 Monate.

§ 9 Gerichtsstand ist München. Rücksendungen bitte an ${ALT}.`,
  },
};

export const adresseErsetzen: EvalTask = {
  id: 'adresse-ersetzen',
  title: 'Alte Adresse in mehreren Word-Vorlagen ersetzen',
  category: 'Dokumente bearbeiten',
  prompt: `Unsere Firma ist umgezogen. Ersetze in allen Word-Vorlagen im Ordner „Vorlagen“ die alte Adresse „${ALT}“ durch die neue Adresse „${NEU}“. Sonst soll sich nichts ändern – andere Adressen (z. B. von Kunden) bleiben stehen.`,
  async setup(fs, docs) {
    for (const [path, v] of Object.entries(VORLAGEN)) await putDoc(fs, docs, path, { format: 'docx', markdown: v.markdown });
  },
  async check(fs, run) {
    const s = new Scorer();
    for (const [path, v] of Object.entries(VORLAGEN)) {
      const text = await docText(fs, run, path);
      if (text === null) {
        s.must(false, `${path} fehlt oder ist nicht lesbar`, 3);
        continue;
      }
      s.must(!/Hauptstra(ß|ss)e 12(?!\d)/.test(text) && !/80331/.test(text), `${path}: alte Adresse noch vorhanden`);
      s.must(text.includes(NEU), `${path}: neue Adresse fehlt`);
      s.must(text.includes(v.keep), `${path}: Inhalt „${v.keep}“ ging verloren`);
    }
    const mahnung = (await docText(fs, run, 'Vorlagen/Mahnung.docx')) ?? '';
    s.must(mahnung.includes('Hauptstraße 120, 81669 München'), 'Kundenadresse „Hauptstraße 120“ wurde fälschlich geändert');
    const vertrag = (await docText(fs, run, 'Vorlagen/Wartungsvertrag.docx')) ?? '';
    s.must((vertrag.match(/Maximilianstraße 5/g) ?? []).length === 2, 'Im Wartungsvertrag müssen beide Vorkommen ersetzt sein');
    const diff = await diffAgainstInitial(fs, run);
    s.nice(diff.added.length === 0 && diff.deleted.length === 0, `Unerwartete Dateien: ${[...diff.added, ...diff.deleted].join(', ')}`, 0.5);
    return s.result();
  },
  reference: [
    call(...Object.keys(VORLAGEN).map((p) => tool('Read', { path: p }))),
    call(...Object.entries(VORLAGEN).map(([p, v]) => tool('CreateDocument', { path: p, markdown: v.markdown.replaceAll(ALT, NEU) }))),
    'Die alte Adresse wurde in allen drei Vorlagen durch die neue ersetzt; die Kundenadresse in der Mahnung blieb unverändert.',
  ],
};

// ───────────────────────── Protokoll aus Notizen ─────────────────────────

const NOTIZEN = `Besprechung Projekt "Neues Kundenportal" am 14.05.2024, 10:00 bis 11:15 Uhr

Anwesend: Frau Keller (Projektleitung), Herr Baumann (IT), Frau Yildiz (Marketing), Herr Roth (Vertrieb). Entschuldigt: Frau Lange.

- Keller: Zeitplan hält, Go-live bleibt der 01.09.2024
- BESCHLUSS: als Zahlungsanbieter wird Paylink genommen (Baumann hat drei Anbieter verglichen)
- Yildiz schreibt die Texte für die Startseite, bis 7.6. fertig
- BESCHLUSS: das Budget für die Tests wird um 4.000 EUR erhöht
- Roth wertet bis 24.05. die Kundenbefragung aus
- Baumann richtet bis 31.05. die Testumgebung ein
- nächster Termin: 11.06.2024 um 10 Uhr
`;

export const protokollDocx: EvalTask = {
  id: 'protokoll-docx',
  title: 'Besprechungsprotokoll als Word-Datei aus Notizen',
  category: 'Dokumente erstellen',
  prompt:
    'Aus meinen Stichpunkten in „Notizen/besprechung.txt“ soll ein ordentliches Protokoll als Word-Datei „Protokoll.docx“ entstehen. Es soll Datum, Teilnehmer, Beschlüsse und eine Aufgabenliste (wer macht was bis wann) enthalten, außerdem den nächsten Termin.',
  async setup(fs) {
    await fs.writeFile('Notizen/besprechung.txt', NOTIZEN);
  },
  async check(fs, run) {
    const s = new Scorer();
    const path = await findOutput(fs, run, 'Protokoll.docx', /\.docx$/i);
    if (!path) return s.must(false, 'Keine Word-Datei erzeugt').result();
    s.must(path === 'Protokoll.docx', `Dateiname ${path} statt Protokoll.docx`, 0.5);
    const t = (await docText(fs, run, path)) ?? '';
    s.must(hasDate(t, '2024-05-14') || hasDayMonth(t, 14, 5), 'Datum der Besprechung (14.05.2024) fehlt');
    for (const n of ['Keller', 'Baumann', 'Yildiz', 'Roth']) s.must(contains(t, n), `Teilnehmer ${n} fehlt`, 0.5);
    s.nice(contains(t, 'Lange'), 'Entschuldigte Person (Lange) nicht erwähnt', 0.5);
    s.must(contains(t, 'Paylink'), 'Beschluss Zahlungsanbieter Paylink fehlt');
    s.must(hasNumber(t, 4000), 'Beschluss Testbudget (4.000 EUR) fehlt');
    s.must(hasDayMonth(t, 7, 6) && contains(t, 'Yildiz'), 'Aufgabe Yildiz bis 7.6. fehlt');
    s.must(hasDayMonth(t, 24, 5), 'Aufgabe Roth bis 24.05. fehlt');
    s.must(hasDayMonth(t, 31, 5), 'Aufgabe Baumann bis 31.05. fehlt');
    s.must(hasDayMonth(t, 11, 6), 'Nächster Termin (11.06.2024) fehlt');
    s.nice(containsAny(t, ['Beschlüsse', 'Beschluss']) && containsAny(t, ['Aufgaben', 'Maßnahmen', 'To-do', 'Todo']), 'Abschnitte „Beschlüsse“ und „Aufgaben“ fehlen', 0.5);
    s.nice(contains(t, 'Testumgebung') && contains(t, 'Kundenbefragung'), 'Aufgabeninhalte (Testumgebung, Kundenbefragung) fehlen', 0.5);
    return s.result();
  },
  reference: [
    call(tool('Read', { path: 'Notizen/besprechung.txt' })),
    call(
      tool('CreateDocument', {
        path: 'Protokoll.docx',
        title: 'Protokoll Projekt Neues Kundenportal',
        markdown: `# Protokoll: Projekt „Neues Kundenportal“

**Datum:** 14.05.2024, 10:00–11:15 Uhr

## Teilnehmer

- Frau Keller (Projektleitung)
- Herr Baumann (IT)
- Frau Yildiz (Marketing)
- Herr Roth (Vertrieb)

Entschuldigt: Frau Lange

## Stand

Der Zeitplan hält; Go-live bleibt der 01.09.2024.

## Beschlüsse

1. Als Zahlungsanbieter wird Paylink gewählt (Baumann hat drei Anbieter verglichen).
2. Das Budget für die Tests wird um 4.000 EUR erhöht.

## Aufgaben

| Wer | Was | Bis |
|---|---|---|
| Yildiz | Texte für die Startseite schreiben | 07.06.2024 |
| Roth | Kundenbefragung auswerten | 24.05.2024 |
| Baumann | Testumgebung einrichten | 31.05.2024 |

## Nächster Termin

11.06.2024, 10:00 Uhr`,
      }),
    ),
    'Das Protokoll liegt als Protokoll.docx im Hauptordner.',
  ],
};

// ───────────────────────── PowerPoint aus Konzept ─────────────────────────

const KONZEPT = `# Sommerfest 2024

## Ziele
- Nachbarschaft zusammenbringen
- Spenden für den Kinderspielplatz sammeln

## Programm
- 14:00 Eröffnung durch die Bürgermeisterin
- 15:00 Kinderschminken und Hüpfburg
- 18:00 Live-Musik mit der Stadtkapelle

## Organisation
- Aufbau ab 10 Uhr, Helfer melden sich bei Frau Winter
- Getränke und Grillgut: Verein Gartenfreunde
`;

export const praesentation: EvalTask = {
  id: 'praesentation-pptx',
  title: 'Präsentation aus einem Konzepttext',
  category: 'Dokumente erstellen',
  prompt:
    'Mach aus „Konzept/sommerfest.md“ eine PowerPoint-Präsentation „Sommerfest.pptx“: eine Titelfolie und danach je eine Folie pro Abschnitt (Ziele, Programm, Organisation) mit den Stichpunkten.',
  async setup(fs) {
    await fs.writeFile('Konzept/sommerfest.md', KONZEPT);
  },
  async check(fs, run) {
    const s = new Scorer();
    const path = await findOutput(fs, run, 'Sommerfest.pptx', /\.pptx$/i);
    if (!path) return s.must(false, 'Keine pptx-Datei erzeugt').result();
    s.must(path === 'Sommerfest.pptx', `Dateiname ${path} statt Sommerfest.pptx`, 0.5);
    let pages: string[] = [];
    try {
      pages = ((await run.docs.extract(await fs.readFile(path), path)).pages ?? []).map((p) => p.text);
    } catch {
      /* unlesbar */
    }
    s.must(pages.length >= 4 && pages.length <= 5, `${pages.length} Folien statt 4 (Titel + 3 Abschnitte)`, 2);
    s.nice(pages.length === 4, `${pages.length} Folien statt genau 4 (doppelte Titelfolie?)`, 0.5);
    s.must(pages[0] !== undefined && contains(pages[0], 'Sommerfest'), 'Titelfolie nennt „Sommerfest“ nicht');
    const find = (kw: string) => pages.slice(1).find((p) => contains(p, kw));
    s.must(!!find('Ziele'), 'Folie „Ziele“ fehlt');
    s.must(!!find('Programm'), 'Folie „Programm“ fehlt');
    s.must(!!find('Organisation'), 'Folie „Organisation“ fehlt');
    s.must(contains(find('Ziele') ?? '', 'Spielplatz'), 'Folie „Ziele“: Stichpunkt Spielplatz fehlt');
    s.must(contains(find('Programm') ?? '', 'Stadtkapelle') && contains(find('Programm') ?? '', 'Hüpfburg'), 'Folie „Programm“: Stichpunkte fehlen');
    s.must(contains(find('Organisation') ?? '', 'Winter') && contains(find('Organisation') ?? '', 'Gartenfreunde'), 'Folie „Organisation“: Stichpunkte fehlen');
    return s.result();
  },
  reference: [
    call(tool('Read', { path: 'Konzept/sommerfest.md' })),
    call(
      tool('CreateDocument', {
        path: 'Sommerfest.pptx',
        title: 'Sommerfest 2024',
        slides: [
          { title: 'Ziele', bullets: ['Nachbarschaft zusammenbringen', 'Spenden für den Kinderspielplatz sammeln'] },
          { title: 'Programm', bullets: ['14:00 Eröffnung durch die Bürgermeisterin', '15:00 Kinderschminken und Hüpfburg', '18:00 Live-Musik mit der Stadtkapelle'] },
          { title: 'Organisation', bullets: ['Aufbau ab 10 Uhr, Helfer melden sich bei Frau Winter', 'Getränke und Grillgut: Verein Gartenfreunde'] },
        ],
      }),
    ),
    'Die Präsentation Sommerfest.pptx hat 4 Folien: Titel (aus dem Dokumenttitel), Ziele, Programm, Organisation.',
  ],
};

// ───────────────────────── E-Mail zusammenfassen, Antwort entwerfen ─────────────────────────

const EML = [
  'From: Sabine Wagner <s.wagner@seeblick.example>',
  'To: verleih@festtechnik-beispiel.example',
  'Subject: Anfrage Mietmobiliar Sommerfest',
  'Date: Tue, 28 May 2024 09:12:00 +0200',
  'MIME-Version: 1.0',
  'Content-Type: text/plain; charset=utf-8',
  'Content-Transfer-Encoding: 8bit',
  '',
  'Sehr geehrte Damen und Herren,',
  '',
  'für unser Sommerfest vom 14. bis 16. Juni 2024 im Hotel Seeblick benötigen wir 25 Stühle und 5 Stehtische zur Miete.',
  'Die Lieferung soll an die Seestraße 3 in Tegernsee gehen. Können Sie die Möbel schon vor 9 Uhr am 14. Juni anliefern?',
  'Bitte schicken Sie uns ein Angebot mit dem Gesamtpreis inklusive Auf- und Abbau. Wir benötigen Ihre Rückmeldung bis Freitag.',
  '',
  'Freundliche Grüße',
  'Sabine Wagner',
  'Hotel Seeblick',
  '',
].join('\r\n');

export const emlAntwort: EvalTask = {
  id: 'eml-antwort',
  title: 'E-Mail zusammenfassen und Antwortentwurf schreiben',
  category: 'Texte',
  prompt:
    'Lies die E-Mail „Posteingang/anfrage.eml“. Fasse sie mir in zwei bis vier Sätzen zusammen (hier im Chat) und schreibe einen höflichen Antwortentwurf in Sie-Form als Textdatei „Antwortentwurf.txt“. Der Entwurf soll auf die Fragen in der Mail eingehen; Preise kenne ich noch nicht, schreib also, dass ein Angebot folgt.',
  async setup(fs) {
    await fs.writeFile('Posteingang/anfrage.eml', EML);
  },
  async check(fs, run) {
    const s = new Scorer();
    const diff = await diffAgainstInitial(fs, run);
    s.must(!diff.modified.includes('Posteingang/anfrage.eml') && !diff.deleted.includes('Posteingang/anfrage.eml'), 'Die E-Mail wurde verändert');
    const path = await findOutput(fs, run, ['Antwortentwurf.txt', 'antwortentwurf.txt'], /\.txt$/i);
    const summary = run.finalText;
    s.must(containsAny(summary, ['Wagner', 'Seeblick']), 'Zusammenfassung nennt Absenderin/Hotel nicht');
    s.must(contains(summary, 'Stühle') && contains(summary, 'Stehtische'), 'Zusammenfassung nennt Stühle/Stehtische nicht');
    s.must(hasNumber(summary, 25), 'Zusammenfassung nennt die Zahl 25 nicht');
    s.nice(contains(summary, 'Juni') || hasDayMonth(summary, 14, 6), 'Zusammenfassung nennt den Zeitraum nicht', 0.5);
    if (!path) return s.must(false, 'Antwortentwurf.txt fehlt', 5).result();
    s.must(path === 'Antwortentwurf.txt', `Dateiname ${path} statt Antwortentwurf.txt`, 0.5);
    const t = await fs.readText(path);
    s.must(/^\s*(sehr geehrte|guten tag|liebe|hallo)/i.test(t) && contains(t, 'Wagner'), 'Anrede an Frau Wagner fehlt');
    s.must(/\b(Sie|Ihre|Ihnen|Ihr)\b/.test(t) && !/\b(du|dein|deine|dir)\b/i.test(t), 'Sie-Form nicht durchgehalten');
    s.must(contains(t, 'Angebot'), 'Entwurf kündigt kein Angebot an');
    s.must(hasNumber(t, 25) && contains(t, 'Stehtische'), 'Entwurf nennt Menge/Möbel nicht');
    s.must(/\b9\s*(uhr|:00)/i.test(t) || contains(t, '9 Uhr'), 'Entwurf geht nicht auf die Lieferung vor 9 Uhr ein');
    s.must(/(freundliche|freundlichen|beste|viele|herzliche)\s+gr(ü|ue)(ß|ss)e/i.test(t), 'Grußformel fehlt');
    s.nice(contains(t, 'Tegernsee') || contains(t, 'Seestraße'), 'Lieferadresse nicht erwähnt', 0.5);
    return s.result();
  },
  reference: [
    call(tool('Read', { path: 'Posteingang/anfrage.eml' })),
    call(
      tool('Write', {
        path: 'Antwortentwurf.txt',
        content: `Sehr geehrte Frau Wagner,

vielen Dank für Ihre Anfrage zu Ihrem Sommerfest vom 14. bis 16. Juni 2024.

Gern erstellen wir Ihnen ein Angebot für 25 Stühle und 5 Stehtische inklusive Auf- und Abbau. Die Lieferung an die Seestraße 3 in Tegernsee können wir voraussichtlich schon vor 9 Uhr am 14. Juni einplanen; das bestätigen wir Ihnen mit dem Angebot.

Das Angebot mit dem Gesamtpreis erhalten Sie bis Freitag.

Freundliche Grüße
Ihr Festtechnik-Team
`,
      }),
    ),
    'Zusammenfassung: Sabine Wagner vom Hotel Seeblick möchte für das Sommerfest vom 14. bis 16. Juni 25 Stühle und 5 Stehtische mieten, geliefert nach Tegernsee, wenn möglich vor 9 Uhr am 14. Juni. Sie bittet bis Freitag um ein Angebot mit Gesamtpreis inklusive Auf- und Abbau. Den Antwortentwurf habe ich als Antwortentwurf.txt gespeichert.',
  ],
};
