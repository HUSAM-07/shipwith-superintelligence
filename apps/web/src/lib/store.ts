// App state: a tiny external store fed by REST loads and the realtime socket.
import { useRef, useSyncExternalStore } from "react";
import { toast as sonner } from "sonner";
import type { Approval, Attachment, BotSummary, Group, MemoryItem, ModelSelection, Notification, Project, RunFailure, RunRecord, ServerEvent, Span, Task } from "@shipwith/core";
import { getToastCategories } from "./notifyPrefs";
import { api, ApiError, MESSAGE_PAGE, type Board, type Entry, type Me, type PendingNote, type ProjectInput, type SupabaseStatus } from "./api";
import { claimSession } from "./session";
import { createSocket, type SocketState } from "./socket";
import { restoreUnsent, saveOutbox, type Outbox, type OutboxItem } from "./unsent";

export interface Activity {
  step: string;
  detail?: string;
  at: number;
}

export interface State {
  me: Me | null;
  bots: Record<string, BotSummary>;
  messages: Record<string, Entry[]>;
  /** Scrolling back, by bot id: an older page is loading, or there are none left. Neither: there may be more. */
  history: Record<string, "loading" | "end" | undefined>;
  /** Tool calls waiting for you. */
  approvals: Approval[];
  /** Answers on their way to the server, or that didn't get there, by approval id. */
  decisions: Record<string, Decision | undefined>;
  /** Approvals decided while this page was open, as the server settled them, by id. */
  settled: Record<string, Approval>;
  /** Your messages the server hasn't confirmed, by bot id. */
  outbox: Outbox;
  runs: Record<string, RunRecord>;
  activity: Record<string, Activity | undefined>;
  /** The reply a bot's agent is writing, so far, by bot id; replaced by the finished message. */
  drafts: Record<string, { id: string; text: string } | undefined>;
  groups: Group[];
  groupMessages: Record<string, Entry[]>;
  projects: Project[];
  /** Live state of long tool calls (the migration card), by tool call id. */
  progress: Record<string, unknown>;
  /** Your notes waiting for a running agent's next step (the steering card), by bot id. */
  notes: Record<string, PendingNote[]>;
  /** Trace spans pushed live, by run id then span id (the trace page merges them over its load). */
  spans: Record<string, Record<string, Span>>;
  supabase: SupabaseStatus | null;
  /** Delegate boards by project id, loaded when a project page opens. */
  boards: Record<string, Board>;
  connected: boolean;
  toasts: { id: number; text: string; tone?: "ok" | "err" }[];
  lastMemory: MemoryItem | null;
  /** The notification center: newest first, the unread count, and whether older pages exist. */
  notifications: { items: Notification[]; unread: number; more: boolean; loaded: boolean };
  /** The model picker's ★ models, as `connectionId|model`, in the order they were starred (this browser). */
  favorites: string[];
  /** Models hidden from the picker in Settings → Models (`connectionId|model`, this browser). */
  hiddenModels: string[];
  /** Role failovers in a bot's current run, for the run status row. */
  failovers: Record<string, RunFailover[]>;
}

export interface Decision {
  phase: "deciding" | "failed";
  answer: "approve" | "reject";
  error?: string;
}

/** A run moved off a link that failed (a usage limit, a sign-out) onto the next link of its role. */
export interface RunFailover {
  runId: string;
  from: ModelSelection;
  to: ModelSelection | null;
  failure: RunFailure;
  at: number;
}

function saveKeys(key: string, keys: string[]) {
  try {
    localStorage.setItem(key, JSON.stringify(keys));
  } catch {
    // storage unavailable: it lasts for this visit
  }
}

const FAVORITES_KEY = "shipwith.models.favorites";
const HIDDEN_KEY = "shipwith.models.hidden";

