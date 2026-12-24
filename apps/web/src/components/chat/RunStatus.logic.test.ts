import { describe, expect, it } from "vitest";
import { connectionView, run } from "../../../test/fixtures";
import { chainOf, failoverNotice } from "./RunStatus.logic";

const claude = connectionView({
  id: "con_claude",
  label: "Claude · work",
  status: { checkedAt: 0, installed: true, version: "2.3.0", auth: "authenticated", usage: { checkedAt: 0, windows: [{ id: "5h", kind: "session", label: "5-hour window", usedPercent: 100 }] } },
});
const router = connectionView({ id: "con_or", label: "OpenRouter" });
const models = (id: string) => (id === "con_or" ? [{ id: "anthropic/claude-sonnet-5.5", label: "Sonnet 5.5", vendor: "anthropic", tier: "strong" as const }] : null);

describe("failover notice", () => {
  it("names the window, the next connection and its model", () => {
    const f = { from: { connectionId: "con_claude", model: "opus" }, to: { connectionId: "con_or", model: "anthropic/claude-sonnet-5.5" }, failure: { reason: "usage_limit" as const, message: "", retryable: false } };
    expect(failoverNotice(f, [claude, router], models)).toBe("Hit Claude · work's 5-hour limit · continued on OpenRouter · Sonnet 5.5");
  });

  it("says when a sign-out moved it, and when nothing was left", () => {
    const f = { from: { connectionId: "con_claude", model: "opus" }, to: null, failure: { reason: "unauthenticated" as const, message: "", retryable: false } };
    expect(failoverNotice(f, [claude], models)).toBe("Claude · work is signed out · no fallback left");
  });

  it("falls back to ids for what it doesn't know", () => {
    const f = { from: { connectionId: "con_gone", model: "x" }, to: { connectionId: "con_claude", model: "sonnet" }, failure: { reason: "usage_limit" as const, message: "", retryable: false } };
    expect(failoverNotice(f, [claude], models)).toMatch(/^Hit a connection's usage limit · continued on Claude · work · /);
  });
});

describe("the chain of models a run used", () => {
  const limit = { reason: "usage_limit" as const, message: "", retryable: false };
  const hop = { from: { connectionId: "con_claude", model: "opus" }, to: { connectionId: "con_or", model: "anthropic/claude-sonnet-5.5" }, failure: limit, at: 5_000 };
  const base = { id: "r", botId: "b", startedAt: 1_000, failovers: [hop] };

  it("is empty for a run that never switched", () => {
    expect(chainOf(run({ id: "r", botId: "b" }), [claude, router], models)).toEqual([]);
  });

  it("times each link and says why one was left", () => {
    const [first, second] = chainOf(run({ ...base, status: "running", endedAt: null }), [claude, router], models);
    expect(first).toMatchObject({ provider: "Claude · work", status: "failed", duration: 4_000, error: "5-hour limit reached" });
    expect(second).toMatchObject({ model: "Sonnet 5.5", provider: "OpenRouter", status: "trying", startedAt: 5_000 });
    expect(second.duration).toBeUndefined();
  });

  it("ends as the run did", () => {
    const end = (over: object) => chainOf(run({ ...base, endedAt: 9_000, ...over }), [claude, router], models).at(-1);
    expect(end({ status: "completed" })).toMatchObject({ status: "answered", duration: 4_000 });
    expect(end({ status: "cancelled" })).toMatchObject({ status: "failed", error: "Stopped" });
    expect(end({ status: "failed", failovers: [{ ...hop, to: null }] })).toMatchObject({ provider: "Claude · work", status: "failed" });
  });
});
