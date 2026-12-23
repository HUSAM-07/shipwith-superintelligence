// The spec → PR → deploy pipeline for one account, run inside its AccountHub (so every change to
// an account's coding tasks is serialised). It owns the state machine and everything that needs
// our credentials (installation tokens, opening PRs, managed deploys); the code-side work (agent
// turns, git, builds, deploys to the user's own Cloudflare) goes as jobs to where the project's
// agent runs: a connected `shipwith runner` on the user's machine, or their cloud Computer.
//
// Jobs are built when sent, with fresh short-lived tokens, so no secret is stored with a job that
// waits for a runner to come online.
import {
  appSlug,
  branchFor,
  buildPrompt,
  canMove,
  DRIVER_LABELS,
  id as newId,
  isDraft,
  isEphemeral,
  knownDrivers,
  MIN_RUNNER_PROTOCOL,
  RUNNER_LIMITS,
  RUNNER_PROTOCOL,
  specPrompt,
  suggestSpecEdit,
  type SpecEditResult,
  type SpecMessage,
  STAGE_LABELS,
  type AgentEvent,
  type BuildArtifact,
  type ChatJob,
  type CodingEvent,
  type CodingJob,
  type CodingStage,
  type CodingTask,
  type DeployResult,
  type JobLlm,
  type JobPurpose,
  type JobResult,
  type ProjectCoding,
  type RunnerAgent,
  type RunnerInfo,
  type RunnerMessage,
  type ScmEvent,
  type ServerEvent,
  parseAutonomy,
  V2_RUNNER_PROTOCOL,
  type CommandBody,
  type Stage as V2Stage,
  type TaskConfig,
} from "@shipwith/core";
import { taskMcp, type TaskJobTemplate } from "../pipeline/effects";
import { backendVars, cloudflareConnector, serverTarget } from "../connectors/deploy";
import { scm } from "../connectors/github";
import { syncAgentConnections } from "../connections/probe";
import { resolveCodingLLM } from "../connections/resolve";
import type { Env } from "../env";
import { notify } from "../notifications";

type AgentJobDriver = Extract<CodingJob, { op: "build" }>["driver"];


export interface CodingTaskRow {
  id: string;
  account_id: string;
  project_id: string;
  title: string;
  body: string;
  stage: CodingStage;
  spec: string | null;
  branch: string | null;
  pr_number: number | null;
  pr_url: string | null;
  head_sha: string | null;
  preview_url: string | null;
  deploy_url: string | null;
  agent_session: string | null;
  stage_error: string | null;
  docs: string;
  created_at: number;
  /** 'v2': the SpecTask DO runs it and this row mirrors its projection. */
  pipeline?: string | null;
}

interface ProjectRow {
  id: string;
  repo: string | null;
  agent: string | null;
  deploy: string | null;
  app_slug: string | null;
  supabase_ref: string | null;
  pipeline?: string | null;
  autonomy?: string | null;
  coding_config?: string | null;
}

/** The nearest v1 stage of a v2 one, for lists and older clients. */
const V1_STAGE: Record<V2Stage, CodingStage> = {
  intake: "drafting_spec",
  drafting: "drafting_spec",
  council: "drafting_spec",
  spec_approval: "spec_review",
  preparing: "implementing",
  implementing: "implementing",
  verifying: "implementing",
  pr_open: "pr_review",
  ai_review: "pr_review",
  human_review: "pr_review",
  merging: "pr_review",
  deploying: "deploying",
  monitoring: "deployed",
  settled: "deployed",
  failed: "failed",
  cancelled: "cancelled",
};

/** A project's v2 settings: setup command, checks and the monitor window (02 §4, §8). */
export interface CodingConfig {
  setup: string | null;
  checks: { name: string; command: string }[] | null;
  monitorWindowMin: number;
}

export function parseCodingConfig(raw: string | null | undefined): CodingConfig {
  let j: Record<string, any> = {};
  try {
    j = raw ? JSON.parse(raw) : {};
  } catch {
    j = {};
  }
  const checks = Array.isArray(j.checks) ? j.checks.filter((c: any) => c && typeof c.name === "string" && typeof c.command === "string").slice(0, 20).map((c: any) => ({ name: c.name.slice(0, 80), command: c.command.slice(0, 1000) })) : null;
  return { setup: typeof j.setup === "string" && j.setup.trim() ? j.setup.trim().slice(0, 1000) : null, checks, monitorWindowMin: Number.isInteger(j.monitorWindowMin) && j.monitorWindowMin >= 0 ? Math.min(j.monitorWindowMin, 24 * 60) : 30 };
}

type JobRow = {
  id: string;
  task_id: string;
  /** "v2" rows carry their job template and turn. */
  purpose: JobPurpose | "v2";
  target: string;
  status: "queued" | "sent" | "done";
  sent_to: string | null;
  created_at: number;
  sent_at: number | null;
  lease_until: number | null;
  attempts: number;
  event_count: number;
  v2?: string | null;
  turn_key?: string | null;
};

/** The agents a runner can run jobs on now: installed and not signed out (unknown counts, as before). */
const usableAgents = (agents: RunnerAgent[]) => agents.filter((a) => a.installed && a.auth !== "unauthenticated").map((a) => a.id);

/** On a runner socket: its id comes from the credential it connected with; `ready` after hello. */
export interface RunnerAttachment {
  runner: true;
  runnerId: string;
  drivers: string[];
  ready: boolean;
  /** The protocol it said hello with (chat jobs need 3). */
  protocol?: number;
}

type ChatJobRow = { id: string; bot_id: string; runner_id: string; status: "sent" | "done"; created_at: number; lease_until: number | null };

/** Who a job event or result came from: a runner (by credential) or the account's cloud Computer. */
type JobSender = { runner: string } | "cloud";

/** A runner heartbeats every 20s; three missed beats and its jobs go back in the queue. */
const LEASE_MS = 90_000;
/** Cloud jobs report through their events; a long build can be quiet for a while. */
const CLOUD_LEASE_MS = 20 * 60_000;
/** A job is tried this many times, within this long, before the task fails. */
const MAX_ATTEMPTS = 3;
const JOB_DEADLINE_MS = 2 * 60 * 60_000;

const RUNNER_HINT = "Waiting for your runner: run `npx shipwith@latest runner` on your machine";
const VERCEL_POLL_MS = 15_000;
const VERCEL_MAX_MS = 30 * 60_000;

export function parseCoding(p: Pick<ProjectRow, "repo" | "agent" | "deploy" | "app_slug">): ProjectCoding {
  const j = <T>(s: string | null, d: T): T => {
    try {
      return s ? (JSON.parse(s) as T) : d;
    } catch {
      return d;
    }
  };
  return { repo: j(p.repo, null), agent: j(p.agent, null), deploy: j(p.deploy, { kind: "none" }), appSlug: p.app_slug };
}

/** GitHub author_association values that mean write access to the repository. */
export const TRUSTED_REVIEWERS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

/** Columns set along with a stage. */
type StagePatch = Partial<Record<keyof CodingTaskRow, string | number | null>>;

export class CodingPipeline {
  constructor(
    private env: Env,
    private sql: SqlStorage,
    private ctx: DurableObjectState,
    private accountId: () => string,
    private publish: (e: ServerEvent) => Promise<number>,
  ) {
    sql.exec(`
      CREATE TABLE IF NOT EXISTS runners (id TEXT PRIMARY KEY, name TEXT NOT NULL, platform TEXT NOT NULL, drivers TEXT NOT NULL, connected INTEGER NOT NULL, last_seen INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS coding_jobs (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, purpose TEXT NOT NULL, target TEXT NOT NULL, status TEXT NOT NULL, sent_to TEXT, created_at INTEGER NOT NULL, finished_at INTEGER);
      CREATE INDEX IF NOT EXISTS coding_jobs_task ON coding_jobs(task_id, status);
      CREATE TABLE IF NOT EXISTS coding_events (seq INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL, job_id TEXT NOT NULL, purpose TEXT NOT NULL, event TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS coding_events_task ON coding_events(task_id, seq);
      CREATE TABLE IF NOT EXISTS deploy_checks (task_id TEXT NOT NULL, purpose TEXT NOT NULL, next_at INTEGER NOT NULL, until INTEGER NOT NULL, PRIMARY KEY (task_id, purpose));
      CREATE TABLE IF NOT EXISTS coding_kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS spec_messages (seq INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS spec_messages_task ON spec_messages(task_id, seq);
      CREATE TABLE IF NOT EXISTS chat_jobs (id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, runner_id TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL, lease_until INTEGER);
    `);
    // Leases (added later): a sent job must keep showing signs of life or it goes back in the queue.
    const cols = new Set(sql.exec<{ name: string }>(`PRAGMA table_info(coding_jobs)`).toArray().map((c) => c.name));
    for (const [name, def] of [["sent_at", "INTEGER"], ["lease_until", "INTEGER"], ["attempts", "INTEGER NOT NULL DEFAULT 0"], ["event_count", "INTEGER NOT NULL DEFAULT 0"], ["v2", "TEXT"], ["turn_key", "TEXT"]]) {
      if (!cols.has(name)) sql.exec(`ALTER TABLE coding_jobs ADD COLUMN ${name} ${def}`);
    }
    // Runner protocol v4: everything the runner reported, including agents this server doesn't support.
    if (!sql.exec<{ name: string }>(`PRAGMA table_info(runners)`).toArray().some((c) => c.name === "agents")) sql.exec(`ALTER TABLE runners ADD COLUMN agents TEXT`);
  }