function loadKeys(key: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

let state: State = {
  me: null,
  bots: {},
  messages: {},
  history: {},
  approvals: [],
  decisions: {},
  settled: {},
  outbox: {},
  runs: {},
  activity: {},
  drafts: {},
  groups: [],
  groupMessages: {},
  projects: [],
  progress: {},
  notes: {},
  spans: {},
  supabase: null,
  boards: {},
  connected: false,
  toasts: [],
  lastMemory: null,
  notifications: { items: [], unread: 0, more: false, loaded: false },
  favorites: typeof localStorage === "undefined" ? [] : loadKeys(FAVORITES_KEY),
  hiddenModels: typeof localStorage === "undefined" ? [] : loadKeys(HIDDEN_KEY),
  failovers: {},
};

const listeners = new Set<() => void>();
function set(patch: Partial<State> | ((s: State) => Partial<State>)) {
  const was = state.outbox;
  state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
  if (state.outbox !== was) saveOutbox(state.outbox);
  for (const l of listeners) l();
}
export const getState = () => state;
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

function shallowEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if (!Object.is((a as any)[k], (b as any)[k])) return false;
  return true;
}

/** Selector hook. Derived values (e.g. Object.values) stay referentially stable while shallow-equal. */
export function useStore<T>(sel: (s: State) => T): T {
  const cache = useRef<{ value: T } | null>(null);
  return useSyncExternalStore(subscribe, () => {
    const value = sel(state);
    if (cache.current && shallowEqual(cache.current.value, value)) return cache.current.value;
    cache.current = { value };
    return value;
  });
}

export function toast(text: string, tone?: "ok" | "err") {
  if (tone === "err") sonner.error(text);
  else if (tone === "ok") sonner.success(text);
  else sonner(text);
}

function upsertEntry(list: Entry[] | undefined, e: Entry): Entry[] | undefined {
  if (!list) return list;
  const i = list.findIndex((x) => x.id === e.id);
  if (i >= 0) {
    const next = [...list];
    next[i] = e;
    return next;
  }
  return [...list, e];
}

/** The outbox without messages that turned out to have arrived (their entries carry the client id). */
function confirmed(outbox: Outbox, botId: string, entries: Entry[]): Outbox {
  const items = outbox[botId];
  const arrived = new Set(entries.map((e) => e.wake?.clientId).filter(Boolean));
  return items?.some((i) => arrived.has(i.id)) ? { ...outbox, [botId]: items.filter((i) => !arrived.has(i.id)) } : outbox;
}

const failure = (err: unknown) => (err instanceof ApiError ? err.message : "Couldn't reach shipwith.");

/** Whether a chat's newest page is all of it. */
const historyOf = (page: Entry[]) => (page.length < MESSAGE_PAGE ? "end" : undefined);

/** Replies that were on screen as drafts: the stored message takes the draft's place without animating in. */
export const streamedIds = new Set<string>();
/** The last draft of each bot that its message replaced, by bot id. A late one mustn't bring it back. */
const finishedDrafts = new Map<string, string>();

/** Entries that arrived over the socket while the page was open (the chat blur-reveals these). */
export const freshIds = new Set<string>();

// ---------------------------------------------------------------- Delegate board

const boardTimers = new Map<string, ReturnType<typeof setTimeout>>();
const staggerTimers = new Map<string, ReturnType<typeof setTimeout>[]>();

function putBoard(board: Board) {
  set((s) => ({
    boards: { ...s.boards, [board.project.id]: board },
    projects: s.projects.map((p) => (p.id === board.project.id ? board.project : p)),
  }));
}

/**
 * Apply a fresh board. When several tasks leave Unassigned at once (Auto mode), reveal them one
 * at a time so each card visibly flies to its agent instead of all jumping together.
 */
function applyBoard(next: Board) {
  const pid = next.project.id;
  for (const t of staggerTimers.get(pid) ?? []) clearTimeout(t);
  staggerTimers.delete(pid);
  const prev = state.boards[pid];
  const was = new Map(prev?.tasks.map((t) => [t.id, t.status]) ?? []);
  const moved = next.tasks.filter((t) => was.get(t.id) === "unassigned" && t.status !== "unassigned");
  if (moved.length < 2) return putBoard(next);
  const held = new Map(prev!.tasks.map((t) => [t.id, t]));
  const withHeld = (released: number): Board => ({
    ...next,
    tasks: next.tasks.map((t) => (moved.indexOf(t) >= released ? held.get(t.id)! : t)),
  });
  putBoard(withHeld(1));
  staggerTimers.set(
    pid,
    moved.slice(1).map((_, i) => setTimeout(() => putBoard(withHeld(i + 2)), (i + 1) * 260)),
  );
}

