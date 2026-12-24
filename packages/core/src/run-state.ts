// The life of an agent run, in one place. A run is worked on by several callers at once (the durable
// engine, the head start, Stop, the watchdog), each holding a copy it read before an await. So nobody
// writes a whole run back: status changes go through `advanceRun`, which refuses moves the table
// doesn't list, and everything else goes through `amendRun`, which can't touch the status.
import type { RunRecord, RunStatus } from "./types";

const NEXT: Record<RunStatus, RunStatus[]> = {
  // Straight to failed: no model key, or the engine didn't start.
  queued: ["running", "completed", "skipped", "failed", "cancelled"],
  running: ["waiting_approval", "completed", "failed", "cancelled"],
  // Back to running once the approval is decided. The run can also end while it waits.
  waiting_approval: ["running", "completed", "failed", "cancelled"],
  completed: [],
  skipped: [],
  failed: [],
  cancelled: [],
};

export const RUN_STATUSES = Object.keys(NEXT) as RunStatus[];
export const isTerminalRun = (s: RunStatus) => NEXT[s].length === 0;
export const ACTIVE_RUN_STATUSES = RUN_STATUSES.filter((s) => !isTerminalRun(s));
export const canAdvanceRun = (from: RunStatus, to: RunStatus) => NEXT[from].includes(to);

/** The run in its new status, or the very same object when that move isn't allowed. Ending stamps `endedAt`. */
export function advanceRun(run: RunRecord, to: RunStatus, now: number, error?: string | null): RunRecord {
  if (!canAdvanceRun(run.status, to)) return run;
  return { ...run, status: to, ...(isTerminalRun(to) ? { error: error ?? null, endedAt: now } : {}) };
}

/** What a step may record on a run besides its status. */
export type RunAmend = (current: RunRecord) => Partial<Pick<RunRecord, "steps" | "usage" | "loadedTools" | "failovers">>;

/** Applies a change to the stored run (never a copy), so two callers adding usage both count. */
export function amendRun(run: RunRecord, change: RunAmend): RunRecord {
  const { steps = run.steps, usage = run.usage, loadedTools = run.loadedTools, failovers = run.failovers } = change(run);
  return { ...run, steps, usage, loadedTools, ...(failovers ? { failovers } : {}) };
}
