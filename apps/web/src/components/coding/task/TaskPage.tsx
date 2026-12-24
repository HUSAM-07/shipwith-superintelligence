// A pipeline-v2 task as a page (02 §10, 03 §6.2): a header whose one primary action comes from the
// task's state (and says why when it can't be taken), the stage strip, a timeline of what happened
// on the left, and the Spec, Changes, Checks, Review, Preview and Activity tabs on the right. The
// page holds a snapshot and catches up from the event log by seq on every `task.updated`.
import { primaryAction, STAGE_TITLES, waitingLabel, type AgentEvent, type TaskState } from "@shipwith/core";
import { Activity, AlertTriangle, ArrowLeft, Ban, Check, CheckCheck, Code, ExternalLink, FileText, GitPullRequest, ListChecks, Loader2, Monitor, Rocket } from "@/components/icons";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, ApiError, type TaskActivityRow, type TaskCommandBody, type TaskEventRow, type TaskSnapshot } from "../../../lib/api";
import { SHARED_OPENROUTER } from "../../../lib/connections";
import { onCodingEvent, toast } from "../../../lib/store";
import { confirmAction } from "../../Confirm";
import { ModelPicker } from "../../chat/ModelPicker/ModelPicker";
import { usePickerSources } from "../../chat/ModelPicker/usePickerSources";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../kobra/tabs";
import { Trace, TraceDescription, TraceIcon, TraceLine, TraceTitle } from "../../ui/trace";
import { ActivityTab, ChangesTab, ChecksTab, PreviewTab, ReviewTab, SpecTab } from "./TaskTabs";
import { appendActivity, builderPick, defaultTab, stageStrip, tabBadges, timeline, type ItemStatus, type TabId } from "./task.logic";

export interface TaskData {
  task: TaskState;
  seq: number;
  events: TaskEventRow[];
  activity: TaskActivityRow[];
  outbox: TaskSnapshot["outbox"];
}

/** The snapshot, kept current: `task.updated` fetches the events after our seq (or a fresh snapshot). */
export function useTaskData(taskId: string | undefined) {
  const [data, setData] = useState<TaskData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const load = useCallback(
    async (after?: number) => {
      if (!taskId) return;
      const snap = await api.taskV2(taskId, after);
      if (!snap.task) return;
      seq.current = Math.max(seq.current, snap.seq);
      setData((d) => {
        const fresh = !d || snap.reset || after === undefined;
        const events = fresh ? snap.events : [...d.events, ...snap.events.filter((e) => e.seq > (d.events.at(-1)?.seq ?? 0))];
        return { task: snap.task!, seq: snap.seq, events, activity: snap.activity, outbox: snap.outbox };
      });
    },
    [taskId],
  );
  useEffect(() => {
    setData(null);
    setError(null);
    seq.current = 0;
    load().catch((e) => setError((e as Error).message));
    return onCodingEvent((e) => {
      if (e.type === "resynced" || (e.type === "task.updated" && e.taskId === taskId && e.seq > seq.current)) load(seq.current).catch(() => {});
      if (e.type === "task.activity" && e.taskId === taskId) setData((d) => (d ? { ...d, activity: appendActivity(d.activity, e.turnId, e.event as AgentEvent) } : d));
    });
  }, [taskId, load]);
  return { data, error, reload: () => load(seq.current) };
}

/** Sends a person's command; one click is one command id, so a retried request can't apply twice. */
export function useTaskCommand(taskId: string, onDone: () => void) {
  const [busy, setBusy] = useState<string | null>(null);
  const send = useCallback(
    async (body: TaskCommandBody, key: string = body.type) => {
      setBusy(key);
      const commandId = crypto.randomUUID().replace(/-/g, "");
      try {
        await api.taskCommand(taskId, { ...body, commandId });
        onDone();
        return true;
      } catch (e) {
        toast(e instanceof ApiError ? (e.detail ?? e.message) : (e as Error).message, "err");
        return false;
      } finally {
        setBusy(null);
      }
    },
    [taskId, onDone],
  );
  return { busy, send };
}

const TABS: { id: TabId; label: string; icon: typeof FileText }[] = [
  { id: "spec", label: "Spec", icon: FileText },
  { id: "changes", label: "Changes", icon: Code },
  { id: "checks", label: "Checks", icon: ListChecks },
  { id: "review", label: "Review", icon: CheckCheck },
  { id: "preview", label: "Preview", icon: Monitor },
  { id: "activity", label: "Activity", icon: Activity },
];

const STATUS_TONE: Record<ItemStatus, string> = { done: "text-success", active: "text-primary", failed: "text-destructive", pending: "text-muted-foreground" };

