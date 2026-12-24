// What changed in an agent's week, for the Change Summary in its overview.
import type { RunWeek } from "@shipwith/core";
import type { MetricChange } from "@/components/agents-ui/components/change-summary/change-summary";

const hours = (ms: number) => (ms < 60_000 ? `${Math.round(ms / 1000)}s` : ms < 3_600_000 ? `${Math.round(ms / 60_000)} min` : `${(ms / 3_600_000).toFixed(1)} h`);
const usd = (n: number) => `$${n < 1 ? n.toFixed(3) : n.toFixed(2)}`;

/** Null unless both weeks had runs: with nothing to compare against, "up from 0" says nothing. */
export function weekChanges(current: RunWeek, previous: RunWeek): MetricChange[] | null {
  if (!(current.finished + current.failed) || !(previous.finished + previous.failed)) return null;
  const row = (label: string, now: number, was: number, show: (n: number) => string, better: "up" | "down" | null): MetricChange => {
    // Compared as shown, so "$0.10 from $0.10" never claims to have moved.
    const direction = show(now) === show(was) ? "flat" : now > was ? "up" : "down";
    const change = direction === "flat" ? `${show(now)}, the same` : `${show(now)}, ${direction} from ${show(was)}`;
    return { label, change, direction, tone: direction === "flat" || !better ? "neutral" : direction === better ? "good" : "bad" };
  };
  return [
    row("Runs finished", current.finished, previous.finished, String, "up"),
    ...(current.failed || previous.failed ? [row("Runs failed", current.failed, previous.failed, String, "down")] : []),
    row("Time working", current.ms, previous.ms, hours, null),
    ...(current.cost || previous.cost ? [row("Cost", current.cost, previous.cost, usd, null)] : []),
  ];
}
