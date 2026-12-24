/**
 * MCP-Proxy: das Gateway ist MCP-Client (Streamable HTTP, JSON-RPC 2.0) gegenüber den
 * konfigurierten Servern. Zugangsdaten der Server liegen nur hier, nie im Browser.
 */
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { McpToolInfo } from '@bh/model-client';
import type { McpServerConfig } from './config.js';
import type { AppEnv, Ctx } from './context.js';
import { errorBody } from './context.js';

const PROTOCOL_VERSION = '2025-06-18';

class McpError extends Error {
  constructor(message: string, public status = 502, public rpcCode?: number) {
    super(message);
  }
}

/** Liest JSON-RPC-Nachrichten aus einem SSE-Text. */
function parseSse(text: string): any[] {
  const out: any[] = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).replace(/^ /, ''))
      .join('\n');
    if (!data) continue;
    try {
      out.push(JSON.parse(data));
    } catch {
      /* ignorieren */
    }
  }
  return out;
}

class McpConnection {
  private sessionId?: string;
  private ready?: Promise<void>;
  private nextId = 1;

  constructor(
    private server: McpServerConfig,
    private doFetch: typeof fetch,
  ) {}

  private async post(message: object, expectId?: number): Promise<any> {
    const res = await this.doFetch(this.server.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': PROTOCOL_VERSION,
        ...this.server.headers,
        ...(this.sessionId ? { 'Mcp-Session-Id': this.sessionId } : {}),
      },
      body: JSON.stringify(message),
      signal: AbortSignal.timeout(60_000),
    });
    const sid = res.headers.get('mcp-session-id');
    if (sid) this.sessionId = sid;
    if (res.status === 404 && this.sessionId) throw new McpError('session-expired', 404);
    if (!res.ok) throw new McpError(`MCP-Server antwortete mit Status ${res.status}.`);
    if (expectId === undefined) {
      await res.body?.cancel().catch(() => undefined);
      return undefined;
    }
    const type = res.headers.get('content-type') ?? '';
    const text = await res.text();
    const messages = type.includes('text/event-stream') ? parseSse(text) : [JSON.parse(text)];
    const reply = messages.flat().find((m) => m && m.id === expectId && ('result' in m || 'error' in m));
    if (!reply) throw new McpError('MCP-Server lieferte keine passende Antwort.');
    if (reply.error) throw new McpError(`MCP-Fehler: ${reply.error.message ?? JSON.stringify(reply.error)}`, 502, reply.error.code);
    return reply.result;
  }

  private init(): Promise<void> {
    this.ready ??= (async () => {
      await this.post(
        {
          jsonrpc: '2.0',
          id: this.nextId++,
          method: 'initialize',
          params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'browser-harness-gateway', version: '0.1.0' } },
        },
        this.nextId - 1,
      );
      await this.post({ jsonrpc: '2.0', method: 'notifications/initialized' });
    })().catch((e) => {
      this.ready = undefined;
      throw e;
    });
    return this.ready;
  }

  async rpc(method: string, params: object, retry = true): Promise<any> {
    try {
      await this.init();
      const id = this.nextId++;
      return await this.post({ jsonrpc: '2.0', id, method, params }, id);
    } catch (e) {
      if (e instanceof McpError && e.message === 'session-expired' && retry) {
        this.sessionId = undefined;
        this.ready = undefined;
        return this.rpc(method, params, false);
      }
      if (e instanceof McpError && e.message === 'session-expired') throw new McpError('Die MCP-Sitzung ist abgelaufen.');
      throw e;
    }
  }
}

