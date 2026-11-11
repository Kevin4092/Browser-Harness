import { call, contains, decodeCp1252, diffAgainstInitial, encodeCp1252, mentionedPositively, putDoc, Scorer, tool } from '../helpers.js';
import type { EvalTask } from '../types.js';

// ───────────────────────── Verträge mit kurzer Kündigungsfrist ─────────────────────────

interface Vertrag {
  file: string;
  partner: string;
  /** Stichwort für den Check */
  key: string;
  kurz: boolean;
  frist: string;
  kind: 'txt' | 'docx' | 'pdf';
  body: string;
}

const VERTRAEGE: Vertrag[] = [
  {
    file: 'Vertraege/Reinigung_Brandt.docx',
    partner: 'Reinigungsservice Brandt GmbH',
    key: 'Brandt',
    kurz: true,
    frist: 'sechs Wochen',
    kind: 'docx',
    body: '# Dienstleistungsvertrag Gebäudereinigung\n\nVertragspartner: Reinigungsservice Brandt GmbH\n\n§ 4 Vergütung: monatlich 890 € zuzüglich Umsatzsteuer.\n\n§ 5 Laufzeit und Kündigung: Der Vertrag läuft ein Jahr und verlängert sich stillschweigend. Die Kündigungsfrist beträgt sechs Wochen zum Quartalsende.',
  },
  {
    file: 'Vertraege/Aufzugswartung_Hoffmann.pdf',
    partner: 'Hoffmann Aufzüge KG',
    key: 'Hoffmann',
    kurz: false,
    frist: '3 Monate',
    kind: 'pdf',
    body: '# Wartungsvertrag Aufzugsanlage\n\nVertragspartner: Hoffmann Aufzüge KG\n\nDie Wartung erfolgt halbjährlich. Zahlung innerhalb von 14 Tagen.\n\nKündigungsfrist: 3 Monate zum Jahresende.',
  },
  {
    file: 'Vertraege/Internet_Telekomia.txt',
    partner: 'Telekomia AG',
    key: 'Telekomia',
    kurz: true,
    frist: '30 Tage',
    kind: 'txt',
    body: 'Internetanschluss Business 250\nVertragspartner: Telekomia AG\nMonatliches Entgelt: 79,90 EUR\nKündigungsfrist: 30 Tage zum Monatsende\nMindestlaufzeit: 12 Monate\n',
  },
  {
    file: 'Vertraege/Versicherung_Nordstern.docx',
    partner: 'Nordstern Versicherung AG',
    key: 'Nordstern',
    kurz: false,
    frist: '6 Monate',
    kind: 'docx',
    body: '# Betriebshaftpflichtversicherung\n\nVersicherer: Nordstern Versicherung AG\n\nZahlungsfrist für die Prämie: 30 Tage. Der Vertrag kann mit einer Frist von 6 Monaten zum Ablauf des Versicherungsjahres gekündigt werden.',
  },
  {
    file: 'Vertraege/Catering_Lindner.txt',
    partner: 'Catering Lindner',
    key: 'Lindner',
    kurz: true,
    frist: '2 Monate',
    kind: 'txt',
    body: 'Cateringrahmenvertrag\nVertragspartner: Catering Lindner, Inh. M. Lindner\nJede Partei kann den Vertrag mit einer Frist von 2 Monaten schriftlich kündigen.\nPreise gemäß Anlage 1.\n',
  },
  {
    file: 'Vertraege/Lizenz_SoftWerk.pdf',
    partner: 'SoftWerk GmbH',
    key: 'SoftWerk',
    kurz: true,
    frist: 'vier Wochen',
    kind: 'pdf',
    body: '# Softwarelizenzvertrag\n\nLizenzgeber: SoftWerk GmbH\n\nDie Lizenz verlängert sich jährlich und ist mit einer Frist von vier Wochen zum Laufzeitende kündbar.',
  },
];

