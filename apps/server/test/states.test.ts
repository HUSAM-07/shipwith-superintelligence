// Races between a state change and whatever was already under way: a run stopped while its model
// answers, a board task deleted before or after its run started, a routine deleted while it fires, a
// computer asked to sleep while it works, two answers to the same review, a dry run cut short.
import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import type { RunRecord } from "@shipwith/core";
import { applyMigration, type ApplyIO } from "../src/connectors/supabase";
import { signUp } from "./client";
import { json, useFakeFetch } from "./fakeFetch";

const net = useFakeFetch();
const OR = "https://openrouter.test/api/v1";
const botOf = (id: string): any => env.BOT.get(env.BOT.idFromName(id));

async function withBot() {
  const u = await signUp();
  const bot = (await u.api("GET", "/api/bots")).json[0] as { id: string };
  return { u, bot };
}

/** Private parts of a Durable Object, for setting a scene the API can't time. */
const inside = <T>(stub: any, fn: (o: any, sql: SqlStorage) => T | Promise<T>): Promise<T> => (runInDurableObject as any)(stub, (o: any, state: DurableObjectState) => fn(o, state.storage.sql));

/** The run as the bot stored it. */
const stored = (botId: string, runId: string) => inside(botOf(botId), (o) => o.getRunSync(runId) as RunRecord);

const run = (botId: string, over: Partial<RunRecord> = {}): RunRecord => ({ id: `run_${crypto.randomUUID()}`, botId, engine: "workflows", status: "running", wakeIds: [], primaryKind: "user_message", surface: "web", replyTo: null, thread: "dm", steps: 0, usage: { promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0 }, loadedTools: [], startedAt: Date.now(), ...over }) as RunRecord;
const addEvent = (sql: SqlStorage, id: string, taskId: string, status: string, runId: string | null) =>
  sql.exec(`INSERT INTO inbox (id, kind, priority, dedupe_key, surface, text, thread, meta, received_at, status, run_id) VALUES (?, 'task', 80, ?, 'web', 'Task', 'dm', ?, ?, ?, ?)`, id, id, JSON.stringify({ taskId }), Date.now(), status, runId);

