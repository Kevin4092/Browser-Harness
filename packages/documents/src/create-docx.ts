import {
  AlignmentType, BorderStyle, Document, HeadingLevel, LevelFormat, Packer, Paragraph, ShadingType, Table, TableCell,
  TableRow, TextRun, WidthType,
} from 'docx';
import { parseMarkdown, type Block, type Run } from './markdown.js';

const MONO = 'Consolas';

function textRuns(runs: Run[], extra: { bold?: boolean; size?: number } = {}): TextRun[] {
  if (runs.length === 0) return [new TextRun({ text: '' })];
  return runs.map(
    (r) =>
      new TextRun({
        text: r.text,
        bold: r.bold || extra.bold || undefined,
        italics: r.italic || undefined,
        font: r.code ? MONO : undefined,
        size: extra.size ?? (r.code ? 20 : undefined),
        shading: r.code ? { type: ShadingType.CLEAR, fill: 'EEEEEE', color: 'auto' } : undefined,
      }),
  );
}

const HEADINGS = [
  HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3,
  HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6,
];

export async function createDocx(markdown: string, title?: string): Promise<Uint8Array> {
  const blocks = parseMarkdown(markdown);
  const children: (Paragraph | Table)[] = [];
  let listInstance = 0;

  if (title) children.push(new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun({ text: title })] }));

  const render = (b: Block) => {
    switch (b.type) {
      case 'heading':
        children.push(new Paragraph({ heading: HEADINGS[Math.min(5, b.level - 1)], children: textRuns(b.runs) }));
        break;
      case 'paragraph':
        children.push(new Paragraph({ spacing: { after: 120 }, children: textRuns(b.runs) }));
        break;
      case 'quote':
        children.push(
          new Paragraph({
            indent: { left: 567 },
            border: { left: { style: BorderStyle.SINGLE, size: 12, color: 'AAAAAA', space: 8 } },
            children: textRuns(b.runs.map((r) => ({ ...r, italic: true }))),
          }),
        );
        break;
      case 'hr':
        children.push(new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: '999999', space: 1 } }, children: [] }));
        break;
      case 'code':
        for (const l of b.lines.length ? b.lines : ['']) {
          children.push(
            new Paragraph({
              shading: { type: ShadingType.CLEAR, fill: 'F2F2F2', color: 'auto' },
              spacing: { after: 0 },
              children: [new TextRun({ text: l, font: MONO, size: 20 })],
            }),
          );
        }
        children.push(new Paragraph({ children: [] }));
        break;
      case 'list': {
        const instance = ++listInstance;
        for (const it of b.items) {
          children.push(
            new Paragraph({
              numbering: { reference: b.ordered ? 'num' : 'bullet', level: it.level, instance },
              children: textRuns(it.runs),
            }),
          );
        }
        break;
      }
      case 'table': {
        const cols = Math.max(b.header.length, ...b.rows.map((r) => r.length));
        const mk = (cells: Run[][], header: boolean) =>
          new TableRow({
            tableHeader: header,
            children: Array.from({ length: cols }, (_, i) =>
              new TableCell({
                width: { size: Math.floor(100 / cols), type: WidthType.PERCENTAGE },
                shading: header ? { type: ShadingType.CLEAR, fill: 'E7E6E6', color: 'auto' } : undefined,
                children: [new Paragraph({ children: textRuns(cells[i] ?? [], { bold: header }) })],
              }),
            ),
          });
        children.push(
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: [mk(b.header, true), ...b.rows.map((r) => mk(r, false))],
          }),
        );
        children.push(new Paragraph({ children: [] }));
        break;
      }
    }
  };
  for (const b of blocks) render(b);
  if (children.length === 0) children.push(new Paragraph({ children: [] }));

  const bulletLevels = [0, 1, 2, 3].map((level) => ({
    level,
    format: LevelFormat.BULLET,
    text: ['•', '–', '•', '–'][level],
    alignment: AlignmentType.LEFT,
    style: { paragraph: { indent: { left: 720 + level * 360, hanging: 360 } } },
  }));
  const numLevels = [0, 1, 2, 3].map((level) => ({
    level,
    format: LevelFormat.DECIMAL,
    text: `%${level + 1}.`,
    alignment: AlignmentType.LEFT,
    style: { paragraph: { indent: { left: 720 + level * 360, hanging: 360 } } },
  }));

  const doc = new Document({
    title,
    creator: 'Browser Harness',
    // Sonst prüft Word die Rechtschreibung auf Englisch
    styles: { default: { document: { run: { language: { value: 'de-DE' } } } } },
    numbering: { config: [{ reference: 'bullet', levels: bulletLevels }, { reference: 'num', levels: numLevels }] },
    sections: [{ children }],
  });
  return new Uint8Array(await Packer.toArrayBuffer(doc));
}
