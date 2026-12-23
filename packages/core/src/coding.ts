// Spec → PR → deploy: the coding pipeline's stages, the jobs the server sends to wherever the agent
// runs (the user's own machine through the shipwith CLI runner, or their cloud Computer), and the
// one function both hosts run for a job. The server keeps the state machine (AccountHub) and does
// what needs our credentials (opening the PR, managed deploys); hosts do what needs the code.
import { AGENT_MCP_SERVER, collectTurn, throttleDrafts, type AgentEvent, type DriverId, type DriverRegistry, type DriverStatus, type JobLlm, type RunFailure } from "./adapters/agent";
import type { AgentProbe } from "./runtime/types";
import { buildArtifact } from "./adapters/build";
import type { BuildArtifact, DeployApp, DeployKind, DeployResult } from "./adapters/deploy";
import { cloudflareAccount } from "./adapters/deploy/cloudflare";
import { shq, type ProcessHost } from "./adapters/process";
import { redact } from "./runtime/failure";
import type { CheckResult, CheckSpec } from "./pipeline/types";

export type CodingStage = "drafting_spec" | "spec_review" | "implementing" | "pr_review" | "merged" | "deploying" | "deployed" | "failed" | "cancelled";

export const STAGE_LABELS: Record<CodingStage, string> = {
  drafting_spec: "Writing spec",
  spec_review: "Spec review",
  implementing: "Implementing",
  pr_review: "PR review",
  merged: "Merged",
  deploying: "Deploying",
  deployed: "Deployed",
  failed: "Failed",
  cancelled: "Cancelled",
};

/** Which stage can follow which. Anything not listed is refused. */
const NEXT: Record<CodingStage, CodingStage[]> = {
  drafting_spec: ["spec_review", "failed", "cancelled"],
  spec_review: ["drafting_spec", "implementing", "cancelled"],
  // "merged": someone merged the PR while the agent was still working on requested changes.
  implementing: ["pr_review", "merged", "failed", "cancelled"],
  pr_review: ["implementing", "merged", "cancelled"],
  merged: ["deploying", "deployed"],
  deploying: ["deployed", "failed"],
  deployed: [],
  // A failed step can be retried from the stage that failed.
  failed: ["drafting_spec", "implementing", "deploying", "cancelled"],
  cancelled: [],
};

export const canMove = (from: CodingStage, to: CodingStage) => NEXT[from].includes(to);
export const ACTIVE_STAGES: CodingStage[] = ["drafting_spec", "implementing", "deploying"];

export type AgentHost = "cloud" | "local";

export interface JobRepo {
  fullName: string;
  /** Plain clone URL: the token never goes in a URL or on a command line. */
  cloneUrl: string;
  /** A token for this repository only (about an hour), handed to git through a credential helper. */
  token: string;
  defaultBranch: string;
}

interface JobBase {
  jobId: string;
  taskId: string;
  repo: JobRepo;
  branch: string;
}

export interface AgentJob extends JobBase {
  /** spec and review run in plan mode (no writes); build and rebase commit and push. */
  op: "spec" | "build" | "review" | "rebase";
  driver: DriverId;
  prompt: string;
  resume: string | null;
  model: string | null;
  commitMessage?: string;
  /** shipwith driver only: the api connection and model, resolved when the job is sent. */
  llm?: JobLlm | null;
  /**
   * Pipeline v2: the turn this job runs. Its commit carries a `Shipwith-Turn:` trailer, so a turn
   * re-dispatched after a crash finds its own commit and answers with it instead of running twice.
   */
  turnId?: string;
  /** A fix turn may end without changes (its checks now pass). */
  allowEmpty?: boolean;
  /** shipwith's task tools for this turn (02 §9), for agents that take MCP servers. */
  mcp?: { url: string; token: string } | null;
}
/** v2: clone or update the repo, make the task's worktree and run the project's setup command. */
export interface PrepareJob extends JobBase {
  op: "prepare";
  setup: string | null;
}
/** v2: run the project's checks at the branch head (configured, or detected from the repo). */
export interface VerifyJob extends JobBase {
  op: "verify";
  checks: CheckSpec[] | null;
}
/** v2: the task settled or was cancelled: remove its worktree (kept if it has uncommitted changes). */
export interface CleanupJob extends JobBase {
  op: "cleanup";
}
/** Build the app at a commit into an artifact for a managed deploy. */
export interface ArtifactJob extends JobBase {
  op: "artifact";
  ref: string;
}
/** Deploy to the user's own Cloudflare account, next to the code. */
export interface DeployJob extends JobBase {
  op: "deploy";
  ref: string;
  mode: "preview" | "promote";
  app: DeployApp;
  prNumber: number | null;
  vars: Record<string, string>;
  previewUrl: string | null;
  /** apiToken null: the runner's own `wrangler login`. */
  cloudflare: { apiToken: string | null; accountId: string | null };
}
export type CodingJob = AgentJob | ArtifactJob | DeployJob | PrepareJob | VerifyJob | CleanupJob;

