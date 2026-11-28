import type { SourceRef } from '@bh/agent-core';
import { createDocumentService } from '@bh/documents';
import { describe, expect, it } from 'vitest';
import { renderDocument } from '../src/agent/features/render';
import { answerFileName, answerMarkdown, printAnswer, type SaveDeps, saveAnswer } from '../src/state/features/save-answer';

describe('answerFileName', () => {
  it('nimmt die erste Überschrift, sonst den Sitzungstitel', () => {
    expect(answerFileName('Vorab.\n\n## Zusammenfassung\n\n# Später', 'Sitzung', 'docx')).toBe('Zusammenfassung.docx');
    expect(answerFileName('Nur Text.', 'Angebot prüfen', 'pdf')).toBe('Angebot prüfen.pdf');
  });

  it('überspringt Überschriften in Codeblöcken', () => {
    expect(answerFileName('```sh\n# Kommentar\n```\n\n# Echt', 'S', 'pdf')).toBe('Echt.pdf');
    expect(answerFileName('~~~\n# Kommentar\n~~~', 'Titel', 'pdf')).toBe('Titel.pdf');
  });

  it('entfernt Formatierung, Zitate und unzulässige Zeichen', () => {
    expect(answerFileName('# **Plan** für `Q3`: [Ziele](https://x.de) [[a.pdf]] #', '', 'docx')).toBe('Plan für Q3 Ziele.docx');
    expect(answerFileName('x', '..\\a/b:c*d?e"f<g>h|i\u0007​.. ', 'pdf')).toBe('a b c d e f g h i.pdf');
    expect(answerFileName('# datei_name_neu', '', 'pdf')).toBe('datei_name_neu.pdf');
  });

  it('kürzt lange Namen, meidet reservierte und leere', () => {
    expect(answerFileName(`# ${'ä'.repeat(300)}`, '', 'pdf')).toBe(`${'ä'.repeat(80)}.pdf`);
    expect(answerFileName('x', 'CON', 'pdf')).toBe('_CON.pdf');
    expect(answerFileName('x', ' ?? ', 'docx')).toBe('Antwort.docx');
  });
});

describe('answerMarkdown', () => {
  const tool: SourceRef = { kind: 'file', ref: 'Belege/rechnung.pdf', label: 'Belege/rechnung.pdf' };

  it('lässt Text ohne Quellen unverändert', () => {
    expect(answerMarkdown('Hallo [1] Welt.', [])).toBe('Hallo [1] Welt.');
  });

  it('nummeriert Zitate wie am Bildschirm und hängt die Quellen an', () => {
    const out = answerMarkdown('A [[b.docx#S. 2]] und B [[Belege/rechnung.pdf]][[b.docx#S. 2]].', [tool]);
    expect(out).toBe('A [2] und B [1][2].\n\n## Quellen\n\n1. rechnung.pdf\n2. b.docx · S. 2\n');
  });

  it('führt bei Webquellen die Adresse und bei Wissen den Namen', () => {
    const web: SourceRef = { kind: 'web', ref: 'https://example.org/a_b', label: 'Beispielseite' };
    const out = answerMarkdown('Siehe [[wissen:Reise*regeln]] und [[https://example.org/c]].', [web]);
    expect(out).toContain('Siehe [2] und [3].');
    expect(out).toContain('1. Beispielseite – https://example.org/a\\_b\n');
    expect(out).toContain('2. Reise\\*regeln\n');
    expect(out).toContain('3. https://example.org/c\n');
  });

  it('lässt doppelte Klammern in Code stehen und zählt sie nicht als Quelle', () => {
    const text = 'So: `[[ -f x ]]` geht.\n\n```bash\nif [[ -d y ]]; then :; fi\n```\n\nBeleg [[a.txt]].';
    expect(answerMarkdown(text, [])).toBe(
      'So: `[[ -f x ]]` geht.\n\n```bash\nif [[ -d y ]]; then :; fi\n```\n\nBeleg [1].\n\n## Quellen\n\n1. a.txt\n',
    );
  });

  it('schließt einen offenen Codeblock vor den Quellen', () => {
    expect(answerMarkdown('Text\n````\nabgebrochen', [tool])).toBe('Text\n````\nabgebrochen\n````\n\n## Quellen\n\n1. rechnung.pdf\n');
  });
});

