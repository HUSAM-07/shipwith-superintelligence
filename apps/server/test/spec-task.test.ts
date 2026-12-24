// SpecTask (02 §2, 06 §4) in workerd: commands → events → outbox in one transaction, duplicate
// command ids, per-task FIFO, leases, and what a crash mid-effect does (replay-safe effects run
// again; a process-bound job is retired and re-sent as a new attempt of the same turn). Then a task
// from spec to an AI review posted on a faked GitHub, and the builder's MCP task tools. Only the
// network is faked (GitHub, OpenRouter); jobs are answered the way AccountHub forwards a runner's.
import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { JobResult, TaskState } from "@shipwith/core";
import { issueTaskToken } from "../src/mcp";
import { call, signUp } from "./client";
import { json, useFakeFetch } from "./fakeFetch";

const net = useFakeFetch();
const OR = "https://openrouter.test/api/v1";
const GH = "https://github.test";
const SPEC = "# Spec: Add dark mode\n\n## Summary\nA toggle.\n\n## Acceptance criteria\n- The page has a dark mode toggle.";
const DIFF = "diff --git a/index.html b/index.html\n--- a/index.html\n+++ b/index.html\n@@ -1,1 +1,2 @@\n <h1>Todo</h1>\n+<button id=\"dark\">Dark</button>\n";

/** A GitHub App API for one repo, in memory: tokens, PRs, compare, reviews, comments, checks, merge. */
function fakeGitHub() {
  const gh = { pulls: [] as any[], reviews: [] as any[], comments: [] as any[], checks: new Map<string, any[]>(), tokens: [] as any[] };
  net.on(GH, async (req) => {
    const url = new URL(req.url);
    const p = url.pathname;
    const body: any = req.method === "GET" ? null : await req.json().catch(() => null);
    if (/^\/app\/installations\/\d+\/access_tokens$/.test(p)) {
      gh.tokens.push(body);
      return json(201, { token: `ghs_${gh.tokens.length}`, expires_at: new Date(Date.now() + 3600e3).toISOString() });
    }
    const pr = (n: number) => gh.pulls.find((x) => x.number === n);
    const out = (x: any) => ({ number: x.number, html_url: `https://github.example/acme/todo/pull/${x.number}`, state: x.state, merged: x.merged, merge_commit_sha: x.mergeSha ?? null, mergeable: true, head: { ref: x.head, sha: x.sha }, base: { ref: "main" }, updated_at: "2026-10-31T00:00:00Z" });
    if (p === "/repos/acme/todo/pulls" && req.method === "GET") return json(200, gh.pulls.filter((x) => x.state === "open" && `acme:${x.head}` === url.searchParams.get("head")).map(out));
    if (p === "/repos/acme/todo/pulls" && req.method === "POST") {
      const x = { number: gh.pulls.length + 1, head: body.head, sha: "a".repeat(40), title: body.title, body: body.body, state: "open", merged: false };
      gh.pulls.push(x);
      return json(201, out(x));
    }
    let m = /^\/repos\/acme\/todo\/pulls\/(\d+)$/.exec(p);
    if (m) return json(200, out(pr(Number(m[1]))));
    m = /^\/repos\/acme\/todo\/pulls\/(\d+)\/reviews$/.exec(p);
    if (m && req.method === "POST") {
      // As on GitHub: the app can't request changes on a PR it opened itself.
      if (body.event === "REQUEST_CHANGES") return json(422, { message: "Review Can not request changes on your own pull request" });
      gh.reviews.push({ id: gh.reviews.length + 100, ...body });
      return json(200, { id: gh.reviews.length + 99 });
    }
    if (m) return json(200, gh.reviews.map((r) => ({ id: r.id, state: "COMMENTED", body: r.body, user: { login: "shipwith[bot]", type: "Bot" }, author_association: "NONE", submitted_at: "2026-10-31T00:00:00Z" })));
    if (/^\/repos\/acme\/todo\/pulls\/\d+\/comments$/.test(p)) return json(200, []);
    m = /^\/repos\/acme\/todo\/issues\/(\d+)\/comments$/.exec(p);
    if (m && req.method === "POST") {
      gh.comments.push({ number: Number(m[1]), body: body.body });
      return json(201, { id: gh.comments.length });
    }
    if (m) return json(200, gh.comments.map((c, i) => ({ id: i + 1, body: c.body, user: { login: "shipwith[bot]", type: "Bot" }, author_association: "NONE", created_at: "2026-10-31T00:00:00Z" })));
    if (p.startsWith("/repos/acme/todo/compare/")) return new Response(DIFF, { status: 200 });
    if (p.startsWith("/repos/acme/todo/contents/")) return json(404, { message: "Not Found" });
    m = /^\/repos\/acme\/todo\/commits\/(\w+)\/check-runs$/.exec(p);
    if (m) return json(200, { check_runs: gh.checks.get(m[1]) ?? [] });
    if (/^\/repos\/acme\/todo\/commits\/\w+\/status$/.test(p)) return json(200, { statuses: [] });
    if (/protection\/required_status_checks$/.test(p)) return json(404, { message: "Branch not protected" });
    m = /^\/repos\/acme\/todo\/pulls\/(\d+)\/merge$/.exec(p);
    if (m) {
      const x = pr(Number(m[1]));
      if (body.sha !== x.sha) return json(409, { message: "Head branch was modified" });
      Object.assign(x, { merged: true, state: "closed", mergeSha: "m".repeat(40) });
      return json(200, { merged: true, sha: "m".repeat(40), message: "Pull Request successfully merged" });
    }
    return json(404, { message: `fake GitHub: no route ${req.method} ${p}` });
  });
  return gh;
}