/**
 * A chat message for a bot on the user's Claude plan: their own Claude Code answers it on their
 * runner, in a folder of its own, with the bot's tools from shipwith's MCP server (a token for
 * this one run) and every permission prompt answered by shipwith.
 */
export interface ChatJob {
  op: "chat";
  jobId: string;
  botId: string;
  driver: "claude-code";
  /** The messages this turn answers. */
  prompt: string;
  /** The conversation so far, sent along when the agent's own session can't be resumed. */
  primer: string;
  system: string;
  model: string | null;
  resume: string | null;
  permission: "auto" | "manual" | "plan" | "bypass";
  mcp: { url: string; token: string };
}

export interface JobResult {
  ok: boolean;
  /** Where a host stored the artifact (R2 key), instead of sending it inline. */
  artifactKey?: string;
  error?: string;
  sessionId?: string | null;
  text?: string;
  sha?: string;
  changedFiles?: number;
  artifact?: BuildArtifact;
  deploy?: DeployResult;
  usage?: { tokensIn: number; tokensOut: number; cachedTokens: number; costUsd: number | null } | null;
  /** Why it failed, the same way for every driver (role failover reads `usage_limit` and `resetAt`). */
  failure?: RunFailure;
  /** v2 verify: each check's result. */
  checks?: CheckResult[];
  /** v2 build: `git diff --stat` against the base, for handoffs and the timeline. */
  diffStat?: string;
}

// ------------------------------------------------------------------ project + task shapes

export interface ProjectRepo {
  provider: "github";
  fullName: string;
  installationId: string;
  defaultBranch: string;
  cloneUrl: string;
  htmlUrl: string;
  private: boolean;
}

export interface ProjectAgent {
  driver: DriverId;
  host: AgentHost;
  /** local: the runner to use (null = any connected runner that has the driver). */
  runnerId: string | null;
  model: string | null;
  /** shipwith driver: the api connection it runs on (unset: OpenRouter, else the account's first api connection). */
  connectionId?: string | null;
}

export interface ProjectDeploy {
  kind: DeployKind | "none";
}

export interface ProjectCoding {
  repo: ProjectRepo | null;
  agent: ProjectAgent | null;
  deploy: ProjectDeploy;
  /** Managed deploys: the app's label under the apps domain. */
  appSlug: string | null;
}

export interface CodingTask {
  id: string;
  projectId: string;
  title: string;
  body: string;
  stage: CodingStage;
  spec: string | null;
  branch: string | null;
  prNumber: number | null;
  prUrl: string | null;
  headSha: string | null;
  previewUrl: string | null;
  deployUrl: string | null;
  error: string | null;
  docs: { name: string; text: string }[];
  /** What the pipeline is waiting on right now, for the card ("Waiting for your runner"). */
  waiting: string | null;
  /** Bumped by every change to the spec (yours or the agent's): saves name the version they edited. */
  specVersion: number;
  createdAt: number;
  /** "v2": run by a SpecTask; open it on its task page (`stage` is the nearest v1 stage, `v2Stage` the real one). */
  pipeline?: "v2";
  v2Stage?: import("./pipeline/types").Stage;
}

/** The conversation beside the spec: what you asked for, and what the agent said it changed. */
export interface SpecMessage {
  seq: number;
  role: "user" | "agent";
  text: string;
  /** selection: a passage; document: the whole spec (quick edit); redraft: the coding agent, reading the repo. */
  kind: "selection" | "document" | "redraft";
  at: number;
}