export function TaskPage() {
  const { id: projectId = "", taskId = "" } = useParams();
  const { data, error, reload } = useTaskData(taskId);
  const { busy, send } = useTaskCommand(taskId, () => void reload());
  const [tab, setTab] = useState<TabId | null>(null);
  useEffect(() => setTab(null), [taskId]);

  if (error) return <div className="mx-auto max-w-3xl p-6 text-[14px] text-destructive">{error}</div>;
  if (!data) return <div className="mx-auto h-[420px] max-w-6xl animate-pulse rounded-2xl bg-muted p-6" />;
  const s = data.task;
  const current = tab ?? defaultTab(s);
  return (
    <div className="mx-auto w-full max-w-7xl space-y-4 px-4 py-5 sm:px-6">
      <Header s={s} projectId={projectId} busy={busy} send={send} onTab={setTab} />
      <div className="grid gap-4 lg:grid-cols-[300px_minmax(0,1fr)]">
        <Timeline s={s} events={data.events} onTab={setTab} />
        <section className="min-w-0 rounded-2xl bg-card p-3 shadow-card sm:p-4">
          <Tabs value={current} onValueChange={(v) => setTab(v as TabId)}>
            <TabsList aria-label="Task views">
              {TABS.map((t) => {
                const badge = tabBadges(s)[t.id];
                return (
                  <TabsTrigger key={t.id} value={t.id} icon={<t.icon size={14} />}>
                    {t.label}
                    {badge && <span className={`ml-1.5 rounded-full px-1.5 text-[11px] font-medium tabular-nums ${badge.tone === "warn" ? "bg-warning-subtle text-warning" : "bg-info-subtle text-info"}`}>{badge.count}</span>}
                  </TabsTrigger>
                );
              })}
            </TabsList>
            <TabsContent value="spec">
              <SpecTab s={s} busy={busy} send={send} />
            </TabsContent>
            <TabsContent value="changes">{current === "changes" && <ChangesTab s={s} busy={busy} send={send} />}</TabsContent>
            <TabsContent value="checks">
              <ChecksTab s={s} />
            </TabsContent>
            <TabsContent value="review">
              <ReviewTab s={s} busy={busy} send={send} />
            </TabsContent>
            <TabsContent value="preview">{current === "preview" && <PreviewTab s={s} />}</TabsContent>
            <TabsContent value="activity">
              <ActivityTab s={s} activity={data.activity} outbox={data.outbox} />
            </TabsContent>
          </Tabs>
        </section>
      </div>
    </div>
  );
}

// The shared OpenRouter key isn't a connection of the account's own, so the builder can't name it.
const builderUnusable = (c: { id: string }) => (c.id === SHARED_OPENROUTER ? "Builder turns need a connection of your own: add one under Settings → Models" : null);

/**
 * Who builds: the person's pick, ahead of the project's code.builder role. Turns never resume an
 * agent session (each prompt carries the spec), so any connection can take the next turn: no lock.
 */
function BuilderPicker({ s, busy, send }: { s: TaskState; busy: string | null; send: (b: TaskCommandBody) => Promise<boolean> }) {
  const { sources, loading, failed } = usePickerSources(builderUnusable);
  const pick = builderPick(s);
  if (!pick.editable && !pick.value.length) return null;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground">
      <span>Builder</span>
      {pick.editable ? (
        <ModelPicker sources={sources} value={pick.value} onChange={(v) => send({ type: "builder.set", builder: v[0] ?? null })} variant="field" side="bottom" align="start" placeholder="From your roles" loading={loading} failed={failed} />
      ) : (
        <span className="text-foreground-2">{s.turns.findLast((t) => t.connectionId === pick.value[0]?.connectionId)?.label ?? pick.value[0]?.model}</span>
      )}
      {pick.chosen && pick.editable && (
        <button className="text-[12.5px] hover:text-foreground disabled:opacity-50" disabled={!!busy} onClick={() => send({ type: "builder.set", builder: null })}>
          Use the role's
        </button>
      )}
      {!pick.chosen && pick.value.length > 0 && <span className="text-[12.5px]">· from your roles</span>}
    </div>
  );
}

