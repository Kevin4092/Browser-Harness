import type { ToolSpec } from '@bh/model-client';
import { createApp, type AppOptions } from '../src/app.js';
import { GATEWAY_DIR, resolveConfig } from '../src/config.js';

export function makeApp(raw: Record<string, any> = {}, deps: Omit<AppOptions, 'config'> = {}) {
  const config = resolveConfig(
    { dataDir: ':memory:', logRequests: false, testModel: { chunkDelayMs: 0 }, searxngUrl: undefined, ...raw },
    GATEWAY_DIR,
    { BH_SESSION_SECRET: 'x'.repeat(40), ...(raw.__env ?? {}) },
  );
  const { app, ctx, close } = createApp({ config, ...deps });
  const fetchImpl = ((url: any, init?: any) => app.request(url, init)) as typeof fetch;
  return { app, ctx, config, fetchImpl, close };
}

export const BASE = 'http://localhost';

export function tool(name: string): ToolSpec {
  return { type: 'function', function: { name, description: name, parameters: { type: 'object', properties: {} } } };
}

export const ALL_TOOLS = ['List', 'Glob', 'Grep', 'Read', 'Write', 'Edit', 'Delete', 'Todo', 'Ask', 'Python', 'Shell', 'WebSearch', 'CreateDocument', 'ExitPlanMode', 'Task'].map(tool);

export function post(app: ReturnType<typeof makeApp>['app'], path: string, body: unknown, headers: Record<string, string> = {}) {
  return app.request(`${BASE}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
}
