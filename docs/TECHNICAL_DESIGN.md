# shipwith — Technical Design

shipwith is an always-on, proactive agent system (formerly *Drake*). It runs at
app.shipwith.si; the old drake.ihusam.tech still serves the API, webhooks and file links
and redirects page loads. The container application (`drake-computer`), which
Cloudflare can't rename, and the Temporal queue keep their original `drake` names. It follows the reference architecture in
[`ARCHITECTURE.md`](./ARCHITECTURE.md), with three platform choices:

| Concern            | Choice                                                                          |
| ------------------ | ------------------------------------------------------------------------------- |
| Inference          | **OpenRouter** (OpenAI-compatible `/chat/completions` with tools)                |
| Infrastructure     | **Cloudflare**: Workers, Durable Objects, Workflows, D1, R2, Containers/Sandbox, Browser Rendering |
| Durable execution  | Pluggable `RunEngine`: **Cloudflare Workflows** (default) or **Temporal** (worker runs in a Cloudflare Container) |
| Surfaces           | Web (React), CLI (Ink), Telegram, Slack. All are thin clients of one central app server. |

## 1. Repository layout

```
shipwith/   (repo HUSAM-07/shipwith-superintelligence)
├─ packages/core        @shipwith/core: runtime-agnostic harness (no Cloudflare/Node APIs)
│   ├─ types.ts           shared domain + wire types
│   ├─ llm/openrouter.ts  OpenRouter client (tools, prompt caching, usage/cost)
│   ├─ harness/           turn loop, run plan, tool registry, tool search, sub-agents
│   ├─ router.ts          wake dedupe / priority / coalescing / cost-ladder gate
│   ├─ review.ts          Auto Review: tiers, rules, two-stage classifier
│   ├─ context.ts         cache-stable prompt assembly + compaction
│   ├─ memory.ts          layered memory helpers
│   ├─ cron.ts            5-field cron parser / next-fire
│   └─ protocol.ts        client⇄server event schema (web, CLI share it)
├─ apps/server          Cloudflare Worker: the central app server
│   ├─ index.ts           Hono HTTP API + static assets + connector webhooks
│   ├─ do/bot.ts          BotAgent Durable Object (one per bot)
│   ├─ do/hub.ts          AccountHub Durable Object (one per account: realtime fan-out + group threads)
│   ├─ do/computer.ts     Computer Durable Object (one per account: container or virtual computer)
│   ├─ engine/            RunEngine: workflows.ts (CF Workflows) · temporal.ts (HTTP bridge)
│   ├─ computer/          Dockerfile for the account computer image
│   ├─ connectors/        telegram.ts · slack.ts · delivery.ts
│   └─ db/schema.sql      D1 schema
├─ apps/temporal        Temporal worker + HTTP bridge (Node), Dockerfile for CF Containers
├─ apps/web             React 19 + Vite + Tailwind 4: landing page + app UI
└─ apps/cli             `shipwith` CLI (Ink / React for terminals), published on npm as `shipwith`
```

## 2. Domain model

| Entity      | Key fields                                                                                  | Home                |
| ----------- | ------------------------------------------------------------------------------------------- | ------------------- |
| Account     | id, email, password_hash, created_at                                                         | D1 `accounts`       |
| Session/API token | token_hash, account_id, kind (`web`/`cli`), expires_at                                 | D1 `tokens`         |
| Bot         | id, account_id, name, handle, role/instructions, model, emoji/color, section, pinned, hidden | D1 `bots` (index) + BotAgent (config copy) |
| Group       | id, account_id, name, bot_ids (2–6)                                                          | D1 `groups`         |
| Message     | id, bot_id, thread (`dm` or group id), role, author, content, surface, created_at            | BotAgent SQLite     |
| Thread ID   | id (`thr_` + 10 chars), account_id, bot_id, thread, created_at, cleared_at. Shown under Share and on a failed run's receipt; people quote it when they report a problem. A cleared chat gets a new one. It's a lookup key, not a credential: `node scripts/thread.mjs thr_…` resolves it, and every finished run logs a `run ended` line with it | D1 `threads` + BotAgent kv |
| Wake event  | id, kind, priority, dedupe_key, payload, received_at, status                                 | BotAgent SQLite `inbox` |
| Run         | id, bot_id, engine, status, thread_id, wake_ids, steps, usage, cost, started/ended            | BotAgent SQLite `runs` |
| Approval    | id, run_id, tool, args, review verdict + reason, status, expires_at, unattended              | BotAgent SQLite     |
| Memory      | id, scope (`core`/`long`/`shared`), content, tags, created_at                                | BotAgent SQLite (core/long) · D1 `shared_memory` |
| Skill       | id, account_id, name, description, body, created_by_bot                                      | D1 `skills`         |
| Routine     | id, bot_id, name, cron, tz, prompt, enabled, next_run_at                                     | BotAgent SQLite (alarm-driven) + D1 mirror for listing |
| Connector   | account_id, kind (`telegram`/`slack`), config (token, secret), external ids                  | D1 `connectors`, `links` |