  // ------------------------------------------------------------ small helpers

  private kv(k: string): string | null {
    return this.sql.exec<{ v: string }>(`SELECT v FROM coding_kv WHERE k = ?`, k).toArray()[0]?.v ?? null;
  }
  private setKv(k: string, v: string | null): void {
    if (v === null) this.sql.exec(`DELETE FROM coding_kv WHERE k = ?`, k);
    else this.sql.exec(`INSERT INTO coding_kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`, k, v);
  }

  async task(taskId: string): Promise<CodingTaskRow> {
    const t = await this.env.DB.prepare(`SELECT * FROM tasks WHERE id = ? AND account_id = ? AND kind = 'spec_to_pr'`).bind(taskId, this.accountId()).first<CodingTaskRow>();
    if (!t) throw new Error("[not_found] No such task");
    return t;
  }

  private async project(projectId: string): Promise<ProjectRow & { coding: ProjectCoding }> {
    const p = await this.env.DB.prepare(`SELECT id, repo, agent, deploy, app_slug, supabase_ref, pipeline, autonomy, coding_config FROM projects WHERE id = ? AND account_id = ?`).bind(projectId, this.accountId()).first<ProjectRow>();
    if (!p) throw new Error("[not_found] No such project");
    return { ...p, coding: parseCoding(p) };
  }

  private waiting(taskId: string): string | null {
    const q = this.sql.exec<JobRow>(`SELECT * FROM coding_jobs WHERE task_id = ? AND status != 'done' ORDER BY created_at DESC LIMIT 1`, taskId).toArray()[0];
    if (!q) return this.sql.exec(`SELECT 1 FROM deploy_checks WHERE task_id = ?`, taskId).toArray().length ? "Waiting for Vercel to finish the deployment" : null;
    if (q.status === "queued" && q.target.startsWith("runner:")) return RUNNER_HINT;
    return null;
  }

  view(t: CodingTaskRow): CodingTask {
    let docs: CodingTask["docs"] = [];
    try {
      docs = JSON.parse(t.docs || "[]");
    } catch {
      docs = [];
    }
    return {
      id: t.id,
      projectId: t.project_id,
      title: t.title,
      body: t.body,
      stage: t.stage,
      spec: t.spec,
      branch: t.branch,
      prNumber: t.pr_number,
      prUrl: t.pr_url,
      headSha: t.head_sha,
      previewUrl: t.preview_url,
      deployUrl: t.deploy_url,
      error: t.stage_error,
      docs,
      waiting: this.waiting(t.id),
      specVersion: this.specVersion(t.id),
      createdAt: t.created_at,
      ...(t.pipeline === "v2" ? { pipeline: "v2" as const, stage: V1_STAGE[t.stage as unknown as V2Stage] ?? "implementing", v2Stage: t.stage as unknown as V2Stage } : {}),
    };
  }

  // ------------------------------------------------------------ pipeline v2: the SpecTask runs it

  private specTask(taskId: string) {
    return this.env.TASK.get(this.env.TASK.idFromName(taskId));
  }

  private isV2(t: Pick<CodingTaskRow, "pipeline">): boolean {
    return t.pipeline === "v2";
  }

  /** v1 routes on a v2 task become the matching command (older clients keep working). */
  private async v2Command(t: CodingTaskRow, body: CommandBody): Promise<CodingTask> {
    const r = await this.specTask(t.id).command(body);
    if (r.status === "refused" && r.error) throw new Error(r.error);
    return this.view(await this.task(t.id));
  }

  private async createV2(p: ProjectRow & { coding: ProjectCoding }, input: { title: string; body: string; docs: { name: string; text: string }[] }): Promise<CodingTask> {
    const id = newId("task");
    const now = Date.now();
    const branch = branchFor(id, input.title);
    const docs = input.docs.slice(0, 10);
    await this.env.DB.prepare(
      `INSERT INTO tasks (id, account_id, project_id, title, body, services, estimate_min, estimating, status, position, created_by, created_at, kind, stage, branch, docs, pipeline)
       VALUES (?, ?, ?, ?, ?, '["github"]', 0, 0, 'running', 0, 'user', ?, 'spec_to_pr', 'drafting', ?, ?, 'v2')`,
    )
      .bind(id, this.accountId(), p.id, input.title, input.body, now, branch, JSON.stringify(docs))
      .run();
    const cfg = parseCodingConfig(p.coding_config);
    let autonomy: unknown = null;
    try {
      autonomy = p.autonomy ? JSON.parse(p.autonomy) : null;
    } catch {
      autonomy = null;
    }
    const config: TaskConfig = {
      repo: p.coding.repo!.fullName,
      baseBranch: p.coding.repo!.defaultBranch,
      branch,
      autonomy: parseAutonomy(autonomy),
      deploy: p.coding.deploy.kind === "none" ? "none" : "managed",
      setup: cfg.setup,
      checks: cfg.checks,
      monitorWindowMin: cfg.monitorWindowMin,
    };
    await this.specTask(id).command({ id: `create:${id}`, type: "task.create", task: { id, accountId: this.accountId(), projectId: p.id, title: input.title, body: input.body, docs, config } });
    return this.view(await this.task(id));
  }

  /** Queues a SpecTask's job (idempotent per turn attempt). Built with fresh secrets when sent, like any job. */
  async taskDispatch(input: { taskId: string; target: string; template: TaskJobTemplate }): Promise<{ jobId: string }> {
    const key = `${input.template.turnId}#${input.template.attempt}`;
    const existing = this.sql.exec<JobRow>(`SELECT * FROM coding_jobs WHERE task_id = ? AND turn_key = ?`, input.taskId, key).toArray()[0];
    if (existing) return { jobId: existing.id };
    const jobId = newId("job");
    this.sql.exec(`INSERT INTO coding_jobs (id, task_id, purpose, target, status, created_at, v2, turn_key) VALUES (?, ?, 'v2', ?, 'queued', ?, ?, ?)`, jobId, input.taskId, input.target, Date.now(), JSON.stringify(input.template), key);
    await this.send(this.sql.exec<JobRow>(`SELECT * FROM coding_jobs WHERE id = ?`, jobId).toArray()[0]);
    return { jobId };
  }

  /** Stops a SpecTask's turn wherever its job is (queued or out with a runner). */
  taskCancel(taskId: string, turnId: string): void {
    for (const j of this.sql.exec<JobRow>(`SELECT * FROM coding_jobs WHERE task_id = ? AND status != 'done' AND turn_key LIKE ?`, taskId, `${turnId}#%`).toArray()) {
      if (j.sent_to && j.sent_to !== "cloud") this.runnerSocket(j.sent_to)?.send(JSON.stringify({ type: "cancel", jobId: j.id }));
      this.sql.exec(`UPDATE coding_jobs SET status = 'done', finished_at = ? WHERE id = ?`, Date.now(), j.id);
    }
  }

  /** A v2 task's deploy: the project's target, as v1 runs it; the result goes back as deploy.finished. */
  async taskDeploy(taskId: string, sha: string): Promise<void> {
    await this.env.DB.prepare(`UPDATE tasks SET head_sha = ? WHERE id = ?`).bind(sha, taskId).run();
    const t = await this.task(taskId);
    await this.dispatch(t, "promote");
  }

  private async v2DeployDone(t: CodingTaskRow, ok: boolean, url: string | null, error?: string): Promise<void> {
    await this.specTask(t.id).command({ id: `deploy:${t.id}:${t.head_sha ?? ""}:${Date.now()}`, type: "deploy.finished", ok, url, ...(error ? { error } : {}) });
  }

  private v2Ref(row: JobRow): { jobId: string; turnId: string; attempt: number } {
    const [turnId, attempt] = (row.turn_key ?? "#").split("#");
    return { jobId: row.id, turnId, attempt: Number(attempt) || 1 };
  }

