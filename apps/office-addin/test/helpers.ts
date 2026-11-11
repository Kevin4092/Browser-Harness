import type { Tool, ToolContext, ToolResult } from '@bh/agent-core';
import { MemoryFs } from '@bh/fs';
import { profileFor } from '@bh/model-client';
import { autoHost, JobManager, Workspace } from '@bh/agent-core';

export function fakeContext(): ToolContext {
  const fs = new MemoryFs('Notizen');
  return {
    fs,
    workspace: new Workspace(fs),
    services: {},
    profile: profileFor('testmodell'),
    mode: 'auto',
    signal: new AbortController().signal,
    host: autoHost,
    callId: 'c1',
    emit() {},
    todos: { get: () => [], set() {} },
    setMode() {},
    isSubagent: false,
    jobs: new JobManager(),
    deferred: { list: () => [], activate() {} },
  };
}

export function byName(tools: Tool[], name: string): Tool {
  const t = tools.find((x) => x.name === name);
  if (!t) throw new Error(`Werkzeug ${name} fehlt: ${tools.map((x) => x.name).join(', ')}`);
  return t;
}

export async function run(tools: Tool[], name: string, input: Record<string, unknown> = {}): Promise<ToolResult> {
  const t = byName(tools, name);
  const ctx = fakeContext();
  const err = await t.validate?.(input, ctx);
  if (err) return { content: err, isError: true };
  return t.run(input, ctx);
}

export async function preview(tools: Tool[], name: string, input: Record<string, unknown>) {
  return byName(tools, name).preview!(input, fakeContext());
}
