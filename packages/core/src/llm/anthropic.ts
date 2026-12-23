// Anthropic's Messages API, directly. The harness speaks OpenAI-format messages, so this maps them:
// system messages to the top-level `system`, tool calls to tool_use blocks, tool results to
// tool_result blocks in a user turn, image URLs to image blocks, and the cache breakpoints to
// native cache_control. Uses only `fetch`. `stream` reads the Messages SSE events.
import type { ChatMessage, ContentPart, ToolCall } from "../types";
import { LLMError, retrying, type ChatDelta, type ChatRequest, type ChatResult, type LLM } from "./base";
import { sseEvents } from "./sse";

export interface AnthropicOptions {
  apiKey: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  maxRetries?: number;
  timeoutMs?: number;
}

type Cache = { cache_control?: { type: "ephemeral" } };
type Block =
  | ({ type: "text"; text: string } & Cache)
  | ({ type: "image"; source: { type: "url"; url: string } | { type: "base64"; media_type: string; data: string } } & Cache)
  | ({ type: "tool_use"; id: string; name: string; input: unknown } & Cache)
  | ({ type: "tool_result"; tool_use_id: string; content: string } & Cache);
interface Turn {
  role: "user" | "assistant";
  content: Block[];
}

const VERSION = "2023-06-01";
const EPHEMERAL = { type: "ephemeral" } as const;

function partBlocks(content: ChatMessage["content"]): Block[] {
  if (content == null) return [];
  if (typeof content === "string") return content ? [{ type: "text", text: content }] : [];
  return content.flatMap((p: ContentPart): Block[] => {
    if (p.type === "text") return p.text ? [{ type: "text", text: p.text }] : [];
    const url = p.image_url.url;
    const data = url.match(/^data:([^;]+);base64,(.*)$/);
    return [{ type: "image", source: data ? { type: "base64", media_type: data[1], data: data[2] } : { type: "url", url } }];
  });
}

const parseArgs = (raw: string): unknown => {
  try {
    return JSON.parse(raw || "{}");
  } catch {
    return {};
  }
};

/**
 * OpenAI-format messages as Anthropic's `system` plus alternating turns. Each cache breakpoint
 * (an index into `messages`) marks the last block that message produced.
 */
export function toAnthropic(messages: ChatMessage[], breakpoints: number[] = []): { system: (Block & { type: "text" })[]; turns: Turn[] } {
  const marks = new Set(breakpoints);
  const system: (Block & { type: "text" })[] = [];
  const turns: Turn[] = [];
  const push = (role: Turn["role"], blocks: Block[]) => {
    if (!blocks.length) return;
    const last = turns[turns.length - 1];
    // Consecutive messages of one role become one turn; tool results lead a user turn.
    if (last?.role === role) last.content.push(...blocks);
    else turns.push({ role, content: blocks });
  };
  messages.forEach((m, i) => {
    let blocks: Block[];
    if (m.role === "system") {
      const text = typeof m.content === "string" ? m.content : partBlocks(m.content).map((b) => (b.type === "text" ? b.text : "")).join("\n");
      if (!text) return;
      system.push({ type: "text", text, ...(marks.has(i) ? { cache_control: EPHEMERAL } : {}) });
      return;
    }
    if (m.role === "tool") {
      blocks = [{ type: "tool_result", tool_use_id: m.tool_call_id ?? "", content: typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? "") }];
    } else {
      blocks = partBlocks(m.content);
      if (m.role === "assistant") for (const tc of m.tool_calls ?? []) blocks.push({ type: "tool_use", id: tc.id, name: tc.function.name, input: parseArgs(tc.function.arguments) });
    }
    if (marks.has(i) && blocks.length) blocks[blocks.length - 1] = { ...blocks[blocks.length - 1], cache_control: EPHEMERAL };
    push(m.role === "assistant" ? "assistant" : "user", blocks);
  });
  // The conversation must open with a user turn.
  if (turns[0]?.role === "assistant") turns.unshift({ role: "user", content: [{ type: "text", text: "(continuing)" }] });
  return { system, turns };
}

