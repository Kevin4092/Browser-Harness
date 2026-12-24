/**
 * Hilfen für Kopieren und CSV-Export aus Chat-Antworten und der Nutzungsübersicht.
 * Rein funktional (ohne DOM-Abhängigkeit, außer beim Auslesen einer HTMLTableElement-Tabelle).
 */

/** Entfernt rohe [[…]]-Quellenmarker aus Text, bevor er für Word/E-Mail kopiert wird */
export function stripCitations(text: string): string {
  return text
    .replace(/[ \t]*\[\[[^\]\n]{1,300}\]\]/g, '')
    .replace(/[ \t]+([.,;:!?])/g, '$1');
}

/** Zelle für TSV (Excel-Einfügen): Zeilenumbrüche und Tabs werden zu Leerzeichen */
const tsvCell = (v: string) => v.replace(/[\r\n\t]+/g, ' ').trim();

/** Tab-getrennter Text, der sich direkt in Excel/Calc einfügen lässt */
export function rowsToTsv(rows: string[][]): string {
  return rows.map((r) => r.map(tsvCell).join('\t')).join('\n');
}

/** Zelle für CSV mit Semikolon und Schutz gegen Excel-Formelinjektion */
export function csvCell(v: string): string {
  const s = v.replace(/\r?\n/g, ' ').trim();
  const guarded = /^[=+@\t\r-]/.test(s) && !/^-\d/.test(s) ? `'${s}` : s;
  return /[;"\n]/.test(guarded) || guarded !== s ? `"${guarded.replace(/"/g, '""')}"` : guarded;
}

/** Excel-kompatibles CSV (UTF-8-BOM, Semikolon, CRLF) */
export function rowsToCsv(rows: string[][]): string {
  return `\uFEFF${rows.map((r) => r.map(csvCell).join(';')).join('\r\n')}\r\n`;
}

/** Liest alle Zeilen einer gerenderten HTML-Tabelle als Zeichenketten aus */
export function tableRows(table: HTMLTableElement): string[][] {
  return [...table.querySelectorAll('tr')]
    .map((tr) => [...tr.querySelectorAll('th, td')].map((cell) => (cell.textContent ?? '').replace(/\s+/g, ' ').trim()))
    .filter((row) => row.length > 0);
}

/** Wandelt Admin-Nutzungsdaten in eine Excel-kompatible CSV-Datei um */
export function adminStatsToCsv(s: {
  range: { from: string; to: string };
  byDay: { day: string; requests: number; promptTokens: number; completionTokens: number; activeUsers: number }[];
  byDepartment: { department: string; requests: number; tokens: number; activeUsers: number }[];
  byModel: { model: string; requests: number; promptTokens: number; completionTokens: number }[];
  byTool: { tool: string; count: number; errors: number; avgMs: number }[];
}): string {
  const rows: string[][] = [
    ['Zeitraum', `${s.range.from} bis ${s.range.to}`],
    [],
    ['Tag', 'Anfragen', 'Eingabe-Token', 'Ausgabe-Token', 'Aktive Nutzer'],
    ...s.byDay.map((d) => [d.day, String(d.requests), String(d.promptTokens), String(d.completionTokens), String(d.activeUsers)]),
  ];
  if (s.byDepartment.length) {
    rows.push([], ['Abteilung', 'Anfragen', 'Token', 'Aktive Nutzer']);
    for (const d of s.byDepartment) rows.push([d.department, String(d.requests), String(d.tokens), String(d.activeUsers)]);
  }
  if (s.byModel.length) {
    rows.push([], ['Modell', 'Anfragen', 'Eingabe-Token', 'Ausgabe-Token']);
    for (const m of s.byModel) rows.push([m.model, String(m.requests), String(m.promptTokens), String(m.completionTokens)]);
  }
  if (s.byTool.length) {
    rows.push([], ['Werkzeug', 'Aufrufe', 'Fehler', 'Dauer ms (Schnitt)']);
    for (const t of s.byTool) rows.push([t.tool, String(t.count), String(t.errors), String(Math.round(t.avgMs))]);
  }
  return rowsToCsv(rows);
}

/** Lädt Text als Datei im Browser herunter */
export function triggerTextDownload(filename: string, content: string, mime = 'text/csv;charset=utf-8'): void {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Kopiert formatiertes HTML (für Word/Outlook) + bereinigten Klartext; Fallback auf writeText */
export async function copyRichText(plain: string, html: string): Promise<void> {
  if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/plain': new Blob([plain], { type: 'text/plain' }),
          'text/html': new Blob([html], { type: 'text/html' }),
        }),
      ]);
      return;
    } catch {
      /* Fallback auf reinen Text */
    }
  }
  await navigator.clipboard?.writeText(plain);
}