/** Coalesce bursts of board.updated (one assignment can publish several) into one fetch. */
function refreshBoard(projectId: string, delay = 120) {
  clearTimeout(boardTimers.get(projectId));
  boardTimers.set(
    projectId,
    setTimeout(async () => {
      boardTimers.delete(projectId);
      try {
        applyBoard(await api.board(projectId));
      } catch {
        // The project was deleted (or we're offline): drop it.
        const list = await api.projects().catch(() => null);
        if (list) set((s) => ({ projects: list, boards: Object.fromEntries(Object.entries(s.boards).filter(([id]) => list.some((p) => p.id === id))) }));
      }
    }, delay),
  );
}

function patchTasks(projectId: string, fn: (tasks: Task[]) => Task[]) {
  const b = state.boards[projectId];
  if (b) set((s) => ({ boards: { ...s.boards, [projectId]: { ...b, tasks: fn(b.tasks) } } }));
}

/** Run a board change optimistically; on failure, say why and resync from the server. */
async function boardChange<T>(projectId: string, optimistic: (tasks: Task[]) => Task[], call: () => Promise<T>): Promise<T | null> {
  patchTasks(projectId, optimistic);
  try {
    const out = await call();
    refreshBoard(projectId, 0);
    return out;
  } catch (err) {
    toast((err as Error).message, "err");
    refreshBoard(projectId, 0);
    return null;
  }
}

const nextPos = (tasks: Task[], pred: (t: Task) => boolean) => Math.max(0, ...tasks.filter(pred).map((t) => t.position)) + 1;

export const board = {
  async loadProjects() {
    set({ projects: await api.projects() });
  },
  async load(projectId: string) {
    applyBoard(await api.board(projectId));
  },
  async createProject(b: ProjectInput) {
    const p = await api.createProject(b);
    set((s) => ({ projects: [...s.projects, p] }));
    return p;
  },
  async updateProject(id: string, b: ProjectInput) {
    set((s) => ({ projects: s.projects.map((p) => (p.id === id ? { ...p, ...b } : p)) }));
    try {
      const p = await api.updateProject(id, b);
      set((s) => ({ projects: s.projects.map((x) => (x.id === id ? p : x)) }));
      refreshBoard(id, 0);
    } catch (err) {
      toast((err as Error).message, "err");
      await board.loadProjects();
    }
  },
  async deleteProject(id: string) {
    await api.deleteProject(id);
    set((s) => {
      const { [id]: _gone, ...boards } = s.boards;
      return { projects: s.projects.filter((p) => p.id !== id), boards, bots: Object.fromEntries(Object.entries(s.bots).map(([k, b]) => [k, b.projectId === id ? { ...b, projectId: null } : b])) };
    });
  },
  async addTask(projectId: string, title: string, body = "") {
    const tmp: Task = {
      id: `tmp_${Date.now().toString(36)}`,
      projectId,
      title,
      body,
      services: [],
      estimateMin: 15,
      estimating: true,
      status: "unassigned",
      botId: null,
      position: 1e9,
      runId: null,
      cost: null,
      summary: null,
      createdBy: "user",
      createdAt: Date.now(),
      startedAt: null,
      finishedAt: null,
    };
    return boardChange(projectId, (ts) => [...ts, tmp], () => api.createTask(projectId, { title, body }));
  },
  assign(projectId: string, task: Task, botId: string) {
    return boardChange(
      projectId,
      (ts) => ts.map((t) => (t.id === task.id ? { ...t, status: "queued", botId, position: nextPos(ts, (x) => x.botId === botId && x.status === "queued") } : t)),
      () => api.assignTask(task.id, botId),
    );
  },
  unassign(projectId: string, task: Task) {
    return boardChange(
      projectId,
      (ts) => ts.map((t) => (t.id === task.id ? { ...t, status: "unassigned", botId: null, position: nextPos(ts, (x) => x.status === "unassigned") } : t)),
      () => api.unassignTask(task.id),
    );
  },
  updateTask(projectId: string, id: string, b: { title?: string; body?: string; estimateMin?: number }) {
    return boardChange(projectId, (ts) => ts.map((t) => (t.id === id ? { ...t, ...b, estimating: b.estimateMin === undefined ? t.estimating : false } : t)), () => api.updateTask(id, b));
  },
  deleteTask(projectId: string, id: string) {
    return boardChange(projectId, (ts) => ts.filter((t) => t.id !== id), () => api.deleteTask(id));
  },
};

