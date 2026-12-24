// BotAgent: one Durable Object per named bot. Owns the bot's transcript, inbox (router),
// runs, approvals, memory and routines, and executes harness steps for the run engines.
import { DurableObject } from "cloudflare:workers";
import {
  EMPTY_USAGE,
  SETUP_SKILL,
  setupPromptLines,
  setupReport,
  setupStepTitle,
  type SetupFacts,
  type RunnerInfo,
  Harness,
  WAKE_PRIORITY,
  approvalEventName,
  agentToolSchemas,
  AGENT_TOOL_NAMES,
  isSubscriptionProvider,
  turnEventName,
  fallbackCostPerMin,
  isUnattended,
  id as newId,
  nextCronRun,
  rankMemories,
  contextMap,
  CORE_TOOL_NAMES,
  DEFAULT_LIMITS,
  PlanHandoff,
  runPlan,
  safeJsonParse,
  askText,
  messageToUser,
  type AskData,
  type RunWeek,
  selectBatch,
  advanceRun,
  amendRun,
  isTerminalRun,
  type AgentEvent,
  type ApiProviderId,
  type Approval,
  type Attachment,
  type ChatJob,
  type ChatRequest,
  failoverLLM,
  isApiDriver,
  LLMError,
  RoleRun,
  type DelegateRequest,
  type DelegateResult,
  type JobResult,
  type ModelSelection,
  type PlanEvent,
  type ToolDecision,
  type TurnDelegate,
  type BotConfig,
  type BotStatus,
  type BotSummary,
  type ContextMapData,
  type HarnessStore,
  type LLM,
  type ProviderId,
  type MemoryItem,
  type MemoryScope,
  type NewEntry,
  type PlanIO,
  type ReplyTarget,
  type Routine,
  type RunAmend,
  type RunRecord,
  type RunStatus,
  type ServerEvent,
  type Span,
  type StepInput,
  type StepOutput,
  type Surface,
  type ToolCall,
  type ToolRuntime,
  type TranscriptEntry,
  type WakeEvent,
  type WakeKind,
  type WidgetData,
  type WidgetName,
} from "@shipwith/core";
import { deliverProactive, deliverReply, notifyApproval } from "../connectors/delivery";
import { deferAlarm } from "../pause";
import { googleAvailable, googleTool } from "../connectors/google";
import { backgroundProvider, noBackgroundKeyMessage, noProviderKeyMessage, providerModels, resolveLLM } from "../connectors/llm";
import { activeCooldowns, defaultModel, linkState, recordCooldowns, resolveLLM as resolveSelection, resolveRole } from "../connections/resolve";
import { listConnections } from "../connections/store";
import { setupFacts } from "../setup-facts";
import { issueRunToken, type RunClaims } from "../mcp";
import { makeEngine } from "../engine";
import { randomCode } from "../crypto";
import { DONE_KINDS, markNotificationsRead, notifyOrThrow, type NotifyInput, type ReadWhere } from "../notifications";

/** Durable side work, delivered at least once (see "outbox" in BotAgent). */
type OutboxItem =
  | { kind: "notify"; notice: NotifyInput & { id: string } }
  | { kind: "notifications.read"; where: ReadWhere }
  | { kind: "tasks.report"; runId: string }
  | { kind: "approval.connectors"; approvalId: string };
import type { Env } from "../env";
import { browse } from "../browser";
import { storeImage } from "../files";
import { agentPreviewTools } from "../preview/service";
import { findProject, getProject, listProjects } from "../board";
import { applyMigration, queryFor, resolveSupabase, SupabaseError, supabaseDryRun, supabaseQuery, supabaseSchema, type SupabaseProject } from "../connectors/supabase";

export interface WakeInput {
  kind: WakeKind;
  text: string;
  surface: Surface;
  author?: string;
  thread?: string;
  replyTo?: ReplyTarget | null;
  dedupeKey?: string;
  meta?: Record<string, unknown>;
}


const WEEK_MS = 7 * 86_400_000;
/** What a row's tool calls said to the person, if anything. */
const saidToUser = (toolCalls: string): string | null => {
  for (const c of JSON.parse(toolCalls) as ToolCall[]) {
    const text = messageToUser(c);
    if (text) return text;
  }
  return null;
};

type TranscriptRow = {
  seq: number;
  id: string;
  run_id: string | null;
  thread: string;
  kind: string;
  role: string;
  text: string;
  author: string | null;
  surface: string | null;
  tool_calls: string | null;
  tool_call_id: string | null;
  tool_name: string | null;
  visible: number;
  wake: string | null;
  created_at: number;
  attachments: string | null;
  data: string | null;
};

type InboxRow = {
  id: string;
  kind: string;
  priority: number;
  dedupe_key: string;
  surface: string;
  text: string;
  author: string | null;
  thread: string;
  reply_to: string | null;
  meta: string | null;
  received_at: number;
  status: string;
  run_id: string | null;
};

/** One prompt line per connected account, so the bot knows what it can reach and which tools to load. */
function describeConnections(env: Env, rows: { kind: string; public: string }[]): string[] {
  const lines: string[] = [];
  for (const r of rows) {
    const pub = safeJsonParse<Record<string, unknown>>(r.public, {});
    if (r.kind === "google" && googleAvailable(env)) {
      const services = [pub.gmail && "Gmail (send only: you can't read the inbox)", pub.drive && "Drive (files shipwith created or the user opened with it)", pub.docs && "Docs"].filter(Boolean).join(", ");
      lines.push(`Google (${pub.email ?? "connected"}): ${services}. Tools: gmail_send, drive_search, docs_create, docs_read, docs_append. Load them with tool_search, e.g. "send email".`);
    } else if (r.kind === "telegram") lines.push(`Telegram (@${pub.username ?? "bot"}): the user can talk to you there; send_to_user also reaches linked chats.`);
    else if (r.kind === "slack") lines.push(`Slack (${pub.team ?? "workspace"}): the user can talk to you there; send_to_user also reaches linked channels.`);
    else if (r.kind === "supabase") {
      const projects = (pub.projects as SupabaseProject[] | undefined) ?? [];
      lines.push(
        `Supabase (${projects.map((p) => `${p.name} [${p.ref}]`).join(", ") || "no projects"}): Postgres databases. "@Supabase" in a message means this. Tools: supabase_schema, supabase_query, supabase_dry_run, supabase_apply_migration. Load them with tool_search, e.g. "supabase migration". For a schema change: read the schema, dry-run, then apply (the user watches it live).`,
      );
    }
  }
  return lines;
}

/** A chat turn out with the user's agent: where it came from and, once it's over, how it went. */
interface ChatState {
  runId: string;
  thread: string;
  runnerId: string;
  usage: { tokensIn: number; tokensOut: number; cachedTokens: number } | null;
  result: { ok: boolean; text: string; error?: string } | null;
  /** Message ids already in the transcript (an event can arrive twice). */
  seen: string[];
  /** The user sent a message mid-turn: the turn was interrupted so the next one answers it. */
  steered?: boolean;
}

/** How long a chat turn in the user's agent may take, approvals included. */
const CHAT_TURN_MS = 60 * 60_000;
type BotModels = { main: string; fast: string; review: string };

/** Applies a selection's effort trait to the conversation model's calls (cheap calls keep their own). */
function withEffort(llm: LLM, model: string, effort: unknown): LLM {
  if (effort !== "low" && effort !== "medium" && effort !== "high") return llm;
  const tune = (req: ChatRequest): ChatRequest => (req.model === model && !req.effort ? { ...req, effort } : req);
  return { chat: (req) => llm.chat(tune(req)), ...(llm.stream ? { stream: (req: ChatRequest, signal?: AbortSignal) => llm.stream!(tune(req), signal) } : {}) };
}

const NO_RUNNER = "This bot answers on your Claude plan, in your own Claude Code, and no runner is connected. On the machine where you're signed in to Claude Code, run: npx shipwith@latest runner (or pick an API provider for this bot in the model menu).";
const RUNNER_TOO_OLD = "Your runner's shipwith CLI is too old to answer chat. Restart it with: npx shipwith@latest runner";