## 3. Request flow (one turn)

```
surface ──HTTP POST /api/bots/:id/messages──► Worker (auth) ──RPC──► BotAgent.wake(event)
                                                                         │ router: dedupe, priority, coalesce
                                                                         │ if a run is active → buffer in inbox (folded into next step)
                                                                         ▼
                                                     RunEngine.start(runId)  (Workflows | Temporal)
                                                                         │
   durable loop (shared: core/harness/plan.ts)  ◄─────────────────────────┘
     step "gate"      → BotAgent.step("gate")      cost ladder: cheap model decides if a full turn is needed (background wakes only)
     step "context"   → BotAgent.step("context")   cache-stable prompt + compaction
     loop ≤ maxSteps:
       step "model:n" → BotAgent.step("model")     OpenRouter call; persist assistant msg
       for each tool call:
         step "review" → Auto Review → allow | ask | deny
         if ask: create approval → waitForEvent("approval:<id>", timeout 10m unattended / 24h attended)
         step "tool"   → BotAgent.step("tool")      execute; persist tool result
       fold newly buffered inbox events into context
     step "finish"   → BotAgent.step("finish")     usage, memory reflection, inbox ack
                                                                         │
BotAgent ──broadcast──► AccountHub (WebSocket fan-out to web + CLI) ; send_to_user ──► Delivery (Telegram/Slack/web push)
```

**Shared durable plan.** The orchestration loop is written once, in `core/harness/plan.ts`,
as `runPlan(io: PlanIO)`. `PlanIO` has `step(name, input)`, `waitForApproval(id, timeoutMs)`
and `now()`. Each engine binds `PlanIO` to its own primitives:

- **Workflows**: `step.do(name, retryCfg, () => botStub.step(...))` and
  `step.waitForEvent(...)`.
- **Temporal**: `proxyActivities().step(...)`, which calls the app server's internal step
  endpoint, and `condition()` on an `approval` signal.

All side effects run inside `BotAgent.step()`, which is idempotent by `(runId, stepName)`.
Results are memoised in the `run_steps` table, so a replay or retry never repeats a model
or tool call.

## 4. Router & wake policy

