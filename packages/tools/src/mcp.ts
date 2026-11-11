import type { Tool, ToolKind } from '@bh/agent-core';
import type { GatewayClient, McpPromptInfo, McpResourceInfo, McpServerInfo, McpToolInfo } from '@bh/model-client';

function sanitize(s: string): string {
  return s.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40);
}

/** Erzeugt Werkzeuge für die Tools der MCP-Server, die das Gateway bereitstellt (plus McpResource). */
export async function createMcpTools(gateway: GatewayClient, servers: McpServerInfo[], opts: { defer?: boolean } = {}): Promise<Tool[]> {
  const out: Tool[] = [];
  await Promise.all(
    servers.map(async (srv) => {
      let tools: McpToolInfo[] = [];
      try {
        tools = (await gateway.mcpTools(srv.name)).tools;
      } catch {
        return;
      }
      for (const t of tools) {
        const annotations = (t as McpToolInfo & { annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } }).annotations;
        const kind: ToolKind = annotations?.readOnlyHint ? 'read' : annotations?.destructiveHint ? 'destructive' : 'write';
        out.push({
          deferred: opts.defer,
          name: `mcp__${sanitize(srv.name)}__${sanitize(t.name)}`,
          label: `${srv.name}: ${t.name}`,
          kind,
          description: `[${srv.name}] ${t.description || t.name}`,
          parameters: (t.inputSchema as Tool['parameters']) ?? { type: 'object', properties: {} },
          title: (i: Record<string, unknown>) => `${srv.name} · ${t.name}${Object.keys(i ?? {}).length ? ` (${Object.keys(i).join(', ')})` : ''}`,
          async preview(i: Record<string, unknown>) {
            return { type: 'text', text: `${srv.name} → ${t.name}\n${JSON.stringify(i, null, 2)}` };
          },
          async run(i: Record<string, unknown>, ctx) {
            const r = await gateway.mcpCall(srv.name, t.name, i ?? {}, ctx.signal);
            const images = r.content.filter((c) => c.type === 'image' && c.data).map((c) => `data:${c.mimeType ?? 'image/png'};base64,${c.data}`);
            const text = r.content
              .filter((c) => c.type === 'text')
              .map((c) => c.text ?? '')
              .join('\n');
            return { content: text || (images.length ? `(${images.length} Bild(er))` : '(leere Antwort)'), isError: !!r.isError, images: images.length ? images : undefined };
          },
        });
      }
    }),
  );
  // Ressourcen (Dokumente, Datensätze) der MCP-Server
  const resources = await listMcpResources(gateway, servers);
  if (resources.length) out.push(createMcpResourceTool(gateway, resources));
  return out;
}

export interface McpResourceEntry extends McpResourceInfo {
  server: string;
}

export async function listMcpResources(gateway: GatewayClient, servers: McpServerInfo[]): Promise<McpResourceEntry[]> {
  const all = await Promise.all(
    servers.map((s) =>
      gateway
        .mcpResources(s.name)
        .then((r) => r.resources.map((x) => ({ ...x, server: s.name })))
        .catch(() => [] as McpResourceEntry[]),
    ),
  );
  return all.flat();
}

export function createMcpResourceTool(gateway: GatewayClient, resources: McpResourceEntry[]): Tool<{ action: 'list' | 'read'; server?: string; uri?: string }> {
  return {
    name: 'McpResource',
    label: 'Firmensystem-Ressource',
    kind: 'read',
    description: `Listet oder liest Ressourcen angebundener Firmensysteme (MCP), z. B. Dokumente, Stammdaten, Berichte. action "list" (optional server) oder "read" mit server und uri. Bekannte Ressourcen: ${resources
      .slice(0, 30)
      .map((r) => `${r.server}:${r.uri}${r.name ? ` (${r.name})` : ''}`)
      .join(', ')}${resources.length > 30 ? ' …' : ''}`,
    parameters: {
      type: 'object',
      properties: { action: { type: 'string', enum: ['list', 'read'] }, server: { type: 'string' }, uri: { type: 'string' } },
      required: ['action'],
    },
    title: (i) => (i.action === 'read' ? `${i.server}: ${i.uri}` : `Ressourcen${i.server ? ` von ${i.server}` : ''}`),
    async run(i, ctx) {
      if (i.action === 'list') {
        const list = resources.filter((r) => !i.server || r.server === i.server);
        return { content: list.map((r) => `- ${r.server} · ${r.uri}${r.name ? ` — ${r.name}` : ''}${r.description ? `: ${r.description}` : ''}`).join('\n') || 'Keine Ressourcen.' };
      }
      if (!i.server || !i.uri) return { content: 'Für read sind server und uri nötig.', isError: true };
      const r = await gateway.mcpReadResource(i.server, i.uri, ctx.signal);
      const images = r.contents.filter((c) => c.blob && c.mimeType?.startsWith('image/')).map((c) => `data:${c.mimeType};base64,${c.blob}`);
      const text = r.contents.map((c) => c.text ?? (c.blob ? `(Binärinhalt ${c.mimeType ?? ''})` : '')).join('\n\n');
      return { content: text || '(leer)', images: images.length ? images : undefined };
    },
  };
}

/** MCP-Prompts als Slash-Befehle (/mcp__server__prompt) */
export interface McpPromptCommand {
  name: string;
  description: string;
  argumentHint?: string;
  server: string;
  prompt: McpPromptInfo;
}

export async function listMcpPromptCommands(gateway: GatewayClient, servers: McpServerInfo[]): Promise<McpPromptCommand[]> {
  const all = await Promise.all(
    servers.map((s) =>
      gateway
        .mcpPrompts(s.name)
        .then((r) =>
          r.prompts.map((p) => ({
            name: `mcp__${sanitize(s.name)}__${sanitize(p.name)}`,
            description: `[${s.name}] ${p.description ?? p.name}`,
            argumentHint: p.arguments?.map((a) => (a.required ? `<${a.name}>` : `[${a.name}]`)).join(' '),
            server: s.name,
            prompt: p,
          })),
        )
        .catch(() => [] as McpPromptCommand[]),
    ),
  );
  return all.flat();
}

/** Füllt einen MCP-Prompt mit Argumenten (Reihenfolge wie definiert) und liefert den Text für den Agenten */
export async function expandMcpPrompt(gateway: GatewayClient, cmd: McpPromptCommand, args: string): Promise<string> {
  const parts = args.match(/"[^"]*"|\S+/g)?.map((p) => p.replace(/^"|"$/g, '')) ?? [];
  const named: Record<string, string> = {};
  (cmd.prompt.arguments ?? []).forEach((a, i) => {
    if (parts[i] !== undefined) named[a.name] = i === (cmd.prompt.arguments!.length - 1) ? parts.slice(i).join(' ') : parts[i]!;
  });
  const r = await gateway.mcpGetPrompt(cmd.server, cmd.prompt.name, named);
  return r.messages.map((m) => m.content.text ?? '').filter(Boolean).join('\n\n');
}
