// shipwith app server — the single Cloudflare Worker every surface talks to.
import { app } from "./api";
import { dispatchApp } from "./coding-api";
import { handleMacDownload } from "./downloads";
import type { Env } from "./env";
import { runMaintenance } from "./maintenance";
import { copyFiles, paused, pausedResponse } from "./pause";
import { handlePreview, isPreviewHost } from "./preview/router";

export { BotAgent } from "./do/bot";
export { AccountHub } from "./do/hub";
export { Computer } from "./do/computer";
export { SpecTask } from "./do/spec-task";
export { AgentRunWorkflow } from "./engine/workflows";

/**
 * Build output under /assets/ is content-hashed, so browsers may keep it for a year without
 * asking again. Everything else (the page, sw.js, the manifest) keeps the default revalidation.
 *
 * A missing file (anything under /assets/, or a path ending in an extension like /og.png) is a
 * 404. The asset binding's single-page fallback would otherwise answer it with index.html (200):
 * the year-long header would pin that in the browser under a script's URL, and link-preview
 * crawlers (X, Slack) take an HTML 200 for a broken image or robots.txt. App routes never end in
 * an extension and no file the build emits is HTML apart from index.html, so an HTML answer there
 * is always the fallback. The 404 isn't cached: a file missing mid-deploy can exist a moment later.
 */
function withCacheHeaders(path: string, res: Response): Response {
  const isFile = path.startsWith("/assets/") || /\.[a-z0-9]+$/i.test(path);
  if (!isFile || !res.ok) return res;
  if (res.headers.get("content-type")?.includes("text/html") && !path.endsWith(".html")) {
    return new Response("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
  }
  if (!path.startsWith("/assets/")) return res;
  const out = new Response(res.body, res);
  out.headers.set("cache-control", "public, max-age=31536000, immutable");
  return out;
}

/** Other names for the app: from before the rename to shipwith, and the Worker's own. */
const LEGACY_HOSTS = new Set(["drake.ihusam.tech", "shipwith.morrow-invitations.workers.dev"]);

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const stop = pausedResponse(request, env);
    if (stop) return stop;
    const url = new URL(request.url);
    // Live previews (c-<key>-<port>.<PREVIEW_DOMAIN>) are their own origin; see preview/router.ts.
    if (isPreviewHost(url.host, env)) return handlePreview(request, env);
    // Managed apps (<app>.apps.shipwith.si) are user Workers in the dispatch namespace.
    const appResponse = await dispatchApp(request, env);
    if (appResponse) return appResponse;
    if (["/api/", "/hooks/", "/internal/", "/f/"].some((p) => url.pathname.startsWith(p))) {
      return app.fetch(request, env, ctx);
    }
    if (url.pathname === "/download/mac" && request.method === "GET") return handleMacDownload(request);
    // Old name: send people to the new address (APIs, webhooks and file links above keep working there).
    const home = new URL(env.PUBLIC_URL);
    if (LEGACY_HOSTS.has(url.hostname) && url.hostname !== home.hostname) {
      return Response.redirect(`${home.origin}${url.pathname}${url.search}`, 301);
    }
    if (env.ASSETS) return withCacheHeaders(url.pathname, await env.ASSETS.fetch(request));
    return new Response("shipwith API server. Build the web app (pnpm --filter @shipwith/web build) to serve the UI.", { status: 200 });
  },

  /** Every 15 minutes (wrangler.jsonc triggers): reconcile and prune. */
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    if (paused(env)) {
      ctx.waitUntil(copyFiles(env).then((r) => console.log("copied files", JSON.stringify(r))));
      return;
    }
    ctx.waitUntil(
      runMaintenance(env)
        .then((r) => console.log("maintenance", JSON.stringify(r)))
        .catch((err) => console.error("maintenance failed", err)),
    );
  },
} satisfies ExportedHandler<Env>;
