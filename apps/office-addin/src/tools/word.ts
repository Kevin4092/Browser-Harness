import { errorResult, textResult } from '@bh/agent-core';
import type { OfficeHost, TrackMode, WordApi, WordParagraph, WordSnapshot } from '../office/host.js';
import { blocksToMarkdown, markdownToBlocks } from './markdown.js';
import { clip, errorMessage, obj, plural, type HostTool, type ToolEnv } from './common.js';

/** Gemeinsamer Zustand der Word-Werkzeuge einer Sitzung */
interface WordState {
  /** Nutzer oder Agent hat die Nachverfolgung bewusst ausgeschaltet → nicht erneut einschalten */
  trackingDisabledByUser: boolean;
}

/** Schaltet beim ersten Schreiben „Änderungen nachverfolgen“ ein. Liefert einen Hinweistext oder ''. */
async function ensureTracking(word: WordApi, state: WordState): Promise<string> {
  if (state.trackingDisabledByUser) return '';
  try {
    const mode = await word.getTrackChanges();
    if (mode === 'Off') {
      await word.setTrackChanges('TrackAll');
      return '\nHinweis: „Änderungen nachverfolgen“ war aus und wurde eingeschaltet. Der Nutzer kann alle Änderungen in Word unter „Überprüfen“ ansehen, annehmen oder ablehnen.';
    }
  } catch {
    /* ältere Word-Versionen: ohne Nachverfolgung weiterarbeiten */
  }
  return '';
}

function formatParagraph(p: WordParagraph): string {
  const prefix = p.headingLevel > 0 ? `${'#'.repeat(Math.min(p.headingLevel, 6))} ` : p.isListItem ? '- ' : '';
  return `[${p.index}] ${prefix}${p.text}`;
}

export function snapshotToText(snap: WordSnapshot, opts: { from?: number; to?: number } = {}): string {
  const from = opts.from ?? 0;
  const to = opts.to ?? Infinity;
  const out: string[] = [];
  const shownTables = new Set<number>();
  for (const p of snap.paragraphs) {
    if (p.index < from || p.index > to) continue;
    if (p.tableIndex !== undefined) {
      if (shownTables.has(p.tableIndex)) continue;
      shownTables.add(p.tableIndex);
      const t = snap.tables.find((x) => x.index === p.tableIndex);
      if (t) {
        out.push(`[${p.index}…] Tabelle ${t.index + 1}:`);
        const width = Math.max(...t.values.map((r) => r.length), 1);
        t.values.forEach((row, i) => {
          out.push(`| ${[...row, ...Array(width - row.length).fill('')].map((c) => c.replace(/\|/g, '\\|').replace(/\n/g, ' ')).join(' | ')} |`);
          if (i === 0) out.push(`| ${Array(width).fill('---').join(' | ')} |`);
        });
      }
      continue;
    }
    out.push(formatParagraph(p));
  }
  return out.join('\n');
}