  private async buildV2Job(row: JobRow, t: CodingTaskRow): Promise<CodingJob> {
    const tpl = JSON.parse(row.v2!) as TaskJobTemplate;
    const p = await this.project(t.project_id);
    const repo = p.coding.repo;
    if (!repo) throw new Error("The project has no repository");
    const { token } = await scm(this.env).accessToken(repo.installationId, repo.fullName);
    const base = { jobId: row.id, taskId: t.id, branch: t.branch ?? branchFor(t.id, t.title), repo: { fullName: repo.fullName, cloneUrl: repo.cloneUrl, token, defaultBranch: repo.defaultBranch } };
    if (tpl.op === "prepare") return { ...base, op: "prepare", setup: tpl.setup ?? null };
    if (tpl.op === "verify") return { ...base, op: "verify", checks: tpl.checks ?? null };
    if (tpl.op === "cleanup") return { ...base, op: "cleanup" };
    let llm: JobLlm | null = null;
    if (tpl.driver === "shipwith") {
      // The api connection's key goes with the job when it's sent, never stored with it.
      const resolved = await resolveCodingLLM(this.env, this.accountId(), { model: tpl.llm?.model ?? null, connectionId: tpl.llm?.connectionId ?? null });
      if (!resolved) throw new Error("The shipwith agent runs on a model provider's key: connect one (OpenRouter, Anthropic, OpenAI…) under Settings → Models");
      llm = resolved.job;
    }
    const mcp = tpl.mcp ? await taskMcp(this.env, this.accountId(), t.id, tpl.turnId) : null;
    return { ...base, op: tpl.op, driver: (tpl.driver ?? "claude-code") as AgentJobDriver, model: tpl.model, prompt: tpl.prompt, resume: null, llm, turnId: tpl.turnId, ...(tpl.allowEmpty ? { allowEmpty: true } : {}), ...(tpl.commitMessage ? { commitMessage: tpl.commitMessage } : {}), mcp };
  }

  private async changed(t: Pick<CodingTaskRow, "id" | "project_id">): Promise<void> {
    await this.publish({ type: "coding.updated", projectId: t.project_id, taskId: t.id });
  }

  /** Moves a task to a stage and sets columns with it. Throws if the pipeline doesn't allow it, or the task has moved since `t` was read. */
  private async move(t: CodingTaskRow, stage: CodingStage, patch: StagePatch = {}): Promise<CodingTaskRow> {
    if (!canMove(t.stage, stage)) throw new Error(`[bad_stage] Can't go from ${STAGE_LABELS[t.stage]} to ${STAGE_LABELS[stage]}`);
    const next = await this.tryMove(t, stage, patch);
    if (!next) throw new Error("[conflict] This task moved on in the meantime. Check where it is now, then try again.");
    return next;
  }

  /** The one place a stage is written: only from the stage `t` was read in, so of two callers one wins. Null when it lost. */
  private async tryMove(t: CodingTaskRow, stage: CodingStage, patch: StagePatch = {}): Promise<CodingTaskRow | null> {
    if (!canMove(t.stage, stage)) return null;
    const cols = Object.keys(patch) as (keyof CodingTaskRow)[];
    const sets = ["stage = ?", ...cols.map((c) => `${c} = ?`)];
    const r = await this.env.DB.prepare(`UPDATE tasks SET ${sets.join(", ")} WHERE id = ? AND stage = ?`)
      .bind(stage, ...cols.map((c) => patch[c] ?? null), t.id, t.stage)
      .run();
    if (!r.meta.changes) return null;
    if (stage === "failed") this.setKv(`failed:${t.id}`, t.stage);
    const next = { ...t, ...patch, stage } as CodingTaskRow;
    await this.changed(next);
    await this.notifyStage(next);
    return next;
  }

  /** For what's already true whatever the task was doing (you cancelled it, the PR was merged): if it moves on first, move it from there. */
  private async settle(t: CodingTaskRow, stage: "cancelled" | "merged", patch: StagePatch = {}): Promise<CodingTaskRow> {
    for (;;) {
      const next = await this.tryMove(t, stage, patch);
      if (next) return next;
      if (!canMove(t.stage, stage)) throw new Error(`[bad_stage] Can't go from ${STAGE_LABELS[t.stage]} to ${STAGE_LABELS[stage]}`);
      t = await this.task(t.id);
    }
  }

  /** The stages that wait on a person, or end the pipeline, go to the notification center. */
  private async notifyStage(t: CodingTaskRow): Promise<void> {
    const n =
      t.stage === "spec_review" ? { kind: "coding.review" as const, title: `Spec ready for review: ${t.title}`, body: "Read the spec, edit it if needed, then approve to start the coding agent." }
      : t.stage === "pr_review" ? { kind: "coding.review" as const, title: `Pull request ready: ${t.title}`, body: t.pr_url ?? "" }
      : t.stage === "deployed" ? { kind: "coding.deployed" as const, title: `Deployed: ${t.title}`, body: t.deploy_url ?? "" }
      : t.stage === "failed" ? { kind: "coding.failed" as const, title: `Coding task failed: ${t.title}`, body: t.stage_error ?? "" }
      : null;
    if (!n) return;
    await notify(this.env, this.accountId(), { ...n, link: `/app/project/${t.project_id}`, data: { taskId: t.id, projectId: t.project_id } }, this.publish);
  }

  /** Fails the stage `t` was in. If the task has left it (cancelled, say), there's nothing left to fail. */
  private async fail(t: CodingTaskRow, error: string): Promise<void> {
    await this.tryMove(t, "failed", { stage_error: error.slice(0, 4000) });
  }

  // ------------------------------------------------------------ creating + human gates

  async create(input: { projectId: string; title: string; body: string; docs: { name: string; text: string }[] }): Promise<CodingTask> {
    const p = await this.project(input.projectId);
    if (!p.coding.repo) throw new Error("[no_repo] Pick a GitHub repository for this project first");
    if (p.pipeline === "v2") return this.createV2(p, input);
    if (!p.coding.agent) throw new Error("[no_agent] Pick the coding agent for this project first");
    const id = newId("task");
    const now = Date.now();
    await this.env.DB.prepare(
      `INSERT INTO tasks (id, account_id, project_id, title, body, services, estimate_min, estimating, status, position, created_by, created_at, kind, stage, branch, docs)
       VALUES (?, ?, ?, ?, ?, '["github"]', 0, 0, 'running', 0, 'user', ?, 'spec_to_pr', 'drafting_spec', ?, ?)`,
    )
      .bind(id, this.accountId(), p.id, input.title, input.body, now, branchFor(id, input.title), JSON.stringify(input.docs.slice(0, 10)))
      .run();
    const t = await this.task(id);
    await this.changed(t);
    await this.dispatch(t, "spec");
    return this.view(await this.task(id));
  }

  // ------------------------------------------------------------ the spec as a shared document

  specVersion(taskId: string): number {
    return Number(this.kv(`specv:${taskId}`) ?? 0);
  }

  private bumpSpec(taskId: string): number {
    const v = this.specVersion(taskId) + 1;
    this.setKv(`specv:${taskId}`, String(v));
    return v;
  }

  /**
   * Saves your edits. `baseVersion` is the version you were editing: if the spec changed since
   * (the agent redrafted it, or another tab saved), the save is refused rather than overwriting it.
   */
  async editSpec(taskId: string, spec: string, baseVersion?: number): Promise<CodingTask> {
    const t = await this.task(taskId);
    if (this.isV2(t)) return this.v2Command(t, { type: "spec.edit", spec, baseVersion: baseVersion ?? -1 });
    if (t.stage !== "spec_review") throw new Error("[bad_stage] The spec can only be edited while it's in review");
    if (baseVersion !== undefined && baseVersion !== this.specVersion(t.id)) throw new Error("[conflict] The spec changed since you opened it. Review the latest version, then save again.");
    await this.env.DB.prepare(`UPDATE tasks SET spec = ? WHERE id = ?`).bind(spec, t.id).run();
    this.bumpSpec(t.id);
    await this.changed(t);
    return this.view({ ...t, spec });
  }

  specMessages(taskId: string): SpecMessage[] {
    return this.sql
      .exec<{ seq: number; role: "user" | "agent"; text: string; kind: SpecMessage["kind"]; at: number }>(`SELECT seq, role, text, kind, at FROM spec_messages WHERE task_id = ? ORDER BY seq`, taskId)
      .toArray()
      .map((m) => ({ seq: m.seq, role: m.role, text: m.text, kind: m.kind, at: m.at }));
  }