export function mcpRoutes(ctx: Ctx): Hono<AppEnv> {
  const r = new Hono<AppEnv>();
  // An den Eintrag gebunden: Ändert ihn die Verwaltung, entsteht eine neue Verbindung
  const conns = new WeakMap<McpServerConfig, McpConnection>();
  const conn = (name: string): McpConnection | undefined => {
    const s = ctx.config.mcpServers.find((x) => x.name === name);
    if (!s) return undefined;
    let c = conns.get(s);
    if (!c) conns.set(s, (c = new McpConnection(s, ctx.fetch)));
    return c;
  };
  const limit = bodyLimit({ maxSize: ctx.config.limits.jsonBodyBytes, onError: (c) => c.json(errorBody('Die Anfrage ist zu groß.'), 413) });
  const handle = (e: unknown, c: any) => {
    ctx.metrics.inc('bh_mcp_errors_total', 'Fehlgeschlagene MCP-Aufrufe');
    if (e instanceof McpError) return c.json(errorBody(e.message), e.status === 404 ? 502 : e.status);
    return c.json(errorBody('Der MCP-Server ist nicht erreichbar.'), 502);
  };

  r.post('/:server/tools/list', limit, async (c) => {
    const mc = conn(c.req.param('server'));
    if (!mc) return c.json(errorBody('Unbekannter MCP-Server.'), 404);
    try {
      const tools: McpToolInfo[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 10; page++) {
        const res = await mc.rpc('tools/list', cursor ? { cursor } : {});
        for (const t of res.tools ?? []) {
          tools.push({ name: String(t.name), description: String(t.description ?? ''), inputSchema: t.inputSchema ?? { type: 'object', properties: {} } });
        }
        cursor = res.nextCursor;
        if (!cursor) break;
      }
      return c.json({ tools });
    } catch (e) {
      return handle(e, c);
    }
  });

  r.post('/:server/tools/call', limit, async (c) => {
    const mc = conn(c.req.param('server'));
    if (!mc) return c.json(errorBody('Unbekannter MCP-Server.'), 404);
    let body: any;
    try {
      body = await c.req.json();
    } catch {
      return c.json(errorBody('Ungültiges JSON.'), 400);
    }
    if (typeof body?.name !== 'string' || !body.name) return c.json(errorBody('"name" fehlt.'), 400);
    try {
      const res = await mc.rpc('tools/call', { name: body.name, arguments: body.arguments ?? {} });
      const content = (Array.isArray(res.content) ? res.content : []).map((i: any) => {
        if (i.type === 'text') return { type: 'text', text: String(i.text ?? '') };
        if (i.type === 'image') return { type: 'image', data: String(i.data ?? ''), mimeType: String(i.mimeType ?? 'image/png') };
        if (i.type === 'resource') return { type: 'text', text: String(i.resource?.text ?? JSON.stringify(i.resource ?? {})) };
        return { type: 'text', text: JSON.stringify(i) };
      });
      return c.json({ content, ...(res.isError ? { isError: true } : {}) });
    } catch (e) {
      return handle(e, c);
    }
  });

  /** Seitenweise Liste holen; Server ohne die Funktion (Methode unbekannt) liefern eine leere Liste. */
  async function listAll(mc: McpConnection, method: string, key: string, map: (x: any) => unknown): Promise<unknown[]> {
    const items: unknown[] = [];
    let cursor: string | undefined;
    try {
      for (let page = 0; page < 10; page++) {
        const res = await mc.rpc(method, cursor ? { cursor } : {});
        for (const x of res[key] ?? []) items.push(map(x));
        cursor = res.nextCursor;
        if (!cursor) break;
      }
    } catch (e) {
      if (!(e instanceof McpError && e.rpcCode === -32601)) throw e;
    }
    return items;
  }
  const str = (v: unknown) => (typeof v === 'string' ? v : undefined);

  r.post('/:server/resources/list', limit, async (c) => {
    const mc = conn(c.req.param('server'));
    if (!mc) return c.json(errorBody('Unbekannter MCP-Server.'), 404);
    try {
      const resources = await listAll(mc, 'resources/list', 'resources', (x) => ({ uri: String(x.uri), name: String(x.name ?? x.uri), ...(str(x.description) ? { description: x.description } : {}), ...(str(x.mimeType) ? { mimeType: x.mimeType } : {}) }));
      return c.json({ resources });
    } catch (e) {
      return handle(e, c);
    }
  });

  r.post('/:server/resources/read', limit, async (c) => {
    const mc = conn(c.req.param('server'));
    if (!mc) return c.json(errorBody('Unbekannter MCP-Server.'), 404);
    const body: any = await c.req.json().catch(() => null);
    if (typeof body?.uri !== 'string' || !body.uri) return c.json(errorBody('"uri" fehlt.'), 400);
    try {
      const res = await mc.rpc('resources/read', { uri: body.uri });
      const contents = (res.contents ?? []).map((x: any) => ({ uri: String(x.uri ?? body.uri), ...(str(x.mimeType) ? { mimeType: x.mimeType } : {}), ...(typeof x.text === 'string' ? { text: x.text } : {}), ...(typeof x.blob === 'string' ? { blob: x.blob } : {}) }));
      return c.json({ contents });
    } catch (e) {
      return handle(e, c);
    }
  });

  r.post('/:server/prompts/list', limit, async (c) => {
    const mc = conn(c.req.param('server'));
    if (!mc) return c.json(errorBody('Unbekannter MCP-Server.'), 404);
    try {
      const prompts = await listAll(mc, 'prompts/list', 'prompts', (x) => ({
        name: String(x.name),
        ...(str(x.description) ? { description: x.description } : {}),
        ...(Array.isArray(x.arguments) ? { arguments: x.arguments.map((a: any) => ({ name: String(a.name), ...(str(a.description) ? { description: a.description } : {}), ...(a.required ? { required: true } : {}) })) } : {}),
      }));
      return c.json({ prompts });
    } catch (e) {
      return handle(e, c);
    }
  });

  r.post('/:server/prompts/get', limit, async (c) => {
    const mc = conn(c.req.param('server'));
    if (!mc) return c.json(errorBody('Unbekannter MCP-Server.'), 404);
    const body: any = await c.req.json().catch(() => null);
    if (typeof body?.name !== 'string' || !body.name) return c.json(errorBody('"name" fehlt.'), 400);
    try {
      const res = await mc.rpc('prompts/get', { name: body.name, arguments: body.arguments ?? {} });
      const messages = (res.messages ?? []).map((m: any) => ({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: m.content?.type === 'text' ? { type: 'text', text: String(m.content.text ?? '') } : { type: 'text', text: m.content?.resource?.text ?? JSON.stringify(m.content ?? {}) },
      }));
      return c.json({ ...(str(res.description) ? { description: res.description } : {}), messages });
    } catch (e) {
      return handle(e, c);
    }
  });

  return r;
}
