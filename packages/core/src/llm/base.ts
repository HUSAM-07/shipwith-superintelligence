// What every model client implements: a chat call with tool calling, in the OpenAI message format
// the harness speaks, and optionally the same call streamed. Clients: openai-compatible.ts
// (OpenRouter and every OpenAI-compatible flavor) and anthropic.ts (Anthropic's Messages API).
import type { ChatMessage, ContentPart, ToolCall, Usage } from "../types";
import type { ChatDelta } from "../runtime/types";

export type { ChatDelta } from "../runtime/types";

export interface ToolSchema {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  tools?: ToolSchema[];
  toolChoice?: "auto" | "none" | "required";
  maxTokens?: number;
  /** A preference, not a guarantee: providers or models that don't take it send the default. */
  temperature?: number;
  /** How hard to think: "low" for quick, structured calls (classifiers, gates). Claude 4.6+ only. */
  effort?: "low" | "medium" | "high";
  responseFormat?: "json";
  /** Mark cache breakpoints (Anthropic models need explicit cache_control). */
  cacheBreakpoints?: number[];
}

export interface ChatResult {
  content: string;
  toolCalls: ToolCall[];
  finishReason: string;
  usage: Usage;
  model: string;
}

export interface LLM {
  chat(req: ChatRequest): Promise<ChatResult>;
  /** The same call, streamed. Optional: callers fall back to `chat` (see collectStream). */
  stream?(req: ChatRequest, signal?: AbortSignal): AsyncIterable<ChatDelta>;
}

export class LLMError extends Error {
  constructor(
    message: string,
    public status: number,
    public retryable: boolean,
    /** The vendor's Retry-After header, when it sent one (usage limits carry their reset time). */
    public retryAfter: string | null = null,
  ) {
    super(message);
    this.name = "LLMError";
  }
}

/** Runs a request again, after a pause, while it fails in a way that may pass (a rate limit, a 5xx, a dropped connection). */
export async function retrying<T>(maxRetries: number, request: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await request();
    } catch (err) {
      if (!(err instanceof LLMError) || !err.retryable || attempt >= maxRetries) throw err;
      await new Promise((r) => setTimeout(r, 400 * 2 ** attempt + Math.random() * 200));
    }
  }
}

/** OpenRouter model ids whose provider needs explicit cache_control (OpenAI and others cache on their own). */
export function needsExplicitCacheControl(model: string): boolean {
  return model.startsWith("anthropic/") || model.startsWith("google/gemini");
}

/** Apply cache_control to the given message indices (system prompt, last stable message). */
export function withCacheBreakpoints(messages: ChatMessage[], indices: number[]): ChatMessage[] {
  const set = new Set(indices.filter((i) => i >= 0 && i < messages.length));
  return messages.map((m, i) => {
    if (!set.has(i) || m.content == null || m.role === "tool") return m;
    const parts: ContentPart[] =
      typeof m.content === "string" ? [{ type: "text", text: m.content }] : [...m.content];
    if (parts.length === 0) return m;
    const last = parts[parts.length - 1];
    parts[parts.length - 1] = { ...last, cache_control: { type: "ephemeral" } };
    return { ...m, content: parts };
  });
}