describe('answerMarkdown: eingerückter Code', () => {
  const quellen = '\n\n## Quellen\n\n1. a.txt\n';

  it('lässt eingerückte Codeblöcke stehen (Leerzeichen, Tab, nach Leerzeilen im Block)', () => {
    const code = 'So:\n\n    if [[ -f x ]]; then\n\n    fi [[ -d y ]]\n\n\t[[ -n z ]]\n\n';
    expect(answerMarkdown(`${code}Beleg [[a.txt]].`, [])).toBe(`${code}Beleg [1].${quellen}`);
    expect(answerMarkdown('    [[ -f x ]]', [])).toBe('    [[ -f x ]]');
    expect(answerMarkdown('## Skript\n    [[ -f x ]]', [])).toBe('## Skript\n    [[ -f x ]]');
    expect(answerMarkdown('```\na\n```\n    [[ -f x ]]', [])).toBe('```\na\n```\n    [[ -f x ]]');
  });

  it('hält eingerückte Fortsetzungen in Listen und Absätzen für Text', () => {
    expect(answerMarkdown('- Punkt\n\n    Mehr [[a.txt]].', [])).toBe(`- Punkt\n\n    Mehr [1].${quellen}`);
    expect(answerMarkdown('1. Eins\n    - Unterpunkt [[a.txt]]', [])).toBe(`1. Eins\n    - Unterpunkt [1]${quellen}`);
    expect(answerMarkdown('- a\n    - b\n\n        Tief [[a.txt]]', [])).toBe(`- a\n    - b\n\n        Tief [1]${quellen}`);
    expect(answerMarkdown('Absatz\n    weiter [[a.txt]]', [])).toBe(`Absatz\n    weiter [1]${quellen}`);
  });

  it('erkennt eingerückten und umzäunten Code in Listen und Zitatblöcken', () => {
    for (const text of ['- Punkt\n\n      [[ -f x ]]', '- ```sh\n  [[ -f x ]]\n  ```', '>     [[ -f x ]]', '> ```sh\n> [[ -f x ]]\n> ```']) {
      expect(answerMarkdown(text, [])).toBe(text);
    }
    expect(answerMarkdown('> ```\n> offen\n\nDanach [[a.txt]].', [])).toBe(`> \`\`\`\n> offen\n\nDanach [1].${quellen}`);
  });

  it('beendet die Liste mit einem nicht eingerückten Absatz', () => {
    const text = '- Punkt\n\nAbsatz\n\n    [[ -f x ]]';
    expect(answerMarkdown(text, [])).toBe(text);
  });
});

describe('renderDocument', () => {
  it('liefert für Word und PDF Bytes mit richtiger Signatur', async () => {
    const documents = createDocumentService();
    const markdown = answerMarkdown('# Titel\n\nText [[a.txt]].', []);
    const docx = new Uint8Array(await renderDocument(documents, { format: 'docx', markdown }));
    const pdf = new Uint8Array(await renderDocument(documents, { format: 'pdf', markdown, title: 'Titel' }));
    expect(String.fromCharCode(...docx.slice(0, 2))).toBe('PK');
    expect(String.fromCharCode(...pdf.slice(0, 4))).toBe('%PDF');
  });
});

function fakeDeps(picker?: SaveDeps['picker']) {
  const log = { toasts: [] as [string, string | undefined][], downloads: [] as { name: string; size: number; type: string }[], renders: [] as unknown[], order: [] as string[] };
  const deps: SaveDeps = {
    render: async (arg) => {
      log.order.push('render');
      log.renders.push(arg);
      return new Uint8Array([1, 2, 3]).buffer;
    },
    toast: (text, tone) => void log.toasts.push([text, tone]),
    download: (name, blob) => void log.downloads.push({ name, size: blob.size, type: blob.type }),
    picker: picker && (async (o) => (log.order.push('picker'), picker(o))),
  };
  return { deps, log };
}

const abort = () => Object.assign(new Error('abgebrochen'), { name: 'AbortError' });

