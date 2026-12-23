import { describe, expect, it } from 'vitest';
import { extractTextToolCalls, GatewayClient, OpenAIClient, parseToolArguments, ThinkSplitter } from '../src/index.js';

function sseResponse(chunks: unknown[]): Response {
  const body = chunks.map((c) => `data: ${typeof c === 'string' ? c : JSON.stringify(c)}\n\n`).join('');
  // in kleine, ungerade Stücke zerlegen, um den Parser zu prüfen
  const enc = new TextEncoder().encode(body);
  const stream = new ReadableStream({
    start(ctl) {
      for (let i = 0; i < enc.length; i += 7) ctl.enqueue(enc.slice(i, i + 7));
      ctl.close();
    },
  });
  return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
}

describe('ThinkSplitter', () => {
  it('trennt Denkprozess über Stückgrenzen', () => {
    const s = new ThinkSplitter();
    const parts = ['<thi', 'nk>ich über', 'lege</th', 'ink>Antwort', ' fertig'].map((c) => s.push(c));
    const f = s.flush();
    expect(parts.map((p) => p.text).join('') + f.text).toBe('Antwort fertig');
    expect(parts.map((p) => p.reasoning).join('') + f.reasoning).toBe('ich überlege');
  });
});

describe('Tool-Call-Fallbacks', () => {
  it('erkennt Hermes- und XML-Format im Text', () => {
    const a = extractTextToolCalls('Ich lese.<tool_call>{"name":"Read","arguments":{"path":"a.txt"}}</tool_call>');
    expect(a.text).toBe('Ich lese.');
    expect(a.calls[0]!.function.name).toBe('Read');
    expect(JSON.parse(a.calls[0]!.function.arguments)).toEqual({ path: 'a.txt' });
    const b = extractTextToolCalls('<tool_call><function=Grep><parameter=pattern>foo</parameter><parameter=head_limit>5</parameter></function></tool_call>');
    expect(JSON.parse(b.calls[0]!.function.arguments)).toEqual({ pattern: 'foo', head_limit: 5 });
    const open = extractTextToolCalls('Ich ändere es.<tool_call>\n<function=SlidesEdit>\n<parameter=path>\na.pptx\n</parameter>\n<parameter=replace>\n[{"slide": 1}]\n</parameter>\n</function>');
    expect(open.text).toBe('Ich ändere es.');
    expect(JSON.parse(open.calls[0]!.function.arguments)).toEqual({ path: 'a.pptx', replace: [{ slide: 1 }] });
    expect(extractTextToolCalls('Der Text <tool_call> steht so da.')).toEqual({ text: 'Der Text <tool_call> steht so da.', calls: [] });
  });
  it('repariert JSON', () => {
    expect(parseToolArguments('```json\n{"a":1}\n```')).toEqual({ ok: true, value: { a: 1 } });
    expect(parseToolArguments('{"a":1,}')).toEqual({ ok: true, value: { a: 1 } });
    expect(parseToolArguments('"{\\"a\\":2}"')).toEqual({ ok: true, value: { a: 2 } });
    expect(parseToolArguments('kaputt').ok).toBe(false);
  });
});

describe('OpenAIClient', () => {
  it('setzt gestreamte Tool-Calls, Text, Denken und Nutzung zusammen', async () => {
    let body: any;
    const client = new OpenAIClient({
      baseUrl: '/v1',
      model: 'qwen4',
      fetchImpl: (async (_url: string, init: RequestInit) => {
        body = JSON.parse(String(init.body));
        return sseResponse([
          { choices: [{ delta: { reasoning_content: 'hm' } }] },
          { choices: [{ delta: { content: 'Ich ' } }] },
          { choices: [{ delta: { content: 'suche.' } }] },
          { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'Gr', arguments: '{"pat' } }] } }] },
          { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'ep', arguments: 'tern":"x"}' } }] } }] },
          { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
          { choices: [], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, prompt_tokens_details: { cached_tokens: 80 } } },
          '[DONE]',
        ]);
      }) as unknown as typeof fetch,
    });
    const texts: string[] = [];
    const res = await client.chat({ messages: [{ role: 'user', content: 'hi' }], tools: [], thinking: false }, (e) => e.type === 'text' && texts.push(e.delta));
    expect(res.message.content).toBe('Ich suche.');
    expect(res.message.reasoning).toBe('hm');
    expect(res.message.tool_calls![0]!.function).toEqual({ name: 'Grep', arguments: '{"pattern":"x"}' });
    expect(res.finishReason).toBe('tool_calls');
    expect(res.usage!.cached_tokens).toBe(80);
    expect(texts.join('')).toBe('Ich suche.');
    expect(body.chat_template_kwargs).toEqual({ enable_thinking: false });
    expect(body.stream).toBe(true);
  });

  it('wiederholt bei 503 und meldet Warteschlange', async () => {
    let n = 0;
    const events: string[] = [];
    const client = new OpenAIClient({
      baseUrl: '/v1',
      model: 'm',
      fetchImpl: (async () => {
        if (n++ === 0) return new Response('busy', { status: 503 });
        return new Response(
          new TextEncoder().encode('event: queue\ndata: {"queue_position":2}\n\ndata: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n'),
        );
      }) as unknown as typeof fetch,
    });
    const origSetTimeout = globalThis.setTimeout;
    (globalThis as any).setTimeout = (fn: () => void) => origSetTimeout(fn, 0);
    try {
      const r = await client.chat({ messages: [] }, (e) => events.push(e.type));
      expect(r.message.content).toBe('ok');
      expect(events).toContain('retry');
      expect(events).toContain('queued');
    } finally {
      globalThis.setTimeout = origSetTimeout;
    }
  });

  it('wiederholt nicht bei 400', async () => {
    const client = new OpenAIClient({
      baseUrl: '/v1',
      model: 'm',
      fetchImpl: (async () => new Response(JSON.stringify({ error: { message: 'kaputt' } }), { status: 400 })) as unknown as typeof fetch,
    });
    await expect(client.chat({ messages: [] })).rejects.toThrow(/400: kaputt/);
  });
});

describe('GatewayClient und Nutzerwechsel', () => {
  it('nennt den Nutzer der Seite und meldet nur einen Wechsel, nicht jeden Konflikt', async () => {
    const seen: (string | undefined)[] = [];
    let type = 'user_changed';
    const g = new GatewayClient({
      fetchImpl: (async (_u: unknown, init: RequestInit) => {
        seen.push((init.headers as Record<string, string>)['X-BH-User']);
        return Response.json({ error: { message: 'x', type } }, { status: 409 });
      }) as unknown as typeof fetch,
    });
    let changed = 0;
    g.onUserChanged = () => changed++;
    await expect(g.config()).rejects.toThrow();
    g.setUser('partner:Jürgen');
    await expect(g.config()).rejects.toThrow();
    await expect(g.officeSave('1')).rejects.toThrow();
    type = 'gateway_error';
    await expect(g.config()).rejects.toThrow();
    expect(seen).toEqual([undefined, ...Array(3).fill('partner%3AJ%C3%BCrgen')]);
    expect(changed).toBe(3);
  });
});
