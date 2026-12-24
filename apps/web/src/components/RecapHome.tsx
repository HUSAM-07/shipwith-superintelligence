// The /app home when something happened while you were away: agentsUI's Agent Recap. Every agent's
// pending approvals, failures and finished work on one timeline and in three lanes (needs you, failed,
// done), so you start with what needs you instead of whichever chat is first in the sidebar.
import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { Approval, BotSummary, Notification, NotificationKind } from "@shipwith/core";
import { AgentRecap, type RecapEvent } from "@/components/agents-ui/components/agent-recap/agent-recap";
import { actions, notes, toast, useStore } from "../lib/store";
import { toolVerb } from "./Chat";
import { Avatar } from "./ui";

type Source = { approval: Approval } | { note: Notification };

const FAILED = new Set<NotificationKind>(["run.failed", "task.failed", "routine.failed", "coding.failed"]);
const DONE = new Set<NotificationKind>(["message", "routine.done", "task.done", "coding.review", "coding.deployed"]);
const HOUR = 3600_000;
const face = (bot?: BotSummary) =>
  bot && (
    <span data-face="" className="flex">
      <Avatar bot={bot} size={18} />
    </span>
  );

/** What the recap shows: every pending approval, and the failures and results you haven't seen. */
export function useRecap() {
  const approvals = useStore((s) => s.approvals);
  const bots = useStore((s) => s.bots);
  const items = useStore((s) => s.notifications.items);
  return useMemo(() => {
    const sources = new Map<string, Source>();
    const events: RecapEvent[] = [];
    for (const a of approvals) {
      if (a.status !== "pending") continue;
      const id = `a:${a.id}`;
      sources.set(id, { approval: a });
      events.push({
        id,
        at: a.createdAt,
        kind: "needs",
        title: `${bots[a.botId]?.name ?? "A bot"} wants to ${toolVerb(a.tool)}`,
        detail: a.tool === "shell" ? String(a.args.command) : a.reason,
        logo: face(bots[a.botId]),
        action: "Allow",
        doneLabel: "Allowed",
      });
    }
    // Approval notices are covered by the approvals above.
    for (const n of items) {
      const kind = n.readAt ? null : FAILED.has(n.kind) ? "failed" : DONE.has(n.kind) ? "done" : null;
      if (!kind) continue;
      const id = `n:${n.id}`;
      sources.set(id, { note: n });
      events.push({ id, at: n.createdAt, kind, title: n.title, detail: n.body || undefined, logo: face(n.botId ? bots[n.botId] : undefined), ...(kind === "failed" ? { action: "Open", doneLabel: "Opened" } : {}) });
    }
    return { events, sources };
  }, [approvals, bots, items]);
}

export function RecapHome({ events, sources }: ReturnType<typeof useRecap>) {
  const navigate = useNavigate();
  // An allowed request leaves the store; keep its card so it reads "Allowed" instead of vanishing.
  const [handled, setHandled] = useState<RecapEvent[]>([]);
  const shown = useMemo(() => [...events, ...handled.filter((h) => !events.some((e) => e.id === h.id))], [events, handled]);
  // The timeline starts a little before the oldest event (at least an hour back, at most a day).
  const [since] = useState(() => {
    const now = Date.now();
    const oldest = Math.min(now, ...events.map((e) => Number(e.at)));
    return Math.max(now - 24 * HOUR, Math.min(oldest - HOUR / 4, now - HOUR));
  });

  const open = (n: Notification) => {
    void notes.read([n.id]);
    navigate(n.link ?? (n.botId ? `/app/bot/${n.botId}` : "/app/inbox"));
  };
  const onAction = (e: RecapEvent, action: "primary" | "review") => {
    const src = sources.get(e.id);
    if (!src) return;
    if ("note" in src) return open(src.note);
    if (action === "review") return navigate(`/app/bot/${src.approval.botId}`);
    return actions.decide(src.approval, "approve").then(
      (r) => {
        if (r.status !== "approved") throw new Error(r.status); // it had expired or was answered elsewhere, and leaves the list
        setHandled((h) => [...h, e]);
      },
      (err: Error) => {
        toast(err.message, "err");
        throw err; // the card goes back to Allow
      },
    );
  };

  return (
    <div className="flex flex-1 justify-center overflow-y-auto px-4 pt-16 pb-10 md:pt-20">
      <div className="w-full max-w-[804px] space-y-3">
        <AgentRecap events={shown} since={since} onAction={onAction} undoable={false} replay={500} />
        <p className="px-1 text-[13px] text-muted-foreground">
          Older and read notices are in{" "}
          <Link to="/app/inbox" className="text-foreground underline-offset-4 hover:underline">
            Notifications
          </Link>
          .
        </p>
      </div>
    </div>
  );
}
