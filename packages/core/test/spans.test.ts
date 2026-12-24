import { describe, expect, it } from "vitest";
import { Harness } from "../src/harness/harness";
import { runInline } from "../src/harness/inline";
import { llmName, modelLabel } from "../src/harness/spans";
import { call, MemoryStore, runtime, ScriptedLLM } from "./fixtures";

const models = { main: "anthropic/claude-sonnet-4.5", fast: "anthropic/claude-haiku-4.5", review: "anthropic/claude-haiku-4.5" };
const isSub = (req: { messages: { content: unknown }[] }) => String(req.messages[0].content).includes("You are a sub-agent");

describe("trace spans", () => {
  it("records the run, each model call and each tool call, with per-call cost", async () => {
    const store = new MemoryStore();
    const llm: ScriptedLLM = new ScriptedLLM((req) => {
      const main = llm.calls.length;
      if (main === 1) return { toolCalls: [call("tool_search", { query: "schedule a routine" }, "c1")], usage: { promptTokens: 1200, completionTokens: 40, cachedTokens: 0, cost: 0.004 } };
      return { content: "All set. I found the routine tools.", usage: { promptTokens: 1400, completionTokens: 25, cachedTokens: 0, cost: 0.005 } };
    });
    const h = new Harness({ llm, models, store, runtime: runtime(store) });
    const run = store.startRun({ text: "set up a routine" });
    await runInline({ maxIterations: 5, execute: (_n, i) => h.step(run.id, i) });

    const spans = [...store.spans.values()];
    const root = spans.find((s) => s.parentId === null)!;
    expect(root).toMatchObject({ id: `${run.id}:root`, kind: "agent", name: "Duck", detail: "Sonnet 4.5", service: "anthropic", status: "done" });
    expect(root.endedAt).toBe(store.getRun(run.id).endedAt);
    expect(root.input).toBe("set up a routine"); // kept when the run finishes

    const m0 = store.spans.get(`${run.id}:model:0`)!;
    expect(m0).toMatchObject({ kind: "llm", parentId: root.id, name: "Calls tool_search", tokensIn: 1200, tokensOut: 40, cost: 0.004, status: "done", input: "set up a routine" });
    const tool = store.spans.get(`${run.id}:tool:c1`)!;
    expect(tool).toMatchObject({ kind: "tool", name: "tool_search", detail: "schedule a routine", service: "search", status: "done", parentId: root.id });
    expect(tool.startedAt).toBeGreaterThanOrEqual(m0.endedAt!);
    expect(store.spans.get(`${run.id}:model:1`)!.name).toBe("All set.");

    // The trace accounts for every dollar the run spent.
    const traced = spans.reduce((sum, s) => sum + s.cost, 0);
    expect(traced).toBeCloseTo(store.getRun(run.id).usage.cost, 10);
    // Live: every change was pushed.
    expect(store.emitted.filter((e) => e.type === "span").length).toBeGreaterThanOrEqual(spans.length);
  });

  it("nests a sub-agent's model and tool calls under it", async () => {
    const store = new MemoryStore();
    const llm: ScriptedLLM = new ScriptedLLM((req) => {
      if (isSub(req)) {
        const sub: number = llm.calls.filter(isSub).length;
        return sub === 1 ? { toolCalls: [call("memory_search", { query: "pricing" }, "s1")] } : { content: "Three competitors charge per seat." };
      }
      const main: number = llm.calls.filter((c: { messages: { content: unknown }[] }) => !isSub(c)).length;
      if (main === 1) return { toolCalls: [call("tool_search", { query: "delegate subagent" }, "t1")] };
      if (main === 2) return { toolCalls: [call("spawn_subagent", { task: "research competitor pricing" }, "t2")] };
      return { content: "Here's the summary." };
    });
    const h = new Harness({ llm, models, store, runtime: runtime(store) });
    const run = store.startRun({ text: "research pricing" });
    await runInline({ maxIterations: 6, execute: (_n, i) => h.step(run.id, i) });

    const agent = store.spans.get(`${run.id}:tool:t2`)!;
    expect(agent).toMatchObject({ kind: "agent", name: "Sub-agent", input: "research competitor pricing", status: "done" });
    const children = [...store.spans.values()].filter((s) => s.parentId === agent.id);
    expect(children.map((c) => `${c.kind}:${c.name}`)).toEqual(["llm:Calls memory_search", "tool:memory_search", "llm:Three competitors charge per seat."]);
    expect([...store.spans.values()].reduce((s, x) => s + x.cost, 0)).toBeCloseTo(store.getRun(run.id).usage.cost, 10);
  });

  it("a retried tool step replaces its sub-agent spans instead of adding to them", async () => {
    const store = new MemoryStore();
    const llm: ScriptedLLM = new ScriptedLLM((req) => (isSub(req) ? (llm.calls.filter(isSub).length % 2 ? { toolCalls: [call("memory_search", { query: "x" })] } : { content: "done" }) : { content: "ok" }));
    const h = new Harness({ llm, models, store, runtime: runtime(store) });
    const run = store.startRun({ text: "go" });
    store.amendRun(run.id, (r) => ({ loadedTools: [...r.loadedTools, "spawn_subagent"] }));
    store.append({ runId: run.id, thread: run.thread, kind: "tool_call", role: "assistant", text: "", toolCalls: [call("spawn_subagent", { task: "dig" }, "t9")], visible: false });
    const step = { kind: "tool" as const, iteration: 0, callId: "t9", decision: "allow" as const };
    await h.step(run.id, step);
    await h.step(run.id, step); // the Workflow retried the step
    const inner = [...store.spans.values()].filter((s) => s.parentId === `${run.id}:tool:t9` && s.kind === "tool");
    expect(inner).toHaveLength(1);
  });

  it("puts calls that never ran on the trace as cancelled", async () => {
    const store = new MemoryStore();
    const llm: ScriptedLLM = new ScriptedLLM(() => (llm.calls.length === 1 ? { toolCalls: [call("no_such_tool", {}, "x1")] } : { content: "Sorry." }));
    const h = new Harness({ llm, models, store, runtime: runtime(store) });
    const run = store.startRun({ text: "do it" });
    await runInline({ maxIterations: 4, execute: (_n, i) => h.step(run.id, i) });
    expect(store.spans.get(`${run.id}:tool:x1`)).toMatchObject({ status: "cancelled", name: "no_such_tool" });
  });

  it("names spans readably", () => {
    expect(modelLabel("anthropic/claude-sonnet-4.5")).toBe("Sonnet 4.5");
    expect(modelLabel("openai/gpt-5.1-mini")).toBe("GPT-5.1 Mini");
    expect(llmName("I'll plan the launch first. Then research.", [])).toBe("I'll plan the launch first.");
    expect(llmName("", [call("web_search", {}), call("web_search", {}), call("read_file", {})])).toBe("Calls web_search, read_file");
  });
});
