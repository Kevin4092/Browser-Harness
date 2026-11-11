import {
  ArrowBendUpLeft,
  ArrowsLeftRight,
  BookBookmark,
  Books,
  ChartBar,
  ChatCircleText,
  Envelope,
  EnvelopeOpen,
  FilePlus,
  Gear,
  Globe,
  ListChecks,
  MagnifyingGlass,
  Notebook,
  PaintBrush,
  PencilSimple,
  PencilSimpleLine,
  Presentation,
  Question,
  Rows,
  Table,
  TextIndent,
  TreeStructure,
  BookOpenText,
  type Icon,
} from '@phosphor-icons/react';

const ICONS: Record<string, Icon> = {
  WordRead: BookOpenText,
  WordSearch: MagnifyingGlass,
  WordReplace: ArrowsLeftRight,
  WordInsert: TextIndent,
  WordComment: ChatCircleText,
  WordTrackChanges: PencilSimpleLine,
  ExcelSheets: Rows,
  ExcelRead: Table,
  ExcelSelection: Table,
  ExcelWrite: PencilSimple,
  ExcelAddSheet: FilePlus,
  ExcelFormat: PaintBrush,
  ExcelChart: ChartBar,
  PptRead: Presentation,
  PptAddSlide: FilePlus,
  PptReplaceText: ArrowsLeftRight,
  MailRead: EnvelopeOpen,
  MailDraftReply: ArrowBendUpLeft,
  MailInsert: Envelope,
  WebSearch: Globe,
  WebFetch: Globe,
  Todo: ListChecks,
  Ask: Question,
  Skill: BookBookmark,
  Memory: Notebook,
  KnowledgeSearch: Books,
  KnowledgeRead: Books,
  KnowledgeSave: Books,
  Task: TreeStructure,
};

export function toolIcon(name: string): Icon {
  return ICONS[name] ?? Gear;
}

/** Zerlegt "Liest Angebot.docx" in Verb und fett gesetztes Objekt */
export function splitTitle(title: string): { verb: string; object: string } {
  const i = title.indexOf(' ');
  return i < 0 ? { verb: title, object: '' } : { verb: title.slice(0, i), object: title.slice(i + 1) };
}

export function formatDuration(ms?: number): string {
  if (ms === undefined) return '';
  return ms < 950 ? `${Math.max(1, Math.round(ms / 10) * 10)} ms` : `${(ms / 1000).toFixed(1).replace('.', ',')} s`;
}