/**
 * "claude-haiku-5-5" → 5.5, "anthropic/claude-haiku-4.5" → 4.5, "claude-sonnet-4-20250514" → 4,
 * "claude-3-5-haiku-latest" → 3.5; null when it isn't a Claude id.
 */
export function claudeVersion(model: string): number | null {
  const id = model.replace(/^anthropic[./]/, "");
  const named = /^claude-[a-z]+-(\d+)(?:[-.](\d{1,2}))?(?=[-.:@]|$)/.exec(id);
  const legacy = /^claude-(\d+)(?:[-.](\d{1,2}))?-[a-z]/.exec(id);
  const m = named ?? legacy;
  return m ? Number(m[1]) + (m[2] ? Number(m[2]) / 10 : 0) : null;
}

/**
 * Claude 4.7 and later accept only the default sampling settings: any other temperature, top_p or
 * top_k is a 400 (that broke Auto Review on Haiku 5.5). Unknown ids count as new.
 */
export const takesSampling = (model: string) => (claudeVersion(model) ?? Infinity) < 4.7;
/** The effort setting arrived with Claude 4.6 (older models reject it). */
export const takesEffort = (model: string) => (claudeVersion(model) ?? 0) >= 4.6;

const STOP: Record<string, string> = { tool_use: "tool_calls", end_turn: "stop", stop_sequence: "stop", max_tokens: "length", refusal: "content_filter" };

export class Anthropic implements LLM {
  private baseUrl: string;
  private f: typeof fetch;

  constructor(private opts: AnthropicOptions) {
    this.baseUrl = (opts.baseUrl ?? "https://api.anthropic.com").replace(/\/$/, "");
    this.f = opts.fetch ?? ((...args) => fetch(...args));
  }

  private requestBody(req: ChatRequest): Record<string, unknown> {
    const { system, turns } = toAnthropic(req.messages, req.cacheBreakpoints);
    const body: Record<string, unknown> = { model: req.model, max_tokens: req.maxTokens ?? 4096, messages: turns };
    if (system.length) body.system = system;
    if (req.temperature !== undefined && takesSampling(req.model)) body.temperature = req.temperature;
    if (req.effort && takesEffort(req.model)) body.output_config = { effort: req.effort };
    if (req.tools?.length) {
      body.tools = req.tools.map((t) => ({ name: t.function.name, description: t.function.description, input_schema: t.function.parameters }));
      const choice = req.toolChoice ?? "auto";
      body.tool_choice = choice === "required" ? { type: "any" } : { type: choice };
    }
    return body;
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    const body = this.requestBody(req);
    return retrying(this.opts.maxRetries ?? 2, () => this.once(body, req.model));
  }

  private async post(body: Record<string, unknown>, signal?: AbortSignal): Promise<Response> {
    const timeout = AbortSignal.timeout(this.opts.timeoutMs ?? 120_000);
    try {
      return await this.f(`${this.baseUrl}/v1/messages`, {
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": this.opts.apiKey, "anthropic-version": VERSION },
        body: JSON.stringify(body),
      });
    } catch (err) {
      const e = (err as Error).name;
      if (signal?.aborted) throw err;
      if (e === "TimeoutError" || e === "AbortError" || err instanceof TypeError) throw new LLMError(`Anthropic request failed: ${(err as Error).message}`, 504, true);
      throw err;
    }
  }

  // 529 is Anthropic's "overloaded".
  private httpError = (res: Response, text: string) => new LLMError(`Anthropic ${res.status}: ${text.slice(0, 500)}`, res.status, res.status === 429 || res.status >= 500, res.headers.get("retry-after"));

