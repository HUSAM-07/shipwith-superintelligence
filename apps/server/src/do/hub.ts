// AccountHub: one Durable Object per account. Fans realtime events out to every
// connected web/CLI client (hibernatable WebSockets) and owns group-chat threads.
import { DurableObject } from "cloudflare:workers";
import { estimateTask, id as newId, parseRunnerMessage, type AgentEvent, type ChatJob, type ClientEvent, type CodingEvent, type CodingTask, type JobResult, type RunnerInfo, type ScmEvent, type ServerEvent, type SpecEditResult, type SpecMessage, type Task, type TranscriptEntry } from "@shipwith/core";
import { boardTasks, getProject, toTask, type TaskRow } from "../board";
import { deferAlarm, paused } from "../pause";
import { resolveLLM } from "../connectors/llm";
import type { Env } from "../env";
import { CodingPipeline, type RunnerAttachment } from "./coding";
import type { TaskJobTemplate } from "../pipeline/effects";
import { DONE_KINDS, notify } from "../notifications";

export type TaskOutcome = { status: "done" | "failed" | "cancelled"; cost: number; runId: string; summary: string | null };

/** A refused board change. Only `message` survives Durable Object RPC, so the code rides in it: "[code] detail". */
export class BoardError extends Error {
  constructor(code: string, detail: string) {
    super(`[${code}] ${detail}`);
  }
}

interface GroupRow {
  id: string;
  name: string;
  bot_ids: string;
}

