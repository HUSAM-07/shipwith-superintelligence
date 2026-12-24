import { describe, expect, it } from "vitest";
import { Harness } from "../src/harness/harness";
import { runPlan, type PlanIO } from "../src/harness/plan";
import { ACTIVE_RUN_STATUSES, advanceRun, amendRun, canAdvanceRun, isTerminalRun, RUN_STATUSES } from "../src/run-state";
import { call, MemoryStore, runtime, ScriptedLLM } from "./fixtures";

const models = { main: "main", fast: "fast", review: "review" };
const io = (h: Harness, runId: string): PlanIO => ({ step: (_n, i) => h.step(runId, i) as any, waitForEvent: async () => null });

describe("run states", () => {
  it("nothing leaves a finished state", () => {
    expect(ACTIVE_RUN_STATUSES).toEqual(["queued", "running", "waiting_approval"]);
    for (const from of RUN_STATUSES.filter(isTerminalRun)) for (const to of RUN_STATUSES) expect(canAdvanceRun(from, to)).toBe(false);
  });

  it("stamps the end with the status, and refuses by returning the same run", () => {
    const run = new MemoryStore().startRun({ text: "hi" });
    const done = advanceRun(run, "cancelled", 42);
    expect(done).toMatchObject({ status: "cancelled", endedAt: 42, error: null });
    expect(advanceRun(done, "running", 50)).toBe(done);
    expect(advanceRun(done, "failed", 50, "late")).toBe(done);
  });

  it("amending can't change the status, whatever the change returns", () => {
    const run = advanceRun(new MemoryStore().startRun({ text: "hi" }), "cancelled", 1);
    expect(amendRun(run, () => ({ steps: 3, status: "running" }) as any)).toMatchObject({ steps: 3, status: "cancelled" });
  });
});

describe("stopping a run", () => {
  it("while the model answers: stays stopped, posts nothing, still counts the cost", async () => {
    const store = new MemoryStore();
    const run = store.startRun({ text: "hi" });
    const llm = new ScriptedLLM(() => (store.moveRun(run.id, "cancelled"), { content: "Too late." }));
    await runPlan(io(new Harness({ llm, models, store, runtime: runtime(store) }), run.id), { maxIterations: 3 });
    expect(store.getRun(run.id)).toMatchObject({ status: "cancelled", steps: 1 });
    expect(store.getRun(run.id).usage.cost).toBeGreaterThan(0);
    expect(store.replies).toEqual([]);
    expect(store.entries.some((e) => e.text === "Too late.")).toBe(false);
  });

  it("while Auto Review reads the call: no approval is asked and the tool never runs", async () => {
    const store = new MemoryStore();
    const run = store.startRun({ text: "write" });
    const llm = new ScriptedLLM((req) => {
      if (req.model !== "review") return { toolCalls: [call("write_file", { path: "/tmp/a.md", content: "x" }, "w1")] };
      store.moveRun(run.id, "cancelled");
      return { content: '{"verdict":"ask","reason":"writes a file"}' };
    });
    await runPlan(io(new Harness({ llm, models, store, runtime: runtime(store) }), run.id), { maxIterations: 3 });
    expect(store.getRun(run.id).status).toBe("cancelled");
    expect(store.approvals.size).toBe(0);
    expect(store.entries.find((e) => e.kind === "tool_result")?.text).toMatch(/stopped/);
  });

  it("between an approval and its tool: the approved tool doesn't run", async () => {
    const store = new MemoryStore();
    const run = store.startRun({ text: "send it" });
    const h = new Harness({ llm: new ScriptedLLM(() => ({ toolCalls: [call("send_to_user", { text: "hello" }, "s1")] })), models, store, runtime: runtime(store) });
    const rt = runtime(store);
    const h2 = new Harness({ llm: new ScriptedLLM(() => ({})), models, store, runtime: rt });
    await h.step(run.id, { kind: "gate" });
    await h.step(run.id, { kind: "model", iteration: 0, last: false });
    store.moveRun(run.id, "cancelled");
    await h2.step(run.id, { kind: "tool", iteration: 0, callId: "s1", decision: "approved" });
    expect(rt.sent).toEqual([]);
    expect(store.getRun(run.id).status).toBe("cancelled");
  });
});