/** OpenRouter's /models (the key check) and chat, answering by what the prompt asks for. */
function fakeModels(answer: (system: string, user: string) => string) {
  net.on(`${OR}/models`, () => json(200, { data: [{ id: "openai/gpt-5.5", pricing: { prompt: "0.000001", completion: "0.000002" } }, { id: "anthropic/claude-sonnet-4.5", pricing: { prompt: "0.000003", completion: "0.000015" } }] }));
  net.on(`${OR}/chat/completions`, async (req) => {
    const b = (await req.json()) as { messages: { role: string; content: string }[] };
    const content = answer(b.messages[0]?.content ?? "", b.messages.at(-1)?.content ?? "");
    return json(200, { id: "gen-1", model: "openai/gpt-5.5", choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }], usage: { prompt_tokens: 1000, completion_tokens: 200, cost: 0.004 } });
  });
}

const councilClean = JSON.stringify({ verdict: "approve", findings: [], questions: [] });
const reviewBlocker = JSON.stringify({ verdict: "revise", summary: "One bug.", findings: [{ severity: "blocker", file: "index.html", line: 2, title: "Toggle isn't saved", body: "Persist the choice." }] });

/** A Pro account with a v2 project on acme/todo (Claude Code on a local runner) and an OpenRouter reviewer. */
async function setup(opts: { reviewer?: boolean } = {}) {
  const gh = fakeGitHub();
  const u = await signUp();
  await call("POST", "/internal/plan", { body: { email: u.email, plan: "pro" }, headers: { "x-shipwith-internal": "test-internal-secret" } });
  const project = (await u.api("POST", "/api/projects", { name: "Todo" })).json;
  const repo = { provider: "github", fullName: "acme/todo", installationId: "777", defaultBranch: "main", cloneUrl: "https://github.example/acme/todo.git", htmlUrl: "https://github.example/acme/todo", private: false };
  await env.DB.prepare(`UPDATE projects SET repo = ?, agent = ?, deploy = ? WHERE id = ?`).bind(JSON.stringify(repo), JSON.stringify({ driver: "claude-code", host: "local", runnerId: null, model: null }), JSON.stringify({ kind: "none" }), project.id).run();
  expect((await u.api("PUT", `/api/projects/${project.id}/pipeline`, { pipeline: "v2", config: { checks: [{ name: "test", command: "pnpm test" }] } })).json).toMatchObject({ pipeline: "v2", autonomy: { merge: "human" } });
  let reviewer: string | null = null;
  if (opts.reviewer) {
    const con = await u.api("POST", "/api/connections", { driver: "openrouter", label: "OpenRouter", config: { apiKey: "sk-or-v1-test-0001" } });
    expect(con.status).toBe(201);
    reviewer = con.json.connection.id;
    for (const role of ["spec.reviewers", "code.reviewers"]) expect((await u.api("PUT", `/api/roles/${role}`, { chain: [{ connectionId: reviewer, model: "openai/gpt-5.5" }] })).status).toBe(200);
    // The writer and builder stay the project's own agent (Claude Code), not this api key.
    for (const role of ["spec.writer", "code.builder", "fast"]) await u.api("PUT", `/api/roles/${role}`, { chain: [] });
  }
  return { u, project, reviewer, gh };
}

