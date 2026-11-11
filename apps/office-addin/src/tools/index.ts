import type { Tool } from '@bh/agent-core';
import type { OfficeHost } from '../office/host.js';
import { createExcelTools } from './excel.js';
import { createOutlookTools } from './outlook.js';
import { createPowerPointTools } from './powerpoint.js';
import { createWordTools } from './word.js';

export * from './common.js';
export { createWordTools, snapshotToText } from './word.js';
export { createExcelTools } from './excel.js';
export { createPowerPointTools } from './powerpoint.js';
export { createOutlookTools } from './outlook.js';
export { markdownToBlocks, blocksToMarkdown, parseInline } from './markdown.js';

/** Host-Werkzeuge passend zum Office-Programm */
export function createHostTools(host: OfficeHost, docName: string): Tool[] {
  const env = { docName };
  switch (host.kind) {
    case 'word':
      return createWordTools(host, env);
    case 'excel':
      return createExcelTools(host, env);
    case 'powerpoint':
      return createPowerPointTools(host, env);
    case 'outlook':
      return createOutlookTools(host, env);
  }
}
