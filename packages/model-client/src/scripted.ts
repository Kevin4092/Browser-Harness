import { newToolCallId } from './qwen.js';
import type { ChatMessage, ChatRequest, ChatResponse, ModelClient, StreamEvent, ToolCall } from './types.js';

export type ScriptStep =
  | string
  | { text?: string; tools?: { name: string; arguments: Record<string, unknown> }[] }
  | ((req: ChatRequest) => ChatMessage | Promise<ChatMessage>);

/**
 * Modell mit festem Drehbuch — für Unit-Tests des Agent-Kerns.
 * Jeder Aufruf von chat() liefert den nächsten Schritt.
 */
export class ScriptedModel implements ModelClient {
  calls: ChatRequest[] = [];
  private i = 0;

  constructor(private steps: ScriptStep[]) {}

  async chat(req: ChatRequest, onEvent?: (e: StreamEvent) => void): Promise<ChatResponse> {
    this.calls.push(structuredClone({ ...req, signal: undefined }));
    const step = this.steps[this.i++];
    if (step === undefined) return { message: { role: 'assistant', content: 'Fertig.' }, finishReason: 'stop' };
    let message: ChatMessage;
    if (typeof step === 'string') message = { role: 'assistant', content: step };
    else if (typeof step === 'function') message = await step(req);
    else {
      const tool_calls: ToolCall[] | undefined = step.tools?.map((t) => ({
        id: newToolCallId(),
        type: 'function',
        function: { name: t.name, arguments: JSON.stringify(t.arguments) },
      }));
      message = { role: 'assistant', content: step.text ?? null, ...(tool_calls?.length ? { tool_calls } : {}) };
    }
    if (typeof message.content === 'string' && message.content) onEvent?.({ type: 'text', delta: message.content });
    const prompt = JSON.stringify(req.messages).length / 3.5;
    return {
      message,
      finishReason: message.tool_calls?.length ? 'tool_calls' : 'stop',
      usage: { prompt_tokens: Math.ceil(prompt), completion_tokens: 10, total_tokens: Math.ceil(prompt) + 10 },
    };
  }
}