export interface CodingEvent {
  seq: number;
  jobId: string;
  purpose: JobPurpose;
  event: AgentEvent;
  at: number;
}

export type JobPurpose = "spec" | "build" | "preview" | "promote";

export interface RunnerInfo {
  id: string;
  name: string;
  platform: string;
  /** The agents this build knows (DriverStatus shape, for older clients). */
  drivers: RunnerDriver[];
  /** Everything the runner reported (protocol v4), including ids this server doesn't support. */
  agents?: RunnerAgent[];
  connected: boolean;
  lastSeen: number;
  /** Connected with a CLI new enough to answer chat for bots on a plan. */
  chat?: boolean;
}

// ------------------------------------------------------------------ runner protocol

export interface RunnerDriver {
  id: DriverId;
  status: DriverStatus;
}

/** A runner's report on one agent, flagged when this server version doesn't support its id. */
export type RunnerAgent = AgentProbe & { supported: boolean };

/**
 * Bumped when the runner protocol changes. 3 added chat jobs. 4: open agent ids with full probes
 * (`hello.agents`, `status`, `probe { ids }`), job failures with a reason, and jobs on any api
 * connection (`llm.driver`). 5: pipeline v2's jobs (prepare, verify, review, rebase, cleanup),
 * turn trailers and task tools over MCP on coding turns.
 */
export const RUNNER_PROTOCOL = 5;
/** Pipeline v2 jobs only go to runners at least this new. */
export const V2_RUNNER_PROTOCOL = 5;
/** Older runners than this are turned away with "update"; older than RUNNER_PROTOCOL just get no chat jobs. */
export const MIN_RUNNER_PROTOCOL = 2;

/**
 * Runner → server. The runner's id comes from its credential, never from a message. `hello` and
 * `heartbeat` list the jobs the runner holds (running or queued on the machine), which keeps their
 * leases alive and stops the server sending them twice.
 */
export type RunnerMessage =
  /** v4 sends `agents`; v3 sent only `drivers`. The parser fills both, so the server reads either. */
  | { type: "hello"; protocol: number; name: string; platform: string; version: string; drivers: RunnerDriver[]; agents: RunnerAgent[]; active: string[] }
  | { type: "heartbeat"; active: string[] }
  /** v4: the agents changed (sent on change, at most every 60 s, and in answer to `probe`). */
  | { type: "status"; agents: RunnerAgent[] }
  | { type: "event"; jobId: string; event: AgentEvent }
  | { type: "result"; jobId: string; result: JobResult };

/** Server → runner. */
export type ServerToRunner =
  | { type: "job"; job: CodingJob }
  | { type: "chat"; job: ChatJob }
  | { type: "cancel"; jobId: string }
  /** Probe again and answer with `status` (v4) or `hello` (v3). `ids`: only these agents. */
  | { type: "probe"; ids?: string[] }
  /** Sent before the server closes the socket for good: the credential was revoked, or the CLI is too old. */
  | { type: "revoked"; message: string }
  | { type: "update"; message: string };

export const branchFor = (taskId: string, title: string) =>
  `shipwith/${
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "task"
  }-${taskId.slice(-6).toLowerCase()}`;

export function specPrompt(input: { repo: string; title: string; body: string; docs: { name: string; text: string }[]; feedback?: string | null; previous?: string | null }): string {
  if (input.feedback && input.previous) {
    return `Revise this spec for ${input.repo} with the reviewer's feedback. Don't change any files. Reply with the full revised spec in Markdown and nothing else.\n\nFeedback:\n${input.feedback}\n\nCurrent spec:\n${input.previous}`;
  }
  const docs = input.docs.length ? `\n\nDocuments the user attached:\n${input.docs.map((d) => `--- ${d.name} ---\n${d.text}`).join("\n\n")}` : "";
  return `Write a technical spec for a change to the repository ${input.repo}. Read whatever code you need first, but don't change any files.

Task: ${input.title}${input.body ? `\n\n${input.body}` : ""}${docs}

Write the spec in Markdown with these sections: Summary, Context, Changes (the files and what changes in each), Acceptance criteria, Test plan, Out of scope. Be specific to this codebase. Reply with the spec and nothing else.`;
}

