// The durable run plan, written once and executed by every engine
// (Cloudflare Workflows, Temporal, or inline for tests/local).
//
// Rules for engine compatibility (Temporal determinism, Workflows replay):
//  - all side effects happen inside io.step(); the plan itself is pure control flow
//  - step names are derived only from previous step results
import type { ApprovalStatus } from "../types";

export type ToolDecision = "allow" | "deny" | "approved" | "rejected" | "expired";

export type StepInput =
  | { kind: "gate" }
  | { kind: "context" }
  | { kind: "model"; iteration: number; last: boolean }
  | { kind: "review"; iteration: number; callId: string }
  | { kind: "approval"; approvalId: string; mode: "check" | "expire" }
  | { kind: "tool"; iteration: number; callId: string; decision: ToolDecision; reason?: string }
  /** Subscription chat turns: hand the turn to the user's own agent (start), then record how it went (end). */
  | { kind: "delegate"; phase: "start" }
  | { kind: "delegate"; phase: "end"; jobId: string; timedOut: boolean }
  | { kind: "finish"; status: "completed" | "skipped" | "failed" | "cancelled"; error?: string; limitHit?: boolean };

export interface GateOutput {
  proceed: boolean;
  reason: string;
}
export interface ContextOutput {
  compacted: boolean;
  /** The turn runs in the user's own agent (their plan) instead of the model loop. */
  delegate?: boolean;
}
export interface DelegateOutput {
  /** start: the job sent to the agent, or null with the reason it couldn't be. */
  jobId?: string | null;
  error?: string;
  timeoutMs?: number;
  /** end: how the agent's turn finished. */
  status?: "completed" | "failed" | "cancelled";
}
export interface ModelOutput {
  toolCalls: { id: string; name: string }[];
  cancelled?: boolean;
}
export interface ReviewOutput {
  verdict: "allow" | "ask" | "deny";
  reason: string;
  approvalId?: string;
  timeoutMs?: number;
}
export interface ApprovalOutput {
  status: ApprovalStatus;
}
export interface ToolOutput {
  ok: boolean;
  /** The turn is over once this step's calls are done: the agent asked the person something. */
  endsTurn?: boolean;
}
export interface FinishOutput {
  status: string;
}

export type StepOutput = GateOutput | ContextOutput | DelegateOutput | ModelOutput | ReviewOutput | ApprovalOutput | ToolOutput | FinishOutput;

/** What a durable wait resolves with: an approval decision, or a delegated turn being done. */
export type PlanEvent = { decision: "approved" | "rejected" } | { done: true };

export interface PlanIO {
  /** Durable, memoised step. Must be idempotent by name. */
  step<T extends StepOutput>(name: string, input: StepInput): Promise<T>;
  /** Durable wait for an external event; resolves null on timeout. */
  waitForEvent(name: string, timeoutMs: number): Promise<PlanEvent | null>;
}

export interface PlanOptions {
  maxIterations: number;
}

/**
 * Thrown by a PlanIO to stop walking the plan without finishing the run: another executor (the
 * durable engine) carries on from the same memoised steps. runPlan returns { status: "handoff" }.
 */
export class PlanHandoff extends Error {
  constructor() {
    super("handoff");
    this.name = "PlanHandoff";
  }
}

export function approvalEventName(approvalId: string): string {
  return `approval-${approvalId}`;
}

/** The event a delegated turn's job sends when it's done. */
export function turnEventName(jobId: string): string {
  return `turn-${jobId}`;
}

export async function runPlan(io: PlanIO, opts: PlanOptions): Promise<{ status: string }> {
  try {
    const gate = await io.step<GateOutput>("gate", { kind: "gate" });
    if (!gate.proceed) {
      await io.step<FinishOutput>("finish", { kind: "finish", status: "skipped", error: gate.reason });
      return { status: "skipped" };
    }
    const context = await io.step<ContextOutput>("context", { kind: "context" });
    if (context.delegate) return await delegated(io);

    let limitHit = true;
    for (let i = 0; i < opts.maxIterations; i++) {
      const model = await io.step<ModelOutput>(`model-${i}`, {
        kind: "model",
        iteration: i,
        last: i === opts.maxIterations - 1,
      });
      if (model.cancelled) {
        await io.step<FinishOutput>("finish", { kind: "finish", status: "cancelled" });
        return { status: "cancelled" };
      }
      if (model.toolCalls.length === 0) {
        limitHit = false;
        break;
      }
      let ends = false;
      for (const call of model.toolCalls) {
        const review = await io.step<ReviewOutput>(`review-${i}-${call.id}`, { kind: "review", iteration: i, callId: call.id });
        let decision: ToolDecision = review.verdict === "allow" ? "allow" : "deny";
        if (review.verdict === "ask" && review.approvalId) {
          decision = await awaitApproval(io, review.approvalId, review.timeoutMs ?? 600_000);
        }
        const tool = await io.step<ToolOutput>(`tool-${i}-${call.id}`, {
          kind: "tool",
          iteration: i,
          callId: call.id,
          decision,
          reason: review.reason,
        });
        ends ||= !!tool.endsTurn;
      }
      if (ends) {
        limitHit = false;
        break;
      }
    }
    await io.step<FinishOutput>("finish", { kind: "finish", status: "completed", limitHit });
    return { status: "completed" };
  } catch (err) {
    if (err instanceof PlanHandoff) return { status: "handoff" };
    const message = (err as Error)?.message ?? String(err);
    try {
      await io.step<FinishOutput>("finish-error", { kind: "finish", status: "failed", error: message.slice(0, 2000) });
    } catch {
      // the host will mark the run failed on its own
    }
    return { status: "failed" };
  }
}

/** A chat turn in the user's own agent: send it, wait (durably) for it to finish, record it. */
async function delegated(io: PlanIO): Promise<{ status: string }> {
  const start = await io.step<DelegateOutput>("delegate", { kind: "delegate", phase: "start" });
  if (!start.jobId) {
    await io.step<FinishOutput>("finish", { kind: "finish", status: "failed", error: start.error ?? "The agent couldn't be reached" });
    return { status: "failed" };
  }
  const ev = await io.waitForEvent(turnEventName(start.jobId), start.timeoutMs ?? 3_600_000);
  const end = await io.step<DelegateOutput>(`delegate-end-${start.jobId}`, { kind: "delegate", phase: "end", jobId: start.jobId, timedOut: !ev });
  const status = end.status ?? "failed";
  await io.step<FinishOutput>("finish", { kind: "finish", status, ...(status === "failed" ? { error: end.error ?? "The agent's turn failed" } : {}) });
  return { status };
}

async function awaitApproval(io: PlanIO, approvalId: string, timeoutMs: number): Promise<ToolDecision> {
  const current = await io.step<ApprovalOutput>(`approval-check-${approvalId}`, { kind: "approval", approvalId, mode: "check" });
  if (current.status === "approved") return "approved";
  if (current.status === "rejected") return "rejected";
  if (current.status === "expired") return "expired";
  const ev = await io.waitForEvent(approvalEventName(approvalId), timeoutMs);
  if (ev && "decision" in ev) return ev.decision;
  const final = await io.step<ApprovalOutput>(`approval-expire-${approvalId}`, { kind: "approval", approvalId, mode: "expire" });
  return final.status === "approved" ? "approved" : final.status === "rejected" ? "rejected" : "expired";
}
