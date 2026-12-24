// The pause switch (`PAUSED`): stops everything that writes to D1 and R2 while they are being moved.
// Requests get a 503, agents' alarms wait, open sockets are closed (clients reconnect once it's over),
// and the cron only copies files to the new bucket. Off unless the variable is set.
import type { Env } from "./env";

export const paused = (env: Env): boolean => Boolean(env.PAUSED);

const RETRY_SECONDS = 60;
const MESSAGE = "shipwith is paused for a few minutes while we move its data. Nothing is lost; try again shortly.";

/** The answer to a request during a pause, or null for the few that are safe to serve. */
export function pausedResponse(request: Request, env: Env): Response | null {
  if (!paused(env)) return null;
  const { pathname } = new URL(request.url);
  // Deploys check this one, and it reads nothing.
  if (pathname === "/api/health") return null;
  const headers = { "retry-after": String(RETRY_SECONDS), "cache-control": "no-store" };
  if (request.method === "GET" && request.headers.get("accept")?.includes("text/html")) {
    return new Response(PAGE, { status: 503, headers: { ...headers, "content-type": "text/html; charset=utf-8" } });
  }
  return Response.json({ error: MESSAGE }, { status: 503, headers });
}

/** For alarms: true (and asks again in a minute) during a pause, so due work waits instead of running. */
export async function deferAlarm(env: Env, storage: DurableObjectStorage): Promise<boolean> {
  if (!paused(env)) return false;
  await storage.setAlarm(Date.now() + RETRY_SECONDS * 1000);
  return true;
}

const PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="refresh" content="${RETRY_SECONDS}"><title>shipwith is paused</title>
<style>:root{color-scheme:light dark}body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.5 system-ui,sans-serif}main{max-width:26rem;padding:2rem}h1{font-size:1.25rem;font-weight:600}</style>
<main><h1>Back in a few minutes</h1><p>${MESSAGE}</p></main></html>`;

// A file uploaded in parts has an etag ("…-3") that a copy in one part can't have.
const same = (a: R2Object, b: R2Object | null) =>
  b !== null && a.size === b.size && (a.etag === b.etag || a.etag.includes("-")) && fields(a.customMetadata) === fields(b.customMetadata) && fields({ ...a.httpMetadata }) === fields({ ...b.httpMetadata });
const fields = (m: Record<string, unknown> = {}) => JSON.stringify(Object.entries(m).sort(([a], [b]) => (a < b ? -1 : 1)));

/**
 * Copies what's missing or different in `FILES_NEXT`, metadata included. Through the bindings, as
 * R2's S3 API lowercases metadata names (`accountId`). Safe to repeat; never deletes.
 */
export async function copyFiles(env: Env): Promise<{ seen: number; copied: number; failed: number }> {
  const to = env.FILES_NEXT;
  const n = { seen: 0, copied: 0, failed: 0 };
  if (!to) return n;
  let cursor: string | undefined;
  do {
    const page = await env.FILES.list({ cursor });
    for (const { key } of page.objects) {
      n.seen++;
      try {
        const from = await env.FILES.head(key);
        const there = await to.head(key);
        if (!from || same(from, there)) continue;
        const obj = await env.FILES.get(key);
        if (!obj) continue;
        await to.put(key, obj.body, { httpMetadata: obj.httpMetadata, customMetadata: obj.customMetadata });
        n.copied++;
      } catch (err) {
        n.failed++;
        console.error("copying a file failed", err);
      }
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return n;
}
