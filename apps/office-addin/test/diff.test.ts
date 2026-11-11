import { describe, expect, it } from 'vitest';
import { diffWords } from '../src/ui/diff.js';

describe('Wortvergleich', () => {
  it('fasst benachbarte Änderungen zusammen', () => {
    const d = diffWords('vielen Dank für Ihre Anfrage', 'wir danken Ihnen für Ihre Anfrage')!;
    expect(d[0]!.type).toBe('del');
    expect(d[0]!.text.trim()).toBe('vielen Dank');
    expect(d[1]!.type).toBe('ins');
    expect(d[1]!.text.trim()).toBe('wir danken Ihnen');
    expect(d[2]!.type).toBe('same');
  });
  it('liefert null bei zu langen Texten', () => {
    expect(diffWords('a '.repeat(2000), 'b '.repeat(2000))).toBeNull();
  });
});