const stub = (taskId: string) => env.TASK.get(env.TASK.idFromName(taskId));
const hubOf = (accountId: string) => env.HUB.get(env.HUB.idFromName(accountId));
const snap = async (taskId: string) => (await stub(taskId).snapshot()) as { task: TaskState; seq: number; events: { type: string }[]; outbox: { type: string; status: string }[] };

async function createTask(u: Awaited<ReturnType<typeof signUp>>, projectId: string) {
  const r = await u.api("POST", `/api/projects/${projectId}/specs`, { title: "Add dark mode", body: "A toggle in the header." });
  expect(r.status).toBe(200);
  expect(r.json).toMatchObject({ pipeline: "v2", v2Stage: "drafting", stage: "drafting_spec" });
  return r.json.id as string;
}

/** The hub's v2 jobs for a task (what a runner would be sent). */
const hubJobs = (accountId: string, taskId: string) =>
  runInDurableObject(hubOf(accountId), (_hub, state) => state.storage.sql.exec<{ id: string; status: string; turn_key: string; v2: string }>(`SELECT id, status, turn_key, v2 FROM coding_jobs WHERE task_id = ? ORDER BY created_at`, taskId).toArray());

/** Answers the active turn's job as AccountHub forwards a runner's result. */
async function finishTurn(taskId: string, result: JobResult) {
  const s = (await snap(taskId)).task;
  const t = s.turns.find((x) => x.id === s.activeTurn)!;
  expect(t.jobId).toBeTruthy();
  return stub(taskId).jobResult({ jobId: t.jobId!, turnId: t.id, attempt: t.attempt }, result);
}

