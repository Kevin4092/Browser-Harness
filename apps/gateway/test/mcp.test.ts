import { GatewayClient } from '@bh/model-client';
import { describe, expect, it } from 'vitest';
import { BASE, makeApp, post } from './helpers.js';

describe('MCP-Proxy', () => {
  function fakeServer(mode: 'json' | 'sse') {
    const seen: { method: string; session: string | null; auth: string | null }[] = [];
    const fetchFn = (async (_url: any, init: any) => {
      const msg = JSON.parse(init.body);
      const h = new Headers(init.headers);
      seen.push({ method: msg.method, session: h.get('mcp-session-id'), auth: h.get('authorization') });
      if (msg.method === 'notifications/initialized') return new Response(null, { status: 202 });
      let result: any;
      const headers: Record<string, string> = {};
      if (msg.method === 'initialize') {
        result = { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'fake', version: '1' } };
        headers['Mcp-Session-Id'] = 'sitzung-1';
      } else if (msg.method === 'tools/list') {
        result = { tools: [{ name: 'suche', description: 'Sucht', inputSchema: { type: 'object', properties: { q: { type: 'string' } } } }] };
      } else if (msg.method === 'tools/call') {
        result = { content: [{ type: 'text', text: `Treffer für ${msg.params.arguments.q}` }] };
      }
      const rpc = { jsonrpc: '2.0', id: msg.id, result };
      if (mode === 'sse' && msg.method !== 'initialize') {
        const body = `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress', params: {} })}\n\nevent: message\ndata: ${JSON.stringify(rpc)}\n\n`;
        return new Response(body, { headers: { ...headers, 'Content-Type': 'text/event-stream' } });
      }
      return new Response(JSON.stringify(rpc), { headers: { ...headers, 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    return { seen, fetchFn };
  }

  for (const mode of ['json', 'sse'] as const) {
    it(`listet und ruft Werkzeuge (${mode})`, async () => {
      const srv = fakeServer(mode);
      const m = makeApp({ mcpServers: [{ name: 'wiki', description: 'Wiki', url: 'http://mcp.test/mcp', headers: { Authorization: 'Bearer t0k' } }] }, { fetch: srv.fetchFn });
      const gw = new GatewayClient({ baseUrl: BASE, fetchImpl: m.fetchImpl });
      const { tools } = await gw.mcpTools('wiki');
      expect(tools).toEqual([{ name: 'suche', description: 'Sucht', inputSchema: { type: 'object', properties: { q: { type: 'string' } } } }]);
      const res = await gw.mcpCall('wiki', 'suche', { q: 'Urlaub' });
      expect(res.content).toEqual([{ type: 'text', text: 'Treffer für Urlaub' }]);
      expect(srv.seen.map((s) => s.method)).toEqual(['initialize', 'notifications/initialized', 'tools/list', 'tools/call']);
      expect(srv.seen[0]!.session).toBeNull();
      expect(srv.seen.slice(1).every((s) => s.session === 'sitzung-1')).toBe(true); // Sitzungskennung wird gemerkt
      expect(srv.seen.every((s) => s.auth === 'Bearer t0k')).toBe(true);
    });
  }

  it('unbekannter Server → 404, fehlender Werkzeugname → 400', async () => {
    const m = makeApp({ mcpServers: [{ name: 'wiki', description: '', url: 'http://mcp.test/mcp' }] }, { fetch: fakeServer('json').fetchFn });
    expect((await post(m.app, '/api/mcp/nix/tools/list', {})).status).toBe(404);
    expect((await post(m.app, '/api/mcp/wiki/tools/call', {})).status).toBe(400);
  });

  it('Ressourcen und Prompts', async () => {
    const seen: string[] = [];
    const fetchFn = (async (_u: any, init: any) => {
      const msg = JSON.parse(init.body);
      seen.push(msg.method);
      if (msg.method === 'notifications/initialized') return new Response(null, { status: 202 });
      const rpc = (result: any) => new Response(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }), { headers: { 'Content-Type': 'application/json' } });
      switch (msg.method) {
        case 'initialize':
          return rpc({ protocolVersion: '2025-06-18', capabilities: {} });
        case 'resources/list':
          return rpc({ resources: [{ uri: 'wiki://urlaub', name: 'Urlaubsregel', mimeType: 'text/markdown', description: 'HR' }] });
        case 'resources/read':
          return rpc({ contents: [{ uri: msg.params.uri, mimeType: 'text/markdown', text: '# Urlaub' }] });
        case 'prompts/list':
          return rpc({ prompts: [{ name: 'zusammenfassung', description: 'Fasst zusammen', arguments: [{ name: 'thema', required: true }] }] });
        case 'prompts/get':
          return rpc({ description: 'Prompt', messages: [{ role: 'user', content: { type: 'text', text: `Fasse ${msg.params.arguments.thema} zusammen` } }] });
        default:
          return new Response(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } }));
      }
    }) as typeof fetch;
    const m = makeApp({ mcpServers: [{ name: 'wiki', description: '', url: 'http://mcp.test/mcp' }] }, { fetch: fetchFn });
    const gw = new GatewayClient({ baseUrl: BASE, fetchImpl: m.fetchImpl });
    expect((await gw.mcpResources('wiki')).resources).toEqual([{ uri: 'wiki://urlaub', name: 'Urlaubsregel', description: 'HR', mimeType: 'text/markdown' }]);
    expect((await gw.mcpReadResource('wiki', 'wiki://urlaub')).contents).toEqual([{ uri: 'wiki://urlaub', mimeType: 'text/markdown', text: '# Urlaub' }]);
    expect((await gw.mcpPrompts('wiki')).prompts).toEqual([{ name: 'zusammenfassung', description: 'Fasst zusammen', arguments: [{ name: 'thema', required: true }] }]);
    const p = await gw.mcpGetPrompt('wiki', 'zusammenfassung', { thema: 'Urlaub' });
    expect(p.messages[0]).toEqual({ role: 'user', content: { type: 'text', text: 'Fasse Urlaub zusammen' } });
    expect(seen.filter((x) => x === 'initialize')).toHaveLength(1);
    expect((await post(m.app, '/api/mcp/wiki/resources/read', {})).status).toBe(400);
    expect((await post(m.app, '/api/mcp/nix/prompts/list', {})).status).toBe(404);
  });

  it('Server ohne Ressourcen-Unterstützung liefert leere Liste', async () => {
    const fetchFn = (async (_u: any, init: any) => {
      const msg = JSON.parse(init.body);
      if (msg.method === 'notifications/initialized') return new Response(null, { status: 202 });
      if (msg.method === 'initialize') return Response.json({ jsonrpc: '2.0', id: msg.id, result: {} });
      return Response.json({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } });
    }) as typeof fetch;
    const m = makeApp({ mcpServers: [{ name: 'x', description: '', url: 'http://mcp.test/mcp' }] }, { fetch: fetchFn });
    const gw = new GatewayClient({ baseUrl: BASE, fetchImpl: m.fetchImpl });
    expect((await gw.mcpResources('x')).resources).toEqual([]);
    expect((await gw.mcpPrompts('x')).prompts).toEqual([]);
  });
});
