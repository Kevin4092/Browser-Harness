import type { Tool } from '@bh/agent-core';
import { CreateDocumentTool, PdfFormFieldsTool, PdfFormFillTool } from './documents.js';
import { DeleteTool, EditTool, GlobTool, GrepTool, ListTool, MkdirTool, MoveTool, MultiEditTool, ReadTool, WriteTool } from './files.js';
import { KnowledgeReadTool, KnowledgeSaveTool, KnowledgeSearchTool } from './knowledge.js';
import { AskTool, ExitPlanModeTool, MemoryTool, SkillTool, TaskTool, TodoTool } from './meta.js';
import { PythonTool, ShellTool } from './code.js';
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
export * from './util.js';

export interface ToolFeatures {
  webSearch?: boolean;
  webFetch?: boolean;
  knowledge?: boolean;
  semanticSearch?: boolean;
  memory?: boolean;
  skills?: boolean;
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
    MkdirTool,
    DeleteTool,
    CreateDocumentTool,
    PdfFormFieldsTool,
    PdfFormFillTool,
    PythonTool,
    ShellTool,
    TodoTool,
    AskTool,
    TaskTool,
    ExitPlanModeTool,
  ];
  if (f.skills) tools.push(SkillTool);
  if (f.memory) tools.push(MemoryTool);
  if (f.webSearch) tools.push(WebSearchTool);
  if (f.webFetch) tools.push(WebFetchTool);
  if (f.semanticSearch) tools.push(SemanticSearchTool);
  if (f.knowledge) tools.push(KnowledgeSearchTool, KnowledgeReadTool, KnowledgeSaveTool);
  return tools;
}
