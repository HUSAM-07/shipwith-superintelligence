// A project: its Delegate board, its agents and its settings.
import { Activity, CheckCircle2, ChevronDown, CircleSlash, FolderKanban, MessageCircle, Trash2, UserMinus, UserPlus, XCircle } from "@/components/icons";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useState } from "react";
import { Link, Navigate, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { modelLabel, type BotSummary, type Project, type ProviderId, type Task } from "@shipwith/core";
import { ServiceIcon } from "../components/Brand";
import { DelegateBoard, hhmm, rateOf, usd } from "../components/DelegateBoard";
import { confirmAction } from "../components/Confirm";
import { Modal } from "../components/controls";
import { EMOJIS } from "../components/NewProjectDialog";
import { Avatar, Field, Segmented, timeAgo } from "../components/ui";
import { api } from "../lib/api";
import { PROVIDER_MENU, recommendedFor } from "../lib/models";
import { actions, board, toast, useStore } from "../lib/store";
import { Page } from "./AppPages";
import { ShipTab } from "../components/coding/ShipTab";

const TABS = ["Board", "Ship", "Agents", "Settings"] as const;
type Tab = (typeof TABS)[number];

export function ProjectPage({ onNewAgent }: { onNewAgent: (projectId: string) => void }) {
  const { id = "" } = useParams();
  const project = useStore((s) => s.projects.find((p) => p.id === id));
  const loaded = useStore((s) => !!s.boards[id]);
  const [params] = useSearchParams();
  const linked = TABS.find((t) => t === params.get("tab")) ?? "Board";
  const [tab, setTab] = useState<Tab>(linked);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    if (id) board.load(id).catch((err) => toast((err as Error).message, "err"));
  }, [id]);
  useEffect(() => setTab(linked), [id, linked]);

  if (!project) return <Navigate to="/app" replace />;
  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <header className="shrink-0 px-5 pt-16 pb-3 sm:px-8 md:pt-8">
        <div className="mx-auto flex max-w-[1040px] flex-wrap items-center gap-3">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-secondary text-[24px] inset-ring inset-ring-border">{project.emoji}</span>
          <div className="min-w-[180px] flex-1">
            <h1 className="truncate text-display-md font-medium">{project.name}</h1>
            <div className="truncate text-[14px] text-muted-foreground">{project.description || `/${project.slug}`}</div>
          </div>
          <Segmented value={tab} options={TABS} onChange={setTab} className="w-full sm:w-[340px]" />
        </div>
      </header>
      <Page width={1040}>
        {tab === "Board" &&
          (loaded ? (
            <>
              <DelegateBoard projectId={id} onOpenTask={(t) => setOpen(t.id)} onAddAgent={() => onNewAgent(id)} />
              <DoneToday projectId={id} onOpen={(t) => setOpen(t.id)} />
            </>
          ) : (
            <div className="h-[360px] animate-pulse rounded-2xl bg-muted" />
          ))}
        {tab === "Ship" && <ShipTab project={project} />}
        {tab === "Agents" && <Agents project={project} onNewAgent={() => onNewAgent(id)} />}
        {tab === "Settings" && <Settings project={project} />}
      </Page>
      <TaskDrawer projectId={id} taskId={open} onClose={() => setOpen(null)} />
    </div>
  );
}

// ---------------------------------------------------------------- done today

