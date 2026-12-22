import type { Tool } from '@bh/agent-core';
import { CreateDocumentTool, OfficeEditTool, PdfFormFieldsTool, PdfFormFillTool } from './documents.js';
import { UnpackTool, ZipTool } from './archive.js';
import { CompareTool } from './compare.js';
import { CopyTool, DeleteTool, EditTool, GlobTool, GrepTool, ListTool, MkdirTool, MoveTool, MultiEditTool, ReadTool, WriteTool } from './files.js';
import { KnowledgeReadTool, KnowledgeSaveTool, KnowledgeSearchTool } from './knowledge.js';
import { AskTool, ExitPlanModeTool, MemoryTool, SkillTool, TaskTool, TodoTool, ToolSearchTool } from './meta.js';
import { MailMergeTool } from './mailmerge.js';
import { PdfPagesTool } from './pdf-pages.js';
import { JobOutputTool, JobStopTool, PythonTool, ShellTool } from './code.js';
import { NotebookEditTool } from './notebook.js';
import { GenerateImageTool } from './image.js';
import { SemanticSearchTool } from './search.js';
import { WebFetchTool, WebSearchTool } from './web.js';

export * from './files.js';
export * from './meta.js';
export * from './web.js';
export * from './code.js';
export * from './documents.js';
export * from './knowledge.js';
export * from './search.js';
export * from './mcp.js';
export * from './notebook.js';
export * from './image.js';
export * from './compare.js';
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
}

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
    OfficeEditTool,
    PdfFormFieldsTool,
    PdfFormFillTool,
    PdfPagesTool,
    MailMergeTool,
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
  return tools;
}
