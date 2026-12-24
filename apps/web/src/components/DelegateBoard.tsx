// The Delegate board: a project's Unassigned tasks on the left, its agents and their queues on the
// right. Drag a card onto an agent (or press its number) to queue it there; the agent works through
// its queue one task at a time. With Auto on, new tasks go to whoever will be free first.
import { GripVertical, Plus, UserPlus } from "@/components/icons";
import { AnimatePresence, motion, useMotionValue } from "motion/react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { fallbackCostPerMin, modelLabel, type BotSummary, type Task } from "@shipwith/core";
import { board, toast, useStore } from "../lib/store";
import { ServiceIcon, Sparkle } from "./Brand";
import { Avatar } from "./ui";
import { liquidSpring } from "../lib/motion";

const MIN = 60_000;
/** Chips shown per agent before the rest collapse into "+N". */
const MAX_CHIPS = 3;

export const hhmm = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
export const usd = (n: number) => `$${n.toFixed(2)}`;
export const rateOf = (a: BotSummary) => a.costPerMin ?? fallbackCostPerMin(a.model);

/** Minutes a task still needs: its estimate, or what's left of it once running (at least 1). */
export function remainingMin(t: Task, now: number): number {
  if (t.status !== "running" || !t.startedAt) return t.estimateMin;
  return Math.max(1, t.estimateMin - (now - t.startedAt) / MIN);
}

/** An agent's running task first, then its queue in order. */
export function queueOf(tasks: Task[], botId: string): Task[] {
  const mine = tasks.filter((t) => t.botId === botId && (t.status === "running" || t.status === "queued"));
  return mine.sort((a, b) => (a.status === "running" ? -1 : b.status === "running" ? 1 : a.position - b.position || a.createdAt - b.createdAt));
}

const busyUntil = (queue: Task[], now: number) => now + queue.reduce((m, t) => m + remainingMin(t, now), 0) * MIN;

function useNow(every = 15_000): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(t);
  }, [every]);
  return now;
}


// ---------------------------------------------------------------- pieces

export function Services({ task, size = 15 }: { task: Task; size?: number }) {
  if (!task.services.length) return null;
  return (
    <span className="flex items-center gap-1">
      {task.services.map((s) => (
        <ServiceIcon key={s} name={s} size={size} />
      ))}
    </span>
  );
}

function Estimate({ task }: { task: Task }) {
  return task.estimating ? <span className="animate-pulse text-tertiary">Estimating…</span> : <span>~{task.estimateMin} min</span>;
}

export function Spinner() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" className="bd-spin shrink-0" aria-hidden>
      <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2" />
      <path d="M8 2a6 6 0 0 1 6 6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

export function CardBody({ task }: { task: Task }) {
  return (
    <>
      <GripVertical size={14} className="mt-[3px] shrink-0 text-tertiary" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] font-medium tracking-[-0.012em] text-foreground">{task.title}</span>
        <span className="mt-1 flex items-center gap-1.5 text-[13px] text-muted-foreground">
          <Services task={task} />
          <Estimate task={task} />
        </span>
      </span>
    </>
  );
}

export const cardClass = "flex w-full items-start gap-2 rounded-xl select-none [-webkit-touch-callout:none] bg-elevated px-3 py-2.5 text-left shadow-card";

function Switch({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      role="switch"
      aria-checked={on}
      aria-label="Auto-assign"
      onClick={() => onChange(!on)}
      className={`relative h-[22px] w-[40px] shrink-0 rounded-full transition-colors duration-300 ${on ? "bg-brand" : "bg-muted inset-ring inset-ring-border"}`}
    >
      <motion.span
        className="absolute top-[2px] left-[2px] h-[18px] w-[18px] rounded-full bg-background shadow-card"
        animate={{ x: on ? 18 : 0 }}
        transition={liquidSpring}
      />
    </button>
  );
}

// ---------------------------------------------------------------- board