describe("agent runs", () => {
  it("stopped while the model answers: stays stopped, and the late reply never shows", async () => {
    const { u, bot } = await withBot();
    net.on(`${OR}/models`, () => json(200, { data: [{ id: "openai/gpt-5.5" }] }));
    net.on(`${OR}/key`, () => json(200, { data: {} }));
    let answered = false;
    net.on(`${OR}/chat/completions`, async () => {
      const [active] = (await u.api("GET", `/api/bots/${bot.id}/runs`)).json as RunRecord[];
      expect((await botOf(bot.id).cancelRun(active.id)).status).toBe("cancelled");
      answered = true;
      return json(200, { id: "g", model: "m", choices: [{ index: 0, message: { role: "assistant", content: "Too late." }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.01 } });
    });
    expect((await u.api("PUT", "/api/keys/openrouter", { key: "sk-or-v1-test-0001" })).status).toBe(200);
    const { runId } = await botOf(bot.id).postUserMessage({ text: "hi", surface: "web" });
    await vi.waitFor(async () => {
      expect(answered).toBe(true);
      expect((await stored(bot.id, runId!)).steps).toBe(1);
    }, 5000);
    const after = await stored(bot.id, runId!);
    expect(after).toMatchObject({ status: "cancelled", endedAt: expect.any(Number) });
    expect(after.usage.cost).toBeGreaterThan(0);
    const shown = JSON.stringify((await u.api("GET", `/api/bots/${bot.id}/messages`)).json);
    expect(shown).toContain('"hi"');
    expect(shown).not.toContain("Too late.");
  });

  it("a message sent again is answered the same, and stored once", async () => {
    const { u, bot } = await withBot();
    await inside(botOf(bot.id), (o) => o.insertRun(run(bot.id)));
    const send = () => u.api("POST", `/api/bots/${bot.id}/messages`, { text: "once", clientId: "c1" });
    const [a, b] = await Promise.all([send(), send()]);
    expect(a.json.entry.wake.clientId).toBe("c1");
    expect(b.json.entry.id).toBe(a.json.entry.id);
    const list = (await u.api("GET", `/api/bots/${bot.id}/messages`)).json as { text: string }[];
    expect(list.filter((m) => m.text === "once")).toHaveLength(1);
    // Taken back, then sent again by a retry: it stays taken back.
    const [note] = (await u.api("GET", `/api/bots/${bot.id}/inbox`)).json as { id: string }[];
    await u.api("DELETE", `/api/bots/${bot.id}/inbox/${note.id}`);
    expect((await send()).json).toMatchObject({ entry: null, queued: false });
  });

  it("goes back to running the moment its last approval is decided, not while another waits", async () => {
    const { bot } = await withBot();
    await inside(botOf(bot.id), async (o, sql) => {
      const r = run(bot.id, { status: "waiting_approval" });
      o.insertRun(r);
      for (const id of ["a1", "a2"]) sql.exec(`INSERT INTO approvals (id, run_id, status, data, expires_at) VALUES (?, ?, 'pending', ?, ?)`, id, r.id, JSON.stringify({ id, botId: bot.id, runId: r.id, status: "pending", tool: "shell", args: {}, expiresAt: Date.now() + 60_000 }), Date.now() + 60_000);
      await o.resolveApproval("a1", "approve");
      expect(o.getRunSync(r.id).status).toBe("waiting_approval");
      await o.resolveApproval("a2", "reject");
      expect(o.getRunSync(r.id).status).toBe("running");
    });
  });
});

describe("board tasks", () => {
  it("deleting one stops only the run it started", async () => {
    const { bot } = await withBot();
    await inside(botOf(bot.id), async (o, sql) => {
      // Waiting behind a chat: leaves the queue; the chat goes on.
      const chat = run(bot.id);
      o.insertRun(chat);
      addEvent(sql, "e1", "t1", "pending", null);
      await o.cancelTask("t1");
      expect(sql.exec(`SELECT status FROM inbox WHERE id = 'e1'`).one()).toEqual({ status: "skipped" });
      // Read by the chat's run partway: still the chat's run.
      addEvent(sql, "e2", "t2", "running", chat.id);
      await o.cancelTask("t2");
      expect(o.getRunSync(chat.id).status).toBe("running");
      o.moveRun(chat.id, "completed");
      // Its own run stops.
      const own = run(bot.id, { primaryKind: "task", wakeIds: ["e3"] });
      o.insertRun(own);
      addEvent(sql, "e3", "t3", "running", own.id);
      await o.cancelTask("t3");
      expect(o.getRunSync(own.id).status).toBe("cancelled");
    });
  });

  it("queued behind a chat, a task isn't tied to the chat's run, and deleting it leaves the chat alone", async () => {
    const { u, bot } = await withBot();
    const project = (await u.api("POST", "/api/projects", { name: "Board" })).json;
    await env.DB.prepare(`UPDATE bots SET project_id = ? WHERE id = ?`).bind(project.id, bot.id).run();
    const chat = run(bot.id);
    await inside(botOf(bot.id), (o) => o.insertRun(chat));
    const hub: any = env.HUB.get(env.HUB.idFromName(u.account.id));
    await env.DB.prepare(`INSERT INTO tasks (id, account_id, project_id, title, body, services, estimate_min, estimating, status, position, created_by, created_at) VALUES ('tb1', ?, ?, 'T', '', '[]', 5, 0, 'unassigned', 0, 'user', ?)`).bind(u.account.id, project.id, Date.now()).run();
    expect(await hub.assign(u.account.id, "tb1", bot.id)).toMatchObject({ status: "running", runId: null });
    await hub.deleteTask(u.account.id, "tb1");
    expect((await stored(bot.id, chat.id)).status).toBe("running");
    expect(await botOf(bot.id).taskActive("tb1")).toBe(false);
  });
});

describe("routines", () => {
  const firing = async (during: (o: any, id: string) => Promise<unknown>) => {
    const { bot } = await withBot();
    return inside(botOf(bot.id), async (o) => {
      const r = await o.addRoutine({ name: "Daily", cron: "0 9 * * *", prompt: "go" });
      o.wake = async () => (await during(o, r.id), { eventId: "e", runId: null, queued: false, duplicate: false });
      await o.runRoutineNow(r.id);
      return (await o.routines()) as { name: string; lastRunAt?: number }[];
    });
  };
  it("deleted while it fires: stays deleted", async () => expect(await firing((o, id) => o.deleteRoutine(id))).toEqual([]));
  it("edited while it fires: keeps the edit and the run time", async () =>
    expect(await firing((o, id) => o.updateRoutine(id, { name: "Weekly" }))).toEqual([expect.objectContaining({ name: "Weekly", lastRunAt: expect.any(Number) })]));
});

describe("the computer", () => {
  /** A container that records what happened to it; commands and snapshots finish when told to. */
  function fakeContainer() {
    const log: string[] = [];
    const gates = new Map<string, () => void>();
    const c = {
      running: true,
      log,
      release: (name: string) => gates.get(name)!(),
      waiting: (name: string) => vi.waitFor(() => expect(gates.has(name)).toBe(true)),
      start: () => (log.push("start"), (c.running = true)),
      setInactivityTimeout: async () => {},
      snapshotContainer: async () => (log.push("snapshot"), await c.gate("snapshot"), { id: "snap" }),
      destroy: async () => (log.push("destroy"), await c.gate("destroy"), void (c.running = false)),
      held: new Set<string>(),
      gate: (name: string) => (c.held.has(name) ? new Promise<void>((r) => gates.set(name, r)) : Promise.resolve()),
      exec: async (args: string[]) => {
        const cmd = args.at(-1)!;
        const done = c.gate(cmd).then(() => (log.push(`ran ${cmd}`), 0));
        return { exitCode: done, output: async () => ({ exitCode: await done, stdout: new Uint8Array(), stderr: new Uint8Array() }), kill() {} };
      },
    };
    return c;
  }
  const withComputer = (fn: (o: any, c: ReturnType<typeof fakeContainer>) => Promise<void>) =>
    inside(env.COMPUTER.get(env.COMPUTER.idFromName(crypto.randomUUID())), async (o) => {
      const c = fakeContainer();
      Object.defineProperty(o, "container", { value: c });
      o.kvSet("image_rev", "x");
      await fn(o, c);
    });

  it("never sleeps under a running command, however long it's quiet", () =>
    withComputer(async (o, c) => {
      c.held.add("build");
      const cmd = o.exec("build");
      await c.waiting("build");
      o.kvSet("last_active", "1"); // hours ago
      await o.alarm();
      expect(await o.sleep()).toEqual({ snapshot: null, busy: true });
      expect(c.log).toEqual([]);
      c.release("build");
      expect((await cmd).exitCode).toBe(0);
      expect(await o.sleep()).toEqual({ snapshot: "snap" });
      expect(c.log.at(-1)).toBe("destroy");
    }));

  it("stays awake if it was used while being saved", () =>
    withComputer(async (o, c) => {
      c.held.add("snapshot");
      const sleeping = o.sleep();
      await c.waiting("snapshot");
      await o.exec("quick");
      c.release("snapshot");
      expect(await sleeping).toEqual({ snapshot: null, busy: true });
      expect(c.log).not.toContain("destroy");
    }));

  it("a command that arrives while it's stopping waits, then wakes it", () =>
    withComputer(async (o, c) => {
      c.held.add("destroy");
      const sleeping = o.sleep();
      await c.waiting("destroy");
      const cmd = o.exec("late");
      c.release("destroy");
      await sleeping;
      expect((await cmd).exitCode).toBe(0);
      expect(c.log.indexOf("start")).toBeGreaterThan(c.log.indexOf("destroy"));
      expect(c.log.indexOf("ran late")).toBeGreaterThan(c.log.indexOf("start"));
    }));
});

describe("coding tasks", () => {
  it("approved twice at once: one build, and the other is told; cancelled: nothing is sent", async () => {
    const u = await signUp();
    const project = (await u.api("POST", "/api/projects", { name: "Code" })).json;
    await env.DB.prepare(`UPDATE projects SET repo = ?, agent = ? WHERE id = ?`).bind(JSON.stringify({ provider: "github", fullName: "acme/todo", installationId: "7", defaultBranch: "main", cloneUrl: "https://github.example/acme/todo.git" }), JSON.stringify({ driver: "claude-code", host: "local", runnerId: null, model: null }), project.id).run();
    net.on("https://github.test", () => json(201, { token: "ghs_1", expires_at: new Date(Date.now() + 3600e3).toISOString() }));
    await env.DB.prepare(`INSERT INTO tasks (id, account_id, project_id, title, body, services, estimate_min, estimating, status, position, created_by, created_at, kind, stage, spec, branch, docs) VALUES ('tc1', ?, ?, 'T', '', '[]', 0, 0, 'running', 0, 'user', ?, 'spec_to_pr', 'spec_review', '# S', 'b', '[]')`).bind(u.account.id, project.id, Date.now()).run();
    const jobs = () => inside(env.HUB.get(env.HUB.idFromName(u.account.id)), (_o, sql) => sql.exec<{ purpose: string; status: string }>(`SELECT purpose, status FROM coding_jobs`).toArray());
    const both = await Promise.all([1, 2].map(() => u.api("POST", "/api/coding/tasks/tc1/approve", {})));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await jobs()).toEqual([{ purpose: "build", status: "queued" }]);
    expect((await u.api("POST", "/api/coding/tasks/tc1/cancel", {})).json).toMatchObject({ stage: "cancelled" });
    expect(await jobs()).toEqual([{ purpose: "build", status: "done" }]);
  });
});

describe("migrations", () => {
  it("a dry run cut short is done again before anything is applied", async () => {
    const sql = "create table notes (id int);";
    let state: any = null;
    const queries: string[] = [];
    const io = (q: ApplyIO["q"]): ApplyIO => ({ q, load: () => structuredClone(state), save: (s) => void (state = structuredClone(s)), ctx: { callId: "c", progress: () => {} } as ApplyIO["ctx"] });
    const project = { ref: "abc", name: "P" } as Parameters<typeof applyMigration>[1];
    void applyMigration(io(() => new Promise(() => {})), project, "m", sql); // evicted here
    expect(state.view.status).toBe("checking");
    const r = await applyMigration(io(async (q) => (queries.push(q), Promise.reject(new Error("syntax error")))), project, "m", sql);
    expect(r).toMatchObject({ ok: false, output: expect.stringContaining("nothing was applied") });
    expect(queries).toEqual([expect.stringMatching(/^begin;[\s\S]*rollback;$/)]);
  });
});
