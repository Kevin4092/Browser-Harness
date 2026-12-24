import { describe, expect, it } from 'vitest';
import { adminStatsToCsv, csvCell, rowsToCsv, rowsToTsv, stripCitations } from '../src/state/features/markdown-copy';

describe('Kopieren und CSV-Export aus Antworten', () => {
  it('entfernt rohe Quellenmarker aus kopiertem Text sauber', () => {
    expect(stripCitations('Die Frist beträgt 3 Monate [[vertrag.pdf#Seite 2]].')).toBe('Die Frist beträgt 3 Monate.');
    expect(stripCitations('Wert A [[wissen:abc/def]] und Wert B [[https://example.test]].')).toBe('Wert A und Wert B.');
  });

  it('erzeugt Tab-getrennte Tabellen für Excel (TSV)', () => {
    expect(
      rowsToTsv([
        ['Abteilung', 'Umsatz'],
        ['Nord\nOst', '48.200 €'],
      ]),
    ).toBe('Abteilung\tUmsatz\nNord Ost\t48.200 €');
  });

  it('erzeugt Excel-CSV mit BOM, Semikolon und Formelschutz, lässt negative Zahlen aber unangetastet', () => {
    expect(csvCell('=SUM(A1:A5)')).toBe(`"'=SUM(A1:A5)"`);
    expect(csvCell('+cmd')).toBe(`"'+cmd"`);
    expect(csvCell('-12,50')).toBe('-12,50');
    expect(csvCell('A; "B"')).toBe('"A; ""B"""');
    const csv = rowsToCsv([
      ['Name', 'Betrag'],
      ['Müller; GmbH', '120,00'],
    ]);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('Name;Betrag\r\n"Müller; GmbH";120,00\r\n');
  });

  it('exportiert Admin-Nutzungsdaten strukturiert als CSV', () => {
    const csv = adminStatsToCsv({
      range: { from: '2026-12-01', to: '2026-12-07' },
      byDay: [{ day: '2026-12-01', requests: 12, promptTokens: 1000, completionTokens: 200, activeUsers: 3 }],
      byDepartment: [{ department: 'Vertrieb', requests: 12, tokens: 1200, activeUsers: 3 }],
      byModel: [{ model: 'qwen4', requests: 12, promptTokens: 1000, completionTokens: 200 }],
      byTool: [{ tool: 'Read', count: 8, errors: 1, avgMs: 42.6 }],
    });
    expect(csv).toContain('Zeitraum;2026-12-01 bis 2026-12-07');
    expect(csv).toContain('2026-12-01;12;1000;200;3');
    expect(csv).toContain('Vertrieb;12;1200;3');
    expect(csv).toContain('Read;8;1;43');
  });
});