export class AccountHub extends DurableObject<Env> {
  private sql: SqlStorage;
  private coding: CodingPipeline;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS group_messages (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, group_id TEXT NOT NULL,
        author TEXT NOT NULL, author_kind TEXT NOT NULL, bot_id TEXT, text TEXT NOT NULL, created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS gm_group ON group_messages(group_id, seq);
    `);
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"type":"ping"}', '{"type":"pong"}'));
    this.coding = new CodingPipeline(env, this.sql, ctx, () => this.accountId(), (e) => this.publish(e));
  }

  private accountId(): string {
    return this.sql.exec<{ v: string }>(`SELECT v FROM kv WHERE k = 'account'`).toArray()[0]?.v ?? "";
  }

  async fetch(request: Request): Promise<Response> {
    const accountId = request.headers.get("x-shipwith-account") ?? "";
    if (accountId) this.sql.exec(`INSERT OR REPLACE INTO kv (k, v) VALUES ('account', ?)`, accountId);
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") return new Response("expected websocket", { status: 426 });
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const kind = request.headers.get("x-shipwith-client") ?? "web";
    this.ctx.acceptWebSocket(server, [kind]);
    // A runner's identity comes from its credential (set by the Worker), never from its messages.
    if (kind === "runner") server.serializeAttachment({ runner: true, runnerId: request.headers.get("x-shipwith-runner") ?? "", drivers: [], ready: false } satisfies RunnerAttachment);
    server.send(JSON.stringify({ type: "hello", accountId, at: Date.now() } satisfies ServerEvent));
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (paused(this.env)) return ws.close(1013, "paused");
    if (this.ctx.getTags(ws).includes("runner")) {
      // Shape and size are checked before anything is stored, sent on or acted upon.
      const m = parseRunnerMessage(message);
      if (!m) return;
      return this.coding.runnerMessage(ws, m);
    }
    let evt: ClientEvent;
    try {
      evt = JSON.parse(typeof message === "string" ? message : new TextDecoder().decode(message));
    } catch {
      return;
    }
    if (evt.type === "ping") ws.send(JSON.stringify({ type: "pong", at: Date.now() }));
    if (evt.type === "read" && evt.botId) {
      const owner = await this.env.DB.prepare(`SELECT account_id FROM bots WHERE id = ?`).bind(evt.botId).first<{ account_id: string }>();
      if (owner?.account_id === this.accountId()) await this.env.BOT.get(this.env.BOT.idFromName(evt.botId)).markRead();
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    if (!paused(this.env) && this.ctx.getTags(ws).includes("runner")) await this.coding.runnerClosed(ws);
    try {
      ws.close(code, reason);
    } catch {
      // already closed
    }
  }

  async alarm(): Promise<void> {
    if (await deferAlarm(this.env, this.ctx.storage)) return;
    await this.coding.alarm();
  }

  /** Broadcast an event to every connected client of this account (runners don't get them). */
  async publish(event: ServerEvent): Promise<number> {
    const data = JSON.stringify(event);
    let n = 0;
    for (const ws of this.ctx.getWebSockets()) {
      if (this.ctx.getTags(ws).includes("runner")) continue;
      try {
        ws.send(data);
        n++;
      } catch {
        // dead socket; the runtime will close it
      }
    }
    return n;
  }

  async connections(): Promise<number> {
    return this.ctx.getWebSockets().length;
  }

  // ------------------------------------------------------------- Coding agents (spec → PR → deploy)

  /** Coding RPCs name the account, since the hub may not have been told it by a socket yet. */
  private forAccount(accountId: string): CodingPipeline {
    if (accountId && accountId !== this.accountId()) this.sql.exec(`INSERT OR REPLACE INTO kv (k, v) VALUES ('account', ?)`, accountId);
    return this.coding;
  }
  codingCreate(accountId: string, input: { projectId: string; title: string; body: string; docs: { name: string; text: string }[] }): Promise<CodingTask> {
    return this.forAccount(accountId).create(input);
  }
  codingList(accountId: string, projectId: string): Promise<CodingTask[]> {
    return this.forAccount(accountId).list(projectId);
  }
  async codingTask(accountId: string, taskId: string): Promise<{ task: CodingTask; events: CodingEvent[]; messages: SpecMessage[] }> {
    const p = this.forAccount(accountId);
    return { task: p.view(await p.task(taskId)), events: p.events(taskId), messages: p.specMessages(taskId) };
  }
  codingEditSpec(accountId: string, taskId: string, spec: string, baseVersion?: number): Promise<CodingTask> {
    return this.forAccount(accountId).editSpec(taskId, spec, baseVersion);
  }
  codingSuggestSpec(accountId: string, taskId: string, input: { instruction: string; selection: { text: string; before?: string; after?: string } | null }): Promise<SpecEditResult> {
    return this.forAccount(accountId).suggestSpec(taskId, input);
  }
  codingApprove(accountId: string, taskId: string): Promise<CodingTask> {
    return this.forAccount(accountId).approve(taskId);
  }
  codingChanges(accountId: string, taskId: string, feedback: string): Promise<CodingTask> {
    return this.forAccount(accountId).requestChanges(taskId, feedback);
  }
  codingRetry(accountId: string, taskId: string): Promise<CodingTask> {
    return this.forAccount(accountId).retry(taskId);
  }
  codingCancel(accountId: string, taskId: string): Promise<CodingTask> {
    return this.forAccount(accountId).cancel(taskId);
  }
  /** From the cloud Computer, which runs jobs for hosted agents. */
  codingJobEvent(accountId: string, jobId: string, event: AgentEvent): Promise<void> {
    return this.forAccount(accountId).jobEvent(jobId, event, "cloud");
  }
  codingJobResult(accountId: string, jobId: string, result: JobResult): Promise<void> {
    return this.forAccount(accountId).jobResult(jobId, result, "cloud");
  }
  scmEvent(accountId: string, ev: ScmEvent): Promise<void> {
    return this.forAccount(accountId).scmEvent(ev);
  }
  /** Pipeline v2: a SpecTask's job, queued and sent like any coding job (its results go back to the task). */
  taskDispatch(accountId: string, input: { taskId: string; target: string; template: TaskJobTemplate }): Promise<{ jobId: string }> {
    return this.forAccount(accountId).taskDispatch(input);
  }
  taskCancel(accountId: string, taskId: string, turnId: string): void {
    this.forAccount(accountId).taskCancel(taskId, turnId);
  }
  taskDeploy(accountId: string, taskId: string, sha: string): Promise<void> {
    return this.forAccount(accountId).taskDeploy(taskId, sha);
  }
  runners(accountId: string): RunnerInfo[] {
    return this.forAccount(accountId).runners();
  }
  /** Asks the account's runners to probe again (the Refresh button); answers arrive as `status`. */
  probeRunners(accountId: string, ids?: string[]): void {
    this.forAccount(accountId).probeRunners(ids);
  }
  forgetRunner(accountId: string, runnerId: string): Promise<void> {
    return this.forAccount(accountId).forgetRunner(runnerId);
  }
  /** A chat turn for a bot on a plan, to one of this account's runners. */
  chatSend(accountId: string, job: ChatJob, preferRunner: string | null) {
    return this.forAccount(accountId).sendChat(job, preferRunner);
  }
  chatCancel(accountId: string, jobId: string): void {
    this.forAccount(accountId).cancelChat(jobId);
  }
  chatInterrupt(accountId: string, jobId: string): void {
    this.forAccount(accountId).interruptChat(jobId);
  }
  jobSentTo(jobId: string, runnerId: string): boolean {
    return this.coding.jobSentTo(jobId, runnerId);
  }

  // ------------------------------------------------------------- Delegate board
  //
  // Every board change for this account goes through here. The DO is single-threaded but
  // interleaves at each await, so the one race that matters (two tasks starting on one agent)
  // is closed with a single atomic UPDATE in dispatch().

  private async task(accountId: string, taskId: string): Promise<TaskRow> {
    const t = await this.env.DB.prepare(`SELECT * FROM tasks WHERE id = ? AND account_id = ? AND kind = 'task'`).bind(taskId, accountId).first<TaskRow>();
    if (!t) throw new BoardError("not_found", "No such task.");
    return t;
  }

  private publishBoard(projectId: string): Promise<number> {
    return this.publish({ type: "board.updated", projectId });
  }

  private async nextPosition(sql: string, ...binds: unknown[]): Promise<number> {
    const r = await this.env.DB.prepare(sql).bind(...binds).first<{ p: number | null }>();
    return (r?.p ?? 0) + 1;
  }

  async createTask(input: { accountId: string; projectId: string; title: string; body?: string; createdBy?: string; botId?: string | null }): Promise<Task> {
    const project = await getProject(this.env, input.accountId, input.projectId);
    if (!project) throw new BoardError("not_found", "No such project.");
    const title = input.title.trim().slice(0, 200);
    if (!title) throw new BoardError("title_required", "Give the task a title.");
    const row: TaskRow = {
      id: newId("tsk"),
      account_id: input.accountId,
      project_id: project.id,
      title,
      body: (input.body ?? "").trim().slice(0, 8000),
      services: "[]",
      estimate_min: 15,
      estimating: 1,
      status: "unassigned",
      bot_id: null,
      position: await this.nextPosition(`SELECT MAX(position) AS p FROM tasks WHERE project_id = ? AND status = 'unassigned'`, project.id),
      run_id: null,
      cost: null,
      summary: null,
      created_by: input.createdBy ?? "user",
      created_at: Date.now(),
      started_at: null,
      finished_at: null,
    };
    await this.env.DB.prepare(
      `INSERT INTO tasks (id, account_id, project_id, title, body, services, estimate_min, estimating, status, position, created_by, created_at) VALUES (?, ?, ?, ?, ?, '[]', 15, 1, 'unassigned', ?, ?, ?)`,
    )
      .bind(row.id, row.account_id, row.project_id, row.title, row.body, row.position, row.created_by, row.created_at)
      .run();
    // The estimate (minutes + services) comes from a cheap model; the card updates when it lands.
    this.ctx.waitUntil(this.estimate(input.accountId, row));
    if (input.botId) await this.assign(input.accountId, row.id, input.botId);
    else if (project.auto_assign) await this.autoAssign(input.accountId, project.id);
    await this.publishBoard(project.id);
    return toTask(await this.task(input.accountId, row.id));
  }

  private async estimate(accountId: string, t: TaskRow): Promise<void> {
    try {
      // FAST_MODEL is an OpenRouter id; without that key, tasks just go unestimated.
      const llm = await resolveLLM(this.env, accountId, "openrouter");
      if (!llm) return;
      const est = await estimateTask(llm, this.env.FAST_MODEL, t.title, t.body);
      // Only fill in what the user hasn't set by hand meanwhile.
      await this.env.DB.prepare(`UPDATE tasks SET estimate_min = ?, services = ? WHERE id = ? AND estimating = 1`).bind(est.minutes, JSON.stringify(est.services), t.id).run();
    } catch (err) {
      console.error("task estimate failed", err);
    } finally {
      await this.env.DB.prepare(`UPDATE tasks SET estimating = 0 WHERE id = ?`).bind(t.id).run();
      await this.publishBoard(t.project_id);
    }
  }

  async updateTask(accountId: string, taskId: string, patch: { title?: string; body?: string; estimateMin?: number; position?: number }): Promise<Task> {
    const t = await this.task(accountId, taskId);
    const title = patch.title?.trim().slice(0, 200) || t.title;
    const body = patch.body === undefined ? t.body : patch.body.trim().slice(0, 8000);
    const estimate = patch.estimateMin === undefined ? t.estimate_min : Math.round(Math.min(600, Math.max(1, patch.estimateMin)));
    const editedEstimate = patch.estimateMin !== undefined;
    await this.env.DB.prepare(`UPDATE tasks SET title = ?, body = ?, estimate_min = ?, position = ?, estimating = CASE WHEN ? THEN 0 ELSE estimating END WHERE id = ?`)
      .bind(title, body, estimate, patch.position ?? t.position, editedEstimate ? 1 : 0, t.id)
      .run();
    await this.publishBoard(t.project_id);
    return toTask(await this.task(accountId, taskId));
  }

  /** Queue a task on an agent (at `position`, default last). Starts it if the agent is free. */
  async assign(accountId: string, taskId: string, botId: string, position?: number): Promise<Task> {
    const t = await this.task(accountId, taskId);
    if (t.status === "running") throw new BoardError("task_running", "That task is already running.");
    if (t.status !== "unassigned" && t.status !== "queued") throw new BoardError("task_finished", "That task is already finished.");
    const bot = await this.env.DB.prepare(`SELECT id, project_id FROM bots WHERE id = ? AND account_id = ?`).bind(botId, accountId).first<{ id: string; project_id: string | null }>();
    if (!bot) throw new BoardError("not_found", "No such agent.");
    if (bot.project_id !== t.project_id) throw new BoardError("wrong_project", "That agent isn't in this task's project.");
    const pos = position ?? (await this.nextPosition(`SELECT MAX(position) AS p FROM tasks WHERE bot_id = ? AND status = 'queued'`, botId));
    await this.env.DB.prepare(`UPDATE tasks SET status = 'queued', bot_id = ?, position = ? WHERE id = ? AND status IN ('unassigned','queued')`).bind(botId, pos, t.id).run();
    await this.dispatch(accountId, botId);
    if (t.bot_id && t.bot_id !== botId) await this.dispatch(accountId, t.bot_id);
    await this.publishBoard(t.project_id);
    return toTask(await this.task(accountId, taskId));
  }

  /** Move a queued task back to Unassigned. */
  async unassign(accountId: string, taskId: string, position?: number): Promise<Task> {
    const t = await this.task(accountId, taskId);
    if (t.status !== "queued") throw new BoardError(t.status === "running" ? "task_running" : "task_not_queued", "Only queued tasks can be unassigned.");
    const pos = position ?? (await this.nextPosition(`SELECT MAX(position) AS p FROM tasks WHERE project_id = ? AND status = 'unassigned'`, t.project_id));
    await this.env.DB.prepare(`UPDATE tasks SET status = 'unassigned', bot_id = NULL, position = ? WHERE id = ? AND status = 'queued'`).bind(pos, t.id).run();
    await this.publishBoard(t.project_id);
    return toTask(await this.task(accountId, taskId));
  }

  /** Delete an open task. A running task is stopped first (the run it started, if it has one). */
  async deleteTask(accountId: string, taskId: string): Promise<void> {
    const t = await this.task(accountId, taskId);
    if (t.status === "running" && t.bot_id) await this.env.BOT.get(this.env.BOT.idFromName(t.bot_id)).cancelTask(t.id).catch(() => {});
    await this.env.DB.prepare(`DELETE FROM tasks WHERE id = ?`).bind(t.id).run();
    if (t.bot_id) await this.dispatch(accountId, t.bot_id);
    await this.publishBoard(t.project_id);
  }

  async setAutoAssign(accountId: string, projectId: string, on: boolean): Promise<void> {
    await this.env.DB.prepare(`UPDATE projects SET auto_assign = ? WHERE id = ? AND account_id = ?`).bind(on ? 1 : 0, projectId, accountId).run();
    if (on) await this.autoAssign(accountId, projectId);
    await this.publishBoard(projectId);
  }

  /** An agent left a project (moved or deleted): its queued tasks go back to Unassigned. A running task finishes. */
  async agentLeft(accountId: string, botId: string, projectId: string): Promise<void> {
    await this.env.DB.prepare(`UPDATE tasks SET status = 'unassigned', bot_id = NULL WHERE account_id = ? AND bot_id = ? AND status = 'queued'`).bind(accountId, botId).run();
    const project = await getProject(this.env, accountId, projectId);
    if (project?.auto_assign) await this.autoAssign(accountId, projectId);
    await this.publishBoard(projectId);
  }

  /** Delete a project: stop its running tasks, drop its tasks, and make its agents account-wide. */
  async deleteProject(accountId: string, projectId: string): Promise<void> {
    const running = await this.env.DB.prepare(`SELECT * FROM tasks WHERE project_id = ? AND account_id = ? AND status = 'running'`).bind(projectId, accountId).all<TaskRow>();
    await this.env.DB.batch([
      this.env.DB.prepare(`DELETE FROM tasks WHERE project_id = ? AND account_id = ?`).bind(projectId, accountId),
      this.env.DB.prepare(`UPDATE bots SET project_id = NULL WHERE project_id = ? AND account_id = ?`).bind(projectId, accountId),
      this.env.DB.prepare(`UPDATE files SET project_id = NULL WHERE project_id = ? AND account_id = ?`).bind(projectId, accountId),
      this.env.DB.prepare(`DELETE FROM projects WHERE id = ? AND account_id = ?`).bind(projectId, accountId),
    ]);
    for (const t of running.results ?? []) {
      if (t.bot_id) await this.env.BOT.get(this.env.BOT.idFromName(t.bot_id)).cancelTask(t.id).catch(() => {});
    }
    await this.publishBoard(projectId);
  }

  /**
   * Start the agent's next queued task if it isn't already running one. A single UPDATE, so a
   * second dispatch for the same agent that interleaves with this one can't start another task.
   */
  async dispatch(accountId: string, botId: string): Promise<void> {
    const next = await this.env.DB.prepare(
      `UPDATE tasks SET status = 'running', started_at = ?
       WHERE id = (SELECT id FROM tasks WHERE bot_id = ? AND status = 'queued' ORDER BY position, created_at LIMIT 1)
         AND NOT EXISTS (SELECT 1 FROM tasks WHERE bot_id = ? AND status = 'running')
       RETURNING *`,
    )
      .bind(Date.now(), botId, botId)
      .first<TaskRow>();
    if (!next) return;
    try {
      const bot = this.env.BOT.get(this.env.BOT.idFromName(botId));
      const res = await bot.wake({
        kind: "task",
        text: `Task: ${next.title}${next.body ? `\n\n${next.body}` : ""}\n\n(You were assigned this task on the project's Delegate board, estimated at ~${next.estimate_min} min. Do it end to end, then reply with a short summary of what you did.)`,
        surface: "web",
        author: "Delegate board",
        thread: "dm",
        replyTo: { kind: "web" },
        dedupeKey: `task:${next.id}`,
        meta: { taskId: next.id },
      });
      // Queued behind another run: that run isn't the task's. The one that handles it is recorded when it reports.
      const r = await this.env.DB.prepare(`UPDATE tasks SET run_id = COALESCE(?, run_id) WHERE id = ?`).bind(res.queued ? null : res.runId, next.id).run();
      if (!r.meta.changes) await bot.cancelTask(next.id); // deleted while the agent was waking
    } catch (err) {
      console.error("task dispatch failed", err);
      await this.taskFinished(accountId, next.id, { status: "failed", cost: 0, runId: "", summary: `Couldn't start: ${(err as Error).message}` });
    }
  }

  /** Called by the agent when the run that handled a task ends. Frees the agent for its next task. */
  async taskFinished(accountId: string, taskId: string, outcome: TaskOutcome): Promise<void> {
    const t = await this.env.DB.prepare(`SELECT * FROM tasks WHERE id = ? AND account_id = ?`).bind(taskId, accountId).first<TaskRow>();
    if (!t || t.status !== "running") return;
    await this.env.DB.prepare(`UPDATE tasks SET status = ?, cost = ?, summary = ?, run_id = COALESCE(NULLIF(?, ''), run_id), finished_at = ? WHERE id = ? AND status = 'running'`)
      .bind(outcome.status, outcome.cost, outcome.summary?.slice(0, 2000) ?? null, outcome.runId, Date.now(), t.id)
      .run();
    if (outcome.status !== "cancelled") await this.notifyTask(accountId, t, outcome);
    if (t.bot_id) await this.dispatch(accountId, t.bot_id);
    const project = await getProject(this.env, accountId, t.project_id);
    if (project?.auto_assign) await this.autoAssign(accountId, project.id);
    await this.publishBoard(t.project_id);
  }

  private async notifyTask(accountId: string, t: TaskRow, outcome: TaskOutcome): Promise<void> {
    const bot = t.bot_id ? await this.env.DB.prepare(`SELECT name, notify FROM bots WHERE id = ?`).bind(t.bot_id).first<{ name: string; notify: number }>() : null;
    const kind = outcome.status === "done" ? "task.done" : "task.failed";
    if (bot?.notify === 0 && DONE_KINDS.includes(kind)) return;
    const who = bot?.name ?? "An agent";
    await notify(
      this.env,
      accountId,
      {
        botId: t.bot_id,
        kind,
        title: kind === "task.done" ? `${who} finished "${t.title}"` : `${who} couldn't finish "${t.title}"`,
        body: outcome.summary ?? "",
        link: `/app/project/${t.project_id}`,
        data: { taskId: t.id, projectId: t.project_id, runId: outcome.runId || undefined },
      },
      (e) => this.publish(e),
    );
  }

  /**
   * Auto mode: hand each unassigned task, in order, to the agent that will be free first
   * (by estimated busy-until: the rest of its running task plus everything queued).
   */
  async autoAssign(accountId: string, projectId: string): Promise<void> {
    const agents = await this.env.DB.prepare(`SELECT id FROM bots WHERE account_id = ? AND project_id = ? AND hidden = 0 ORDER BY created_at`)
      .bind(accountId, projectId)
      .all<{ id: string }>();
    if (!agents.results?.length) return;
    const tasks = await boardTasks(this.env, projectId);
    const now = Date.now();
    const busyUntil = new Map<string, number>(agents.results.map((a) => [a.id, now]));
    for (const t of tasks) {
      if (!t.botId || !busyUntil.has(t.botId)) continue;
      if (t.status === "running") busyUntil.set(t.botId, Math.max(busyUntil.get(t.botId)!, (t.startedAt ?? now) + t.estimateMin * 60_000));
    }
    for (const t of tasks) if (t.status === "queued" && t.botId && busyUntil.has(t.botId)) busyUntil.set(t.botId, busyUntil.get(t.botId)! + t.estimateMin * 60_000);
    const touched = new Set<string>();
    for (const t of tasks.filter((x) => x.status === "unassigned")) {
      const [botId] = [...busyUntil.entries()].sort((a, b) => a[1] - b[1])[0];
      const pos = await this.nextPosition(`SELECT MAX(position) AS p FROM tasks WHERE bot_id = ? AND status = 'queued'`, botId);
      await this.env.DB.prepare(`UPDATE tasks SET status = 'queued', bot_id = ?, position = ? WHERE id = ? AND status = 'unassigned'`).bind(botId, pos, t.id).run();
      busyUntil.set(botId, busyUntil.get(botId)! + t.estimateMin * 60_000);
      touched.add(botId);
    }
    for (const botId of touched) await this.dispatch(accountId, botId);
  }

  // ------------------------------------------------------------- groups

  async groupMessages(groupId: string, limit = 100): Promise<TranscriptEntry[]> {
    return this.sql
      .exec<any>(`SELECT * FROM group_messages WHERE group_id = ? ORDER BY seq DESC LIMIT ?`, groupId, limit)
      .toArray()
      .reverse()
      .map((r) => this.toEntry(r));
  }

  private toEntry(r: any): TranscriptEntry {
    return {
      id: r.id,
      botId: r.bot_id ?? "",
      thread: r.group_id,
      kind: r.author_kind === "user" ? "user" : "assistant",
      role: r.author_kind === "user" ? "user" : "assistant",
      text: r.text,
      author: r.author,
      surface: "web",
      visible: true,
      createdAt: r.created_at,
    };
  }

  /**
   * Post to a group thread. A human message wakes every member; a bot message wakes only
   * the members it @mentions (prevents bots from looping on each other forever).
   */
  async postGroupMessage(input: { accountId: string; groupId: string; author: string; authorKind: "user" | "bot"; botId?: string; text: string }): Promise<TranscriptEntry> {
    const group = await this.env.DB.prepare(`SELECT id, name, bot_ids FROM groups_ WHERE id = ? AND account_id = ?`)
      .bind(input.groupId, input.accountId)
      .first<GroupRow>();
    if (!group) throw new Error("group not found");
    const row = { id: newId("gm"), group_id: group.id, author: input.author, author_kind: input.authorKind, bot_id: input.botId ?? null, text: input.text, created_at: Date.now() };
    this.sql.exec(
      `INSERT INTO group_messages (id, group_id, author, author_kind, bot_id, text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      row.id,
      row.group_id,
      row.author,
      row.author_kind,
      row.bot_id,
      row.text,
      row.created_at,
    );
    const entry = this.toEntry(row);
    await this.publish({ type: "group.message", groupId: group.id, entry });

    const memberIds = JSON.parse(group.bot_ids) as string[];
    const members = await this.env.DB.prepare(`SELECT id, handle FROM bots WHERE account_id = ? AND id IN (${memberIds.map(() => "?").join(",")})`)
      .bind(input.accountId, ...memberIds)
      .all<{ id: string; handle: string }>();
    const roster = (members.results ?? []).map((m) => `@${m.handle}`).join(", ");
    const targets = (members.results ?? []).filter((m) => {
      if (m.id === input.botId) return false;
      if (input.authorKind === "user") return true;
      return new RegExp(`@${m.handle}\\b`, "i").test(input.text);
    });
    await Promise.all(
      targets.map((m) =>
        this.env.BOT.get(this.env.BOT.idFromName(m.id)).wake({
          kind: input.authorKind === "user" ? "user_message" : "bot_message",
          text: `[group "${group.name}" · members ${roster}] ${input.authorKind === "user" ? "Human" : `@${input.author}`}: ${input.text}`,
          surface: "web",
          author: input.author,
          thread: group.id,
          replyTo: { kind: "group", groupId: group.id },
          dedupeKey: `group:${row.id}:${m.id}`,
        }),
      ),
    );
    return entry;
  }
}