// ---------------------------------------------------------------- sending and deciding

function setOutbox(botId: string, change: (items: OutboxItem[]) => OutboxItem[]) {
  set((s) => ({ outbox: { ...s.outbox, [botId]: change(s.outbox[botId] ?? []) } }));
}

async function deliver(botId: string, item: OutboxItem, opts: { now?: boolean } = {}): Promise<void> {
  try {
    const r = await api.send(botId, item.text, item.id, item.attachments);
    set((s) => ({
      outbox: { ...s.outbox, [botId]: (s.outbox[botId] ?? []).filter((i) => i.id !== item.id) },
      // Null: it had arrived, and was taken back or cleared since.
      messages: r.entry && s.messages[botId] ? { ...s.messages, [botId]: upsertEntry(s.messages[botId], r.entry)! } : s.messages,
    }));
    if (opts.now && r.queued && r.runId) await api.cancelRun(botId, r.runId).catch((err) => toast(failure(err), "err"));
  } catch (err) {
    setOutbox(botId, (items) => items.map((i) => (i.id === item.id ? { ...i, status: "failed", error: failure(err) } : i)));
  }
}

const deciding = new Map<string, Promise<Approval>>();

function settle(a: Approval) {
  set((s) => {
    const { [a.id]: _done, ...decisions } = s.decisions;
    return { approvals: s.approvals.filter((x) => x.id !== a.id), decisions, settled: { ...s.settled, [a.id]: a } };
  });
}

// ---------------------------------------------------------------- actions