export function buildPrompt(spec: string, feedback?: string | null): string {
  const extra = feedback ? `\n\nThe reviewer asked for these changes on the pull request:\n${feedback}` : "";
  return `Implement this approved spec in the repository. Make the changes, then run the project's tests or build if it has them and fix what fails. Don't commit, push or open a pull request: shipwith does that when you finish. When you're done, reply with a short summary of what you changed.${extra}

<spec>
${spec}
</spec>`;
}

/** Where a host keeps checkouts: one clone per repo, one git worktree per task. */
export const workPaths = (root: string, repo: string, taskId: string) => ({
  repoDir: `${root}/repos/${repo.replace("/", "__")}`,
  worktree: `${root}/worktrees/${taskId}`,
});

async function sh(host: ProcessHost, command: string, cwd?: string, timeoutMs = 5 * 60_000, env?: Record<string, string>) {
  const r = await host.exec(command, { cwd, timeoutMs, env });
  if (r.exitCode !== 0) throw new Error(`${command.replace(/https:\/\/[^@\s]+@/g, "https://***@")}\n${(r.stderr || r.stdout).replace(/https:\/\/[^@\s]+@/g, "https://***@").slice(-1500)}`);
  return r.stdout.trim();
}

/**
 * git reads the job's token from an environment variable through a one-off credential helper, so
 * it never appears in a URL, the repo's config or a command line (`ps`).
 */
const GIT_AUTH = `-c credential.helper= -c ${shq('credential.helper=!f() { echo username=x-access-token; echo "password=$SHIPWITH_GIT_TOKEN"; }; f')}`;
const gitEnv = (job: JobBase) => ({ SHIPWITH_GIT_TOKEN: job.repo.token, GIT_TERMINAL_PROMPT: "0" });

/** Branch and ref names from the server, checked before they reach git's command line. */
export const SAFE_BRANCH = /^(?!-)[A-Za-z0-9._/-]{1,200}$/;
export const SAFE_SHA = /^[0-9a-f]{40}$/;

/** Clones or updates the repo and makes sure the task's worktree is on its branch. */
export async function prepareWorktree(host: ProcessHost, root: string, job: JobBase): Promise<string> {
  const { repoDir, worktree } = workPaths(root, job.repo.fullName, job.taskId);
  const { cloneUrl, defaultBranch } = job.repo;
  if (!SAFE_BRANCH.test(job.branch) || !SAFE_BRANCH.test(defaultBranch)) throw new Error("Refusing an unexpected branch name");
  if ((await host.exec(`test -d ${shq(`${repoDir}/.git`)}`)).exitCode !== 0) {
    await sh(host, `mkdir -p ${shq(`${root}/repos`)} ${shq(`${root}/worktrees`)} && git ${GIT_AUTH} clone --quiet -- ${shq(cloneUrl)} ${shq(repoDir)}`, undefined, 10 * 60_000, gitEnv(job));
  } else {
    await sh(host, `git remote set-url origin ${shq(cloneUrl)} && git ${GIT_AUTH} fetch --quiet --prune origin`, repoDir, undefined, gitEnv(job));
  }
  if ((await host.exec(`test -d ${shq(worktree)}`)).exitCode !== 0) {
    const remoteBranch = (await host.exec(`git rev-parse --verify --quiet ${shq(`refs/remotes/origin/${job.branch}`)}`, { cwd: repoDir })).exitCode === 0;
    await sh(host, `git worktree add --quiet -B ${shq(job.branch)} ${shq(worktree)} ${shq(`origin/${remoteBranch ? job.branch : defaultBranch}`)}`, repoDir);
  }
  // Our build and deploy scratch files (.shipwith-build/, generated configs) never get committed.
  await sh(host, `f="$(git rev-parse --git-common-dir)/info/exclude"; mkdir -p "$(dirname "$f")"; grep -qx '.shipwith-\\*' "$f" 2>/dev/null || echo '.shipwith-*' >> "$f"`, repoDir);
  return worktree;
}

/** The trailer that ties a commit to the pipeline turn that made it. */
export const turnTrailer = (taskId: string, turnId: string) => `Shipwith-Turn: ${taskId}/${turnId}`;
const SAFE_TURN = /^[A-Za-z0-9_-]{1,64}$/;