  private addSpecMessage(taskId: string, role: "user" | "agent", text: string, kind: SpecMessage["kind"]): void {
    this.sql.exec(`INSERT INTO spec_messages (task_id, role, text, kind, at) VALUES (?, ?, ?, ?, ?)`, taskId, role, text.slice(0, 4000), kind, Date.now());
  }

  /**
   * A quick edit by the model (no runner): a rewrite of the selected passage, or of the whole
   * spec. It's returned as a suggestion; the spec only changes when you accept and save it.
   */
  async suggestSpec(taskId: string, input: { instruction: string; selection: { text: string; before?: string; after?: string } | null }): Promise<SpecEditResult> {
    const t = await this.task(taskId);
    if (t.stage !== "spec_review" || !t.spec) throw new Error("[bad_stage] The spec can be edited while it's in review");
    const p = await this.project(t.project_id);
    // The coding agent's api connection (or the account's first one) on its model.
    const resolved = await resolveCodingLLM(this.env, this.accountId(), p.coding.agent ?? { model: null });
    if (!resolved) throw new Error("[no_key] Quick edits run on a model provider's key: connect one (OpenRouter, Anthropic, OpenAI…) in the Marketplace");
    const kind = input.selection ? "selection" : "document";
    this.addSpecMessage(t.id, "user", input.instruction, kind);
    const r = await suggestSpecEdit(resolved.llm, resolved.job.model, { spec: t.spec, instruction: input.instruction, selection: input.selection, title: t.title, repo: p.coding.repo?.fullName ?? "" });
    this.addSpecMessage(t.id, "agent", r.note || (kind === "selection" ? "Suggested a rewrite of the selection." : "Suggested a revision of the spec."), kind);
    await this.changed(t);
    return r.mode === "selection" ? { mode: r.mode, replacement: r.replacement, note: r.note } : { mode: r.mode, spec: r.spec, note: r.note };
  }

  async approve(taskId: string): Promise<CodingTask> {
    const t0 = await this.task(taskId);
    if (this.isV2(t0)) return this.v2Command(t0, { type: t0.stage === ("human_review" as CodingStage) ? "merge.request" : "spec.approve" });
    const t = await this.move(t0, "implementing", { stage_error: null });
    await this.dispatch(t, "build");
    return this.view(await this.task(taskId));
  }

  /** Feedback on the spec (redraft it) or on the PR (another implementation pass). */
  async requestChanges(taskId: string, feedback: string): Promise<CodingTask> {
    const t0 = await this.task(taskId);
    if (this.isV2(t0)) return this.v2Command(t0, { type: (t0.stage as string) === "spec_approval" ? "spec.request_changes" : "pr.request_changes", feedback });
    if (t0.stage !== "spec_review" && t0.stage !== "pr_review") throw new Error("[bad_stage] Changes can be asked for on the spec or the PR");
    const onSpec = t0.stage === "spec_review";
    const t = await this.move(t0, onSpec ? "drafting_spec" : "implementing", { stage_error: null });
    this.setKv(`feedback:${t.id}`, feedback);
    if (onSpec) this.addSpecMessage(t.id, "user", feedback, "redraft");
    await this.dispatch(t, onSpec ? "spec" : "build");
    return this.view(await this.task(taskId));
  }

  async retry(taskId: string): Promise<CodingTask> {
    const t = await this.task(taskId);
    if (this.isV2(t)) return this.v2Command(t, { type: "retry" });
    const failed = (t.stage === "failed" ? this.kv(`failed:${t.id}`) : null) as CodingStage | null;
    if (!failed) throw new Error("[bad_stage] Only a failed task can be retried");
    const purpose: JobPurpose = failed === "drafting_spec" ? "spec" : failed === "implementing" ? "build" : "promote";
    const stage: CodingStage = purpose === "spec" ? "drafting_spec" : purpose === "build" ? "implementing" : "deploying";
    await this.dispatch(await this.move(t, stage, { stage_error: null }), purpose);
    return this.view(await this.task(taskId));
  }

  async cancel(taskId: string): Promise<CodingTask> {
    const t = await this.task(taskId);
    if (this.isV2(t)) return this.v2Command(t, { type: "cancel" });
    if (t.stage !== "cancelled") await this.settle(t, "cancelled");
    for (const j of this.sql.exec<JobRow>(`SELECT * FROM coding_jobs WHERE task_id = ? AND status != 'done'`, t.id).toArray()) {
      if (j.sent_to) this.runnerSocket(j.sent_to)?.send(JSON.stringify({ type: "cancel", jobId: j.id }));
      this.sql.exec(`UPDATE coding_jobs SET status = 'done', finished_at = ? WHERE id = ?`, Date.now(), j.id);
    }
    this.sql.exec(`DELETE FROM deploy_checks WHERE task_id = ?`, t.id);
    await this.env.DB.prepare(`UPDATE tasks SET status = 'cancelled', finished_at = ? WHERE id = ?`).bind(Date.now(), t.id).run();
    return this.view(await this.task(taskId));
  }

  async list(projectId: string): Promise<CodingTask[]> {
    const rows = await this.env.DB.prepare(`SELECT * FROM tasks WHERE account_id = ? AND project_id = ? AND kind = 'spec_to_pr' ORDER BY created_at DESC LIMIT 100`).bind(this.accountId(), projectId).all<CodingTaskRow>();
    return rows.results.map((r) => this.view(r));
  }

  events(taskId: string, limit = 400): CodingEvent[] {
    return this.sql
      .exec<{ seq: number; job_id: string; purpose: JobPurpose; event: string; at: number }>(`SELECT * FROM (SELECT * FROM coding_events WHERE task_id = ? ORDER BY seq DESC LIMIT ?) ORDER BY seq`, taskId, limit)
      .toArray()
      .map((r) => ({ seq: r.seq, jobId: r.job_id, purpose: r.purpose, event: JSON.parse(r.event) as AgentEvent, at: r.at }));
  }

  // ------------------------------------------------------------ jobs

  /** Starts the work for a purpose: a job on the agent's host, or a server-side deploy step. */
  private async dispatch(t: CodingTaskRow, purpose: JobPurpose): Promise<void> {
    const p = await this.project(t.project_id);
    const agent = p.coding.agent;
    if (!agent || !p.coding.repo) return this.fail(t, "The project has no repository or agent set up");
    if (purpose === "preview" || purpose === "promote") {
      const kind = p.coding.deploy.kind;
      if (kind === "none") {
        if (purpose === "promote") await this.move(t, "deployed");
        return;
      }
      if (kind === "vercel") return this.serverDeploy(t, purpose, null);
    }
    const target = agent.host === "cloud" ? "cloud" : `runner:${agent.runnerId ?? "*"}`;
    const jobId = newId("job");
    this.sql.exec(`INSERT INTO coding_jobs (id, task_id, purpose, target, status, created_at) VALUES (?, ?, ?, ?, 'queued', ?)`, jobId, t.id, purpose, target, Date.now());
    await this.send(this.sql.exec<JobRow>(`SELECT * FROM coding_jobs WHERE id = ?`, jobId).toArray()[0]);
  }

