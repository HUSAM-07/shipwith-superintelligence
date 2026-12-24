// The agent at work, inline as the last thing in the chat (not floating over the composer, where
// it hid the newest messages): what it's doing now, the step and how long, and your notes queued
// for its next step, each with Now (interrupt) and ×. Stop is the header's. Our own build of the behaviour
// AffectUI's Agent Steering describes (a Pro component, so nothing is copied). A message sent
// while the agent works joins the run at its next step (the server queues it). When the run's role
// fails over (a usage limit, a sign-out), a line says where the work continued.
import { formatElapsed, isRunActive, runLine, type BotSummary } from "@shipwith/core";
import { motion } from "motion/react";
import { useEffect, useState } from "react";
import { ArrowRight, X, Zap } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { peekModels, useConnections } from "../../lib/connections";
import { actions, useStore, type RunFailover } from "../../lib/store";
import { failoverNotice } from "./RunStatus.logic";
import { Avatar, Thinking } from "../ui";

export function RunStatus({ bot }: { bot: BotSummary }) {
  const run = useStore((s) => s.runs[bot.id]);
  const activity = useStore((s) => s.activity[bot.id]);
  const notes = useStore((s) => s.notes[bot.id]) ?? [];
  const failovers = (useStore((s) => s.failovers[bot.id]) ?? []).filter((f) => f.runId === run?.id);
  const line = runLine(run, activity, bot.status);
  const [, tick] = useState(0);

  useEffect(() => {
    void actions.loadNotes(bot.id);
  }, [bot.id, line.visible]);
  useEffect(() => {
    if (!line.visible) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [line.visible]);

  if (!line.visible) return null;
  const timing = run && isRunActive(run) ? `Step ${Math.max(1, run.steps)} · ${formatElapsed(run.startedAt)}` : null;

  return (
    <motion.section initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2 }} aria-label={`${bot.name} is working`} className="space-y-2">
      <div className="flex min-h-8 items-center gap-2.5">
        <Avatar bot={bot} size={22} />
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
          {/* Only the label is live: the ticking timer would be read out every second. */}
          <span aria-live="polite">{line.waiting ? <span className="text-[13px] font-medium text-warning">{line.label}</span> : <Thinking label={line.label} />}</span>
          {timing && <span className="text-[12px] text-muted-foreground tabular-nums">{timing}</span>}
        </span>
      </div>
      {failovers.length > 0 && <Failovers failovers={failovers} />}
      {notes.length > 0 && (
        <div className="ml-8 space-y-1.5">
          <div className="flex items-center gap-1.5 section-label">
            Queued for its next step
            <Badge variant="secondary" className="h-4 px-1.5 tabular-nums">
              {notes.length}
            </Badge>
          </div>
          <ul className="space-y-1.5">
            {notes.map((n) => (
              <li key={n.id} className="flex items-start gap-1 rounded-xl bg-muted py-1 pr-1 pl-3 text-[13px]">
                <span className="min-w-0 flex-1 py-1 leading-snug break-words">{n.text}</span>
                <Button variant="ghost" size="sm" className="rounded-full" onClick={() => actions.interrupt(bot.id)} title="Interrupt the current step and act on this now">
                  <Zap weight="fill" /> Now
                </Button>
                <Button variant="ghost" size="icon-sm" className="rounded-full text-muted-foreground" onClick={() => actions.retractNote(bot.id, n.id)} aria-label="Take back this note">
                  <X weight="bold" />
                </Button>
              </li>
            ))}
          </ul>
          <p className="text-[11.5px] text-muted-foreground">
            <span className="kbd">↵</span> adds to its next step · <span className="kbd">⌘ ↵</span> interrupts now
          </p>
        </div>
      )}
    </motion.section>
  );
}

/** "Hit Claude · work's 5-hour limit · continued on OpenRouter · Sonnet 5.5", one line per failover. */
function Failovers({ failovers }: { failovers: RunFailover[] }) {
  const { connections } = useConnections();
  return (
    <ul className="ml-8 space-y-1">
      {failovers.map((f) => (
        <li key={f.at} className="flex items-center gap-1.5 text-[12.5px] text-muted-foreground">
          <ArrowRight size={13} className="shrink-0 text-flare" />
          {failoverNotice(f, connections ?? [], (id) => peekModels(id).data)}
        </li>
      ))}
    </ul>
  );
}
