import { describe, expect, it } from 'vitest';
import { wordHunks } from '../src/index.js';

const show = (a: string, b: string) => wordHunks(a, b).map((h) => [a.slice(h.from, h.to), h.text]);
const apply = (a: string, b: string) => wordHunks(a, b).reverse().reduce((s, h) => s.slice(0, h.from) + h.text + s.slice(h.to), a);

describe('wordHunks', () => {
  it('nennt nur die geänderten Wörter', () => {
    expect(show('mit einer Frist von 1 Monat zum Monatsende gekündigt werden.', 'mit einer Frist von 3 Monaten zum Quartalsende gekündigt werden.')).toEqual([['1 Monat', '3 Monaten'], ['Monatsende', 'Quartalsende']]);
    expect(show('Preis: 1.200,00 € netto', 'Preis: 1.500,00 € netto')).toEqual([['1.200,00', '1.500,00']]);
    expect(show('Der Vertrag endet.', 'Der Vertrag endet automatisch.')).toEqual([['', ' automatisch']]);
    expect(show('Er endet sofort und fristlos.', 'Er endet fristlos.')).toEqual([['sofort und ', '']]);
    expect(show('gleich', 'gleich')).toEqual([]);
  });

  it('ersetzt ganz, wenn kaum etwas bleibt', () => {
    expect(show('Alles ist anders.', 'Nichts bleibt, wie es war.')).toEqual([['Alles ist anders.', 'Nichts bleibt, wie es war.']]);
  });

  it('ergibt angewendet immer den neuen Text', () => {
    const words = ['a', 'b', 'ü', '12,5', '.', 'zum', '€'];
    let seed = 7;
    const pick = () => words[(seed = (seed * 48271) % 2147483647) % words.length]!;
    for (let n = 0; n < 300; n++) {
      const [x, y] = [0, 0].map(() => Array.from({ length: 1 + (n % 9) }, pick).join(n % 3 ? ' ' : ''));
      expect(apply(x!, y!)).toBe(y);
    }
  });
});
