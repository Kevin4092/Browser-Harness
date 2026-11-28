export type Role = 'system' | 'user' | 'assistant' | 'tool';

export type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: 'auto' | 'low' | 'high' } };

export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export interface ChatMessage {
  role: Role;
  content: string | ContentPart[] | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
  /** Denkprozess des Modells (Qwen: <think>…</think> bzw. reasoning_content) */
  reasoning?: string;
  /** Anzeige für die Oberfläche, wenn sie vom Modelltext abweicht (z. B. "/brief Meier" statt der ausgefüllten Vorlage) */
  display?: string;
  /** Nachricht wurde während der Arbeit eingesteuert */
  steered?: boolean;
  /** Aus einer fremden Sitzungsdatei importiert: Anzeige wörtlich als reiner Text (nie an das Modell gesendet) */
  imported?: boolean;
}

export interface JsonSchema {
  type?: string | string[];
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: unknown[];
  default?: unknown;
  additionalProperties?: boolean | JsonSchema;
  minimum?: number;
  maximum?: number;
  [k: string]: unknown;
}

export interface ToolSpec {
  type: 'function';
  function: { name: string; description: string; parameters: JsonSchema };
}

export interface Usage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  /** vLLM: im Prefix-Cache gefundene Token */
  cached_tokens?: number;
}

export type FinishReason = 'stop' | 'tool_calls' | 'length' | 'content_filter' | 'abort' | 'error';

export interface ChatRequest {
  messages: ChatMessage[];
  tools?: ToolSpec[];
  model?: string;
  temperature?: number;
  top_p?: number;
  max_tokens?: number;
  /** Qwen-Denkmodus an/aus (chat_template_kwargs.enable_thinking) */
  thinking?: boolean;
  /** Priorität im Gateway: Hauptagent vor Unteragenten */
  priority?: 'interactive' | 'background';
  signal?: AbortSignal;
}

export type StreamEvent =
  | { type: 'text'; delta: string }
  | { type: 'reasoning'; delta: string }
  | { type: 'tool_call'; index: number; id?: string; name?: string; argumentsDelta?: string }
  | { type: 'queued'; position: number }
  | { type: 'retry'; attempt: number; delayMs: number; reason: string };

export interface ChatResponse {
  message: ChatMessage;
  finishReason: FinishReason;
  usage?: Usage;
}

export interface ModelClient {
  chat(request: ChatRequest, onEvent?: (e: StreamEvent) => void): Promise<ChatResponse>;
}

/** Eigenschaften eines Modells, die der Agent-Kern berücksichtigt. */
export interface ModelProfile {
  id: string;
  label: string;
  contextWindow: number;
  maxOutputTokens: number;
  vision: boolean;
  temperature: number;
  topP?: number;
  /** Denkmodus standardmäßig an? */
  thinking: boolean;
  /** Modell liefert Tool-Calls als <tool_call>-Text statt strukturiert (Server ohne Tool-Parser) */
  textToolCalls?: boolean;
  /** Ungefähr Zeichen pro Token für Schätzungen */
  charsPerToken?: number;
}
