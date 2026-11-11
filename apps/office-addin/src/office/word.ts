/// <reference types="office-js" />
import type { InsertPosition, TrackMode, WordApi, WordBlock, WordParagraph, WordSnapshot, WordTable } from './host.js';

const STYLE_BY_BLOCK: Record<string, string> = {
  normal: 'Normal',
  heading1: 'Heading1',
  heading2: 'Heading2',
  heading3: 'Heading3',
  heading4: 'Heading4',
  bullet: 'ListBullet',
  number: 'ListNumber',
  quote: 'Quote',
};

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function matcher(text: string, opts: { matchCase?: boolean; wholeWord?: boolean } = {}): RegExp {
  const body = escapeRe(text);
  return new RegExp(opts.wholeWord ? `(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])` : body, `gu${opts.matchCase ? '' : 'i'}`);
}

function headingLevelOf(styleBuiltIn: string): number {
  const m = /^Heading([1-9])$/.exec(styleBuiltIn);
  return m ? Number(m[1]) : styleBuiltIn === 'Title' ? 1 : 0;
}

export class OfficeWord implements WordApi {
  private async loadAll(ctx: Word.RequestContext): Promise<{ paragraphs: WordParagraph[]; tables: WordTable[] }> {
    const paras = ctx.document.body.paragraphs;
    paras.load('items/text,items/style,items/styleBuiltIn,items/isListItem,items/tableNestingLevel');
    const tables = ctx.document.body.tables;
    tables.load('items/values');
    await ctx.sync();
    const paragraphs: WordParagraph[] = [];
    let tableIndex = -1;
    let inTable = false;
    paras.items.forEach((p, index) => {
      const nested = p.tableNestingLevel > 0;
      if (nested && !inTable) tableIndex++;
      inTable = nested;
      paragraphs.push({
        index,
        text: p.text,
        style: p.style,
        headingLevel: headingLevelOf(String(p.styleBuiltIn)),
        isListItem: p.isListItem,
        ...(nested ? { tableIndex } : {}),
      });
    });
    return { paragraphs, tables: tables.items.map((t, index) => ({ index, values: t.values.map((r) => r.map(String)) })) };
  }

  async read(opts: { selectionOnly?: boolean } = {}): Promise<WordSnapshot> {
    return Word.run(async (ctx) => {
      const all = await this.loadAll(ctx);
      if (!opts.selectionOnly) return all;
      const sel = ctx.document.getSelection().paragraphs;
      sel.load('items/text');
      await ctx.sync();
      const texts = sel.items.map((p) => p.text);
      if (!texts.length) return { paragraphs: [], tables: [] };
      // Auswahl im Dokument wiederfinden (erste Stelle mit gleicher Absatzfolge)
      let start = 0;
      for (let i = 0; i + texts.length <= all.paragraphs.length; i++) {
        if (texts.every((t, k) => all.paragraphs[i + k]!.text === t)) {
          start = i;
          break;
        }
      }
      return { paragraphs: all.paragraphs.slice(start, start + texts.length).map((p) => ({ ...p, tableIndex: undefined })), tables: [] };
    });
  }

  async search(text: string, opts: { matchCase?: boolean; wholeWord?: boolean } = {}) {
    return Word.run(async (ctx) => {
      const { paragraphs } = await this.loadAll(ctx);
      const re = matcher(text, opts);
      let total = 0;
      const hits: number[] = [];
      for (const p of paragraphs) {
        const n = [...p.text.matchAll(re)].length;
        if (n) {
          total += n;
          hits.push(p.index);
        }
      }
      return { total, paragraphs: hits };
    });
  }

  async replace(find: string, replacement: string, opts: { all?: boolean; matchCase?: boolean; wholeWord?: boolean } = {}): Promise<number> {
    return Word.run(async (ctx) => {
      const found = ctx.document.body.search(find, { matchCase: !!opts.matchCase, matchWholeWord: !!opts.wholeWord });
      found.load('items');
      await ctx.sync();
      const items = opts.all === false ? found.items.slice(0, 1) : found.items;
      for (const r of items) r.insertText(replacement, 'Replace');
      await ctx.sync();
      return items.length;
    });
  }

  async insert(position: InsertPosition, blocks: WordBlock[]): Promise<void> {
    await Word.run(async (ctx) => {
      const body = ctx.document.body;
      type Anchor = Word.Paragraph | Word.Range | Word.Table | Word.Body;

      const addParagraph = (anchor: Anchor, block: Extract<WordBlock, { type: 'paragraph' }>, loc: 'After' | 'End' | 'Start'): Word.Paragraph => {
        const p = (anchor as Word.Paragraph).insertParagraph('', loc as any);
        p.styleBuiltIn = (STYLE_BY_BLOCK[block.style] ?? 'Normal') as any;
        for (const run of block.runs) {
          const r = p.insertText(run.text, 'End');
          r.font.bold = !!run.bold;
          r.font.italic = !!run.italic;
        }
        return p;
      };
      const addTable = (anchor: Anchor, rows: string[][], loc: 'After' | 'End' | 'Start'): Word.Table =>
        (anchor as Word.Paragraph).insertTable(rows.length, rows[0]?.length ?? 1, loc as any, rows);

      if (position.where === 'end' || position.where === 'start') {
        const loc = position.where === 'end' ? 'End' : 'Start';
        const ordered = position.where === 'end' ? blocks : [...blocks].reverse();
        for (const b of ordered) {
          if (b.type === 'table') addTable(body, b.rows, loc);
          else addParagraph(body, b, loc);
        }
      } else {
        let anchor: Anchor;
        if (position.where === 'selection') anchor = ctx.document.getSelection();
        else {
          const paras = body.paragraphs;
          paras.load('items');
          await ctx.sync();
          const target = paras.items[position.paragraph];
          if (!target) throw new Error(`Absatz ${position.paragraph} gibt es nicht (das Dokument hat ${paras.items.length} Absätze).`);
          anchor = target;
        }
        for (const b of blocks) {
          anchor = b.type === 'table' ? addTable(anchor, b.rows, 'After') : addParagraph(anchor, b, 'After');
        }
      }
      await ctx.sync();
    });
  }

  async comment(find: string, text: string, opts: { occurrence?: number } = {}): Promise<boolean> {
    return Word.run(async (ctx) => {
      const found = ctx.document.body.search(find, { matchCase: false });
      found.load('items');
      await ctx.sync();
      const target = found.items[(opts.occurrence ?? 1) - 1];
      if (!target) return false;
      target.insertComment(text);
      await ctx.sync();
      return true;
    });
  }

  async getTrackChanges(): Promise<TrackMode> {
    return Word.run(async (ctx) => {
      ctx.document.load('changeTrackingMode');
      await ctx.sync();
      return ctx.document.changeTrackingMode as TrackMode;
    });
  }

  async setTrackChanges(mode: TrackMode): Promise<void> {
    await Word.run(async (ctx) => {
      ctx.document.changeTrackingMode = mode as Word.ChangeTrackingMode;
      await ctx.sync();
    });
  }

  async getSelectionText(): Promise<string> {
    return Word.run(async (ctx) => {
      const sel = ctx.document.getSelection();
      sel.load('text');
      await ctx.sync();
      return sel.text;
    });
  }
}
