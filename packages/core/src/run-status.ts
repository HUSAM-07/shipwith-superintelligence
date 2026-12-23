// The line a chat shows at the end of its messages while the agent works: whether to show it, what
// it says, and how long the run has gone. Pure, so the wording is tested in one place.
import type { BotStatus } from "./protocol";
import { isTerminalRun } from "./run-state";
import type { RunRecord } from "./types";

/** What the agent is doing this moment, from the live `run.activity` events. */
export interface RunActivity {
  step: string;
  detail?: string;
}

export interface RunLine {
  /** Show the line at all: a run is going, or the agent says it's working before its run loads. */
  visible: boolean;
  /** Blocked on you (an approval): the line goes still instead of animating. */
  waiting: boolean;
  label: string;
}

export function isRunActive(run: Pick<RunRecord, "status"> | undefined | null): boolean {
  return !!run && !isTerminalRun(run.status);
}

export function runLine(run: Pick<RunRecord, "status"> | undefined | null, activity: RunActivity | undefined | null, botStatus: BotStatus): RunLine {
  const active = isRunActive(run);
  const visible = active || botStatus === "working";
  if (run?.status === "waiting_approval") return { visible, waiting: true, label: "Waiting for your approval" };
  const step = activity?.step;
  const detail = activity?.detail?.trim();
  const label =
    step === "tool"
      ? detail
        ? `Using ${detail}`
        : "Using a tool"
      : step === "reviewing"
        ? detail
          ? `Auto Review is checking ${detail}`
          : "Auto Review is checking"
        : step === "subagent"
          ? "A sub-agent is working"
          : step === "compacted"
            ? "Tidying up its memory"
            : run?.status === "queued"
              ? "Starting"
              : "Thinking";
  return { visible, waiting: false, label };
}

/** "21s", "4m 05s", "1h 02m": how long since `since`, never negative. */
export function formatElapsed(since: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - since) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m`;
}
