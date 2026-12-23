// Server-sent events over fetch, for streamed chat (OpenAI's `stream: true`, Anthropic's Messages
// SSE), and the other way round: a stream collected into one ChatResult for callers that want one.
import type { ToolCall, Usage } from "../types";
import type { ChatDelta } from "../runtime/types";
import type { ChatResult } from "./base";

export interface SseEvent {
  event: string | null;
  data: string;
}

/** The events in an SSE body. Comments and keep-alives are skipped; a trailing event without a blank line still counts. */
export async function* sseEvents(body: ReadableStream<Uint8Array>): AsyncIterable<SseEvent> {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let event: string | null = null;
  let data: string[] = [];
  const flush = (): SseEvent | null => {
    const out = data.length ? { event, data: data.join("\n") } : null;
    event = null;
    data = [];
    return out;
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buf += done ? dec.decode() : dec.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, "");
        buf = buf.slice(nl + 1);
        if (line === "") {
          const e = flush();
          if (e) yield e;
        } else if (line.startsWith(":")) continue;
        else if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
      }
      if (done) break;
    }
    if (buf.trim().startsWith("data:")) data.push(buf.trim().slice(5).replace(/^ /, ""));
    const e = flush();
    if (e) yield e;
  } finally {
    reader.releaseLock();
  }
}

/** A streamed reply collected into the result `chat()` would have returned. `onDelta` sees each piece as it arrives. */
export async function collectStream(deltas: AsyncIterable<ChatDelta>, model: string, onDelta?: (d: ChatDelta) => void | Promise<void>): Promise<ChatResult> {
  let content = "";
  let finishReason = "stop";
  let usage: Usage = { promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0 };
  const calls: { id?: string; name: string; args: string }[] = [];
  /** The call each index stands for now: some vendors number every parallel call 0, so a new id starts a new call. */
  const at = new Map<number, { id?: string; name: string; args: string }>();
  for await (const d of deltas) {
    await onDelta?.(d);
    if (d.type === "text") content += d.text;
    else if (d.type === "tool_call") {
      let c = at.get(d.index);
      if (!c || (d.id && c.id && d.id !== c.id)) {
        c = { name: "", args: "" };
        at.set(d.index, c);
        calls.push(c);
      }
      if (d.id) c.id = d.id;
      if (d.name) c.name += d.name;
      if (d.argsDelta) c.args += d.argsDelta;
    } else if (d.type === "usage") usage = d.usage;
    else if (d.type === "done") {
      finishReason = d.finishReason;
      if (d.model) model = d.model;
    }
  }
  const toolCalls: ToolCall[] = calls.map((c, i) => ({ id: c.id || `call_${i}_${Date.now().toString(36)}`, type: "function" as const, function: { name: c.name, arguments: c.args || "{}" } }));
  return { content, toolCalls, finishReason, usage, model };
}