function Header({ s, projectId, busy, send, onTab }: { s: TaskState; projectId: string; busy: string | null; send: (b: TaskCommandBody) => Promise<boolean>; onTab: (t: TabId) => void }) {
  const action = primaryAction(s);
  const strip = stageStrip(s);
  const run = () => {
    switch (action.kind) {
      case "confirm_council":
        return send({ type: "council.confirm" });
      case "answer_questions":
        return onTab("spec");
      case "approve_spec":
        return send({ type: "spec.approve" });
      case "retry":
        return send({ type: "retry" });
      case "merge":
        return send({ type: "merge.request" });
      case "open_pr":
      case "view_deploy":
        return void window.open(action.url, "_blank", "noopener");
    }
  };
  const live = s.stage !== "settled" && s.stage !== "cancelled";
  return (
    <header className="space-y-3">
      <Link to={`/app/project/${projectId}`} className="inline-flex items-center gap-1.5 text-[13px] text-muted-foreground hover:text-foreground">
        <ArrowLeft size={14} /> Back to the project
      </Link>
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-[22px] font-medium tracking-[-0.02em] text-balance">{s.title}</h1>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-muted-foreground">
            <span className={`font-medium ${s.stage === "failed" ? "text-destructive" : "text-foreground-2"}`}>{STAGE_TITLES[s.stage]}</span>
            {live && <span>· {waitingLabel(s)}</span>}
            {s.pr && (
              <a className="inline-flex items-center gap-1 hover:text-foreground" href={s.pr.url} target="_blank" rel="noreferrer">
                · <GitPullRequest size={13} /> #{s.pr.number}
              </a>
            )}
            {s.costUsd > 0 && <span className="tabular-nums">· ${s.costUsd.toFixed(3)} in model calls</span>}
          </p>
          <BuilderPicker s={s} busy={busy} send={send} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {s.stage === "human_review" && !s.humanApproved && (
            <button className="btn h-9" disabled={!!busy} onClick={() => send({ type: "pr.approve" })}>
              <Check size={15} /> Approve
            </button>
          )}
          {s.stage === "monitoring" && s.monitor?.regressed && (
            <button className="btn h-9" disabled={!!busy} onClick={() => send({ type: "settle" })}>
              Settle anyway
            </button>
          )}
          {live && s.stage !== "failed" && (
            <button className="btn h-9 text-muted-foreground" disabled={!!busy} onClick={async () => (await confirmAction({ title: "Cancel this task?", body: "The agent stops and its working copy is removed. Anything it pushed stays on GitHub.", action: "Cancel task" })) && send({ type: "cancel" })}>
              <Ban size={15} /> Cancel
            </button>
          )}
          {action.kind !== "wait" && (
            <span className="flex flex-col items-end">
              <button className="btn btn-primary h-9" disabled={!action.gate.ok || !!busy} onClick={run} aria-describedby={action.gate.ok ? undefined : "primary-why"}>
                {busy ? <Loader2 size={15} className="animate-spin" /> : action.kind === "merge" ? <GitPullRequest size={15} /> : action.kind === "view_deploy" ? <Rocket size={15} /> : action.kind === "open_pr" ? <ExternalLink size={15} /> : <Check size={15} />}
                {action.label}
              </button>
              {!action.gate.ok && action.gate.reason && (
                <span id="primary-why" className="mt-1 max-w-[280px] text-right text-[12px] text-muted-foreground">
                  {action.gate.reason}
                </span>
              )}
            </span>
          )}
        </div>
      </div>
      <ol className="flex gap-1.5" aria-label="Stages">
        {strip.map((x) => (
          <li key={x.label} className="min-w-0 flex-1">
            <div className={`h-1.5 rounded-full ${x.status === "done" ? "bg-success" : x.status === "active" ? "bg-primary" : x.status === "failed" ? "bg-destructive" : "bg-muted"}`} />
            <span className={`mt-1 block truncate text-[12px] font-medium ${STATUS_TONE[x.status]}`}>{x.label}</span>
          </li>
        ))}
      </ol>
      {s.stage === "failed" && s.error && (
        <div role="alert" className="flex items-start gap-2 rounded-xl bg-destructive-subtle px-3 py-2.5 text-[13px] text-destructive">
          <AlertTriangle size={15} className="mt-0.5 shrink-0" />
          <span className="min-w-0 whitespace-pre-wrap break-words">{s.error}</span>
        </div>
      )}
    </header>
  );
}

function Timeline({ s, events, onTab }: { s: TaskState; events: TaskEventRow[]; onTab: (t: TabId) => void }) {
  const items = useMemo(() => timeline(s, events), [s, events]);
  return (
    <aside className="min-w-0 rounded-2xl bg-card p-4 shadow-card lg:sticky lg:top-4 lg:max-h-[calc(100dvh-2rem)] lg:overflow-y-auto">
      <h2 className="mb-3 text-[13px] font-medium text-foreground-2">Timeline</h2>
      {!items.length ? (
        <p className="text-[13px] text-muted-foreground">Nothing yet.</p>
      ) : (
        <Trace>
          {items.map((it) => (
            <button key={it.id} type="button" onClick={() => it.tab && onTab(it.tab)} disabled={!it.tab} className="w-full! flex-col items-start gap-0.5 disabled:cursor-default">
              <TraceLine status={it.status === "active" ? "running" : it.status === "failed" ? "error" : it.status === "pending" ? "pending" : undefined}>
                <TraceIcon>{it.status === "active" ? <Loader2 size={14} className="animate-spin" /> : it.status === "failed" ? <AlertTriangle size={14} /> : <Check size={14} />}</TraceIcon>
                <TraceTitle>{it.title}</TraceTitle>
              </TraceLine>
              {it.detail && <TraceDescription className="line-clamp-2 pl-6 text-[12px] break-words">{it.detail}</TraceDescription>}
            </button>
          ))}
        </Trace>
      )}
    </aside>
  );
}