function DoneToday({ projectId, onOpen }: { projectId: string; onOpen: (t: Task) => void }) {
  const tasks = useStore((s) => s.boards[projectId]?.tasks ?? []);
  const bots = useStore((s) => s.bots);
  const [show, setShow] = useState(true);
  const done = useMemo(() => tasks.filter((t) => t.finishedAt).sort((a, b) => b.finishedAt! - a.finishedAt!), [tasks]);
  if (!done.length) return null;
  const spent = done.reduce((s, t) => s + (t.cost ?? 0), 0);
  return (
    <section className="mt-6">
      <button className="flex w-full items-center gap-2 px-1 pb-2 text-[15px] text-muted-foreground hover:text-foreground" onClick={() => setShow((v) => !v)}>
        <ChevronDown size={16} className={`transition-transform ${show ? "" : "-rotate-90"}`} />
        Done today <span className="text-tertiary">· {done.length}</span>
        <span className="ml-auto tabular-nums">{usd(spent)} spent</span>
      </button>
      <AnimatePresence initial={false}>
        {show && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
            <div className="divide-y divide-border overflow-hidden rounded-xl bg-background shadow-card">
              {done.map((t) => {
                const took = t.startedAt && t.finishedAt ? (t.finishedAt - t.startedAt) / 60_000 : null;
                return (
                  <button key={t.id} onClick={() => onOpen(t)} className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-muted">
                    <StatusIcon status={t.status} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[15px] font-medium">{t.title}</span>
                      <span className="block truncate text-[13px] text-muted-foreground">
                        {t.botId && bots[t.botId] ? bots[t.botId].name : "Removed agent"} · {timeAgo(t.finishedAt!)}
                      </span>
                    </span>
                    <span className="shrink-0 text-right text-[13px] text-muted-foreground tabular-nums">
                      {took != null && (
                        <span className={took > t.estimateMin ? "text-foreground-2" : ""}>
                          {took < 1 ? "<1" : Math.round(took)}m <span className="text-tertiary">/ ~{t.estimateMin}m</span>
                        </span>
                      )}
                      <span className="block">{usd(t.cost ?? 0)}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
}

function StatusIcon({ status }: { status: Task["status"] }) {
  if (status === "done") return <CheckCircle2 size={18} className="shrink-0 text-success" />;
  if (status === "failed") return <XCircle size={18} className="shrink-0 text-destructive" />;
  return <CircleSlash size={18} className="shrink-0 text-tertiary" />;
}

const STATUS_LABEL: Record<Task["status"], string> = { unassigned: "Unassigned", queued: "Queued", running: "Running", done: "Done", failed: "Failed", cancelled: "Cancelled" };

// ---------------------------------------------------------------- task drawer

function TaskDrawer({ projectId, taskId, onClose }: { projectId: string; taskId: string | null; onClose: () => void }) {
  const task = useStore((s) => s.boards[projectId]?.tasks.find((t) => t.id === taskId));
  const agent = useStore((s) => (task?.botId ? s.bots[task.botId] : undefined));
  const bots = useStore((s) => s.bots);
  const agents = useMemo(() => Object.values(bots).filter((b) => b.projectId === projectId && !b.hidden).sort((a, b) => a.createdAt - b.createdAt), [bots, projectId]);
  const navigate = useNavigate();
  const [form, setForm] = useState({ title: "", body: "", estimate: "" });
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (task) setForm({ title: task.title, body: task.body, estimate: String(task.estimateMin) });
  }, [taskId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (task?.status !== "running") return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [task?.status]);
  if (!task) return <Modal open={false} onClose={onClose} title="Task">{null}</Modal>;

  const open = task.status === "unassigned" || task.status === "queued";
  const dirty = form.title.trim() !== task.title || form.body !== task.body || Number(form.estimate) !== task.estimateMin;
  const save = async () => {
    await board.updateTask(projectId, task.id, { title: form.title.trim() || task.title, body: form.body, estimateMin: Number(form.estimate) || task.estimateMin });
    onClose();
  };
  const elapsed = task.startedAt ? Math.round(((task.finishedAt ?? now) - task.startedAt) / 1000) : null;
  const fmt = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  const est = agent ? task.estimateMin * rateOf(agent) : null;

  return (
    <Modal open={!!taskId} onClose={onClose} title={STATUS_LABEL[task.status]} width={560}>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground">
          {task.services.map((s) => (
            <ServiceIcon key={s} name={s} size={15} />
          ))}
          {agent ? (
            <span>
              {task.status === "running" ? "Running on" : task.status === "queued" ? "Queued on" : "Done by"} <span className="font-medium text-foreground">{agent.name}</span>
            </span>
          ) : (
            <span>Not assigned</span>
          )}
          {task.createdBy !== "user" && <span>· added by {task.createdBy}</span>}
        </div>

        {(task.status === "running" || task.finishedAt) && (
          <div className="grid grid-cols-3 gap-2">
            <Stat label={task.finishedAt ? "Took" : "Elapsed"} value={elapsed != null ? fmt(elapsed) : "—"} sub={`est ~${task.estimateMin}m`} />
            <Stat label="Cost" value={task.cost != null ? usd(task.cost) : est != null ? `~${usd(est)}` : "—"} sub={task.cost != null ? "measured" : "estimated"} />
            <Stat label={task.finishedAt ? "Finished" : "Started"} value={hhmm((task.finishedAt ?? task.startedAt)!)} sub={timeAgo((task.finishedAt ?? task.startedAt)!)} />
          </div>
        )}

        {task.summary && <div className="rounded-xl bg-muted px-4 py-3 text-[14px] leading-relaxed whitespace-pre-wrap text-foreground-2 inset-ring inset-ring-border">{task.summary}</div>}

        {open && agents.length > 0 && (
          // The same as dragging the card onto an agent, for touch screens and keyboards.
          <div>
            <span className="label">{task.status === "queued" ? "Move to" : "Assign to"}</span>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {agents.map((a) => (
                <button
                  key={a.id}
                  disabled={a.id === task.botId}
                  onClick={() => board.assign(projectId, task, a.id).then(onClose)}
                  className="flex items-center gap-2 rounded-xl bg-muted py-1.5 pr-3 pl-1.5 text-[14px] inset-ring inset-ring-border transition-colors hover:bg-secondary disabled:opacity-50"
                >
                  <Avatar bot={a} size={24} />
                  {a.name}
                </button>
              ))}
            </div>
          </div>
        )}

        {open ? (
          <>
            <Field label="Title">
              <input className="input" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
            </Field>
            <Field label="Details" hint="What done looks like. The agent sees this with the title.">
              <textarea className="input min-h-28 text-[14px]" value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} />
            </Field>
            <Field label="Estimate (minutes)">
              <input className="input w-32" type="number" min={1} max={600} value={form.estimate} onChange={(e) => setForm({ ...form, estimate: e.target.value })} />
            </Field>
          </>
        ) : (
          <div>
            <div className="text-[18px] font-medium tracking-[-0.02em]">{task.title}</div>
            {task.body && <p className="mt-1 text-[14px] whitespace-pre-wrap text-muted-foreground">{task.body}</p>}
          </div>
        )}

        <div className="flex flex-wrap gap-2 border-t border-border pt-4">
          {agent && task.status !== "unassigned" && task.status !== "queued" && (
            <button className="btn btn-outline" onClick={() => navigate(`/app/bot/${agent.id}`)}>
              <MessageCircle size={15} /> Open {agent.name}'s chat
            </button>
          )}
          {agent && task.runId && (
            <button className="btn btn-outline" onClick={() => navigate(`/app/bot/${agent.id}/run/${task.runId}`)}>
              <Activity size={15} /> View trace
            </button>
          )}
          {task.status === "queued" && (
            <button className="btn btn-outline" onClick={() => board.unassign(projectId, task).then(onClose)}>
              Move to Unassigned
            </button>
          )}
          <button
            className="btn btn-ghost text-destructive"
            onClick={async () => {
              const running = task.status === "running";
              if (!(await confirmAction({ title: `Delete “${task.title}”?`, body: running ? "The agent stops working on it, and the task is gone for good." : "The task is gone for good.", action: running ? "Stop and delete" : "Delete task" }))) return;
              await board.deleteTask(projectId, task.id);
              onClose();
            }}
          >
            <Trash2 size={15} /> {task.status === "running" ? "Stop and delete" : "Delete"}
          </button>
          {open && (
            <button className="btn btn-primary ml-auto" disabled={!dirty} onClick={save}>
              Save
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="rounded-xl bg-muted px-3 py-2.5 inset-ring inset-ring-border">
      <div className="text-[12px] text-muted-foreground">{label}</div>
      <div className="text-[18px] font-medium tabular-nums">{value}</div>
      <div className="text-[12px] text-tertiary">{sub}</div>
    </div>
  );
}

// ---------------------------------------------------------------- agents

function Agents({ project, onNewAgent }: { project: Project; onNewAgent: () => void }) {
  const bots = useStore((s) => s.bots);
  const projects = useStore((s) => s.projects);
  const navigate = useNavigate();
  const mine = Object.values(bots).filter((b) => b.projectId === project.id).sort((a, b) => a.createdAt - b.createdAt);
  const others = Object.values(bots).filter((b) => b.projectId !== project.id && !b.hidden);
  const move = async (b: BotSummary, projectId: string | null) => {
    try {
      actions.upsertBot(await api.updateBot(b.id, { projectId }));
    } catch (err) {
      toast((err as Error).message, "err");
    }
  };
  return (
    <div className="space-y-6">
      <div className="overflow-hidden rounded-2xl bg-background shadow-card">
        {mine.length === 0 && <div className="px-5 py-8 text-center text-[15px] text-muted-foreground">No agents yet. Add one below, or move an existing one here.</div>}
        {mine.map((b) => (
          <div key={b.id} className="flex items-center gap-3 border-b border-border px-4 py-3 last:border-0">
            <Avatar bot={b} size={36} />
            <button className="min-w-0 flex-1 text-left" onClick={() => navigate(`/app/bot/${b.id}`)}>
              <span className="block truncate text-[15px] font-medium">{b.name}</span>
              <span className="block truncate text-[13px] text-muted-foreground">
                {modelLabel(b.model)} · {usd(rateOf(b))}/min · {b.role.split("\n")[0] || `@${b.handle}`}
              </span>
            </button>
            <button className="btn btn-ghost btn-icon h-9 w-9" title="Remove from project" aria-label={`Remove ${b.name} from project`} onClick={() => move(b, null)}>
              <UserMinus size={16} />
            </button>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button className="btn btn-primary" onClick={onNewAgent}>
          <UserPlus size={16} /> New agent
        </button>
        {others.length > 0 && (
          <select
            className="input w-auto"
            value=""
            onChange={(e) => {
              const b = bots[e.target.value];
              if (b) move(b, project.id);
            }}
          >
            <option value="">Move an agent here…</option>
            {others.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
                {b.projectId ? ` (from ${projects.find((p) => p.id === b.projectId)?.name ?? "another project"})` : ""}
              </option>
            ))}
          </select>
        )}
      </div>
      <p className="text-[13px] text-muted-foreground">An agent belongs to one project at a time. Moving it sends its queued tasks back to Unassigned; a task it's running finishes first.</p>
    </div>
  );
}

// ---------------------------------------------------------------- settings

function Settings({ project }: { project: Project }) {
  const navigate = useNavigate();
  const supabase = useStore((s) => s.supabase);
  const initial = () => ({ name: project.name, emoji: project.emoji, description: project.description, defaultModel: project.defaultModel ?? "", defaultProvider: project.defaultProvider ?? ("openrouter" as ProviderId), supabaseRef: project.supabaseRef ?? "" });
  const [form, setForm] = useState(initial);
  useEffect(() => setForm(initial()), [project.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = async () => {
    const saved = await board.updateProject(project.id, {
      name: form.name.trim() || project.name,
      emoji: form.emoji,
      description: form.description,
      defaultModel: form.defaultModel.trim() || null,
      defaultProvider: form.defaultProvider,
      ...(supabase?.configured ? { supabaseRef: form.supabaseRef || null } : {}),
    });
    if (saved) toast("Saved", "ok");
  };
  const remove = async () => {
    if (!(await confirmAction({ title: `Delete ${project.name}?`, body: "Its tasks are deleted and running ones stop. Its agents and files stay, without a project.", action: "Delete project" }))) return;
    try {
      await board.deleteProject(project.id);
      navigate("/app");
    } catch (e) {
      toast((e as Error).message, "err");
    }
  };
  return (
    <div className="max-w-[560px] space-y-4">
      <Field label="Icon">
        <div className="flex flex-wrap gap-1.5">
          {EMOJIS.map((e) => (
            <button key={e} onClick={() => setForm({ ...form, emoji: e })} className={`flex h-10 w-10 items-center justify-center rounded-xl text-[20px] transition-colors ${form.emoji === e ? "bg-secondary ring-2 ring-foreground" : "bg-muted hover:bg-secondary"}`}>
              {e}
            </button>
          ))}
        </div>
      </Field>
      <Field label="Name">
        <input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
      </Field>
      <Field label="Description" hint="Every agent in the project sees this in its instructions.">
        <textarea className="input min-h-24 text-[14px]" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
      </Field>
      <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-2">
        <Field label="New agents' provider">
          <select className="input" value={form.defaultProvider} onChange={(e) => setForm({ ...form, defaultProvider: e.target.value as ProviderId, defaultModel: "" })}>
            {PROVIDER_MENU.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Default model" hint="Empty: the provider's default.">
          <input className="input font-mono text-[12.5px]" placeholder={form.defaultProvider === "litellm" ? "your proxy's model name" : (recommendedFor(form.defaultProvider)[2]?.id ?? recommendedFor(form.defaultProvider)[0]?.id ?? "")} value={form.defaultModel} onChange={(e) => setForm({ ...form, defaultModel: e.target.value })} />
        </Field>
      </div>
      <Field
        label="Database"
        hint={
          supabase?.configured ? (
            "Agents in this project use this Supabase project when you say @Supabase."
          ) : (
            <>
              Connect Supabase in <Link className="underline" to="/app/connect">Connect Apps</Link> to link a database.
            </>
          )
        }
      >
        <select className="input" disabled={!supabase?.configured} value={form.supabaseRef} onChange={(e) => setForm({ ...form, supabaseRef: e.target.value })}>
          <option value="">None</option>
          {(supabase?.projects ?? []).map((p) => (
            <option key={p.ref} value={p.ref}>
              {p.name} ({p.region})
            </option>
          ))}
        </select>
      </Field>
      <div className="flex gap-2">
        <button className="btn btn-primary" onClick={save}>
          Save changes
        </button>
        <button className="btn btn-ghost ml-auto text-destructive" onClick={remove}>
          <Trash2 size={15} /> Delete project
        </button>
      </div>
    </div>
  );
}