describe("commands, receipts and the outbox", () => {
  it("creating a task commits its events and queues the writer's job; draining sends it to the hub", async () => {
    const { u, project } = await setup();
    const id = await createTask(u, project.id);
    let s = await snap(id);
    expect(s.events.map((e) => e.type)).toEqual(["task.created", "stage.changed", "turn.queued"]);
    expect(s.outbox).toEqual([expect.objectContaining({ type: "job.dispatch", status: "pending" })]);
    await stub(id).drain();
    s = await snap(id);
    expect(s.task.turns[0]).toMatchObject({ id: "t1", purpose: "draft", status: "running", jobId: expect.stringMatching(/^job_/), label: "claude-code" });
    const jobs = await hubJobs(u.account.id, id);
    expect(jobs).toEqual([expect.objectContaining({ status: "queued", turn_key: "t1#1" })]); // no runner yet: it waits
    expect(JSON.parse(jobs[0].v2)).toMatchObject({ op: "spec", driver: "claude-code", turnId: "t1", attempt: 1 });
    expect(JSON.parse(jobs[0].v2).prompt).toMatch(/Task: Add dark mode/);
    // The D1 row mirrors the projection for lists.
    expect(await env.DB.prepare(`SELECT stage, pipeline FROM tasks WHERE id = ?`).bind(id).first()).toEqual({ stage: "drafting", pipeline: "v2" });
  });

  it("a duplicate command id returns the first receipt and commits nothing", async () => {
    const { u, project } = await setup();
    const id = await createTask(u, project.id);
    const seq = (await snap(id)).seq;
    const again = await stub(id).command({ id: `create:${id}`, type: "task.create", task: (await snap(id)).task });
    expect(again).toMatchObject({ status: "duplicate" });
    const a = await u.api("POST", `/api/coding/v2/tasks/${id}/commands`, { type: "cancel", commandId: "click-0000001" });
    const b = await u.api("POST", `/api/coding/v2/tasks/${id}/commands`, { type: "cancel", commandId: "click-0000001" });
    expect(a.json.receipt.status).toBe("applied");
    expect(b.json.receipt).toEqual({ ...a.json.receipt, status: "duplicate" });
    expect((await snap(id)).seq).toBeGreaterThan(seq);
    expect((await snap(id)).task.stage).toBe("cancelled");
  });

  it("a refused command keeps its receipt and says why; strangers can't see or drive the task", async () => {
    const { u, project } = await setup();
    const id = await createTask(u, project.id);
    const r = await u.api("POST", `/api/coding/v2/tasks/${id}/commands`, { type: "spec.approve" });
    expect(r).toMatchObject({ status: 409, json: { error: "bad_stage" } });
    expect((await u.api("POST", `/api/coding/v2/tasks/${id}/commands`, { type: "turn.finished" })).json.error).toBe("unknown_command");
    const other = await signUp();
    expect((await other.api("GET", `/api/coding/v2/tasks/${id}`)).status).toBe(404);
    expect((await other.api("POST", `/api/coding/v2/tasks/${id}/commands`, { type: "cancel" })).status).toBe(404);
  });

  it("per-task FIFO: an effect that isn't due yet holds back the ones behind it", async () => {
    const { u, project } = await setup();
    const id = await createTask(u, project.id);
    await runInDurableObject(stub(id), (_t, state) => {
      state.storage.sql.exec(`UPDATE effects SET available_at = ? WHERE type = 'job.dispatch'`, Date.now() + 60_000);
      state.storage.sql.exec(`INSERT INTO effects (id, pos, command_id, type, data, status, attempts, available_at) VALUES ('fx_later', 99, 'c', 'notify', ?, 'pending', 0, 0)`, JSON.stringify({ type: "notify", kind: "coding.review", title: "later", body: "" }));
    });
    await stub(id).drain();
    const rows = await runInDurableObject(stub(id), (_t, state) => state.storage.sql.exec<{ id: string; status: string }>(`SELECT id, status FROM effects ORDER BY pos`).toArray());
    expect(rows.map((r) => r.status)).toEqual(["pending", "pending"]);
  });

  it("a running effect with a live lease blocks the queue (no double run)", async () => {
    const { u, project } = await setup();
    const id = await createTask(u, project.id);
    await runInDurableObject(stub(id), (_t, state) => state.storage.sql.exec(`UPDATE effects SET status = 'running', attempts = 1, lease_until = ? WHERE type = 'job.dispatch'`, Date.now() + 60_000));
    await stub(id).drain();
    expect(await hubJobs(u.account.id, id)).toEqual([]);
  });
});

