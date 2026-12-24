// Widgets in the chat: the Trace Waterfall and the Context Map rendered inline, from a widget
// entry's props (see WidgetData in @shipwith/core). The catalog in core decides what exists; this
// registry decides how each one draws. A trace is fetched live by its run id; a context map shows
// the snapshot taken at that moment, with "Now" to compare against the current one.
//
// Widgets can offer follow-up questions ("ask"): they post a chat message, only from a click.
import { WIDGETS, type ContextMapData, type RunRecord, type Span, type WidgetData, type WidgetName } from "@shipwith/core";
import { Activity, AlertTriangle, ChevronDown, Copy, Layers, Maximize2, MessageCircleQuestion } from "@/components/icons";
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api } from "../../lib/api";
import { useStore } from "../../lib/store";
import { ContextMap } from "../ContextMap";
import { RunChain } from "../chat/RunChain";
import { copyThreadId } from "../chat/ShareMenu";
import { fmtCost, fmtDur, TraceWaterfall, type TraceStatus } from "../TraceWaterfall";

/** How a widget posts a follow-up question into its chat. Provided by the chat view. */
export const WidgetActions = createContext<{ botId: string; ask: (text: string) => void } | null>(null);

const ACTIVE = new Set<RunRecord["status"]>(["queued", "running", "waiting_approval"]);
const ASK_MAX = 500;

// ---------------------------------------------------------------- data hooks

/** A run and its spans: loaded once, then grown by live span events while the run is active. */
export function useTrace(botId: string, runId: string | undefined) {
  const liveSpans = useStore((s) => (runId ? s.spans[runId] : undefined));
  const liveRun = useStore((s) => (runId && s.runs[botId]?.id === runId ? s.runs[botId] : null));
  const [loaded, setLoaded] = useState<{ run: RunRecord; spans: Span[] } | null>(null);
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    setLoaded(null);
    setMissing(false);
    if (runId) api.trace(botId, runId).then(setLoaded, () => setMissing(true));
  }, [botId, runId]);
  const run = liveRun ?? loaded?.run ?? null;
  const spans = useMemo(() => {
    const byId = new Map((loaded?.spans ?? []).map((s) => [s.id, s]));
    for (const s of Object.values(liveSpans ?? {})) byId.set(s.id, s);
    return [...byId.values()];
  }, [loaded, liveSpans]);
  const active = !!run && ACTIVE.has(run.status);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(t);
  }, [active]);
  const status: TraceStatus = active ? "live" : run?.status === "failed" ? "failed" : "done";
  const root = spans.find((s) => s.parentId === null);
  return { run, spans, status, now: active ? now : Date.now(), loading: !loaded && !missing, missing, title: (root?.input ?? "").split("\n")[0] };
}

// ---------------------------------------------------------------- the frame

