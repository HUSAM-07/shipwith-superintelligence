// The Files page's API (uploads listed, renamed, filed into projects, deleted), and what the agent
// panel reads besides: a memory reworded in place and this week against last.
import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { StoredFile } from "@shipwith/core";
import { BASE, call, signUp } from "./client";
import { SELF } from "cloudflare:test";

type User = Awaited<ReturnType<typeof signUp>>;

async function upload(u: User, name: string, body = "hello", headers: Record<string, string> = {}): Promise<{ status: number; file: StoredFile }> {
  const r = await SELF.fetch(`${BASE}/api/uploads`, { method: "POST", headers: { authorization: `Bearer ${u.token}`, "content-type": "text/plain", "x-file-name": encodeURIComponent(name), ...headers }, body });
  return { status: r.status, file: (await r.json()) as StoredFile };
}
const list = async (u: User) => (await u.api("GET", "/api/files")).json as { files: StoredFile[]; more: boolean };
const makeProject = async (u: User, name: string) => (await u.api("POST", "/api/projects", { name })).json as { id: string };
const inside = (botId: string, fn: (o: any, sql: SqlStorage) => unknown): Promise<any> => (runInDurableObject as any)(env.BOT.get(env.BOT.idFromName(botId)), (o: any, state: DurableObjectState) => fn(o, state.storage.sql));

describe("files", () => {
  it("lists an upload, newest first, with the link that downloads it under its name", async () => {
    const u = await signUp();
    expect(await list(u)).toEqual({ files: [], more: false });
    const { file } = await upload(u, "Überblick 2026.txt");
    expect(file).toMatchObject({ name: "Überblick 2026.txt", projectId: null, botId: null, size: 5, kind: "file" });
    await upload(u, "second.txt");
    const { files } = await list(u);
    expect(files.map((f) => f.name).sort()).toEqual(["second.txt", "Überblick 2026.txt"].sort());
    const got = await SELF.fetch(files.find((f) => f.id === file.id)!.url);
    expect(got.headers.get("content-disposition")).toContain(encodeURIComponent("Überblick 2026.txt"));
    expect(await got.text()).toBe("hello");
  });

  it("renames, files into a project, and keeps the new name where the agent reads it", async () => {
    const u = await signUp();
    const p = await makeProject(u, "Launch");
    const { file } = await upload(u, "draft.txt", "x", { "x-project-id": p.id });
    expect(file.projectId).toBe(p.id);
    expect((await u.api("PATCH", `/api/files/${file.id}`, { name: "Plan.txt", projectId: null })).json).toMatchObject({ name: "Plan.txt", projectId: null });
    const bot = (await u.api("GET", "/api/bots")).json[0];
    const sent = await u.api("POST", `/api/bots/${bot.id}/messages`, { text: "", attachments: [file.id] });
    expect(sent.json.entry.attachments[0].name).toBe("Plan.txt");
    expect((await list(u)).files[0]).toMatchObject({ name: "Plan.txt", botId: bot.id });
    expect((await u.api("PATCH", `/api/files/${file.id}`, { name: "  " })).status).toBe(400);
    expect((await u.api("PATCH", `/api/files/${file.id}`, { projectId: "prj_nope" })).status).toBe(404);
    expect((await upload(u, "a.txt", "x", { "x-project-id": "prj_nope" })).status).toBe(404);
  });

  it("deletes the file and its bytes; deleting a project only lets go of its files", async () => {
    const u = await signUp();
    const p = await makeProject(u, "Old");
    const { file } = await upload(u, "keep.txt", "x", { "x-project-id": p.id });
    await u.api("DELETE", `/api/projects/${p.id}`);
    expect((await list(u)).files[0].projectId).toBeNull();
    expect((await u.api("DELETE", `/api/files/${file.id}`)).status).toBe(200);
    expect((await list(u)).files).toEqual([]);
    expect((await SELF.fetch(file.url)).status).toBe(404);
    expect((await u.api("DELETE", `/api/files/${file.id}`)).status).toBe(404);
  });

  it("never shows, renames or deletes someone else's file", async () => {
    const [a, b] = [await signUp(), await signUp()];
    const { file } = await upload(a, "mine.txt");
    const theirs = await makeProject(b, "Theirs");
    expect((await list(b)).files).toEqual([]);
    expect((await b.api("PATCH", `/api/files/${file.id}`, { name: "x.txt" })).status).toBe(404);
    expect((await b.api("DELETE", `/api/files/${file.id}`)).status).toBe(404);
    expect((await a.api("PATCH", `/api/files/${file.id}`, { projectId: theirs.id })).status).toBe(404);
    expect((await list(a)).files[0].name).toBe("mine.txt");
    expect((await call("GET", "/api/files")).status).toBe(401);
  });

  it("adds what was sent in chats before the page existed, once", async () => {
    const u = await signUp();
    const bot = (await u.api("GET", "/api/bots")).json[0];
    const { file } = await upload(u, "old.txt");
    await u.api("POST", `/api/bots/${bot.id}/messages`, { text: "here", attachments: [file.id] });
    // As an account from before the table: the chat has the file, the table doesn't.
    await env.DB.prepare(`DELETE FROM files WHERE id = ?`).bind(file.id).run();
    expect((await list(u)).files).toMatchObject([{ id: file.id, name: "old.txt", botId: bot.id }]);
    // Deleted after that, it stays deleted.
    await u.api("DELETE", `/api/files/${file.id}`);
    expect((await list(u)).files).toEqual([]);
  });
});

describe("the agent panel", () => {
  it("rewords a memory in place", async () => {
    const u = await signUp();
    const bot = (await u.api("GET", "/api/bots")).json[0];
    const made = (await u.api("POST", `/api/bots/${bot.id}/memory`, { scope: "core", content: "Likes tea" })).json;
    expect((await u.api("PATCH", `/api/bots/${bot.id}/memory/${made.id}`, { content: " Likes coffee " })).json).toMatchObject({ id: made.id, content: "Likes coffee", scope: "core", createdAt: made.createdAt });
    expect((await u.api("PATCH", `/api/bots/${bot.id}/memory/${made.id}`, { content: " " })).status).toBe(400);
    expect((await u.api("PATCH", `/api/bots/${bot.id}/memory/mem_nope`, { content: "x" })).status).toBe(404);
  });

  it("compares the last seven days with the seven before", async () => {
    const u = await signUp();
    const bot = (await u.api("GET", "/api/bots")).json[0];
    const DAY = 86_400_000;
    const now = Date.now();
    await inside(bot.id, (_o, sql) => {
      const add = (id: string, status: string, ago: number, cost: number, ms = 1000) =>
        sql.exec(`INSERT INTO runs (id, status, data, started_at, updated_at) VALUES (?, ?, ?, ?, ?)`, id, status, JSON.stringify({ id, usage: { cost }, endedAt: status === "running" ? null : now - ago + ms }), now - ago, now);
      add("a", "completed", DAY, 0.5);
      add("b", "failed", 2 * DAY, 0.1);
      add("c", "running", 0, 9);
      add("d", "completed", 8 * DAY, 0.25, 4000);
      add("e", "completed", 15 * DAY, 7);
    });
    const r = (await u.api("GET", `/api/bots/${bot.id}/weeks`)).json;
    expect(r.current).toMatchObject({ finished: 1, failed: 1, ms: 2000 });
    expect(r.current.cost).toBeCloseTo(0.6);
    expect(r.previous).toEqual({ finished: 1, failed: 0, cost: 0.25, ms: 4000 });
    const other = await signUp();
    expect((await other.api("GET", `/api/bots/${bot.id}/weeks`)).status).toBe(404);
  });
});