async function commitAndPush(host: ProcessHost, worktree: string, job: JobBase, message: string, opts: { allowEmpty?: boolean; force?: boolean } = {}): Promise<{ sha: string; changedFiles: number; diffStat: string }> {
  await sh(host, "git add -A", worktree);
  const dirty = (await host.exec("git diff --cached --quiet", { cwd: worktree })).exitCode !== 0;
  if (dirty) await sh(host, `git -c user.name=shipwith -c user.email=agent@shipwith.si commit --quiet -m ${shq(message)}`, worktree);
  const base = `origin/${job.repo.defaultBranch}`;
  const changed = Number((await host.exec(`git diff --name-only ${shq(base)}...HEAD | wc -l`, { cwd: worktree })).stdout.trim()) || 0;
  if (!changed && !opts.allowEmpty) throw new Error("The agent finished without changing any files");
  // A rebase rewrote the branch: replace it, but only if nobody pushed to it since we fetched.
  await sh(host, `git ${GIT_AUTH} push --quiet ${opts.force ? "--force-with-lease " : ""}origin ${shq(`HEAD:refs/heads/${job.branch}`)}`, worktree, 5 * 60_000, gitEnv(job));
  const diffStat = (await host.exec(`git diff --stat ${shq(base)}...HEAD | tail -n 60`, { cwd: worktree })).stdout.trim();
  return { sha: await sh(host, "git rev-parse HEAD", worktree), changedFiles: changed, diffStat };
}

/** The commit an earlier attempt of this turn already pushed, if there is one (the turn is done). */
async function turnCommit(host: ProcessHost, worktree: string, job: AgentJob): Promise<string | null> {
  if (!job.turnId) return null;
  if (!SAFE_TURN.test(job.turnId)) throw new Error("Refusing an unexpected turn id");
  const r = await host.exec(`git log -n 50 --format=%H --fixed-strings --grep=${shq(turnTrailer(job.taskId, job.turnId))} HEAD`, { cwd: worktree });
  return r.exitCode === 0 ? r.stdout.trim().split("\n")[0] || null : null;
}

type HostCtx = { host: ProcessHost; root: string; drivers: DriverRegistry; emit: (e: AgentEvent) => void | Promise<void>; signal?: AbortSignal; denyPaths?: string[] };

async function agentTurn(job: AgentJob, worktree: string, ctx: HostCtx): Promise<JobResult> {
  const driver = ctx.drivers.get(job.driver);
  if (!driver.capabilities.hosts.includes(ctx.host.kind) && ctx.host.kind !== "fake") throw new Error(`${driver.label} can't run on this host`);
  if (job.resume && !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(job.resume)) throw new Error("Refusing an unexpected session id");
  const writes = job.op === "build" || job.op === "rebase";
  if (writes) {
    // Re-dispatched after a crash or a lost result: this turn's commit is already on the branch.
    const done = await turnCommit(ctx.host, worktree, job);
    if (done) return { ok: true, text: "This turn already finished; its commit is on the branch.", sha: done };
  }
  if (job.op === "rebase") {
    // Start the rebase; conflicts leave it in progress for the agent to resolve.
    await ctx.host.exec(`git ${GIT_AUTH} fetch --quiet origin && git -c user.name=shipwith -c user.email=agent@shipwith.si rebase ${shq(`origin/${job.repo.defaultBranch}`)}`, { cwd: worktree, timeoutMs: 5 * 60_000, env: gitEnv(job) });
  }
  // The task's tools over MCP: a token for this turn only, in a file only this user can read.
  const mcpConfigPath = writes && job.mcp && driver.capabilities.context?.mcpTools !== false ? `${worktree}/.shipwith-mcp-${job.jobId}.json` : undefined;
  try {
    if (mcpConfigPath && job.mcp) await writePrivate(ctx.host, worktree, mcpConfigPath, JSON.stringify({ mcpServers: { [AGENT_MCP_SERVER]: { type: "http", url: job.mcp.url, headers: { Authorization: `Bearer ${job.mcp.token}` } } } }));
    const session = driver.openSession({ host: ctx.host, cwd: worktree, resume: job.resume, model: job.model, approvals: "auto", llm: job.llm, denyPaths: ctx.denyPaths, ...(mcpConfigPath ? { mcpConfigPath } : {}) });
    ctx.signal?.addEventListener("abort", () => void session.interrupt());
    const turn = await collectTurn(session.runTurn({ prompt: job.prompt, mode: writes ? "build" : "plan" }), ctx.emit);
    await session.close();
    if (turn.status !== "completed") return { ok: false, error: turn.error ?? `The agent's turn ${turn.status}`, sessionId: session.sessionId, usage: turn.usage, ...(turn.failure ? { failure: turn.failure } : {}) };
    if (!writes) return { ok: true, text: turn.result.trim(), sessionId: session.sessionId, usage: turn.usage };
    if (mcpConfigPath) await ctx.host.exec(`rm -f ${shq(mcpConfigPath)}`);
    if (job.op === "rebase" && (await ctx.host.exec("test -d \"$(git rev-parse --git-path rebase-merge)\" -o -d \"$(git rev-parse --git-path rebase-apply)\"", { cwd: worktree })).exitCode === 0) {
      await sh(ctx.host, "git add -A && GIT_EDITOR=true git -c user.name=shipwith -c user.email=agent@shipwith.si rebase --continue", worktree);
    }
    const message = `${job.commitMessage ?? "shipwith: implement spec"}${job.turnId ? `\n\n${turnTrailer(job.taskId, job.turnId)}` : ""}`;
    const pushed = await commitAndPush(ctx.host, worktree, job, message, { allowEmpty: job.allowEmpty, force: job.op === "rebase" });
    return { ok: true, text: turn.result.trim(), sessionId: session.sessionId, usage: turn.usage, ...pushed };
  } finally {
    if (mcpConfigPath) await ctx.host.exec(`rm -f ${shq(mcpConfigPath)}`).catch(() => {});
  }
}