/** The components draw their own cards; the frame adds a caption above and the follow-ups below. */
function WidgetCard({ icon, caption, href, asks = [], right, children }: { icon: ReactNode; caption?: string; href?: string; asks?: string[]; right?: ReactNode; children: ReactNode }) {
  const actions = useContext(WidgetActions);
  const [asked, setAsked] = useState(false);
  return (
    <section className="w-full min-w-0 space-y-2">
      {(caption || right) && (
        <div className="flex min-w-0 items-center gap-1.5 text-[12.5px] text-muted-foreground">
          {caption && <span className="shrink-0 text-foreground-2">{icon}</span>}
          <span className="min-w-0 flex-1 truncate">{caption}</span>
          {right}
        </div>
      )}
      {children}
      {(href || (actions && asks.length > 0)) && (
        <div className="flex flex-wrap items-center gap-1.5">
          {actions &&
            asks.map((q) => (
              <button
                key={q}
                type="button"
                disabled={asked}
                // Only a click asks, once per widget: a widget never talks on its own.
                onClick={() => {
                  setAsked(true);
                  actions.ask(q.slice(0, ASK_MAX));
                }}
                className="chip cursor-pointer text-[12px] transition-colors hover:bg-secondary disabled:cursor-default disabled:opacity-50"
              >
                <MessageCircleQuestion size={12} /> {q}
              </button>
            ))}
          {href && (
            <Link to={href} className="chip ml-auto text-[12px] text-muted-foreground hover:text-foreground">
              <Maximize2 size={11} /> Full view
            </Link>
          )}
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- trace

export function TraceWidget({ botId, runId, compact = false }: { botId: string; runId: string; compact?: boolean }) {
  const t = useTrace(botId, runId);
  const body = t.missing ? (
    <p className="px-1 py-2 text-[13px] text-muted-foreground">This run's trace isn't available any more.</p>
  ) : t.loading ? (
    <div className="h-[120px] animate-pulse rounded-xl bg-muted" />
  ) : t.spans.length === 0 ? (
    <p className="px-1 py-2 text-[13px] text-muted-foreground">This run finished before traces were recorded.</p>
  ) : (
    <TraceWaterfall title={t.title || "Run"} status={t.status} spans={t.spans} now={t.now} />
  );
  if (compact) return body;
  return (
    <WidgetCard
      icon={<Activity size={13} strokeWidth={2.4} />}
      href={`/app/bot/${botId}/run/${runId}`}
      asks={t.status === "failed" ? ["Why did this run fail?"] : ["Why did this take as long as it did?", "What cost the most here?"]}
    >
      {body}
    </WidgetCard>
  );
}

// ---------------------------------------------------------------- context

export function ContextWidget({ botId, snapshot, tokens }: { botId: string; snapshot?: ContextMapData; tokens?: { before: number; after: number } }) {
  const bot = useStore((s) => s.bots[botId]);
  const [now, setNow] = useState<ContextMapData | null>(null);
  const [showNow, setShowNow] = useState(!snapshot);
  useEffect(() => {
    if (showNow && !now) api.context(botId).then(setNow).catch(() => {});
  }, [showNow, now, botId]);
  const data = showNow ? now : snapshot;
  const agent = data ? { id: botId, name: bot?.name ?? "Agent", modelLabel: data.modelLabel, vendor: data.vendor, window: data.window } : null;
  // The chat row already says what this is; only compaction adds its numbers.
  const caption = tokens ? `History ~${Math.round(tokens.before / 1000)}k → ~${Math.round(tokens.after / 1000)}k tokens` : undefined;
  return (
    <WidgetCard
      icon={<Layers size={13} strokeWidth={2.4} />}
      caption={caption}
      href={`/app/bot/${botId}/context`}
      asks={["What do you remember about me?", "What could you forget to free up space?"]}
      right={
        snapshot ? (
          <span className="flex shrink-0 rounded-md bg-muted p-0.5 text-[11.5px] inset-ring inset-ring-border" role="tablist" aria-label="Which context">
            {(["Then", "Now"] as const).map((label) => (
              // Then: the snapshot taken when this was shown. Now: the context as it is.
              <button key={label} role="tab" aria-selected={(label === "Now") === showNow} onClick={() => setShowNow(label === "Now")} className={`rounded-sm px-2 py-0.5 ${(label === "Now") === showNow ? "bg-card text-foreground shadow-card" : "text-muted-foreground"}`}>
                {label}
              </button>
            ))}
          </span>
        ) : null
      }
    >
      {data && agent ? <ContextMap data={data} agents={[agent]} agentId={botId} onSelectAgent={() => {}} /> : <div className="h-[200px] animate-pulse rounded-xl bg-muted" />}
    </WidgetCard>
  );
}

// ---------------------------------------------------------------- registry

const REGISTRY: Record<WidgetName, (p: { botId: string; data: WidgetData }) => ReactNode> = {
  trace: ({ botId, data }) => (data.props.runId ? <TraceWidget botId={botId} runId={data.props.runId} /> : null),
  context: ({ botId, data }) => <ContextWidget botId={botId} snapshot={data.snapshot} tokens={data.tokens} />,
};

/** A widget entry, drawn by name; anything the app doesn't know shows a quiet placeholder. */
export function WidgetView({ botId, data }: { botId: string; data: WidgetData }) {
  const draw = REGISTRY[data.widget as WidgetName];
  if (!draw || !(data.widget in WIDGETS)) return <span className="chip text-[12px] text-muted-foreground">This widget can't be shown here.</span>;
  return <>{draw({ botId, data })}</>;
}

// ---------------------------------------------------------------- run receipts

/** Under a run's last message: time · cost · steps. Click for the trace inline; failed runs open. */
export function RunReceipt({ botId, run }: { botId: string; run: RunRecord }) {
  const failed = run.status === "failed";
  const [open, setOpen] = useState(failed);
  if (!run.endedAt || ACTIVE.has(run.status)) return null;
  const secs = fmtDur(run.endedAt - run.startedAt);
  return (
    <div className="min-w-0">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11.5px] tabular-nums transition-colors hover:bg-muted ${failed ? "text-destructive" : "text-tertiary hover:text-foreground-2"}`}
      >
        {failed ? <AlertTriangle size={11} /> : <Activity size={11} />}
        {secs}
        {run.usage.cost > 0 && <span>· {fmtCost(run.usage.cost)}</span>}
        <span>
          · {run.steps} step{run.steps === 1 ? "" : "s"}
        </span>
        {!!run.failovers?.length && <span>· switched model</span>}
        {failed && <span>· failed</span>}
        <ChevronDown size={11} className={`transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {failed && run.threadId && (
        <p className="mt-1 flex flex-wrap items-center gap-1.5 pl-2 text-[12px] text-muted-foreground">
          To report this, quote
          <button
            type="button"
            onClick={() => copyThreadId(run.threadId!)}
            aria-label={`Copy thread ID ${run.threadId}`}
            className="inline-flex items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 font-mono text-[11.5px] text-foreground-2 transition-colors hover:bg-secondary hover:text-foreground"
          >
            {run.threadId} <Copy size={11} />
          </button>
        </p>
      )}
      {open && (
        <div className="mt-2 space-y-3">
          <RunChain run={run} />
          <TraceWidget botId={botId} runId={run.id} />
        </div>
      )}
    </div>
  );
}