export const actions = {
  /** Reload a bot's queued notes (on open, and whenever the server says they changed). */
  async loadNotes(botId: string) {
    const notes = await api.pendingNotes(botId).catch(() => null);
    if (notes) set((s) => ({ notes: { ...s.notes, [botId]: notes } }));
  },
  /** Take back a note the agent hasn't read yet. */
  async retractNote(botId: string, eventId: string) {
    set((s) => ({ notes: { ...s.notes, [botId]: (s.notes[botId] ?? []).filter((n) => n.id !== eventId) } }));
    await api.retractNote(botId, eventId).catch((err) => toast((err as Error).message, "err"));
    void actions.loadNotes(botId);
  },
  /** Interrupt now: stop the current run; the queued notes start the next one straight away. */
  async interrupt(botId: string) {
    const run = state.runs[botId];
    if (run && ["queued", "running", "waiting_approval"].includes(run.status)) await api.cancelRun(botId, run.id).catch((err) => toast((err as Error).message, "err"));
  },
  async boot() {
    if (!claimSession()) return new Promise<never>(() => {}); // the page is reloading for another account
    const [me, projects, listed, approvals, groups] = await Promise.all([api.me(), api.projects(), api.bots(), api.approvals(), api.groups()]);
    // Loading projects turns old sidebar sections into projects, once: these bots were read before that.
    const bots = listed.some((b) => b.section && !b.projectId) ? await api.bots() : listed;
    set({ me, bots: Object.fromEntries(bots.map((b) => [b.id, b])), approvals, groups, projects, outbox: restoreUnsent(me.id) });
    actions.loadSupabase();
    notes.load().catch(() => {});
    socket.wake();
  },
  async loadMessages(botId: string) {
    const list = await api.messages(botId);
    set((s) => ({ messages: { ...s.messages, [botId]: list }, history: { ...s.history, [botId]: historyOf(list) }, outbox: confirmed(s.outbox, botId, list) }));
  },
  /** The bot's latest run, for the chat header (live events keep it current after that). */
  async loadLatestRun(botId: string) {
    const [run] = await api.runs(botId, 1);
    if (run && !state.runs[botId]) set((s) => ({ runs: { ...s.runs, [botId]: run } }));
  },
  /** Loads the page before what's shown, one at a time. Resolves to how many messages were added. */
  async loadOlder(botId: string): Promise<number> {
    const first = state.messages[botId]?.find((e) => e.seq != null);
    if (!first?.seq || state.history[botId]) return 0;
    const mark = (h: "loading" | "end" | undefined) => ({ ...state.history, [botId]: h });
    set({ history: mark("loading") });
    const older = await api.messages(botId, { before: first.seq }).catch(() => null);
    const shown = state.messages[botId] ?? [];
    // Failed, or the chat was cleared or reloaded meanwhile: scrolling up again asks again.
    if (!older || !shown.some((e) => e.id === first.id)) {
      if (state.history[botId] === "loading") set({ history: mark(shown.length ? undefined : "end") });
      return 0;
    }
    const known = new Set(shown.map((e) => e.id));
    const added = older.filter((e) => !known.has(e.id));
    set({ messages: { ...state.messages, [botId]: [...added, ...shown] }, history: mark(historyOf(older)) });
    return added.length;
  },
  /** Sends a message; it shows as on its way until the server has it. `now`: if an agent is mid-run, stop that run so it reads this at once. */
  send(botId: string, text: string, attachments: Attachment[] = [], opts: { now?: boolean } = {}) {
    const item: OutboxItem = { id: `c_${crypto.randomUUID()}`, text, attachments, createdAt: Date.now(), status: "sending" };
    setOutbox(botId, (items) => [...items, item]);
    return deliver(botId, item, opts);
  },
  /** Sends a failed message again, as the same message: if the first try did arrive, nothing is sent twice. */
  async resend(botId: string, id: string) {
    const item = state.outbox[botId]?.find((i) => i.id === id && i.status === "failed");
    if (!item) return;
    const again: OutboxItem = { ...item, status: "sending", error: undefined };
    setOutbox(botId, (items) => items.map((i) => (i.id === id ? again : i)));
    await deliver(botId, again);
  },
  discard(botId: string, id: string) {
    setOutbox(botId, (items) => items.filter((i) => i.id !== id || i.status === "sending"));
  },
  markRead(botId: string) {
    // Opening a chat also clears that bot's background notices (the server decides which).
    const notices = state.notifications.items.some((n) => n.botId === botId && !n.readAt && n.kind !== "approval");
    if (!state.bots[botId]?.unread && !notices) return;
    set((s) => ({ bots: { ...s.bots, [botId]: { ...s.bots[botId], unread: 0 } } }));
    if (!socket.send({ type: "read", botId })) api.read(botId).catch(() => {});
  },
  /** Answers an approval. What it became is the server's word: it may have expired, or been answered elsewhere. */
  decide(a: Approval, answer: "approve" | "reject"): Promise<Approval> {
    const going = deciding.get(a.id);
    if (going) return going;
    set((s) => ({ decisions: { ...s.decisions, [a.id]: { phase: "deciding", answer } } }));
    const p = api
      .decide(a.botId, a.id, answer)
      .then(
        (r) => {
          settle(r);
          const wanted = r.status === (answer === "approve" ? "approved" : "rejected");
          toast(r.status === "expired" ? "That approval had expired" : `${wanted ? "" : "Already "}${r.status} ${a.tool}`.replace(/^./, (c) => c.toUpperCase()), r.status === "approved" ? "ok" : undefined);
          return r;
        },
        (err) => {
          // Decided meanwhile (another device, or the answer did arrive): that stands.
          const done = state.settled[a.id];
          if (done) return done;
          const error = failure(err);
          set((s) => ({ decisions: { ...s.decisions, [a.id]: { phase: "failed", answer, error } } }));
          throw new Error(error);
        },
      )
      .finally(() => deciding.delete(a.id));
    deciding.set(a.id, p);
    return p;
  },
  /** Rate a reply (null clears it): optimistic, rolled back if the server refuses. */
  async setFeedback(botId: string, entryId: string, value: "up" | "down" | null) {
    const patch = (v: "up" | "down" | null) =>
      set((s) => ({ messages: s.messages[botId] ? { ...s.messages, [botId]: s.messages[botId].map((e) => (e.id === entryId ? { ...e, feedback: v } : e)) } : s.messages }));
    const before = state.messages[botId]?.find((e) => e.id === entryId)?.feedback ?? null;
    patch(value);
    try {
      await api.feedback(botId, entryId, value);
    } catch (err) {
      patch(before);
      toast((err as Error).message, "err");
    }
  },
  upsertBot(b: BotSummary) {
    set((s) => ({ bots: { ...s.bots, [b.id]: { ...s.bots[b.id], ...b } } }));
  },
  removeBot(id: string) {
    set((s) => {
      const { [id]: _gone, ...rest } = s.bots;
      return { bots: rest };
    });
  },
  setGroups(groups: Group[]) {
    set({ groups });
  },
  async loadGroup(gid: string) {
    const list = await api.groupMessages(gid);
    set((s) => ({ groupMessages: { ...s.groupMessages, [gid]: list } }));
  },
  /** Stars or unstars a model in the picker (kept in this browser). */
  setFavorites(favorites: string[]) {
    set({ favorites });
    saveKeys(FAVORITES_KEY, favorites);
  },
  /** Hides or shows a model in the picker (Settings → Models, kept in this browser). */
  setHiddenModels(hiddenModels: string[]) {
    set({ hiddenModels });
    saveKeys(HIDDEN_KEY, hiddenModels);
  },
  setMe(me: Me) {
    set({ me });
  },
  loadSupabase() {
    api
      .supabase()
      .then((supabase) => set({ supabase }))
      .catch(() => {});
  },
  setSupabase(supabase: SupabaseStatus) {
    set({ supabase });
  },
};

