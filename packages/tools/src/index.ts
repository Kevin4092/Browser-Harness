import type { Tool } from '@bh/agent-core';
import { OfficeScriptTool } from './office-live.js';
import { CreateDocumentTool, OfficeEditTool, PdfFormFieldsTool, PdfFormFillTool } from './documents.js';
import { UnpackTool, ZipTool } from './archive.js';
import { BatchTool } from './batch.js';
import { ResearchTool } from './research/tool.js';
import { BROWSER_TOOLS } from './browser.js';
import { CalendarTool } from './calendar.js';
import { CompareTool } from './compare.js';
import { DrawImageTool } from './draw-image.js';
import { CopyTool, DeleteTool, EditTool, GlobTool, GrepTool, ListTool, MkdirTool, MoveTool, MultiEditTool, ReadTool, WriteTool } from './files.js';
import { InvoiceExportTool, InvoiceReadTool } from './invoices.js';
import { KnowledgeReadTool, KnowledgeSaveTool, KnowledgeSearchTool } from './knowledge.js';
import { AskTool, ExitPlanModeTool, MemoryTool, SkillTool, TaskTool, TodoTool, ToolSearchTool } from './meta.js';
import { MailMergeTool } from './mailmerge.js';
import { PdfExportTool } from './pdf-export.js';
import { PdfOcrTool } from './pdf-ocr.js';
import { PdfPagesTool } from './pdf-pages.js';
import { JobOutputTool, JobStopTool, PythonTool, ShellTool } from './code.js';
import { DocumentViewTool } from './office-look.js';
import { SlidesEditTool } from './slides.js';
import { NotebookEditTool } from './notebook.js';
import { GenerateImageTool } from './image.js';
import { SemanticSearchTool } from './search.js';
import { WebFetchTool, WebSearchTool } from './web.js';

export * from './files.js';
export * from './meta.js';
export * from './web.js';
export * from './code.js';
export * from './documents.js';
export * from './office-live.js';
export * from './office-look.js';
export * from './slides.js';
export * from './knowledge.js';
export * from './search.js';
export * from './mcp.js';
export * from './notebook.js';
export * from './image.js';
export * from './batch.js';
export * from './research/index.js';
export * from './browser.js';
export * from './calendar.js';
export * from './compare.js';
export * from './draw-image.js';
export * from './invoices.js';
export * from './pdf-export.js';
export * from './pdf-ocr.js';
export * from './mailmerge.js';
export * from './pdf-pages.js';
export * from './archive.js';
export * from './util.js';

export interface ToolFeatures {
  webSearch?: boolean;
  webFetch?: boolean;
  knowledge?: boolean;
  semanticSearch?: boolean;
  memory?: boolean;
  skills?: boolean;
  /** Bildgenerierung (Gateway meldet features.images) */
  images?: boolean;
  /** Browser auf dem Server (Gateway meldet features.serverBrowser) */
  serverBrowser?: boolean;
  /** Seltene Spezialwerkzeuge erst über ToolSearch nachladen (spart Prompt-Tokens bei lokalen Modellen) */
  deferSpecialists?: boolean;
}

/** Seltene Spezialwerkzeuge, die bei deferSpecialists erst über ToolSearch geladen werden */
export const SPECIALIST_TOOL_NAMES = new Set([
  'NotebookEdit',
  'PdfFormFields',
  'PdfFormFill',
  'PdfPages',
  'PdfOcr',
  'PdfExport',
  'MailMerge',
  'InvoiceRead',
  'InvoiceExport',
  'Calendar',
  'Compare',
  'Unpack',
  'Zip',
  'Batch',
]);

/**
 * Standard-Werkzeugsatz. Werkzeuge, deren Dienste fehlen, blenden sich über
 * isEnabled() selbst aus; mit features lassen sich Gateway-Funktionen abschalten.
 */
export function createDefaultTools(features: ToolFeatures = {}): Tool[] {
  const f = { webSearch: true, webFetch: true, knowledge: true, semanticSearch: true, memory: true, skills: true, ...features };
  const tools: Tool[] = [
    ReadTool,
    ListTool,
    GlobTool,
    GrepTool,
    EditTool,
    MultiEditTool,
    WriteTool,
    MoveTool,
    CopyTool,
    MkdirTool,
    DeleteTool,
    CreateDocumentTool,
    SlidesEditTool,
    DocumentViewTool,
    DrawImageTool,
    OfficeEditTool,
    OfficeScriptTool,
    PdfFormFieldsTool,
    PdfFormFillTool,
    PdfPagesTool,
    PdfOcrTool,
    PdfExportTool,
    MailMergeTool,
    InvoiceReadTool,
    InvoiceExportTool,
    CalendarTool,
    CompareTool,
    UnpackTool,
    ZipTool,
    NotebookEditTool,
    PythonTool,
    ShellTool,
    JobOutputTool,
    JobStopTool,
    TodoTool,
    AskTool,
    TaskTool,
    BatchTool,
    ResearchTool,
    ExitPlanModeTool,
    ToolSearchTool,
  ];
  if (f.skills) tools.push(SkillTool);
  if (f.memory) tools.push(MemoryTool);
  if (f.webSearch) tools.push(WebSearchTool);
  if (f.webFetch) tools.push(WebFetchTool);
  if (f.semanticSearch) tools.push(SemanticSearchTool);
  if (f.knowledge) tools.push(KnowledgeSearchTool, KnowledgeReadTool, KnowledgeSaveTool);
  if (features.images) tools.push(GenerateImageTool);
  if (features.serverBrowser) tools.push(...BROWSER_TOOLS);
  if (features.deferSpecialists) {
    return tools.map((t) => (SPECIALIST_TOOL_NAMES.has(t.name) ? { ...t, deferred: true } : t));
  }
  return tools;
}
