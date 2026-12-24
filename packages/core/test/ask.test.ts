import { describe, expect, it } from "vitest";
import { askText, isAskData, messageToUser, parseAsk } from "../src/ask";
import { Harness } from "../src/harness/harness";
import { runPlan, type PlanIO } from "../src/harness/plan";
import { executeTool } from "../src/harness/execute";
import { amendRun } from "../src/run-state";
import { call, MemoryStore, runtime, ScriptedLLM } from "./fixtures";

const io = (h: Harness, runId: string): PlanIO => ({ step: (_n, i) => h.step(runId, i) as any, waitForEvent: async () => null });
const models = { main: "main", fast: "fast", review: "review" };
const question = { question: "Which plan?", options: [{ title: "Team", summary: "$20 a month", recommended: true }, { title: "Solo" }] };

describe("ask_user", () => {
  it("takes 2 to 4 different options, with at most one recommended", () => {
    expect(parseAsk(question)).toEqual({ kind: "ask", ...question });
    expect(parseAsk({ question: "Q", options: ["A", "a", " "] })).toMatchObject({ error: expect.stringMatching(/2 to 4/) });
    expect(parseAsk({ question: "Q", options: ["1", "2", "3", "4", "5"] })).toMatchObject({ error: expect.any(String) });
    expect(parseAsk({ options: ["A", "B"] })).toEqual({ error: "question is required" });
    expect(parseAsk({ question: "Q", options: [{ title: "A", recommended: true }, { title: "B", recommended: true }] })).toMatchObject({ options: [{ title: "A", recommended: true }, { title: "B" }] });
    // Whatever a model sends instead of a list of options is refused, never thrown on.
    for (const options of [null, "A, B", [null, 3], {}]) expect(parseAsk({ question: "Q", options })).toHaveProperty("error");
  });

  it("reads as a numbered list where there is no card", () => {
    const ask = parseAsk(question);
    expect("error" in ask ? "" : askText(ask)).toBe("Which plan?\n\n1. Team: $20 a month (recommended)\n2. Solo");
    expect(messageToUser(call("ask_user", question, "a"))).toContain("1. Team");
    expect(messageToUser(call("send_to_user", { text: "hi" }, "s"))).toBe("hi");
    expect(messageToUser(call("shell", { command: "ls" }, "x"))).toBeNull();
    expect(messageToUser(call("ask_user", { question: "Q" }, "a"))).toBeNull();
  });

  it("ends the turn: no second model call, no filler reply, and the question is on the result", async () => {
    const store = new MemoryStore();
    const run = store.startRun({ text: "sign me up" });
    let calls = 0;
    const rt = runtime(store);
    const llm = new ScriptedLLM(() => (calls++, { toolCalls: [call("ask_user", question, "a1")] }));
    expect(await runPlan(io(new Harness({ llm, models, store, runtime: rt }), run.id), { maxIterations: 5 })).toMatchObject({ status: "completed" });
    expect(calls).toBe(1);
    expect(rt.sent).toEqual(["Which plan?\n\n1. Team: $20 a month (recommended)\n2. Solo"]);
    expect(store.entries.find((e) => e.kind === "tool_call")).toMatchObject({ visible: true });
    expect(isAskData(store.entries.find((e) => e.kind === "tool_result")?.data)).toBe(true);
    expect(store.replies).toEqual([]);
  });

  it("a question that can't be asked goes back to the agent, which carries on", async () => {
    const rt = runtime(new MemoryStore());
    expect(await executeTool("ask_user", { question: "Q", options: ["A"] }, rt, [])).toMatchObject({ ok: false });
    delete rt.askUser;
    const r = await executeTool("ask_user", question, rt, []);
    expect(r).toMatchObject({ ok: false, output: expect.stringMatching(/Decide yourself/) });
    expect(r.endsTurn).toBeUndefined();
  });
});

describe("failovers on a run", () => {
  it("are kept as they happen, and absent on a run that never moved", () => {
    const run = new MemoryStore().startRun({ text: "hi" });
    expect("failovers" in amendRun(run, () => ({ steps: 1 }))).toBe(false);
    const hop = { from: { connectionId: "c1", model: "m" }, to: null, failure: { reason: "usage_limit", message: "limit" }, at: 1 } as const;
    const moved = amendRun(run, (r) => ({ failovers: [...(r.failovers ?? []), hop as any] }));
    expect(amendRun(moved, () => ({ steps: 2 })).failovers).toEqual([hop]);
  });
});