// ---------------------------------------------------------------- notifications

const PAGE = 50;

function applyRead(ids: string[] | "all", at: number) {
  set((s) => {
    const items = s.notifications.items.map((n) => (!n.readAt && (ids === "all" || ids.includes(n.id)) ? { ...n, readAt: at } : n));
    const was = s.notifications.items.filter((n) => !n.readAt).length;
    const now = items.filter((n) => !n.readAt).length;
    return { notifications: { ...s.notifications, items, unread: ids === "all" ? 0 : Math.max(0, s.notifications.unread - (was - now)) } };
  });
}

export const notes = {
  async load() {
    const r = await api.notifications();
    set((s) => ({ notifications: { ...s.notifications, items: r.items, unread: r.unread, more: r.items.length >= PAGE, loaded: true } }));
  },
  async loadMore() {
    const last = state.notifications.items.at(-1);
    if (!last) return;
    const r = await api.notifications(last.createdAt);
    set((s) => ({ notifications: { ...s.notifications, items: [...s.notifications.items, ...r.items.filter((n) => !s.notifications.items.some((x) => x.id === n.id))], more: r.items.length >= PAGE } }));
  },
  async read(ids: string[]) {
    const fresh = ids.filter((id) => state.notifications.items.some((n) => n.id === id && !n.readAt));
    if (!fresh.length) return;
    applyRead(fresh, Date.now());
    await api.readNotifications({ ids: fresh }).catch(() => {});
  },
  async readAll() {
    applyRead("all", Date.now());
    await api.readNotifications({ all: true }).catch(() => {});
  },
};

// ---------------------------------------------------------------- realtime

type CodingServerEvent = Extract<ServerEvent, { type: "coding.updated" | "coding.event" | "runners.updated" | "task.updated" | "task.activity" }>;
/** `resynced`: the socket is back after a gap, so load again what you show. */
type CodingViewEvent = CodingServerEvent | { type: "resynced" };
const codingListeners = new Set<(e: CodingViewEvent) => void>();
/** Coding-agent events (task stages, agent activity, runners) for whichever views are open. */
export function onCodingEvent(fn: (e: CodingViewEvent) => void): () => void {
  codingListeners.add(fn);
  return () => void codingListeners.delete(fn);
}

