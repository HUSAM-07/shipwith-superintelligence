// SpecTask: one Durable Object per pipeline-v2 task (02 §2). Every command (a person's click, a
// job's result from AccountHub, a GitHub webhook, the alarm) is decided by the pure decide() and
// committed in one SQLite transaction with its receipt, its events, the new projection and the
// effects it asked for. The alarm is the effect worker: per-task FIFO, leases, at most five tries.
// A duplicate command id returns the first receipt; nothing runs twice.
//
// After a crash, a replay-safe effect whose lease ran out just runs again (it looks before it
// acts); a process-bound one (a job sent to a runner) is retired and re-sent as a new attempt with
// the same turn id, and the turn's commit trailer lets the runner answer with work it already did.
import { DurableObject } from "cloudflare:workers";
import { decide, evolve, isEphemeral, isProcessBound, isTerminal, nextWatchTick, RUNNER_LIMITS, type AgentEvent, type Command, type CommandBody, type DomainEvent, type Effect, type JobResult, type TaskState } from "@shipwith/core";
import type { Env } from "../env";
import { deferAlarm } from "../pause";
import { runEffect } from "../pipeline/effects";

export interface Receipt {
  commandId: string;
  status: "applied" | "refused" | "duplicate";
  /** The last event this command wrote (or the log's head for a refusal). */
  seq: number;
  error?: string;
}

export interface TaskSnapshot {
  task: TaskState | null;
  seq: number;
  // `any`: event data is JSON, and DO RPC types refuse `unknown`.
  events: { seq: number; type: string; data: Record<string, any>; at: number }[];
  /** True when `after` was too far behind: this is a fresh snapshot, not a continuation. */
  reset: boolean;
  activity: { seq: number; turnId: string; event: AgentEvent; at: number }[];
  outbox: { id: string; type: string; status: string; attempts: number; lastError: string | null }[];
}

type EffectRow = { id: string; pos: number; command_id: string; type: string; data: string; status: string; attempts: number; available_at: number; lease_until: number | null; last_error: string | null };

/** How long a claimed effect may run before it's considered crashed. */
export const EFFECT_LEASE_MS = 60_000;
export const MAX_EFFECT_ATTEMPTS = 5;
/** Reconnecting clients get at most this many events; further behind, a fresh snapshot. */
export const REPLAY_LIMIT = 128;
const ACTIVITY_PER_TASK = 4000;
const backoff = (attempts: number) => Math.min(60_000, 2_000 * 2 ** Math.max(0, attempts - 1));

