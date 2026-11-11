import { describe, expect, it } from 'vitest';
import { markdownToBlocks, parseInline } from '../src/tools/markdown.js';

describe('Markdown → Word-Blöcke', () => {
  it('erkennt Überschriften, Listen, Zitate und Absätze', () => {
    const blocks = markdownToBlocks('# Titel\n\nEin Satz\nüber zwei Zeilen.\n\n- eins\n- zwei\n\n1. a\n2. b\n\n> Zitat');
    expect(blocks.map((b) => (b.type === 'paragraph' ? b.style : b.type))).toEqual(['heading1', 'normal', 'bullet', 'bullet', 'number', 'number', 'quote']);
    const p = blocks[1]!;
    expect(p.type === 'paragraph' && p.runs[0]!.text).toBe('Ein Satz über zwei Zeilen.');
  });

  it('wandelt fett und kursiv in Runs um', () => {
    expect(parseInline('a **fett** und *kursiv* und ***beides***')).toEqual([
      { text: 'a ' },
      { text: 'fett', bold: true },
      { text: ' und ' },
      { text: 'kursiv', italic: true },
      { text: ' und ' },
      { text: 'beides', bold: true, italic: true },
    ]);
  });

  it('liest Tabellen ohne Trennzeile', () => {
    const [t] = markdownToBlocks('| A | B |\n|---|---|\n| 1 | 2 |');
    expect(t).toEqual({ type: 'table', rows: [['A', 'B'], ['1', '2']] });
  });
});