  /** Builds the job (fresh tokens) for a queued row and hands it to its host, if one is there. */
  private async send(row: JobRow): Promise<void> {
    const t = await this.task(row.task_id).catch(() => null);
    if (!t || t.stage === "cancelled") return void this.sql.exec(`UPDATE coding_jobs SET status = 'done', finished_at = ? WHERE id = ?`, Date.now(), row.id);
    // Two callers can be sending the same row (a runner says hello while it's being queued), and a
    // cancel can land while it's built: after that wait, only a row that's still queued goes on.
    const queued = () => this.sql.exec(`SELECT 1 FROM coding_jobs WHERE id = ? AND status = 'queued'`, row.id).toArray().length > 0;
    let job: CodingJob;
    try {
      job = row.v2 ? await this.buildV2Job(row, t) : await this.buildJob(row, t);
    } catch (err) {
      if (!queued()) return;
      this.sql.exec(`UPDATE coding_jobs SET status = 'done', finished_at = ? WHERE id = ?`, Date.now(), row.id);
      // Building a v2 job reaches GitHub and the api connection: a failure there is worth a retry of the turn.
      if (row.v2) return void (await this.specTask(t.id).jobResult(this.v2Ref(row), { ok: false, error: (err as Error).message, failure: { reason: "transport_error", message: (err as Error).message, retryable: true } }));
      return this.onFailure(t, row.purpose as JobPurpose, (err as Error).message);
    }
    if (!queued()) return;
    // Marked as sent before it goes out, in the same breath as the check above.
    const now = Date.now();
    if (row.target === "cloud") {
      this.sql.exec(`UPDATE coding_jobs SET status = 'sent', sent_to = 'cloud', sent_at = ?, lease_until = ?, attempts = attempts + 1 WHERE id = ?`, now, now + CLOUD_LEASE_MS, row.id);
      const r = await this.env.COMPUTER.get(this.env.COMPUTER.idFromName(this.accountId()))
        .startCodingJob(this.accountId(), job)
        .catch((err: Error) => ({ accepted: false, error: err.message }));
      if (!r.accepted) {
        if (!this.sentJob(row.id, "cloud")) return; // cancelled while it was starting
        this.sql.exec(`UPDATE coding_jobs SET status = 'done', finished_at = ? WHERE id = ?`, Date.now(), row.id);
        if (row.v2) return void (await this.specTask(t.id).jobResult(this.v2Ref(row), { ok: false, error: r.error ?? "The Computer couldn't start the job" }));
        return this.onFailure(t, row.purpose as JobPurpose, r.error ?? "The Computer couldn't start the job");
      }
    } else {
      const agentJob = job.op === "spec" || job.op === "build" || job.op === "review" || job.op === "rebase" ? job : null;
      // A job on a non-OpenRouter connection needs a runner that builds its client by driver (protocol 4); v2 jobs need 5.
      const minProtocol = row.v2 ? V2_RUNNER_PROTOCOL : agentJob?.llm?.driver && agentJob.llm.driver !== "openrouter" ? 4 : 0;
      const ws = this.pickRunner(row.target.slice("runner:".length), agentJob ? agentJob.driver : null, minProtocol);
      if (!ws) return void (await this.changed(t)); // stays queued until a runner connects
      this.sql.exec(`UPDATE coding_jobs SET status = 'sent', sent_to = ?, sent_at = ?, lease_until = ?, attempts = attempts + 1 WHERE id = ?`, ws.runnerId, now, now + LEASE_MS, row.id);
      ws.ws.send(JSON.stringify({ type: "job", job }));
    }
    await this.armAlarm();
    await this.changed(t);
  }

  private async buildJob(row: JobRow, t: CodingTaskRow): Promise<CodingJob> {
    const p = await this.project(t.project_id);
    const repo = p.coding.repo!;
    const agent = p.coding.agent!;
    const source = scm(this.env);
    // A token for this repository only (contents + pull requests), valid about an hour.
    const { token } = await source.accessToken(repo.installationId, repo.fullName);
    const base = { jobId: row.id, taskId: t.id, branch: t.branch ?? branchFor(t.id, t.title), repo: { fullName: repo.fullName, cloneUrl: repo.cloneUrl, token, defaultBranch: repo.defaultBranch } };
    const feedback = this.kv(`feedback:${t.id}`);
    // Our own agent (API keys): the project's api connection goes with the job, never stored with it.
    let llm: JobLlm | null = null;
    if ((row.purpose === "spec" || row.purpose === "build") && agent.driver === "shipwith") {
      const resolved = await resolveCodingLLM(this.env, this.accountId(), agent);
      if (!resolved) throw new Error("The shipwith agent runs on a model provider's key: connect one (OpenRouter, Anthropic, OpenAI…) under Connect apps");
      llm = resolved.job;
    }
    if (row.purpose === "spec") {
      let docs: { name: string; text: string }[] = [];
      try {
        docs = JSON.parse(t.docs || "[]");
      } catch {
        docs = [];
      }
      return { ...base, op: "spec", driver: agent.driver, model: agent.model, resume: t.agent_session, llm, prompt: specPrompt({ repo: repo.fullName, title: t.title, body: t.body, docs, feedback, previous: t.spec }) };
    }
    if (row.purpose === "build") {
      if (!t.spec) throw new Error("There's no approved spec to build");
      return { ...base, op: "build", driver: agent.driver, model: agent.model, resume: t.agent_session, llm, prompt: buildPrompt(t.spec, feedback), commitMessage: `${t.title}\n\nImplements the approved spec (shipwith task ${t.id}).` };
    }
    const ref = t.head_sha;
    if (!ref) throw new Error("Nothing to deploy yet");
    if (p.coding.deploy.kind === "shipwith-cloudflare") return { ...base, op: "artifact", ref };
    const cf = await cloudflareConnector(this.env, this.accountId());
    if (!cf) throw new Error("Connect your Cloudflare account first");
    if (!cf.apiToken && agent.host === "cloud") throw new Error("Cloud agents deploy with a Cloudflare API token; a wrangler login only exists on your runner's machine");
    return {
      ...base,
      op: "deploy",
      ref,
      mode: row.purpose === "preview" ? "preview" : "promote",
      app: { slug: p.coding.appSlug ?? appSlug(repo.fullName), repo: repo.fullName },
      prNumber: t.pr_number,
      previewUrl: t.preview_url,
      vars: await backendVars(this.env, this.accountId(), p.supabase_ref),
      cloudflare: cf,
    };
  }

  /** The job, if it's out with this sender right now (anything else is stale or not theirs). */
  private sentJob(jobId: string, from: JobSender): JobRow | null {
    const row = this.sql.exec<JobRow>(`SELECT * FROM coding_jobs WHERE id = ?`, jobId).toArray()[0];
    if (!row || row.status !== "sent") return null;
    if (from === "cloud" ? row.sent_to !== "cloud" : row.sent_to !== from.runner || !row.target.startsWith("runner:")) return null;
    return row;
  }

  async jobEvent(jobId: string, event: AgentEvent, from: JobSender): Promise<void> {
    const row = this.sentJob(jobId, from);
    if (!row) return;
    // Signs of life extend the lease; past the cap the events are dropped (the job carries on).
    // Drafts don't count: a long reply streams hundreds of them.
    this.sql.exec(`UPDATE coding_jobs SET lease_until = ?, event_count = event_count + ? WHERE id = ?`, Date.now() + (from === "cloud" ? CLOUD_LEASE_MS : LEASE_MS), isDraft(event) ? 0 : 1, jobId);
    if (row.v2) return this.specTask(row.task_id).jobEvent(this.v2Ref(row), event);
    if (row.event_count >= RUNNER_LIMITS.eventsPerJob) return;
    const at = Date.now();
    let seq = 0;
    if (!isEphemeral(event)) {
      this.sql.exec(`INSERT INTO coding_events (task_id, job_id, purpose, event, at) VALUES (?, ?, ?, ?, ?)`, row.task_id, jobId, row.purpose, JSON.stringify(event), at);
      seq = this.sql.exec<{ s: number }>(`SELECT last_insert_rowid() AS s`).toArray()[0].s;
    }
    await this.publish({ type: "coding.event", taskId: row.task_id, event: { seq, jobId, purpose: row.purpose as JobPurpose, event, at } });
  }

  async jobResult(jobId: string, result: JobResult, from: JobSender): Promise<void> {
    const row = this.sentJob(jobId, from);
    if (!row) return;
    this.sql.exec(`UPDATE coding_jobs SET status = 'done', finished_at = ? WHERE id = ?`, Date.now(), jobId);
    if (row.v2) return void (await this.specTask(row.task_id).jobResult(this.v2Ref(row), result));
    const t = await this.task(row.task_id).catch(() => null);
    if (!t || t.stage === "cancelled") return; // the task (or its project) was deleted meanwhile
    if (!result.ok) return this.onFailure(t, row.purpose as JobPurpose, result.error ?? "The job failed");
    try {
      if (row.purpose === "spec") {
        this.setKv(`feedback:${t.id}`, null);
        this.bumpSpec(t.id);
        if (t.spec) this.addSpecMessage(t.id, "agent", "Redrafted the spec after reading the repository.", "redraft");
        await this.move(t, "spec_review", { spec: result.text ?? "", agent_session: result.sessionId ?? t.agent_session, stage_error: null });
      } else if (row.purpose === "build") await this.built(t, result);
      else {
        let artifact: BuildArtifact | null = result.artifact ?? null;
        if (result.artifactKey) {
          if (!result.artifactKey.startsWith(`coding-artifacts/${this.accountId()}/`)) throw new Error("That build belongs to another account");
          const obj = await this.env.FILES.get(result.artifactKey);
          artifact = obj ? ((await obj.json()) as BuildArtifact) : null;
          await this.env.FILES.delete(result.artifactKey);
        }
        if (artifact) await this.serverDeploy(t, row.purpose as JobPurpose, artifact);
        else if (result.deploy) await this.recordDeploy(t, row.purpose as JobPurpose, result.deploy);
        else throw new Error("The host returned no build");
      }
    } catch (err) {
      await this.onFailure(await this.task(t.id), row.purpose as JobPurpose, (err as Error).message);
    }
  }