function handle(e: ServerEvent) {
  switch (e.type) {
    case "message": {
      // A reply that streamed in as a draft is already on screen: no reveal animation.
      const draft = state.drafts[e.botId];
      // A reply, or what the agent said before calling a tool.
      const replaces = e.entry.role === "assistant" && (e.entry.kind === "assistant" || !!e.entry.text);
      const streamed = replaces && !!draft;
      if (streamed) {
        streamedIds.add(e.entry.id);
        finishedDrafts.set(e.botId, draft.id);
      }
      if (!streamed && (e.entry.kind === "assistant" || e.entry.kind === "tool_call")) freshIds.add(e.entry.id);
      set((s) => ({
        messages: s.messages[e.botId] ? { ...s.messages, [e.botId]: upsertEntry(s.messages[e.botId], e.entry)! } : s.messages,
        outbox: confirmed(s.outbox, e.botId, [e.entry]),
        activity: e.entry.role === "assistant" && !e.entry.toolCalls ? { ...s.activity, [e.botId]: undefined } : s.activity,
        drafts: streamed ? { ...s.drafts, [e.botId]: undefined } : s.drafts,
      }));
      break;
    }
    case "message.draft":
      if (finishedDrafts.get(e.botId) === e.id) break;
      set((s) => ({ drafts: { ...s.drafts, [e.botId]: { id: e.id, text: e.text } } }));
      break;
    case "run.status": {
      const st = e.run.status;
      const status = st === "waiting_approval" ? "waiting" : st === "running" || st === "queued" ? "working" : st === "failed" ? "error" : "idle";
      set((s) => ({
        runs: { ...s.runs, [e.botId]: e.run },
        bots: s.bots[e.botId] ? { ...s.bots, [e.botId]: { ...s.bots[e.botId], status } } : s.bots,
        activity: status === "working" ? s.activity : { ...s.activity, [e.botId]: undefined },
        drafts: status === "working" ? s.drafts : { ...s.drafts, [e.botId]: undefined },
      }));
      break;
    }
    case "run.step": {
      const f = e.failover;
      set((s) => ({
        activity: { ...s.activity, [e.botId]: { step: e.step, detail: e.detail, at: Date.now() } },
        // Only this run's failovers are kept: an older run's are history.
        failovers: f ? { ...s.failovers, [e.botId]: [...(s.failovers[e.botId] ?? []).filter((x) => x.runId === e.runId), { runId: e.runId, from: f.from, to: f.to, failure: f.failure, at: Date.now() }] } : s.failovers,
      }));
      break;
    }
    case "approval.requested":
      if (!state.settled[e.approval.id]) set((s) => ({ approvals: [e.approval, ...s.approvals.filter((a) => a.id !== e.approval.id)] }));
      break;
    case "approval.resolved":
      settle(e.approval);
      break;
    case "bot.updated":
      set((s) => ({ bots: s.bots[e.bot.id] || "handle" in e.bot ? { ...s.bots, [e.bot.id]: { ...(s.bots[e.bot.id] ?? {}), ...e.bot } as BotSummary } : s.bots }));
      break;
    case "bot.deleted":
      actions.removeBot(e.botId);
      break;
    case "group.message":
      set((s) => ({ groupMessages: s.groupMessages[e.groupId] ? { ...s.groupMessages, [e.groupId]: upsertEntry(s.groupMessages[e.groupId], e.entry)! } : s.groupMessages }));
      break;
    case "messages.cleared":
      set((s) => ({ messages: { ...s.messages, [e.botId]: [] }, history: { ...s.history, [e.botId]: "end" }, notes: { ...s.notes, [e.botId]: [] } }));
      break;
    case "message.removed":
      set((s) => ({ messages: s.messages[e.botId] ? { ...s.messages, [e.botId]: s.messages[e.botId].filter((m) => m.id !== e.entryId) } : s.messages }));
      break;
    case "inbox.updated":
      void actions.loadNotes(e.botId);
      break;
    case "tool.progress":
      set((s) => ({ progress: { ...s.progress, [e.toolCallId]: e.data } }));
      break;
    case "span":
      set((s) => {
        const runs = { ...s.spans, [e.runId]: { ...s.spans[e.runId], [e.span.id]: e.span } };
        // Only recent runs matter live; drop the oldest beyond 30.
        const ids = Object.keys(runs);
        if (ids.length > 30) delete runs[ids[0]];
        return { spans: runs };
      });
      break;
    case "board.updated":
      if (state.boards[e.projectId]) refreshBoard(e.projectId);
      else if (!state.projects.some((p) => p.id === e.projectId)) board.loadProjects().catch(() => {});
      break;
    case "task.updated":
    case "task.activity":
      for (const fn of codingListeners) fn(e);
      break;
    case "coding.updated":
    case "coding.event":
      for (const fn of codingListeners) fn(e);
      break;
    case "runners.updated":
      for (const fn of codingListeners) fn(e);
      // A runner coming or going connects or disconnects the Claude plan.
      api
        .modelProviders()
        .then((providers) => state.me && actions.setMe({ ...state.me, providers }))
        .catch(() => {});
      break;
    case "notification.created": {
      const fresh = !state.notifications.items.some((n) => n.id === e.notification.id);
      set((s) => (fresh ? { notifications: { ...s.notifications, items: [e.notification, ...s.notifications.items], unread: s.notifications.unread + (e.notification.readAt ? 0 : 1) } } : {}));
      // Pop up what you asked for, unless you're already looking at that agent's chat.
      const here = e.notification.botId && location.pathname === `/app/bot/${e.notification.botId}`;
      if (fresh && !here && document.visibilityState === "visible" && getToastCategories().includes(e.notification.category)) {
        const tone = e.notification.kind.endsWith(".failed") ? "err" : undefined;
        toast(e.notification.title, tone);
      }
      break;
    }
    case "notifications.read":
      applyRead(e.all ? "all" : e.ids, e.at);
      break;
    case "memory.written":
      set({ lastMemory: e.item });
      toast(`Memory saved · ${e.item.content.slice(0, 64)}`);
      break;
  }
}