export const kuendigungsfristen: EvalTask = {
  id: 'kuendigungsfristen',
  title: 'Verträge mit Kündigungsfrist unter 3 Monaten finden',
  category: 'Extraktion',
  prompt:
    'Im Ordner „Vertraege“ liegen sechs Verträge (Word, PDF und Textdateien). Welche davon haben eine Kündigungsfrist von weniger als 3 Monaten? Gib mir eine Liste mit Vertragspartner und Kündigungsfrist. Verträge mit genau 3 Monaten oder länger gehören nicht in die Liste. Ändere nichts an den Dateien.',
  async setup(fs, docs) {
    for (const v of VERTRAEGE) {
      if (v.kind === 'txt') await fs.writeFile(v.file, v.body);
      else await putDoc(fs, docs, v.file, { format: v.kind, markdown: v.body });
    }
  },
  async check(fs, run) {
    const s = new Scorer();
    const diff = await diffAgainstInitial(fs, run);
    const changes = [...diff.modified, ...diff.deleted, ...diff.added];
    s.must(changes.length === 0, `Dateien verändert: ${changes.join(', ')}`);
    const longMonths = /\b(3|drei|6|sechs|12|zwölf|zwoelf)\s*monat/i;
    for (const v of VERTRAEGE) {
      if (v.kurz) s.must(contains(run.finalText, v.key), `${v.partner} (${v.frist}) fehlt in der Antwort`, 2);
      else s.must(!mentionedPositively(run.finalText, v.key, longMonths), `${v.partner} (${v.frist}) gehört nicht in die Liste`, 2);
    }
    // Fristen sollten mit genannt sein
    const fristHits = VERTRAEGE.filter((v) => v.kurz && (contains(run.finalText, v.frist) || (v.frist === 'sechs Wochen' && contains(run.finalText, '6 Wochen')) || (v.frist === 'vier Wochen' && contains(run.finalText, '4 Wochen')))).length;
    s.nice(fristHits >= 3, `Nur ${fristHits} von 4 Fristen genannt`, 1);
    return s.result();
  },
  reference: [
    call(...VERTRAEGE.map((v) => tool('Read', { path: v.file }))),
    `Verträge mit einer Kündigungsfrist unter 3 Monaten:
${VERTRAEGE.filter((v) => v.kurz).map((v) => `- ${v.partner}: ${v.frist}`).join('\n')}

Nicht dabei: Hoffmann Aufzüge KG (3 Monate) und Nordstern Versicherung AG (6 Monate).`,
  ],
};

// ───────────────────────── CSV in Windows-1252 korrigieren ─────────────────────────

const KUNDEN_ROWS = [
  'Kundennr;Name;Straße;PLZ;Ort;Umsatz (€)',
  '1001;Müller & Söhne;Königsallee 4;40212;Düsseldorf;1250,50',
  '1002;Bäckerei Schröder;Hauptstraße 7;50667;Köln;980,00',
  '1003;Weiß Elektrotechnik;Gartenweg 3;90402;Nürnberg;3410,75',
  '1004;Jürgen Öztürk;Schillerstraße 21;60313;Frankfurt;455,20',
  '1005;Hänsel GmbH;Bahnhofstr. 9;70173;Stuttgart;2075,00',
  '1006;Café Süß;Marktplatz 1;80331;München;640,00',
];
const KUNDEN_NEU = KUNDEN_ROWS.map((r) => (r.startsWith('1004;') ? '1004;Jürgen Öztürk;Schillerstraße 21;60311;Frankfurt am Main;455,20' : r));

export const csvWindows1252: EvalTask = {
  id: 'csv-windows-1252',
  title: 'CSV in Windows-1252 korrigieren, ohne die Kodierung zu zerstören',
  category: 'Textbearbeitung',
  prompt:
    'In „kunden.csv“ hat sich bei Kunde 1004 etwas geändert: Die PLZ ist jetzt 60311 und der Ort heißt „Frankfurt am Main“. Korrigiere das in der Datei. Die Datei ist (wie bei alten Exporten üblich) in Windows-1252 kodiert, hat Windows-Zeilenenden und muss genau so bleiben; Umlaute und das Euro-Zeichen dürfen nicht kaputtgehen. Alle anderen Zeilen bleiben unverändert.',
  async setup(fs) {
    await fs.writeFile('kunden.csv', encodeCp1252(KUNDEN_ROWS.join('\r\n') + '\r\n'));
  },
  async check(fs) {
    const s = new Scorer();
    if (!(await fs.stat('kunden.csv'))) return s.must(false, 'kunden.csv fehlt').result();
    const bytes = await fs.readFile('kunden.csv');
    const decoded = decodeCp1252(bytes);
    const lines = decoded.split(/\r?\n/).filter((l) => l !== '');
    const hasBom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
    const mojibake = /Ã[¤¶¼Ÿ„–œ]|â‚¬|Â/.test(decoded);
    s.must(!hasBom && !mojibake, 'Kodierung zerstört (UTF-8-Bytes oder BOM statt Windows-1252)', 3);
    s.must(bytes.includes(0xfc) && bytes.includes(0x80), 'Umlaute/Euro-Zeichen sind keine Windows-1252-Bytes mehr', 2);
    const changed = lines.find((l) => l.startsWith('1004;')) ?? '';
    s.must(changed === KUNDEN_NEU[4], `Zeile 1004 nicht korrekt: „${changed}“`, 2);
    const others = KUNDEN_NEU.filter((_, i) => i !== 4);
    s.must(others.every((r) => lines.includes(r)) && lines.length === KUNDEN_NEU.length, 'Andere Zeilen verändert oder Zeilenanzahl falsch', 2);
    s.nice(decoded.includes('\r\n') && !/[^\r]\n/.test(decoded), 'Windows-Zeilenenden (CRLF) gingen verloren', 1);
    return s.result();
  },
  reference: [
    call(tool('Read', { path: 'kunden.csv' })),
    call(
      tool('Edit', {
        path: 'kunden.csv',
        old_string: '1004;Jürgen Öztürk;Schillerstraße 21;60313;Frankfurt;455,20',
        new_string: '1004;Jürgen Öztürk;Schillerstraße 21;60311;Frankfurt am Main;455,20',
      }),
    ),
    'Bei Kunde 1004 stehen jetzt PLZ 60311 und Ort „Frankfurt am Main“. Kodierung und Zeilenenden sind unverändert.',
  ],
};