  private async once(body: Record<string, unknown>, model: string): Promise<ChatResult> {
    const res = await this.post(body);
    const text = await res.text();
    if (!res.ok) throw this.httpError(res, text);
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      throw new LLMError(`Anthropic returned non-JSON: ${text.slice(0, 200)}`, 502, true);
    }
    if (json.type === "error") throw new LLMError(`Anthropic error: ${json.error?.message ?? "unknown"}`, 502, json.error?.type === "overloaded_error");
    const blocks: any[] = Array.isArray(json.content) ? json.content : [];
    const toolCalls: ToolCall[] = blocks
      .filter((b) => b.type === "tool_use")
      .map((b) => ({ id: b.id, type: "function" as const, function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } }));
    const u = json.usage ?? {};
    const cacheRead = u.cache_read_input_tokens ?? 0;
    return {
      content: blocks
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join(""),
      toolCalls,
      finishReason: STOP[json.stop_reason] ?? "stop",
      model: json.model ?? model,
      usage: {
        // Anthropic counts cached and newly cached input separately; the harness wants the total.
        promptTokens: (u.input_tokens ?? 0) + cacheRead + (u.cache_creation_input_tokens ?? 0),
        completionTokens: u.output_tokens ?? 0,
        cachedTokens: cacheRead,
        cost: 0, // priced by the server, which knows the model's rates
      },
    };
  }
  /** Opens a stream. Until it's open nothing has been shown, so this much is retried like `chat`. */
  private open(body: Record<string, unknown>, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    return retrying(this.opts.maxRetries ?? 2, async () => {
      const res = await this.post(body, signal);
      if (!res.ok) throw this.httpError(res, await res.text());
      if (!res.body) throw new LLMError("Anthropic sent no stream", 502, true);
      return res.body;
    });
  }

  /** The call streamed (Messages SSE). Once it's open it isn't retried: the caller decides what to do with half a reply. */
  async *stream(req: ChatRequest, signal?: AbortSignal): AsyncIterable<ChatDelta> {
    const body = await this.open({ ...this.requestBody(req), stream: true }, signal);
    let model = req.model;
    let finishReason: string | null = null;
    const usage = { promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0 };
    /** Content block index → tool call index (tool calls are numbered from 0, like OpenAI's). */
    const tools = new Map<number, number>();
    for await (const e of sseEvents(body)) {
      let m: any;
      try {
        m = JSON.parse(e.data);
      } catch {
        continue;
      }
      switch (m.type) {
        case "message_start": {
          const u = m.message?.usage ?? {};
          if (m.message?.model) model = m.message.model;
          usage.cachedTokens = u.cache_read_input_tokens ?? 0;
          usage.promptTokens = (u.input_tokens ?? 0) + usage.cachedTokens + (u.cache_creation_input_tokens ?? 0);
          usage.completionTokens = u.output_tokens ?? 0;
          break;
        }
        case "content_block_start":
          if (m.content_block?.type === "tool_use") {
            tools.set(m.index, tools.size);
            yield { type: "tool_call", index: tools.get(m.index)!, id: m.content_block.id, name: m.content_block.name };
          }
          break;
        case "content_block_delta": {
          const d = m.delta ?? {};
          if (d.type === "text_delta" && d.text) yield { type: "text", text: d.text };
          else if (d.type === "thinking_delta" && d.thinking) yield { type: "reasoning", text: d.thinking };
          else if (d.type === "input_json_delta" && tools.has(m.index)) yield { type: "tool_call", index: tools.get(m.index)!, argsDelta: d.partial_json ?? "" };
          break;
        }
        case "message_delta":
          if (m.delta?.stop_reason) finishReason = STOP[m.delta.stop_reason] ?? "stop";
          if (typeof m.usage?.output_tokens === "number") usage.completionTokens = m.usage.output_tokens;
          break;
        case "error":
          throw new LLMError(`Anthropic error: ${m.error?.message ?? "unknown"}`, 502, false);
      }
    }
    if (!finishReason) throw new LLMError("Anthropic's reply ended early", 502, false);
    yield { type: "usage", usage: { ...usage } };
    yield { type: "done", finishReason, model };
  }
}
