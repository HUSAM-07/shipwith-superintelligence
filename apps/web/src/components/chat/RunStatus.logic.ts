// What a run's failovers say: the chain drawn under it, and one line of words (03-connect-ux.md §7): "Hit Claude · work's 5-hour
// limit · continued on OpenRouter · Sonnet 5.5". Names come from the account's connections and
// whatever model lists have loaded; ids stand in for anything unknown.
import { modelLabel, type Model, type ModelSelection, type RunFailure, type RunRecord } from "@shipwith/core";
import type { ConnectionView } from "../../lib/api";
import { limitedWindows } from "../../lib/connections.logic";

export interface Failover {
  from: ModelSelection;
  to: ModelSelection | null;
  failure: RunFailure;
}

export function failoverNotice(f: Failover, conns: Pick<ConnectionView, "id" | "label" | "status">[], models: (connectionId: string) => Model[] | null): string {
  const from = conns.find((c) => c.id === f.from.connectionId);
  const fromLabel = from?.label ?? "a connection";
  const what =
    f.failure.reason === "usage_limit"
      ? `Hit ${fromLabel}'s ${(limitedWindows(from?.status)[0]?.label ?? "usage").replace(/ (window|limit)$/i, "")} limit`
      : f.failure.reason === "unauthenticated"
        ? `${fromLabel} is signed out`
        : f.failure.reason === "not_installed"
          ? `${fromLabel} isn't installed`
          : `${fromLabel} failed`;
  if (!f.to) return `${what} · no fallback left`;
  const to = conns.find((c) => c.id === f.to!.connectionId);
  const model = models(f.to.connectionId)?.find((m) => m.id === f.to!.model)?.label ?? modelLabel(f.to.model);
  return `${what} · continued on ${to?.label ?? "the next link"} · ${model}`;
}

/** Why a link was left, in a few words: "5-hour limit reached", "Signed out". */
function whyLeft(f: Failover, conn: Pick<ConnectionView, "status"> | undefined): string {
  switch (f.failure.reason) {
    case "usage_limit":
      return `${(limitedWindows(conn?.status)[0]?.label ?? "Usage").replace(/ (window|limit)$/i, "")} limit reached`;
    case "unauthenticated":
      return "Signed out";
    case "not_installed":
      return "Not installed";
    default:
      return f.failure.message.split("\n")[0].slice(0, 80) || "Failed";
  }
}

export interface ChainLink {
  id: string;
  model: string;
  provider: string;
  driverId?: string;
  status: "trying" | "failed" | "answered";
  startedAt: number;
  duration?: number;
  error?: string;
}

/** Every model a run tried, in order: the ones it left, then the one it ended (or still is) on. */
export function chainOf(run: RunRecord, conns: Pick<ConnectionView, "id" | "label" | "status" | "driverId">[], models: (connectionId: string) => Model[] | null): ChainLink[] {
  const hops = run.failovers ?? [];
  const link = (s: ModelSelection, i: number, startedAt: number): Omit<ChainLink, "status"> => {
    const conn = conns.find((c) => c.id === s.connectionId);
    return { id: `${i}`, model: models(s.connectionId)?.find((m) => m.id === s.model)?.label ?? modelLabel(s.model), provider: conn?.label ?? "Removed connection", driverId: conn?.driverId, startedAt };
  };
  const out: ChainLink[] = [];
  let at = run.startedAt;
  hops.forEach((h, i) => {
    out.push({ ...link(h.from, i, at), status: "failed", duration: h.at - at, error: whyLeft(h, conns.find((c) => c.id === h.from.connectionId)) });
    at = h.at;
  });
  const to = hops[hops.length - 1]?.to;
  if (!to) return out;
  const last = link(to, hops.length, at);
  if (!run.endedAt) out.push({ ...last, status: "trying" });
  else if (run.status === "completed" || run.status === "skipped") out.push({ ...last, status: "answered", duration: run.endedAt - at });
  else out.push({ ...last, status: "failed", duration: run.endedAt - at, error: run.status === "cancelled" ? "Stopped" : (run.error?.split("\n")[0].slice(0, 80) ?? "Failed") });
  return out;
}
