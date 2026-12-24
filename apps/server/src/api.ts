import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import {
  AVATAR_COLORS,
  BOT_COLORS,
  BOT_EMOJIS,
  PERMISSION_MODES,
  PROVIDERS,
  avatarColor,
  isApiProvider,
  isModelProvider,
  parseAvatar,
  id as newId,
  isValidCron,
  validateWidget,
  pick,
  slugify,
  type Approval,
  type BotAvatar,
  type BotConfig,
  type BotSummary,
  type BotVoice,
  type PermissionMode,
  type ProviderId,
  type StepInput,
} from "@shipwith/core";
import {
  accountForIdentity,
  accountForToken,
  approveCliLogin,
  cliLoginRequest,
  denyCliLogin,
  bearer,
  createAccount,
  createLoginCode,
  issueToken,
  linkIdentity,
  linkIdentityTo,
  listIdentities,
  login,
  pollCliLogin,
  redeemLoginCode,
  overLimit,
  requireAuth,
  revokeToken,
  tooMany,
  signInMethods,
  startCliLogin,
  unlinkIdentity,
  type AppEnv,
} from "./auth";
import { randomToken, timingSafeEqual } from "./crypto";
import { issueSocketTicket, listTokens, redeemSocketTicket, revokeTokenById } from "./sockets";
import { appHandoff, appReturn, completeAppleLogin, completeGoogleLogin, LOGIN_COOKIE, LoginError, loginProviders, onceCallback, readLoginState, startLogin, type LoginState, type Provider } from "./social";
import { handleSlackEvent, handleSlackInteractive, setupSlack, verifySlack, type SlackConfig } from "./connectors/slack";
import { completeGoogleAuth, disconnectGoogle, googleAvailable, startGoogleAuth, STATE_COOKIE, verifyGoogleState } from "./connectors/google";
import { checkOpenRouterKey, exchangeOpenRouterCode, getOpenRouterKey, removeOpenRouterKey, saveOpenRouterKey, sharedKeyAllowed } from "./connectors/openrouter";
import { listModels, providerCredentials, providerStatuses, proxyProblem, removeProviderKey, saveProviderKey, type ProviderStatus } from "./connectors/llm";
import { getConnector, once, putConnector } from "./connectors/store";
import { saveSupabase, SupabaseError, type SupabaseProject } from "./connectors/supabase";
import { boardTasks, getProject, listProjects, migrateSections, toProject, uniqueSlug, type ProjectRow } from "./board";
import { cleanFileName, deleteFile, downloadName, filesSent, IMAGE_TYPES, listFiles, loadAttachments, MAX_FILE_UPLOAD_BYTES, MAX_PREVIEW_BYTES, MAX_UPLOAD_BYTES, recordFile, storeUpload, updateFile, UPLOAD_ID, verifyFileSig } from "./files";
import { createLinkCode, handleTelegramUpdate, setupTelegram, type TelegramConfig } from "./connectors/telegram";
import type { AccountRow, AccountSettings, BotRow, Env } from "./env";
import { entitlements } from "./plans";
import { codingApi, codingPublic } from "./coding-api";
import { catalogPublic, connectionsApi } from "./connections/routes";
import { botSelection, cleanSelection } from "./connections/resolve";
import { mcpPublic } from "./mcp";
import { listNotifications, markNotificationsRead, pruneNotifications } from "./notifications";
import { cleanEmailPrefs, sendTestEmail, turnEmailOff, verifyUnsubscribe } from "./email";
import { runMaintenance } from "./maintenance";
import { previewApi } from "./preview/api";

export const app = new Hono<AppEnv>();

/** Browsers may call the API only from shipwith's own pages (the CLI and scripts send no Origin). */
function allowedOrigin(origin: string, env: Env): string | null {
  if (!origin) return null;
  let host: string;
  try {
    host = new URL(origin).hostname;
  } catch {
    return null;
  }
  const home = new URL(env.PUBLIC_URL);
  if (origin === home.origin || host === "shipwith.si" || host.endsWith(".shipwith.si")) return origin;
  // Local development: the Vite dev server talks to the local worker.
  if ((home.hostname === "localhost" || home.hostname === "127.0.0.1") && (host === "localhost" || host === "127.0.0.1")) return origin;
  return null;
}

