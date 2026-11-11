import type { Tool, ToolKind } from '@bh/agent-core';
import type { GatewayClient, McpServerInfo, McpToolInfo } from '@bh/model-client';

function sanitize(s: string): string {
  return s.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40);
}

/** Erzeugt Werkzeuge für die Tools der MCP-Server, die das Gateway bereitstellt. */
export async function createMcpTools(gateway: GatewayClient, servers: McpServerInfo[]): Promise<Tool[]> {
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
  return out;
}
