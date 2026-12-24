// The Queue: the work waiting for your agents and how fast it moves, read-only. Our own build of the
// behaviour AffectUI's Agent Queue describes (a Pro component, so nothing is copied). Each agent works
// on one run at a time, so the agents are the workers: waiting wakes queue in their inboxes, a run
// is a lane's growing bar, and finished runs land in Done or Failed. Refreshes every few seconds.
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Activity, Check, X } from "@/components/icons";
import { api, type QueueSnapshot } from "../lib/api";
import { useStore } from "../lib/store";
import { Avatar } from "../components/ui";
import { Page, PageHeader } from "./AppPages";

const MIN = 60_000;
const DEPTH_WINDOW = 30 * MIN;
const DEPTH_STEP = 30_000;

const ago = (ms: number) => (ms < MIN ? `${Math.max(1, Math.round(ms / 1000))}s` : ms < 60 * MIN ? `${Math.round(ms / MIN)}m` : `${Math.round(ms / (60 * MIN))}h`);
const duration = (ms: number) => (ms < MIN ? `${Math.round(ms / 1000)}s` : `${Math.floor(ms / MIN)}m ${String(Math.round((ms % MIN) / 1000)).padStart(2, "0")}s`);

function p95(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
}

export function QueuePage() {
  const [snap, setSnap] = useState<QueueSnapshot | null>(null);
  const [error, setError] = useState("");
  const bots = useStore((s) => s.bots);
  const [, tick] = useState(0);

  useEffect(() => {
    let live = true;
    const load = () =>
      api.queue().then(
        (s) => live && (setSnap(s), setError("")),
        (e: Error) => live && setError(e.message),
      );
    void load();
    const poll = setInterval(load, 5000);
    const clock = setInterval(() => tick((n) => n + 1), 1000);
    return () => {
      live = false;
      clearInterval(poll);
      clearInterval(clock);
    };
  }, []);

  const view = useMemo(() => {
    if (!snap) return null;
    const now = snap.at;
    const agents = snap.agents.filter((a) => bots[a.botId] && !bots[a.botId].hidden);
    const waiting = agents.flatMap((a) => a.waiting.map((w) => ({ ...w, botId: a.botId }))).sort((x, y) => x.receivedAt - y.receivedAt);
    const runs = agents.flatMap((a) => a.runs.map((r) => ({ ...r, botId: a.botId })));
    const ended = runs.filter((r) => r.endedAt);
    const midnight = new Date(now).setHours(0, 0, 0, 0);
    const today = ended.filter((r) => r.endedAt! >= midnight);
    const lastTen = ended.filter((r) => r.endedAt! >= now - 10 * MIN).length;
    const waits = runs.filter((r) => r.startedAt >= now - 60 * MIN).map((r) => r.startedAt - r.waitedFrom);
    // Depth: at each moment, the runs not started yet plus the wakes still waiting now.
    const depth: number[] = [];
    for (let t = now - DEPTH_WINDOW; t <= now; t += DEPTH_STEP) {
      depth.push(runs.filter((r) => r.waitedFrom <= t && r.startedAt > t).length + waiting.filter((w) => w.receivedAt <= t).length);
    }
    return {
      agents,
      waiting,
      running: agents.filter((a) => a.active).length,
      throughput: lastTen / 10,
      waitP95: p95(waits),
      done: today.filter((r) => r.status === "completed").length,
      failed: today.filter((r) => r.status === "failed").length,
      depth,
    };
  }, [snap, bots]);

  return (
    <div className="flex h-full flex-1 flex-col">
      <PageHeader width={960} title="Queue" sub="The work waiting for your agents, and how fast it moves" icon={<Activity size={21} strokeWidth={2.2} />} />
      <Page width={960}>
        {!view ? (
          <div className="py-16 text-center text-sm text-muted-foreground">{error || "Loading the queue…"}</div>
        ) : (
          <div className="space-y-4">
            <section className="overflow-hidden rounded-xl bg-card">
              <div className="flex items-center gap-2 border-b border-border px-4 py-3 text-[14px] font-medium">
                Queue
                <span className="inline-flex items-center gap-1.5 rounded-full bg-success-subtle px-2 py-0.5 text-[11.5px] font-medium text-success">
                  <span className="orb-pulse size-1.5 rounded-full bg-success text-success" /> Live
                </span>
              </div>
              <dl className="grid grid-cols-2 divide-border sm:grid-cols-4 sm:divide-x">
                <Stat label="Waiting" value={String(view.waiting.length)} />
                <Stat label="Running" value={String(view.running)} of={`/${view.agents.length}`} />
                <Stat label="Throughput" value={view.throughput >= 10 || view.throughput === 0 ? String(Math.round(view.throughput)) : view.throughput.toFixed(1)} of="/min" />
                <Stat label="Wait p95" value={view.waitP95 == null ? "–" : duration(view.waitP95)} />
              </dl>
            </section>

            <div className="grid gap-4 lg:grid-cols-2">
              <section className="rounded-xl bg-card p-4">
                <h2 className="mb-2 section-label">
                  Waiting <span className="ml-1 tabular-nums text-foreground">{view.waiting.length}</span>
                </h2>
                {view.waiting.length === 0 ? (
                  <p className="py-6 text-center text-[13px] text-muted-foreground">Nothing waiting.</p>
                ) : (
                  <ul className="space-y-1.5">
                    {view.waiting.map((w) => (
                      <li key={w.id} className="flex items-center gap-2.5 rounded-lg bg-background px-3 py-2 text-[13px] ring-1 ring-border">
                        <Avatar bot={bots[w.botId]} size={20} />
                        <span className="min-w-0 flex-1 truncate">{w.text || w.kind.replace("_", " ")}</span>
                        <span className="shrink-0 text-[12px] tabular-nums text-muted-foreground">{ago(Date.now() - w.receivedAt)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section className="rounded-xl bg-card p-4">
                <h2 className="mb-2 section-label">Agents</h2>
                <ul className="space-y-1.5">
                  {view.agents.map((a) => {
                    const bot = bots[a.botId];
                    const running = a.active ? Date.now() - a.active.startedAt : 0;
                    return (
                      <li key={a.botId}>
                        <Link to={`/app/bot/${a.botId}`} className="flex items-center gap-2.5 rounded-lg px-1 py-1.5 text-[13px] transition-colors hover:bg-muted">
                          <Avatar bot={bot} size={22} status={bot.status} />
                          <span className="w-24 shrink-0 truncate font-medium">{bot.name}</span>
                          {a.active ? (
                            <span className="relative h-6 min-w-0 flex-1 overflow-hidden rounded-md bg-muted">
                              {/* Grows toward a two-minute mark, then fills: how long this run has had the agent. */}
                              <span className={`absolute inset-y-0 left-0 rounded-md ${a.active.status === "waiting_approval" ? "bg-warning-subtle" : "bg-brand-subtle"} transition-[width] duration-1000`} style={{ width: `${Math.min(100, 8 + (running / (2 * MIN)) * 92)}%` }} />
                              <span className="relative flex h-full items-center px-2 text-[12px] text-foreground-2 tabular-nums">
                                {a.active.status === "waiting_approval" ? "Waiting for you" : `Step ${Math.max(1, a.active.steps)}`} · {duration(running)}
                              </span>
                            </span>
                          ) : (
                            <span className="flex-1 text-[12px] text-muted-foreground">Idle</span>
                          )}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
                <div className="mt-3 grid grid-cols-2 gap-2">
                  <div className="flex items-center gap-2 rounded-lg bg-background px-3 py-2 ring-1 ring-border">
                    <Check size={14} weight="bold" className="text-success" />
                    <span className="text-[16px] font-medium tabular-nums">{view.done}</span>
                    <span className="section-label">Done today</span>
                  </div>
                  <div className="flex items-center gap-2 rounded-lg bg-background px-3 py-2 ring-1 ring-border">
                    <X size={14} weight="bold" className="text-destructive" />
                    <span className={`text-[16px] font-medium tabular-nums ${view.failed ? "text-destructive" : ""}`}>{view.failed}</span>
                    <span className="section-label">Failed today</span>
                  </div>
                </div>
              </section>
            </div>

            <section className="rounded-xl bg-card p-4">
              <h2 className="mb-2 section-label">Queue depth · last 30 minutes</h2>
              <DepthChart values={view.depth} />
            </section>
          </div>
        )}
      </Page>
    </div>
  );
}

function Stat({ label, value, of }: { label: string; value: string; of?: string }) {
  return (
    <div className="border-border px-4 py-3 not-last:border-b sm:not-last:border-b-0 max-sm:odd:border-r">
      <dt className="section-label">{label}</dt>
      <dd className="mt-0.5 text-[22px] font-medium tabular-nums">
        {value}
        {of && <span className="text-[14px] text-muted-foreground">{of}</span>}
      </dd>
    </div>
  );
}

/** A small area chart of how many wakes waited, sampled every 30 seconds. */
function DepthChart({ values }: { values: number[] }) {
  const w = 600;
  const h = 120;
  const max = Math.max(2, ...values);
  const x = (i: number) => (i / Math.max(1, values.length - 1)) * w;
  const y = (v: number) => h - 6 - (v / max) * (h - 18);
  const line = values.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const last = values[values.length - 1] ?? 0;
  return (
    <figure className="m-0">
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="h-28 w-full text-chart-3" role="img" aria-label={`Queue depth over the last 30 minutes; ${last} waiting now, at most ${Math.max(...values, 0)}.`}>
        <line x1="0" x2={w} y1={y(max / 2)} y2={y(max / 2)} className="stroke-border" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
        <path d={`${line} L${w},${h} L0,${h} Z`} className="fill-current opacity-15" />
        <path d={line} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
      </svg>
      <figcaption className="mt-1 flex justify-between text-[11.5px] text-muted-foreground tabular-nums">
        <span>30m ago</span>
        <span>
          max {Math.max(...values, 0)} · now {last}
        </span>
      </figcaption>
    </figure>
  );
}