describe("crash and replay", () => {
  it("a process-bound job whose lease ran out is retired and re-sent as a new attempt of the same turn, which the hub dedupes", async () => {
    const { u, project } = await setup();
    const id = await createTask(u, project.id);
    // The first send got through, then the DO died before committing the result: no receipt, no
    // events, the turn still queued and the effect still "running" with a lease that ran out.
    await stub(id).drain();
    const sent = await hubJobs(u.account.id, id);
    await runInDurableObject(stub(id), (_t, state) => {
      state.storage.sql.exec(`DELETE FROM receipts WHERE command_id LIKE 'fx:%'`);
      state.storage.sql.exec(`DELETE FROM events WHERE command_id LIKE 'fx:%'`);
      state.storage.sql.exec(`UPDATE effects SET status = 'running', lease_until = ? WHERE type = 'job.dispatch'`, Date.now() - 1);
      const s = JSON.parse(state.storage.sql.exec<{ data: string }>(`SELECT data FROM task`).one().data);
      s.turns[0] = { ...s.turns[0], status: "queued", jobId: undefined };
      state.storage.sql.exec(`UPDATE task SET data = ?`, JSON.stringify(s));
    });
    await stub(id).drain();
    const effects = await runInDurableObject(stub(id), (_t, state) => state.storage.sql.exec<{ id: string; pos: number; status: string; last_error: string | null }>(`SELECT id, pos, status, last_error FROM effects ORDER BY pos, rowid`).toArray());
    expect(effects[0]).toMatchObject({ status: "failed", last_error: "lease expired; retired and re-dispatched" });
    expect(effects[1]).toMatchObject({ id: expect.stringMatching(/~2$/), pos: effects[0].pos, status: "succeeded" });
    // Same turn attempt → the hub hands back the job it already has; nothing runs twice.
    expect(await hubJobs(u.account.id, id)).toEqual(sent);
    expect((await snap(id)).task.turns[0]).toMatchObject({ status: "running", jobId: sent[0].id });
  });

  it("a replay-safe effect whose lease ran out just runs again", async () => {
    const { u, project } = await setup();
    const id = await createTask(u, project.id);
    await stub(id).drain();
    await finishTurn(id, { ok: true, text: SPEC });
    // reviewers.pick crashed mid-run.
    await runInDurableObject(stub(id), (_t, state) => state.storage.sql.exec(`UPDATE effects SET status = 'running', attempts = 1, lease_until = ? WHERE type = 'reviewers.pick'`, Date.now() - 1));
    await stub(id).drain();
    const s = await snap(id);
    const pick = await runInDurableObject(stub(id), (_t, state) => state.storage.sql.exec<{ status: string; attempts: number }>(`SELECT status, attempts FROM effects WHERE type = 'reviewers.pick'`).one());
    expect(pick).toEqual({ status: "succeeded", attempts: 2 });
    // No reviewer connected: the council is skipped, said, and the spec waits for a person.
    expect(s.task).toMatchObject({ stage: "spec_approval", council: { clean: false } });
    expect(s.task.council.note).toMatch(/No reviewer is connected/);
  });

  it("an effect that keeps failing is retried with backoff, then gives up as effect.failed", async () => {
    const { u, project } = await setup();
    const id = await createTask(u, project.id);
    await stub(id).drain();
    await finishTurn(id, { ok: true, text: SPEC });
    await stub(id).drain();
    // The task is waiting for approval. Without a repository the PR effect throws; that comes first, as the task's own alarm may run the effect as soon as it's there.
    await env.DB.prepare(`UPDATE projects SET repo = NULL WHERE id = ?`).bind(project.id).run();
    await runInDurableObject(stub(id), (_t, state) => {
      state.storage.sql.exec(`DELETE FROM effects`);
      state.storage.sql.exec(`INSERT INTO effects (id, pos, command_id, type, data, status, attempts, available_at) VALUES ('fx_bad', 1, 'c', 'pr.create', ?, 'pending', 4, 0)`, JSON.stringify({ type: "pr.create" }));
    });
    await stub(id).drain();
    const s = await snap(id);
    expect(s.events.at(-1)).toMatchObject({ type: "effect.failed" });
    expect(s.outbox).toEqual([expect.objectContaining({ type: "pr.create", status: "failed" })]);
  });

  it("a stale attempt's result is dropped; the live attempt's result is applied once", async () => {
    const { u, project } = await setup();
    const id = await createTask(u, project.id);
    await stub(id).drain();
    const t = (await snap(id)).task.turns[0];
    expect(await stub(id).jobResult({ jobId: t.jobId!, turnId: "t1", attempt: 9 }, { ok: true, text: "stale" })).toBeNull();
    const first = await stub(id).jobResult({ jobId: t.jobId!, turnId: "t1", attempt: 1 }, { ok: true, text: SPEC });
    expect(first?.status).toBe("applied");
    expect(await stub(id).jobResult({ jobId: t.jobId!, turnId: "t1", attempt: 1 }, { ok: true, text: "again" })).toBeNull();
    expect((await snap(id)).task.spec).toBe(SPEC);
  });

  it("clients get events after their seq, or a fresh snapshot when too far behind", async () => {
    const { u, project } = await setup();
    const id = await createTask(u, project.id);
    const s0 = await snap(id);
    await stub(id).drain();
    const next = (await u.api("GET", `/api/coding/v2/tasks/${id}?after=${s0.seq}`)).json;
    expect(next.reset).toBe(false);
    expect(next.events.map((e: { type: string }) => e.type)).toEqual(["turn.started"]);
    const full = (await u.api("GET", `/api/coding/v2/tasks/${id}?after=-500`)).json;
    expect(full.reset).toBe(true);
  });
});

