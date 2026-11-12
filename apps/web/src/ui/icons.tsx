import {
  ArrowsLeftRight,
  Books,
  BookOpenText,
  Code,
  FileDoc,
  FilePlus,
  FileText,
  FolderOpen,
  FolderPlus,
  Globe,
  type Icon,
  LinkSimple,
  ListChecks,
  MagnifyingGlass,
  MapTrifold,
  Notebook,
  PencilSimple,
  Plug,
  Question,
  Signature,
  TerminalWindow,
  Trash,
  UsersThree,
  Wrench,
  Toolbox,
  ImageSquare,
  Gauge,
  Files,
  FileXls,
  FilePdf,
  FileImage,
  FileCsv,
  FilePpt,
  File,
} from '@phosphor-icons/react';
import type { ToolIcon } from '../state/tool-describe';

export const TOOL_ICONS: Record<ToolIcon, Icon> = {
  read: FileText,
  list: FolderOpen,
  find: Files,
  search: MagnifyingGlass,
  edit: PencilSimple,
  write: FilePlus,
  move: ArrowsLeftRight,
  mkdir: FolderPlus,
  delete: Trash,
  document: FileDoc,
  form: Signature,
  python: Code,
  shell: TerminalWindow,
  todo: ListChecks,
  ask: Question,
  task: UsersThree,
  plan: MapTrifold,
  skill: BookOpenText,
  memory: Notebook,
  web: Globe,
  fetch: LinkSimple,
  knowledge: Books,
  mcp: Plug,
  toolsearch: Toolbox,
  job: Gauge,
  image: ImageSquare,
  other: Wrench,
};

/** Icon passend zur Dateiendung */
export function fileIcon(name: string): Icon {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  if (['xlsx', 'xls', 'xlsm', 'ods'].includes(ext)) return FileXls;
  if (ext === 'csv' || ext === 'tsv') return FileCsv;
  if (ext === 'pdf') return FilePdf;
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'tif', 'tiff', 'heic'].includes(ext)) return FileImage;
  if (['docx', 'doc', 'odt', 'rtf'].includes(ext)) return FileDoc;
  if (['pptx', 'ppt', 'odp'].includes(ext)) return FilePpt;
  if (['txt', 'md', 'markdown', 'log', 'json', 'xml', 'html', 'htm', 'eml', 'msg'].includes(ext)) return FileText;
  return File;
}