export class BotAgent extends DurableObject<Env> {
  private sql: SqlStorage;
  private pending: Promise<unknown>[] = [];
  private waiters = new Map<string, (v: PlanEvent) => void>();
  /** Steps running right now, by run and step name, shared by the engine and the head start. */
  private inflight = new Map<string, Promise<StepOutput>>();
  private accountCache: {
    skills: { name: string; description: string }[];
    team: { handle: string; name: string; role: string }[];
    connections: string[];
    project: { name: string; description: string } | null;
    setup: SetupFacts;
    at: number;
  } | null = null;
  /** A client for the bot's provider on the account's key, cached briefly. A missing key is never
   * cached, so connecting one takes effect on the next step. */
  private llmCache: { provider: ApiProviderId; llm: LLM; at: number } | null = null;
  /** The same for a bot that names a connection: keyed by the selection, with its models. */
  private selectionCache: { key: string; llm: LLM; models: BotModels; at: number } | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.migrate();
  }

  private migrate(): void {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS transcript (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE, run_id TEXT, thread TEXT NOT NULL, kind TEXT NOT NULL, role TEXT NOT NULL,
        text TEXT NOT NULL, author TEXT, surface TEXT, tool_calls TEXT, tool_call_id TEXT, tool_name TEXT,
        visible INTEGER NOT NULL, wake TEXT, created_at INTEGER NOT NULL, attachments TEXT, data TEXT
      );
      CREATE INDEX IF NOT EXISTS transcript_thread ON transcript(thread, seq);
      CREATE INDEX IF NOT EXISTS transcript_run ON transcript(run_id);
      CREATE TABLE IF NOT EXISTS inbox (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, priority INTEGER NOT NULL, dedupe_key TEXT NOT NULL UNIQUE,
        surface TEXT NOT NULL, text TEXT NOT NULL, author TEXT, thread TEXT NOT NULL, reply_to TEXT, meta TEXT,
        received_at INTEGER NOT NULL, status TEXT NOT NULL, run_id TEXT
      );
      CREATE INDEX IF NOT EXISTS inbox_status ON inbox(status);
      CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, status TEXT NOT NULL, data TEXT NOT NULL, started_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS runs_started ON runs(started_at);
      CREATE INDEX IF NOT EXISTS runs_status ON runs(status, started_at);
      CREATE TABLE IF NOT EXISTS run_steps (run_id TEXT NOT NULL, name TEXT NOT NULL, output TEXT NOT NULL, PRIMARY KEY (run_id, name));
      CREATE TABLE IF NOT EXISTS approvals (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, status TEXT NOT NULL, data TEXT NOT NULL, expires_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS memory (id TEXT PRIMARY KEY, scope TEXT NOT NULL, content TEXT NOT NULL, tags TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS routines (id TEXT PRIMARY KEY, data TEXT NOT NULL, enabled INTEGER NOT NULL, next_run_at INTEGER);
      CREATE TABLE IF NOT EXISTS feedback (entry_id TEXT PRIMARY KEY, value TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS compaction (thread TEXT PRIMARY KEY, summary TEXT NOT NULL, cutoff_seq INTEGER NOT NULL, cutoff_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS spans (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, data TEXT NOT NULL, started_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS spans_run ON spans(run_id, started_at);
      CREATE TABLE IF NOT EXISTS outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, payload TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS outbox_due ON outbox(next_at);
    `);
    // Bots created before attachments existed: add the column in place.
    const cols = this.sql.exec<{ name: string }>(`PRAGMA table_info(transcript)`).toArray();
    if (!cols.some((c) => c.name === "attachments")) this.sql.exec(`ALTER TABLE transcript ADD COLUMN attachments TEXT`);
    if (!cols.some((c) => c.name === "data")) this.sql.exec(`ALTER TABLE transcript ADD COLUMN data TEXT`);
  }

  // ================================================================ kv / config

  private kvGet<T>(k: string, fallback: T): T {
    const r = this.sql.exec<{ v: string }>(`SELECT v FROM kv WHERE k = ?`, k).toArray()[0];
    return r ? (JSON.parse(r.v) as T) : fallback;
  }
  private kvSet(k: string, v: unknown): void {
    this.sql.exec(`INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`, k, JSON.stringify(v));
  }

  private config(): BotConfig {
    const c = this.kvGet<BotConfig | null>("config", null);
    if (!c) throw new Error("bot not initialised");
    return c;
  }

  async init(cfg: BotConfig): Promise<void> {
    this.kvSet("config", cfg);
    this.scheduleAlarm();
  }

  async configure(patch: Partial<BotConfig>): Promise<BotConfig> {
    const next = { ...this.config(), ...patch, id: this.config().id, accountId: this.config().accountId };
    this.kvSet("config", next);
    this.accountCache = null;
    this.scheduleAlarm();
    return next;
  }

  async destroy(): Promise<void> {
    const runs = this.activeRun();
    if (runs) await makeEngine(this.env).cancel(runs.id).catch(() => {});
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  // ================================================================ summary

  private status(): BotStatus {
    const run = this.activeRun();
    if (run) return run.status === "waiting_approval" ? "waiting" : "working";
    const last = this.sql.exec<{ status: string }>(`SELECT status FROM runs ORDER BY started_at DESC LIMIT 1`).toArray()[0];
    return last?.status === "failed" ? "error" : "idle";
  }

  /**
   * The sidebar's view of the bot. `archived` is the D1 flag (the source of truth); passing it keeps
   * this object's copy in step, which is what pauses an archived bot's routines and heartbeat.
   */
  async summary(archived?: boolean): Promise<Pick<BotSummary, "status" | "unread" | "attention" | "lastMessage" | "costPerMin">> {
    if (archived !== undefined && archived !== this.archived) this.kvSet("archived", archived);
    const last = this.sql
      .exec<TranscriptRow>(`SELECT * FROM transcript WHERE thread = 'dm' AND visible = 1 ORDER BY seq DESC LIMIT 1`)
      .toArray()[0];
    const attention = this.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM approvals WHERE status = 'pending'`).one().n;
    let lastText = last?.text ?? "";
    if (last && !lastText && last.tool_calls) {
      lastText = saidToUser(last.tool_calls) ?? "";
    }
    return {
      status: this.status(),
      unread: this.kvGet("unread", 0),
      attention,
      lastMessage: last ? { text: lastText.slice(0, 200), at: last.created_at } : null,
      costPerMin: this.costPerMin() ?? fallbackCostPerMin(this.config().model || this.models().main),
    };
  }

  async markRead(): Promise<void> {
    this.kvSet("unread", 0);
    this.emitNow({ type: "bot.updated", bot: { id: this.config().id, unread: 0 } });
    // Opening the chat counts as seeing what the agent did in the background.
    this.enqueue({ kind: "notifications.read", where: { botId: this.config().id } });
    await this.drainOutbox();
  }

  // ================================================================ outbox
  //
  // Work that must happen after a state change but outside this object (reporting a board task to
  // the hub, a notification, a Telegram/Slack approval prompt) is written here in the same
  // synchronous step as the change, then delivered: right away when possible, else by the alarm
  // with backoff. An eviction or a failed call can delay it, never lose it.

  private enqueue(item: OutboxItem): void {
    this.sql.exec(`INSERT INTO outbox (kind, payload, next_at) VALUES (?, ?, ?)`, item.kind, JSON.stringify(item), Date.now());
    this.track(this.drainOutbox());
  }

  private draining: Promise<void> | null = null;

  private drainOutbox(): Promise<void> {
    this.draining ??= this.drainOnce().finally(() => (this.draining = null));
    return this.draining;
  }

  private async drainOnce(): Promise<void> {
    const due = this.sql.exec<{ id: number; payload: string; attempts: number }>(`SELECT id, payload, attempts FROM outbox WHERE next_at <= ? ORDER BY id LIMIT 25`, Date.now()).toArray();
    for (const row of due) {
      try {
        await this.deliver(JSON.parse(row.payload) as OutboxItem);
        this.sql.exec(`DELETE FROM outbox WHERE id = ?`, row.id);
      } catch (err) {
        const attempts = row.attempts + 1;
        if (attempts >= 10) {
          console.error("outbox: giving up", row.payload.slice(0, 200), err);
          this.sql.exec(`DELETE FROM outbox WHERE id = ?`, row.id);
        } else {
          this.sql.exec(`UPDATE outbox SET attempts = ?, next_at = ? WHERE id = ?`, attempts, Date.now() + Math.min(600_000, 5_000 * 2 ** attempts), row.id);
        }
      }
    }
    this.scheduleAlarm();
  }

  private async deliver(item: OutboxItem): Promise<void> {
    const cfg = this.config();
    switch (item.kind) {
      case "notify":
        // A fixed id makes a retried delivery a no-op instead of a duplicate notice.
        await notifyOrThrow(this.env, cfg.accountId, item.notice);
        return;
      case "notifications.read":
        await markNotificationsRead(this.env, cfg.accountId, item.where);
        return;
      case "tasks.report":
        await this.reportTasks(this.getRunSync(item.runId));
        return;
      case "approval.connectors": {
        const a = this.getApprovalSync(item.approvalId);
        if (!a || a.status !== "pending") return;
        await notifyApproval(this.env, cfg, a, this.getRunSync(a.runId).replyTo ?? null);
        return;
      }
    }
  }

  // ================================================================ notifications

  /** Notify the account, unless it's a "done" notice and this agent has notifications off. */
  private notify(n: Omit<NotifyInput, "botId">): void {
    const cfg = this.config();
    if (cfg.notify === false && DONE_KINDS.includes(n.kind)) return;
    this.enqueue({ kind: "notify", notice: { id: newId("ntf"), link: `/app/bot/${cfg.id}`, ...n, botId: cfg.id } });
  }

  /** A run ended: routines always report; other background runs report only when they failed. */
  private notifyRunFinished(run: RunRecord): void {
    if (run.status !== "completed" && run.status !== "failed") return;
    const name = this.config().name;
    const failed = run.status === "failed";
    if (run.primaryKind === "routine") {
      const lead = this.sql.exec<InboxRow>(`SELECT * FROM inbox WHERE run_id = ? AND kind = 'routine' ORDER BY received_at LIMIT 1`, run.id).toArray()[0];
      const routineName = lead?.author?.replace(/^routine:/, "") || "Scheduled run";
      const routineId = lead ? safeJsonParse<{ routineId?: string }>(lead.meta ?? "{}", {}).routineId : undefined;
      this.notify({
        kind: failed ? "routine.failed" : "routine.done",
        title: failed ? `${routineName} failed` : `${routineName} ran`,
        body: failed ? (run.error ?? "The run failed.") : (this.runSummary(run.id) ?? `${name} finished the scheduled run.`),
        data: { runId: run.id, routineId },
      });
      return;
    }
    if (failed && isUnattended(run.primaryKind)) {
      this.notify({ kind: "run.failed", title: `${name} hit a problem`, body: run.error ?? "A background run failed.", link: `/app/bot/${run.botId}/run/${run.id}`, data: { runId: run.id } });
    }
  }

  /** What the run said last: its final visible text or its last send_to_user message. */
  private runSummary(runId: string): string | null {
    const rows = this.sql.exec<TranscriptRow>(`SELECT * FROM transcript WHERE run_id = ? AND kind IN ('assistant','tool_call') ORDER BY seq DESC LIMIT 6`, runId).toArray();
    for (const r of rows) {
      if (r.text?.trim() && r.visible) return r.text.trim();
      if (r.tool_calls) {
        const said = saidToUser(r.tool_calls);
        if (said) return said;
      }
    }
    return null;
  }

  // ================================================================ transcript

  private rowToEntry(r: TranscriptRow): TranscriptEntry {
    return {
      id: r.id,
      botId: this.config().id,
      runId: r.run_id,
      thread: r.thread,
      kind: r.kind as TranscriptEntry["kind"],
      role: r.role as TranscriptEntry["role"],
      text: r.text,
      author: r.author,
      surface: r.surface as Surface | null,
      toolCalls: r.tool_calls ? JSON.parse(r.tool_calls) : null,
      toolCallId: r.tool_call_id,
      toolName: r.tool_name,
      visible: !!r.visible,
      wake: r.wake ? JSON.parse(r.wake) : null,
      attachments: r.attachments ? JSON.parse(r.attachments) : null,
      ...(r.data ? { data: JSON.parse(r.data) } : {}),
      createdAt: r.created_at,
    };
  }

  private appendEntry(e: NewEntry): TranscriptEntry {
    const entryId = newId("ent");
    const createdAt = e.createdAt ?? Date.now();
    this.sql.exec(
      `INSERT INTO transcript (id, run_id, thread, kind, role, text, author, surface, tool_calls, tool_call_id, tool_name, visible, wake, created_at, attachments, data)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      entryId,
      e.runId ?? null,
      e.thread,
      e.kind,
      e.role,
      e.text ?? "",
      e.author ?? null,
      e.surface ?? null,
      e.toolCalls ? JSON.stringify(e.toolCalls) : null,
      e.toolCallId ?? null,
      e.toolName ?? null,
      e.visible ? 1 : 0,
      e.wake ? JSON.stringify(e.wake) : null,
      createdAt,
      e.attachments?.length ? JSON.stringify(e.attachments) : null,
      e.data === undefined ? null : JSON.stringify(e.data),
    );
    const entry: TranscriptEntry = { ...e, id: entryId, botId: this.config().id, createdAt };
    if (entry.visible && entry.role === "assistant") {
      const unread = this.kvGet("unread", 0) + 1;
      this.kvSet("unread", unread);
      this.emitNow({ type: "bot.updated", bot: { id: entry.botId, unread, lastMessage: { text: entry.text.slice(0, 200), at: createdAt } } });
    }
    return entry;
  }

  async messages(opts: { thread?: string; before?: number; limit?: number; activity?: boolean } = {}): Promise<TranscriptEntry[]> {
    const thread = opts.thread ?? "dm";
    const limit = Math.min(opts.limit ?? 100, 500);
    const rows = this.sql
      .exec<TranscriptRow>(
        `SELECT * FROM transcript WHERE thread = ? AND seq < ? ${opts.activity ? "" : "AND (visible = 1 OR kind IN ('tool_call','tool_result','user','system_note'))"} ORDER BY seq DESC LIMIT ?`,
        thread,
        opts.before ?? Number.MAX_SAFE_INTEGER,
        limit,
      )
      .toArray();
    const rated = new Map(this.sql.exec<{ entry_id: string; value: string }>(`SELECT entry_id, value FROM feedback`).toArray().map((f) => [f.entry_id, f.value]));
    return rows.reverse().map((r) => ({ ...this.rowToEntry(r), seq: r.seq, feedback: (rated.get(r.id) as "up" | "down" | undefined) ?? null }) as TranscriptEntry & { seq: number });
  }

  /** Rate an assistant message (null clears it). */
  async setFeedback(entryId: string, value: "up" | "down" | null): Promise<boolean> {
    if (!this.sql.exec(`SELECT 1 FROM transcript WHERE id = ? AND role = 'assistant'`, entryId).toArray().length) return false;
    if (value) this.sql.exec(`INSERT OR REPLACE INTO feedback (entry_id, value, at) VALUES (?, ?, ?)`, entryId, value, Date.now());
    else this.sql.exec(`DELETE FROM feedback WHERE entry_id = ?`, entryId);
    return true;
  }

  // ================================================================ inbox / router

  async postUserMessage(input: { text: string; attachments?: Attachment[]; surface: Surface; author?: string; replyTo?: ReplyTarget | null; thread?: string; dedupeKey?: string; clientId?: string }) {
    // Messaging an archived agent brings it back.
    if (this.archived) await this.unarchive();
    const dedupeKey = input.dedupeKey ?? (input.clientId ? `client:${input.clientId}` : undefined);
    // Sent again because the first answer got lost: answer the same, store nothing. No await from here
    // to the inbox row, so two copies at once can't both get through.
    const before = dedupeKey ? this.sql.exec<InboxRow>(`SELECT * FROM inbox WHERE dedupe_key = ?`, dedupeKey).toArray()[0] : undefined;
    if (before) {
      const entryId = before.meta ? (JSON.parse(before.meta) as { entryId?: string }).entryId : undefined;
      const row = entryId ? this.sql.exec<TranscriptRow>(`SELECT * FROM transcript WHERE id = ?`, entryId).toArray()[0] : undefined;
      // No entry: it was taken back, or the chat was cleared.
      return { entry: row ? this.rowToEntry(row) : null, runId: before.run_id, queued: before.status === "pending" };
    }
    const thread = input.thread ?? "dm";
    const entry = this.appendEntry({
      runId: null,
      thread,
      kind: "user",
      role: "user",
      text: input.text,
      author: input.author ?? null,
      surface: input.surface,
      visible: true,
      wake: { kind: "user_message", surface: input.surface, at: Date.now(), author: input.author, ...(input.clientId ? { clientId: input.clientId } : {}) },
      attachments: input.attachments?.length ? input.attachments : null,
    });
    this.emitNow({ type: "message", botId: this.config().id, entry });
    const r = await this.wake({
      kind: "user_message",
      // The inbox text feeds the router and coalescing; mention images so an image-only message isn't empty.
      text: input.text || `(sent ${input.attachments?.length ?? 0} attachment${input.attachments?.length === 1 ? "" : "s"})`,
      surface: input.surface,
      author: input.author,
      thread,
      replyTo: input.replyTo ?? { kind: input.surface === "cli" ? "cli" : "web" },
      dedupeKey: dedupeKey ?? `msg:${entry.id}`,
      meta: { entryId: entry.id },
    });
    return { entry, runId: r.runId, queued: r.queued };
  }

  /** Every wake goes through here: dedupe → inbox → (maybe) start a run. */
  async wake(input: WakeInput): Promise<{ eventId: string | null; runId: string | null; queued: boolean; duplicate: boolean; paused?: boolean }> {
    // Archived: paused. Only a message from a person gets through (and postUserMessage unarchives first).
    if (this.archived && input.kind !== "user_message") return { eventId: null, runId: null, queued: false, duplicate: false, paused: true };
    const evId = newId("evt");
    const dedupeKey = input.dedupeKey ?? `${input.kind}:${evId}`;
    const dup = this.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM inbox WHERE dedupe_key = ?`, dedupeKey).one().n > 0;
    if (dup) return { eventId: null, runId: null, queued: false, duplicate: true };
    this.sql.exec(
      `INSERT INTO inbox (id, kind, priority, dedupe_key, surface, text, author, thread, reply_to, meta, received_at, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
      evId,
      input.kind,
      WAKE_PRIORITY[input.kind],
      dedupeKey,
      input.surface,
      input.text,
      input.author ?? null,
      input.thread ?? "dm",
      input.replyTo ? JSON.stringify(input.replyTo) : null,
      input.meta ? JSON.stringify(input.meta) : null,
      Date.now(),
    );
    const active = this.activeRun();
    if (active) {
      // Coalesce: the active run folds this event in at its next model step. A turn in the user's
      // own agent has no next step until it's done, so a message from the user interrupts it.
      if (input.kind === "user_message") await this.steerChat(active.id);
      this.emitNow({ type: "inbox.updated", botId: this.config().id });
      return { eventId: evId, runId: active.id, queued: true, duplicate: false };
    }
    const runId = await this.kick();
    return { eventId: evId, runId, queued: false, duplicate: false };
  }

  // ================================================================ archive & clear

  private get archived(): boolean {
    return this.kvGet("archived", false);
  }

  /** Back in the sidebar and awake: clears the D1 flag too, and tells every open client. */
  private async unarchive(): Promise<void> {
    this.kvSet("archived", false);
    await this.env.DB.prepare(`UPDATE bots SET hidden = 0 WHERE id = ?`).bind(this.config().id).run();
    this.emitNow({ type: "bot.updated", bot: { id: this.config().id, hidden: false } });
    this.scheduleAlarm();
  }

  /**
   * Clears the chat with you (the transcript and its compaction summary); memory, skills, routines and
   * run history stay. Refused while a run is going, so nothing half-written lands in an empty chat.
   */
  clearConversation(): { ok: true } | { ok: false; error: "busy" } {
    if (this.activeRun()) return { ok: false, error: "busy" };
    this.sql.exec(`DELETE FROM transcript WHERE thread = 'dm'`);
    this.sql.exec(`DELETE FROM compaction WHERE thread = 'dm'`);
    // The next message starts a new conversation with a new thread ID; the old one keeps resolving.
    const { dm: cleared, ...ids } = this.kvGet<Record<string, string>>("thread_ids", {});
    if (cleared) {
      this.kvSet("thread_ids", ids);
      this.ctx.waitUntil(
        this.env.DB.prepare(`UPDATE threads SET cleared_at = ? WHERE id = ?`)
          .bind(Date.now(), cleared)
          .run()
          .catch((err) => console.error("thread clear failed", err)),
      );
    }
    this.kvSet("unread", 0);
    this.emitNow({ type: "messages.cleared", botId: this.config().id });
    this.emitNow({ type: "bot.updated", bot: { id: this.config().id, unread: 0, lastMessage: null } });
    return { ok: true };
  }

  // ================================================================ thread IDs

  /**
   * A conversation's shareable ID (`thr_` + 10 characters), minted the first time it's needed and
   * replaced when the chat is cleared. People quote it when they report a problem. It's a lookup key
   * for support (D1 `threads` maps it to the account and bot, and runs log it), not a credential.
   * Synchronous, so a run can be stamped with it inside the claim.
   */
  threadId(thread = "dm"): string {
    const ids = this.kvGet<Record<string, string>>("thread_ids", {});
    if (ids[thread]) return ids[thread];
    const id = `thr_${randomCode(10)}`;
    this.kvSet("thread_ids", { ...ids, [thread]: id });
    const cfg = this.config();
    this.ctx.waitUntil(
      this.env.DB.prepare(`INSERT INTO threads (id, account_id, bot_id, thread, created_at) VALUES (?, ?, ?, ?, ?)`)
        .bind(id, cfg.accountId, cfg.id, thread, Date.now())
        .run()
        .catch((err) => console.error("thread id insert failed", err)),
    );
    return id;
  }

  // ================================================================ queue

  /**
   * For the account's Queue view: the active run, what's waiting, and the runs since `since`, each
   * with when its first wake arrived (so the page can work out waits, throughput and depth).
   */
  queueSnapshot(since: number): {
    active: { id: string; status: string; steps: number; startedAt: number } | null;
    waiting: { id: string; kind: string; text: string; receivedAt: number }[];
    runs: { id: string; status: string; startedAt: number; endedAt: number | null; waitedFrom: number }[];
  } {
    const active = this.activeRun();
    const waiting = this.sql
      .exec<InboxRow>(`SELECT * FROM inbox WHERE status = 'pending' ORDER BY received_at`)
      .toArray()
      .map((r) => ({ id: r.id, kind: r.kind, text: r.text.replace(/\s+/g, " ").slice(0, 160), receivedAt: r.received_at }));
    const firstWake = new Map(
      this.sql
        .exec<{ run_id: string; first: number }>(`SELECT run_id, MIN(received_at) AS first FROM inbox WHERE run_id IS NOT NULL AND received_at >= ? GROUP BY run_id`, since - 3_600_000)
        .toArray()
        .map((r) => [r.run_id, r.first]),
    );
    const runs = this.sql
      .exec<{ data: string }>(`SELECT data FROM runs WHERE started_at >= ? ORDER BY started_at`, since)
      .toArray()
      .map((r) => JSON.parse(r.data) as RunRecord)
      .map((r) => ({ id: r.id, status: r.status, startedAt: r.startedAt, endedAt: r.endedAt ?? null, waitedFrom: Math.min(firstWake.get(r.id) ?? r.startedAt, r.startedAt) }));
    return { active: active && { id: active.id, status: active.status, steps: active.steps, startedAt: active.startedAt }, waiting, runs };
  }

  // ================================================================ steering

  /** Your messages waiting for the running agent's next step (the steering card's queue). */
  pendingNotes(): { id: string; entryId: string | null; text: string; receivedAt: number }[] {
    return this.sql
      .exec<InboxRow>(`SELECT * FROM inbox WHERE status = 'pending' AND kind = 'user_message' ORDER BY received_at`)
      .toArray()
      .map((r) => ({ id: r.id, entryId: (r.meta ? (JSON.parse(r.meta) as { entryId?: string }).entryId : null) ?? null, text: r.text, receivedAt: r.received_at }));
  }

  /** Takes back a note the agent hasn't read yet: out of the queue and out of the transcript. */
  retractNote(eventId: string): boolean {
    const row = this.sql.exec<InboxRow>(`SELECT * FROM inbox WHERE id = ? AND status = 'pending' AND kind = 'user_message'`, eventId).toArray()[0];
    if (!row) return false;
    this.sql.exec(`UPDATE inbox SET status = 'skipped' WHERE id = ?`, eventId);
    const entryId = row.meta ? (JSON.parse(row.meta) as { entryId?: string }).entryId : undefined;
    if (entryId) {
      this.sql.exec(`DELETE FROM transcript WHERE id = ? AND kind = 'user'`, entryId);
      this.emitNow({ type: "message.removed", botId: this.config().id, entryId });
    }
    this.emitNow({ type: "inbox.updated", botId: this.config().id });
    return true;
  }

  private rowToEvent(r: InboxRow): WakeEvent {
    return {
      id: r.id,
      botId: this.config().id,
      kind: r.kind as WakeKind,
      priority: r.priority,
      dedupeKey: r.dedupe_key,
      surface: r.surface as Surface,
      text: r.text,
      author: r.author ?? undefined,
      thread: r.thread,
      replyTo: r.reply_to ? JSON.parse(r.reply_to) : undefined,
      meta: r.meta ? JSON.parse(r.meta) : undefined,
      receivedAt: r.received_at,
      status: r.status as WakeEvent["status"],
      runId: r.run_id ?? undefined,
    };
  }

  private activeRun(): RunRecord | null {
    const r = this.sql
      .exec<{ data: string }>(`SELECT data FROM runs WHERE status IN ('queued','running','waiting_approval') ORDER BY started_at DESC LIMIT 1`)
      .toArray()[0];
    return r ? (JSON.parse(r.data) as RunRecord) : null;
  }

  /** Start a run for the next batch of pending events if nothing is running. */
  private async kick(): Promise<string | null> {
    // Resolve the key before the check-and-claim below, which must stay free of awaits.
    const llm = await this.llm();
    const noKey = llm ? null : this.noKeyMessage(await this.apiProvider());
    if (this.activeRun()) return null;
    const pending = this.sql.exec<InboxRow>(`SELECT * FROM inbox WHERE status = 'pending' ORDER BY received_at`).toArray().map((r) => this.rowToEvent(r));
    const batch = selectBatch(pending);
    if (batch.length === 0) return null;
    const lead = [...batch].sort((a, b) => b.priority - a.priority)[0];
    const latestHuman = [...batch].reverse().find((e) => e.kind === "user_message");
    const engine = makeEngine(this.env);
    const run: RunRecord = {
      id: newId("run"),
      botId: this.config().id,
      engine: engine.name,
      status: "queued",
      wakeIds: batch.map((e) => e.id),
      primaryKind: lead.kind,
      surface: (latestHuman ?? lead).surface,
      replyTo: (latestHuman ?? lead).replyTo ?? null,
      thread: lead.thread,
      threadId: this.threadId(lead.thread),
      steps: 0,
      usage: { ...EMPTY_USAGE },
      loadedTools: [],
      startedAt: Date.now(),
    };
    // Synchronous claim (no await between check and insert) — the DO is single-threaded.
    this.insertRun(run);
    for (const e of batch) this.sql.exec(`UPDATE inbox SET status = 'running', run_id = ? WHERE id = ?`, run.id, e.id);
    this.emitNow({ type: "run.status", botId: run.botId, run });
    this.emitNow({ type: "bot.updated", bot: { id: run.botId, status: "working" } });
    // A chat message on a plan runs in the user's own agent: it needs a runner, not a key.
    if (noKey && !this.delegate()?.handles(run)) {
      // No model access: a durable run could only fail (after the engine's retries), so finish
      // straight away through the harness, which posts the note and delivers it to the reply surface.
      this.ctx.waitUntil(this.step(run.id, "finish-error", { kind: "finish", status: "failed", error: noKey }).catch((err) => console.error("no-key finish failed", err)));
      return run.id;
    }
    try {
      if (engine.name === "inline") this.ctx.waitUntil(this.runInline(run.id));
      else {
        await engine.start({ runId: run.id, botId: run.botId, accountId: this.config().accountId });
        this.ctx.waitUntil(this.headStart(run.id));
      }
    } catch (err) {
      const failed = this.moveRun(run.id, "failed", `engine start failed: ${(err as Error).message}`);
      // Stopped while the engine was starting: Stop has closed the run and used up its messages.
      if (failed.status === "failed") {
        for (const e of batch) this.sql.exec(`UPDATE inbox SET status = 'pending', run_id = NULL WHERE id = ?`, e.id);
        this.emitNow({ type: "run.status", botId: run.botId, run: failed });
        if (isUnattended(run.primaryKind)) this.notifyRunFinished(failed);
      }
      throw err;
    }
    this.scheduleAlarm();
    return run.id;
  }

  /**
   * A durable engine takes seconds to start an instance (Workflows queued 2–4.5s before its first
   * step in production). Meanwhile the bot walks the same plan itself, through the same memoised
   * steps; the engine, once running, reads those results or waits on the step in flight, and carries
   * on. Approvals and any error hand over to the engine, which owns durable waits and retries.
   */
  private async headStart(runId: string): Promise<void> {
    const io: PlanIO = {
      step: async (name, input) => {
        if (input.kind === "approval") throw new PlanHandoff();
        try {
          return (await this.step(runId, name, input)) as any;
        } catch {
          throw new PlanHandoff();
        }
      },
      waitForEvent: async () => {
        throw new PlanHandoff();
      },
    };
    await runPlan(io, { maxIterations: Number(this.env.MAX_ITERATIONS) || 24 }).catch((err) => console.error("head start", err));
  }

  private async runInline(runId: string): Promise<void> {
    const io: PlanIO = {
      step: (name, input) => this.step(runId, name, input) as any,
      waitForEvent: (name, timeoutMs) =>
        new Promise((resolve) => {
          // The agent may have finished before the plan got here.
          if (name.startsWith("turn-") && this.chatState(name.slice(5))?.result) return resolve({ done: true });
          const t = setTimeout(() => {
            this.waiters.delete(name);
            resolve(null);
          }, timeoutMs);
          this.waiters.set(name, (v) => {
            clearTimeout(t);
            this.waiters.delete(name);
            resolve(v);
          });
        }),
    };
    await runPlan(io, { maxIterations: Number(this.env.MAX_ITERATIONS) || 24 });
  }

  private insertRun(run: RunRecord): void {
    this.sql.exec(`INSERT INTO runs (id, status, data, started_at, updated_at) VALUES (?, ?, ?, ?, ?)`, run.id, run.status, JSON.stringify(run), run.startedAt, Date.now());
  }

  // The only two ways a stored run changes (see run-state.ts in @shipwith/core). Both read the row
  // and write it back with no await between, so a copy read before an await never lands on top.

  /** Moves the run if the table allows it. Returns it as stored: unchanged when the move was refused. */
  private moveRun(runId: string, to: RunStatus, error?: string | null): RunRecord {
    const cur = this.getRunSync(runId);
    const next = advanceRun(cur, to, Date.now(), error);
    if (next === cur) return cur;
    this.writeRun(next);
    // One structured line per finished run, so Workers Logs can be searched by a reported thread ID.
    if (isTerminalRun(to)) {
      console.log({ message: "run ended", threadId: next.threadId ?? null, runId, botId: next.botId, accountId: this.config().accountId, status: to, error: next.error ?? null, steps: next.steps, surface: next.surface });
    }
    return next;
  }

  private amendRun(runId: string, change: RunAmend): RunRecord {
    const next = amendRun(this.getRunSync(runId), change);
    this.writeRun(next);
    return next;
  }

  private writeRun(run: RunRecord): void {
    this.sql.exec(`UPDATE runs SET status = ?, data = ?, updated_at = ? WHERE id = ?`, run.status, JSON.stringify(run), Date.now(), run.id);
  }

  private getRunSync(runId: string): RunRecord {
    const r = this.sql.exec<{ data: string }>(`SELECT data FROM runs WHERE id = ?`, runId).toArray()[0];
    if (!r) throw new Error(`unknown run ${runId}`);
    return JSON.parse(r.data) as RunRecord;
  }

  /** What fills this bot's next model call on a thread (the Context Map). */
  async contextMap(thread = "dm"): Promise<ContextMapData> {
    await this.loadAccountContext();
    const store = this.store();
    const bot = this.config();
    // The tools the next call sends: core, plus whatever the active (or latest) run on this thread loaded.
    const run = this.sql.exec<{ data: string }>(`SELECT data FROM runs ORDER BY started_at DESC LIMIT 20`).toArray().map((r) => JSON.parse(r.data) as RunRecord).find((r) => r.thread === thread);
    return contextMap({
      prompt: { bot, coreMemory: store.coreMemory(), skills: store.skillsIndex(), team: store.team(), connections: store.connections?.() ?? [], project: store.project?.() ?? null, setup: store.setup?.() ?? [] },
      model: bot.model || this.models().main,
      tools: [...CORE_TOOL_NAMES, ...(run && !isTerminalRun(run.status) ? run.loadedTools : [])],
      summary: store.compaction(thread)?.summary ?? null,
      history: store.history(thread),
      compactAt: DEFAULT_LIMITS.compactAtTokens,
      tz: bot.timezone,
    });
  }

  /**
   * Resolves a widget for the chat: a Context snapshot of this moment, or the run a trace shows
   * (the latest finished run on the thread unless one is named; the current run when there's none).
   */
  async resolveWidget(thread: string, widget: WidgetName, props: Record<string, string>, currentRunId?: string): Promise<{ output: string; data: WidgetData }> {
    if (widget === "context") {
      const snapshot = await this.contextMap(thread);
      const pct = Math.round((snapshot.used / snapshot.window) * 100);
      return { output: `Showed your context: ~${Math.round(snapshot.used / 1000)}k of ${Math.round(snapshot.window / 1000)}k tokens (${pct}%) in use.`, data: { kind: "widget", widget, props: {}, snapshot } };
    }
    const runs = this.sql.exec<{ data: string }>(`SELECT data FROM runs ORDER BY started_at DESC LIMIT 50`).toArray().map((r) => JSON.parse(r.data) as RunRecord);
    const run = props.runId
      ? runs.find((r) => r.id === props.runId)
      : (runs.find((r) => r.thread === thread && r.id !== currentRunId && (r.status === "completed" || r.status === "failed")) ?? runs.find((r) => r.id === currentRunId));
    if (!run) throw new Error(props.runId ? `No run ${props.runId} here` : "There's no run to show yet");
    const secs = run.endedAt ? ((run.endedAt - run.startedAt) / 1000).toFixed(1) : null;
    return {
      output: `Showed the trace of run ${run.id}${secs ? ` (${secs}s, $${run.usage.cost.toFixed(4)}, ${run.steps} steps)` : " (still running)"}.`,
      data: { kind: "widget", widget, props: { runId: run.id } },
    };
  }

  /** /trace, /context: a widget posted straight into the chat, with no model call (never sent to the model). */
  async postWidget(widget: WidgetName, thread = "dm"): Promise<TranscriptEntry> {
    const { data } = await this.resolveWidget(thread, widget, {});
    const label = widget === "trace" ? "Trace of the latest run" : "What's in context right now";
    const entry = this.appendEntry({ thread, kind: "system_note", role: "user", text: label, visible: true, surface: "web", data: { ...data, reason: "command" } satisfies WidgetData });
    this.emitNow({ type: "message", botId: this.config().id, entry });
    return entry;
  }

  /** A run and its trace spans (see Span in @shipwith/core), oldest first. */
  async trace(runId: string): Promise<{ run: RunRecord; spans: Span[] } | null> {
    const row = this.sql.exec<{ data: string }>(`SELECT data FROM runs WHERE id = ?`, runId).toArray()[0];
    if (!row) return null;
    const spans = this.sql.exec<{ data: string }>(`SELECT data FROM spans WHERE run_id = ? ORDER BY started_at, id`, runId).toArray();
    return { run: JSON.parse(row.data) as RunRecord, spans: spans.map((s) => JSON.parse(s.data) as Span) };
  }

  async runs(limit = 20): Promise<RunRecord[]> {
    return this.sql
      .exec<{ data: string }>(`SELECT data FROM runs ORDER BY started_at DESC LIMIT ?`, limit)
      .toArray()
      .map((r) => JSON.parse(r.data) as RunRecord);
  }

  /** What the agent did in the last seven days and the seven before, for the overview's comparison. */
  async weeks(now = Date.now()): Promise<{ current: RunWeek; previous: RunWeek }> {
    const week = (from: number, to: number): RunWeek => {
      const r = this.sql
        .exec<Record<string, number>>(
          `SELECT COALESCE(SUM(status = 'completed'), 0) AS finished, COALESCE(SUM(status = 'failed'), 0) AS failed,
             COALESCE(SUM(json_extract(data, '$.usage.cost')), 0) AS cost,
             COALESCE(SUM(MAX(0, json_extract(data, '$.endedAt') - started_at)), 0) AS ms
           FROM runs WHERE started_at >= ? AND started_at < ? AND status IN ('completed', 'failed')`,
          from,
          to,
        )
        .one();
      return { finished: r.finished, failed: r.failed, cost: r.cost, ms: r.ms };
    };
    return { current: week(now - WEEK_MS, now + 1), previous: week(now - 2 * WEEK_MS, now - WEEK_MS) };
  }

  /** Every file a person sent this agent, for the Files page's first look at an older account. */
  async sentFiles(): Promise<{ attachment: Attachment; at: number }[]> {
    return this.sql
      .exec<{ attachments: string; created_at: number }>(`SELECT attachments, created_at FROM transcript WHERE kind = 'user' AND attachments IS NOT NULL ORDER BY created_at`)
      .toArray()
      .flatMap((r) => (JSON.parse(r.attachments) as Attachment[]).map((attachment) => ({ attachment, at: r.created_at })));
  }

  async cancelRun(runId: string): Promise<RunRecord> {
    const before = this.getRunSync(runId);
    if (isTerminalRun(before.status)) return before;
    // Closed for good right here: whatever the run was in the middle of can't reopen it.
    const run = this.moveRun(runId, "cancelled");
    // Unblock any approval wait so the plan reaches its cancel check.
    for (const a of this.sql.exec<{ data: string }>(`SELECT data FROM approvals WHERE run_id = ? AND status = 'pending'`, runId).toArray()) {
      const ap = JSON.parse(a.data) as Approval;
      await this.resolveApproval(ap.id, "reject").catch(() => {});
    }
    const chatJob = this.kvGet<string | null>(`chat-run:${runId}`, null);
    if (chatJob) await this.hub().chatCancel(this.config().accountId, chatJob).catch(() => {});
    const engine = makeEngine(this.env);
    await engine.cancel(runId).catch(() => {});
    this.sql.exec(`UPDATE inbox SET status = 'consumed' WHERE run_id = ?`, runId);
    this.emitNow({ type: "run.status", botId: run.botId, run });
    this.enqueue({ kind: "tasks.report", runId: run.id });
    this.scheduleAlarm(Date.now() + 100);
    return run;
  }

  // ================================================================ step execution

  /**
   * Execute one durable step. Memoised by (runId, name) so engine retries never repeat side effects,
   * and shared while in flight, so the engine and the head start never run the same step twice.
   */
  async step(runId: string, name: string, input: StepInput): Promise<StepOutput> {
    // No awaits until the step is registered: the DO is single-threaded, so this check is atomic.
    const memo = this.sql.exec<{ output: string }>(`SELECT output FROM run_steps WHERE run_id = ? AND name = ?`, runId, name).toArray()[0];
    if (memo) return JSON.parse(memo.output) as StepOutput;
    const key = `${runId}\u0000${name}`;
    const running = this.inflight.get(key);
    if (running) return running;
    const p = this.runStep(runId, name, input).finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  private async runStep(runId: string, name: string, input: StepInput): Promise<StepOutput> {
    await this.loadAccountContext();
    const run = this.getRunSync(runId);
    const harness = await this.harnessFor(run);
    let out: StepOutput;
    try {
      out = await harness.step(runId, input);
    } finally {
      await this.flush();
    }
    this.sql.exec(`INSERT OR REPLACE INTO run_steps (run_id, name, output) VALUES (?, ?, ?)`, runId, name, JSON.stringify(out));
    if (input.kind === "finish") {
      this.enqueue({ kind: "tasks.report", runId });
      this.notifyRunFinished(this.getRunSync(runId));
      this.emitNow({ type: "bot.updated", bot: { id: run.botId, ...(await this.summary()) } });
      this.scheduleAlarm(Date.now() + 50); // start the next batch, if any
      await this.flush();
    }
    return out;
  }

  /** Who serves this bot's model calls (OpenRouter unless the bot names another provider). */
  private provider(): ProviderId {
    return this.config().provider ?? "openrouter";
  }

  /** On a plan: chat messages run in the user's own agent, everything else on an API provider. */
  private onPlan(): boolean {
    return isSubscriptionProvider(this.provider());
  }

  /** The api connection a (non-plan) bot names, which its model calls go to. */
  private apiSelection(): ModelSelection | null {
    const s = this.config().modelSelection;
    return s && !this.onPlan() ? s : null;
  }

  /** The selection's client and models: the bot's model for the conversation, the connection's fast one for the cheap calls. */
  private async selected(sel: ModelSelection): Promise<{ llm: LLM; models: BotModels } | null> {
    const key = JSON.stringify(sel);
    const c = this.selectionCache;
    if (c && c.key === key && Date.now() - c.at < 30_000) return c;
    const r = await resolveSelection(this.env, this.config().accountId, sel);
    if (!r) {
      this.selectionCache = null;
      return null;
    }
    const fast = (await defaultModel(this.env, r.connection, "fast")) ?? r.model;
    const effort = sel.options?.find((o) => o.id === "effort")?.value;
    const next = { key, llm: withEffort(r.llm, r.model, effort), models: { main: r.model, fast, review: fast }, at: Date.now() };
    this.selectionCache = next;
    return next;
  }

  /** The API provider for model calls: the bot's own, or a plan bot's background one (null: none connected). */
  private async apiProvider(): Promise<ApiProviderId | null> {
    const p = this.provider();
    if (!isSubscriptionProvider(p)) return p;
    const chosen = this.config().background?.provider;
    const c = this.llmCache;
    if (!chosen && c && Date.now() - c.at < 30_000) return c.provider;
    return backgroundProvider(this.env, this.config().accountId, chosen);
  }

  private async llm(): Promise<LLM | null> {
    const sel = this.apiSelection();
    if (sel) return (await this.selected(sel))?.llm ?? null;
    const provider = await this.apiProvider();
    if (!provider) return null;
    const c = this.llmCache;
    if (c && c.provider === provider && Date.now() - c.at < 30_000) return c.llm;
    const llm = await resolveLLM(this.env, this.config().accountId, provider);
    this.llmCache = llm ? { provider, llm, at: Date.now() } : null;
    return llm;
  }

  private noKeyMessage(provider: ApiProviderId | null): string {
    if (this.apiSelection()) return "This agent's connection can't be used right now: it's signed out, turned off or removed. Pick another in the model menu, or fix it in Settings → Models.";
    return this.onPlan() ? noBackgroundKeyMessage(this.env) : noProviderKeyMessage(this.env, provider ?? "openrouter");
  }

  /** The harness for a step of this run, on the run's provider and models. */
  private async harnessFor(run: RunRecord): Promise<Harness> {
    const sel = this.apiSelection();
    const provider = sel ? null : await this.apiProvider();
    const own = sel || provider ? await this.llm() : null;
    const delegate = this.delegate();
    const models = this.models(provider ?? undefined);
    // A bot on a connection fails over along the account's chat role; its own link unusable counts as signed out.
    const llm = sel ? this.withFailover(sel, own ?? { chat: async () => Promise.reject(new LLMError(this.noKeyMessage(null), 401, false)) }, models, run) : own;
    // A plan bot's background runs use its background model, never its Claude Code one.
    const override = this.onPlan() && !delegate?.handles(run) ? models.main : undefined;
    // No key: fail loudly and honestly instead of faking a response. The harness posts this to the chat and the reply surface.
    // (In a delegated turn only Auto Review calls a model, and without one it asks you instead.)
    const err = new Error(delegate?.handles(run) ? "no API key for Auto Review" : this.noKeyMessage(provider));
    return new Harness({
      llm: llm ?? { chat: async () => Promise.reject(err) },
      models: { ...models, ...(override ? { override } : {}) },
      store: this.store(),
      runtime: this.runtime(run),
      limits: { maxIterations: Number(this.env.MAX_ITERATIONS) || 24 },
      delegate,
    });
  }

  /**
   * A selection bot's calls for one run: at a usage limit or a sign-out they move to the next usable
   * api link of the account's chat role (01-runtimes.md §5), and the run status says so.
   */
  private withFailover(sel: ModelSelection, first: LLM, models: BotModels, run: RunRecord): LLM {
    const env = this.env;
    const accountId = this.config().accountId;
    let roleRun: RoleRun | null = null;
    return failoverLLM({
      first: { link: sel, llm: first, fast: models.fast },
      roleRun: async () => {
        const [role, rows, online] = await Promise.all([resolveRole(env, accountId, null, "chat"), listConnections(env, accountId), this.hub().runners(accountId).then((rs) => rs.some((r) => r.connected))]);
        const byId = new Map(rows.map((r) => [r.id, r]));
        const rest = role.chain.filter((l) => l.connectionId !== sel.connectionId && isApiDriver(byId.get(l.connectionId)?.driver ?? ""));
        // The bot's own link starts the chain and counts as usable: it's the one that just failed.
        const cooldowns = (await activeCooldowns(env, rest.map((l) => l.connectionId))).filter((c) => c.connectionId !== sel.connectionId);
        const state = (id: string) => (id === sel.connectionId ? { disabled: false, auth: "authenticated" as const, online: true } : byId.has(id) ? linkState(byId.get(id)!, online) : null);
        // A chat turn has someone waiting on it: "wait" policies fail over here instead.
        roleRun = new RoleRun([sel, ...rest], role.policy.onUsageLimit === "wait" ? { ...role.policy, onUsageLimit: "failover" } : role.policy, { state, cooldowns, now: () => Date.now() });
        return roleRun;
      },
      open: async (link) => {
        const r = await resolveSelection(env, accountId, link);
        if (!r) return null;
        const fast = (await defaultModel(env, r.connection, "fast")) ?? r.model;
        return { link, llm: withEffort(r.llm, r.model, link.options?.find((o) => o.id === "effort")?.value), fast };
      },
      onFailover: (move) => {
        // Kept on the run, so its receipt can still say what happened after it ends.
        const moved = this.amendRun(run.id, (r) => ({ failovers: [...(r.failovers ?? []), { ...move, at: Date.now() }] }));
        this.emitNow({ type: "run.status", botId: run.botId, run: moved });
        this.emitNow({ type: "run.step", botId: run.botId, runId: run.id, step: "failover", detail: move.failure.message });
        if (roleRun) this.track(recordCooldowns(env, roleRun.newCooldowns()));
      },
    });
  }

  /** The conversation's default model and the provider's cheap one for the gate, compaction and review. */
  private models(provider?: ApiProviderId): BotModels {
    const cfg = this.config();
    const sel = this.apiSelection();
    // The selection's models once resolved (llm() runs first on every turn); until then, its model for every call.
    if (sel) return this.selectionCache?.key === JSON.stringify(sel) ? this.selectionCache.models : { main: sel.model, fast: sel.model, review: sel.model };
    if (!this.onPlan()) return providerModels(this.env, provider ?? (this.provider() as ApiProviderId), cfg.model);
    const bg = cfg.background;
    const p = provider ?? bg?.provider ?? "openrouter";
    const m = providerModels(this.env, p, bg?.model);
    return bg?.model && p === bg.provider ? { ...m, main: bg.model } : m;
  }

  // ================================================================ turns in the user's own agent

  /** A plan bot's chat messages go to the user's own Claude Code (heartbeats and routines don't). */
  private delegate(): TurnDelegate | undefined {
    if (!this.onPlan()) return undefined;
    return {
      handles: (run) => run.primaryKind === "user_message",
      start: (req) => this.startChat(req),
      end: (runId, jobId, timedOut) => this.finishChat(runId, jobId, timedOut),
    };
  }

  private chatState(jobId: string): ChatState | null {
    return this.kvGet<ChatState | null>(`chat:${jobId}`, null);
  }

  private async startChat(req: DelegateRequest): Promise<{ jobId: string; timeoutMs: number } | { error: string }> {
    const cfg = this.config();
    const jobId = newId("job");
    const token = await issueRunToken(this.env, { accountId: cfg.accountId, botId: cfg.id, runId: req.runId, jobId }, CHAT_TURN_MS + 5 * 60_000);
    const session = this.kvGet<{ runnerId: string; sessionId: string } | null>(`agent-session:${req.thread}`, null);
    const job: ChatJob = {
      op: "chat",
      jobId,
      botId: cfg.id,
      driver: "claude-code",
      prompt: req.prompt,
      primer: req.primer,
      system: req.system,
      model: req.model,
      resume: session?.sessionId ?? null,
      permission: req.permission,
      mcp: { url: `${this.env.PUBLIC_URL.replace(/\/$/, "")}/api/mcp`, token },
    };
    const r = await this.hub().chatSend(cfg.accountId, job, session?.runnerId ?? null);
    if ("error" in r) return { error: r.error === "update_runner" ? RUNNER_TOO_OLD : NO_RUNNER };
    // Stopped while the turn was being sent: cancelRun had no job to stop yet, so stop it here.
    if (isTerminalRun(this.getRunSync(req.runId).status)) {
      await this.hub().chatCancel(cfg.accountId, jobId).catch(() => {});
      return { error: "the run was stopped" };
    }
    this.kvSet(`chat:${jobId}`, { runId: req.runId, thread: req.thread, runnerId: r.runnerId, usage: null, result: null, seen: [] } satisfies ChatState);
    this.kvSet(`chat-run:${req.runId}`, jobId);
    return { jobId, timeoutMs: CHAT_TURN_MS };
  }

  /**
   * Steering a turn in the user's agent: stop it where it is (the runner sends back what it had
   * written), so the run ends with that much of the reply and the next run answers the new message.
   */
  private async steerChat(runId: string): Promise<void> {
    const jobId = this.kvGet<string | null>(`chat-run:${runId}`, null);
    const st = jobId ? this.chatState(jobId) : null;
    if (!jobId || !st || st.result || st.steered) return;
    this.kvSet(`chat:${jobId}`, { ...st, steered: true } satisfies ChatState);
    await this.hub().chatInterrupt(this.config().accountId, jobId).catch(() => {});
  }

  private async finishChat(runId: string, jobId: string, timedOut: boolean): Promise<DelegateResult> {
    const st = this.chatState(jobId);
    const usage = st?.usage ?? null;
    if (!st?.result) {
      await this.hub().chatCancel(this.config().accountId, jobId).catch(() => {});
      return { status: "failed", text: "", usage, error: timedOut ? "Your Claude Code didn't finish within an hour, so the turn was stopped." : "Your Claude Code stopped without answering." };
    }
    const r = st.result;
    // Steered: the turn ends with what it had said so far, and the waiting message gets the next turn.
    if (!r.ok && r.error === "cancelled" && st.steered) return { status: "completed", text: r.text ?? "", usage };
    if (!r.ok) return { status: r.error === "cancelled" ? "cancelled" : "failed", text: "", usage, error: r.error ?? "Your Claude Code's turn failed" };
    return { status: "completed", text: r.text ?? "", usage };
  }

  /** What the agent is doing, from the runner (through the hub), in order. */
  async chatEvent(jobId: string, event: AgentEvent): Promise<void> {
    const st = this.chatState(jobId);
    if (!st || st.result) return;
    if (event.type === "session.updated") {
      if (event.sessionId) this.kvSet(`agent-session:${st.thread}`, { runnerId: st.runnerId, sessionId: event.sessionId });
      return;
    }
    if (event.type === "usage.updated") {
      this.kvSet(`chat:${jobId}`, { ...st, usage: { tokensIn: event.tokensIn, tokensOut: event.tokensOut, cachedTokens: event.cachedTokens } });
      return;
    }
    if (event.type === "message.updated") {
      if (!event.done || st.seen.includes(event.id)) return;
      this.kvSet(`chat:${jobId}`, { ...st, seen: [...st.seen, event.id].slice(-200) });
    }
    if (event.type !== "message.updated" && event.type !== "item.updated") return;
    const run = this.getRunSync(st.runId);
    if (run.endedAt) return;
    await this.loadAccountContext();
    try {
      (await this.harnessFor(run)).agentEvent(st.runId, event);
    } finally {
      await this.flush();
    }
  }

  /** The agent's turn is over: keep its result for the plan's end step and wake the plan. */
  async chatResult(jobId: string, result: JobResult): Promise<void> {
    const st = this.chatState(jobId);
    if (!st || st.result) return;
    const usage = result.usage ? { tokensIn: result.usage.tokensIn, tokensOut: result.usage.tokensOut, cachedTokens: result.usage.cachedTokens } : st.usage;
    this.kvSet(`chat:${jobId}`, { ...st, usage, result: { ok: result.ok, text: result.text ?? "", error: result.error } });
    if (result.sessionId) this.kvSet(`agent-session:${st.thread}`, { runnerId: st.runnerId, sessionId: result.sessionId });
    const name = turnEventName(jobId);
    const ev: PlanEvent = { done: true };
    const waiter = this.waiters.get(name);
    if (waiter) waiter(ev);
    else await makeEngine(this.env).signal(st.runId, name, ev).catch((err) => console.error("turn signal failed", err));
  }

  /** The run a token names, if it's this bot's live delegated run and the job is still its own. */
  private chatRun(c: RunClaims): RunRecord | null {
    const cfg = this.config();
    if (c.botId !== cfg.id || c.accountId !== cfg.accountId) return null;
    if (this.kvGet<string | null>(`chat-run:${c.runId}`, null) !== c.jobId || this.chatState(c.jobId)?.result) return null;
    try {
      const run = this.getRunSync(c.runId);
      return run.endedAt ? null : run;
    } catch {
      return null;
    }
  }

  /** shipwith's tools, for the agent's MCP client. Null once the turn is over. */
  async mcpTools(c: RunClaims) {
    return this.chatRun(c) ? agentToolSchemas() : null;
  }

  /** One of shipwith's tools, called by the agent: reviewed under the bot's mode, then run. */
  async mcpCall(c: RunClaims, name: string, args: Record<string, unknown>): Promise<{ ok: boolean; output: string }> {
    const run = this.chatRun(c);
    if (!run) return { ok: false, output: "This turn is already over." };
    if (!AGENT_TOOL_NAMES.includes(name)) return { ok: false, output: `Unknown tool "${name}".` };
    await this.loadAccountContext();
    try {
      const r = await (await this.harnessFor(run)).agentToolCall(run.id, { id: newId("call"), name, args }, false, (aid, ms) => this.waitApproval(aid, ms));
      return { ok: r.ok, output: r.output };
    } finally {
      await this.flush();
    }
  }

  /** The agent's permission prompt for its own tool (Claude Code's --permission-prompt-tool). */
  async mcpApprove(c: RunClaims, req: { tool: string; input: Record<string, unknown>; toolUseId: string | null }): Promise<{ behavior: "allow"; updatedInput: Record<string, unknown> } | { behavior: "deny"; message: string }> {
    const run = this.chatRun(c);
    if (!run || !req.tool) return { behavior: "deny", message: "This turn is already over." };
    await this.loadAccountContext();
    try {
      const id = req.toolUseId && /^[\w-]{1,128}$/.test(req.toolUseId) ? req.toolUseId : newId("call");
      const r = await (await this.harnessFor(run)).agentToolCall(run.id, { id, name: req.tool, args: req.input }, true, (aid, ms) => this.waitApproval(aid, ms));
      return r.ok ? { behavior: "allow", updatedInput: req.input } : { behavior: "deny", message: r.output };
    } finally {
      await this.flush();
    }
  }

  /** Waits (live, not durably: the agent's call is held open) for a decision on an approval. */
  private waitApproval(approvalId: string, timeoutMs: number): Promise<ToolDecision> {
    const name = approvalEventName(approvalId);
    return new Promise((resolve) => {
      const t = setTimeout(() => {
        this.waiters.delete(name);
        resolve("expired");
      }, timeoutMs);
      this.waiters.set(name, (v) => {
        clearTimeout(t);
        this.waiters.delete(name);
        resolve("decision" in v ? v.decision : "expired");
      });
    });
  }

  /** Called when the account's connections change, so the next turn sees them immediately. */
  async refreshAccountContext(): Promise<void> {
    this.accountCache = null;
    this.llmCache = null;
    this.selectionCache = null;
  }

  private async loadAccountContext(): Promise<void> {
    if (this.accountCache && Date.now() - this.accountCache.at < 30_000) return;
    const cfg = this.config();
    const [skills, team, connectors, project, rows, runners, background] = await Promise.all([
      this.env.DB.prepare(`SELECT name, description FROM skills WHERE account_id = ? ORDER BY name`).bind(cfg.accountId).all<{ name: string; description: string }>(),
      this.env.DB.prepare(`SELECT handle, name, role FROM bots WHERE account_id = ? AND id != ? ORDER BY created_at`).bind(cfg.accountId, cfg.id).all<{ handle: string; name: string; role: string }>(),
      this.env.DB.prepare(`SELECT kind, public FROM connectors WHERE account_id = ? AND kind IN ('google', 'telegram', 'slack', 'supabase') ORDER BY kind`).bind(cfg.accountId).all<{ kind: string; public: string }>(),
      this.env.DB.prepare(`SELECT p.name, p.description, p.supabase_ref FROM projects p JOIN bots b ON b.project_id = p.id WHERE b.id = ? AND p.archived_at IS NULL`)
        .bind(cfg.id)
        .first<{ name: string; description: string; supabase_ref: string | null }>(),
      listConnections(this.env, cfg.accountId).catch(() => []),
      this.hub()
        .runners(cfg.accountId)
        .catch(() => [] as RunnerInfo[]),
      this.onPlan() ? this.apiProvider().then((p) => (p ? { provider: p, model: this.models(p).main } : null)).catch(() => null) : Promise.resolve(null),
    ]);
    const own = skills.results ?? [];
    this.accountCache = {
      // The built-in setup skill is in every index, unless the account saved its own by that name.
      skills: own.some((s) => s.name === SETUP_SKILL.name) ? own : [...own, { name: SETUP_SKILL.name, description: SETUP_SKILL.description }],
      team: team.results ?? [],
      connections: describeConnections(this.env, connectors.results ?? []),
      project: project
        ? {
            name: project.name,
            // The linked database rides along with the description so the prompt names it.
            description: [project.description, project.supabase_ref ? `Its database is the Supabase project with ref ${project.supabase_ref}; supabase_* tools use it by default.` : ""].filter(Boolean).join("\n"),
          }
        : null,
      setup: setupFacts({ bot: cfg, model: this.selfModel(), background, chatRunnerId: null }, rows, runners),
      at: Date.now(),
    };
  }

  /** The model this bot's chat turns ask for (null: its connection's or Claude Code's default). */
  private selfModel(): string | null {
    const sel = this.apiSelection();
    if (sel) return sel.model;
    if (this.onPlan()) return this.config().model || null;
    return this.models().main || null;
  }

  private store(): HarnessStore {
    const self = this;
    return {
      bot: () => self.config(),
      getRun: (runId) => self.getRunSync(runId),
      moveRun: (runId, to, error) => self.moveRun(runId, to, error),
      amendRun: (runId, change) => self.amendRun(runId, change),
      history(thread) {
        const c = self.sql.exec<{ cutoff_seq: number }>(`SELECT cutoff_seq FROM compaction WHERE thread = ?`, thread).toArray()[0];
        return self.sql
          .exec<TranscriptRow>(`SELECT * FROM transcript WHERE thread = ? AND seq > ? ORDER BY seq`, thread, c?.cutoff_seq ?? 0)
          .toArray()
          .map((r) => self.rowToEntry(r));
      },
      compaction(thread) {
        const c = self.sql.exec<{ summary: string; cutoff_id: string }>(`SELECT summary, cutoff_id FROM compaction WHERE thread = ?`, thread).toArray()[0];
        return c ? { summary: c.summary, cutoffId: c.cutoff_id } : null;
      },
      setCompaction(thread, summary, cutoffId) {
        const seq = self.sql.exec<{ seq: number }>(`SELECT seq FROM transcript WHERE id = ?`, cutoffId).one().seq;
        self.sql.exec(
          `INSERT INTO compaction (thread, summary, cutoff_seq, cutoff_id) VALUES (?, ?, ?, ?)
           ON CONFLICT(thread) DO UPDATE SET summary = excluded.summary, cutoff_seq = excluded.cutoff_seq, cutoff_id = excluded.cutoff_id`,
          thread,
          summary,
          seq,
          cutoffId,
        );
      },
      append: (e) => self.appendEntry(e),
      findToolCall(runId, callId) {
        const rows = self.sql
          .exec<TranscriptRow>(`SELECT * FROM transcript WHERE run_id = ? AND tool_calls IS NOT NULL AND tool_calls LIKE ?`, runId, `%${callId}%`)
          .toArray();
        for (const r of rows) {
          const calls = JSON.parse(r.tool_calls!) as ToolCall[];
          const call = calls.find((c) => c.id === callId);
          if (call) return { call, entry: self.rowToEntry(r) };
        }
        return null;
      },
      coreMemory: () => self.memoriesSync("core"),
      skillsIndex: () => self.accountCache?.skills ?? [],
      team: () => self.accountCache?.team ?? [],
      connections: () => self.accountCache?.connections ?? [],
      project: () => self.accountCache?.project ?? null,
      setup: () => (self.accountCache ? setupPromptLines(self.accountCache.setup) : []),
      runEvents: (runId) =>
        self.sql
          .exec<InboxRow>(`SELECT * FROM inbox WHERE run_id = ? ORDER BY received_at`, runId)
          .toArray()
          .map((r) => self.rowToEvent(r)),
      takeNewEvents(runId, thread) {
        const rows = self.sql.exec<InboxRow>(`SELECT * FROM inbox WHERE status = 'pending' AND thread = ? ORDER BY received_at`, thread).toArray();
        for (const r of rows) self.sql.exec(`UPDATE inbox SET status = 'running', run_id = ? WHERE id = ?`, runId, r.id);
        if (rows.length) self.emitNow({ type: "inbox.updated", botId: self.config().id });
        return rows.map((r) => ({ ...self.rowToEvent(r), runId, status: "running" as const }));
      },
      markEvents(runId, status) {
        self.sql.exec(`UPDATE inbox SET status = ? WHERE run_id = ?`, status, runId);
      },
      createApproval(a) {
        self.sql.exec(`INSERT INTO approvals (id, run_id, status, data, expires_at) VALUES (?, ?, ?, ?, ?)`, a.id, a.runId, a.status, JSON.stringify(a), a.expiresAt);
        self.enqueue({ kind: "approval.connectors", approvalId: a.id });
        self.notify({ kind: "approval", title: `${self.config().name} needs your approval`, body: approvalLine(a), data: { approvalId: a.id, runId: a.runId, tool: a.tool } });
        self.emitNow({ type: "bot.updated", bot: { id: a.botId, status: "waiting", attention: self.pendingApprovalCount() } });
      },
      getApproval: (aid) => self.getApprovalSync(aid),
      updateApproval(a) {
        self.sql.exec(`UPDATE approvals SET status = ?, data = ? WHERE id = ?`, a.status, JSON.stringify(a), a.id);
        if (a.status !== "pending") self.enqueue({ kind: "notifications.read", where: { approvalId: a.id } });
      },
      hasPendingApproval: (runId) => self.hasPendingApproval(runId),
      emit: (e) => self.emitNow(e),
      deliverReply: (run, text, target) => deliverReply(self.env, self.config(), text, target ?? null, run.thread),
      putSpan(span) {
        const fresh = span.parentId === null && !self.sql.exec(`SELECT 1 FROM spans WHERE id = ?`, span.id).toArray().length;
        self.sql.exec(`INSERT OR REPLACE INTO spans (id, run_id, data, started_at) VALUES (?, ?, ?, ?)`, span.id, span.runId, JSON.stringify(span), span.startedAt);
        // A new run: keep traces for the latest 200 runs only.
        if (fresh) self.sql.exec(`DELETE FROM spans WHERE run_id IN (SELECT id FROM runs ORDER BY started_at DESC LIMIT -1 OFFSET 200)`);
      },
      clearSpans(runId, prefix) {
        self.sql.exec(`DELETE FROM spans WHERE run_id = ? AND substr(id, 1, ?) = ?`, runId, prefix.length, prefix);
      },
    };
  }

  private runtime(run: RunRecord): ToolRuntime {
    const self = this;
    const cfg = this.config();
    const computer = this.env.COMPUTER.get(this.env.COMPUTER.idFromName(cfg.accountId));
    return {
      botId: cfg.id,
      botHandle: cfg.handle,
      computer: {
        exec: (c, o) => computer.exec(c, o),
        readFile: (p) => computer.readFile(p),
        writeFile: (p, c) => computer.writeFile(p, c),
        listFiles: (p) => computer.listFiles(p),
        status: () => computer.status(),
        notices: () => computer.noticesFor(cfg.id),
      },
      async sendToUser(text, urgency) {
        const fresh = self.getRunSync(run.id);
        // Nobody is watching a background run: put its message in the notification center too.
        if (isUnattended(fresh.primaryKind)) {
          self.notify({ kind: "message", category: urgency === "urgent" ? "needs_you" : fresh.primaryKind === "routine" ? "scheduled" : "updates", title: `${cfg.name} sent you a message`, body: text, data: { runId: run.id, urgency } });
        }
        return deliverProactive(self.env, cfg, text, urgency, { thread: fresh.thread, replyTo: fresh.replyTo ?? null, humanInitiated: fresh.primaryKind === "user_message" });
      },
      // Asked in the chat with you, where the card is. A board task or a group has nobody to answer it.
      ...(run.thread === "dm" && run.primaryKind !== "task"
        ? {
            async askUser(ask: AskData) {
              const fresh = self.getRunSync(run.id);
              const text = askText(ask);
              if (isUnattended(fresh.primaryKind)) {
                self.notify({ kind: "message", category: "needs_you", title: `${cfg.name} has a question`, body: ask.question, data: { runId: run.id, urgency: "normal" } });
              }
              return deliverProactive(self.env, cfg, text, "normal", { thread: fresh.thread, replyTo: fresh.replyTo ?? null, humanInitiated: fresh.primaryKind === "user_message" });
            },
          }
        : {}),
      async memorySearch(query, limit) {
        const local = self.memoriesSync();
        const shared = await self.env.DB.prepare(`SELECT id, content, tags, bot_id, created_at FROM shared_memory WHERE account_id = ? ORDER BY created_at DESC LIMIT 500`)
          .bind(cfg.accountId)
          .all<{ id: string; content: string; tags: string; bot_id: string | null; created_at: number }>();
        const sharedItems: MemoryItem[] = (shared.results ?? []).map((r) => ({ id: r.id, scope: "shared", content: r.content, tags: JSON.parse(r.tags), botId: r.bot_id, createdAt: r.created_at }));
        return rankMemories([...local, ...sharedItems], query, limit);
      },
      memoryWrite: (scope, content, tags) => self.addMemory(scope, content, tags),
      google: googleAvailable(self.env) ? (tool, args) => googleTool(self.env, cfg.accountId, tool, args) : undefined,
      showWidget: (widget, props) => self.resolveWidget(run.thread, widget, props, run.id),
      async createTask(i) {
        const me = await self.env.DB.prepare(`SELECT project_id FROM bots WHERE id = ?`).bind(cfg.id).first<{ project_id: string | null }>();
        const project = i.project ? await findProject(self.env, cfg.accountId, i.project) : me?.project_id ? await getProject(self.env, cfg.accountId, me.project_id) : null;
        if (!project) {
          const all = await listProjects(self.env, cfg.accountId);
          if (!all.length) return "There are no projects yet. Ask the user to create one first (sidebar → New project).";
          return `${i.project ? `No project called "${i.project}".` : "You aren't in a project, so pass one."} Projects: ${all.map((p) => p.name).join(", ")}.`;
        }
        let botId: string | undefined;
        if (i.agent) {
          const a = await self.env.DB.prepare(`SELECT id FROM bots WHERE account_id = ? AND handle = ? AND project_id = ?`).bind(cfg.accountId, i.agent, project.id).first<{ id: string }>();
          if (!a) return `There's no agent @${i.agent} in ${project.name}.`;
          botId = a.id;
        }
        const t = await self.hub().createTask({ accountId: cfg.accountId, projectId: project.id, title: i.title, body: i.body, createdBy: `@${cfg.handle}`, botId });
        const where = botId ? `queued it on @${i.agent}` : project.auto_assign ? "Auto mode will hand it to the first free agent" : "it's waiting in Unassigned";
        return `Added "${t.title}" to the ${project.name} board; ${where}. Task id ${t.id}.`;
      },
      async supabase(tool, args, ctx) {
        const found = await resolveSupabase(self.env, cfg.accountId, cfg.id, args.project ? String(args.project) : undefined);
        if ("error" in found) return { ok: false, output: found.error };
        const q = queryFor(self.env, found.token, found.project.ref);
        try {
          if (tool === "supabase_schema") return await supabaseSchema(q, found.project, Array.isArray(args.tables) ? args.tables.map(String) : undefined);
          if (tool === "supabase_query") return await supabaseQuery(q, found.project, String(args.sql ?? ""));
          if (tool === "supabase_dry_run") return await supabaseDryRun(q, found.project, String(args.sql ?? ""));
          const key = `mig:${ctx.callId}`;
          return await applyMigration(
            { q, ctx, load: () => self.kvGet(key, null), save: (s) => self.kvSet(key, s) },
            found.project,
            String(args.name ?? "migration").replace(/[^\w-]+/g, "_").slice(0, 60),
            String(args.sql ?? ""),
            (args.summaries && typeof args.summaries === "object" ? args.summaries : {}) as Record<string, string>,
          );
        } catch (err) {
          if (err instanceof SupabaseError) return { ok: false, output: `Supabase: ${err.message}` };
          throw err;
        }
      },
      createRoutine: (i) => self.addRoutine(i),
      listRoutines: () => self.routines(),
      deleteRoutine: (rid) => self.deleteRoutine(rid),
      async saveSkill(i) {
        const name = i.name.toLowerCase().replace(/[^a-z0-9-]+/g, "-").slice(0, 60) || "skill";
        const sid = newId("skl");
        await self.env.DB.prepare(
          `INSERT INTO skills (id, account_id, name, description, body, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(account_id, name) DO UPDATE SET description = excluded.description, body = excluded.body`,
        )
          .bind(sid, cfg.accountId, name, i.description, i.body, cfg.handle, Date.now())
          .run();
        self.accountCache = null;
        return { id: sid, name, description: i.description, body: i.body, createdBy: cfg.handle, createdAt: Date.now() };
      },
      async loadSkill(name) {
        const r = await self.env.DB.prepare(`SELECT * FROM skills WHERE account_id = ? AND name = ?`).bind(cfg.accountId, name).first<any>();
        if (!r) return name === SETUP_SKILL.name ? SETUP_SKILL : null;
        return { id: r.id, name: r.name, description: r.description, body: r.body, createdBy: r.created_by, createdAt: r.created_at };
      },
      async setupStatus() {
        self.accountCache = null;
        await self.loadAccountContext();
        return setupReport(self.accountCache!.setup);
      },
      async suggestSetup(i) {
        const title = setupStepTitle(i.step);
        const machines = self.accountCache?.setup.machines ?? [];
        const machine = i.machine && machines.some((m) => m.name === i.machine) ? i.machine : null;
        return { output: `Showed the user a "${title}" card with a button. They start it; don't run any setup commands yourself.`, data: { kind: "setup", step: i.step, machine, reason: i.reason } };
      },
      async sendToBot(handle, text) {
        const target = await self.env.DB.prepare(`SELECT id FROM bots WHERE account_id = ? AND handle = ?`).bind(cfg.accountId, handle).first<{ id: string }>();
        if (!target) return { ok: false, detail: `No bot @${handle} on this account.` };
        if (target.id === cfg.id) return { ok: false, detail: "You can't message yourself." };
        const fresh = self.getRunSync(run.id);
        const stub = self.env.BOT.get(self.env.BOT.idFromName(target.id));
        const isGroup = fresh.thread !== "dm";
        const r = await stub.wake({
          kind: "bot_message",
          text,
          surface: "system",
          author: cfg.handle,
          thread: isGroup ? fresh.thread : "dm",
          replyTo: isGroup ? { kind: "group", groupId: fresh.thread } : null,
          dedupeKey: `bot:${run.id}:${handle}:${text.length}:${text.slice(0, 40)}`,
        });
        if (r.paused) return { ok: false, detail: `@${handle} is archived, so it's paused. Ask the user to unarchive it.` };
        return { ok: true, detail: r.duplicate ? "Already delivered." : `Delivered to @${handle}${r.queued ? " (queued behind its current work)" : ""}.` };
      },
      fetch: (input, init) => fetch(input, init),
      browser: this.env.BROWSER
        ? (url, actions) => browse(this.env.BROWSER!, url, actions, (jpeg, name) => storeImage(this.env, this.config().accountId, jpeg, { mime: "image/jpeg", name }))
        : undefined,
      preview: this.env.PREVIEW_DOMAIN ? agentPreviewTools(this.env, this.config().accountId) : undefined,
    };
  }

  // ================================================================ approvals

  private getApprovalSync(aid: string): Approval | null {
    const r = this.sql.exec<{ data: string }>(`SELECT data FROM approvals WHERE id = ?`, aid).toArray()[0];
    return r ? (JSON.parse(r.data) as Approval) : null;
  }

  private hasPendingApproval(runId: string): boolean {
    return this.sql.exec(`SELECT 1 FROM approvals WHERE run_id = ? AND status = 'pending' LIMIT 1`, runId).toArray().length > 0;
  }

  private pendingApprovalCount(): number {
    return this.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM approvals WHERE status = 'pending'`).one().n;
  }

  async approvals(status?: string): Promise<Approval[]> {
    const rows = status
      ? this.sql.exec<{ data: string }>(`SELECT data FROM approvals WHERE status = ? ORDER BY rowid DESC LIMIT 100`, status).toArray()
      : this.sql.exec<{ data: string }>(`SELECT data FROM approvals ORDER BY rowid DESC LIMIT 100`).toArray();
    const now = Date.now();
    return rows.map((r) => JSON.parse(r.data) as Approval).map((a) => (a.status === "pending" && a.expiresAt < now ? { ...a, status: "expired" as const } : a));
  }

  async resolveApproval(aid: string, decision: "approve" | "reject"): Promise<Approval> {
    const a = this.getApprovalSync(aid);
    if (!a) throw new Error("approval not found");
    if (a.status !== "pending") return a;
    if (a.expiresAt < Date.now()) {
      a.status = "expired";
    } else {
      a.status = decision === "approve" ? "approved" : "rejected";
    }
    a.resolvedAt = Date.now();
    this.sql.exec(`UPDATE approvals SET status = ?, data = ? WHERE id = ?`, a.status, JSON.stringify(a), a.id);
    this.emitNow({ type: "approval.resolved", botId: a.botId, approval: a });
    this.emitNow({ type: "bot.updated", bot: { id: a.botId, attention: this.pendingApprovalCount() } });
    this.enqueue({ kind: "notifications.read", where: { approvalId: a.id } });
    // Decided, so the run isn't waiting any more: say so now, and let the watchdog see it if the engine is gone.
    if (this.getRunSync(a.runId).status === "waiting_approval" && !this.hasPendingApproval(a.runId)) {
      this.emitNow({ type: "run.status", botId: a.botId, run: this.moveRun(a.runId, "running") });
    }
    if (a.status !== "expired") {
      const ev = { decision: a.status === "approved" ? ("approved" as const) : ("rejected" as const) };
      const waiter = this.waiters.get(approvalEventName(a.id));
      if (waiter) waiter(ev);
      else await makeEngine(this.env).signal(a.runId, approvalEventName(a.id), ev).catch((err) => console.error("signal failed", err));
    }
    await this.flush();
    return a;
  }

  // ================================================================ memory

  private memoriesSync(scope?: MemoryScope): MemoryItem[] {
    const rows = scope
      ? this.sql.exec<any>(`SELECT * FROM memory WHERE scope = ? ORDER BY created_at`, scope).toArray()
      : this.sql.exec<any>(`SELECT * FROM memory ORDER BY created_at`).toArray();
    return rows.map((r) => ({ id: r.id, scope: r.scope, content: r.content, tags: JSON.parse(r.tags), botId: this.config().id, createdAt: r.created_at }));
  }

  async memories(): Promise<MemoryItem[]> {
    return this.memoriesSync();
  }

  async addMemory(scope: MemoryScope, content: string, tags: string[] = []): Promise<MemoryItem> {
    const cfg = this.config();
    const item: MemoryItem = { id: newId("mem"), scope, content, tags, botId: cfg.id, createdAt: Date.now() };
    if (scope === "shared") {
      await this.env.DB.prepare(`INSERT INTO shared_memory (id, account_id, content, tags, bot_id, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
        .bind(item.id, cfg.accountId, content, JSON.stringify(tags), cfg.id, item.createdAt)
        .run();
    } else {
      this.sql.exec(`INSERT INTO memory (id, scope, content, tags, created_at) VALUES (?, ?, ?, ?, ?)`, item.id, scope, content, JSON.stringify(tags), item.createdAt);
    }
    // Memory writes are always visible (a lesson from the reference design's critics).
    this.emitNow({ type: "memory.written", botId: cfg.id, item });
    return item;
  }

  /** Rewords a memory in place: it keeps its id, its place and its tags. */
  async updateMemory(mid: string, content: string): Promise<MemoryItem | null> {
    this.sql.exec(`UPDATE memory SET content = ? WHERE id = ?`, content, mid);
    return this.memoriesSync().find((m) => m.id === mid) ?? null;
  }

  async deleteMemory(mid: string): Promise<boolean> {
    const n = this.sql.exec(`DELETE FROM memory WHERE id = ?`, mid).rowsWritten;
    return n > 0;
  }

  // ================================================================ routines

  async routines(): Promise<Routine[]> {
    return this.sql
      .exec<{ data: string }>(`SELECT data FROM routines ORDER BY rowid`)
      .toArray()
      .map((r) => JSON.parse(r.data) as Routine);
  }

  async addRoutine(i: { name: string; cron: string; prompt: string; tz?: string; enabled?: boolean }): Promise<Routine> {
    const cfg = this.config();
    const tz = i.tz || cfg.timezone || "UTC";
    const r: Routine = {
      id: newId("rtn"),
      botId: cfg.id,
      name: i.name,
      cron: i.cron,
      tz,
      prompt: i.prompt,
      enabled: i.enabled ?? true,
      nextRunAt: nextCronRun(i.cron, Date.now(), tz),
      createdAt: Date.now(),
    };
    this.saveRoutine(r);
    this.scheduleAlarm();
    return r;
  }

  async updateRoutine(rid: string, patch: Partial<Pick<Routine, "name" | "cron" | "prompt" | "tz" | "enabled">>): Promise<Routine | null> {
    const cur = (await this.routines()).find((r) => r.id === rid);
    if (!cur) return null;
    const next: Routine = { ...cur, ...patch };
    next.nextRunAt = next.enabled ? nextCronRun(next.cron, Date.now(), next.tz) : null;
    this.saveRoutine(next);
    this.scheduleAlarm();
    return next;
  }

  async deleteRoutine(rid: string): Promise<boolean> {
    const n = this.sql.exec(`DELETE FROM routines WHERE id = ?`, rid).rowsWritten;
    this.scheduleAlarm();
    return n > 0;
  }

  async runRoutineNow(rid: string) {
    const r = (await this.routines()).find((x) => x.id === rid);
    if (!r) throw new Error("routine not found");
    if (this.archived) throw new Error("This agent is archived, so its routines are paused. Unarchive it to run them.");
    return this.fireRoutine(r, Date.now(), true);
  }

  private routine(rid: string): Routine | null {
    const r = this.sql.exec<{ data: string }>(`SELECT data FROM routines WHERE id = ?`, rid).toArray()[0];
    return r ? (JSON.parse(r.data) as Routine) : null;
  }

  private saveRoutine(r: Routine): void {
    this.sql.exec(
      `INSERT INTO routines (id, data, enabled, next_run_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET data = excluded.data, enabled = excluded.enabled, next_run_at = excluded.next_run_at`,
      r.id,
      JSON.stringify(r),
      r.enabled ? 1 : 0,
      r.nextRunAt,
    );
  }

  private async fireRoutine(r: Routine, at: number, manual = false) {
    const res = await this.wake({
      kind: "routine",
      text: r.prompt ? `Routine "${r.name}" fired.\n\n${r.prompt}` : "",
      surface: "system",
      author: `routine:${r.name}`,
      dedupeKey: manual ? `routine:${r.id}:manual:${at}` : `routine:${r.id}:${at}`,
      meta: { routineId: r.id },
    });
    // It may have been edited or deleted meanwhile: change only its run times, and only if it's still there.
    const cur = this.routine(r.id);
    if (!cur) return res;
    // Paused (archived): it didn't run, but it still moves on to its next time.
    if (!res.paused) cur.lastRunAt = at;
    if (!manual && cur.nextRunAt === at) cur.nextRunAt = nextCronRun(cur.cron, at, cur.tz);
    this.saveRoutine(cur);
    return res;
  }

  // ================================================================ alarms

  private scheduleAlarm(at?: number): void {
    const candidates: number[] = [];
    if (at) candidates.push(at);
    const next = this.sql.exec<{ t: number | null }>(`SELECT MIN(next_run_at) AS t FROM routines WHERE enabled = 1`).one().t;
    if (next) candidates.push(next);
    const cfg = this.kvGet<BotConfig | null>("config", null);
    if (cfg?.heartbeatMinutes) {
      const last = this.kvGet("last_heartbeat", Date.now());
      candidates.push(last + cfg.heartbeatMinutes * 60_000);
    }
    if (this.activeRun()) candidates.push(Date.now() + 5 * 60_000); // watchdog
    const outboxNext = this.sql.exec<{ t: number | null }>(`SELECT MIN(next_at) AS t FROM outbox`).one().t;
    if (outboxNext) candidates.push(outboxNext);
    const pendingCount = this.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM inbox WHERE status = 'pending'`).one().n;
    if (pendingCount > 0 && !this.activeRun()) candidates.push(Date.now() + 100);
    if (candidates.length === 0) return;
    this.ctx.storage.setAlarm(Math.max(Date.now() + 10, Math.min(...candidates)));
  }

  async alarm(): Promise<void> {
    if (await deferAlarm(this.env, this.ctx.storage)) return;
    const now = Date.now();
    await this.drainOutbox();
    // 1. Routines that are due.
    const due = this.sql
      .exec<{ data: string }>(`SELECT data FROM routines WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?`, now)
      .toArray()
      .map((r) => JSON.parse(r.data) as Routine);
    for (const { id, nextRunAt } of due) {
      // Deleted, turned off or rescheduled while an earlier one was starting.
      const r = this.routine(id);
      if (r?.enabled && r.nextRunAt === nextRunAt) await this.fireRoutine(r, nextRunAt!).catch((e) => console.error("routine", e));
    }

    // 2. Heartbeat (opt-in; gated by the cheap model before any full turn).
    const cfg = this.kvGet<BotConfig | null>("config", null);
    if (cfg?.heartbeatMinutes) {
      const last = this.kvGet("last_heartbeat", 0);
      if (now - last >= cfg.heartbeatMinutes * 60_000) {
        this.kvSet("last_heartbeat", now);
        await this.wake({ kind: "heartbeat", text: "", surface: "system", dedupeKey: `hb:${Math.floor(now / 60_000)}` }).catch(() => {});
      }
    }

    // 3. Watchdog: a run whose engine died must not block the bot forever. A run waiting for an
    //    approval is only checked once that approval expired (the engine should have moved on).
    const active = this.activeRun();
    if (active) {
      const updated = this.sql.exec<{ updated_at: number }>(`SELECT updated_at FROM runs WHERE id = ?`, active.id).one().updated_at;
      const waitingSince =
        active.status === "waiting_approval"
          ? this.sql.exec<{ e: number | null }>(`SELECT MAX(expires_at) AS e FROM approvals WHERE run_id = ? AND status = 'pending'`, active.id).one().e
          : null;
      const stale = now - (waitingSince ?? updated) > 15 * 60_000;
      if (stale) {
        const st = await makeEngine(this.env).status(active.id).catch(() => "unknown");
        // "unknown" (the engine API didn't answer) is only believed after three checks in a row.
        const unknowns = st === "unknown" ? this.kvGet(`watchdog_unknown:${active.id}`, 0) + 1 : 0;
        this.kvSet(`watchdog_unknown:${active.id}`, unknowns);
        if (st === "errored" || st === "terminated" || st === "complete" || unknowns >= 3) {
          await this.step(active.id, "finish-watchdog", { kind: "finish", status: "failed", error: `run engine stopped (${st})` });
        }
      }
    }

    this.pruneOld(now);

    // 4. Start the next batch.
    await this.kick().catch((e) => console.error("kick", e));
    this.scheduleAlarm();
    await this.flush();
  }

  // ================================================================ Delegate board

  /** Whether this agent still owes a report on a board task: queued, running, or a report waiting to go out. */
  async taskActive(taskId: string): Promise<boolean> {
    const rows = this.sql.exec<{ meta: string | null; status: string; run_id: string | null }>(`SELECT meta, status, run_id FROM inbox WHERE kind = 'task'`).toArray();
    for (const r of rows) {
      if (safeJsonParse<{ taskId?: string }>(r.meta ?? "{}", {}).taskId !== taskId) continue;
      if (r.status === "pending" || r.status === "running") return true;
      if (r.run_id && this.sql.exec(`SELECT 1 FROM outbox WHERE kind = 'tasks.report' AND payload LIKE ?`, `%${r.run_id}%`).toArray().length) return true;
    }
    return false;
  }

  /**
   * A board task was deleted. Not started: it leaves the queue. Started its own run: that stops.
   * Read by a run that was already going for something else (your chat): that run carries on.
   */
  async cancelTask(taskId: string): Promise<void> {
    const ev = this.sql
      .exec<InboxRow>(`SELECT * FROM inbox WHERE kind = 'task' AND status IN ('pending', 'running')`)
      .toArray()
      .find((r) => safeJsonParse<{ taskId?: string }>(r.meta ?? "{}", {}).taskId === taskId);
    if (!ev) return;
    if (ev.status === "pending") {
      this.sql.exec(`UPDATE inbox SET status = 'skipped' WHERE id = ?`, ev.id);
      this.emitNow({ type: "inbox.updated", botId: this.config().id });
      return;
    }
    const run = ev.run_id ? this.getRunSync(ev.run_id) : null;
    if (run?.primaryKind === "task" && run.wakeIds.includes(ev.id)) await this.cancelRun(run.id);
  }

  /** Once a day: keep run memo steps for the latest 200 runs and drop consumed wake events older than 30 days. */
  private pruneOld(now: number): void {
    if (now - this.kvGet("last_prune", 0) < 86_400_000) return;
    this.kvSet("last_prune", now);
    this.sql.exec(`DELETE FROM run_steps WHERE run_id NOT IN (SELECT id FROM runs ORDER BY started_at DESC LIMIT 200)`);
    this.sql.exec(`DELETE FROM inbox WHERE status IN ('consumed', 'skipped') AND received_at < ?`, now - 30 * 86_400_000);
  }

  /** Tell the hub how the board tasks this run handled ended, so the agent can start its next one. */
  private async reportTasks(run: RunRecord): Promise<void> {
    const tasks = this.sql.exec<InboxRow>(`SELECT * FROM inbox WHERE run_id = ? AND kind = 'task'`, run.id).toArray();
    if (!tasks.length) return;
    const status = run.status === "completed" ? "done" : run.status === "cancelled" ? "cancelled" : "failed";
    const last = this.sql
      .exec<TranscriptRow>(`SELECT * FROM transcript WHERE run_id = ? AND kind = 'assistant' AND visible = 1 AND text != '' ORDER BY seq DESC LIMIT 1`, run.id)
      .toArray()[0];
    const summary = status === "failed" ? (run.error ?? "The run failed.") : (last?.text ?? null);
    for (const t of tasks) {
      const taskId = safeJsonParse<{ taskId?: string }>(t.meta ?? "{}", {}).taskId;
      if (taskId) await this.hub().taskFinished(this.config().accountId, taskId, { status, cost: run.usage.cost / tasks.length, runId: run.id, summary });
    }
  }

  /** Measured $/min of run time over the last 20 finished runs; null until there's enough history. */
  private costPerMin(): number | null {
    const runs = this.sql
      .exec<{ data: string }>(`SELECT data FROM runs WHERE status IN ('completed','failed') ORDER BY started_at DESC LIMIT 20`)
      .toArray()
      .map((r) => JSON.parse(r.data) as RunRecord)
      .filter((r) => r.endedAt && r.usage.cost > 0);
    const minutes = runs.reduce((m, r) => m + (r.endedAt! - r.startedAt) / 60_000, 0);
    const cost = runs.reduce((c, r) => c + r.usage.cost, 0);
    // A few seconds of history makes a wild rate; wait for at least three runs and two minutes.
    return runs.length >= 3 && minutes >= 2 ? Math.round((cost / minutes) * 1000) / 1000 : null;
  }

  // ================================================================ realtime

  private hub() {
    return this.env.HUB.get(this.env.HUB.idFromName(this.config().accountId));
  }

  private emitNow(event: ServerEvent): void {
    this.track(this.hub().publish(event));
  }

  private track(p: Promise<unknown>): void {
    this.pending.push(p.catch((e) => console.error("background task failed", e)));
  }

  private async flush(): Promise<void> {
    const list = this.pending;
    this.pending = [];
    await Promise.all(list);
  }
}

/** One line for an approval notice: what the agent wants to do. */
function approvalLine(a: Approval): string {
  const args = a.args as Record<string, unknown>;
  const target = [args.to, args.url, args.path, args.name, args.title, args.command].find((v) => typeof v === "string" && v.trim()) as string | undefined;
  const tool = a.tool.replace(/_/g, " ");
  return `${tool}${target ? `: ${target.slice(0, 120)}` : ""}${a.reason ? ` — ${a.reason}` : ""}`;
}
