import { extractTextToolCalls, newToolCallId, ThinkSplitter } from './qwen.js';
import { readSse } from './sse.js';
import type { ChatMessage, ChatRequest, ChatResponse, FinishReason, ModelClient, ModelProfile, StreamEvent, ToolCall, Usage } from './types.js';

export interface OpenAIClientOptions {
  /** z. B. "/v1" (über das Gateway) oder "http://gpu-server:8000/v1" */
  baseUrl: string;
  model: string;
  profile?: ModelProfile;
  /** Zusätzliche Header, z. B. Authorization */
  headers?: () => Record<string, string> | Promise<Record<string, string>>;
  /** Cookies mitsenden (Gateway-Sitzung) */
  credentials?: RequestCredentials;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
}

export class ModelError extends Error {
  constructor(
    message: string,
    public status?: number,
    public retryable = false,
  ) {
    super(message);
    this.name = 'ModelError';
  }
}

/** OpenAI-kompatibler Chat-Client (vLLM, SGLang, llama.cpp, Ollama, Gateway). */
export class OpenAIClient implements ModelClient {
  constructor(private opts: OpenAIClientOptions) {}

  get model(): string {
    return this.opts.model;
  }

  async chat(req: ChatRequest, onEvent?: (e: StreamEvent) => void): Promise<ChatResponse> {
    const maxRetries = this.opts.maxRetries ?? 4;
    let attempt = 0;
    while (true) {
      try {
        return await this.once(req, onEvent);
      } catch (e) {
        if (req.signal?.aborted) throw e;
        const err = e instanceof ModelError ? e : new ModelError(String((e as Error)?.message ?? e), undefined, true);
        if (!err.retryable || attempt >= maxRetries) throw err;
        attempt++;
        const delayMs = Math.min(30_000, 1000 * 2 ** (attempt - 1)) + Math.random() * 300;
        onEvent?.({ type: 'retry', attempt, delayMs, reason: err.message });
        await sleep(delayMs, req.signal);
      }
    }
  }

  private async once(req: ChatRequest, onEvent?: (e: StreamEvent) => void): Promise<ChatResponse> {
    const profile = this.opts.profile;
    const body: Record<string, unknown> = {
      model: req.model ?? this.opts.model,
      messages: req.messages.map(toWire),
      stream: true,
      stream_options: { include_usage: true },
      temperature: req.temperature ?? profile?.temperature,
      top_p: req.top_p ?? profile?.topP,
      max_tokens: req.max_tokens ?? profile?.maxOutputTokens,
    };
    if (req.tools?.length) {
      body.tools = req.tools;
      body.tool_choice = 'auto';
      body.parallel_tool_calls = true;
    }
    const thinking = req.thinking ?? profile?.thinking;
    if (thinking !== undefined) body.chat_template_kwargs = { enable_thinking: thinking };

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      ...(await this.opts.headers?.()),
    };
    if (req.priority) headers['X-BH-Priority'] = req.priority;

    const f = this.opts.fetchImpl ?? fetch;
    let res: Response;
    try {
      res = await f(`${this.opts.baseUrl.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: req.signal,
        credentials: this.opts.credentials ?? 'include',
      });
    } catch (e) {
      if (req.signal?.aborted) throw e;
      throw new ModelError(`Modellserver nicht erreichbar: ${(e as Error).message}`, undefined, true);
    }
    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => '');
      let msg = text;
      try {
        msg = JSON.parse(text)?.error?.message ?? text;
      } catch {
        /* Text */
      }
      const retryable = res.status === 429 || res.status >= 500;
      throw new ModelError(`Modellfehler ${res.status}: ${msg.slice(0, 500)}`, res.status, retryable);
    }

    const splitter = new ThinkSplitter();
    let text = '';
    let reasoning = '';
    let finishReason: FinishReason = 'stop';
    let usage: Usage | undefined;
    const calls = new Map<number, ToolCall>();

    for await (const { event, data } of readSse(res.body, req.signal)) {
      if (data === '[DONE]') break;
      let chunk: any;
      try {
        chunk = JSON.parse(data);
      } catch {
        continue;
      }
      if (event === 'queue' || chunk.queue_position !== undefined) {
        onEvent?.({ type: 'queued', position: chunk.queue_position ?? 0 });
        continue;
      }
      if (chunk.error) throw new ModelError(chunk.error.message ?? 'Unbekannter Fehler im Strom', undefined, true);
      if (chunk.usage) {
        usage = {
          prompt_tokens: chunk.usage.prompt_tokens ?? 0,
          completion_tokens: chunk.usage.completion_tokens ?? 0,
          total_tokens: chunk.usage.total_tokens ?? 0,
          cached_tokens: chunk.usage.prompt_tokens_details?.cached_tokens,
        };
      }
      const choice = chunk.choices?.[0];
      if (!choice) continue;
      const delta = choice.delta ?? {};
      const rc = delta.reasoning_content ?? delta.reasoning;
      if (rc) {
        reasoning += rc;
        onEvent?.({ type: 'reasoning', delta: rc });
      }
      if (delta.content) {
        const part = splitter.push(delta.content);
        if (part.reasoning) {
          reasoning += part.reasoning;
          onEvent?.({ type: 'reasoning', delta: part.reasoning });
        }
        if (part.text) {
          text += part.text;
          onEvent?.({ type: 'text', delta: part.text });
        }
      }
      for (const tc of delta.tool_calls ?? []) {
        const index = tc.index ?? 0;
        let call = calls.get(index);
        if (!call) {
          call = { id: tc.id || newToolCallId(), type: 'function', function: { name: '', arguments: '' } };
          calls.set(index, call);
        }
        if (tc.id) call.id = tc.id;
        if (tc.function?.name) call.function.name += tc.function.name;
        if (tc.function?.arguments) call.function.arguments += tc.function.arguments;
        onEvent?.({ type: 'tool_call', index, id: tc.id, name: tc.function?.name, argumentsDelta: tc.function?.arguments });
      }
      if (choice.finish_reason) finishReason = choice.finish_reason as FinishReason;
    }
    const rest = splitter.flush();
    text += rest.text;
    reasoning += rest.reasoning;

    let toolCalls = [...calls.entries()].sort(([a], [b]) => a - b).map(([, c]) => c).filter((c) => c.function.name);
    // Fallback: Tool-Calls im Text
    if (!toolCalls.length && text.includes('<tool_call>')) {
      const ex = extractTextToolCalls(text);
      text = ex.text;
      toolCalls = ex.calls;
    }
    if (toolCalls.length) finishReason = 'tool_calls';

    const message: ChatMessage = { role: 'assistant', content: text || null };
    if (toolCalls.length) message.tool_calls = toolCalls;
    if (reasoning) message.reasoning = reasoning;
    return { message, finishReason, usage };
  }
}

/** Entfernt interne Felder (reasoning) für die Übertragung. */
export function toWire(m: ChatMessage): Record<string, unknown> {
  const out: Record<string, unknown> = { role: m.role, content: m.content ?? (m.role === 'assistant' ? null : '') };
  if (m.tool_calls?.length) out.tool_calls = m.tool_calls;
  if (m.tool_call_id) out.tool_call_id = m.tool_call_id;
  if (m.name && m.role !== 'tool') out.name = m.name;
  return out;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        reject(new DOMException('Abgebrochen', 'AbortError'));
      },
      { once: true },
    );
  });
}