app.use("/api/*", cors({ origin: (o, c) => allowedOrigin(o, c.env as Env), allowHeaders: ["authorization", "content-type"], allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE"] }));

// Sign-in endpoints are limited per IP and route (password guessing, code spraying); webhooks per source.
const AUTH_LIMITED = new Set(["/api/auth/signup", "/api/auth/login", "/api/auth/cli/start", "/api/auth/cli/poll", "/api/auth/exchange", "/api/runner/ticket", "/api/socket-ticket"]);
app.use("*", async (c, next) => {
  const path = c.req.path;
  const ip = c.req.header("cf-connecting-ip") ?? "local";
  if (c.req.method === "POST" && AUTH_LIMITED.has(path) && (await overLimit(c.env.AUTH_LIMIT, `${path}:${ip}`))) return tooMany(c);
  if (path.startsWith("/hooks/") && (await overLimit(c.env.HOOK_LIMIT, `${path.split("/").slice(0, 4).join("/")}:${ip}`))) return tooMany(c);
  await next();
});

// Unexpected errors: the detail goes to the logs under a request id, never to the client.
app.onError((err, c) => {
  const requestId = c.req.header("cf-ray") ?? crypto.randomUUID();
  console.error(`request ${requestId}`, err);
  return c.json({ error: "internal_error", detail: `Something went wrong on our side (request ${requestId}).`, requestId }, 500);
});

const botStub = (env: Env, botId: string) => env.BOT.get(env.BOT.idFromName(botId));
const hubStub = (env: Env, accountId: string) => env.HUB.get(env.HUB.idFromName(accountId));

/** A plan bot's background provider and model, if it names one. */
function parseBackground(raw: string | null | undefined): BotConfig["background"] {
  try {
    const b = raw ? (JSON.parse(raw) as { provider?: unknown; model?: unknown }) : null;
    return b && isApiProvider(b.provider) ? { provider: b.provider, model: typeof b.model === "string" && b.model ? b.model.slice(0, 200) : null } : null;
  } catch {
    return null;
  }
}

function parseSelection(raw: string | null | undefined): BotConfig["modelSelection"] {
  try {
    return raw ? cleanSelection(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

function rowToConfig(r: BotRow): BotConfig {
  return {
    id: r.id,
    accountId: r.account_id,
    name: r.name,
    handle: r.handle,
    role: r.role,
    model: r.model ?? undefined,
    provider: isModelProvider(r.provider) ? r.provider : undefined,
    background: parseBackground(r.background),
    modelSelection: parseSelection(r.model_selection),
    emoji: r.emoji,
    color: r.color,
    timezone: r.timezone,
    heartbeatMinutes: r.heartbeat_minutes,
    createdAt: r.created_at,
    avatar: parseAvatar(r.avatar, r.id),
    label: r.label ?? "",
    language: r.language || "auto",
    notify: r.notify !== 0,
    voice: parseVoice(r.voice),
    permission: (PERMISSION_MODES as string[]).includes(r.permission ?? "") ? (r.permission as PermissionMode) : "auto",
  };
}

function parseVoice(raw: string | null | undefined): BotVoice | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<BotVoice>;
    const rate = typeof v.rate === "number" && v.rate >= 0.5 && v.rate <= 2 ? v.rate : 1;
    return { name: typeof v.name === "string" ? v.name.slice(0, 120) : null, rate };
  } catch {
    return null;
  }
}

async function summarise(env: Env, r: BotRow): Promise<BotSummary> {
  const s = await botStub(env, r.id)
    .summary(!!r.hidden)
    .catch(() => ({ status: "idle" as const, unread: 0, attention: 0, lastMessage: null }));
  return { ...rowToConfig(r), ...s, section: r.section, projectId: r.project_id ?? null, pinned: !!r.pinned, hidden: !!r.hidden };
}

async function ownBot(c: Context<AppEnv>): Promise<BotRow | null> {
  return c.env.DB.prepare(`SELECT * FROM bots WHERE id = ? AND account_id = ?`).bind(c.req.param("id"), c.get("account").id).first<BotRow>();
}

/** Drop every bot's cached account context (skills, teammates, connections) so changes apply on the next turn. */
async function refreshBots(env: Env, accountId: string): Promise<void> {
  const rows = await env.DB.prepare(`SELECT id FROM bots WHERE account_id = ?`).bind(accountId).all<{ id: string }>();
  await Promise.all((rows.results ?? []).map((r) => botStub(env, r.id).refreshAccountContext().catch(() => {})));
}

const notFound = (c: Context) => c.json({ error: "not_found" }, 404);

/** Untyped JSON response (avoids Hono's deep type inference on RPC-returned shapes). */
const send = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

async function body<T>(c: Context): Promise<Partial<T>> {
  try {
    return (await c.req.json()) as Partial<T>;
  } catch {
    return {};
  }
}

export const PRIMARY_ROLE = `You are the user's primary assistant: a proactive generalist who gets real work done.
- Handle research, writing, planning, coding and admin tasks end to end using your computer and tools.
- Keep track of what the user cares about and follow up on open loops.
- When a task would benefit from a specialist, suggest creating a dedicated bot for it.`;

export async function createBot(env: Env, accountId: string, input: Partial<{ name: string; handle: string; role: string; emoji: string; color: string; model: string; provider: ProviderId; timezone: string; heartbeatMinutes: number | null; section: string; projectId: string | null; avatar: BotAvatar; label: string }>): Promise<BotRow> {
  const name = (input.name ?? "").trim() || "New Bot";
  let handle = slugify(input.handle || name);
  for (let i = 2; ; i++) {
    const exists = await env.DB.prepare(`SELECT 1 FROM bots WHERE account_id = ? AND handle = ?`).bind(accountId, handle).first();
    if (!exists) break;
    handle = `${slugify(input.handle || name)}-${i}`;
  }
  const row: BotRow = {
    id: newId("bot"),
    account_id: accountId,
    name,
    handle,
    role: input.role ?? "",
    model: input.model || null,
    provider: input.provider && input.provider !== "openrouter" ? input.provider : null,
    emoji: input.emoji || pick(BOT_EMOJIS, handle + accountId),
    color: input.color || pick([...AVATAR_COLORS], accountId + handle),
    timezone: input.timezone || "UTC",
    section: input.section ?? null,
    project_id: input.projectId ?? null,
    pinned: 0,
    hidden: 0,
    heartbeat_minutes: input.heartbeatMinutes ?? null,
    webhook_secret: randomToken(18),
    created_at: Date.now(),
    avatar: input.avatar ? JSON.stringify(parseAvatar(input.avatar, handle)) : null,
    label: (input.label ?? "").trim().slice(0, 60),
  };
  await env.DB.prepare(
    `INSERT INTO bots (id, account_id, name, handle, role, model, provider, emoji, color, timezone, section, project_id, pinned, hidden, heartbeat_minutes, webhook_secret, created_at, avatar, label)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?)`,
  )
    .bind(row.id, accountId, row.name, row.handle, row.role, row.model, row.provider ?? null, row.emoji, row.color, row.timezone, row.section, row.project_id, row.heartbeat_minutes, row.webhook_secret, row.created_at, row.avatar, row.label)
    .run();
  await botStub(env, row.id).init(rowToConfig(row));
  return row;
}

// =================================================================== public

app.get("/api/health", (c) => c.json({ ok: true, name: "shipwith", engine: c.env.RUN_ENGINE, llm: "byok", at: Date.now() }));

// Signed file links (see files.ts): fetched by <img> tags, the model provider and the bots' computers.
// Only images are served as what they are. Any other file is an opaque download with a sandbox
// CSP, so an uploaded page or script can never run on this origin (the session token lives here).
app.get("/f/:id/:sig", async (c) => {
  const { id, sig } = c.req.param();
  if (!UPLOAD_ID.test(id) || !(await verifyFileSig(c.env, id, sig))) return c.text("not found", 404);
  const obj = await c.env.FILES.get(`uploads/${id}`);
  if (!obj) return c.text("not found", 404);
  const mime = obj.httpMetadata?.contentType ?? "application/octet-stream";
  const image = id.startsWith("img_") && IMAGE_TYPES.has(mime);
  const name = image ? id : await downloadName(c.env, id, obj.customMetadata?.name || id);
  return new Response(obj.body, {
    headers: {
      "content-type": image ? mime : "application/octet-stream",
      "cache-control": "private, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
      ...(image ? {} : { "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}`, "content-security-policy": "default-src 'none'; sandbox" }),
    },
  });
});

// Google sends the browser back here after consent. No bearer token on a redirect, so the
// signed state + nonce cookie identify (and protect) the account the flow belongs to.
app.get("/api/google/oauth/callback", async (c) => {
  const done = (status: string) => {
    deleteCookie(c, STATE_COOKIE, { path: "/api/google" });
    return c.redirect(`/app/connect?google=${status}`, 302);
  };
  const { code, state, error } = c.req.query();
  if (error) return done(error === "access_denied" ? "denied" : "error");
  const accountId = state ? await verifyGoogleState(c.env, state, getCookie(c, STATE_COOKIE)) : null;
  if (!accountId || !code) return done("expired");
  try {
    await completeGoogleAuth(c.env, accountId, code);
    await refreshBots(c.env, accountId);
    return done("connected");
  } catch (err) {
    console.error("google oauth failed", err);
    return done("error");
  }
});

/** A new account with its Primary bot, for password signup and first-time Google / Apple sign-in. */
async function setUpAccount(env: Env, a: { email: string; password: string | null; name: string; timezone?: string | null }): Promise<AccountRow> {
  const acct = await createAccount(env, a.email, a.password, a.name);
  if (a.timezone) await env.DB.prepare(`UPDATE accounts SET settings = ? WHERE id = ?`).bind(JSON.stringify({ timezone: a.timezone }), acct.id).run();
  await createBot(env, acct.id, { name: "Primary", handle: "primary", role: PRIMARY_ROLE, emoji: "⛵", color: "#f97316", timezone: a.timezone || "UTC" });
  return acct;
}

// ---------------------------------------------------------------- email unsubscribe (signed link, no sign-in)

/** A tiny standalone page for the unsubscribe link (it opens outside the app). */
function emailPage(title: string, body: string, status: 200 | 400 = 200): Response {
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title} · shipwith</title></head>
<body style="margin:0;background:#f5f5f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:#262626">
<div style="max-width:420px;margin:15vh auto 0;padding:28px;background:#fff;border-radius:16px"><h1 style="font-size:18px;margin:0 0 10px">${title}</h1>${body}</div></body></html>`;
  return new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}

const BAD_UNSUBSCRIBE = () => emailPage("This link doesn't work", `<p style="font-size:14px;line-height:1.55">Turn email updates off in shipwith under Settings → Notifications instead.</p>`, 400);

// GET only shows a button: mail scanners open links, and that mustn't unsubscribe anyone.
app.get("/api/email/unsubscribe", async (c) => {
  const { a = "", s = "" } = c.req.query();
  if (!(await verifyUnsubscribe(c.env, a, s))) return BAD_UNSUBSCRIBE();
  const action = `/api/email/unsubscribe?${new URLSearchParams({ a, s })}`.replace(/&/g, "&amp;");
  return emailPage(
    "Stop email updates?",
    `<p style="font-size:14px;line-height:1.55;margin:0 0 18px">Your agents will stop emailing you. Everything still lands in the app's notification center.</p>
<form method="post" action="${action}"><input type="hidden" name="List-Unsubscribe" value="One-Click"><button style="background:#262626;color:#fff;border:0;border-radius:10px;padding:10px 16px;font-size:14px;cursor:pointer">Turn off email updates</button></form>`,
  );
});

// The button above, and mail apps' one-click unsubscribe (RFC 8058: List-Unsubscribe-Post).
app.post("/api/email/unsubscribe", async (c) => {
  const { a = "", s = "" } = c.req.query();
  if (!(await verifyUnsubscribe(c.env, a, s))) return BAD_UNSUBSCRIBE();
  await turnEmailOff(c.env, a);
  return emailPage("Email updates are off", `<p style="font-size:14px;line-height:1.55">You can turn them back on any time in shipwith under Settings → Notifications.</p>`);
});

app.post("/api/auth/signup", async (c) => {
  const b = await body<{ email: string; password: string; name: string; timezone: string }>(c);
  if (!b.email || !/^\S+@\S+\.\S+$/.test(b.email)) return c.json({ error: "invalid_email" }, 400);
  if (!b.password || b.password.length < 8) return c.json({ error: "password_too_short", detail: "Use at least 8 characters." }, 400);
  const exists = await c.env.DB.prepare(`SELECT 1 FROM accounts WHERE email = ?`).bind(b.email.toLowerCase().trim()).first();
  if (exists) return c.json({ error: "email_taken" }, 409);
  const acct = await setUpAccount(c.env, { email: b.email, password: b.password, name: b.name ?? "", timezone: b.timezone });
  const token = await issueToken(c.env, acct.id, "web", "web");
  return c.json({ token, account: { id: acct.id, email: acct.email, name: acct.name } });
});

app.post("/api/auth/login", async (c) => {
  const b = await body<{ email: string; password: string; kind: "web" | "cli" }>(c);
  const acct = b.email && b.password ? await login(c.env, b.email, b.password) : null;
  if (!acct) return c.json({ error: "invalid_credentials" }, 401);
  const token = await issueToken(c.env, acct.id, b.kind === "cli" ? "cli" : "web", b.kind ?? "web");
  return c.json({ token, account: { id: acct.id, email: acct.email, name: acct.name } });
});

// ---------------------------------------------------------------- Google / Apple sign-in
//
// start → provider → callback → /login#code=… → the SPA redeems the one-time code for a session
// token (POST /api/auth/exchange). The long-lived token never appears in a URL.

app.get("/api/auth/providers", (c) => c.json(loginProviders(c.env)));

const isProvider = (p: string): p is Provider => p === "google" || p === "apple";
const loginCookieOpts = (env: Env, provider: Provider) => {
  const secure = env.PUBLIC_URL.startsWith("https://");
  // Apple returns with a cross-site form POST, which only carries SameSite=None cookies.
  return { path: "/api/auth", httpOnly: true, secure, sameSite: (provider === "apple" && secure ? "None" : "Lax") as "None" | "Lax" };
};

app.get("/api/auth/:provider/start", async (c) => {
  const provider = c.req.param("provider");
  if (!isProvider(provider)) return notFound(c);
  const from = c.req.query("from") === "/signup" ? "/signup" : "/login";
  // From the Mac app (opened in the user's browser): both or neither, and well-formed.
  const app = appHandoff(c.req.query("app"), c.req.query("challenge"));
  if (!app && (c.req.query("app") || c.req.query("challenge"))) return c.json({ error: "invalid_app_handoff" }, 400);
  if (!loginProviders(c.env)[provider]) return app ? appReturnPage(c, appReturn(app, { error: "unavailable" })) : c.redirect(`${from}#error=unavailable`, 302);
  const { url, cookieNonce } = await startLogin(c.env, provider, { next: c.req.query("next"), from, tz: c.req.query("tz"), app });
  setCookie(c, LOGIN_COOKIE, cookieNonce, { ...loginCookieOpts(c.env, provider), maxAge: 600 });
  return c.redirect(url, 302);
});

async function finishLogin(c: Context<AppEnv>, provider: Provider, input: { code?: string; state?: string; error?: string; user?: string }) {
  // The state cookie stays until the sign-in completes (/api/auth/exchange clears it; it expires
  // in 10 minutes anyway), so a repeated callback still carries it and passes the same check.
  const st = await readLoginState(c.env, provider, input.state, getCookie(c, LOGIN_COOKIE));
  const app = st.ok ? st.state.app : st.app;
  // 303 so Apple's POST becomes a GET of the page. A Mac app sign-in ends on a page that hands
  // the result to the app instead.
  const go = (location: string) => (app && location.startsWith(`${app.scheme}:`) ? appReturnPage(c, location) : c.redirect(location, 303));
  const fail = (error: string) => (app ? appReturn(app, { error }) : `${st.ok ? (st.state.link ? "/app/settings" : st.state.from) : st.from}#error=${error}`);
  if (input.error) return go(fail(/denied|cancel/.test(input.error) ? "denied" : "failed"));
  if (!st.ok || !input.code) return go(fail("expired"));
  const state = st.state;
  const failed = state.link ? `/app/settings#${new URLSearchParams({ provider, error: "failed" })}` : fail("failed");
  return go(await onceCallback(c.env, provider, input.code, () => settleLogin(c.env, provider, input.code!, state, input.user), failed));
}

/**
 * The browser's last page in a Mac app sign-in: it opens the app's link (the browser asks first)
 * and offers a button for when it doesn't. The link carries a login code that is useless without
 * the app's verifier.
 */
function appReturnPage(c: Context<AppEnv>, link: string) {
  const ok = !/[#&]error=/.test(link);
  const attr = link.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>Back to shipwith</title>
<style>:root{color-scheme:light dark}body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.5 -apple-system,BlinkMacSystemFont,system-ui,sans-serif;background:Canvas;color:CanvasText}main{max-width:360px;padding:24px;text-align:center}h1{font-size:22px;margin:0 0 8px}p{margin:0 0 24px;opacity:.7}a{display:inline-block;padding:12px 22px;border-radius:999px;background:#3b8fd9;color:#fff;text-decoration:none;font-weight:500}</style></head>
<body><main><h1>${ok ? "You're signed in" : "Sign-in didn't finish"}</h1><p>${ok ? "Return to the shipwith app to carry on. You can close this tab." : "Return to the shipwith app to try again."}</p><a id="open" href="${attr}" data-link="${attr}">Open shipwith</a></main>
<script>location.href=document.getElementById("open").href</script></body></html>`;
  return c.html(html, 200, { "cache-control": "no-store" });
}

/** The callback's work, once per provider code: where to send the browser. */
async function settleLogin(env: Env, provider: Provider, code: string, state: LoginState, user?: string): Promise<string> {
  const profile = () => (provider === "google" ? completeGoogleLogin(env, code, state.oidcNonce) : completeAppleLogin(env, code, state.oidcNonce, user));
  const link = state.link;
  if (link) {
    // Connecting from Settings: the browser already has a session, so no login code.
    const settings = (q: Record<string, string>) => `/app/settings#${new URLSearchParams({ provider, ...q })}`;
    try {
      const r = await linkIdentityTo(env, link.accountId, await profile(), link.move);
      if (typeof r === "string") return settings({ [r]: "1" });
      return settings({ error: r.error, movable: r.movable ? "1" : "0", other: r.otherEmail });
    } catch (err) {
      console.error(`${provider} link failed`, err);
      return settings({ error: err instanceof LoginError ? err.code : "failed" });
    }
  }
  try {
    const p = await profile();
    let acct = await accountForIdentity(env, p);
    const created = !acct;
    if (!acct) {
      acct = await setUpAccount(env, { email: p.email, password: null, name: p.name, timezone: state.tz });
      await linkIdentity(env, acct.id, p);
    } else if (!acct.name && p.name) {
      await env.DB.prepare(`UPDATE accounts SET name = ? WHERE id = ?`).bind(p.name, acct.id).run();
    }
    const loginCode = await createLoginCode(env, acct.id, created, state.app?.challenge ?? null);
    const fragment = { code: loginCode, ...(state.next ? { next: state.next } : {}) };
    return state.app ? appReturn(state.app, fragment) : `/login#${new URLSearchParams(fragment)}`;
  } catch (err) {
    console.error(`${provider} sign-in failed`, err);
    const error = err instanceof LoginError ? err.code : "failed";
    return state.app ? appReturn(state.app, { error }) : `${state.from}#error=${error}`;
  }
}

app.get("/api/auth/google/callback", (c) => finishLogin(c, "google", c.req.query()));

app.post("/api/auth/apple/callback", async (c) => {
  const f = await c.req.parseBody();
  const str = (k: string) => (typeof f[k] === "string" ? (f[k] as string) : undefined);
  return finishLogin(c, "apple", { code: str("code"), state: str("state"), error: str("error"), user: str("user") });
});

app.post("/api/auth/exchange", async (c) => {
  const b = await body<{ code: string; verifier?: string }>(c);
  const r = typeof b.code === "string" ? await redeemLoginCode(c.env, b.code, typeof b.verifier === "string" ? b.verifier : undefined) : null;
  if (!r) return c.json({ error: "invalid_code", detail: "That sign-in link expired. Try again." }, 401);
  const acct = await c.env.DB.prepare(`SELECT id, email, name FROM accounts WHERE id = ?`).bind(r.accountId).first<{ id: string; email: string; name: string }>();
  if (!acct) return c.json({ error: "invalid_code" }, 401);
  const token = await issueToken(c.env, acct.id, "web", "web");
  // The sign-in is complete: its state cookie (left for a repeated callback) can go.
  deleteCookie(c, LOGIN_COOKIE, { path: "/api/auth", httpOnly: true, secure: c.env.PUBLIC_URL.startsWith("https://") });
  return c.json({ token, account: acct, created: r.created });
});

app.post("/api/auth/cli/start", async (c) => {
  const b = await body<{ host: string; platform: string }>(c);
  const cf = (c.req.raw as unknown as { cf?: { city?: string; country?: string } }).cf;
  const s = await startCliLogin(c.env, {
    host: String(b.host ?? "").replace(/[^\w.\- ]/g, "").slice(0, 80),
    platform: String(b.platform ?? "").replace(/[^\w.\- ]/g, "").slice(0, 40),
    ip: c.req.header("cf-connecting-ip") ?? "",
    location: [cf?.city, cf?.country].filter(Boolean).join(", "),
  });
  return c.json({ ...s, url: `${c.env.PUBLIC_URL.replace(/\/$/, "")}/app/cli?code=${encodeURIComponent(s.code)}` });
});

app.post("/api/auth/cli/poll", async (c) => {
  const b = await body<{ code: string; pollSecret: string }>(c);
  if (!b.code || !b.pollSecret) return c.json({ error: "bad_request" }, 400);
  return c.json(await pollCliLogin(c.env, b.code, b.pollSecret));
});

// Realtime: browsers can't set headers on WebSockets, so clients connect with a single-use ticket
// (POST /api/socket-ticket) instead of putting their token in the URL.
app.get("/api/realtime", async (c) => {
  let accountId: string | null = null;
  let client: "web" | "cli" = c.req.query("client") === "cli" ? "cli" : "web";
  const t = await redeemSocketTicket(c.env, c.req.query("ticket"), ["web", "cli"]);
  if (t) {
    accountId = t.accountId;
    client = t.client === "cli" ? "cli" : "web";
  } else if (c.req.query("token") && Date.now() < LEGACY_SOCKET_TOKENS_UNTIL) {
    // Older app builds (a cached PWA) still send ?token=; accepted until the date above.
    console.warn("realtime: legacy ?token= connect");
    accountId = (await accountForToken(c.env, c.req.query("token")))?.id ?? null;
  }
  if (!accountId) return c.text("unauthorized", 401);
  const req = new Request(c.req.raw);
  req.headers.set("x-shipwith-account", accountId);
  // Only web or CLI here: runners connect through /api/runner with their own credential.
  req.headers.set("x-shipwith-client", client);
  return hubStub(c.env, accountId).fetch(req);
});

// The owner's terminal on their computer: same single-use web ticket, then the account's Computer
// takes the socket (do/terminal.ts).
app.get("/api/computer/terminal", async (c) => {
  if (c.req.header("upgrade") !== "websocket") return c.text("expected a websocket", 426);
  const t = await redeemSocketTicket(c.env, c.req.query("ticket"), ["web"]);
  if (!t) return c.text("unauthorized", 401);
  return c.env.COMPUTER.get(c.env.COMPUTER.idFromName(t.accountId)).fetch(c.req.raw);
});

// Coding agents: the runner socket, GitHub's install callback and webhooks.
app.route("/", codingPublic);
// shipwith's MCP server, for bot turns in the user's own agent (run-token auth).
app.route("/", mcpPublic);
// The model catalog (public, CDN cached).
app.route("/", catalogPublic);

// =================================================================== authenticated

const api = new Hono<AppEnv>();

/** Accepts ?token= on the realtime socket until this date (ms), for app builds from before tickets. */
const LEGACY_SOCKET_TOKENS_UNTIL = Date.parse("2026-11-16T00:00:00Z");
api.use("*", requireAuth);

/**
 * The Claude plan's "connection": a runner online with Claude Code signed in (the user's own
 * login, on their machine). We never hold the plan's credentials, so this is all there is to check.
 */
async function claudePlanStatus(env: Env, accountId: string): Promise<ProviderStatus> {
  const runners = (await hubStub(env, accountId).runners(accountId)).filter((r) => r.connected);
  const signedIn = runners.filter((r) => r.drivers.some((d) => d.id === "claude-code" && d.status.installed && d.status.signedIn !== false));
  const ready = signedIn.find((r) => r.chat) ?? null;
  const pick = ready ?? signedIn[0] ?? null;
  return { connected: !!ready, runner: pick?.name ?? null, account: pick?.drivers.find((d) => d.id === "claude-code")?.status.account ?? null, update: !ready && signedIn.length > 0 };
}

async function allProviders(env: Env, a: { id: string; email: string; email_verified: number }) {
  const [keys, plan] = await Promise.all([providerStatuses(env, a), claudePlanStatus(env, a.id)]);
  return { ...keys, "claude-code": plan };
}

api.get("/me", async (c) => {
  const a = c.get("account");
  const [providers, { plan }] = await Promise.all([allProviders(c.env, a), entitlements(c.env, a.id)]);
  const openrouter = { connected: providers.openrouter.connected, last4: providers.openrouter.last4 ?? null };
  return c.json({ id: a.id, email: a.email, name: a.name, plan, settings: JSON.parse(a.settings || "{}"), openrouter, providers });
});

api.post("/auth/logout", async (c) => {
  const t = bearer(c);
  if (t) await revokeToken(c.env, t);
  return c.json({ ok: true });
});

// Sign-in methods (Settings): the password, plus Google / Apple identities linked to this account.
api.get("/auth/identities", async (c) => {
  const a = c.get("account");
  const [ids, m] = await Promise.all([listIdentities(c.env, a.id), signInMethods(c.env, a.id)]);
  return c.json({ password: m.password, providers: loginProviders(c.env), identities: ids.map((i) => ({ provider: i.provider, subject: i.subject, email: i.email, createdAt: i.created_at })) });
});

api.post("/auth/:provider/link", async (c) => {
  const provider = c.req.param("provider");
  if (!isProvider(provider)) return notFound(c);
  if (!loginProviders(c.env)[provider]) return c.json({ error: "unavailable" }, 400);
  const b = await body<{ move: boolean }>(c);
  const { url, cookieNonce } = await startLogin(c.env, provider, { link: { accountId: c.get("account").id, move: b.move === true } });
  setCookie(c, LOGIN_COOKIE, cookieNonce, { ...loginCookieOpts(c.env, provider), maxAge: 600 });
  return c.json({ url });
});

api.delete("/auth/identities/:provider/:subject", async (c) => {
  const r = await unlinkIdentity(c.env, c.get("account").id, c.req.param("provider"), c.req.param("subject"));
  if (r === "not_found") return notFound(c);
  if (r === "last_sign_in_method") return c.json({ error: r, detail: "This is the only way to sign in to this account. Connect another first." }, 409);
  return c.json({ ok: true });
});

api.get("/auth/cli/request", async (c) => {
  const code = c.req.query("code") ?? "";
  const r = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/i.test(code) ? await cliLoginRequest(c.env, code) : null;
  return r ? send(r) : c.json({ error: "invalid_or_expired_code" }, 404);
});

api.post("/auth/cli/approve", async (c) => {
  const b = await body<{ code: string }>(c);
  const ok = b.code ? await approveCliLogin(c.env, b.code, c.get("account").id) : false;
  return ok ? c.json({ ok: true }) : c.json({ error: "invalid_or_expired_code" }, 400);
});

api.post("/auth/cli/deny", async (c) => {
  const b = await body<{ code: string }>(c);
  return b.code && (await denyCliLogin(c.env, b.code)) ? c.json({ ok: true }) : c.json({ error: "invalid_or_expired_code" }, 400);
});

api.post("/tokens", async (c) => {
  const b = await body<{ label: string }>(c);
  return c.json({ token: await issueToken(c.env, c.get("account").id, "api", String(b.label ?? "api").slice(0, 60)) });
});

/** Your sign-ins and API tokens (never the token itself), and revoking one. */
api.get("/tokens", async (c) => send(await listTokens(c.env, c.get("account").id)));
api.delete("/tokens/:id", async (c) => ((await revokeTokenById(c.env, c.get("account").id, c.req.param("id"))) ? c.json({ ok: true }) : notFound(c)));

/** Trade the bearer token (in a header) for a 30-second, single-use WebSocket ticket. */
api.post("/socket-ticket", async (c) => {
  const b = await body<{ client: "web" | "cli" }>(c);
  return send(await issueSocketTicket(c.env, { accountId: c.get("account").id, client: b.client === "cli" ? "cli" : "web" }));
});

api.get("/settings", (c) => c.json(JSON.parse(c.get("account").settings || "{}")));
api.patch("/settings", async (c) => {
  const cur = JSON.parse(c.get("account").settings || "{}") as AccountSettings;
  const patch = await body<AccountSettings>(c);
  if ("email" in patch) patch.email = cleanEmailPrefs(patch.email);
  const next = { ...cur, ...patch };
  await c.env.DB.prepare(`UPDATE accounts SET settings = ? WHERE id = ?`).bind(JSON.stringify(next), c.get("account").id).run();
  return c.json(next);
});

/** Send a test email to the account's own address (Settings → Notifications). */
api.post("/email/test", async (c) => {
  const r = await sendTestEmail(c.env, c.get("account"));
  if (r.ok) return c.json({ ok: true, to: c.get("account").email });
  const status = r.error === "email_unavailable" ? 503 : 502;
  return c.json({ error: r.error, detail: r.error === "email_unavailable" ? "Email isn't set up on this server." : "The email couldn't be sent. Try again in a minute." }, status);
});

// ---------------------------------------------------------------- OpenRouter key (bring your own)

api.get("/keys/openrouter", async (c) => {
  const a = c.get("account");
  const key = await getOpenRouterKey(c.env, a.id);
  const sharedKey = sharedKeyAllowed(c.env, a);
  const authUrl = c.env.OPENROUTER_AUTH_URL ?? "https://openrouter.ai/auth";
  if (!key) {
    // On the server's key: its owner sees what it has spent.
    const info = sharedKey && c.env.OPENROUTER_API_KEY ? await checkOpenRouterKey(c.env, c.env.OPENROUTER_API_KEY).catch(() => null) : null;
    return c.json({ connected: sharedKey, sharedKey, authUrl, usage: info?.usage ?? null, limit: info?.limit ?? null, spend: info?.spend ?? null });
  }
  const info = await checkOpenRouterKey(c.env, key.key).catch(() => null);
  return c.json({ connected: true, sharedKey, authUrl, ...key.public, valid: !!info, usage: info?.usage ?? null, limit: info?.limit ?? null, spend: info?.spend ?? null });
});

api.put("/keys/openrouter", async (c) => {
  const key = (await body<{ key: string }>(c)).key?.trim();
  if (!key) return c.json({ error: "missing_key" }, 400);
  const info = await checkOpenRouterKey(c.env, key);
  if (!info) return c.json({ error: "invalid_openrouter_key", detail: "OpenRouter didn't accept that key." }, 400);
  return c.json({ connected: true, ...(await saveOpenRouterKey(c.env, c.get("account").id, key, "paste", info.label)) });
});

api.post("/keys/openrouter/exchange", async (c) => {
  const b = await body<{ code: string; verifier: string }>(c);
  if (!b.code || !b.verifier) return c.json({ error: "bad_request" }, 400);
  let key: string;
  try {
    key = await exchangeOpenRouterCode(c.env, b.code, b.verifier);
  } catch (err) {
    return c.json({ error: "openrouter_exchange_failed", detail: (err as Error).message }, 400);
  }
  const info = await checkOpenRouterKey(c.env, key).catch(() => null);
  return c.json({ connected: true, ...(await saveOpenRouterKey(c.env, c.get("account").id, key, "oauth", info?.label ?? null)) });
});

api.delete("/keys/openrouter", async (c) => {
  await removeOpenRouterKey(c.env, c.get("account").id);
  await refreshBots(c.env, c.get("account").id);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- other model providers (bring your own key)

/** Every provider's connection, for the model menu and the Marketplace. */
api.get("/providers", async (c) => c.json(await allProviders(c.env, c.get("account"))));

/** The models the account's key can use on a provider (OpenRouter's catalogue is public; the web reads it directly). */
api.get("/providers/:id/models", async (c) => {
  const p = c.req.param("id");
  if (!isApiProvider(p) || p === "openrouter") return notFound(c);
  const creds = await providerCredentials(c.env, c.get("account").id, p);
  if (!creds) return c.json({ error: "not_connected" }, 409);
  const models = await listModels(c.env, p, creds).catch((err) => {
    console.error(`${p} models failed`, err);
    return undefined;
  });
  if (models === null) return c.json({ error: "invalid_key", detail: `${PROVIDERS[p].label} no longer accepts this key.` }, 400);
  if (!models) return c.json({ error: "provider_unavailable", detail: `Couldn't reach ${PROVIDERS[p].label}.` }, 502);
  return c.json({ models }, 200, { "cache-control": "private, max-age=3600" });
});

api.put("/keys/:provider", async (c) => {
  const p = c.req.param("provider");
  if (!isApiProvider(p) || p === "openrouter") return notFound(c);
  const b = await body<{ key: string; baseUrl: string }>(c);
  const apiKey = b.key?.trim();
  if (!apiKey) return c.json({ error: "missing_key" }, 400);
  let baseUrl: string | undefined;
  if (p === "litellm") {
    baseUrl = b.baseUrl?.trim().replace(/\/+$/, "");
    if (!baseUrl) return c.json({ error: "missing_base_url", detail: "Add your LiteLLM proxy's URL." }, 400);
    const problem = proxyProblem(c.env, baseUrl);
    if (problem) return c.json({ error: "bad_base_url", detail: problem }, 400);
  }
  const creds = { apiKey, ...(baseUrl ? { baseUrl } : {}) };
  let models: string[] | null;
  try {
    models = await listModels(c.env, p, p === "litellm" ? creds : { apiKey });
  } catch (err) {
    return c.json({ error: "provider_unavailable", detail: `Couldn't check the key with ${PROVIDERS[p].label}: ${(err as Error).message}` }, 400);
  }
  if (!models) return c.json({ error: "invalid_key", detail: `${PROVIDERS[p].label} didn't accept that key.` }, 400);
  const status = await saveProviderKey(c.env, c.get("account").id, p, creds);
  await refreshBots(c.env, c.get("account").id);
  return c.json({ ...status, models: models.length });
});

api.delete("/keys/:provider", async (c) => {
  const p = c.req.param("provider");
  if (!isApiProvider(p) || p === "openrouter") return notFound(c);
  await removeProviderKey(c.env, c.get("account").id, p);
  await refreshBots(c.env, c.get("account").id);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- projects + Delegate board
//
// Reads go straight to D1; every change to tasks goes through the account's hub, which owns
// the board state machine (see do/hub.ts).

/** Run a hub board call; its "[code] detail" refusals become 4xx JSON errors. */
async function boardCall(c: Context, fn: () => Promise<unknown>): Promise<Response> {
  try {
    return send((await fn()) ?? { ok: true });
  } catch (err) {
    const m = /^\[(\w+)\] (.*)$/s.exec((err as Error).message);
    if (!m) throw err;
    return send({ error: m[1], detail: m[2] }, m[1] === "not_found" ? 404 : 409);
  }
}

const ownProject = (c: Context<AppEnv>) => getProject(c.env, c.get("account").id, c.req.param("id") ?? "");

api.get("/projects", async (c) => {
  const a = c.get("account");
  await migrateSections(c.env, a.id);
  return c.json((await listProjects(c.env, a.id)).map(toProject));
});

api.post("/projects", async (c) => {
  const a = c.get("account");
  const b = await body<{ name: string; emoji: string; color: string; description: string; defaultModel: string | null; defaultProvider: ProviderId | null }>(c);
  if (b.defaultProvider != null && !isModelProvider(b.defaultProvider)) return c.json({ error: "bad_provider" }, 400);
  const name = b.name?.trim().slice(0, 80);
  if (!name) return c.json({ error: "name_required" }, 400);
  const last = await c.env.DB.prepare(`SELECT MAX(position) AS p FROM projects WHERE account_id = ?`).bind(a.id).first<{ p: number | null }>();
  const row: ProjectRow = {
    id: newId("prj"),
    account_id: a.id,
    name,
    slug: await uniqueSlug(c.env, a.id, name),
    emoji: b.emoji || "📁",
    color: b.color || pick(BOT_COLORS, a.id + name),
    description: (b.description ?? "").trim().slice(0, 500),
    default_model: b.defaultModel || null,
    default_provider: b.defaultProvider && b.defaultProvider !== "openrouter" ? b.defaultProvider : null,
    auto_assign: 0,
    supabase_ref: null,
    position: (last?.p ?? 0) + 1,
    created_at: Date.now(),
    archived_at: null,
  };
  await c.env.DB.prepare(
    `INSERT INTO projects (id, account_id, name, slug, emoji, color, description, default_model, default_provider, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(row.id, a.id, row.name, row.slug, row.emoji, row.color, row.description, row.default_model, row.default_provider ?? null, row.position, row.created_at)
    .run();
  return c.json(toProject(row), 201);
});

api.patch("/projects/:id", async (c) => {
  const p = await ownProject(c);
  if (!p) return notFound(c);
  const b = await body<{ name: string; emoji: string; color: string; description: string; defaultModel: string | null; defaultProvider: ProviderId | null; autoAssign: boolean; position: number; supabaseRef: string | null }>(c);
  if (b.defaultProvider != null && !isModelProvider(b.defaultProvider)) return c.json({ error: "bad_provider" }, 400);
  const name = b.name?.trim().slice(0, 80) || p.name;
  if (b.supabaseRef) {
    const sb = await getConnector(c.env, p.account_id, "supabase").catch(() => null);
    if (!((sb?.public.projects as SupabaseProject[] | undefined) ?? []).some((x) => x.ref === b.supabaseRef)) return c.json({ error: "unknown_supabase_project" }, 400);
  }
  await c.env.DB.prepare(`UPDATE projects SET name = ?, slug = ?, emoji = ?, color = ?, description = ?, default_model = ?, default_provider = ?, position = ?, supabase_ref = ? WHERE id = ?`)
    .bind(
      name,
      name === p.name ? p.slug : await uniqueSlug(c.env, p.account_id, name),
      b.emoji || p.emoji,
      b.color || p.color,
      b.description === undefined ? p.description : b.description.trim().slice(0, 500),
      b.defaultModel === undefined ? p.default_model : b.defaultModel || null,
      b.defaultProvider === undefined ? (p.default_provider ?? null) : b.defaultProvider && b.defaultProvider !== "openrouter" ? b.defaultProvider : null,
      b.position ?? p.position,
      b.supabaseRef === undefined ? p.supabase_ref : b.supabaseRef || null,
      p.id,
    )
    .run();
  if (b.supabaseRef !== undefined || b.description !== undefined || b.name) await refreshBots(c.env, p.account_id);
  const hub = hubStub(c.env, p.account_id);
  if (b.autoAssign !== undefined) await hub.setAutoAssign(p.account_id, p.id, b.autoAssign);
  else await hub.publish({ type: "board.updated", projectId: p.id });
  return c.json(toProject((await getProject(c.env, p.account_id, p.id))!));
});

api.delete("/projects/:id", async (c) => {
  const p = await ownProject(c);
  if (!p) return notFound(c);
  const bots = await c.env.DB.prepare(`SELECT * FROM bots WHERE project_id = ?`).bind(p.id).all<BotRow>();
  await hubStub(c.env, p.account_id).deleteProject(p.account_id, p.id);
  for (const r of bots.results ?? []) await hubStub(c.env, p.account_id).publish({ type: "bot.updated", bot: await summarise(c.env, { ...r, project_id: null }) });
  return c.json({ ok: true });
});

/** The Delegate board: the project, its agents (with $/min) and its tasks. */
api.get("/projects/:id/board", async (c) => {
  const p = await ownProject(c);
  if (!p) return notFound(c);
  const bots = await c.env.DB.prepare(`SELECT * FROM bots WHERE project_id = ? AND hidden = 0 ORDER BY created_at`).bind(p.id).all<BotRow>();
  const [agents, tasks] = await Promise.all([Promise.all((bots.results ?? []).map((r) => summarise(c.env, r))), boardTasks(c.env, p.id)]);
  return send({ project: toProject(p), agents, tasks, now: Date.now() });
});

api.post("/projects/:id/tasks", async (c) => {
  const p = await ownProject(c);
  if (!p) return notFound(c);
  const b = await body<{ title: string; body: string; botId: string }>(c);
  return boardCall(c, () => hubStub(c.env, p.account_id).createTask({ accountId: p.account_id, projectId: p.id, title: b.title ?? "", body: b.body, botId: b.botId }));
});

api.patch("/tasks/:id", async (c) => {
  const b = await body<{ title: string; body: string; estimateMin: number; position: number }>(c);
  const a = c.get("account");
  return boardCall(c, () => hubStub(c.env, a.id).updateTask(a.id, c.req.param("id"), b));
});

api.post("/tasks/:id/assign", async (c) => {
  const b = await body<{ botId: string; position: number }>(c);
  if (!b.botId) return c.json({ error: "bot_required" }, 400);
  const a = c.get("account");
  return boardCall(c, () => hubStub(c.env, a.id).assign(a.id, c.req.param("id")!, b.botId!, b.position));
});

api.post("/tasks/:id/unassign", async (c) => {
  const b = await body<{ position: number }>(c);
  const a = c.get("account");
  return boardCall(c, () => hubStub(c.env, a.id).unassign(a.id, c.req.param("id")!, b.position));
});

api.delete("/tasks/:id", async (c) => {
  const a = c.get("account");
  return boardCall(c, () => hubStub(c.env, a.id).deleteTask(a.id, c.req.param("id")!));
});

// ---------------------------------------------------------------- bots

api.get("/bots", async (c) => {
  const rows = await c.env.DB.prepare(`SELECT * FROM bots WHERE account_id = ? ORDER BY pinned DESC, created_at`).bind(c.get("account").id).all<BotRow>();
  return c.json(await Promise.all((rows.results ?? []).map((r) => summarise(c.env, r))));
});

api.post("/bots", async (c) => {
  const b = await body<{ name: string; handle: string; role: string; emoji: string; color: string; model: string; provider: ProviderId; timezone: string; heartbeatMinutes: number | null; section: string; projectId: string | null; avatar: BotAvatar; label: string }>(c);
  if (!b.name?.trim()) return c.json({ error: "name_required" }, 400);
  if (b.provider !== undefined && !isModelProvider(b.provider)) return c.json({ error: "bad_provider" }, 400);
  if (b.color !== undefined && b.color !== avatarColor(b.color)) return c.json({ error: "bad_color" }, 400);
  const settings = JSON.parse(c.get("account").settings || "{}") as AccountSettings;
  const project = b.projectId ? await getProject(c.env, c.get("account").id, b.projectId) : null;
  if (b.projectId && !project) return c.json({ error: "project_not_found" }, 400);
  // New agents in a project start on the project's default model (and its provider).
  const useDefault = !b.model && !!project?.default_model;
  const provider = useDefault ? (isModelProvider(project?.default_provider) ? project.default_provider : undefined) : b.provider;
  const row = await createBot(c.env, c.get("account").id, { ...b, model: b.model || project?.default_model || undefined, provider, timezone: b.timezone || settings.timezone });
  if (project) await hubStub(c.env, row.account_id).publish({ type: "board.updated", projectId: project.id });
  const s = await summarise(c.env, row);
  await hubStub(c.env, row.account_id).publish({ type: "bot.updated", bot: s });
  return c.json(s, 201);
});

api.get("/bots/:id", async (c) => {
  const r = await ownBot(c);
  return r ? c.json({ ...(await summarise(c.env, r)), webhookUrl: `${c.env.PUBLIC_URL.replace(/\/$/, "")}/hooks/wake/${r.id}/${r.webhook_secret}` }) : notFound(c);
});

api.patch("/bots/:id", async (c) => {
  const r = await ownBot(c);
  if (!r) return notFound(c);
  const b = await body<{ name: string; role: string; emoji: string; color: string; model: string | null; provider: ProviderId | null; background: { provider: string; model?: string | null } | null; modelSelection: unknown; timezone: string; heartbeatMinutes: number | null; section: string | null; projectId: string | null; pinned: boolean; hidden: boolean; avatar: BotAvatar; label: string; language: string; notify: boolean; voice: BotVoice | null; permission: PermissionMode }>(c);
  if (b.provider != null && !isModelProvider(b.provider)) return c.json({ error: "bad_provider" }, 400);
  // A selection names the connection; provider + model are mirrored for old clients. An old
  // client that sends provider or model (and no selection) goes back to provider + model.
  const picked = b.modelSelection ? await botSelection(c.env, r.account_id, b.modelSelection) : null;
  if (picked && "error" in picked) return c.json(picked, 400);
  const selection = picked ? { model_selection: JSON.stringify(picked.selection), model: picked.selection.model, provider: picked.provider && picked.provider !== "openrouter" ? picked.provider : null } : b.modelSelection === null || b.provider !== undefined || b.model !== undefined ? { model_selection: null } : {};
  if (b.background != null && (!isApiProvider(b.background.provider) || (b.background.model != null && typeof b.background.model !== "string"))) return c.json({ error: "bad_background" }, 400);
  if (b.projectId && !(await getProject(c.env, r.account_id, b.projectId))) return c.json({ error: "project_not_found" }, 400);
  if (b.permission !== undefined && !PERMISSION_MODES.includes(b.permission)) return c.json({ error: "bad_permission" }, 400);
  if (b.color !== undefined && b.color !== avatarColor(b.color) && b.color !== r.color) return c.json({ error: "bad_color" }, 400);
  if (b.language !== undefined && !/^(auto|[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*)$/.test(b.language)) return c.json({ error: "bad_language" }, 400);
  const next: BotRow = {
    ...r,
    name: b.name?.trim() || r.name,
    role: b.role ?? r.role,
    emoji: b.emoji || r.emoji,
    color: b.color || r.color,
    model: b.model === undefined ? r.model : b.model || null,
    // OpenRouter is the default, stored as null.
    provider: b.provider === undefined ? (r.provider ?? null) : b.provider && b.provider !== "openrouter" ? b.provider : null,
    background: b.background === undefined ? (r.background ?? null) : b.background ? JSON.stringify({ provider: b.background.provider, model: b.background.model?.trim().slice(0, 200) || null }) : null,
    timezone: b.timezone || r.timezone,
    heartbeat_minutes: b.heartbeatMinutes === undefined ? r.heartbeat_minutes : b.heartbeatMinutes,
    section: b.section === undefined ? r.section : b.section,
    project_id: b.projectId === undefined ? r.project_id : b.projectId || null,
    pinned: b.pinned === undefined ? r.pinned : b.pinned ? 1 : 0,
    hidden: b.hidden === undefined ? r.hidden : b.hidden ? 1 : 0,
    avatar: b.avatar === undefined ? r.avatar : JSON.stringify(parseAvatar(b.avatar, r.id)),
    label: b.label === undefined ? r.label : String(b.label).trim().slice(0, 60),
    language: b.language === undefined ? r.language : b.language,
    notify: b.notify === undefined ? r.notify : b.notify ? 1 : 0,
    voice: b.voice === undefined ? r.voice : b.voice ? JSON.stringify(parseVoice(JSON.stringify(b.voice))) : null,
    permission: b.permission ?? r.permission,
    ...selection,
  };
  await c.env.DB.prepare(`UPDATE bots SET name=?, role=?, emoji=?, color=?, model=?, provider=?, model_selection=?, background=?, timezone=?, heartbeat_minutes=?, section=?, project_id=?, pinned=?, hidden=?, avatar=?, label=?, language=?, notify=?, voice=?, permission=? WHERE id = ?`)
    .bind(next.name, next.role, next.emoji, next.color, next.model, next.provider ?? null, next.model_selection ?? null, next.background ?? null, next.timezone, next.heartbeat_minutes, next.section, next.project_id, next.pinned, next.hidden, next.avatar ?? null, next.label ?? "", next.language ?? "auto", next.notify ?? 1, next.voice ?? null, next.permission ?? "auto", r.id)
    .run();
  await botStub(c.env, r.id).configure(rowToConfig(next));
  const hub = hubStub(c.env, r.account_id);
  if (next.project_id !== r.project_id) {
    await botStub(c.env, r.id).refreshAccountContext();
    if (r.project_id) await hub.agentLeft(r.account_id, r.id, r.project_id);
    if (next.project_id) await hub.publish({ type: "board.updated", projectId: next.project_id });
  }
  const s = await summarise(c.env, next);
  await hub.publish({ type: "bot.updated", bot: s });
  return c.json(s);
});

// Clear the chat with an agent (it keeps its memory, skills and routines). 409 while it's working.
api.delete("/bots/:id/messages", async (c) => {
  const r = await ownBot(c);
  if (!r) return notFound(c);
  const res = await botStub(c.env, r.id).clearConversation();
  return res.ok ? c.json({ ok: true }) : c.json({ error: "busy", detail: "Stop the current run before clearing the chat." }, 409);
});

api.delete("/bots/:id", async (c) => {
  const r = await ownBot(c);
  if (!r) return notFound(c);
  if (r.project_id) await hubStub(c.env, r.account_id).agentLeft(r.account_id, r.id, r.project_id);
  await botStub(c.env, r.id).destroy();
  await c.env.DB.batch([c.env.DB.prepare(`DELETE FROM bots WHERE id = ?`).bind(r.id), c.env.DB.prepare(`DELETE FROM threads WHERE bot_id = ?`).bind(r.id)]);
  await hubStub(c.env, r.account_id).publish({ type: "bot.deleted", botId: r.id });
  return c.json({ ok: true });
});

// The conversation's shareable thread ID (Share → Thread ID), minted on first ask.
api.get("/bots/:id/thread", async (c) => {
  const r = await ownBot(c);
  if (!r) return notFound(c);
  return c.json({ id: await botStub(c.env, r.id).threadId(c.req.query("thread") ?? "dm") });
});

api.get("/bots/:id/messages", async (c) => {
  const r = await ownBot(c);
  if (!r) return notFound(c);
  const before = c.req.query("before");
  return c.json(
    await botStub(c.env, r.id).messages({
      thread: c.req.query("thread") ?? "dm",
      before: before ? Number(before) : undefined,
      limit: Number(c.req.query("limit") ?? 100),
      activity: c.req.query("activity") === "1",
    }),
  );
});

api.post("/bots/:id/messages", async (c) => {
  const r = await ownBot(c);
  if (!r) return notFound(c);
  const b = await body<{ text: string; surface: "web" | "cli" | "api"; clientId: string; attachments: string[] }>(c);
  const attachments = await loadAttachments(c.env, c.get("account").id, b.attachments);
  if (!attachments) return c.json({ error: "invalid_attachments", detail: "Attach up to 8 images you uploaded." }, 400);
  if (!b.text?.trim() && attachments.length === 0) return c.json({ error: "text_required" }, 400);
  const surface = b.surface === "cli" || b.surface === "api" ? b.surface : "web";
  const res = await botStub(c.env, r.id).postUserMessage({
    text: b.text?.trim() ?? "",
    attachments,
    surface,
    author: c.get("account").email,
    replyTo: { kind: surface === "cli" ? "cli" : "web" },
    clientId: typeof b.clientId === "string" ? b.clientId.slice(0, 100) || undefined : undefined,
  });
  await filesSent(c.env, c.get("account").id, attachments.map((a) => a.id), r.id, r.project_id ?? null).catch((err) => console.error("filing attachments failed", err));
  return c.json(res, 202);
});

// Raw image body; name and pixel size ride in headers (the web app measures them while resizing).
// Attachments: images (PNG, JPEG, WebP, GIF up to 10 MB) go to the model's vision as well; any
// other file (up to 25 MB) is listed for the bot to download onto its computer.
api.post("/uploads", async (c) => {
  const mime = (c.req.header("content-type") ?? "").split(";")[0].trim().toLowerCase() || "application/octet-stream";
  const image = IMAGE_TYPES.has(mime);
  const max = image ? MAX_UPLOAD_BYTES : MAX_FILE_UPLOAD_BYTES;
  const tooLarge = () => c.json({ error: "too_large", detail: image ? "Images can be up to 10 MB." : "Files can be up to 25 MB." }, 413);
  if (Number(c.req.header("content-length") ?? 0) > max) return tooLarge();
  const bytes = await c.req.arrayBuffer();
  if (bytes.byteLength === 0) return c.json({ error: "empty_upload" }, 400);
  if (bytes.byteLength > max) return tooLarge();
  const dim = (h: string) => Math.max(0, Math.min(100_000, Number(c.req.header(h)) || 0)) || undefined;
  let given = "";
  try {
    given = decodeURIComponent(c.req.header("x-file-name") ?? "");
  } catch {
    // not URI-encoded: it gets a plain name
  }
  const name = cleanFileName(given) || (image ? "image" : "file");
  const account = c.get("account");
  // Uploaded into a project from the Files page; anything else is filed when it's sent.
  const projectId = c.req.header("x-project-id") || null;
  if (projectId && !(await getProject(c.env, account.id, projectId))) return c.json({ error: "project_not_found" }, 404);
  const stored = await storeUpload(c.env, account.id, bytes, { mime, name, width: image ? dim("x-image-width") : undefined, height: image ? dim("x-image-height") : undefined });
  return c.json(await recordFile(c.env, account.id, stored, projectId), 201);
});

// The Files page: everything you uploaded, sorted into your projects.
api.get("/files", async (c) => c.json(await listFiles(c.env, c.get("account").id)));

api.patch("/files/:id", async (c) => {
  const b = await body<{ name: string; projectId: string | null }>(c);
  const change: { name?: string; projectId?: string | null } = {};
  if (b.name !== undefined) {
    change.name = cleanFileName(String(b.name));
    if (!change.name) return c.json({ error: "name_required" }, 400);
  }
  if (b.projectId !== undefined) {
    change.projectId = b.projectId || null;
    if (change.projectId && !(await getProject(c.env, c.get("account").id, change.projectId))) return c.json({ error: "project_not_found" }, 404);
  }
  const file = await updateFile(c.env, c.get("account").id, c.req.param("id"), change);
  return file ? c.json(file) : notFound(c);
});

api.delete("/files/:id", async (c) => ((await deleteFile(c.env, c.get("account").id, c.req.param("id"))) ? c.json({ ok: true }) : notFound(c)));

api.post("/bots/:id/read", async (c) => {
  const r = await ownBot(c);
  if (!r) return notFound(c);
  await botStub(c.env, r.id).markRead();
  return c.json({ ok: true });
});

api.get("/bots/:id/runs", async (c) => {
  const r = await ownBot(c);
  return r ? c.json(await botStub(c.env, r.id).runs(Number(c.req.query("limit") ?? 20))) : notFound(c);
});

// The context map: what fills the bot's next model call, item by item.
api.get("/bots/:id/context", async (c) => {
  const r = await ownBot(c);
  // defaultModel lets the agent switcher size the windows of bots that use the default.
  return r ? send({ ...(await botStub(c.env, r.id).contextMap(c.req.query("thread") || "dm")), defaultModel: c.env.DEFAULT_MODEL }) : notFound(c);
});

// /trace and /context in the composer: the widget is posted straight into the chat, no model call.
api.post("/bots/:id/widgets", async (c) => {
  const r = await ownBot(c);
  if (!r) return notFound(c);
  const b = await body<{ widget: string; thread: string }>(c);
  const v = validateWidget(b.widget, {});
  if (!v.ok) return c.json({ error: "unknown_widget", detail: v.error }, 400);
  try {
    return c.json(await botStub(c.env, r.id).postWidget(v.widget, b.thread || "dm"), 201);
  } catch (err) {
    return c.json({ error: "widget_unavailable", detail: (err as Error).message }, 409);
  }
});

// The trace waterfall: a run with every model and tool call it made (time, tokens, cost).
/** This week against last, for the agent's overview. */
api.get("/bots/:id/weeks", async (c) => {
  const r = await ownBot(c);
  return r ? c.json(await botStub(c.env, r.id).weeks()) : notFound(c);
});

api.get("/bots/:id/runs/:runId/trace", async (c) => {
  const r = await ownBot(c);
  if (!r) return notFound(c);
  const t = await botStub(c.env, r.id).trace(c.req.param("runId"));
  return t ? send(t) : notFound(c);
});

// The Queue view: every agent's active run, waiting wakes and the last day's runs, read-only.
api.get("/queue", async (c) => {
  const rows = await c.env.DB.prepare(`SELECT id FROM bots WHERE account_id = ?`).bind(c.get("account").id).all<{ id: string }>();
  const since = Date.now() - 86_400_000;
  const agents = await Promise.all(
    (rows.results ?? []).map(async (r) => ({ botId: r.id, ...(await botStub(c.env, r.id).queueSnapshot(since)) })),
  );
  return c.json({ at: Date.now(), agents });
});

// Steering: notes waiting for a running agent's next step, and taking one back.
api.get("/bots/:id/inbox", async (c) => {
  const r = await ownBot(c);
  return r ? c.json(await botStub(c.env, r.id).pendingNotes()) : notFound(c);
});
api.delete("/bots/:id/inbox/:eventId", async (c) => {
  const r = await ownBot(c);
  if (!r) return notFound(c);
  return (await botStub(c.env, r.id).retractNote(c.req.param("eventId"))) ? c.json({ ok: true }) : c.json({ error: "not_pending", detail: "The agent already read that note." }, 409);
});

api.post("/bots/:id/runs/:runId/cancel", async (c) => {
  const r = await ownBot(c);
  return r ? c.json(await botStub(c.env, r.id).cancelRun(c.req.param("runId"))) : notFound(c);
});

// ---------------------------------------------------------------- approvals

api.get("/approvals", async (c) => {
  const rows = await c.env.DB.prepare(`SELECT * FROM bots WHERE account_id = ?`).bind(c.get("account").id).all<BotRow>();
  const status = c.req.query("status") ?? "pending";
  const lists = (await Promise.all((rows.results ?? []).map((r) => botStub(c.env, r.id).approvals(status)))) as unknown as Approval[][];
  const out: Approval[] = lists.flat().filter((a) => status !== "pending" || a.status === "pending");
  out.sort((a, b) => b.createdAt - a.createdAt);
  return send(out);
});

api.post("/approvals/:botId/:approvalId", async (c) => {
  const owner = await c.env.DB.prepare(`SELECT 1 FROM bots WHERE id = ? AND account_id = ?`).bind(c.req.param("botId"), c.get("account").id).first();
  if (!owner) return notFound(c);
  const b = await body<{ decision: "approve" | "reject" }>(c);
  if (b.decision !== "approve" && b.decision !== "reject") return c.json({ error: "decision must be approve|reject" }, 400);
  const a = (await botStub(c.env, c.req.param("botId")).resolveApproval(c.req.param("approvalId"), b.decision)) as unknown as Approval;
  return send(a);
});

// ---------------------------------------------------------------- notifications

api.get("/notifications", async (c) => {
  const before = Number(c.req.query("before") ?? 0) || undefined;
  const a = c.get("account");
  if (!before) c.executionCtx.waitUntil(pruneNotifications(c.env, a.id).catch(() => {}));
  return send(await listNotifications(c.env, a.id, { before, limit: Number(c.req.query("limit") ?? 50) }));
});

api.post("/notifications/read", async (c) => {
  const b = await body<{ ids: string[]; all: boolean }>(c);
  const a = c.get("account");
  if (b.all === true) return send({ ids: await markNotificationsRead(c.env, a.id, { all: true }) });
  if (!Array.isArray(b.ids)) return c.json({ error: "ids_or_all_required" }, 400);
  return send({ ids: await markNotificationsRead(c.env, a.id, { ids: b.ids }) });
});

api.post("/bots/:id/feedback", async (c) => {
  const r = await ownBot(c);
  if (!r) return notFound(c);
  const b = await body<{ entryId: string; value: "up" | "down" | null }>(c);
  if (typeof b.entryId !== "string" || !(b.value === "up" || b.value === "down" || b.value === null)) return c.json({ error: "bad_feedback" }, 400);
  const ok = await botStub(c.env, r.id).setFeedback(b.entryId, b.value);
  return ok ? c.json({ ok: true }) : notFound(c);
});

// ---------------------------------------------------------------- routines

api.get("/bots/:id/routines", async (c) => {
  const r = await ownBot(c);
  return r ? c.json(await botStub(c.env, r.id).routines()) : notFound(c);
});

api.post("/bots/:id/routines", async (c) => {
  const r = await ownBot(c);
  if (!r) return notFound(c);
  const b = await body<{ name: string; cron: string; prompt: string; tz: string; enabled: boolean }>(c);
  if (!b.cron || !isValidCron(b.cron)) return c.json({ error: "invalid_cron" }, 400);
  if (!b.name?.trim()) return c.json({ error: "name_required" }, 400);
  return c.json(await botStub(c.env, r.id).addRoutine({ name: b.name.trim(), cron: b.cron, prompt: b.prompt ?? "", tz: b.tz, enabled: b.enabled }), 201);
});

api.patch("/bots/:id/routines/:rid", async (c) => {
  const r = await ownBot(c);
  if (!r) return notFound(c);
  const b = await body<{ name: string; cron: string; prompt: string; tz: string; enabled: boolean }>(c);
  if (b.cron && !isValidCron(b.cron)) return c.json({ error: "invalid_cron" }, 400);
  const out = await botStub(c.env, r.id).updateRoutine(c.req.param("rid"), b);
  return out ? c.json(out) : notFound(c);
});

api.delete("/bots/:id/routines/:rid", async (c) => {
  const r = await ownBot(c);
  return r ? c.json({ ok: await botStub(c.env, r.id).deleteRoutine(c.req.param("rid")) }) : notFound(c);
});

api.post("/bots/:id/routines/:rid/run", async (c) => {
  const r = await ownBot(c);
  if (!r) return notFound(c);
  if (r.hidden) return c.json({ error: "archived", detail: "This agent is archived, so its routines are paused. Unarchive it to run them." }, 409);
  return c.json(await botStub(c.env, r.id).runRoutineNow(c.req.param("rid")));
});

// ---------------------------------------------------------------- memory & skills

api.get("/bots/:id/memory", async (c) => {
  const r = await ownBot(c);
  return r ? c.json(await botStub(c.env, r.id).memories()) : notFound(c);
});

api.post("/bots/:id/memory", async (c) => {
  const r = await ownBot(c);
  if (!r) return notFound(c);
  const b = await body<{ scope: "core" | "long" | "shared"; content: string; tags: string[] }>(c);
  if (!b.content?.trim()) return c.json({ error: "content_required" }, 400);
  return c.json(await botStub(c.env, r.id).addMemory(b.scope ?? "long", b.content.trim(), b.tags ?? []), 201);
});

api.patch("/bots/:id/memory/:mid", async (c) => {
  const r = await ownBot(c);
  if (!r) return notFound(c);
  const { content } = await body<{ content: string }>(c);
  if (!content?.trim()) return c.json({ error: "content_required" }, 400);
  const item = await botStub(c.env, r.id).updateMemory(c.req.param("mid"), content.trim());
  return item ? c.json(item) : notFound(c);
});

api.delete("/bots/:id/memory/:mid", async (c) => {
  const r = await ownBot(c);
  return r ? c.json({ ok: await botStub(c.env, r.id).deleteMemory(c.req.param("mid")) }) : notFound(c);
});

api.get("/memory/shared", async (c) => {
  const rows = await c.env.DB.prepare(`SELECT * FROM shared_memory WHERE account_id = ? ORDER BY created_at DESC`).bind(c.get("account").id).all<any>();
  return c.json((rows.results ?? []).map((r: any) => ({ id: r.id, scope: "shared", content: r.content, tags: JSON.parse(r.tags), botId: r.bot_id, createdAt: r.created_at })));
});

api.delete("/memory/shared/:mid", async (c) => {
  await c.env.DB.prepare(`DELETE FROM shared_memory WHERE id = ? AND account_id = ?`).bind(c.req.param("mid"), c.get("account").id).run();
  return c.json({ ok: true });
});

api.get("/skills", async (c) => {
  const rows = await c.env.DB.prepare(`SELECT * FROM skills WHERE account_id = ? ORDER BY name`).bind(c.get("account").id).all<any>();
  return c.json((rows.results ?? []).map((r: any) => ({ id: r.id, name: r.name, description: r.description, body: r.body, createdBy: r.created_by, createdAt: r.created_at })));
});

api.post("/skills", async (c) => {
  const b = await body<{ name: string; description: string; body: string }>(c);
  if (!b.name?.trim() || !b.description?.trim() || !b.body?.trim()) return c.json({ error: "name, description and body are required" }, 400);
  const name = b.name.toLowerCase().replace(/[^a-z0-9-]+/g, "-").slice(0, 60);
  await c.env.DB.prepare(
    `INSERT INTO skills (id, account_id, name, description, body, created_by, created_at) VALUES (?, ?, ?, ?, ?, 'you', ?)
     ON CONFLICT(account_id, name) DO UPDATE SET description = excluded.description, body = excluded.body`,
  )
    .bind(newId("skl"), c.get("account").id, name, b.description.trim(), b.body, Date.now())
    .run();
  return c.json({ ok: true, name }, 201);
});

api.delete("/skills/:sid", async (c) => {
  await c.env.DB.prepare(`DELETE FROM skills WHERE id = ? AND account_id = ?`).bind(c.req.param("sid"), c.get("account").id).run();
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- groups

api.get("/groups", async (c) => {
  const rows = await c.env.DB.prepare(`SELECT * FROM groups_ WHERE account_id = ? ORDER BY created_at`).bind(c.get("account").id).all<any>();
  return c.json((rows.results ?? []).map((g: any) => ({ id: g.id, name: g.name, botIds: JSON.parse(g.bot_ids), createdAt: g.created_at })));
});

api.post("/groups", async (c) => {
  const b = await body<{ name: string; botIds: string[] }>(c);
  const ids = [...new Set(b.botIds ?? [])];
  if (!b.name?.trim() || ids.length < 2 || ids.length > 6) return c.json({ error: "a group needs a name and 2-6 bots" }, 400);
  const owned = await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM bots WHERE account_id = ? AND id IN (${ids.map(() => "?").join(",")})`).bind(c.get("account").id, ...ids).first<{ n: number }>();
  if (owned?.n !== ids.length) return c.json({ error: "unknown bot in group" }, 400);
  const g = { id: newId("grp"), name: b.name.trim(), botIds: ids, createdAt: Date.now() };
  await c.env.DB.prepare(`INSERT INTO groups_ (id, account_id, name, bot_ids, created_at) VALUES (?, ?, ?, ?, ?)`).bind(g.id, c.get("account").id, g.name, JSON.stringify(ids), g.createdAt).run();
  return c.json(g, 201);
});

api.delete("/groups/:gid", async (c) => {
  await c.env.DB.prepare(`DELETE FROM groups_ WHERE id = ? AND account_id = ?`).bind(c.req.param("gid"), c.get("account").id).run();
  return c.json({ ok: true });
});

api.get("/groups/:gid/messages", async (c) => c.json(await hubStub(c.env, c.get("account").id).groupMessages(c.req.param("gid"))));

api.post("/groups/:gid/messages", async (c) => {
  const b = await body<{ text: string }>(c);
  if (!b.text?.trim()) return c.json({ error: "text_required" }, 400);
  const a = c.get("account");
  return c.json(await hubStub(c.env, a.id).postGroupMessage({ accountId: a.id, groupId: c.req.param("gid"), author: a.name || a.email, authorKind: "user", text: b.text.trim() }), 202);
});

// ---------------------------------------------------------------- computer

const computer = (c: Context<AppEnv>) => c.env.COMPUTER.get(c.env.COMPUTER.idFromName(c.get("account").id));

api.get("/computer", async (c) => c.json(await computer(c).status()));
api.get("/computer/files", async (c) => {
  try {
    return c.json(await computer(c).listFiles(c.req.query("path") ?? "/workspace"));
  } catch (err) {
    return c.json({ error: (err as Error).message }, 400);
  }
});
api.get("/computer/file", async (c) => {
  try {
    return c.json({ path: c.req.query("path"), content: await computer(c).readFile(c.req.query("path") ?? "") });
  } catch (err) {
    return c.json({ error: (err as Error).message }, 400);
  }
});
// A file's bytes for the app's previews. Always opaque bytes, served as a download: the app picks
// how to render them, and agent-made HTML must never run on this origin (the session token lives here).
api.get("/computer/raw", async (c) => {
  const path = c.req.query("path") ?? "";
  try {
    const bytes = await computer(c).readRaw(path, MAX_PREVIEW_BYTES);
    return new Response(bytes, {
      headers: {
        "content-type": "application/octet-stream",
        "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(path.split("/").pop() || "file")}`,
        "content-security-policy": "default-src 'none'; sandbox",
        "x-content-type-options": "nosniff",
        "cache-control": "private, no-store",
      },
    });
  } catch (err) {
    return c.json({ error: "unreadable", detail: (err as Error).message }, 400);
  }
});
api.post("/computer/sleep", async (c) => {
  const r = await computer(c).sleep();
  return r.busy ? c.json({ error: "computer_busy", message: "Something is running on the computer. It can sleep once that's done." }, 409) : c.json(r);
});
// Live previews of the computer's dev servers (preview/api.ts, preview/router.ts).
api.route("/computer", previewApi);

// ---------------------------------------------------------------- connectors

// ---------------------------------------------------------------- Google (Gmail, Drive, Docs)

api.get("/connectors/google", async (c) => {
  if (!googleAvailable(c.env)) return c.json({ available: false, configured: false });
  const row = await getConnector(c.env, c.get("account").id, "google").catch(() => null);
  return c.json({ available: true, configured: !!row, ...(row?.public ?? {}) });
});

api.post("/connectors/google/start", async (c) => {
  if (!googleAvailable(c.env)) return c.json({ error: "google_not_configured", detail: "This server has no Google OAuth client." }, 400);
  const { url, nonce } = await startGoogleAuth(c.env, c.get("account").id);
  setCookie(c, STATE_COOKIE, nonce, { path: "/api/google", httpOnly: true, secure: c.env.PUBLIC_URL.startsWith("https://"), sameSite: "Lax", maxAge: 600 });
  return c.json({ url });
});

api.delete("/connectors/google", async (c) => {
  await disconnectGoogle(c.env, c.get("account").id);
  await refreshBots(c.env, c.get("account").id);
  return c.json({ ok: true });
});

api.get("/connectors", async (c) => {
  const a = c.get("account");
  const rows = await c.env.DB.prepare(`SELECT kind, public, created_at FROM connectors WHERE account_id = ?`).bind(a.id).all<{ kind: string; public: string; created_at: number }>();
  const links = await c.env.DB.prepare(`SELECT id, kind, external_id, label, active_bot_id, proactive, created_at FROM links WHERE account_id = ? ORDER BY created_at`).bind(a.id).all<any>();
  const base = c.env.PUBLIC_URL.replace(/\/$/, "");
  const out: Record<string, unknown> = {};
  for (const kind of ["telegram", "slack"]) {
    const row = (rows.results ?? []).find((r) => r.kind === kind);
    out[kind] = {
      configured: !!row,
      ...(row ? JSON.parse(row.public) : {}),
      links: (links.results ?? []).filter((l: any) => l.kind === kind).map((l: any) => ({ id: l.id, externalId: l.external_id, label: l.label, activeBotId: l.active_bot_id, proactive: !!l.proactive })),
      webhookUrl: kind === "slack" ? `${base}/hooks/slack/${a.id}` : `${base}/hooks/telegram/${a.id}`,
      interactivityUrl: kind === "slack" ? `${base}/hooks/slack/${a.id}/interactive` : undefined,
    };
  }
  return c.json(out);
});

api.put("/connectors/telegram", async (c) => {
  const b = await body<{ botToken: string }>(c);
  if (!b.botToken?.includes(":")) return c.json({ error: "invalid_bot_token" }, 400);
  try {
    const { username, config } = await setupTelegram(c.env, c.get("account").id, b.botToken.trim());
    await putConnector(c.env, c.get("account").id, "telegram", config, { username });
    const code = await createLinkCode(c.env, c.get("account").id, "telegram");
    return c.json({ ok: true, username, linkUrl: `https://t.me/${username}?start=${code}`, code });
  } catch (err) {
    return c.json({ error: "telegram_setup_failed", detail: (err as Error).message }, 400);
  }
});

api.post("/connectors/telegram/link", async (c) => {
  const conn = await getConnector<TelegramConfig>(c.env, c.get("account").id, "telegram");
  if (!conn) return c.json({ error: "telegram_not_configured" }, 400);
  const code = await createLinkCode(c.env, c.get("account").id, "telegram");
  return c.json({ code, linkUrl: `https://t.me/${conn.config.username}?start=${code}` });
});

api.put("/connectors/slack", async (c) => {
  const b = await body<{ botToken: string; signingSecret: string }>(c);
  if (!b.botToken?.startsWith("xoxb-") || !b.signingSecret) return c.json({ error: "botToken (xoxb-…) and signingSecret are required" }, 400);
  try {
    const s = await setupSlack(c.env, b.botToken.trim(), b.signingSecret.trim());
    await putConnector(c.env, c.get("account").id, "slack", s.config, s.public);
    // The bot ignores everyone until its owner DMs it this code (see claimSlackOwner).
    const code = await createLinkCode(c.env, c.get("account").id, "slack");
    return c.json({ ok: true, ...s.public, code });
  } catch (err) {
    return c.json({ error: "slack_setup_failed", detail: (err as Error).message }, 400);
  }
});

api.post("/connectors/slack/link", async (c) => {
  if (!(await getConnector<SlackConfig>(c.env, c.get("account").id, "slack"))) return c.json({ error: "slack_not_configured" }, 400);
  return c.json({ code: await createLinkCode(c.env, c.get("account").id, "slack") });
});

api.delete("/connectors/:kind", async (c) => {
  const a = c.get("account");
  await c.env.DB.batch([
    c.env.DB.prepare(`DELETE FROM connectors WHERE account_id = ? AND kind = ?`).bind(a.id, c.req.param("kind")),
    c.env.DB.prepare(`DELETE FROM links WHERE account_id = ? AND kind = ?`).bind(a.id, c.req.param("kind")),
  ]);
  await refreshBots(c.env, a.id);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- Supabase (personal access token)

api.get("/connectors/supabase", async (c) => {
  const row = await getConnector(c.env, c.get("account").id, "supabase").catch(() => null);
  return c.json({ configured: !!row, ...(row?.public ?? {}) });
});

api.put("/connectors/supabase", async (c) => {
  const token = (await body<{ token: string }>(c)).token?.trim();
  if (!token) return c.json({ error: "missing_token" }, 400);
  try {
    const out = await saveSupabase(c.env, c.get("account").id, token);
    await refreshBots(c.env, c.get("account").id);
    return c.json({ configured: true, ...out, last4: token.slice(-4) });
  } catch (err) {
    if (err instanceof SupabaseError) return c.json({ error: "invalid_supabase_token", detail: err.message }, 400);
    throw err;
  }
});

/** Re-read the project list (after creating a project in Supabase). */
api.post("/connectors/supabase/refresh", async (c) => {
  const row = await getConnector<{ token: string }>(c.env, c.get("account").id, "supabase");
  if (!row) return notFound(c);
  try {
    return c.json({ configured: true, ...(await saveSupabase(c.env, c.get("account").id, row.config.token)) });
  } catch (err) {
    if (err instanceof SupabaseError) return c.json({ error: "supabase_error", detail: err.message }, 400);
    throw err;
  }
});

api.patch("/links/:lid", async (c) => {
  const b = await body<{ proactive: boolean; activeBotId: string | null }>(c);
  const a = c.get("account");
  if (b.activeBotId) {
    const own = await c.env.DB.prepare(`SELECT 1 FROM bots WHERE id = ? AND account_id = ?`).bind(b.activeBotId, a.id).first();
    if (!own) return c.json({ error: "unknown bot" }, 400);
  }
  await c.env.DB.prepare(`UPDATE links SET proactive = COALESCE(?, proactive), active_bot_id = COALESCE(?, active_bot_id) WHERE id = ? AND account_id = ?`)
    .bind(b.proactive === undefined ? null : b.proactive ? 1 : 0, b.activeBotId ?? null, c.req.param("lid"), a.id)
    .run();
  return c.json({ ok: true });
});

api.delete("/links/:lid", async (c) => {
  await c.env.DB.prepare(`DELETE FROM links WHERE id = ? AND account_id = ?`).bind(c.req.param("lid"), c.get("account").id).run();
  return c.json({ ok: true });
});

api.route("/", codingApi);
api.route("/", connectionsApi);
app.route("/api", api);

// =================================================================== webhooks

// Generic external event → a `webhook` wake (gated by the cheap model before a full turn).
app.post("/hooks/wake/:botId/:secret", async (c) => {
  const r = await c.env.DB.prepare(`SELECT * FROM bots WHERE id = ?`).bind(c.req.param("botId")).first<BotRow>();
  if (!r || !timingSafeEqual(r.webhook_secret, c.req.param("secret"))) return c.json({ error: "not_found" }, 404);
  const raw = await c.req.text();
  const source = c.req.header("x-shipwith-source") ?? c.req.header("x-drake-source") ?? c.req.header("user-agent")?.split("/")[0] ?? "webhook";
  const res = await botStub(c.env, r.id).wake({
    kind: "webhook",
    text: `Webhook from ${source}:\n${raw.slice(0, 8000)}`,
    surface: "api",
    author: source,
    dedupeKey: (c.req.header("x-shipwith-event-id") ?? c.req.header("x-drake-event-id")) ? `wh:${c.req.header("x-shipwith-event-id") ?? c.req.header("x-drake-event-id")}` : undefined,
  });
  // Archived agents are paused: say so rather than accept work that will never run.
  if (res.paused) return c.json({ accepted: false, error: "archived", detail: "This agent is archived. Unarchive it in shipwith to receive webhooks." }, 409);
  return c.json({ accepted: !res.duplicate, runId: res.runId }, 202);
});

app.post("/hooks/telegram/:accountId", async (c) => {
  const accountId = c.req.param("accountId");
  const conn = await getConnector<TelegramConfig>(c.env, accountId, "telegram");
  if (!conn || !timingSafeEqual(c.req.header("x-telegram-bot-api-secret-token") ?? "", conn.config.webhookSecret)) return c.json({ error: "forbidden" }, 403);
  const update = await c.req.json<any>();
  // Processed before replying: if it fails, Telegram retries and the retry isn't dropped as a duplicate.
  try {
    const r = await once(c.env, `tg:${accountId}:${update.update_id}`, () => handleTelegramUpdate(c.env, accountId, update));
    return c.json({ ok: true, duplicate: r === "duplicate" });
  } catch (e) {
    console.error("telegram", e);
    return c.json({ error: "retry" }, 500);
  }
});

app.post("/hooks/slack/:accountId", async (c) => {
  const accountId = c.req.param("accountId");
  const conn = await getConnector<SlackConfig>(c.env, accountId, "slack");
  const raw = await c.req.text();
  if (!conn || !(await verifySlack(conn.config.signingSecret, c.req.raw.headers, raw))) return c.json({ error: "invalid_signature" }, 401);
  const payload = JSON.parse(raw);
  if (payload.type === "url_verification") return c.json({ challenge: payload.challenge });
  if (payload.type === "event_callback") {
    try {
      if ((await once(c.env, `slack:${accountId}:${payload.event_id}`, () => handleSlackEvent(c.env, accountId, payload))) === "duplicate") return c.json({ ok: true, duplicate: true });
    } catch (e) {
      console.error("slack", e);
      return c.json({ error: "retry" }, 500);
    }
  }
  return c.json({ ok: true });
});

app.post("/hooks/slack/:accountId/interactive", async (c) => {
  const accountId = c.req.param("accountId");
  const conn = await getConnector<SlackConfig>(c.env, accountId, "slack");
  const raw = await c.req.text();
  if (!conn || !(await verifySlack(conn.config.signingSecret, c.req.raw.headers, raw))) return c.json({ error: "invalid_signature" }, 401);
  const payload = JSON.parse(new URLSearchParams(raw).get("payload") ?? "{}");
  c.executionCtx.waitUntil(handleSlackInteractive(c.env, accountId, payload).catch((e) => console.error("slack interactive", e)));
  return c.body(null, 200);
});

// =================================================================== internal (Temporal activities)

app.post("/internal/step", async (c) => {
  const secret = c.env.INTERNAL_SECRET;
  // x-drake-internal: accepted while an older Temporal bridge is still running.
  if (!secret || !timingSafeEqual(c.req.header("x-shipwith-internal") ?? c.req.header("x-drake-internal") ?? "", secret)) return c.json({ error: "forbidden" }, 403);
  const b = await c.req.json<{ botId: string; runId: string; name: string; input: StepInput }>();
  return c.json(await botStub(c.env, b.botId).step(b.runId, b.name, b.input));
});

/** Sets an account's plan (billing will do this; until then it's an operator action). */
/** Runs the maintenance cron now (operators and tests). */
app.post("/internal/maintenance", async (c) => {
  const secret = c.env.INTERNAL_SECRET;
  if (!secret || !timingSafeEqual(c.req.header("x-shipwith-internal") ?? "", secret)) return c.json({ error: "forbidden" }, 403);
  return send(await runMaintenance(c.env));
});

app.post("/internal/plan", async (c) => {
  const secret = c.env.INTERNAL_SECRET;
  if (!secret || !timingSafeEqual(c.req.header("x-shipwith-internal") ?? "", secret)) return c.json({ error: "forbidden" }, 403);
  const b = await c.req.json<{ email: string; plan: string }>();
  if (!["free", "starter", "pro", "max"].includes(b.plan)) return c.json({ error: "bad_plan" }, 400);
  const r = await c.env.DB.prepare(`UPDATE accounts SET plan = ? WHERE email = ?`).bind(b.plan, (b.email ?? "").toLowerCase()).run();
  return c.json({ ok: (r.meta.changes ?? 0) > 0 });
});

app.all("/api/*", (c) => c.json({ error: "not_found" }, 404));
