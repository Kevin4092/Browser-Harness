import crypto from 'node:crypto';
import pg from 'pg';
import { afterAll } from 'vitest';
import type { ToolSpec } from '@bh/model-client';
import { createApp, type AppOptions } from '../src/app.js';
import { GATEWAY_DIR, resolveConfig } from '../src/config.js';

/**
 * Mit BH_TEST_DATABASE_URL=postgres://… laufen dieselben Tests gegen PostgreSQL, jede App in einem eigenen Schema
 * (mit dataDir: ein Schema je Ordner, damit ein "Neustart" dieselben Daten sieht). Die Schemas werden danach gelöscht.
 */
export const TEST_DB = process.env.BH_TEST_DATABASE_URL;
const schemas = new Set<string>();
const apps: ReturnType<typeof createApp>[] = [];

export function testSchema(dataDir?: string): string {
  const id = dataDir && dataDir !== ':memory:' ? crypto.createHash('sha256').update(dataDir).digest('hex').slice(0, 24) : crypto.randomBytes(12).toString('hex');
  const name = `t_${id}`;
  schemas.add(name);
  return name;
}

afterAll(async () => {
  if (!TEST_DB || !schemas.size) return;
  await Promise.all(apps.splice(0).map((a) => a.ctx.db.close()));
  const client = new pg.Client({ connectionString: TEST_DB });
  await client.connect();
  for (const s of schemas) await client.query(`DROP SCHEMA IF EXISTS ${s} CASCADE`);
  schemas.clear();
  await client.end();
});

export function makeApp(raw: Record<string, any> = {}, deps: Omit<AppOptions, 'config'> = {}) {
  const config = resolveConfig(
    {
      dataDir: ':memory:',
      logRequests: false,
      testModel: { chunkDelayMs: 0 },
      searxngUrl: undefined,
      ...(TEST_DB ? { database: { url: TEST_DB, schema: testSchema(raw.dataDir), poolMax: 3 } } : {}),
      ...raw,
    },
    GATEWAY_DIR,
    { BH_SESSION_SECRET: 'x'.repeat(40), ...(raw.__env ?? {}) },
  );
  const made = createApp({ config, ...deps });
  apps.push(made);
  const { app, ctx, services, close } = made;
  const fetchImpl = ((url: any, init?: any) => app.request(url, init)) as typeof fetch;
  return { app, ctx, services, config, fetchImpl, close };
}

export const BASE = 'http://localhost';

export function tool(name: string): ToolSpec {
  return { type: 'function', function: { name, description: name, parameters: { type: 'object', properties: {} } } };
}

export const ALL_TOOLS = ['List', 'Glob', 'Grep', 'Read', 'Write', 'Edit', 'Delete', 'Todo', 'Ask', 'Python', 'Shell', 'WebSearch', 'CreateDocument', 'ExitPlanMode', 'Task'].map(tool);

export function post(app: ReturnType<typeof makeApp>['app'], path: string, body: unknown, headers: Record<string, string> = {}) {
  return app.request(`${BASE}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
}
