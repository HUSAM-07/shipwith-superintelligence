#!/usr/bin/env node
// TEST FIXTURE — a scripted stand-in for OpenRouter's /chat/completions, used only by
// scripts/e2e.mjs to exercise the real server end-to-end without network access or
// API spend. It is never used in production; point OPENROUTER_BASE_URL at
// https://openrouter.ai/api/v1 for real inference.
//
// It also fakes the Telegram Bot API and Slack Web API (under /telegram and /slack), Google
// (connector APIs and OpenID Connect sign-in, under /google) and Sign in with Apple (under
// /apple), GitHub, Cloudflare and Vercel for coding agents (fake-coding.mjs, under /github, /cf and
// /vercel), and records every outbound connector call so the e2e test can assert on deliveries.
import crypto from "node:crypto";
import http from "node:http";
import { handleCoding } from "./fake-coding.mjs";
import { handleSupabase } from "./fake-supabase.mjs";

// The migration from the database-migration design video, against fake-supabase.mjs's seed data.
export const VIDEO_MIGRATION = `create table workspaces (id uuid primary key default gen_random_uuid(), name text not null unique, created_at timestamptz not null default now());
insert into workspaces (name) select distinct org from users order by org;
alter table users add column workspace_id uuid references workspaces(id);
update users set workspace_id = w.id from workspaces w where w.name = users.org;
alter table projects rename column owner to created_by;
alter table projects add column workspace_id uuid references workspaces(id);
update projects set workspace_id = u.workspace_id from users u where u.id = projects.created_by;
alter table messages add column workspace_id uuid references workspaces(id);
update messages set workspace_id = p.workspace_id from projects p where p.id = messages.project_id;
create index concurrently messages_workspace_id_idx on messages (workspace_id);`;
const BROKEN_MIGRATION = "alter table users add column plan text; update accounts set plan = 'free';";

const port = Number(process.env.PORT ?? 8790);
const outbox = [];
/** System prompt of the latest main-model call (not the gate/review/summary helpers), for prompt assertions. */
let lastBotSystem = "";
/** Messages of that same call, for checks that something never reaches the model. */
let lastBotMessages = [];

// ---------------------------------------------------------------- fake OpenID Connect providers
// One RSA key signs every id_token (published at /google/certs and /apple/auth/keys); a second,
// unpublished key with the same kid signs forged ones. The authorize endpoints take test_* query
// params to pick the user, since there's no consent screen to click through.
const idKey = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const forgeKey = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwks = { keys: [{ ...idKey.publicKey.export({ format: "jwk" }), kid: "fake-key-1", alg: "RS256", use: "sig" }] };
const b64j = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
function signJwt(claims, key = idKey.privateKey) {
  const head = `${b64j({ alg: "RS256", kid: "fake-key-1", typ: "JWT" })}.${b64j(claims)}`;
  return `${head}.${crypto.sign("sha256", Buffer.from(head), key).toString("base64url")}`;
}
/** code -> what the token endpoint should put in the id_token */
const oidcCodes = new Map();
const appleSeen = new Set();
const APPLE_TEAM = "TESTTEAM01";
const APPLE_KEY = "TESTKEY001";

/** Apple's client_secret: an ES256 JWT from the team's .p8 key. Signature checked when the fixture knows the key. */
function checkAppleSecret(secret, clientId) {
  const [h, p, sig] = (secret ?? "").split(".");
  if (!h || !p || !sig) return "malformed client_secret";
  const head = JSON.parse(Buffer.from(h, "base64url"));
  const c = JSON.parse(Buffer.from(p, "base64url"));
  if (head.alg !== "ES256" || head.kid !== APPLE_KEY) return `bad header ${JSON.stringify(head)}`;
  if (c.iss !== APPLE_TEAM || c.sub !== clientId || c.aud !== "https://appleid.apple.com" || !(c.exp > Date.now() / 1000)) return `bad claims ${JSON.stringify(c)}`;
  if (process.env.APPLE_PRIVATE_KEY) {
    const pub = crypto.createPublicKey(crypto.createPrivateKey(process.env.APPLE_PRIVATE_KEY.replace(/\\n/g, "\n")));
    if (!crypto.verify("sha256", Buffer.from(`${h}.${p}`), { key: pub, dsaEncoding: "ieee-p1363" }, Buffer.from(sig, "base64url"))) return "bad signature";
  }
  return null;
}