/** Chats on screen (a settings page may cover them): what a resync loads again. */
const openChats = new Map<string, number>();
export function watchChat(id: string): () => void {
  openChats.set(id, (openChats.get(id) ?? 0) + 1);
  return () => {
    const n = openChats.get(id)! - 1;
    if (n) openChats.set(id, n);
    else openChats.delete(id);
  };
}

/** The first sync follows straight after boot; later ones follow a gap. */
let synced = false;

/** The newest page over what's loaded: older pages stay if the two meet, so scrolling back isn't undone. */
function withOlder(loaded: Entry[] | undefined, page: Entry[]): Entry[] {
  const first = page[0]?.seq;
  if (!loaded || first == null || !loaded.some((e) => page.some((p) => p.id === e.id))) return page;
  return [...loaded.filter((e) => e.seq != null && e.seq < first), ...page];
}

/** Reloads what events may have been missed for. Chats not on screen are dropped, and load when opened. */
async function resync() {
  const open = [...openChats.keys()];
  const isGroup = (id: string) => state.groups.some((g) => g.id === id);
  const chats = open.filter((id) => state.bots[id]);
  const [bots, approvals, groups, projects, messages, groupMessages, runs] = await Promise.all([
    api.bots(),
    api.approvals(),
    api.groups(),
    api.projects(),
    Promise.all(chats.map(async (id) => [id, await api.messages(id)] as const)),
    Promise.all(open.filter(isGroup).map(async (id) => [id, await api.groupMessages(id)] as const)),
    Promise.all(chats.map(async (id) => [id, (await api.runs(id, 1))[0]] as const)),
    notes.load(),
  ]);
  const merged = messages.map(([id, page]) => [id, page, withOlder(state.messages[id], page)] as const);
  set((s) => ({
    bots: Object.fromEntries(bots.map((b) => [b.id, b])),
    approvals: approvals.filter((a) => !s.settled[a.id]),
    groups,
    projects,
    messages: Object.fromEntries(merged.map(([id, , list]) => [id, list])),
    history: Object.fromEntries(merged.map(([id, page, list]) => [id, list === page ? historyOf(page) : s.history[id]])),
    groupMessages: Object.fromEntries(groupMessages),
    outbox: messages.reduce((o, [id, list]) => confirmed(o, id, list), s.outbox),
    runs: Object.fromEntries(runs.filter(([, run]) => run)),
    // A half-written reply may have been finished during the gap; the next draft event brings a live one back.
    drafts: {},
    activity: {},
  }));
  for (const id of chats) void actions.loadNotes(id);
  if (!synced) return void (synced = true);
  for (const id of Object.keys(state.boards)) refreshBoard(id, 0);
  for (const fn of codingListeners) fn({ type: "resynced" });
}

const socket = createSocket({
  // The token stays in a header: trade it for a 30-second, single-use ticket for the socket URL.
  url: async () => {
    const { ticket } = await api.socketTicket();
    return `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/realtime?ticket=${encodeURIComponent(ticket)}&client=web`;
  },
  sync: resync,
  onEvent: handle,
  onState: (s: SocketState) => {
    const connected = s === "live";
    if (connected !== state.connected) set({ connected });
  },
});

/** Back online, or back on this tab: reconnect now, or check that the connection survived. */
export function watchConnection(): () => void {
  // Before boot there is nothing to keep live.
  const wake = () => void (state.me && socket.wake());
  const onVisible = () => document.visibilityState === "visible" && wake();
  window.addEventListener("online", wake);
  document.addEventListener("visibilitychange", onVisible);
  return () => {
    window.removeEventListener("online", wake);
    document.removeEventListener("visibilitychange", onVisible);
  };
}
