import { describe, expect, it } from 'vitest';
import { letterOf } from '../src/documents.js';

describe('Briefangaben', () => {
  const heute = new Date().toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });

  it('nennt das Datum nur einmal', () => {
    expect(letterOf({ subject: 'x', details: [`Angebotsdatum: ${heute}`, 'Angebotsnummer: A-17'] } as never)!.details).toEqual(['Angebotsnummer: A-17']);
    expect(letterOf({ subject: 'x', date: '3. März 2026', details: ['Datum: 03.03.2026'] } as never)!.details).toEqual([]);
  });

  it('übernimmt ein Datum, das nur in den Angaben steht, und lässt andere Termine stehen', () => {
    const l = letterOf({ subject: 'x', details: ['Datum: 02.11.2026', 'Lieferdatum: 02.11.2026'] } as never)!;
    expect(l.date).toBe('02.11.2026');
    expect(l.details).toEqual(['Lieferdatum: 02.11.2026']);
    expect(letterOf({ subject: 'x', date: '1. Mai 2026', details: ['Datum: 30.04.2026'] } as never)!.details).toEqual(['Datum: 30.04.2026']);
  });
});