describe('saveAnswer', () => {
  it('fragt zuerst nach dem Ort, erzeugt dann und schreibt', async () => {
    const written: unknown[] = [];
    let closed = false;
    let options: unknown;
    const { deps, log } = fakeDeps(async (o) => {
      options = o;
      return { name: 'Bericht.docx', createWritable: async () => ({ write: async (d) => void written.push(d), close: async () => void (closed = true) }) };
    });
    await saveAnswer('docx', '# Zusammenfassung\n\nText', 'Sitzung', deps);
    expect(log.order).toEqual(['picker', 'render']);
    expect(options).toMatchObject({ suggestedName: 'Zusammenfassung.docx', types: [{ description: 'Word-Dokument' }] });
    expect(written).toHaveLength(1);
    expect(closed).toBe(true);
    expect(log.downloads).toEqual([]);
    expect(log.toasts).toEqual([['Als ‚Bericht.docx‘ gespeichert.', undefined]]);
  });

  it('gibt den Titel nur dem PDF mit (in Word stünde er sonst doppelt im Text)', async () => {
    const { deps, log } = fakeDeps();
    await saveAnswer('docx', '# Zusammenfassung', 'S', deps);
    await saveAnswer('pdf', '# Zusammenfassung', 'S', deps);
    expect(log.renders).toEqual([
      { format: 'docx', markdown: '# Zusammenfassung', title: undefined },
      { format: 'pdf', markdown: '# Zusammenfassung', title: 'Zusammenfassung' },
    ]);
  });

  it('benennt nach dem Antworttext, nicht nach der angehängten Quellenliste', async () => {
    for (const format of ['docx', 'pdf'] as const) {
      const { deps, log } = fakeDeps();
      await saveAnswer(format, 'Der Umsatz stieg [[bericht.pdf]].', 'Umsatzanalyse', deps);
      expect(log.downloads.map((d) => d.name)).toEqual([`Umsatzanalyse.${format}`]);
      expect(log.renders).toEqual([
        { format, markdown: 'Der Umsatz stieg [1].\n\n## Quellen\n\n1. bericht.pdf\n', title: format === 'pdf' ? 'Umsatzanalyse' : undefined },
      ]);
    }
  });

  it('nimmt die Quellen aus den Werkzeugaufrufen mit', async () => {
    const { deps, log } = fakeDeps();
    await saveAnswer('docx', 'Text', 'A', deps, [{ kind: 'file', ref: 'x/b.txt', label: 'x/b.txt' }]);
    expect(log.renders).toMatchObject([{ markdown: 'Text\n\n## Quellen\n\n1. b.txt\n' }]);
  });

  it('lädt ohne Auswahl-Dialog herunter', async () => {
    const { deps, log } = fakeDeps();
    await saveAnswer('pdf', 'Text', 'Angebot', deps);
    expect(log.downloads).toEqual([{ name: 'Angebot.pdf', size: 3, type: 'application/pdf' }]);
    expect(log.toasts).toEqual([['Als ‚Angebot.pdf‘ gespeichert.', undefined]]);
  });

  it('tut bei Abbruch im Dialog nichts', async () => {
    const { deps, log } = fakeDeps(async () => {
      throw abort();
    });
    await saveAnswer('pdf', 'Text', 'A', deps);
    expect(log.renders).toEqual([]);
    expect(log.downloads).toEqual([]);
    expect(log.toasts).toEqual([]);
  });

  it('fällt auf den Download zurück, wenn der Dialog nicht erlaubt ist', async () => {
    const { deps, log } = fakeDeps(async () => {
      throw Object.assign(new Error('nein'), { name: 'SecurityError' });
    });
    await saveAnswer('docx', 'Text', 'A', deps);
    expect(log.downloads.map((d) => d.name)).toEqual(['A.docx']);
  });

  it('meldet Fehler beim Schreiben und verwirft die angefangene Datei', async () => {
    let aborted = false;
    const { deps, log } = fakeDeps(async () => ({
      name: 'A.pdf',
      createWritable: async () => ({
        write: async () => {
          throw new Error('Platte voll');
        },
        close: async () => undefined,
        abort: async () => void (aborted = true),
      }),
    }));
    await saveAnswer('pdf', 'Text', 'A', deps);
    expect(aborted).toBe(true);
    expect(log.toasts).toEqual([['Speichern hat nicht geklappt: Platte voll', 'error']]);
  });
});

describe('printAnswer', () => {
  function fakes() {
    const classes = new Set<string>();
    const listeners = new Set<() => void>();
    const root = { dataset: {} as Record<string, string | undefined> };
    const el = { classList: { add: (c: string) => void classes.add(c), remove: (c: string) => void classes.delete(c) } };
    const seen: unknown[] = [];
    const win = {
      print: () => void seen.push([[...classes], root.dataset.print]),
      addEventListener: (_: 'afterprint', fn: () => void) => void listeners.add(fn),
      removeEventListener: (_: 'afterprint', fn: () => void) => void listeners.delete(fn),
    };
    return { classes, listeners, root, el, win, seen };
  }

  it('markiert die Antwort beim Drucken und räumt bei afterprint auf', () => {
    const f = fakes();
    printAnswer(f.el, f.root, f.win);
    expect(f.seen).toEqual([[['is-printing'], 'antwort']]);
    expect(f.classes.has('is-printing')).toBe(true);
    for (const fn of [...f.listeners]) fn();
    expect(f.classes.size).toBe(0);
    expect(f.root.dataset.print).toBeUndefined();
    expect(f.listeners.size).toBe(0);
  });

  it('räumt auch auf, wenn Drucken scheitert', () => {
    const f = fakes();
    f.win.print = () => {
      throw new Error('gesperrt');
    };
    expect(() => printAnswer(f.el, f.root, f.win)).toThrow('gesperrt');
    expect(f.classes.size).toBe(0);
    expect(f.listeners.size).toBe(0);
  });
});