type Drag = { task: Task; ox: number; oy: number; w: number; chip: boolean };
type Pending = { task: Task; sx: number; sy: number; el: HTMLElement; chip: boolean; timer?: number };

/** Touch picks a card up on a long press, so a plain swipe still scrolls the page. */
const LONG_PRESS_MS = 280;

export function DelegateBoard({ projectId, onOpenTask, onAddAgent }: { projectId: string; onOpenTask: (t: Task) => void; onAddAgent: () => void }) {
  const data = useStore((s) => s.boards[projectId]);
  const project = useStore((s) => s.projects.find((p) => p.id === projectId));
  const bots = useStore((s) => s.bots);
  const navigate = useNavigate();
  const now = useNow();
  const [drag, setDrag] = useState<Drag | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [hint, setHint] = useState(false);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const mx = useMotionValue(0);
  const my = useMotionValue(0);
  const pending = useRef<Pending | null>(null);
  const dragRef = useRef<Drag | null>(null);

  const agents = useMemo(() => Object.values(bots).filter((b) => b.projectId === projectId && !b.hidden).sort((a, b) => a.createdAt - b.createdAt), [bots, projectId]);
  const tasks = data?.tasks ?? [];
  const unassigned = tasks.filter((t) => t.status === "unassigned").sort((a, b) => a.position - b.position || a.createdAt - b.createdAt);
  const queues = useMemo(() => new Map(agents.map((a) => [a.id, queueOf(tasks, a.id)])), [agents, tasks]);
  const inQueues = agents.reduce((sum, a) => sum + queues.get(a.id)!.reduce((m, t) => m + remainingMin(t, now), 0) * rateOf(a), 0);
  const auto = !!project?.autoAssign;

  const drop = (task: Task, target: string | null) => {
    if (!target) return;
    if (target === "unassigned") {
      if (task.status === "queued") board.unassign(projectId, task);
      return;
    }
    if (task.status === "running") return toast("A running task can't be moved.");
    if (task.botId === target) return;
    board.assign(projectId, task, target);
  };
  // Window listeners outlive renders; they read the latest closure through this ref.
  const latest = useRef({ drop, agents, onOpenTask });
  latest.current = { drop, agents, onOpenTask };

  const hitTest = (x: number, y: number): string | null => {
    for (const el of document.elementsFromPoint(x, y)) {
      const id = (el as HTMLElement).dataset?.drop;
      if (id) return id;
    }
    return null;
  };

  /** The card under the pointer becomes the drag ghost, held where it was grabbed. */
  const lift = (p: Pending) => {
    const r = p.el.getBoundingClientRect();
    const d: Drag = { task: p.task, ox: p.sx - r.left, oy: p.sy - r.top, w: Math.max(r.width, 260), chip: p.chip };
    dragRef.current = d;
    document.body.style.cursor = "grabbing";
    document.body.style.userSelect = "none";
    mx.set(p.sx - d.ox);
    my.set(p.sy - d.oy);
    setDrag(d);
  };

  const endDrag = () => {
    clearTimeout(pending.current?.timer);
    pending.current = null;
    dragRef.current = null;
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
    setDrag(null);
    setOver(null);
  };

  useEffect(() => {
    const move = (e: PointerEvent) => {
      const p = pending.current;
      if (!p) return;
      if (!dragRef.current) {
        const moved = Math.hypot(e.clientX - p.sx, e.clientY - p.sy);
        // A touch that moves before the long press fires is a scroll, not a drag.
        if (p.timer !== undefined) return moved > 8 ? endDrag() : undefined;
        if (moved < 5) return;
        lift(p);
      }
      const d = dragRef.current!;
      mx.set(e.clientX - d.ox);
      my.set(e.clientY - d.oy);
      setOver(hitTest(e.clientX, e.clientY));
    };
    const up = (e: PointerEvent) => {
      const p = pending.current;
      const d = dragRef.current;
      if (!p) return;
      if (!d) {
        clearTimeout(p.timer);
        pending.current = null;
        latest.current.onOpenTask(p.task); // a click, not a drag
        return;
      }
      latest.current.drop(d.task, hitTest(e.clientX, e.clientY));
      endDrag();
    };
    const key = (e: KeyboardEvent) => {
      const d = dragRef.current;
      if (d && e.key === "Escape") return endDrag();
      const n = Number(e.key);
      if (!Number.isInteger(n) || n < 1 || n > 9) return;
      const agent = latest.current.agents[n - 1];
      if (!agent) return;
      // While dragging, or with a card focused: the number sends it to that agent.
      const focused = (document.activeElement as HTMLElement | null)?.dataset?.taskId;
      const task = d?.task ?? tasksRef.current.find((t) => t.id === focused);
      if (!task) return;
      e.preventDefault();
      latest.current.drop(task, agent.id);
      if (d) endDrag();
    };
    // Once a card is lifted by touch, finger movement drags it instead of scrolling the page.
    const holdScroll = (e: TouchEvent) => dragRef.current && e.preventDefault();
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", endDrag);
    window.addEventListener("keydown", key);
    window.addEventListener("touchmove", holdScroll, { passive: false });
    return () => {
      window.removeEventListener("touchmove", holdScroll);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", endDrag);
      window.removeEventListener("keydown", key);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const tasksRef = useRef(tasks);
  tasksRef.current = tasks;

  const grab = (task: Task, chip: boolean) => (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0 || task.id.startsWith("tmp_")) return;
    const p: Pending = { task, sx: e.clientX, sy: e.clientY, el: e.currentTarget, chip };
    if (e.pointerType === "touch") {
      p.timer = window.setTimeout(() => {
        p.timer = undefined;
        navigator.vibrate?.(8);
        lift(p);
      }, LONG_PRESS_MS);
    }
    pending.current = p;
  };
  const onCardKey = (task: Task) => (e: ReactKeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onOpenTask(task);
    }
  };

  const addTask = async () => {
    const title = draft.trim();
    if (!title) return setAdding(false);
    setDraft("");
    await board.addTask(projectId, title);
  };

  const preview = (a: BotSummary) => {
    if (!drag) return null;
    const queue = queues.get(a.id)!.filter((t) => t.id !== drag.task.id);
    const add = drag.task.estimateMin;
    return { cost: add * rateOf(a), add, until: busyUntil(queue, now) + add * MIN };
  };
  const badges = hint || !!drag;

  return (
    <section className="@container overflow-hidden rounded-2xl bg-background shadow-card">
      <header className="flex items-center gap-2.5 border-b border-border px-5 py-4">
        <Sparkle size={15} id="delegate-spark" />
        <h2 className="text-[16px] font-medium tracking-[-0.015em]">Delegate</h2>
        <div className="relative min-w-0 flex-1 overflow-hidden">
          <AnimatePresence mode="wait" initial={false}>
            <motion.span
              key={auto ? "auto" : "manual"}
              initial={{ opacity: 0, y: 6, filter: "blur(4px)" }}
              animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
              exit={{ opacity: 0, y: -6, filter: "blur(4px)" }}
              transition={{ duration: 0.22 }}
              className="block truncate text-[15px] text-muted-foreground"
            >
              {auto ? "New tasks go to whoever is free first" : "Drag a task onto an agent"}
            </motion.span>
          </AnimatePresence>
        </div>
        <span className={`text-[15px] transition-colors ${auto ? "text-foreground" : "text-muted-foreground"}`}>Auto</span>
        <Switch on={auto} onChange={(v) => board.updateProject(projectId, { autoAssign: v })} />
      </header>

      {/* Side by side once the board itself is wide enough, whatever the viewport. */}
      <div className="grid gap-5 p-4 @2xl:grid-cols-[minmax(0,320px)_minmax(0,1fr)]">
        {/* Unassigned */}
        <div
          data-drop="unassigned"
          className={`flex min-h-[220px] flex-col rounded-xl bg-card p-2 transition-shadow duration-200 ${drag?.chip && over === "unassigned" ? "inset-ring-[1.5px] inset-ring-running/40" : ""}`}
        >
          <div className="flex items-center gap-2 px-2 pt-1.5 pb-2.5 text-[15px] text-muted-foreground">
            Unassigned
            <span className="flex h-[20px] min-w-[20px] items-center justify-center rounded-sm bg-elevated px-1 text-[12px] font-medium text-foreground-2 shadow-card">{unassigned.length}</span>
          </div>
          <div className="flex flex-col gap-2" onPointerEnter={() => setHint(true)} onPointerLeave={() => setHint(false)}>
            {unassigned.map((t) => {
              // While dragged, the card's layoutId belongs to the floating copy; a plain faded element
              // holds its place (a layout element here would be hidden by Motion's crossfade).
              if (drag?.task.id === t.id) {
                return (
                  <div key={`${t.id}-ghost`} className={`${cardClass} opacity-45`}>
                    <CardBody task={t} />
                  </div>
                );
              }
              return (
                <motion.div
                  key={t.id}
                  layout
                  layoutId={`task-${t.id}`}
                  transition={liquidSpring}
                  data-task-id={t.id}
                  tabIndex={0}
                  role="button"
                  aria-label={`${t.title}. Press 1 to ${Math.min(9, agents.length)} to assign, Enter for details.`}
                  onPointerDown={grab(t, false)}
                  onKeyDown={onCardKey(t)}
                  onFocus={() => setHint(true)}
                  onBlur={() => setHint(false)}
                  className={`${cardClass} cursor-grab outline-none transition-opacity focus-visible:ring-2 focus-visible:ring-running/40`}
                >
                  <CardBody task={t} />
                </motion.div>
              );
            })}
          </div>
          <div className="mt-2">
            {adding ? (
              <input
                autoFocus
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") addTask();
                  if (e.key === "Escape") {
                    setDraft("");
                    setAdding(false);
                  }
                }}
                onBlur={() => !draft.trim() && setAdding(false)}
                placeholder="What needs doing?"
                className="w-full rounded-xl bg-elevated px-3 py-2.5 text-[15px] ring-[1.5px] ring-running/40 outline-none placeholder:text-tertiary"
              />
            ) : (
              <button onClick={() => setAdding(true)} className="flex w-full items-center gap-1.5 rounded-xl px-3 py-2 text-[14px] text-muted-foreground transition-colors hover:bg-elevated hover:text-foreground">
                <Plus size={15} /> Add a task
              </button>
            )}
          </div>
        </div>

        {/* Agents */}
        <div className="min-w-0">
          <div className="flex items-center justify-between px-1 pt-1.5 pb-2 text-[15px] text-muted-foreground">
            <span>Agents</span>
            <span className="tabular-nums">{usd(inQueues)} in queues</span>
          </div>
          {agents.length === 0 ? (
            <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border px-6 py-10 text-center">
              <span className="text-[15px] text-muted-foreground">No agents in this project yet.</span>
              <button className="btn btn-primary" onClick={onAddAgent}>
                <UserPlus size={16} /> Add an agent
              </button>
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              {agents.map((a, i) => {
                const queue = queues.get(a.id)!;
                const target = drag && over === a.id;
                const p = target ? preview(a) : null;
                const shown = queue.slice(0, MAX_CHIPS);
                return (
                  <div
                    key={a.id}
                    data-drop={a.id}
                    className={`flex gap-3.5 rounded-xl px-2.5 py-2.5 transition-[background-color,box-shadow] duration-200 ${
                      target ? "bg-running-subtle ring-1 ring-running/40" : drag ? "bg-background shadow-card" : ""
                    }`}
                  >
                    <Avatar bot={a} size={36} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <button className="truncate text-[16px] font-medium tracking-[-0.015em] hover:underline" onClick={() => navigate(`/app/bot/${a.id}`)}>
                          {a.name}
                        </button>
                        <AnimatePresence>
                          {badges && i < 9 && (
                            <motion.span
                              initial={{ opacity: 0, scale: 0.6 }}
                              animate={{ opacity: 1, scale: 1 }}
                              exit={{ opacity: 0, scale: 0.6 }}
                              transition={{ duration: 0.15, delay: i * 0.025 }}
                              className="flex h-[20px] min-w-[20px] items-center justify-center rounded-sm bg-elevated text-[12px] font-medium text-foreground-2 shadow-card"
                            >
                              {i + 1}
                            </motion.span>
                          )}
                        </AnimatePresence>
                        <span className="ml-auto flex shrink-0 items-center gap-2">
                          {p ? (
                            <>
                              <span className="text-[14px] font-medium text-running tabular-nums">+{usd(p.cost)}</span>
                              <span className="rounded-md bg-elevated px-2 py-0.5 text-[14px] font-medium text-running shadow-card tabular-nums">
                                +{p.add}m until {hhmm(p.until)}
                              </span>
                            </>
                          ) : queue.length ? (
                            <span className="rounded-sm bg-muted px-2 py-0.5 text-[13.5px] font-medium text-foreground-2 tabular-nums">Busy until {hhmm(busyUntil(queue, now))}</span>
                          ) : (
                            <span className="rounded-sm bg-success-subtle px-2 py-0.5 text-[13.5px] font-medium text-success">Free</span>
                          )}
                        </span>
                      </div>
                      <div className="text-[14.5px]">
                        <span className="text-muted-foreground">{modelLabel(a.model)}</span> <span className="text-tertiary">{usd(rateOf(a))}/min</span>
                      </div>
                      {queue.length > 0 && (
                        <motion.div layout className="mt-2 flex flex-wrap gap-1.5">
                          {shown.map((t) => (
                            <motion.button
                              key={drag?.task.id === t.id ? `${t.id}-ghost` : t.id}
                              layoutId={drag?.task.id === t.id ? undefined : `task-${t.id}`}
                              style={{ opacity: drag?.task.id === t.id ? 0.45 : 1 }}
                              transition={liquidSpring}
                              onPointerDown={t.status === "queued" ? grab(t, true) : undefined}
                              onClick={t.status === "running" ? () => onOpenTask(t) : undefined}
                              className={`flex max-w-full items-center gap-1.5 rounded-md px-2 py-1 text-[14.5px] select-none [-webkit-touch-callout:none] ${
                                t.status === "running"
                                  ? "bg-running-subtle font-medium text-running"
                                  : `cursor-grab bg-elevated text-foreground-2 shadow-card dark:bg-transparent dark:shadow-none dark:hover:bg-elevated`
                              }`}
                            >
                              {t.status === "running" ? <Spinner /> : <Services task={t} size={14} />}
                              <span className="truncate">{t.title}</span>
                            </motion.button>
                          ))}
                          {queue.length > MAX_CHIPS && (
                            <span className="flex items-center rounded-md bg-elevated px-2 py-1 text-[14px] text-muted-foreground shadow-card">+{queue.length - MAX_CHIPS}</span>
                          )}
                        </motion.div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {drag &&
        createPortal(
          <motion.div
            layoutId={`task-${drag.task.id}`}
            transition={liquidSpring}
            className="pointer-events-none fixed z-[80]"
            style={{ left: mx, top: my, width: drag.w }}
          >
            <motion.div
              initial={{ rotate: 0, scale: 1 }}
              animate={{ rotate: 2.5, scale: 1.02 }}
              transition={liquidSpring}
              className={`${cardClass} shadow-flyout`}
            >
              <CardBody task={drag.task} />
            </motion.div>
          </motion.div>,
          document.body,
        )}
    </section>
  );
}