describe("from spec to an AI review on GitHub", () => {
  it("council on an api reviewer, approval, build, verify, the idempotent PR step, and a review posted on the PR", async () => {
    fakeModels((system) => (/spec council/.test(system) ? councilClean : /code reviewer/.test(system) ? reviewBlocker : "{}"));
    const { u, project, gh } = await setup({ reviewer: true });
    const id = await createTask(u, project.id);
    await stub(id).drain();
    await finishTurn(id, { ok: true, text: SPEC });
    await stub(id).drain();
    let s = (await snap(id)).task;
    expect(s.council).toMatchObject({ round: 1, clean: true, reviewers: [{ model: "openai/gpt-5.5", vendor: "openai", family: "api" }] });
    expect(s.stage).toBe("spec_approval");
    expect(s.costUsd).toBeGreaterThan(0);

    // A double click on Approve is one approval.
    const a1 = await u.api("POST", `/api/coding/v2/tasks/${id}/commands`, { type: "spec.approve", commandId: "approve-00001" });
    const a2 = await u.api("POST", `/api/coding/v2/tasks/${id}/commands`, { type: "spec.approve", commandId: "approve-00001" });
    expect([a1.json.receipt.status, a2.json.receipt.status]).toEqual(["applied", "duplicate"]);
    await stub(id).drain();
    expect(JSON.parse((await hubJobs(u.account.id, id)).at(-1)!.v2)).toMatchObject({ op: "prepare", turnId: "t2" });
    await finishTurn(id, { ok: true, text: "Worktree ready" });
    await stub(id).drain();
    const build = JSON.parse((await hubJobs(u.account.id, id)).at(-1)!.v2);
    expect(build).toMatchObject({ op: "build", turnId: "t3", mcp: true });
    expect(build.prompt).toMatch(/- \[ \] The page has a dark mode toggle\./);
    await finishTurn(id, { ok: true, text: "Added the toggle.", sha: "a".repeat(40), changedFiles: 1 });
    await stub(id).drain();
    expect(JSON.parse((await hubJobs(u.account.id, id)).at(-1)!.v2)).toMatchObject({ op: "verify", checks: [{ name: "test", command: "pnpm test" }] });
    await finishTurn(id, { ok: true, checks: [{ name: "test", command: "pnpm test", exitCode: 0, durationMs: 900, tail: "1 passed" }] });
    await stub(id).drain();

    s = (await snap(id)).task;
    expect(gh.pulls).toHaveLength(1);
    expect(gh.pulls[0].body).toMatch(/## Testing\n\n- ✅ `pnpm test`/);
    expect(s.pr).toMatchObject({ number: 1, headSha: "a".repeat(40) });
    expect(s.watch?.active).toBe(true);
    // The reviewer found a blocker: GitHub refused REQUEST_CHANGES on the app's own PR, so it's a COMMENT with the line inline.
    expect(gh.reviews).toHaveLength(1);
    expect(gh.reviews[0]).toMatchObject({ event: "COMMENT", commit_id: "a".repeat(40), comments: [{ path: "index.html", line: 2, side: "RIGHT", body: expect.stringContaining("Toggle isn't saved") }] });
    expect(gh.reviews[0].body).toContain(`<!-- shipwith:review ${id} r1 -->`);
    expect(s.review).toMatchObject({ round: 1, posted: [1], clean: false });
    expect(s.stage).toBe("implementing");
    expect(s.turns.at(-1)).toMatchObject({ purpose: "fix", reason: "review" });

    // Re-running the PR step finds the PR it opened instead of opening another.
    await runInDurableObject(stub(id), (_t, state) => state.storage.sql.exec(`INSERT INTO effects (id, pos, command_id, type, data, status, attempts, available_at) VALUES ('fx_again', 0, 'c', 'pr.create', ?, 'pending', 0, 0)`, JSON.stringify({ type: "pr.create" })));
    await stub(id).drain();
    expect(gh.pulls).toHaveLength(1);
    // Every installation token is one repo's: contents + PRs to write, or the read-only CI scope.
    expect(gh.tokens.every((t) => t.repositories?.join() === "todo" && (t.permissions.contents === "write" || t.permissions.checks === "read"))).toBe(true);
  });

  it("the builder picked on the task page runs the next turns, ahead of the project's agent", async () => {
    fakeModels((system) => (/spec council/.test(system) ? councilClean : "{}"));
    const { u, project, reviewer } = await setup({ reviewer: true });
    const id = await createTask(u, project.id);
    await stub(id).drain();
    await finishTurn(id, { ok: true, text: SPEC });
    await stub(id).drain();
    expect((await snap(id)).task.stage).toBe("spec_approval");

    const cmd = (body: Record<string, unknown>) => u.api("POST", `/api/coding/v2/tasks/${id}/commands`, body);
    expect((await cmd({ type: "builder.set", builder: { connectionId: "con_nope", model: "x" } })).json).toMatchObject({ error: "unknown_connection" });
    expect((await cmd({ type: "builder.set", builder: { connectionId: reviewer, model: "anthropic/claude-sonnet-4.5" } })).json.receipt.status).toBe("applied");
    expect((await snap(id)).task.builder).toEqual({ connectionId: reviewer, model: "anthropic/claude-sonnet-4.5" });

    await cmd({ type: "spec.approve" });
    await stub(id).drain();
    // An api connection runs the shipwith harness where the project's agent runs.
    expect(JSON.parse((await hubJobs(u.account.id, id)).at(-1)!.v2)).toMatchObject({ op: "prepare", driver: "shipwith", llm: { connectionId: reviewer, model: "anthropic/claude-sonnet-4.5" } });
    expect((await snap(id)).task.turns.at(-1)).toMatchObject({ purpose: "prepare", connectionId: reviewer, label: "OpenRouter · anthropic/claude-sonnet-4.5" });
  });

  it("a check run webhook on the task's PR makes the watch read now", async () => {
    fakeModels((system) => (/spec council/.test(system) ? councilClean : JSON.stringify({ verdict: "approve", summary: "Fine.", findings: [] })));
    const { u, project, gh } = await setup({ reviewer: true });
    await env.DB.prepare(`INSERT INTO scm_installations (installation_id, provider, account_id, account_login, created_at) VALUES ('777', 'github', ?, 'acme', ?) ON CONFLICT DO NOTHING`).bind(u.account.id, Date.now()).run();
    const id = await createTask(u, project.id);
    await stub(id).drain();
    await finishTurn(id, { ok: true, text: SPEC });
    await stub(id).drain();
    await u.api("POST", `/api/coding/v2/tasks/${id}/commands`, { type: "spec.approve" });
    for (const r of [{ ok: true }, { ok: true, sha: "a".repeat(40) }, { ok: true, checks: [] }] as JobResult[]) {
      await stub(id).drain();
      await finishTurn(id, r);
    }
    await stub(id).drain();
    expect((await snap(id)).task.stage).toBe("human_review");
    gh.checks.set("a".repeat(40), [{ id: 55, name: "ci", status: "completed", conclusion: "success", html_url: "https://ci/55", started_at: "2026-10-31T00:00:00Z" }]);
    const { hmacSha256Hex } = await import("../src/crypto");
    const payload = JSON.stringify({ action: "completed", installation: { id: 777 }, repository: { full_name: "acme/todo" }, check_run: { head_sha: "a".repeat(40), pull_requests: [{ number: 1 }] } });
    const res = await call("POST", "/hooks/github", { body: payload, headers: { "x-github-event": "check_run", "x-hub-signature-256": `sha256=${await hmacSha256Hex(env.GITHUB_WEBHOOK_SECRET!, payload)}` } });
    expect(res.status).toBe(200);
    await stub(id).drain();
    const s = (await snap(id)).task;
    expect(s.ci).toEqual([{ id: 55, name: "ci", required: false, status: "success", url: "https://ci/55" }]);
    expect(s.ciGreen).toBe(true);
    const merge = await u.api("POST", `/api/coding/v2/tasks/${id}/commands`, { type: "merge.request" });
    expect(merge.json.receipt.status).toBe("applied");
    await stub(id).drain();
    expect(gh.pulls[0]).toMatchObject({ merged: true });
    expect((await snap(id)).task.stage).toBe("settled");
  });
});

describe("the builder's MCP task tools", () => {
  it("list and call while the turn runs; a token for a finished turn gets 'This turn is over'", async () => {
    const { u, project } = await setup();
    const id = await createTask(u, project.id);
    await stub(id).drain();
    const token = await issueTaskToken(env, { accountId: u.account.id, taskId: id, turnId: "t1" }, 60_000);
    const rpc = (method: string, params: object = {}, tok = token) => call("POST", "/api/mcp", { body: { jsonrpc: "2.0", id: 1, method, params }, headers: { authorization: `Bearer ${tok}` } });
    const tools = (await rpc("tools/list")).json.result.tools.map((t: { name: string }) => t.name);
    expect(tools).toEqual(["task_read", "report_acceptance", "request_human", "link_pull_request", "watch_pull_request", "unwatch_pull_request"]);
    const read = await rpc("tools/call", { name: "task_read", arguments: {} });
    expect(JSON.parse(read.json.result.content[0].text)).toMatchObject({ title: "Add dark mode", stage: "drafting" });
    const rep = await rpc("tools/call", { name: "report_acceptance", arguments: { items: [{ item: "Toggle", done: true }] } });
    expect(rep.json.result).toMatchObject({ isError: false, content: [{ text: "Recorded 1 acceptance item." }] });
    expect((await snap(id)).task.acceptance).toEqual([{ item: "Toggle", done: true }]);
    await rpc("tools/call", { name: "request_human", arguments: { question: "Follow the system theme?" } });
    expect((await snap(id)).task.questions.at(-1)).toMatchObject({ source: "agent", question: "Follow the system theme?" });
    await finishTurn(id, { ok: true, text: SPEC });
    expect((await rpc("tools/list")).json.error).toEqual({ code: -32002, message: "This turn is over" });
    expect((await rpc("tools/list", {}, `${token}x`)).status).toBe(401);
  });
});