async function writePrivate(host: ProcessHost, cwd: string, path: string, content: string): Promise<void> {
  const w = await host.spawn("sh", ["-c", `umask 077 && cat > ${shq(path)}`], { cwd });
  await w.write(content);
  await w.closeStdin();
  if ((await w.exited) !== 0) throw new Error("Couldn't write the agent's MCP config");
}

// ------------------------------------------------------------------ v2 host steps: setup, checks, cleanup

const TAIL_LINES = 200;
const tail = (s: string) => redact(s.split("\n").slice(-TAIL_LINES).join("\n"));

/** The project's checks, from its scripts and manifests, when none are configured (02 §4). */
export async function detectChecks(host: ProcessHost, cwd: string): Promise<CheckSpec[]> {
  const has = async (f: string) => (await host.exec(`test -f ${shq(f)}`, { cwd })).exitCode === 0;
  const checks: CheckSpec[] = [];
  if (await has("package.json")) {
    let scripts: Record<string, string> = {};
    try {
      scripts = JSON.parse((await host.exec("cat package.json", { cwd })).stdout).scripts ?? {};
    } catch {
      scripts = {};
    }
    const pm = (await has("pnpm-lock.yaml")) ? "pnpm" : (await has("yarn.lock")) ? "yarn" : (await has("bun.lockb")) || (await has("bun.lock")) ? "bun" : "npm";
    for (const name of ["typecheck", "lint", "test"]) if (scripts[name]) checks.push({ name, command: `${pm} run ${name}` });
  }
  if (await has("Cargo.toml")) checks.push({ name: "cargo test", command: "cargo test" });
  if ((await has("pyproject.toml")) || (await has("pytest.ini"))) checks.push({ name: "pytest", command: "pytest -q" });
  if (await has("go.mod")) checks.push({ name: "go test", command: "go test ./..." });
  return checks;
}

const CHECK_TIMEOUT_MS = 20 * 60_000;