| Wake kind        | Priority | Gate (cost ladder)                                         |
| ---------------- | -------- | ---------------------------------------------------------- |
| `user_message`   | 100      | none, always runs                                          |
| `approval`       | 90       | none (resumes a run)                                       |
| `bot_message`    | 70       | none                                                       |
| `webhook`        | 50       | cheap model: "does this event need action?"                |
| `routine`        | 40       | none if the routine has a prompt; otherwise cheap model    |
| `heartbeat`      | 10       | cheap model; **off by default** (the lecture's cost warning) |

- **Dedupe**: `dedupe_key` (for example a Telegram `update_id`, a Slack `event_id`, or
  `routine:<id>:<fireTime>`) is unique in the `inbox` table.
- **Coalescing**: one active run per bot. Events that arrive mid-run are buffered and
  injected as a `<new_events>` user message before the next model step. They are not
  started as separate runs.
- **Quiet hours** (per-account setting) hold back proactive `send_to_user` pushes, except
  for `urgent` ones.

## 5. Harness

**Tools.** Core tools are always loaded. Deferred tools are found and loaded on demand
with `tool_search`, so the prompt prefix stays small and stable.

| Tool                                    | Loaded   | Sensitive (Auto Review) |
| --------------------------------------- | -------- | ----------------------- |
| `send_to_user(text, urgency)`           | core     | no                      |
| `shell(command, cwd?)`                  | core     | yes                     |
| `read_file`, `write_file`, `list_files` | core     | write: yes              |
| `web_fetch(url)`                        | core     | no                      |
| `memory_search`, `memory_write`         | core     | no (writes are shown in the UI) |
| `tool_search(query)`                    | core     | no                      |
| `spawn_subagent(task, tools?)`          | deferred | no (inherits review)    |
| `send_to_bot(bot, text)`                | deferred | no                      |
| `create_routine`, `list_routines`, `delete_routine` | deferred | create: yes |
| `save_skill`, `load_skill`              | deferred | no                      |
| `browser(url, actions)`                 | deferred | yes                     |
| `http_request(method, url, body)`       | deferred | yes (non-GET)           |

**`send_to_user` is the only channel to the human during background work.** For
`user_message` wakes the final assistant text is also delivered as the reply, so the
model never has to call a tool just to answer. For background wakes, final text that
was not sent through `send_to_user` stays in the bot's log and is not delivered.

**Sub-agents** run the same loop inside one step. They start with a fresh context (task
plus core memory only) and a capped step budget, and only their final summary returns
to the parent.

**Permission modes** (the bot's `permission`, set from the composer):

- **Manual** asks before every tool call, except replying to you (`send_to_user`,
  `show_widget`) and `tool_search`.
- **Auto** (the default) runs Auto Review, below. **Plan** reviews the same way and also
  tells the agent to propose a plan first.
- **Bypass** never asks.

In every mode, a catastrophic command (`rm -rf /`, piping a download into a shell, reading
`~/.ssh` keys) never runs.

**Auto Review** (`core/review.ts`) follows the design Anthropic describes for Claude
Code's auto mode. Its rules and prompt are our own. The checks run in this order:

1. **Tier 1:** tools that change nothing run.
2. **Tier 2:** writing files inside `/workspace` runs; that is the agent's own work area.
3. **Tier 3, rules:** known-harmful actions ask the user without a model call:
   - deletes (`rm`, `git clean`, `git branch -D`, `git reset --hard`);
   - force pushes and pushes to a main branch;
   - destructive SQL;
   - deploys and publishes;
   - reading or hunting for credentials;
   - sending data out (`curl -d`, `scp`, gists, new remotes);
   - persistence and weakened checks (`crontab`, `authorized_keys`, `--no-verify`, `sudo`);
   - killing processes;
   - obfuscated commands.

   Email and database migrations always ask. Safe reads and installing declared
   dependencies run.
4. **Tier 3, classifier:** `REVIEW_MODEL`, in two stages:
   - a one-word yes/no that leans towards blocking (effort `low`);
   - only when it says yes, a reasoning pass that returns `{"block", "reason"}` to clear
     false alarms.

   A block asks the user; anything unclear asks too (fails closed). The classifier sees
   only the user's messages (or what woke the agent), this run's earlier tool calls and
   the action. It never sees tool output or the agent's prose, so injected text and the
   agent's own arguments can't sway it. A command chain is one action.
5. **Approvals:** an approval for unattended work expires after 10 minutes. It is labelled
   *Manual mode* or *Auto Review*, by who asked.

Claude 4.7 and later accept only the default sampling settings, so neither LLM client
sends `temperature` to them. The effort hint is sent to Claude 4.6 and later.

## 6. Context engineering

The prompt is assembled in a fixed, cache-friendly order:

```
[system]  identity + shipwith operating rules + bot role       ← stable, cache breakpoint 1
          core memory (≤ 2k tokens)
          skill index (name: description)                    ← changes rarely
[tools]   core tools + already-loaded deferred tools (sorted, append-only per run)
[history] compaction summary (if any) + verbatim tail        ← cache breakpoint 2 (last stable msg)
[user]    <wake> kind, surface, local time, new events </wake> + message   ← volatile, always last
```

- For Anthropic models on OpenRouter, `cache_control: {type:"ephemeral"}` is set on
  breakpoint parts. Other providers cache prefixes automatically.
- **Compaction**: when the estimated tokens exceed `COMPACT_AT` (default 60% of the
  model's context, configurable), the oldest turns, up to a safe boundary that never
  splits a tool call from its result, are summarised by the fast model into a
  `<summary>` message. The last N turns are kept word for word.
- **Memory reflection**: at `finish`, if the turn contained durable facts, the bot calls
  `memory_write` itself (prompted by an operating rule). Every memory write appears in
  the UI as a visible event.

## 7. Always-on computer

`Computer` interface: `exec(cmd, {cwd, timeoutMs})`, `readFile`, `writeFile`,
`listFiles` and `status`. It is implemented by the **`Computer` Durable Object**
(`apps/server/src/do/computer.ts`), with one instance per account
(`idFromName(accountId)`), shared by every bot on the account.

- **Container mode** (production): a Cloudflare Container is attached to the DO
  (`containers` in `wrangler.jsonc`, image `apps/server/computer/Dockerfile`). Commands
  run through the native `ctx.container.exec()` API.
  - **Sleep:** after `COMPUTER_SLEEP_AFTER_MINUTES` of inactivity, an alarm calls
    `snapshotContainer()` and then `destroy()`.
  - **Wake:** the next tool call runs `start({containerSnapshot})`, so the machine
    resumes where it left off and costs about nothing while idle.
  - **Backstop:** a platform `setInactivityTimeout` stops the container if the alarm
    never fires.
  - **R2 backup of `/workspace`:** the container's disk is ephemeral. Cloudflare can
    restart an instance at any time (host restarts, out of memory, the backstop) without
    waking the DO, and a snapshot only exists after a clean sleep, so it can be days old.
    - **Where:** gzipped tars at `computers/<do-id>/workspace-<ms>.tar.gz`, newest three
      kept.
    - **How:** `tar -czf -` streams out of the container into an R2 multipart upload in
      16 MiB parts, so the DO holds one part at a time. The cap is 6 GB, and a backup
      over it fails visibly.
    - **What's left out:** folders a command can rebuild (`node_modules`, `.venv`,
      `__pycache__`, `.cache`, `.next`, `.turbo`, `.pnpm-store`).
    - **When:** when the computer sleeps, and while it's awake, 2 minutes after the last
      command that may have changed files, or at most 10 minutes after the first unsaved
      change. Reads (`cat`, `ls`) don't count as changes.
  - **Generations (rollback check):** each backup attempt stamps its own number into
    `/workspace/.shipwith/generation` before archiving. The DO records the number once the
    upload has landed.
    - On **every** start (from a snapshot or a fresh disk), a missing number or one behind
      the last backup means the disk is stale, so `/workspace` is restored from R2
      (`restoreReason` in `packages/core/src/workspace.ts`).
    - The restore extracts beside `/workspace` and swaps it in, so a failed restore leaves
      the old disk as it was.
    - A disk ahead of the last backup (a backup that failed after stamping) is newer than
      R2, so it's kept.
    - Concurrent tool calls share one wake, so nothing runs before the restore finishes.
    - The snapshot still carries everything outside `/workspace` (installed packages and
      so on). R2 only guarantees `/workspace`.
    - If the backup and the snapshot both fail, the computer stays awake rather than lose
      the changes.
  - **Notices:** restores, unexpected restarts (awake, and we never put it to sleep) and
    failing backups become notices. Each agent sees them once, as a `<computer_notice>`
    at the top of its next `shell`, `read_file`, `write_file` or `list_files` result,
    including when the call failed. The system prompt tells agents that only `/workspace`
    persists, to keep each project in `/workspace/<project>` as a git repo and commit as
    they go, and never to say files are safe without checking. Each start sets git's
    identity and `safe.directory` (restored repos are owned by uid 1001).
- **Virtual mode** (no container configured, e.g. `wrangler dev --env dev`): files live
  in the DO's SQLite, and `exec` supports a safe built-in set (`ls`, `cat`, `echo`,
  `pwd`, `mkdir`, `rm`, `wc`, `date`, `touch`, `head`, `tail`). Anything else fails
  with a clear message that a full shell needs the container computer.

> Implementation note: the design first assumed the `@cloudflare/sandbox` SDK. Its 1.0
> release turned out to be a file layer over the native Containers API that needs a
> shim binary in the image, so shipwith uses the native Containers API directly. That
> gives exec plus snapshot-based sleep and wake without any extra moving parts.

## 8. Surfaces & protocol

All surfaces speak `core/protocol.ts`:

- **REST** `/api/*` with `Authorization: Bearer <token>`.
- **WebSocket** `/api/realtime` connects to AccountHub, which pushes events:
  `message`, `run.status`, `run.step`, `approval.requested`, `approval.resolved`,
  `bot.updated`, `memory.written`, `unread`.

| Endpoint | Purpose |
| --- | --- |
| `POST /api/auth/signup`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/me` | auth |
| `POST /api/auth/cli/start` → `{code, url}`; `POST /api/auth/cli/poll` | device-style CLI login (approve in the web app) |
| `GET/POST /api/bots`, `GET/PATCH/DELETE /api/bots/:id` | bots |
| `GET /api/bots/:id/messages?before=`, `POST /api/bots/:id/messages` | chat |
| `GET /api/bots/:id/runs`, `POST /api/bots/:id/runs/:runId/cancel` | runs |
| `GET /api/approvals`, `POST /api/approvals/:botId/:id` `{decision}` | approvals |
| `GET/POST/DELETE /api/bots/:id/routines` | routines |
| `GET/POST/DELETE /api/bots/:id/memory` | memory (visible + editable) |
| `GET/POST/DELETE /api/skills` | skills |
| `GET/POST /api/groups`, `POST /api/groups/:id/messages` | groups |
| `GET /api/computer`, `GET /api/computer/files?path=` | computer view |
| `GET/PUT /api/connectors/:kind` | connector config |
| `POST /hooks/telegram/:accountId/:secret` | Telegram webhook |
| `POST /hooks/slack/:accountId` | Slack Events API (HMAC-verified) |
| `POST /hooks/wake/:botId/:secret` | generic external event → `webhook` wake |
| `POST /internal/step` | Temporal activity → BotAgent step (shared-secret auth) |

**Telegram.** The user pastes a BotFather token. The server calls `setWebhook` with a
random secret, and Telegram also sends that secret in the
`X-Telegram-Bot-Api-Secret-Token` header. A `/start <link-code>` message links a chat to
the account. `/bots` lists bots, `/use <name>` picks the active bot, and any other text
goes to the active bot as a `user_message` with `surface=telegram`. Replies are sent with
`sendMessage`. Approvals are sent as inline keyboard buttons, and button presses come
back as `callback_query`.

**Slack.** The user pastes the bot token and signing secret. The server verifies
`X-Slack-Signature` (v0 HMAC-SHA256, 5-minute timestamp window) and answers
`url_verification`. It handles `app_mention` and `message.im` events, plus interactive
approval buttons. Replies go to the same thread with `chat.postMessage`. A channel can
be bound to a bot by mentioning `@shipwith use <bot>`.

**Delivery** (`connectors/delivery.ts`). A reply goes back to the surface the wake came
from. A proactive `send_to_user` goes to the web app (always) and to every linked
connector the user enabled for proactive messages.

## 9. Durable engines

- **Cloudflare Workflows** (`RUN_ENGINE=workflows`): `AgentRunWorkflow extends
  WorkflowEntrypoint`, one instance per run with id `run_<ulid>`. Approvals arrive as
  `instance.sendEvent({type:"approval:<id>"})`.
- **Temporal** (`RUN_ENGINE=temporal`): `apps/temporal` runs a Temporal worker on task
  queue `drake-runs` plus a tiny HTTP bridge (`POST /runs`, `POST /runs/:id/signal`)
  that the Worker calls through `TEMPORAL_BRIDGE_URL`, which can be a Cloudflare
  Container binding or any URL. Activities call `POST /internal/step` on the app server.
  The Temporal server is Temporal Cloud or a self-hosted `temporal server` container.

Both engines run the same `runPlan`, so their behaviour is identical.

## 10. Security

- Passwords are hashed with PBKDF2-SHA256 (100k iterations, WebCrypto). Only the
  SHA-256 hash of each token is stored.
- Every BotAgent RPC checks that the bot belongs to the caller's account. The Worker
  resolves this from D1 before it builds the stub.
- Connector secrets are stored in D1 and encrypted with AES-GCM using `ENCRYPTION_KEY`.
- Internal step endpoint: `X-Shipwith-Internal: <INTERNAL_SECRET>` (the old `X-Drake-Internal` is still accepted), compared in constant
  time.
- Auto Review plus approvals guard sensitive tools. Bots in one account share a computer
  on purpose; the account is the isolation boundary.

## 11. Configuration (`wrangler.jsonc` vars / secrets)

| Name | Default |
| --- | --- |
| `OPENROUTER_API_KEY` (secret) | – |
| `OPENROUTER_BASE_URL` | `https://openrouter.ai/api/v1` |
| `DEFAULT_MODEL` | `anthropic/claude-sonnet-4.5` |
| `FAST_MODEL` (router gate, compaction) | `anthropic/claude-haiku-4.5` |
| `REVIEW_MODEL` | `anthropic/claude-haiku-4.5` |
| `RUN_ENGINE` | `workflows` |
| `COMPUTER_SLEEP_AFTER_MINUTES` | `15` (the container is used automatically when configured, virtual otherwise) |
| `TEMPORAL_BRIDGE_URL`, `INTERNAL_SECRET`, `ENCRYPTION_KEY` (secrets) | – |
| `PUBLIC_URL` | used for webhooks |

## 12. Testing strategy

- `@shipwith/core` unit tests (vitest) cover cron, router, context assembly and
  compaction, review rules, and the plan loop driven by a scripted fake model.
- Server end-to-end: `wrangler dev` (local Workers runtime with DOs, Workflows and D1)
  pointed at a local fake OpenRouter (`scripts/fake-openrouter.mjs`, a test fixture
  that returns scripted tool calls). An e2e script runs these flows: signup → bot →
  message → reply, tool approval, routine firing, and Telegram/Slack webhooks with
  signed payloads.
- Web UI: Playwright screenshots of the landing page and app.
- CLI: non-interactive commands against the dev server, plus an Ink render test.