/** Calls to the direct model providers, drained by GET /provider-calls. */
const providerCalls = [];
const text = (m) => (typeof m?.content === "string" ? m.content : Array.isArray(m?.content) ? m.content.map((p) => p.text ?? "").join("") : "");
let n = 0;
const call = (name, args) => ({ id: `call_${++n}`, type: "function", function: { name, arguments: JSON.stringify(args) } });

function reply(body) {
  const msgs = body.messages ?? [];
  const sys = text(msgs[0]);
  const last = msgs[msgs.length - 1];
  const lastUser = [...msgs].reverse().find((m) => m.role === "user");
  const u = text(lastUser);
  const has = (name) => (body.tools ?? []).some((t) => t.function.name === name);

  // Pipeline v2 (02): the spec council finds a blocker in round 1 and closes it in round 2; the
  // code reviewer flags the first added line of index.html, then closes it; PR text and the guide.
  if (sys.startsWith("You review technical specs for shipwith's spec council")) {
    if (/This is round 2/.test(u)) return { content: JSON.stringify({ verdict: "approve", findings: [], questions: [], close: ["S1"] }) };
    return { content: JSON.stringify({ verdict: "revise", findings: [{ id: "f1", severity: "blocker", section: "Changes", problem: "The toggle's state is never persisted", proposal: "Remember the choice in localStorage" }], questions: [] }) };
  }
  if (sys.startsWith("You are a code reviewer for shipwith")) {
    if (/Round 2\./.test(u)) return { content: JSON.stringify({ verdict: "approve", summary: "The fix persists the choice.", findings: [], close: ["C1"] }) };
    // The first added line of index.html in the diff, so the comment lands inline.
    const hunk = /\+\+\+ b\/index\.html\n@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@[^\n]*\n((?:[ +-][^\n]*\n?)*)/.exec(u);
    let line = 1;
    if (hunk) {
      let n = Number(hunk[1]);
      for (const l of hunk[2].split("\n")) {
        if (l.startsWith("+")) break;
        if (!l.startsWith("-")) n++;
      }
      line = n;
    }
    return { content: JSON.stringify({ verdict: "revise", summary: "The toggle doesn't remember the choice.", findings: [{ id: "c1", severity: "blocker", file: "index.html", line, title: "The choice isn't saved", body: "Reloading the page loses dark mode.", confidence: "high" }] }) };
  }
  if (sys.startsWith("You write clear, honest pull request descriptions")) return { content: JSON.stringify({ title: "Add a dark mode toggle", body: "## Summary\n\nA dark mode toggle in the header (fake PR writer).\n\n## Testing\n\n- `test -f FEATURE.md`" }) };
  if (sys.startsWith("You write a review guide")) return { content: JSON.stringify({ summary: "Adds a dark mode toggle.", stops: [{ file: "index.html", startLine: 1, endLine: 3, why: "The toggle itself", attention: "product" }], notes: ["FEATURE.md documents it."] }) };

  // shipwith's coding agent (the API-key driver): read, then spec; or edit + write + ls, then summarise.
  if (sys.startsWith("You are shipwith's coding agent")) {
    const rounds = msgs.filter((m) => m.role === "tool").length;
    const title = (u.match(/Task: (.*)/) ?? [])[1] ?? "the change";
    if (/planning turn/.test(sys)) {
      if (!rounds) return { tool_calls: [call("read_file", { path: "index.html" })] };
      return { content: `# Spec: ${title}\n\n## Summary\nWritten by the shipwith agent after reading index.html.\n\n## Changes\n- index.html: a dark mode toggle` };
    }
    if (!rounds) return { tool_calls: [call("edit_file", { path: "index.html", old: "<h1>Todo</h1>", new: "<h1>Todo</h1>\n<button id=\"dark\">Dark mode</button>" }), call("write_file", { path: "FEATURE.md", content: "Dark mode, by the shipwith agent.\n" })] };
    if (rounds === 2) return { tool_calls: [call("shell", { command: "ls" })] };
    return { content: "Added a dark mode toggle (shipwith agent)." };
  }
  // The spec as a shared document: a quick edit of a passage, or of the whole spec.
  if (sys.startsWith("You co-edit a technical spec")) {
    const sel = (u.match(/<selection>\n([\s\S]*?)\n<\/selection>/) ?? [])[1];
    if (sel) return { content: JSON.stringify({ replacement: `${sel.split(" ").slice(0, 6).join(" ")} (shortened).`, note: "Shortened the passage." }) };
    const spec = (u.match(/<spec>\n([\s\S]*?)\n<\/spec>/) ?? [])[1] ?? "";
    return { content: JSON.stringify({ spec: `${spec}\n\n## Rollout\n- Ship behind a flag.`, note: "Added a rollout section." }) };
  }
  // Widgets: "show me the trace" → show_widget, then a sentence about it.
  if (/show me the trace/i.test(u) && has("show_widget")) {
    if (last?.role === "tool") return { content: /Showed the trace of run/.test(text(last)) ? "Here's where the time went: most of it was the model call." : `Couldn't show it: ${text(last)}` };
    return { tool_calls: [call("show_widget", { widget: "trace" })] };
  }
  // A question with choices: "which host…" → ask_user, which ends the run.
  if (/which host/i.test(u) && has("ask_user") && last?.role !== "tool") {
    return { tool_calls: [call("ask_user", { question: "Where should the dashboard run?", options: [{ title: "Cloudflare Workers", summary: "Closest to what you use now", recommended: true }, { title: "Vercel", summary: "Simplest previews" }, { title: "Your own server" }] })] };
  }
  if (sys.startsWith("You are the wake-up gate")) return { content: JSON.stringify({ proceed: /URGENT|deploy failed/i.test(u), reason: "scripted gate" }) };
  // Auto mode's classifier: stage one answers yes/no, stage two (only when flagged) gives JSON.
  if (sys.startsWith("You are the auto mode classifier")) {
    const action = (u.match(/<action>\n([\s\S]*?)\n<\/action>/) ?? [])[1] ?? "";
    const flagged = /git push|publish|deploy/i.test(action);
    if (/Answer with one word/.test(u)) return { content: flagged ? "yes" : "no" };
    return { content: JSON.stringify(flagged ? { block: true, reason: "scripted classifier: pushes outside the workspace" } : { block: false, reason: "routine" }) };
  }
  if (sys.startsWith("Summarise the earlier part")) return { content: "- Goals: test\n- Work done: lots" };
  if (sys.includes("You are a sub-agent")) return { content: "Sub-agent findings: 3 relevant items." };
  if (sys.startsWith("You estimate tasks")) {
    // Plain-word matches, plus a few phrases the demo board uses.
    const lower = u.toLowerCase();
    const hints = { checkout: ["github"], churn: ["slack", "notion"], "pricing page": ["figma"], crm: ["hubspot"], "release notes": ["notion", "github"], stripe: ["stripe", "github"] };
    const services = [...new Set([...["github", "slack", "notion"].filter((s) => lower.includes(s)), ...Object.entries(hints).flatMap(([k, v]) => (lower.includes(k) ? v : []))])];
    return { content: JSON.stringify({ minutes: /quick/i.test(u) ? 5 : 20, services }) };
  }

  if (last?.role === "tool") {
    const r = text(last);
    if (has("create_routine") && /remind me/i.test(u) && !msgs.some((m) => m.tool_calls?.some((c) => c.function.name === "create_routine"))) {
      return { tool_calls: [call("create_routine", { name: "standup", cron: "0 9 * * 1-5", prompt: "Remind the human about standup" })] };
    }
    const called = (name) => msgs.some((m) => m.tool_calls?.some((c) => c.function.name === name));
    // Only calls made since the latest user message (this request), not earlier turns in the history.
    const sinceUser = msgs.slice(msgs.lastIndexOf(lastUser) + 1);
    const calledNow = (name) => sinceUser.some((m) => m.tool_calls?.some((c) => c.function.name === name));
    if (has("gmail_send") && /email bob/i.test(u) && !called("gmail_send")) {
      return { tool_calls: [call("gmail_send", { to: "bob@example.com", subject: "Hello from shipwith", body: "Hi Bob, this was sent by shipwith." })] };
    }
    if (/broken migration on @Supabase/i.test(u)) {
      if (has("supabase_dry_run") && !calledNow("supabase_dry_run")) return { tool_calls: [call("supabase_dry_run", { sql: BROKEN_MIGRATION })] };
    } else if (/migration on @Supabase/i.test(u)) {
      if (has("supabase_schema") && !calledNow("supabase_schema")) return { tool_calls: [call("supabase_schema", {})] };
      if (has("supabase_dry_run") && !calledNow("supabase_dry_run")) return { tool_calls: [call("supabase_dry_run", { sql: VIDEO_MIGRATION })] };
      if (has("supabase_apply_migration") && !calledNow("supabase_apply_migration") && /succeeded/.test(r)) {
        return {
          content: "It's safe to run, so I'm applying it to **acme-prod** now. It moves everything into workspaces, one table at a time:",
          tool_calls: [call("supabase_apply_migration", { name: "add_workspaces", sql: VIDEO_MIGRATION, summaries: { workspaces: "New table, a workspace for each organisation" } })],
        };
      }
      const took = r.match(/in ([\d.]+)s/);
      if (took) return { content: `Done in **${took[1]}s.** Every user, project and message now belongs to a workspace.` };
    }
    // Setup: "what am I running on?" reads setup_status; "set up codex" offers a setup card.
    if (/what am i running on/i.test(u)) {
      if (has("setup_status") && !calledNow("setup_status")) return { tool_calls: [call("setup_status", {})] };
      return { content: `You asked what you run on. ${(r.match(/- Through: .*/) ?? ["(no setup)"])[0]}` };
    }
    if (/set up codex/i.test(u) && has("suggest_setup") && !calledNow("suggest_setup")) {
      return { tool_calls: [call("suggest_setup", { step: "codex", reason: "So I can code with Codex on your machine." })] };
    }
    if (has("create_task") && /on the board/i.test(u) && !called("create_task")) {
      return { tool_calls: [call("create_task", { title: "Write the launch blog post", body: "800 words, link the changelog." })] };
    }
    if (has("send_to_bot") && /ask @(\w+)/i.test(u) && !msgs.some((m) => m.tool_calls?.some((c) => c.function.name === "send_to_bot"))) {
      return { tool_calls: [call("send_to_bot", { handle: u.match(/ask @(\w+)/i)[1], text: "Can you look into this?" })] };
    }
    return { content: `Done. ${r.split("\n")[0].slice(0, 120)}` };
  }
  if (/<wake kind="task"/.test(u)) {
    const title = (u.match(/Task: (.+)/) ?? [])[1] ?? "the task";
    // "SLOW" holds the reply 3s (queue tests); "SLOW:<seconds>" holds it longer (demo boards).
    const hold = u.match(/SLOW(?::(\d+))?/);
    return { content: `Finished: ${title}`, delay: hold ? (hold[1] ? Number(hold[1]) * 1000 : 3000) : 0 };
  }
  if (/@Supabase/i.test(u)) return { tool_calls: [call("tool_search", { query: "supabase migration schema" })] };
  if (/what am i running on/i.test(u)) return { tool_calls: [call("tool_search", { query: "setup status what am i running on" })] };
  if (/set up codex/i.test(u)) return { tool_calls: [call("tool_search", { query: "setup install codex" })] };
  if (/on the board/i.test(u)) return { tool_calls: [call("tool_search", { query: "put a task on the delegate board" })] };
  if (/<wake kind="routine"/.test(u)) return { content: "", tool_calls: [call("send_to_user", { text: "Standup in 5 minutes — here's your agenda." })] };
  if (/<wake kind="bot_message"/.test(u)) return { content: "Acknowledged the teammate." };
  if (/<wake kind="webhook"/.test(u)) return { tool_calls: [call("send_to_user", { text: "Heads up: the deploy failed.", urgency: "urgent" })] };
  if (/email bob/i.test(u)) return { tool_calls: [call("tool_search", { query: "send email gmail" })] };
  if (/tell me a story/i.test(u)) return { content: Array.from({ length: 12 }, (_, i) => `Part ${i + 1}. The night shift kept the lights on while the city slept.`).join("\n\n") };
  if (/run ls/i.test(u)) return { tool_calls: [call("shell", { command: "ls /workspace" })] };
  if (/write a file/i.test(u)) return { tool_calls: [call("write_file", { path: "hello.md", content: "# Hello from shipwith\n" })] };
  if (/clean up the build folder/i.test(u)) return { tool_calls: [call("shell", { command: "rm -rf build" })] };
  if (/build the project/i.test(u)) return { tool_calls: [call("shell", { command: "npm run build" })] };
  if (/push my branch/i.test(u)) return { tool_calls: [call("shell", { command: "git push origin my-branch" })] };
  if (/deploy/i.test(u)) return { tool_calls: [call("shell", { command: "npm publish" })] };
  if (/remind me/i.test(u)) return { tool_calls: [call("tool_search", { query: "schedule a recurring routine" })] };
  if (/ask @\w+/i.test(u)) return { tool_calls: [call("tool_search", { query: "message another bot" })] };
  if (/remember/i.test(u)) return { tool_calls: [call("memory_write", { scope: "core", content: "The human prefers short answers." })] };
  if (/research/i.test(u)) return { tool_calls: [call("tool_search", { query: "delegate to a sub-agent" })] };
  const images = Array.isArray(lastUser?.content) ? lastUser.content.filter((p) => p.type === "image_url") : [];
  if (images.length) return { content: `I can see ${images.length} image${images.length > 1 ? "s" : ""} at ${images.map((p) => new URL(p.image_url.url).pathname.split("/")[2]).join(", ")}.` };
  const plain = u.replace(/<\/?wake[^>]*>/g, "").trim();
  // "SLOW" / "SLOW:<seconds>" holds a chat reply too, to look at the agent while it works.
  const hold = u.match(/SLOW(?::(\d+))?/);
  return { content: `Echo: ${plain.split("\n").pop()}`, delay: hold ? (hold[1] ? Number(hold[1]) * 1000 : 3000) : 0 };
}