export class SpecTask extends DurableObject<Env> {
  private sql: SqlStorage;
  /** The pass running now, if any (RPCs and the alarm interleave at awaits). */
  private draining: Promise<void> | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS events   (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE, command_id TEXT, type TEXT NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS receipts (command_id TEXT PRIMARY KEY, type TEXT, at INTEGER, result_seq INTEGER, status TEXT, error TEXT);
      CREATE TABLE IF NOT EXISTS effects  (id TEXT PRIMARY KEY, pos INTEGER NOT NULL, command_id TEXT, type TEXT NOT NULL, data TEXT NOT NULL,
                                           status TEXT CHECK (status IN ('pending','running','succeeded','failed','cancelled')),
                                           attempts INTEGER DEFAULT 0, available_at INTEGER, lease_until INTEGER, last_error TEXT);
      CREATE INDEX IF NOT EXISTS effects_queue ON effects(status, pos);
      CREATE TABLE IF NOT EXISTS task     (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS turns    (id TEXT PRIMARY KEY, job_id TEXT, connection_id TEXT, model TEXT, sha TEXT, data TEXT);
      CREATE TABLE IF NOT EXISTS activity (seq INTEGER PRIMARY KEY AUTOINCREMENT, turn_id TEXT NOT NULL, job_id TEXT NOT NULL, event TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS activity_job ON activity(job_id);
    `);
  }

  // ------------------------------------------------------------ reading

  private state(): TaskState | null {
    const row = this.sql.exec<{ data: string }>(`SELECT data FROM task LIMIT 1`).toArray()[0];
    return row ? (JSON.parse(row.data) as TaskState) : null;
  }

  private head(): number {
    return this.sql.exec<{ s: number | null }>(`SELECT MAX(seq) AS s FROM events`).toArray()[0]?.s ?? 0;
  }

  async snapshot(after?: number): Promise<TaskSnapshot> {
    await this.ensureAlarm();
    const seq = this.head();
    const behind = after === undefined ? Infinity : seq - after;
    const reset = behind > REPLAY_LIMIT;
    const rows = reset
      ? this.sql.exec<{ seq: number; type: string; data: string; at: number }>(`SELECT * FROM (SELECT seq, type, data, at FROM events ORDER BY seq DESC LIMIT 300) ORDER BY seq`).toArray()
      : this.sql.exec<{ seq: number; type: string; data: string; at: number }>(`SELECT seq, type, data, at FROM events WHERE seq > ? ORDER BY seq`, after ?? 0).toArray();
    const activity = this.sql
      .exec<{ seq: number; turn_id: string; event: string; at: number }>(`SELECT * FROM (SELECT seq, turn_id, event, at FROM activity ORDER BY seq DESC LIMIT 600) ORDER BY seq`)
      .toArray()
      .map((r) => ({ seq: r.seq, turnId: r.turn_id, event: JSON.parse(r.event) as AgentEvent, at: r.at }));
    const outbox = this.sql
      .exec<EffectRow>(`SELECT * FROM effects WHERE status IN ('pending','running') OR (status = 'failed' AND last_error IS NOT NULL AND attempts >= ?) ORDER BY pos DESC LIMIT 20`, MAX_EFFECT_ATTEMPTS)
      .toArray()
      .map((r) => ({ id: r.id, type: r.type, status: r.status, attempts: r.attempts, lastError: r.last_error }));
    return { task: this.state(), seq, events: rows.map((r) => ({ seq: r.seq, type: r.type, data: JSON.parse(r.data), at: r.at })), reset, activity, outbox };
  }

  // ------------------------------------------------------------ commands

  /** A command from outside (the API, the hub, webhooks). `id` makes it idempotent; one is made up when absent. */
  async command(body: CommandBody & { id?: string }, at = Date.now()): Promise<Receipt> {
    const { id, ...rest } = body;
    const receipt = this.commit({ ...(rest as CommandBody), id: id ?? `cmd_${crypto.randomUUID()}`, at } as Command);
    await this.afterCommit(receipt);
    return receipt;
  }

  /**
   * Decides and commits one command in a single transaction: receipt, events, projection, outbox.
   * Synchronous on purpose: no await can interleave another command halfway.
   */
  private commit(c: Command): Receipt {
    const seen = this.sql.exec<{ status: string; result_seq: number; error: string | null }>(`SELECT status, result_seq, error FROM receipts WHERE command_id = ?`, c.id).toArray()[0];
    if (seen) return { commandId: c.id, status: "duplicate", seq: seen.result_seq, ...(seen.error ? { error: seen.error } : {}) };
    const before = this.state();
    const decision = decide(before, c);
    return this.ctx.storage.transactionSync(() => {
      if (decision.error) {
        this.sql.exec(`INSERT INTO receipts (command_id, type, at, result_seq, status, error) VALUES (?, ?, ?, ?, 'refused', ?)`, c.id, c.type, c.at, this.head(), decision.error);
        return { commandId: c.id, status: "refused" as const, seq: this.head(), error: decision.error };
      }
      let state = before;
      decision.events.forEach((e: DomainEvent, i: number) => {
        this.sql.exec(`INSERT INTO events (id, command_id, type, at, data) VALUES (?, ?, ?, ?, ?)`, `${c.id}#${i}`, c.id, e.type, c.at, JSON.stringify(e.data));
      });
      // The projection is the events applied in order: the log alone can always rebuild it.
      for (const e of decision.events) state = e.type === "task.created" ? evolve(e.data.task as TaskState, e, c.at) : state ? evolve(state, e, c.at) : null;
      if (state && decision.events.length) this.sql.exec(`INSERT INTO task (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data`, state.id, JSON.stringify(state));
      this.enqueue(c.id, decision.effects, c.at);
      if (state) this.recordTurns(state);
      const seq = this.head();
      this.sql.exec(`INSERT INTO receipts (command_id, type, at, result_seq, status) VALUES (?, ?, ?, ?, 'applied')`, c.id, c.type, c.at, seq);
      return { commandId: c.id, status: "applied" as const, seq };
    });
  }

  private enqueue(commandId: string, effects: Effect[], at: number, pos?: number): void {
    const top = pos ?? (this.sql.exec<{ p: number | null }>(`SELECT MAX(pos) AS p FROM effects`).toArray()[0]?.p ?? 0) + 1;
    effects.forEach((e, i) => {
      const notBefore = e.type === "job.dispatch" && e.job.notBefore ? e.job.notBefore : at;
      this.sql.exec(`INSERT INTO effects (id, pos, command_id, type, data, status, attempts, available_at) VALUES (?, ?, ?, ?, ?, 'pending', 0, ?)`, `fx_${commandId}_${i}`.slice(0, 200), top + i, commandId, e.type, JSON.stringify(e), notBefore);
    });
  }

  /** The turns table: which job ran which turn on which connection (for the hub's lookups and the audit). */
  private recordTurns(s: TaskState): void {
    for (const t of s.turns) {
      this.sql.exec(
        `INSERT INTO turns (id, job_id, connection_id, model, sha, data) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET job_id = excluded.job_id, connection_id = excluded.connection_id, model = excluded.model, sha = excluded.sha, data = excluded.data`,
        t.id,
        t.jobId ?? null,
        t.connectionId ?? null,
        t.model ?? null,
        t.sha ?? null,
        JSON.stringify(t),
      );
    }
  }

  /** After a commit: the D1 mirror, the broadcast and the alarm. Best-effort; the alarm re-arms on any later call. */
  private async afterCommit(r: Receipt): Promise<void> {
    if (r.status !== "applied") return;
    const s = this.state();
    if (!s) return;
    await Promise.allSettled([this.mirror(s), this.publish(s, r.seq)]);
    await this.ensureAlarm();
  }

  /** The tasks row lists and the board read (and the hub routes webhooks by PR number and head). */
  private async mirror(s: TaskState): Promise<void> {
    const status = s.stage === "settled" ? "done" : s.stage === "cancelled" ? "cancelled" : "running";
    const finished = isTerminal(s.stage) ? s.updatedAt : null;
    await this.env.DB.prepare(
      `UPDATE tasks SET stage = ?, spec = ?, pr_number = ?, pr_url = ?, head_sha = ?, deploy_url = ?, stage_error = ?, status = ?, finished_at = COALESCE(finished_at, ?) WHERE id = ? AND pipeline = 'v2'`,
    )
      .bind(s.stage, s.spec, s.pr?.number ?? null, s.pr?.url ?? null, s.pr?.headSha ?? null, s.deployUrl, s.error, status, finished, s.id)
      .run();
  }

  private async publish(s: TaskState, seq: number): Promise<void> {
    const hub = this.env.HUB.get(this.env.HUB.idFromName(s.accountId));
    await hub.publish({ type: "task.updated", projectId: s.projectId, taskId: s.id, seq });
    await hub.publish({ type: "coding.updated", projectId: s.projectId, taskId: s.id });
  }

  // ------------------------------------------------------------ jobs (forwarded by AccountHub)

  /** A turn's job, by turn id and attempt: a stale attempt's traffic finds nothing and is dropped. */
  private liveTurn(turnId: string, attempt: number) {
    const s = this.state();
    const t = s?.turns.find((x) => x.id === turnId);
    return s && t && t.attempt === attempt && (t.status === "queued" || t.status === "running") ? { s, t } : null;
  }

  async jobEvent(ref: { jobId: string; turnId: string; attempt: number }, event: AgentEvent): Promise<void> {
    const live = this.liveTurn(ref.turnId, ref.attempt);
    if (!live) return;
    // Deltas and drafts stream to clients but aren't kept (the final state is); a job's events are capped.
    const keep = !isEphemeral(event) && (this.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM activity WHERE job_id = ?`, ref.jobId).toArray()[0]?.n ?? 0) < RUNNER_LIMITS.eventsPerJob;
    if (keep) {
      this.sql.exec(`INSERT INTO activity (turn_id, job_id, event, at) VALUES (?, ?, ?, ?)`, ref.turnId, ref.jobId, JSON.stringify(event), Date.now());
      this.sql.exec(`DELETE FROM activity WHERE seq <= (SELECT MAX(seq) FROM activity) - ?`, ACTIVITY_PER_TASK);
    }
    const hub = this.env.HUB.get(this.env.HUB.idFromName(live.s.accountId));
    await hub.publish({ type: "task.activity", taskId: live.s.id, turnId: ref.turnId, event });
  }

  async jobResult(ref: { jobId: string; turnId: string; attempt: number }, result: JobResult): Promise<Receipt | null> {
    if (!this.liveTurn(ref.turnId, ref.attempt)) return null;
    const checks = result.checks?.map((c) => ({ ...c, tail: c.tail.slice(-8000) }));
    return this.command({
      id: `job:${ref.turnId}:${ref.attempt}:result`,
      type: "turn.finished",
      turnId: ref.turnId,
      outcome: {
        ok: result.ok,
        ...(result.text !== undefined ? { text: result.text.slice(0, 200_000) } : {}),
        ...(result.sha ? { sha: result.sha } : {}),
        ...(result.changedFiles !== undefined ? { changedFiles: result.changedFiles } : {}),
        ...(result.error ? { error: result.error.slice(0, 4000) } : {}),
        ...(result.failure ? { failure: result.failure } : {}),
        ...(checks ? { checks } : {}),
        ...(result.usage?.costUsd ? { costUsd: result.usage.costUsd } : {}),
        ...(result.diffStat ? { diffStat: result.diffStat.slice(0, 8000) } : {}),
      },
    });
  }

  // ------------------------------------------------------------ the effect worker

  /** Arms the alarm for the next due effect or timer (never later than one already set). */
  private async ensureAlarm(): Promise<void> {
    const s = this.state();
    const next = this.sql.exec<{ n: number | null }>(`SELECT MIN(CASE WHEN status = 'running' THEN lease_until ELSE available_at END) AS n FROM effects WHERE status IN ('pending','running')`).toArray()[0]?.n ?? null;
    const times = [next, s?.timers.watch ?? null, s?.timers.monitor ?? null].filter((t): t is number => typeof t === "number");
    if (!times.length) return;
    const at = Math.min(...times);
    const cur = await this.ctx.storage.getAlarm();
    if (!cur || cur > at) await this.ctx.storage.setAlarm(Math.max(at, Date.now()));
  }

  async alarm(): Promise<void> {
    if (await deferAlarm(this.env, this.ctx.storage)) return;
    await this.drain();
  }

  /**
   * Runs due timers and effects until nothing is due (or the time budget is spent), then re-arms.
   * One pass at a time: a call during a pass waits for it, then runs its own (so it returns drained).
   */
  async drain(budgetMs = 25_000): Promise<void> {
    while (this.draining) await this.draining;
    const pass = this.pass(budgetMs);
    this.draining = pass;
    try {
      await pass;
    } finally {
      if (this.draining === pass) this.draining = null;
    }
  }

  private async pass(budgetMs: number): Promise<void> {
    try {
      const deadline = Date.now() + budgetMs;
      this.timers();
      while (Date.now() < deadline) {
        this.reclaim();
        const row = this.claim();
        if (!row) break;
        await this.execute(row);
        this.timers();
      }
    } finally {
      await this.ensureAlarm();
    }
  }

  /** The watch's 2-minute tick and the monitor's probes, as commands keyed by their due time. */
  private timers(): void {
    const s = this.state();
    if (!s) return;
    const now = Date.now();
    if (s.timers.watch && s.timers.watch <= now) {
      const force = s.watch ? nextWatchTick(s.watch, now).force : true;
      this.commit({ id: `tick:watch:${s.timers.watch}`, at: now, type: "watch.tick", force });
    }
    const s2 = this.state()!;
    if (s2.timers.monitor && s2.timers.monitor <= now) this.commit({ id: `tick:monitor:${s2.timers.monitor}`, at: now, type: "monitor.tick" });
  }

  /**
   * Effects whose lease ran out (the DO was evicted or crashed mid-effect). Replay-safe ones go back
   * in the queue as they are; process-bound ones are retired and re-sent as a new attempt, in place.
   */
  reclaim(now = Date.now()): number {
    const expired = this.sql.exec<EffectRow>(`SELECT * FROM effects WHERE status = 'running' AND lease_until <= ?`, now).toArray();
    for (const r of expired) {
      if (!isProcessBound(r.type as Effect["type"])) {
        this.sql.exec(`UPDATE effects SET status = 'pending', lease_until = NULL, last_error = 'lease expired; running it again' WHERE id = ?`, r.id);
        continue;
      }
      this.ctx.storage.transactionSync(() => {
        this.sql.exec(`UPDATE effects SET status = 'failed', lease_until = NULL, last_error = 'lease expired; retired and re-dispatched' WHERE id = ?`, r.id);
        const retry = r.attempts >= MAX_EFFECT_ATTEMPTS ? null : `${r.id.replace(/~\d+$/, "")}~${r.attempts + 1}`;
        if (retry) this.sql.exec(`INSERT INTO effects (id, pos, command_id, type, data, status, attempts, available_at) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`, retry, r.pos, r.command_id, r.type, r.data, r.attempts, now);
      });
    }
    return expired.length;
  }

  /** Per-task FIFO: only the oldest unfinished effect may run, and only once it's due. */
  private claim(now = Date.now()): EffectRow | null {
    const head = this.sql.exec<EffectRow>(`SELECT * FROM effects WHERE status IN ('pending','running') ORDER BY pos, rowid LIMIT 1`).toArray()[0];
    if (!head || head.status === "running" || head.available_at > now) return null;
    this.sql.exec(`UPDATE effects SET status = 'running', attempts = attempts + 1, lease_until = ? WHERE id = ?`, now + EFFECT_LEASE_MS, head.id);
    return { ...head, status: "running", attempts: head.attempts + 1 };
  }

  private async execute(row: EffectRow): Promise<void> {
    const effect = JSON.parse(row.data) as Effect;
    const state = this.state();
    if (!state) {
      this.sql.exec(`UPDATE effects SET status = 'cancelled', lease_until = NULL WHERE id = ?`, row.id);
      return;
    }
    let commands: CommandBody[];
    try {
      commands = await runEffect({ env: this.env, state, effectId: row.id, attempt: row.attempts }, effect);
    } catch (err) {
      const message = (err as Error).message?.slice(0, 1000) ?? String(err);
      if (row.attempts >= MAX_EFFECT_ATTEMPTS) {
        this.sql.exec(`UPDATE effects SET status = 'failed', lease_until = NULL, last_error = ? WHERE id = ?`, message, row.id);
        const r = this.commit({ id: `fx:${row.id}:failed`, at: Date.now(), type: "effect.failed", effectId: row.id, effect, error: message });
        await this.afterCommit(r);
      } else {
        this.sql.exec(`UPDATE effects SET status = 'pending', lease_until = NULL, last_error = ?, available_at = ? WHERE id = ?`, message, Date.now() + backoff(row.attempts), row.id);
      }
      return;
    }
    // Results first (their ids are fixed, so a crash before the next line just dedupes them), then done.
    for (const [i, body] of commands.entries()) {
      const r = this.commit({ ...body, id: `fx:${row.id.replace(/~\d+$/, "")}:${i}`, at: Date.now() } as Command);
      await this.afterCommit(r);
    }
    this.sql.exec(`UPDATE effects SET status = 'succeeded', lease_until = NULL WHERE id = ? AND status = 'running'`, row.id);
  }

  // ------------------------------------------------------------ the builder's MCP tools (02 §9)

  /** The tools for a turn's token, or null when the turn is over (the agent gets a clean "turn over"). */
  async mcpTools(turnId: string): Promise<{ name: string; description: string; inputSchema: object }[] | null> {
    const s = this.state();
    const t = s?.turns.find((x) => x.id === turnId);
    if (!s || !t || (t.status !== "queued" && t.status !== "running")) return null;
    return TASK_TOOLS;
  }

  async mcpCall(turnId: string, name: string, args: Record<string, unknown>): Promise<{ ok: boolean; output: string }> {
    const s = this.state();
    const t = s?.turns.find((x) => x.id === turnId);
    if (!s || !t || (t.status !== "queued" && t.status !== "running")) return { ok: false, output: "This turn is over" };
    const id = `mcp:${turnId}:${name}:${crypto.randomUUID()}`;
    switch (name) {
      case "task_read": {
        const findings = s.findings.filter((f) => f.status === "open" || f.status === "disputed");
        return { ok: true, output: JSON.stringify({ title: s.title, stage: s.stage, spec: s.spec, acceptance: s.acceptance, findings, checks: s.checks.map((c) => ({ name: c.name, exitCode: c.exitCode, tail: c.tail.slice(-2000) })), ci: s.ci, pr: s.pr }) };
      }
      case "report_acceptance": {
        const items = (Array.isArray(args.items) ? args.items : [])
          .map((x: any) => ({ item: String(x?.item ?? "").slice(0, 500), done: !!x?.done, ...(x?.note ? { note: String(x.note).slice(0, 500) } : {}) }))
          .filter((x) => x.item);
        const r = await this.command({ id, type: "acceptance.report", items });
        return { ok: r.status === "applied", output: r.status === "applied" ? `Recorded ${items.length} acceptance item${items.length === 1 ? "" : "s"}.` : (r.error ?? "Not recorded") };
      }
      case "request_human": {
        const question = String(args.question ?? "").trim();
        if (!question) return { ok: false, output: "Ask a question" };
        await this.command({ id, type: "human.request", question, ...(args.why ? { why: String(args.why) } : {}) });
        return { ok: true, output: "Asked. The answer shows on the task page; keep going with what you can do without it." };
      }
      case "link_pull_request": {
        const number = Number(args.number);
        const url = String(args.url ?? "");
        if (!Number.isInteger(number) || number <= 0 || !/^https:\/\//.test(url)) return { ok: false, output: "Give the PR number and its https URL" };
        const r = await this.command({ id, type: "pr.link", number, url });
        return { ok: true, output: r.status === "applied" ? `Linked PR #${number}.` : "The task already has a PR." };
      }
      case "watch_pull_request":
      case "unwatch_pull_request":
        await this.command({ id, type: "watch.set", on: name === "watch_pull_request" });
        return { ok: true, output: name === "watch_pull_request" ? "Watching the PR's checks and comments." : "Stopped watching the PR." };
      default:
        return { ok: false, output: `Unknown tool ${name}` };
    }
  }
}