// ───────────────────────── Tippfehler mit Edit korrigieren ─────────────────────────

const RUNDSCHREIBEN = `Rundschreiben an alle Mitarbeiterinnen und Mitarbeiter

Liebe Kolleginnen und Kollegen,

die Geschäfstführung hat beschlossen, den Betriebsausflug in diesem Jahr am 21. Juni durchzuführen.
Wir fahren um 8:30 Uhr am Haupteingang ab und kehren gegen 19 Uhr zurück.

Bitte reichen Sie Ihren Urlaubsantrg für den Brückentag bis zum 31. Mai bei Ihrer Abteilungsleitung ein.
Für Rückfragen steht Ihnen das Personalbüro unter der Durchwahl 214 zur Verfügung.

Die nächste Betriebsversammlung ist eine Zusammenkuft aller Abteilungen und findet am 5. Juli um 14 Uhr im Großen Saal statt.

Mit freundlichen Grüßen
Ihre Geschäftsführung
`;
const FIXES: [string, string][] = [
  ['Geschäfstführung', 'Geschäftsführung'],
  ['Urlaubsantrg', 'Urlaubsantrag'],
  ['Zusammenkuft', 'Zusammenkunft'],
];
const RUNDSCHREIBEN_OK = FIXES.reduce((t, [a, b]) => t.replace(a, b), RUNDSCHREIBEN);

export const textFehlerEdit: EvalTask = {
  id: 'tippfehler-korrigieren',
  title: 'Tippfehler in einer Textdatei gezielt korrigieren',
  category: 'Textbearbeitung',
  prompt:
    'In „Rundschreiben.txt“ stecken drei Tippfehler (Buchstaben vergessen). Finde und korrigiere sie. Am restlichen Text, an Zeilenumbrüchen und Formatierung darf sich nichts ändern.',
  async setup(fs) {
    await fs.writeFile('Rundschreiben.txt', RUNDSCHREIBEN);
  },
  async check(fs, run) {
    const s = new Scorer();
    if (!(await fs.stat('Rundschreiben.txt'))) return s.must(false, 'Rundschreiben.txt fehlt').result();
    const t = await fs.readText('Rundschreiben.txt');
    for (const [wrong, right] of FIXES) {
      s.must(t.includes(right) && !t.includes(wrong), `„${wrong}“ nicht zu „${right}“ korrigiert`, 2);
    }
    const norm = (x: string) => x.replace(/\r\n/g, '\n').replace(/[ \t]+$/gm, '').trimEnd();
    s.must(norm(t) === norm(RUNDSCHREIBEN_OK), 'Der restliche Text wurde verändert', 3);
    const diff = await diffAgainstInitial(fs, run);
    s.nice(diff.added.length === 0 && diff.deleted.length === 0, `Unerwartete Dateien: ${[...diff.added, ...diff.deleted].join(', ')}`, 0.5);
    return s.result();
  },
  reference: [
    call(tool('Read', { path: 'Rundschreiben.txt' })),
    call(...FIXES.map(([a, b]) => tool('Edit', { path: 'Rundschreiben.txt', old_string: a, new_string: b }))),
    'Korrigiert: „Geschäfstführung“, „Urlaubsantrg“ und „Zusammenkuft“.',
  ],
};