export function createWordTools(host: OfficeHost, env: ToolEnv): HostTool[] {
  const word = host.word;
  if (!word) return [];
  const state: WordState = { trackingDisabledByUser: false };
  const doc = env.docName;

  const WordRead: HostTool<{ selection_only?: boolean; from_paragraph?: number; to_paragraph?: number }> = {
    name: 'WordRead',
    label: 'Dokument lesen',
    kind: 'read',
    description:
      'Liest das geöffnete Word-Dokument. Jeder Absatz steht mit seiner Nummer in eckigen Klammern ([0], [1] …), Überschriften mit # davor, Listenpunkte mit "- ", Tabellen als Markdown-Tabelle. Die Nummern brauchst du für WordInsert (nach Absatz N). Mit selection_only nur die markierte Stelle; mit from_paragraph/to_paragraph nur einen Ausschnitt.',
    parameters: obj({
      selection_only: { type: 'boolean', description: 'Nur den markierten Text lesen' },
      from_paragraph: { type: 'integer', description: 'Erster Absatz (0-basiert)' },
      to_paragraph: { type: 'integer', description: 'Letzter Absatz (einschließlich)' },
    }),
    title: (i) => (i.selection_only ? 'Liest die Auswahl' : `Liest ${doc}`),
    async run(input) {
      const snap = await word.read({ selectionOnly: !!input.selection_only });
      if (!snap.paragraphs.length) return textResult(input.selection_only ? 'Es ist nichts markiert.' : 'Das Dokument ist leer.');
      const text = snapshotToText(snap, { from: input.from_paragraph, to: input.to_paragraph });
      const head = `${plural(snap.paragraphs.filter((p) => p.tableIndex === undefined).length, 'Absatz', 'Absätze')}${snap.tables.length ? `, ${plural(snap.tables.length, 'Tabelle', 'Tabellen')}` : ''}${input.selection_only ? ' (Auswahl)' : ''}:`;
      return textResult(`${head}\n${text}`);
    },
  };

  const WordSearch: HostTool<{ text: string; match_case?: boolean; whole_word?: boolean }> = {
    name: 'WordSearch',
    label: 'Im Dokument suchen',
    kind: 'read',
    description: 'Sucht Text im Word-Dokument und nennt Trefferzahl und die Absätze mit Treffern (mit Textausschnitt). Maximal 255 Zeichen Suchtext.',
    parameters: obj(
      {
        text: { type: 'string', description: 'Suchtext' },
        match_case: { type: 'boolean', description: 'Groß-/Kleinschreibung beachten' },
        whole_word: { type: 'boolean', description: 'Nur ganze Wörter' },
      },
      ['text'],
    ),
    title: (i) => `Sucht nach ${clip(String(i.text ?? ''), 40)}`,
    validate: (i) => (!String(i.text ?? '').trim() ? 'Suchtext fehlt.' : String(i.text).length > 255 ? 'Der Suchtext darf höchstens 255 Zeichen lang sein.' : null),
    async run(input) {
      const res = await word.search(input.text, { matchCase: input.match_case, wholeWord: input.whole_word });
      if (!res.total) return textResult(`Keine Treffer für "${input.text}".`);
      const snap = await word.read();
      const lines = res.paragraphs.slice(0, 40).map((i) => `[${i}] ${clip(snap.paragraphs.find((p) => p.index === i)?.text ?? '', 160)}`);
      return textResult(`${plural(res.total, 'Treffer', 'Treffer')} in ${plural(res.paragraphs.length, 'Absatz', 'Absätzen')}:\n${lines.join('\n')}${res.paragraphs.length > 40 ? '\n…' : ''}`);
    },
  };

  const WordReplace: HostTool<{ find: string; replacement: string; all?: boolean; match_case?: boolean; whole_word?: boolean }> = {
    name: 'WordReplace',
    label: 'Text ersetzen',
    kind: 'write',
    description:
      'Sucht Text im Word-Dokument und ersetzt ihn (Standard: alle Treffer; mit all=false nur den ersten). Die Formatierung der Fundstelle bleibt erhalten. Für größere Umformulierungen einzelne Sätze oder Absätze gezielt ersetzen. Maximal 255 Zeichen Suchtext. Meldet die Anzahl der Ersetzungen.',
    parameters: obj(
      {
        find: { type: 'string', description: 'Zu suchender Text' },
        replacement: { type: 'string', description: 'Neuer Text (leer = löschen)' },
        all: { type: 'boolean', description: 'Alle Treffer ersetzen (Standard) oder nur den ersten' },
        match_case: { type: 'boolean' },
        whole_word: { type: 'boolean' },
      },
      ['find', 'replacement'],
    ),
    title: (i) => `Ersetzt „${clip(String(i.find ?? ''), 30)}“ in ${doc}`,
    validate: (i) => (!String(i.find ?? '').length ? 'Suchtext fehlt.' : String(i.find).length > 255 ? 'Der Suchtext darf höchstens 255 Zeichen lang sein (Office-Grenze). Ersetze längere Stellen in kleineren Teilen.' : null),
    async preview(input) {
      const res = await word.search(input.find, { matchCase: input.match_case, wholeWord: input.whole_word });
      if (!res.total) return { type: 'text', text: `Keine Treffer für „${input.find}“ — es würde nichts geändert.` };
      const snap = await word.read();
      const esc = input.find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(input.whole_word ? `(?<![\\p{L}\\p{N}])${esc}(?![\\p{L}\\p{N}])` : esc, `u${input.match_case ? '' : 'i'}`);
      const targets = input.all === false ? res.paragraphs.slice(0, 1) : res.paragraphs.slice(0, 15);
      const before: string[] = [];
      const after: string[] = [];
      for (const i of targets) {
        const t = snap.paragraphs.find((p) => p.index === i)?.text ?? '';
        before.push(`[${i}] ${t}`);
        after.push(`[${i}] ${input.all === false ? t.replace(re, () => input.replacement) : t.replace(new RegExp(re.source, `g${re.flags}`), () => input.replacement)}`);
      }
      const more = input.all === false ? 0 : res.paragraphs.length - targets.length;
      if (more > 0) {
        before.push(`… ${plural(more, 'weiterer Absatz', 'weitere Absätze')}`);
        after.push(`… ${plural(more, 'weiterer Absatz', 'weitere Absätze')}`);
      }
      return { type: 'diff', path: `${doc} · ${input.all === false ? '1 Ersetzung' : plural(res.total, 'Ersetzung', 'Ersetzungen')}`, before: before.join('\n'), after: after.join('\n') };
    },
    async run(input) {
      const note = await ensureTracking(word, state);
      const n = await word.replace(input.find, input.replacement, { all: input.all !== false, matchCase: input.match_case, wholeWord: input.whole_word });
      if (!n) return textResult(`Keine Treffer für "${input.find}" — nichts geändert.`);
      return textResult(`${plural(n, 'Stelle', 'Stellen')} ersetzt.${note}`);
    },
  };

  const WordInsert: HostTool<{ markdown: string; position?: string; paragraph?: number }> = {
    name: 'WordInsert',
    label: 'Text einfügen',
    kind: 'write',
    description:
      'Fügt Text in das Word-Dokument ein. Der Text wird als Markdown angegeben und in Word-Absätze umgesetzt: # Überschriften, - Aufzählungen, 1. Nummerierungen, **fett**, *kursiv*, > Zitat, Tabellen mit |. Position: "end" (Dokumentende, Standard), "start", "selection" (hinter der Auswahl) oder "after_paragraph" mit der Absatznummer aus WordRead.',
    parameters: obj(
      {
        markdown: { type: 'string', description: 'Einzufügender Text als Markdown' },
        position: { type: 'string', enum: ['end', 'start', 'selection', 'after_paragraph'], description: 'Wohin (Standard: end)' },
        paragraph: { type: 'integer', description: 'Absatznummer bei position=after_paragraph' },
      },
      ['markdown'],
    ),
    title: (i) => `Fügt Text in ${doc} ein`,
    validate: (i) => (!String(i.markdown ?? '').trim() ? 'Kein Text zum Einfügen angegeben.' : i.position === 'after_paragraph' && (i.paragraph === undefined || i.paragraph < 0) ? 'Bei after_paragraph muss "paragraph" angegeben werden.' : null),
    async preview(input) {
      const blocks = markdownToBlocks(input.markdown);
      return { type: 'create', path: `${doc} · ${describePosition(input)}`, content: blocksToMarkdown(blocks) };
    },
    async run(input) {
      const blocks = markdownToBlocks(input.markdown);
      if (!blocks.length) return errorResult('Der Text enthielt nichts Einfügbares.');
      const note = await ensureTracking(word, state);
      const pos = input.position ?? 'end';
      await word.insert(pos === 'after_paragraph' ? { where: 'afterParagraph', paragraph: input.paragraph! } : { where: pos as 'start' | 'end' | 'selection' }, blocks);
      return textResult(`${plural(blocks.length, 'Block', 'Blöcke')} eingefügt (${describePosition(input)}).${note}`);
    },
  };

  const WordComment: HostTool<{ find: string; comment: string; occurrence?: number }> = {
    name: 'WordComment',
    label: 'Kommentar hinzufügen',
    kind: 'write',
    description: 'Fügt an einer Textstelle einen Kommentar ein (Sprechblase am Rand). Die Stelle wird über einen Suchtext (höchstens 255 Zeichen) gefunden; occurrence wählt den n-ten Treffer (Standard 1).',
    parameters: obj(
      {
        find: { type: 'string', description: 'Text, an dem der Kommentar hängen soll' },
        comment: { type: 'string', description: 'Kommentartext' },
        occurrence: { type: 'integer', description: 'Welcher Treffer (1 = erster)' },
      },
      ['find', 'comment'],
    ),
    title: (i) => `Kommentiert „${clip(String(i.find ?? ''), 30)}“`,
    validate: (i) => (String(i.find ?? '').length > 255 ? 'Suchtext höchstens 255 Zeichen.' : !String(i.comment ?? '').trim() ? 'Kommentartext fehlt.' : null),
    async preview(input) {
      return { type: 'text', text: `Kommentar an „${clip(input.find, 80)}“:\n${input.comment}` };
    },
    async run(input) {
      const ok = await word.comment(input.find, input.comment, { occurrence: input.occurrence });
      return ok ? textResult('Kommentar eingefügt.') : errorResult(`Die Stelle „${clip(input.find, 60)}“ wurde nicht gefunden.`);
    },
  };

  const WordTrackChanges: HostTool<{ enabled: boolean }> = {
    name: 'WordTrackChanges',
    label: 'Änderungen nachverfolgen',
    kind: 'write',
    description:
      'Schaltet „Änderungen nachverfolgen“ in Word ein oder aus. Beim ersten Schreiben wird die Nachverfolgung automatisch eingeschaltet, damit der Nutzer alles prüfen kann — schalte sie nur aus, wenn der Nutzer es ausdrücklich möchte.',
    parameters: obj({ enabled: { type: 'boolean', description: 'true = einschalten, false = ausschalten' } }, ['enabled']),
    title: (i) => (i.enabled ? 'Schaltet „Änderungen nachverfolgen“ ein' : 'Schaltet „Änderungen nachverfolgen“ aus'),
    async preview(input) {
      return { type: 'text', text: input.enabled ? 'Änderungen werden ab jetzt in Word nachverfolgt.' : 'Änderungen werden nicht mehr nachverfolgt. Der Nutzer sieht sie dann nicht mehr als Markierung.' };
    },
    async run(input) {
      const mode: TrackMode = input.enabled ? 'TrackAll' : 'Off';
      await word.setTrackChanges(mode);
      state.trackingDisabledByUser = !input.enabled;
      return textResult(input.enabled ? 'Änderungen werden nachverfolgt.' : 'Nachverfolgung ausgeschaltet.');
    },
  };

  return [WordRead, WordSearch, WordReplace, WordInsert, WordComment, WordTrackChanges].map(wrapErrors);
}

function describePosition(i: { position?: string; paragraph?: number }): string {
  switch (i.position ?? 'end') {
    case 'start': return 'am Anfang';
    case 'selection': return 'an der Auswahl';
    case 'after_paragraph': return `nach Absatz ${i.paragraph}`;
    default: return 'am Ende';
  }
}

/** Office-Fehler (z. B. "ItemNotFound") in lesbare Werkzeugfehler umwandeln */
export function wrapErrors<T extends HostTool>(tool: T): T {
  const run = tool.run.bind(tool);
  return {
    ...tool,
    async run(input: any, ctx: any) {
      try {
        return await run(input, ctx);
      } catch (e) {
        return errorResult(`Office meldet einen Fehler: ${errorMessage(e)}`);
      }
    },
  };
}