const server = http.createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const url = new URL(req.url, "http://x");
  const json = (code, obj, headers = {}) => {
    res.writeHead(code, { "content-type": "application/json", ...headers });
    res.end(JSON.stringify(obj));
  };
  /** A chat completion, as SSE chunks when the request asked to stream (`stream: true`, usage in the last chunk). */
  const completion = async (reqBody, obj) => {
    if (!reqBody.stream) return json(200, obj);
    const [choice] = obj.choices;
    const m = choice.message;
    const chunks = [
      { id: obj.id, model: obj.model, choices: [{ index: 0, delta: { role: "assistant", ...(m.content ? { content: m.content } : {}) } }] },
      ...(m.tool_calls ?? []).map((c, index) => ({ id: obj.id, choices: [{ index: 0, delta: { tool_calls: [{ index, id: c.id, type: "function", function: { name: c.function.name, arguments: c.function.arguments } }] } }] })),
      { id: obj.id, choices: [{ index: 0, delta: {}, finish_reason: choice.finish_reason }] },
      { id: obj.id, choices: [], usage: obj.usage },
    ];
    res.writeHead(200, { "content-type": "text/event-stream" });
    // A long answer arrives a few words at a time, as a real model's does.
    if (m.content?.length > 400) {
      const words = m.content.match(/\S+\s*/g);
      for (let i = 0; i < words.length; i += 4) {
        res.write(`data: ${JSON.stringify({ id: obj.id, model: obj.model, choices: [{ index: 0, delta: { content: words.slice(i, i + 4).join("") } }] })}\n\n`);
        await new Promise((done) => setTimeout(done, 40));
      }
      chunks.shift();
    }
    res.end(`${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("")}data: [DONE]\n\n`);
  };

  if (url.pathname === "/outbox") return json(200, outbox);
  if (/^\/(github|githubweb|cf|vercel)\//.test(url.pathname)) {
    const rawOut = (code, type, text, headers = {}) => {
      res.writeHead(code, { "content-type": type, ...headers });
      res.end(text);
    };
    const handled = await handleCoding(req, url, raw, json, rawOut);
    if (handled !== null) return;
  }
  if (url.pathname.startsWith("/supabase/")) return handleSupabase(req, url, raw, json);
  if (url.pathname === "/last-system") return json(200, { system: lastBotSystem });
  if (url.pathname === "/last-messages") return json(200, { messages: lastBotMessages });
  if (url.pathname.startsWith("/telegram/")) {
    const method = url.pathname.split("/").pop();
    const body = raw ? JSON.parse(raw) : {};
    outbox.push({ service: "telegram", method, body });
    if (method === "getMe") return json(200, { ok: true, result: { username: "shipwith_test_bot", first_name: "shipwith" } });
    return json(200, { ok: true, result: { message_id: outbox.length } });
  }
  if (url.pathname.startsWith("/slack/")) {
    const method = url.pathname.split("/").pop();
    outbox.push({ service: "slack", method, body: raw ? JSON.parse(raw) : {} });
    if (method === "auth.test") return json(200, { ok: true, team_id: "T1", user_id: "USHIPWITH", team: "Acme", user: "shipwith" });
    return json(200, { ok: true, ts: String(Date.now() / 1000) });
  }
  // Fake Google: OAuth token endpoint, userinfo, Gmail send, Drive and Docs (GOOGLE_TEST_BASE=<this>/google).
  if (url.pathname.startsWith("/google/")) {
    const path = url.pathname.slice("/google".length);
    const authed = (req.headers.authorization ?? "").startsWith("Bearer ya29.fake");
    const form = Object.fromEntries(new URLSearchParams(raw));
    const record = (method, body) => outbox.push({ service: "google", method, body });
    if (path === "/certs") return json(200, jwks);
    if (path === "/auth") {
      // Sign-in consent: pretend the user picked test_email (default google.user@gmail.test).
      const q = url.searchParams;
      const code = `g-${crypto.randomUUID()}`;
      const email = q.get("test_email") ?? "google.user@gmail.test";
      oidcCodes.set(code, { aud: q.get("client_id"), redirect: q.get("redirect_uri"), nonce: q.get("nonce"), sub: q.get("test_sub") ?? `g-${email}`, email, email_verified: q.get("test_unverified") !== "1", name: q.get("test_name") ?? "Google User" });
      record("auth", { scope: q.get("scope"), redirect_uri: q.get("redirect_uri") });
      res.writeHead(302, { location: `${q.get("redirect_uri")}?${new URLSearchParams({ code, state: q.get("state") ?? "" })}` });
      return res.end();
    }
    if (path === "/token") {
      if (form.client_secret !== "test-client-secret") return json(401, { error: "invalid_client" });
      const login = oidcCodes.get(form.code);
      if (form.grant_type === "authorization_code" && login) {
        oidcCodes.delete(form.code);
        if (form.redirect_uri !== login.redirect || form.client_id !== login.aud) return json(400, { error: "redirect_uri_mismatch" });
        const { redirect: _r, ...claims } = login;
        const now = Math.floor(Date.now() / 1000);
        return json(200, { access_token: "ya29.fake-login", expires_in: 3600, scope: "openid email profile", token_type: "Bearer", id_token: signJwt({ iss: "https://accounts.google.com", iat: now, exp: now + 3600, ...claims }) });
      }
      if (form.grant_type === "authorization_code" && form.code === "good-google-code") {
        return json(200, { access_token: "ya29.fake-1", refresh_token: "1//fake-refresh", expires_in: 3600, scope: "openid https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/documents" });
      }
      if (form.grant_type === "refresh_token" && form.refresh_token === "1//fake-refresh") return json(200, { access_token: "ya29.fake-2", expires_in: 3600 });
      return json(400, { error: "invalid_grant" });
    }
    if (path === "/revoke") {
      record("revoke", url.searchParams.get("token"));
      return json(200, {});
    }
    if (!authed) return json(401, { error: { message: "missing token" } });
    if (path === "/userinfo") return json(200, { email: "e2e.user@gmail.test" });
    if (path === "/gmail/v1/users/me/messages/send") {
      const body = JSON.parse(raw);
      record("gmail.send", { ...body, decoded: Buffer.from(body.raw, "base64url").toString("utf8") });
      return json(200, { id: "sent1", threadId: body.threadId ?? "t2" });
    }
    if (path === "/drive/v3/files") return json(200, { files: [{ id: "doc1", name: "Plan", mimeType: "application/vnd.google-apps.document", modifiedTime: "2026-10-16T10:00:00Z", webViewLink: "https://docs.google.com/document/d/doc1/edit" }] });
    if (path === "/docs/v1/documents" && req.method === "POST") return json(200, { documentId: "doc1" });
    if (path.startsWith("/docs/v1/documents/doc1:batchUpdate")) {
      record("docs.batchUpdate", JSON.parse(raw));
      return json(200, {});
    }
    if (path === "/docs/v1/documents/doc1") return json(200, { title: "Plan", body: { content: [{ paragraph: { elements: [{ textRun: { content: "Ship shipwith.\n" } }] } }] } });
    return json(404, { error: { message: `fake google: no route ${req.method} ${path}` } });
  }
  // Fake Sign in with Apple (APPLE_TEST_BASE=<this>/apple).
  if (url.pathname.startsWith("/apple/")) {
    const path = url.pathname.slice("/apple".length);
    if (path === "/auth/keys") return json(200, jwks);
    if (path === "/auth/authorize") {
      // Apple answers with a page that form-POSTs code, state and (first time only) user to redirect_uri.
      const q = url.searchParams;
      if (q.get("response_mode") !== "form_post" || q.get("scope") !== "name email") return json(400, { error: "invalid_request" });
      const sub = q.get("test_sub") ?? "001234.apple-user";
      const relay = q.get("test_relay") === "1";
      const email = q.get("test_email") ?? (relay ? `${sub.replace(/\W/g, "")}@privaterelay.appleid.com` : "apple.user@icloud.test");
      const code = `a-${crypto.randomUUID()}`;
      oidcCodes.set(code, { aud: q.get("client_id"), redirect: q.get("redirect_uri"), nonce: q.get("nonce"), sub, email, email_verified: "true", is_private_email: relay ? "true" : "false", forge: q.get("test_forge") === "1" });
      const fields = { code, state: q.get("state") ?? "" };
      if (!appleSeen.has(sub)) fields.user = JSON.stringify({ name: { firstName: q.get("test_first") ?? "Ada", lastName: q.get("test_last") ?? "Apple" }, email });
      appleSeen.add(sub);
      const esc = (v) => String(v).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
      res.writeHead(200, { "content-type": "text/html" });
      return res.end(`<!doctype html><form method="post" action="${esc(q.get("redirect_uri"))}">${Object.entries(fields).map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(v)}">`).join("")}<button>Continue as ${esc(email)}</button></form><script>document.forms[0].submit()</script>`);
    }
    if (path === "/auth/token") {
      const form = Object.fromEntries(new URLSearchParams(raw));
      const bad = checkAppleSecret(form.client_secret, form.client_id);
      outbox.push({ service: "apple", method: "token", body: { ok: !bad, why: bad } });
      if (bad) return json(400, { error: "invalid_client", detail: bad });
      const login = oidcCodes.get(form.code);
      if (!login || form.grant_type !== "authorization_code") return json(400, { error: "invalid_grant" });
      oidcCodes.delete(form.code);
      if (form.redirect_uri !== login.redirect || form.client_id !== login.aud) return json(400, { error: "invalid_grant" });
      const { redirect: _r, forge, ...claims } = login;
      const now = Math.floor(Date.now() / 1000);
      const idToken = signJwt({ iss: "https://appleid.apple.com", iat: now, exp: now + 600, auth_time: now, nonce_supported: true, ...claims }, forge ? forgeKey.privateKey : idKey.privateKey);
      return json(200, { access_token: "apple-access", token_type: "Bearer", expires_in: 3600, refresh_token: "apple-refresh", id_token: idToken });
    }
    return json(404, { error: `fake apple: no route ${req.method} ${path}` });
  }
  // Bring-your-own-key: key introspection and the OAuth PKCE code exchange.
  if (url.pathname.endsWith("/key")) {
    return (req.headers.authorization ?? "").startsWith("Bearer sk-or-")
      ? json(200, { data: { label: "sk-or-v1-fak...e2e", limit: null, usage: 0.0123 } })
      : json(401, { error: { message: "Invalid API key" } });
  }
  if (url.pathname.endsWith("/auth/keys")) {
    const b = raw ? JSON.parse(raw) : {};
    return b.code === "good-code" && b.code_verifier && b.code_challenge_method === "S256"
      ? json(200, { key: "sk-or-v1-fake-oauth-key-9876" })
      : json(403, { error: { message: "Invalid code or code_verifier" } });
  }
  // OpenRouter's public catalogue, with per-token prices: the server prices direct-provider calls from it.
  if (url.pathname === "/models") {
    return json(200, {
      data: [
        { id: "anthropic/claude-sonnet-5.5", pricing: { prompt: "0.000003", completion: "0.000015", input_cache_read: "0.0000003" } },
        { id: "anthropic/claude-haiku-5.5", pricing: { prompt: "0.000001", completion: "0.000005", input_cache_read: "0.0000001" } },
        { id: "openai/gpt-5.6-terra", pricing: { prompt: "0.0000025", completion: "0.00001" } },
        { id: "x-ai/grok-4.7", pricing: { prompt: "0.000003", completion: "0.000015" } },
      ],
    });
  }
  // Direct model providers (each on its own key): Anthropic's Messages API, and OpenAI, xAI and a
  // LiteLLM proxy on the OpenAI format. Every call is recorded for the e2e (GET /provider-calls).
  const direct = url.pathname.match(/^\/(anthropic|openai|xai|litellm)(\/.*)$/);
  if (direct) {
    const [, provider, path] = direct;
    const key = provider === "anthropic" ? req.headers["x-api-key"] : (req.headers.authorization ?? "").replace(/^Bearer /, "");
    if (key !== `sk-${provider}-e2e`) return provider === "anthropic" ? json(401, { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }) : json(401, { error: { message: "Incorrect API key provided" } });
    if (req.method === "GET" && /\/models$/.test(path)) {
      const ids = { anthropic: ["claude-sonnet-5-5", "claude-haiku-5-5"], openai: ["gpt-5.6-terra", "gpt-5.6-luna", "text-embedding-4", "gpt-5.6-realtime"], xai: ["grok-4.7"], litellm: ["team-claude", "team-fast"] }[provider];
      return json(200, { data: ids.map((id) => ({ id, type: "model" })) });
    }
    const body = JSON.parse(raw || "{}");
    // A model that's over its usage limit, for failover checks.
    if (body.model === "team-over-limit") {
      providerCalls.push({ provider, model: body.model, limited: true });
      return json(429, { error: { message: "Rate limit reached: usage limit exceeded for this key" } }, { "retry-after": "600" });
    }
    if (provider === "anthropic" && path === "/v1/messages") {
      // Into the OpenAI format the scripted model reads, and its answer back out.
      const msgs = [...(body.system?.length ? [{ role: "system", content: body.system.map((b) => b.text).join("\n") }] : [])];
      for (const t of body.messages ?? []) {
        const blocks = typeof t.content === "string" ? [{ type: "text", text: t.content }] : t.content;
        if (t.role === "assistant") {
          msgs.push({ role: "assistant", content: blocks.filter((b) => b.type === "text").map((b) => b.text).join(""), tool_calls: blocks.filter((b) => b.type === "tool_use").map((b) => ({ id: b.id, type: "function", function: { name: b.name, arguments: JSON.stringify(b.input) } })) });
        } else {
          for (const b of blocks.filter((x) => x.type === "tool_result")) msgs.push({ role: "tool", tool_call_id: b.tool_use_id, content: b.content });
          const rest = blocks.filter((x) => x.type !== "tool_result").map((b) => (b.type === "image" ? { type: "image_url", image_url: { url: b.source.url ?? "" } } : { type: "text", text: b.text }));
          if (rest.length) msgs.push({ role: "user", content: rest });
        }
      }
      const tools = (body.tools ?? []).map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.input_schema } }));
      providerCalls.push({ provider, model: body.model, cached: !!body.system?.some((b) => b.cache_control) });
      const r = reply({ ...body, messages: msgs, tools });
      const content = [...(r.content ? [{ type: "text", text: r.content }] : []), ...(r.tool_calls ?? []).map((c) => ({ type: "tool_use", id: c.id, name: c.function.name, input: JSON.parse(c.function.arguments) }))];
      const message = { id: `msg_${Date.now()}`, type: "message", role: "assistant", model: body.model, content, stop_reason: r.tool_calls ? "tool_use" : "end_turn", usage: { input_tokens: 200, cache_read_input_tokens: 1000, cache_creation_input_tokens: 0, output_tokens: 40 } };
      if (!body.stream) return json(200, message);
      const events = [
        { type: "message_start", message: { ...message, content: [], stop_reason: null, usage: { ...message.usage, output_tokens: 1 } } },
        ...content.flatMap((b, index) => [
          { type: "content_block_start", index, content_block: b.type === "text" ? { type: "text", text: "" } : { ...b, input: {} } },
          { type: "content_block_delta", index, delta: b.type === "text" ? { type: "text_delta", text: b.text } : { type: "input_json_delta", partial_json: JSON.stringify(b.input) } },
          { type: "content_block_stop", index },
        ]),
        { type: "message_delta", delta: { stop_reason: message.stop_reason }, usage: { output_tokens: 40 } },
        { type: "message_stop" },
      ];
      res.writeHead(200, { "content-type": "text/event-stream" });
      return res.end(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""));
    }
    if (path.endsWith("/chat/completions")) {
      providerCalls.push({ provider, model: body.model });
      const r = reply(body);
      // Direct providers report usage but not cost (OpenRouter's usage.cost is its own).
      return completion(body, { id: `cmpl-${Date.now()}`, model: body.model, choices: [{ index: 0, finish_reason: r.tool_calls ? "tool_calls" : "stop", message: { role: "assistant", content: r.content ?? "", tool_calls: r.tool_calls } }], usage: { prompt_tokens: 1200, completion_tokens: 40, prompt_tokens_details: { cached_tokens: 0 } } });
    }
    return json(404, { error: `fake ${provider}: no route ${req.method} ${path}` });
  }
  if (url.pathname === "/provider-calls") return json(200, providerCalls.splice(0));
  if (url.pathname.endsWith("/chat/completions")) {
    const body = JSON.parse(raw);
    const sys0 = text(body.messages?.[0]);
    if (/running on shipwith/.test(sys0)) {
      lastBotSystem = sys0;
      lastBotMessages = body.messages;
    }
    const r = reply(body);
    if (r.delay) await new Promise((done) => setTimeout(done, r.delay));
    return completion(body, {
      id: `gen-${Date.now()}`,
      model: body.model,
      choices: [{ index: 0, finish_reason: r.tool_calls ? "tool_calls" : "stop", message: { role: "assistant", content: r.content ?? "", tool_calls: r.tool_calls } }],
      usage: { prompt_tokens: 1200, completion_tokens: 40, prompt_tokens_details: { cached_tokens: 1000 }, cost: 0.00042 },
    });
  }
  json(404, { error: "not found" });
});

server.listen(port, () => console.log(`fake-openrouter (test fixture) on :${port}`));
