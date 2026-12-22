import { describe, expect, it } from 'vitest';
import { normalizeMath } from '../src/ui/Markdown';

describe('Formeln und eckige Klammern', () => {
  it('lässt maskierte Klammern in Quellennummern und Titeln stehen', () => {
    for (const s of ['- A gilt. [\\[1\\]](https://a.example/x)[\\[2\\]](https://b.example)', 'siehe \\[12\\]', '\\[3\\]', '1. [Titel \\[Update\\]](https://a.example)']) expect(normalizeMath(s)).toBe(s);
  });

  it('erkennt Formeln weiterhin', () => {
    expect(normalizeMath('Es gilt \\[ a^2 + b^2 = c^2 \\] im Dreieck')).toContain('$$\na^2 + b^2 = c^2\n$$');
    expect(normalizeMath('Text\n\\[\na + b\n\\]\nweiter')).toContain('$$\na + b\n$$');
    expect(normalizeMath('mit \\(x\\) und `\\[a=b\\]`')).toBe('mit $x$ und `\\[a=b\\]`');
  });
});
