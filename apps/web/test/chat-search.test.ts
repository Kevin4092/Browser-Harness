import { describe, expect, it } from 'vitest';
import { findMatchRanges } from '../src/state/features/chat-search';

describe('Gesprächssuche (findMatchRanges)', () => {
  it('findet mehrfache Treffer unabhängig von Groß-/Kleinschreibung', () => {
    const ranges = findMatchRanges('Umsatz in Q4: 120 € (umsatz Vorjahr: 100 €)', 'Umsatz');
    expect(ranges).toEqual([
      [0, 6],
      [21, 27],
    ]);
  });

  it('liefert leere Liste bei leerem Suchbegriff oder ohne Treffer', () => {
    expect(findMatchRanges('Hallo Welt', '   ')).toEqual([]);
    expect(findMatchRanges('Hallo Welt', 'Rechnung')).toEqual([]);
  });

  it('überlappt wiederholte Zeichenfolgen nicht', () => {
    expect(findMatchRanges('aaaa', 'aa')).toEqual([
      [0, 2],
      [2, 4],
    ]);
  });
});
