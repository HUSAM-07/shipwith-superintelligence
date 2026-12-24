// Chat turns streamed: the reply shows as it's written, and every way a stream can go wrong still
// ends in one whole reply (or the error `chat` would have given).
import { describe, expect, it } from "vitest";
import { Anthropic, collectStream, Harness, LLMError, OpenAICompatible, type ChatDelta, type ChatRequest, type LLM, type RunRecord } from "../src";
import { call, MemoryStore, ScriptedLLM } from "./fixtures";

const REQ: ChatRequest = { model: "m", messages: [{ role: "user", content: "hi" }] };
const done: ChatDelta = { type: "done", finishReason: "stop" };
const text = (t: string): ChatDelta => ({ type: "text", text: t });

/** One model turn of a chat run, on a client whose stream is `deltas` (then `err`). */
async function turn(deltas: ChatDelta[], opts: { err?: Error; run?: Partial<RunRecord>; onDelta?: (s: MemoryStore, i: number) => void } = {}) {
  const store = new MemoryStore();
  const run = { id: "run_1", botId: "bot_1", engine: "inline", status: "running", wakeIds: [], primaryKind: "user_message", surface: "web", thread: "dm", steps: 0, usage: { promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0 }, loadedTools: [], startedAt: 0, ...opts.run } as unknown as RunRecord;
  store.runs.set(run.id, run);
  const scripted = new ScriptedLLM(() => ({ content: "whole reply" }));
  let streams = 0;
  const llm: LLM = {
    chat: (r) => scripted.chat(r),
    async *stream() {
      streams++;
      for (const [i, d] of deltas.entries()) {
        opts.onDelta?.(store, i);
        yield d;
      }
      if (opts.err) throw opts.err;
    },
  };
  let clock = 1;
  const harness = new Harness({ llm, models: { main: "m", fast: "f", review: "r" }, store, runtime: {} as never, now: () => (clock += 1000) } as never);
  const result = await harness.step(run.id, { kind: "model", iteration: 0 } as never).then(
    (r) => ({ r, err: null }),
    (err: Error) => ({ r: null, err }),
  );
  const drafts = store.emitted.flatMap((e) => (e.type === "message.draft" ? [e] : []));
  return { store, drafts, streams, chats: scripted.calls.length, reply: store.entries.at(-1), ...result };
}

describe("a chat turn", () => {
  it("shows the reply as it's written, then stores it", async () => {
    const t = await turn([text("Hel"), text("lo"), { type: "usage", usage: { promptTokens: 9, completionTokens: 2, cachedTokens: 0, cost: 0.5 } }, done]);
    expect(t.drafts.map((d) => d.text)).toEqual(["Hel", "Hello"]);
    expect(new Set(t.drafts.map((d) => d.id)).size).toBe(1);
    expect(t.reply?.text).toBe("Hello");
    expect(t.chats).toBe(0);
    expect(t.store.getRun("run_1").usage.cost).toBe(0.5);
  });

  it("streams only where someone is watching: not for routines, nor for group chats", async () => {
    for (const run of [{ primaryKind: "routine" }, { thread: "group:g1" }] as Partial<RunRecord>[]) {
      const t = await turn([text("x"), done], { run });
      expect([t.streams, t.chats, t.drafts.length]).toEqual([0, 1, 0]);
    }
  });

  it("asks again for the whole reply when the stream breaks off, or the server can't stream", async () => {
    const cut = await turn([text("Hal")], { err: new TypeError("network lost") });
    expect(cut.reply?.text).toBe("whole reply");
    expect((await turn([], { err: new LLMError("400: stream_options not supported", 400, false) })).reply?.text).toBe("whole reply");
  });

  it("fails as before on a refused key or a limit, without asking twice", async () => {
    for (const err of [new LLMError("401", 401, false), new LLMError("429", 429, true)]) {
      const t = await turn([], { err });
      expect(t.err).toBe(err);
      expect(t.chats).toBe(0);
    }
  });

  it("stops showing the reply once the run is stopped, and doesn't post it", async () => {
    const t = await turn([text("a"), text("b"), text("c"), done], { onDelta: (s, i) => i === 1 && void s.moveRun("run_1", "cancelled") });
    expect(t.drafts.map((d) => d.text)).toEqual(["a"]);
    expect(t.reply).toBeUndefined();
  });
});

describe("provider streams", () => {
  const sse = (...lines: object[]) => new Response(lines.map((l) => `data: ${JSON.stringify(l)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  const clients = {
    openai: (f: typeof fetch) => new OpenAICompatible({ apiKey: "k", baseUrl: "https://v.test/v1", name: "Vendor", fetch: f, maxRetries: 1 }),
    anthropic: (f: typeof fetch) => new Anthropic({ apiKey: "k", fetch: f, maxRetries: 1 }),
  };
  const whole = {
    openai: () => sse({ choices: [{ delta: { content: "Hi" }, finish_reason: "stop" }] }),
    anthropic: () => sse({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hi" } }, { type: "message_delta", delta: { stop_reason: "end_turn" } }),
  };
  const cut = {
    openai: () => sse({ choices: [{ delta: { content: "Hi" } }] }),
    anthropic: () => sse({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hi" } }),
  };

  it.each(["openai", "anthropic"] as const)("%s: opening is retried, a reply cut short is an error", async (id) => {
    let n = 0;
    const busy = clients[id](async () => (n++ === 0 ? new Response("busy", { status: 503 }) : whole[id]()));
    expect((await collectStream(busy.stream(REQ), "m")).content).toBe("Hi");
    expect(n).toBe(2);
    await expect(collectStream(clients[id](async () => cut[id]()).stream(REQ), "m")).rejects.toThrow("ended early");
  });

  it("keeps parallel tool calls apart when a vendor numbers them all 0", async () => {
    const a = call("shell", { command: "ls" }, "a");
    const b = call("read_file", { path: "x" }, "b");
    const r = await collectStream(
      (async function* () {
        for (const c of [a, b]) yield { type: "tool_call", index: 0, id: c.id, name: c.function.name, argsDelta: c.function.arguments } as ChatDelta;
        yield done;
      })(),
      "m",
    );
    expect(r.toolCalls).toEqual([a, b]);
  });
});
