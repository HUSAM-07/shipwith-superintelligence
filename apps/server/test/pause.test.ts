// The pause switch: nothing writes while it's on, the file copy keeps metadata, and it's off by default.
import { createExecutionContext, env, runInDurableObject, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { copyFiles, pausedResponse } from "../src/pause";
import { signUp } from "./client";

const on = { ...env, PAUSED: "1" } as typeof env;
const ask = async (path: string, init?: RequestInit, e = on) => {
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(`http://localhost:8787${path}`, init), e, ctx);
  await waitOnExecutionContext(ctx);
  return res;
};

describe("pause", () => {
  it("is off unless the variable is set", async () => {
    expect(pausedResponse(new Request("http://localhost:8787/api/bots"), env)).toBeNull();
    expect((await ask("/api/bots", {}, env)).status).toBe(401);
  });

  it("answers 503 to the API, webhooks, file links and pages, but not the health check", async () => {
    for (const path of ["/api/bots", "/hooks/github", "/internal/mcp", "/f/x"]) {
      const res = await ask(path, { method: "POST" });
      expect(res.status, path).toBe(503);
      expect(res.headers.get("retry-after")).toBe("60");
      expect(((await res.json()) as { error: string }).error).toContain("paused");
    }
    const page = await ask("/", { headers: { accept: "text/html" } });
    expect(page.status).toBe(503);
    expect(await page.text()).toContain("Back in a few minutes");
    expect(await (await ask("/api/health")).json()).toMatchObject({ ok: true, name: "shipwith" });
  });

  it("puts off alarms and closes sockets without acting on their messages", async () => {
    const u = await signUp();
    const bot = (await u.api("GET", "/api/bots")).json[0] as { id: string };
    for (const stub of [env.BOT.get(env.BOT.idFromName(bot.id)), env.HUB.get(env.HUB.idFromName("a")), env.COMPUTER.get(env.COMPUTER.idFromName("a")), env.TASK.get(env.TASK.idFromName("t"))]) {
      await (runInDurableObject as any)(stub, async (o: any, state: DurableObjectState) => {
        const was = o.env;
        o.env = on;
        await state.storage.deleteAlarm();
        await o.alarm();
        expect(await state.storage.getAlarm()).toBeGreaterThan(Date.now() + 50_000);
        await state.storage.deleteAlarm();
        o.env = was;
      });
    }
    await (runInDurableObject as any)(env.HUB.get(env.HUB.idFromName("a")), async (o: any) => {
      const was = o.env;
      o.env = on;
      const calls: unknown[][] = [];
      await o.webSocketMessage({ close: (...a: unknown[]) => calls.push(a), send: () => calls.push(["sent"]) }, `{"type":"ping"}`);
      expect(calls).toEqual([[1013, "paused"]]);
      o.env = was;
    });
  });

  it("copies files with their metadata, only once, and leaves the originals", async () => {
    const mem = new Map<string, { bytes: ArrayBuffer; http: any; custom: any }>();
    // The test config has one bucket, so the new one is a stand-in that keeps what it's given.
    const next = {
      head: async (k: string) => {
        const o = mem.get(k);
        return o ? { ...(await env.FILES.head(k)), size: o.bytes.byteLength, etag: (await env.FILES.head(k))!.etag, customMetadata: o.custom, httpMetadata: o.http } : null;
      },
      put: async (k: string, body: ReadableStream, opt: any) => void mem.set(k, { bytes: await new Response(body).arrayBuffer(), http: opt.httpMetadata, custom: opt.customMetadata }),
    } as unknown as R2Bucket;
    const e = { ...on, FILES_NEXT: next } as typeof env;
    await env.FILES.put("uploads/one", "hello", { httpMetadata: { contentType: "text/plain" }, customMetadata: { accountId: "acc", name: "a.txt" } });
    await env.FILES.put("computers/two", "bytes", { customMetadata: { at: "1" } });
    expect(await copyFiles(e)).toEqual({ seen: 2, copied: 2, failed: 0 });
    expect(mem.get("uploads/one")).toMatchObject({ http: { contentType: "text/plain" }, custom: { accountId: "acc", name: "a.txt" } });
    expect(new TextDecoder().decode(mem.get("uploads/one")!.bytes)).toBe("hello");
    expect(await copyFiles(e)).toEqual({ seen: 2, copied: 0, failed: 0 });
    // The mistake R2's S3 API makes: same bytes, lowercased name. It must be copied again.
    mem.get("uploads/one")!.custom = { accountid: "acc", name: "a.txt" };
    expect((await copyFiles(e)).copied).toBe(1);
    expect(await env.FILES.head("uploads/one")).not.toBeNull();
    expect(await copyFiles(on)).toEqual({ seen: 0, copied: 0, failed: 0 });
  });
});
