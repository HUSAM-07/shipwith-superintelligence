// A client for any OpenAI-compatible chat completions API: OpenRouter, OpenAI, xAI, Gemini's
// OpenAI endpoint, Groq, a LiteLLM proxy, a local Ollama… Each vendor's differences come in as
// `quirks` (runtime/flavors.ts), never as vendor checks here. Uses only `fetch`, so it runs in
// Workers, Node and the browser.
import type { ToolCall } from "../types";
import type { FlavorQuirks } from "../runtime/flavors";
import { LLMError, retrying, withCacheBreakpoints, type ChatDelta, type ChatRequest, type ChatResult, type LLM } from "./base";
import { claudeVersion, takesSampling } from "./anthropic";
import { sseEvents } from "./sse";

export interface OpenAICompatibleOptions {
  apiKey: string;
  baseUrl: string;
  /** Names the provider in errors ("OpenAI 401: …"). */
  name: string;
  /** Extra request headers (OpenRouter's attribution). */
  headers?: Record<string, string>;
  /** Extra body fields on every request (OpenRouter's usage accounting). */
  body?: Record<string, unknown>;
  /** Whether a model needs explicit cache_control marks; most providers cache on their own. */
  explicitCache?: (model: string) => boolean;
  /** The vendor's differences from OpenAI's API (runtime/flavors.ts). */
  quirks?: FlavorQuirks;
  fetch?: typeof fetch;
  maxRetries?: number;
  /** Per-request timeout (default 120s); a timed-out call is retried like a 5xx. */
  timeoutMs?: number;
}

export class OpenAICompatible implements LLM {
  protected baseUrl: string;
  private f: typeof fetch;