  private async onFailure(t: CodingTaskRow, purpose: JobPurpose, error: string): Promise<void> {
    if (this.isV2(t)) return purpose === "promote" ? this.v2DeployDone(t, false, null, error) : undefined;
    if (purpose === "preview") {
      // A failed preview doesn't block the review; it's noted on the task.
      await this.env.DB.prepare(`UPDATE tasks SET stage_error = ? WHERE id = ?`).bind(`Preview failed: ${error}`.slice(0, 4000), t.id).run();
      return this.changed(t);
    }
    if (t.stage === "failed" || t.stage === "cancelled" || t.stage === "deployed") return;
    await this.fail(t, error);
  }

  /** The implementation is pushed: open (or update) the PR, then deploy its preview. */
  private async built(t: CodingTaskRow, result: JobResult): Promise<void> {
    const p = await this.project(t.project_id);
    const repo = p.coding.repo!;
    const source = scm(this.env);
    this.setKv(`feedback:${t.id}`, null);
    const summary = result.text?.trim() || "Implemented the spec.";
    let pr = { number: t.pr_number, url: t.pr_url };
    if (!t.pr_number) {
      const agent = p.coding.agent ? DRIVER_LABELS[p.coding.agent.driver] : "shipwith";
      const body = `${summary}\n\n<details><summary>Approved spec</summary>\n\n${t.spec ?? ""}\n\n</details>\n\n---\nOpened by shipwith (${agent}, ${result.changedFiles ?? "?"} files changed). Review and merge here; shipwith deploys after the merge.`;
      const opened = await source.openPullRequest({ installationId: repo.installationId, repo: repo.fullName, head: t.branch!, base: repo.defaultBranch, title: t.title, body });
      pr = { number: opened.number, url: opened.url };
    } else {
      await source.comment(repo.installationId, repo.fullName, t.pr_number, `shipwith pushed an update:\n\n${summary}`).catch(() => {});
    }
    const next = await this.move(t, "pr_review", { pr_number: pr.number, pr_url: pr.url, head_sha: result.sha ?? t.head_sha, agent_session: result.sessionId ?? t.agent_session, stage_error: null });
    await this.dispatch(next, "preview");
  }

  // ------------------------------------------------------------ deploys

  private async serverDeploy(t: CodingTaskRow, purpose: JobPurpose, artifact: BuildArtifact | null): Promise<void> {
    const p = await this.project(t.project_id);
    const repo = p.coding.repo!;
    const target = await serverTarget(this.env, this.accountId(), p.coding.deploy.kind as "shipwith-cloudflare" | "vercel");
    const ctx = { app: { slug: p.coding.appSlug ?? appSlug(repo.fullName), repo: repo.fullName }, branch: t.branch ?? "", sha: t.head_sha ?? "", prNumber: t.pr_number, artifact, vars: await backendVars(this.env, this.accountId(), p.supabase_ref) };
    let res: DeployResult;
    try {
      res = purpose === "preview" ? await target.preview(ctx) : await target.promote(ctx);
    } catch (err) {
      return this.onFailure(t, purpose, (err as Error).message);
    }
    if (res.status === "building") {
      const until = this.sql.exec<{ until: number }>(`SELECT until FROM deploy_checks WHERE task_id = ? AND purpose = ?`, t.id, purpose).toArray()[0]?.until ?? Date.now() + VERCEL_MAX_MS;
      if (Date.now() > until) return this.onFailure(t, purpose, "The deployment didn't finish within 30 minutes");
      this.sql.exec(`INSERT INTO deploy_checks (task_id, purpose, next_at, until) VALUES (?, ?, ?, ?) ON CONFLICT(task_id, purpose) DO UPDATE SET next_at = excluded.next_at`, t.id, purpose, Date.now() + VERCEL_POLL_MS, until);
      await this.armAlarm();
      return this.changed(t);
    }
    this.sql.exec(`DELETE FROM deploy_checks WHERE task_id = ? AND purpose = ?`, t.id, purpose);
    await this.recordDeploy(t, purpose, res);
  }

  private async recordDeploy(t: CodingTaskRow, purpose: JobPurpose, res: DeployResult): Promise<void> {
    if (res.status === "failed") return this.onFailure(t, purpose, res.detail ?? "The deployment failed");
    if (this.isV2(t)) return purpose === "promote" ? this.v2DeployDone(t, true, res.url ?? null) : undefined;
    if (purpose === "preview") {
      await this.env.DB.prepare(`UPDATE tasks SET preview_url = ? WHERE id = ?`).bind(res.url, t.id).run();
      const p = await this.project(t.project_id);
      if (res.url && t.pr_number && p.coding.repo) await scm(this.env).comment(p.coding.repo.installationId, p.coding.repo.fullName, t.pr_number, `Preview: ${res.url}`).catch(() => {});
      return this.changed(t);
    }
    await this.move(t, "deployed", { deploy_url: res.url, stage_error: null });
    await this.env.DB.prepare(`UPDATE tasks SET status = 'done', finished_at = ? WHERE id = ?`).bind(Date.now(), t.id).run();
  }

  /** The alarm wakes for the next deploy poll or the next job lease to expire, whichever is first. */
  private async armAlarm(): Promise<void> {
    const next = this.sql
      .exec<{ n: number | null }>(`SELECT MIN(n) AS n FROM (SELECT MIN(next_at) AS n FROM deploy_checks UNION ALL SELECT MIN(lease_until) FROM coding_jobs WHERE status = 'sent' UNION ALL SELECT MIN(lease_until) FROM chat_jobs WHERE status = 'sent')`)
      .toArray()[0]?.n;
    if (!next) return;
    const cur = await this.ctx.storage.getAlarm();
    if (!cur || cur > next) await this.ctx.storage.setAlarm(next);
  }

  /** Polls deployments that were still building (Vercel), and reclaims jobs whose host went quiet. */
  async alarm(): Promise<void> {
    const due = this.sql.exec<{ task_id: string; purpose: JobPurpose }>(`SELECT task_id, purpose FROM deploy_checks WHERE next_at <= ?`, Date.now()).toArray();
    for (const d of due) {
      const t = await this.task(d.task_id).catch(() => null);
      if (!t) this.sql.exec(`DELETE FROM deploy_checks WHERE task_id = ?`, d.task_id);
      // One task's trouble (it moved on while the deploy was checked) mustn't hold up the others or the leases.
      else await this.serverDeploy(t, d.purpose, null).catch((err) => console.error("deploy check failed", d.task_id, err));
    }
    await this.reclaimExpired();
    await this.armAlarm();
  }

  /**
   * Jobs whose lease ran out (the runner vanished, the Computer was evicted) go back in the queue
   * and are sent again; after MAX_ATTEMPTS tries or JOB_DEADLINE_MS the task fails with a notice.
   */
  async reclaimExpired(now = Date.now()): Promise<number> {
    this.sql.exec(`DELETE FROM chat_jobs WHERE status = 'done' AND created_at < ?`, now - 86_400_000);
    for (const j of this.sql.exec<ChatJobRow>(`SELECT * FROM chat_jobs WHERE status = 'sent' AND lease_until <= ?`, now).toArray()) {
      this.runnerSocket(j.runner_id)?.send(JSON.stringify({ type: "cancel", jobId: j.id }));
      await this.endChat(j, { ok: false, error: "Your runner stopped responding. Check that `npx shipwith@latest runner` is still running, then send your message again." });
    }
    const expired = this.sql.exec<JobRow>(`SELECT * FROM coding_jobs WHERE status = 'sent' AND lease_until IS NOT NULL AND lease_until <= ?`, now).toArray();
    for (const j of expired) {
      const t = await this.task(j.task_id).catch(() => null);
      // It may have finished, or shown a sign of life, while an earlier one was handled.
      if (!this.sql.exec(`SELECT 1 FROM coding_jobs WHERE id = ? AND status = 'sent' AND lease_until <= ?`, j.id, now).toArray().length) continue;
      if (j.sent_to && j.sent_to !== "cloud") this.runnerSocket(j.sent_to)?.send(JSON.stringify({ type: "cancel", jobId: j.id }));
      if (!t || j.attempts >= MAX_ATTEMPTS || now - j.created_at > JOB_DEADLINE_MS) {
        this.sql.exec(`UPDATE coding_jobs SET status = 'done', finished_at = ?, lease_until = NULL WHERE id = ?`, now, j.id);
        const error = j.target === "cloud" ? "The cloud agent stopped responding." : "Your runner stopped responding. Check that `npx shipwith@latest runner` is still running, then retry.";
        if (t && j.v2) await this.specTask(t.id).jobResult(this.v2Ref(j), { ok: false, error, failure: { reason: "transport_error", message: error, retryable: true } });
        else if (t) await this.onFailure(t, j.purpose as JobPurpose, error);
        continue;
      }
      this.sql.exec(`UPDATE coding_jobs SET status = 'queued', sent_to = NULL, lease_until = NULL WHERE id = ?`, j.id);
      await this.send({ ...j, status: "queued", sent_to: null, lease_until: null });
    }
    return expired.length;
  }

