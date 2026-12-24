#!/usr/bin/env node
// Support lookup for a thread ID someone quoted (Share → Thread ID, or a failed run's receipt).
// Resolves it to the account, agent and conversation in production D1, and prints the Workers
// Logs filter that shows every run on it. It reads metadata only: message text stays private
// unless the user pastes it.
//
//   node scripts/thread.mjs thr_7K3M9QX2PD
// Needs wrangler signed in to the Cloudflare account (run it from the repo root).
import { execFileSync } from "node:child_process";

const id = (process.argv[2] ?? "").trim();
if (!/^thr_[A-Z2-9]{10}$/.test(id)) {
  console.error("usage: node scripts/thread.mjs thr_XXXXXXXXXX");
  process.exit(2);
}

// The ID is validated above, so it's safe to inline in the SQL.
const sql = `SELECT t.id, t.thread, t.created_at, t.cleared_at, b.id AS bot_id, b.name AS bot, b.handle, b.provider, b.model, a.id AS account_id, a.email
  FROM threads t LEFT JOIN bots b ON b.id = t.bot_id LEFT JOIN accounts a ON a.id = t.account_id WHERE t.id = '${id}'`;
const out = execFileSync("npx", ["wrangler", "d1", "execute", "DB", "--remote", "--json", "--command", sql], { cwd: new URL("../apps/server/", import.meta.url), encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
const row = JSON.parse(out)[0]?.results?.[0];
if (!row) {
  console.error(`${id}: not found`);
  process.exit(1);
}

const at = (ms) => (ms ? new Date(ms).toISOString().replace("T", " ").slice(0, 16) + " UTC" : "-");
console.log(`${row.id}
  account   ${row.email ?? "(deleted)"}  ${row.account_id}
  agent     ${row.bot ? `${row.bot} (@${row.handle})  ${row.bot_id}` : "(deleted)"}
  model     ${row.provider ?? "openrouter"} · ${row.model ?? "default"}
  thread    ${row.thread}
  started   ${at(row.created_at)}
  cleared   ${row.cleared_at ? at(row.cleared_at) : "no (still the current chat)"}

Runs on this thread: Workers Logs (dashboard → Workers → shipwith → Observability), filter
  threadId = ${row.id}
Each "run ended" line has the runId, status and error; search the runId for that run's other logs.`);