async function runChecks(job: VerifyJob, worktree: string, ctx: HostCtx): Promise<JobResult> {
  const checks = job.checks ?? (await detectChecks(ctx.host, worktree));
  const results: CheckResult[] = [];
  for (const c of checks.slice(0, 20)) {
    if (ctx.signal?.aborted) return { ok: false, error: "cancelled" };
    const started = Date.now();
    ctx.emit({ type: "item.updated", id: `check:${c.name}`, kind: "command", name: c.name, detail: c.command, status: "running" });
    const r = await ctx.host.exec(c.command, { cwd: worktree, timeoutMs: CHECK_TIMEOUT_MS });
    const result: CheckResult = { name: c.name, command: c.command, exitCode: r.exitCode, durationMs: Date.now() - started, tail: tail(`${r.stdout}${r.stderr ? `\n${r.stderr}` : ""}`.trim()) };
    results.push(result);
    ctx.emit({ type: "item.updated", id: `check:${c.name}`, kind: "command", name: c.name, detail: c.command, status: r.exitCode === 0 ? "done" : "failed", output: result.tail.slice(-4000) });
  }
  return { ok: true, checks: results };
}

async function setup(job: PrepareJob, worktree: string, ctx: HostCtx): Promise<JobResult> {
  ctx.emit({ type: "output.delta", itemId: "preparing", delta: "worktree ready\n" });
  if (!job.setup?.trim()) return { ok: true, text: "Worktree ready" };
  const r = await ctx.host.exec(job.setup, { cwd: worktree, timeoutMs: CHECK_TIMEOUT_MS });
  const out = tail(`${r.stdout}${r.stderr ? `\n${r.stderr}` : ""}`.trim());
  ctx.emit({ type: "output.delta", itemId: "preparing", delta: `${out}\n` });
  return r.exitCode === 0 ? { ok: true, text: "Setup passed" } : { ok: false, error: `Setup (${job.setup}) exited with ${r.exitCode}:\n${out.slice(-1500)}` };
}

/** Removes the task's worktree, unless it holds uncommitted work (then it's kept and said so). */
async function cleanup(job: CleanupJob, ctx: HostCtx): Promise<JobResult> {
  const { repoDir, worktree } = workPaths(ctx.root, job.repo.fullName, job.taskId);
  if ((await ctx.host.exec(`test -d ${shq(worktree)}`)).exitCode !== 0) return { ok: true, text: "No worktree to remove" };
  const dirty = (await ctx.host.exec("git status --porcelain", { cwd: worktree })).stdout.trim();
  if (dirty) return { ok: true, text: "Kept the worktree: it has uncommitted changes" };
  await sh(ctx.host, `git worktree remove --force ${shq(worktree)}`, repoDir);
  return { ok: true, text: "Removed the worktree" };
}

async function hostStep(job: ArtifactJob | DeployJob, worktree: string, ctx: HostCtx): Promise<JobResult> {
  if (!SAFE_SHA.test(job.ref)) throw new Error("Refusing an unexpected commit reference");
  await sh(ctx.host, `git ${GIT_AUTH} fetch --quiet origin ${shq(job.ref)} && git checkout --quiet --detach FETCH_HEAD`, worktree, undefined, gitEnv(job));
  if (job.op === "artifact") {
    const artifact = await buildArtifact(ctx.host, worktree, (line) => ctx.emit({ type: "output.delta", itemId: "build", delta: `${line}\n` }));
    return { ok: true, artifact };
  }
  const target = cloudflareAccount(job.cloudflare);
  const dctx = { app: job.app, branch: job.branch, sha: job.ref, prNumber: job.prNumber, vars: job.vars, previewUrl: job.previewUrl, host: ctx.host, workdir: worktree };
  const deploy = job.mode === "preview" ? await target.preview(dctx) : await target.promote(dctx);
  return { ok: deploy.status !== "failed", deploy, ...(deploy.status === "failed" ? { error: deploy.detail } : {}) };
}

/** Runs one job on a host. Used by the CLI runner (node host) and the Computer (container host). */
export async function runCodingJob(job: CodingJob, ctx: HostCtx): Promise<JobResult> {
  const drafts = throttleDrafts(ctx.emit);
  try {
    return await codingJob(job, { ...ctx, emit: drafts.emit });
  } finally {
    await drafts.drain();
  }
}