  // ------------------------------------------------------------ source control events

  async scmEvent(ev: ScmEvent): Promise<void> {
    if (ev.type === "pr.poke") return this.v2Poke(ev);
    if (ev.type !== "pr.closed" && ev.type !== "pr.review") return;
    const t = await this.env.DB.prepare(
      `SELECT t.* FROM tasks t JOIN projects p ON p.id = t.project_id
       WHERE t.account_id = ? AND t.kind = 'spec_to_pr' AND t.pr_number = ? AND json_extract(p.repo, '$.fullName') = ? ORDER BY t.created_at DESC LIMIT 1`,
    )
      .bind(this.accountId(), ev.number, ev.repo)
      .first<CodingTaskRow>();
    if (!t) return;
    if (this.isV2(t)) {
      // The SpecTask reads the PR itself (reviews and comments go through its watch, attributed and filtered there).
      const body: CommandBody = ev.type === "pr.closed" ? { type: "scm.pr_closed", merged: ev.merged, mergeSha: ev.mergeSha } : { type: "scm.review", state: ev.state, body: ev.body, reviewer: ev.reviewer, association: ev.association };
      await this.specTask(t.id).command(body);
      return;
    }
    if (ev.type === "pr.review") {
      if (ev.state !== "changes_requested" || t.stage !== "pr_review" || !ev.body.trim()) return;
      // Review text becomes instructions for the agent: only people with write access may give them.
      if (!TRUSTED_REVIEWERS.has(ev.association)) {
        const repo = (await this.project(t.project_id)).coding.repo;
        if (repo && t.pr_number) {
          await scm(this.env)
            .comment(repo.installationId, repo.fullName, t.pr_number, `shipwith ignored the requested changes from @${ev.reviewer || "someone"}: only the repository's owners, members and collaborators can direct the agent.`)
            .catch(() => {});
        }
        return;
      }
      await this.requestChanges(t.id, ev.body);
      return;
    }
    if (t.stage !== "pr_review" && t.stage !== "implementing") return;
    if (!ev.merged) {
      await this.cancel(t.id);
      return;
    }
    const merged = await this.settle(t, "merged", { head_sha: ev.mergeSha ?? t.head_sha });
    const p = await this.project(t.project_id);
    if (p.coding.deploy.kind === "none") {
      await this.move(merged, "deployed");
      await this.env.DB.prepare(`UPDATE tasks SET status = 'done', finished_at = ? WHERE id = ?`).bind(Date.now(), t.id).run();
      return;
    }
    await this.dispatch(await this.move(merged, "deploying"), "promote");
  }

  /** Checks, pushes and comments on a v2 task's PR: the task re-reads it now instead of at its next tick. */
  private async v2Poke(ev: Extract<ScmEvent, { type: "pr.poke" }>): Promise<void> {
    const nums = ev.numbers.filter((n) => Number.isInteger(n)).slice(0, 10);
    const where = [...(nums.length ? [`t.pr_number IN (${nums.map(() => "?").join(",")})`] : []), ...(ev.sha ? ["t.head_sha = ?"] : [])];
    if (!where.length) return;
    const rows = await this.env.DB.prepare(
      `SELECT t.id FROM tasks t JOIN projects p ON p.id = t.project_id
       WHERE t.account_id = ? AND t.kind = 'spec_to_pr' AND t.pipeline = 'v2' AND t.status = 'running' AND json_extract(p.repo, '$.fullName') = ? AND (${where.join(" OR ")}) LIMIT 10`,
    )
      .bind(this.accountId(), ev.repo, ...nums, ...(ev.sha ? [ev.sha] : []))
      .all<{ id: string }>();
    for (const r of rows.results ?? []) await this.specTask(r.id).command({ type: "scm.poke", reason: ev.reason });
  }

  // ------------------------------------------------------------ runners

  private runnerSockets() {
    return this.ctx
      .getWebSockets("runner")
      .map((ws) => ({ ws, a: ws.deserializeAttachment() as RunnerAttachment | null }))
      .filter((x) => x.a?.runner && x.a.ready)
      .map((x) => ({ ws: x.ws, runnerId: x.a!.runnerId, drivers: x.a!.drivers, protocol: x.a!.protocol ?? MIN_RUNNER_PROTOCOL }));
  }

  private runnerSocket(runnerId: string): WebSocket | null {
    return this.runnerSockets().find((r) => r.runnerId === runnerId)?.ws ?? null;
  }

  private pickRunner(want: string, driver: string | null, minProtocol = 0) {
    const all = this.runnerSockets().filter((r) => (!driver || r.drivers.includes(driver)) && r.protocol >= minProtocol);
    return (want === "*" ? all[0] : all.find((r) => r.runnerId === want)) ?? null;
  }

  /** True if the job is out with this runner now (artifact uploads are only accepted then). */
  jobSentTo(jobId: string, runnerId: string): boolean {
    return !!this.sentJob(jobId, { runner: runnerId });
  }

  /** A message from a runner socket, already parsed and checked (parseRunnerMessage). */
  async runnerMessage(ws: WebSocket, m: RunnerMessage): Promise<void> {
    const a = ws.deserializeAttachment() as RunnerAttachment | null;
    if (!a?.runner) return;
    if (m.type === "hello") return this.runnerHello(ws, a, m);
    if (!a.ready) return;
    const from = { runner: a.runnerId };
    if (m.type === "heartbeat") return this.extendLeases(a.runnerId, m.active);
    if (m.type === "status") return this.runnerStatus(ws, a, m.agents);
    if (m.type === "event" || m.type === "result") {
      const chat = this.chatJob(m.jobId, a.runnerId);
      if (chat) return m.type === "event" ? this.chatEvent(chat, m.event) : this.endChat(chat, m.result);
    }
    if (m.type === "event") return this.jobEvent(m.jobId, m.event, from);
    if (m.type === "result") return this.jobResult(m.jobId, m.result, from);
  }

  private extendLeases(runnerId: string, active: string[]): void {
    if (!active.length) return;
    this.sql.exec(`UPDATE coding_jobs SET lease_until = ? WHERE status = 'sent' AND sent_to = ? AND id IN (${active.map(() => "?").join(",")})`, Date.now() + LEASE_MS, runnerId, ...active);
    this.sql.exec(`UPDATE chat_jobs SET lease_until = ? WHERE status = 'sent' AND runner_id = ? AND id IN (${active.map(() => "?").join(",")})`, Date.now() + LEASE_MS, runnerId, ...active);
  }

  private async runnerHello(ws: WebSocket, a: RunnerAttachment, m: Extract<RunnerMessage, { type: "hello" }>): Promise<void> {
    if (m.protocol < MIN_RUNNER_PROTOCOL || m.protocol > RUNNER_PROTOCOL) {
      const message = "This shipwith CLI is out of date. Run: npx shipwith@latest runner";
      ws.send(JSON.stringify({ type: "update", message }));
      ws.close(4426, message);
      return;
    }
    ws.serializeAttachment({ runner: true, runnerId: a.runnerId, drivers: usableAgents(m.agents), ready: true, protocol: m.protocol } satisfies RunnerAttachment);
    this.sql.exec(
      `INSERT INTO runners (id, name, platform, drivers, agents, connected, last_seen) VALUES (?, ?, ?, ?, ?, 1, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, platform = excluded.platform, drivers = excluded.drivers, agents = excluded.agents, connected = 1, last_seen = excluded.last_seen`,
      a.runnerId,
      m.name,
      m.platform,
      JSON.stringify(m.drivers),
      JSON.stringify(m.agents),
      Date.now(),
    );
    await this.publish({ type: "runners.updated" });
    await this.syncConnections();
    // Jobs it still holds keep going; jobs we sent that it no longer has (it restarted) go back in the queue.
    const held = new Set(m.active);
    this.extendLeases(a.runnerId, m.active);
    for (const j of this.sql.exec<JobRow>(`SELECT * FROM coding_jobs WHERE status = 'sent' AND sent_to = ?`, a.runnerId).toArray()) {
      if (!held.has(j.id)) this.sql.exec(`UPDATE coding_jobs SET status = 'queued', sent_to = NULL, lease_until = NULL WHERE id = ?`, j.id);
    }
    // A chat reply isn't resent (the person may have moved on): it ends with what happened.
    for (const j of this.sql.exec<ChatJobRow>(`SELECT * FROM chat_jobs WHERE status = 'sent' AND runner_id = ?`, a.runnerId).toArray()) {
      if (!held.has(j.id)) await this.endChat(j, { ok: false, error: "Your runner restarted before it finished replying. Send your message again." });
    }
    // Hand over the jobs that were waiting for a runner.
    const waiting = this.sql.exec<JobRow>(`SELECT * FROM coding_jobs WHERE status = 'queued' AND target IN (?, 'runner:*') ORDER BY created_at`, `runner:${a.runnerId}`).toArray();
    for (const j of waiting) await this.send(j);
    await this.armAlarm();
  }