  constructor(protected options: OpenAICompatibleOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, "");
    this.f = options.fetch ?? ((...args) => fetch(...args));
  }

  /** The request body for `req` (shared by chat and stream). */
  protected requestBody(req: ChatRequest): Record<string, unknown> {
    const q = this.options.quirks ?? {};
    const explicit = this.options.explicitCache?.(req.model) || q.explicitCacheFor?.test(req.model);
    const messages = req.cacheBreakpoints && explicit ? withCacheBreakpoints(req.messages, req.cacheBreakpoints) : req.messages;

    const body: Record<string, unknown> = { model: req.model, messages, ...this.options.body };
    if (req.tools && req.tools.length > 0) {
      body.tools = req.tools;
      body.tool_choice = req.toolChoice ?? "auto";
    }
    if (req.maxTokens) body[q.maxTokensField ?? "max_tokens"] = req.maxTokens;
    // Claude 4.7+ behind a gateway (OpenRouter, LiteLLM) rejects non-default sampling too, as do reasoning models.
    const sampling = (claudeVersion(req.model) === null || takesSampling(req.model)) && !q.dropsTemperatureFor?.test(req.model);
    if (req.temperature !== undefined && sampling) body.temperature = req.temperature;
    if (req.effort && q.reasoningField && q.reasoningFor?.test(req.model)) body[q.reasoningField] = req.effort;
    if (req.responseFormat === "json") body.response_format = { type: "json_object" };
    return body;
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    const body = this.requestBody(req);
    return retrying(this.options.maxRetries ?? 2, () => this.once(body, req.model));
  }

  /** POSTs to chat/completions; a dropped or timed-out connection is a retryable LLMError. */
  private async post(body: Record<string, unknown>, signal?: AbortSignal): Promise<Response> {
    const timeout = AbortSignal.timeout(this.options.timeoutMs ?? 120_000);
    try {
      return await this.f(`${this.baseUrl}/chat/completions`, {
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        method: "POST",
        headers: { "content-type": "application/json", ...(this.options.apiKey ? { authorization: `Bearer ${this.options.apiKey}` } : {}), ...this.options.headers },
        body: JSON.stringify(body),
      });
    } catch (err) {
      // A hung or dropped connection: retry it rather than wait out the step's own timeout.
      const e = (err as Error).name;
      if (signal?.aborted) throw err;
      if (e === "TimeoutError" || e === "AbortError" || err instanceof TypeError) throw new LLMError(`${this.options.name} request failed: ${(err as Error).message}`, 504, true);
      throw err;
    }
  }

  private httpError(res: Response, text: string): LLMError {
    return new LLMError(`${this.options.name} ${res.status}: ${text.slice(0, 500)}`, res.status, res.status === 429 || res.status >= 500, res.headers.get("retry-after"));
  }

  private async once(body: Record<string, unknown>, model: string): Promise<ChatResult> {
    const name = this.options.name;
    const res = await this.post(body);
    const text = await res.text();
    if (!res.ok) throw this.httpError(res, text);
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      throw new LLMError(`${name} returned non-JSON: ${text.slice(0, 200)}`, 502, true);
    }
    if (json.error) {
      const code = Number(json.error.code) || 502;
      throw new LLMError(`${name} error: ${json.error.message ?? "unknown"}`, code, code >= 500 || code === 429);
    }
    const choice = json.choices?.[0];
    if (!choice) throw new LLMError(`${name} returned no choices`, 502, true);
    const msg = choice.message ?? {};
    const toolCalls: ToolCall[] = (msg.tool_calls ?? []).map((tc: any, i: number) => ({
      id: tc.id || `call_${i}_${Date.now().toString(36)}`,
      type: "function" as const,
      function: { name: tc.function?.name ?? "", arguments: tc.function?.arguments || "{}" },
    }));
    return {
      content: typeof msg.content === "string" ? msg.content : "",
      toolCalls,
      finishReason: choice.finish_reason ?? "stop",
      model: json.model ?? model,
      usage: usageOf(json.usage),
    };
  }

  /** Opens a stream. Until it's open nothing has been shown, so this much is retried like `chat`. */
  private open(body: Record<string, unknown>, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    return retrying(this.options.maxRetries ?? 2, async () => {
      const res = await this.post(body, signal);
      if (!res.ok) throw this.httpError(res, await res.text());
      if (!res.body) throw new LLMError(`${this.options.name} sent no stream`, 502, true);
      return res.body;
    });
  }

  /** The call streamed (`stream: true` with usage in the last chunk). Once it's open it isn't retried: the caller decides what to do with half a reply. */
  async *stream(req: ChatRequest, signal?: AbortSignal): AsyncIterable<ChatDelta> {
    const body = await this.open({ ...this.requestBody(req), stream: true, stream_options: { include_usage: true } }, signal);
    let finishReason: string | null = null;
    let model = req.model;
    for await (const e of sseEvents(body)) {
      if (e.data === "[DONE]") {
        finishReason ??= "stop";
        break;
      }
      let chunk: any;
      try {
        chunk = JSON.parse(e.data);
      } catch {
        continue;
      }
      if (chunk.error) throw new LLMError(`${this.options.name} error: ${chunk.error.message ?? "unknown"}`, Number(chunk.error.code) || 502, false);
      if (chunk.model) model = chunk.model;
      const choice = chunk.choices?.[0];
      const d = choice?.delta ?? {};
      if (typeof d.content === "string" && d.content) yield { type: "text", text: d.content };
      const reasoning = d.reasoning ?? d.reasoning_content;
      if (typeof reasoning === "string" && reasoning) yield { type: "reasoning", text: reasoning };
      for (const tc of d.tool_calls ?? []) {
        yield { type: "tool_call", index: Number(tc.index) || 0, ...(tc.id ? { id: tc.id } : {}), ...(tc.function?.name ? { name: tc.function.name } : {}), ...(tc.function?.arguments ? { argsDelta: tc.function.arguments } : {}) };
      }
      if (choice?.finish_reason) finishReason = choice.finish_reason;
      if (chunk.usage) yield { type: "usage", usage: usageOf(chunk.usage) };
    }
    // Cut off partway, or never a stream at all.
    if (!finishReason) throw new LLMError(`${this.options.name}'s reply ended early`, 502, false);
    yield { type: "done", finishReason, model };
  }
}

function usageOf(u: any = {}) {
  return {
    promptTokens: u?.prompt_tokens ?? 0,
    completionTokens: u?.completion_tokens ?? 0,
    cachedTokens: u?.prompt_tokens_details?.cached_tokens ?? 0,
    // OpenRouter reports cost; other providers don't, and the server prices those calls.
    cost: typeof u?.cost === "number" ? u.cost : 0,
  };
}