async function codingJob(job: CodingJob, ctx: HostCtx): Promise<JobResult> {
  try {
    if (job.op === "cleanup") return await cleanup(job, ctx);
    const worktree = await prepareWorktree(ctx.host, ctx.root, job);
    if (job.op === "artifact" || job.op === "deploy") return await hostStep(job, worktree, ctx);
    if (job.op === "prepare") return await setup(job, worktree, ctx);
    if (job.op === "verify") return await runChecks(job, worktree, ctx);
    return await agentTurn(job, worktree, ctx);
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

/** Where a host keeps a bot's chat folder (the agent's working directory and session). */
export const chatPath = (root: string, botId: string) => `${root}/chat/${botId}`;

/** How long a delegated agent may wait on a shipwith tool (an approval holds the call open). */
export const AGENT_MCP_TOOL_TIMEOUT_MS = 16 * 60_000;

/**
 * Runs a chat turn in the user's own agent. A session that can't be resumed (another machine,
 * cleared history) is retried once as a fresh one, primed with the conversation so far.
 */
export async function runChatJob(job: ChatJob, ctx: HostCtx): Promise<JobResult> {
  const drafts = throttleDrafts(ctx.emit);
  try {
    return await chatJob(job, { ...ctx, emit: drafts.emit });
  } finally {
    await drafts.drain();
  }
}

async function chatJob(job: ChatJob, ctx: HostCtx): Promise<JobResult> {
  if (job.driver !== "claude-code") return { ok: false, error: "Only Claude Code answers chat on a plan so far" };
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(job.botId)) return { ok: false, error: "Refusing an unexpected bot id" };
  if (job.resume && !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(job.resume)) return { ok: false, error: "Refusing an unexpected session id" };
  const driver = ctx.drivers.get(job.driver);
  if (!driver.capabilities.hosts.includes(ctx.host.kind) && ctx.host.kind !== "fake") return { ok: false, error: `${driver.label} can't run on this host` };
  const cwd = chatPath(ctx.root, job.botId);
  const mcpConfigPath = `${cwd}/.shipwith-mcp-${job.jobId}.json`;
  try {
    // The run's token goes in a file only this user can read, never on a command line.
    const config = JSON.stringify({ mcpServers: { [AGENT_MCP_SERVER]: { type: "http", url: job.mcp.url, headers: { Authorization: `Bearer ${job.mcp.token}` } } } });
    const w = await ctx.host.spawn("sh", ["-c", `mkdir -p ${shq(cwd)} && umask 077 && cat > ${shq(mcpConfigPath)}`]);
    await w.write(config);
    await w.closeStdin();
    if ((await w.exited) !== 0) throw new Error("Couldn't write the agent's MCP config");
    const turn = async (resume: string | null, prompt: string) => {
      let started = false;
      const session = driver.openSession({
        host: ctx.host,
        cwd,
        resume,
        model: job.model,
        denyPaths: ctx.denyPaths,
        env: { MCP_TOOL_TIMEOUT: String(AGENT_MCP_TOOL_TIMEOUT_MS) },
        chat: { system: job.system, mcpConfigPath, permission: job.permission },
      });
      ctx.signal?.addEventListener("abort", () => void session.interrupt());
      const r = await collectTurn(session.runTurn({ prompt, mode: job.permission === "plan" ? "plan" : "build" }), (e) => {
        if (e.type === "session.updated") started = true;
        return ctx.emit(e);
      });
      await session.close();
      return { ...r, started, sessionId: session.sessionId };
    };
    const fresh = job.primer ? `Earlier in this conversation:\n\n${job.primer}\n\n---\n\n${job.prompt}` : job.prompt;
    let r = await turn(job.resume, job.resume ? job.prompt : fresh);
    if (r.status === "failed" && job.resume && !r.started && !ctx.signal?.aborted) r = await turn(null, fresh);
    // Interrupted (the user stopped or steered it): what the agent had written so far comes back too.
    if (r.status === "interrupted") return { ok: false, error: "cancelled", ...(r.result.trim() ? { text: r.result.trim() } : {}), sessionId: r.sessionId, usage: r.usage };
    if (r.status !== "completed") return { ok: false, error: r.error ?? "The agent's turn failed", sessionId: r.sessionId, usage: r.usage, ...(r.failure ? { failure: r.failure } : {}) };
    return { ok: true, text: r.result.trim(), sessionId: r.sessionId, usage: r.usage };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  } finally {
    await ctx.host.exec(`rm -f ${shq(mcpConfigPath)}`).catch(() => {});
  }
}