/** Task-scoped tools; nothing here can widen what the turn may do (T3 orchestrator-mcp-server). */
const TASK_TOOLS = [
  { name: "task_read", description: "Read this task: the approved spec, acceptance criteria, open review findings, the last check results, CI and the pull request.", inputSchema: { type: "object", properties: {} } },
  {
    name: "report_acceptance",
    description: "Report which acceptance criteria are done. Call it when you finish, with every criterion.",
    inputSchema: { type: "object", properties: { items: { type: "array", items: { type: "object", properties: { item: { type: "string" }, done: { type: "boolean" }, note: { type: "string" } }, required: ["item", "done"] } } }, required: ["items"] },
  },
  { name: "request_human", description: "Ask the person a question only they can answer (a product decision). It shows on the task page.", inputSchema: { type: "object", properties: { question: { type: "string" }, why: { type: "string" } }, required: ["question"] } },
  { name: "link_pull_request", description: "Link a pull request you opened yourself (gh pr create) to this task.", inputSchema: { type: "object", properties: { number: { type: "integer" }, url: { type: "string" } }, required: ["number", "url"] } },
  { name: "watch_pull_request", description: "Have shipwith watch the task's pull request (CI, comments, conflicts).", inputSchema: { type: "object", properties: {} } },
  { name: "unwatch_pull_request", description: "Stop watching the task's pull request.", inputSchema: { type: "object", properties: {} } },
];