  /** Protocol v4: the runner's agents changed (a sign-in, an update) or it answered a probe. */
  private async runnerStatus(ws: WebSocket, a: RunnerAttachment, agents: RunnerAgent[]): Promise<void> {
    ws.serializeAttachment({ ...a, drivers: usableAgents(agents) } satisfies RunnerAttachment);
    this.sql.exec(`UPDATE runners SET drivers = ?, agents = ?, last_seen = ? WHERE id = ?`, JSON.stringify(knownDrivers(agents)), JSON.stringify(agents), Date.now(), a.runnerId);
    await this.publish({ type: "runners.updated" });
    await this.syncConnections();
    // A newly signed-in agent can take the jobs that were waiting for it.
    const waiting = this.sql.exec<JobRow>(`SELECT * FROM coding_jobs WHERE status = 'queued' AND target IN (?, 'runner:*') ORDER BY created_at`, `runner:${a.runnerId}`).toArray();
    for (const j of waiting) await this.send(j);
  }

  /** Agent connections follow what the runners report (D1 is the account-wide view). */
  private async syncConnections(): Promise<void> {
    await syncAgentConnections(this.env, this.accountId(), this.runners()).catch((err) => console.error("connection sync failed", err));
  }

  /** Asks every connected runner to probe again; v4 answers with `status`, v3 with a new hello. */
  probeRunners(ids?: string[]): void {
    for (const r of this.runnerSockets()) r.ws.send(JSON.stringify({ type: "probe", ...(ids?.length ? { ids } : {}) }));
  }

  /** A runner dropped: its jobs keep their leases (it may be back in seconds); the alarm reclaims them if not. */
  async runnerClosed(ws: WebSocket): Promise<void> {
    const a = ws.deserializeAttachment() as RunnerAttachment | null;
    if (!a?.runner) return;
    if (this.runnerSockets().some((r) => r.runnerId === a.runnerId && r.ws !== ws)) return;
    this.sql.exec(`UPDATE runners SET connected = 0, last_seen = ? WHERE id = ?`, Date.now(), a.runnerId);
    await this.armAlarm();
    await this.publish({ type: "runners.updated" });
    await this.syncConnections();
  }

  runners(): RunnerInfo[] {
    const live = new Set(this.runnerSockets().map((r) => r.runnerId));
    const chat = new Set(this.runnerSockets().filter((r) => r.protocol >= 3).map((r) => r.runnerId));
    return this.sql
      .exec<{ id: string; name: string; platform: string; drivers: string; agents: string | null; last_seen: number }>(`SELECT * FROM runners ORDER BY last_seen DESC`)
      .toArray()
      .map((r) => ({ id: r.id, name: r.name, platform: r.platform, drivers: JSON.parse(r.drivers), agents: r.agents ? JSON.parse(r.agents) : [], connected: live.has(r.id), lastSeen: r.last_seen, chat: chat.has(r.id) }));
  }

  /** Revoked: close its connection now and put its jobs back in the queue for another runner. */
  async forgetRunner(runnerId: string): Promise<void> {
    for (const ws of this.ctx.getWebSockets("runner")) {
      const a = ws.deserializeAttachment() as RunnerAttachment | null;
      if (a?.runnerId !== runnerId) continue;
      ws.send(JSON.stringify({ type: "revoked", message: "This runner was removed from shipwith" }));
      ws.close(4401, "This runner was removed");
    }
    this.sql.exec(`DELETE FROM runners WHERE id = ?`, runnerId);
    this.sql.exec(`UPDATE coding_jobs SET status = 'queued', sent_to = NULL, lease_until = NULL WHERE status = 'sent' AND sent_to = ?`, runnerId);
    for (const j of this.sql.exec<ChatJobRow>(`SELECT * FROM chat_jobs WHERE status = 'sent' AND runner_id = ?`, runnerId).toArray()) {
      await this.endChat(j, { ok: false, error: "This runner was removed from shipwith." });
    }
    await this.publish({ type: "runners.updated" });
  }

  // ------------------------------------------------------------ chat turns (bots on a plan)

  /** Forwards to a bot, one at a time per job, so its events arrive in order. */
  private chatChains = new Map<string, Promise<unknown>>();

  /**
   * Sends a chat turn to a connected runner whose agent is signed in (the one that answered last
   * time, if it's still there, so the agent's session resumes). Says why when there's none.
   */
  async sendChat(job: ChatJob, preferRunner: string | null): Promise<{ runnerId: string } | { error: "no_runner" | "update_runner" }> {
    const able = this.runnerSockets().filter((r) => r.drivers.includes(job.driver));
    const fit = able.filter((r) => r.protocol >= 3);
    const pick = fit.find((r) => r.runnerId === preferRunner) ?? fit[0];
    if (!pick) return { error: able.length ? "update_runner" : "no_runner" };
    // The agent's session lives on the machine that answered last; elsewhere it starts afresh.
    pick.ws.send(JSON.stringify({ type: "chat", job: pick.runnerId === preferRunner ? job : { ...job, resume: null } }));
    const now = Date.now();
    this.sql.exec(`INSERT INTO chat_jobs (id, bot_id, runner_id, status, created_at, lease_until) VALUES (?, ?, ?, 'sent', ?, ?)`, job.jobId, job.botId, pick.runnerId, now, now + LEASE_MS);
    await this.armAlarm();
    return { runnerId: pick.runnerId };
  }

  /** Stops a chat turn (the run was cancelled or timed out). The bot already knows. */
  cancelChat(jobId: string): void {
    const j = this.sql.exec<ChatJobRow>(`SELECT * FROM chat_jobs WHERE id = ? AND status = 'sent'`, jobId).toArray()[0];
    if (!j) return;
    this.runnerSocket(j.runner_id)?.send(JSON.stringify({ type: "cancel", jobId }));
    this.sql.exec(`UPDATE chat_jobs SET status = 'done', lease_until = NULL WHERE id = ?`, jobId);
  }

  /**
   * Stops a chat turn the user steered (a new message mid-reply). Unlike cancelChat the job stays
   * out, so the runner's result, with what the agent had written so far, still reaches the bot.
   */
  interruptChat(jobId: string): void {
    const j = this.sql.exec<ChatJobRow>(`SELECT * FROM chat_jobs WHERE id = ? AND status = 'sent'`, jobId).toArray()[0];
    if (j) this.runnerSocket(j.runner_id)?.send(JSON.stringify({ type: "cancel", jobId }));
  }

  /** The chat job, if it's out with this runner now. */
  private chatJob(jobId: string, runnerId: string): ChatJobRow | null {
    const j = this.sql.exec<ChatJobRow>(`SELECT * FROM chat_jobs WHERE id = ?`, jobId).toArray()[0];
    return j && j.status === "sent" && j.runner_id === runnerId ? j : null;
  }

  private forwardChat(j: ChatJobRow, call: (bot: ReturnType<Env["BOT"]["get"]>) => Promise<unknown>): Promise<void> {
    const bot = this.env.BOT.get(this.env.BOT.idFromName(j.bot_id));
    const next = (this.chatChains.get(j.id) ?? Promise.resolve()).then(() => call(bot)).catch((err) => console.error("chat forward", err));
    this.chatChains.set(j.id, next);
    return next.then(() => {
      if (this.chatChains.get(j.id) === next) this.chatChains.delete(j.id);
    });
  }

  private async chatEvent(j: ChatJobRow, event: AgentEvent): Promise<void> {
    this.sql.exec(`UPDATE chat_jobs SET lease_until = ? WHERE id = ?`, Date.now() + LEASE_MS, j.id);
    if (event.type === "output.delta") return; // the transcript keeps a tool's final output, not its stream
    // The reply so far goes straight to the chat; the bot only records finished messages.
    if (isDraft(event)) return void (await this.publish({ type: "message.draft", botId: j.bot_id, id: event.id, text: event.text }));
    await this.forwardChat(j, (bot) => bot.chatEvent(j.id, event));
  }

  private async endChat(j: ChatJobRow, result: JobResult): Promise<void> {
    this.sql.exec(`UPDATE chat_jobs SET status = 'done', lease_until = NULL WHERE id = ?`, j.id);
    await this.forwardChat(j, (bot) => bot.chatResult(j.id, result));
  }
}
