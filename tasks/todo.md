# Explicit states, speed and UX (2026-12-23)

From three read-only audits (server states, web states and UX, performance). Items marked (v) were
re-checked in the source by hand; the rest come from an audit and get a failing test before the fix.
House style: a pure transition table plus one guarded writer, as in `packages/core/src/runtime/auth.ts`
(`advanceFlow`) and `pipeline/decide.ts`. One PR per phase.

## Phase 1: runs and the computer (server)
- [x] `packages/core/src/run-state.ts`: queued, running, waiting_approval, then a terminal state that nothing
      leaves. Status moves only through `moveRun`; usage, steps and loaded tools through `amendRun`.
- [x] Every step checks for a stopped run before and after it waits, `startChat` included. Deciding the last
      approval moves the run back to running at once, so the watchdog can see it.
- [x] Computer: asleep, waking, awake, stopping. Whatever runs on it holds it (2 h at most); it rechecks just
      before `destroy()`; work that arrives while it stops waits, then wakes it.
- [x] Board task to run link: `run_id` only for a run the task started; `cancelTask` retracts a waiting event.
- [x] Coding v1: stages written only from the stage that was read; jobs marked sent before they go out.
- [x] Routines: a firing changes only run times, never re-inserts. Migration cards: redo a dry run cut short.
- [x] `apps/server/test/states.test.ts` covers each race.

## Phase 2: session, socket and sending (web)
- [x] `lib/session.ts`: one account per page load. Sign-out, an expired session or another tab's sign-in reloads
      the page and clears what the browser kept of the account. A late 401 for an older token is ignored.
- [x] CLI approval page: the request shown, and what Approve acts on, is always for the code in the box.
- [x] `lib/socket.ts`: idle, ticketing, opening, syncing, live, waiting. Reloads after open, holding events until
      that's in; a missed pong reconnects; so does coming back online or to the tab.
- [x] `lib/unsent.ts`: outbox (sending, failed with Retry, same clientId) and a draft per conversation, both kept
      over a reload. The server answers a repeated clientId with the first message, stored once.
- [x] Approvals: pending, deciding, failed, then what the server says (approved, denied, expired), on every surface.
- [x] Composer: empty, uploading, upload_failed, ready. Send now interrupts only once the message is in.
- [x] Onboarding: this Mac, its CLIs, then a model; finished by a working connection or Skip, per account.

## Phase 3: speed
JavaScript to open the app: 588 KB to 459 KB gzip (landing page 329 to 277). Precached: 5.6 MB to 2.0 MB.
- [x] API-provider replies stream into the chat (`Harness.reply`), direct chats only. Opening a stream is retried like
      `chat`; one that breaks off, or a server that can't stream, falls back to `chat`. A `DraftReply` leaf redraws alone.
- [x] `loadOlder`: one page at a time, each message once, stops at the first message.
- [x] Model providers are refetched only on `runners.updated`. `/me` and `/providers` read connections once.
- [x] Parallel boot. Indexes: `0017_indexes.sql` (additive), and `runs` in each agent's own database.
- [x] Settings, projects, traces, queue and the other pages load when opened (`lib/lazy.tsx`), with Try again if
      that fails. Icons ship without two unused weights. Only the app shell is precached.

## Phase 4: UX states
- [x] `useLoad` / `useAction` (`lib/async.ts`): loading, error with Retry, ready; no silent failures or double submits.
- [x] Consistency pass over every screen (light, dark, phone): one page title, pill buttons, the agent's own face
      everywhere, springs from `lib/motion.ts`, reduced motion, group chat scrolling, labelled sign-in fields.
- [x] Offline banner, panel keyed by agent, unread only when visible, confirm before revoke and delete.
- [x] agentsUI in the classic style: Decision Card (`ask_user`), Fallback Chain, Memory Panel, Change Summary,
      Comments Panel, and the Files screens. When each shows: `docs/DESIGN.md` §4. Library issues:
      `docs/agents-ui-feedback.md`.
- [x] Files page: a folder per project; upload, find, rename, move, delete, use in a chat.

## Phase 5: names
- [x] Repo links to `HUSAM-07/shipwith-superintelligence`, including the one npm checks when publishing.
- [ ] First npm publish, then the trusted publisher with the new repo name: `docs/coding-agents.md` (user).
- [x] Cloudflare resource names: Worker, Workflow, database and bucket are `shipwith` (`docs/plans/cloudflare-rename.md`).
- [x] Delete the old `drake-files` bucket and the empty `drake-agent-run` Workflow, on the user's yes.
- [x] Scan of the whole git history for known key formats: only test placeholders.
- [ ] `drake` folder: move what only exists there, then delete on the user's explicit yes.

## Verification, every phase
`scripts/ci-local.sh` jobs without `.dev.vars`, then the whole flow in the browser: landing, sign-up, connect,
chat, approval, routine, inbox, coding task, settings, sign-out; dark and light, desktop and 375 px.

---

# agentsUI components and the Cloudflare orange accent (2026-11-29)

Branch `claude/components-orange`. Goal: use components from components.ihusam.tech (agentsUI; the
same library is served as AffectUI's "-clean" style) where each one makes a specific job easier,
and bring the brand back to Cloudflare orange.

## Done in this branch
- [x] Accent → Cloudflare orange `#ff5e1f` (measured on cloudflare.com: 121 uses). The flare becomes Cloudflare's amber
      `#f99c00`. Warnings move to a darker amber `#c26a00` (4:1 on white). Before, warnings were orange, so a
      running agent and "needs attention" would have looked the same.
- [x] Logo pennant, favicon, PNG icons, Mac app icon and DMG background, OG card (`scripts/brand-assets.mjs`,
      `scripts/og/og.html`), the server's preview pages, BrandPage copy and DESIGN.md.
- [x] tree-view-clean in the Files tab (`files/FileTree.tsx`). One tab stop with arrow keys and type-ahead,
      level guides so you can see where a deep file sits, and folders that open smoothly. The old BoardUI tree
      and `react-aria-components` are removed, so there's one less dependency.
- [x] hover-card-clean as the sidebar's bot peek (`Sidebar.tsx`, `BotPeek`). Resting on a bot shows its state,
      its last message in full (the row cuts it to one line), what's waiting and its model, without leaving the
      chat you're in. It replaces the name-only tooltip of the collapsed sidebar.
- [x] `--aui-*` tokens mapped onto ours in `index.css`, so these components follow the theme.
      check-design allows `components/ui/*-clean.tsx` raw colours, since they're only fallbacks.

## Next: no server work needed
- [x] **Approval Card** (`r/approval-card.json`) replaces `ApprovalCard` in `Chat.tsx:199`. Arguments show as
      key/value rows instead of raw JSON, ⌘↵ approves and Esc denies, there's a live expiry countdown, and the
      card folds once decided. Turn off "allow always" (there's no per-bot allowlist).
- [x] **Agent Recap** (`r/agent-recap.json`) on `/app`, which today redirects to the first bot. After a night
      away, the first screen shows what needs you, what failed and what's done across all agents, with approvals
      decided on the card. The data is all in `/api/notifications`.
- Review (both): the card counts down to the server's expiry without pausing; a timeout sends nothing (the
  server expires it). The recap shows only when there's a pending approval or an unread failure or result,
  so a quiet morning still opens the first chat; Undo is hidden (done cards get View, failures get Open).
  Verified in dark and light against wrangler dev with mocked approvals and notices: Allow from the recap,
  Review/Open navigate and mark read, Esc rejects in chat.

## Later: needs server data
- [ ] **Review Center** on the Inbox: one queue of approvals sorted by risk, decided one at a time with single
      keys. Needs `Approval.risk`.
- [ ] **Away Summary** at the start of a thread's unread messages. Needs `BotSummary.lastReadAt`.
- [ ] **Memory Panel** in the bot's Memory tab, to correct a memory in place. Needs a memory PATCH and
      `MemoryItem.source`.
- [ ] **Agent Schedules**: a cross-agent routines page. Needs a `GET /api/routines` aggregate and run history.
- [ ] **Autonomy Dial** for the bot's permission setting. Needs `BotConfig.alwaysAsk`.

Not using: running-now, agent-inbox/lanes, mission-*, cost-waterfall, context-window, agent-ledger/checkpoints,
decision-inbox, approval-gates, agent-plan/trail, toaster. They duplicate Queue, NotificationCenter,
TraceWaterfall or ContextMap, or need undo/rewind or plan tools that the server doesn't have.

## Review
- Typecheck, the web tests (106) and the web build with its design check pass.
- Checked in the browser against `wrangler dev`:
  - dark mode: the peek opens on hover, and the tree lists, expands and loads folders (with a sample listing,
    since local containers don't run);
  - light mode: the landing page's dawn is orange with an amber sun.

# Email updates via Cloudflare Email Sending (2026-11-25)

Changelog: Email Sending from Workers is now on the Free plan (verified recipients only); Workers Paid
(we have it: Containers) can send to anyone. API: `send_email` binding, `env.EMAIL.send({ to, from, subject, html, text, headers })`.

Hook: every agent notice already goes through `notify()` (apps/server/src/notifications.ts) into the bell.
Email rides on that, opt-in, per category, so no producer changes.

- [x] Binding `send_email: [{ name: "EMAIL" }]` (prod + dev), var `EMAIL_FROM` = `updates@shipwith.si` (display name "shipwith"); the prod binding may only send as that address; `EMAIL?` optional in Env so tests/dev without it no-op
- [x] Settings (`accounts.settings` JSON): `email: { instant: NotificationCategory[]; digestHour: number | null }`, all off by default
- [x] `src/email.ts`: render + send one notice (subject = title, body, "Open in shipwith" link), and a daily digest
- [x] Instant: after `notify()` inserts, email if the category is opted in; quiet hours hold everything but "Needs you"; never throws
- [x] Digest: maintenance cron (every 15 min) sends once a day at the chosen local hour: unread notices since the last digest, grouped by category; skipped when empty. Migration 0015 adds `accounts.email_digest_at`
- [x] Unsubscribe: HMAC-signed one-click link + `List-Unsubscribe` / `List-Unsubscribe-Post` headers → `/api/email/unsubscribe` turns email off
- [x] "Send a test email" button: POST `/api/email/test`
- [x] Settings → Notifications: new "Email" group (3 category toggles, daily digest + hour, test button)
- [x] Typecheck server + web; e2e (scripts/e2e.mjs) still passes; local `wrangler dev` send check

You do (dashboard): Compute > Email Service > Email Sending > Onboard Domain → shipwith.si (adds DNS on `cf-bounce`).
Caveat: Sign in with Apple "Hide my email" relay addresses drop mail unless shipwith.si is registered in Apple's
Private Email Relay settings.

### Review

**Verified.** Server: 119 tests in workerd, 10 of them new (`test/email.test.ts`): category opt-in, one
email per notice even on a retry, HTML escaping, quiet hours, digest at the chosen hour (once a day, only
what's new, skipped when empty), forged unsubscribe links refused, GET changes nothing, POST turns email off,
test email through the simulated binding. Web: typecheck, design check, 93 tests. In the browser against
`wrangler dev`: toggles save, test email reaches the binding (logged by wrangler), unsubscribe page works.

Found while testing: a notice arriving between a digest's claim and its query could appear in two
digests. The digest window is now `(last digest, now]`.

**Before deploy:** onboard shipwith.si for Email Sending, apply migration 0015 (`pnpm --filter @shipwith/server db:migrate`), deploy.

---

# Next phase: work items

Specs: `docs/plans/next-phase/`. Each phase keeps its checklist and review notes here.

## P1 · Runtime layer (01-runtimes.md §9)

- [x] `packages/core/src/runtime/`: types, one registry over api + agent drivers, capabilities with
      fallbacks, option descriptors, failure reasons + `redact`. Old modules re-export.
- [x] `openai-compatible` flavors: google, groq, deepseek, mistral, together, fireworks, cerebras,
      ollama, lmstudio (plus openai, xai, litellm, custom). Vendor differences are `quirks`.
- [x] `LLM.stream` for openai-compatible and anthropic; the shipwith driver streams.
- [x] The shipwith driver and spec quick edit run on any api connection (`resolveCodingLLM`).
- [x] Migration `0012`, `scripts/backfill-connections.mjs` and a lazy per-account migration,
      `apps/server/src/connections/*` and the §3.3 routes; `/api/providers*` and `/api/keys/*` are adapters.
- [x] Runner protocol v4: open agent ids, `status` / `probe { ids }`, side-effect-free probes, job failures.
- [x] Catalog: bundled JSON, R2 copy, merge, `GET /api/catalog`, `scripts/push-catalog.mjs`.
- [x] Roles: table, `resolveRole`, failover policy and cooldowns, deterministic handoff builder.
- [x] Sign-in flows (server): credentials, OpenRouter PKCE, terminal on the runner.
- [x] Tests: driver contract suite, replay reader + 11 converted fixtures, runtime unit tests, server
      `connections.test.ts`, e2e connections checks.
- [ ] Replace the converted fixtures with recordings from the real CLIs (`scripts/record/*`, a developer login).
- [ ] Before deploy: apply 0012, run the backfill dry run then `--apply`, deploy the server before a protocol 4 CLI.

### Review

**Verified.** Root typecheck and tests green: core 18 files (3 skipped by design: the harness can't
resume), server 57 tests in workerd (11 for connections: validation, AAD binding, scoping, delete
blocked by roles, default roles, credentials and PKCE flows, backfill once, the `/api/keys` adapters),
and e2e `providers` (plus the new connections checks), `subscription` (Claude plan on a protocol v4
runner) and `coding` against `wrangler dev` with 0012 applied.

**Decisions.** Old `connectors` rows migrate lazily on first read under derived ids, the same ids the
backfill script uses, so either can run first and a deleted connection doesn't come back. OpenRouter
jobs leave `llm.driver` unset so v3 runners still run them; other connections need protocol 4. Agent
connections come from runner reports, since runners live in the hub DO, not D1.

**Behaviour changes.** The shipwith agent streams (the e2e fixture answers SSE now). With no OpenRouter
key it and quick edits use another api connection instead of failing. Failed Claude Code turns carry
the redacted reason in `error` and `failure`, not in `result`. OpenAI reasoning models get
`max_completion_tokens` and no `temperature`.

**Left for later.** The runner-side PTY for terminal sign-in (the Mac app opens it locally), the web UI
(P2), ACP/OpenCode/Cursor (P7).

## P7 · More agent drivers (01-runtimes.md §1.1, §9)

- [x] `adapters/drivers/acp.ts`: one Agent Client Protocol session (initialize → session/new or
      session/load → session/prompt, session/update, session/request_permission, session/cancel) and
      flavors as data: `acp:gemini` (`gemini --experimental-acp`), `acp:grok` (`grok agent stdio`),
      `acp:goose` (`goose acp`), `acp:qwen` (`qwen --acp`).
- [x] `adapters/drivers/opencode.ts`: `opencode acp` through the same session, with OpenCode's own
      `plan`/`build` modes (session/set_mode) and session/set_model.
- [x] `adapters/drivers/cursor.ts`: `cursor-agent --print --output-format stream-json`, `--mode plan`,
      `--force`, `--resume`; probe `cursor-agent --version` + `cursor-agent status`.
- [x] Registered in `defaultDrivers()` (the runner probes and reports them), `RuntimeRegistry.get`
      resolves `acp:<flavor>`, drivers carry their own `vendor` and `login`, catalog entries for all six,
      a Grok compat rule (`<1.0.13`: `grok update`), runner-reported agents get connections by registry label.
- [x] Tests: contract suite over all nine agent drivers, with a `PENDING` table that names each
      required fixture not recorded yet and why; `acp.test.ts`, `cursor.test.ts`; recorder
      `test/replay/record.ts` (`RECORD=acp:grok,… vitest run test/replay/record.test.ts`).
- [ ] Record the pending scenarios (see `PENDING` in `drivers.contract.test.ts`), then delete each entry.
- [x] (wave-2 gaps) Pick these agents in the coding UI: Ship settings → Coding agent → Other (local only);
      v2's builder picker already lists their connections. Chat on them is still Claude Code / api only.

### Review

**Recorded for real (Mac, 2026-10-31).** `unauthenticated/acp-gemini` (Gemini CLI 0.23.0),
`unauthenticated/acp-grok` and `outdated/acp-grok` (grok 0.2.3), then, after the user approved
`grok update`, `simple/acp-grok` and `multi_turn/acp-grok` (grok 1.0.70), all through the real driver
and a scrubber (home, hostname, user, install ids, the developer's skills, MCP servers and tool lists,
`redact()`; ACP `_vendor/...` notifications are left out). No frames were hand-written.

**Pending live checks, and why.** Gemini signs in with a Workspace Google account that needs
`GOOGLE_CLOUD_PROJECT` (over ACP that reads "Authentication required"). Grok's `approval` and
`plan_mode`: this Mac's `~/.grok/config.toml` sets `permission_mode = "always-approve"`, so grok never
asks and wrote `plan.txt` in a plan turn; those recordings were discarded. OpenCode's free tier is used
up. Goose, Qwen Code and `cursor-agent` aren't installed. Usage limits can't be provoked on purpose.

**Findings.**
- OpenCode 1.2.1's ACP server never answers `session/prompt` when the provider fails (its log says
  "Free usage limit reached"); the turn hangs until interrupted. Worth a stall timeout in the pipeline.
- Grok's useful error text is in JSON-RPC `error.data.message` ("Internal error" alone says nothing);
  the driver now includes `data`. "426 / Upgrade Required" classifies as `validation_error`, not retryable.
- With an expired login, Grok's ACP `authenticate` starts its browser OIDC flow, so drivers never call
  it: a signed-out agent fails with `unauthenticated` and the vendor's own sign-in command.
- Cursor's docs now call the binary `agent`; Grok installs an `agent` too, so we call `cursor-agent`.
- Grok's ACP approvals follow the user's own grok permission setting, and a client can't turn them
  back on: `grok agent stdio` has no `--permission-mode`, ignores `_meta.yoloMode: false`, and
  `GROK_CONFIG` can't set `ui.permission_mode`. So the ACP driver now guards plan turns on agents
  without a native plan mode: the first edit or command that starts or finishes without a permission
  request sends `session/cancel` and fails the turn (`permission_error`, not retried) with the agent's
  own setting to change. Recorded for real: `unasked_write/acp-grok` (grok 1.0.70 wrote `plan.txt`,
  we cancelled). The write itself has already happened by then; the guard stops the rest of the turn.

**Decisions.** OpenCode runs over `opencode acp` rather than `opencode serve` (HTTP + SSE): a
ProcessHost carries stdio only and the replay envelope records stdio, and its ACP server has resume and
native plan mode. ACP probes run `--version` only and report auth `unknown`: `initialize` lists sign-in
methods, not whether one is active. Plan turns on agents without a native plan mode (Gemini, Grok)
reject edit and execute permission requests through ACP's own approval channel. The contract suite
asserts `resetAt` only when the vendor's text says when (Gemini: "Try again later.").

## P6 · Testing infrastructure (06-testing.md §9)

- [x] `apps/server`: Workers-runtime tests (`@cloudflare/vitest-plugin` 1.4.11, the renamed
      `@cloudflare/vitest-pool-workers`, on vitest 4.1.12). The dev wrangler env, D1 migrations applied in
      `test/setup.ts`, and outbound fetch through `test/fakeFetch.ts` (unrouted calls throw).
- [x] First server suites: `api` (auth, tokens, CORS, `/api/me`, `/api/providers`, `/api/keys/*`),
      `connectors` (encryption at rest, scoping, upsert, `once()`), `github-webhooks` (signature, parsing,
      installations, per-delivery dedupe), `mcp` (run tokens, JSON-RPC envelope). 46 tests.
- [x] `apps/web`: vitest projects `unit` (Node) and `browser` (Chromium via `@vitest/browser-playwright`),
      `test/fakeApi.ts`, `test/fixtures.ts`. Tests: `lib/models.ts`, sidebar sections (moved out of
      `Sidebar.tsx` into `Sidebar.logic.ts`), and `RunStatus` in the browser. 18 tests.
- [x] Replay envelope in `packages/core/test/replay/`: `envelope.ts` (types, parse/validate, serialize,
      `<workspace>`), `recorder.ts` (a `ProcessHost` tee, the core of `scripts/record/*`), and `convert.ts`
      (the adapters.test.ts Claude/Codex fakes run through the real drivers; `CONVERT_FIXTURES=1` writes them).
- [x] e2e in CI: `scripts/e2e-ci.mjs` creates throwaway keys, a fresh local D1, the fakes and
      `wrangler dev --env dev` with `--env-file` (it never touches `.dev.vars`), then runs `providers`,
      `coding`, `subscription` and `social`. About 20s locally.
- [x] CI split as in §8: `typecheck`, `core`, `server`, `web`, `web-build`, `cli` and `e2e` (needs core
      and server), sharing `.github/actions/setup`.
- [x] Root `pnpm test` runs every package suite, then e2e. `pnpm test:packages` skips e2e.
- [ ] `desktop` job (§8): P5 adds it with `apps/desktop`.
- [ ] e2e flake budget (§9.4): once e2e has been green for a week, make it a required check in branch
      protection (a repo setting, not code).

### Review

**Versions.** The Workers pool needs vitest ≥ 4.1, so `apps/server` and `apps/web` use vitest 4.1.12
while `packages/core` stays on 3.2.7 (P1 is adding tests there). Moving core to 4 later is a one-line
bump once P1 lands. Web unit and browser tests share `vite.config.ts` via `mergeConfig`.

**Principles held.** Doubles only at the network (`fetch`) and the process boundary. No sleeps:
`fakeApi.next()` resolves on the request, and server tests await responses. Each server test signs up
its own account, so tests stay independent of storage isolation.

**Finding (product, not fixed here).** An MCP run token for a bot that no longer exists (deleted
mid-run) makes `tools/list` return HTTP 500 `internal_error` (`BotAgent.config` throws "bot not
initialised"), not the JSON-RPC "This turn is over". The agent sees a server error instead of a clean
end of turn.

**Coverage gaps left for later phases.**

- P1 (runtimes):
  - A replay reader (`test/replay.ts` replayHost) and fixtures in `test/fixtures/drivers/`.
    `convert.ts` produces the first four. The other required scenarios (`interrupt`, `plan_mode`,
    `usage_limit`, `unauthenticated`, `tool_error`) need real recordings.
  - The driver contract suite.
  - `connections.test.ts` in `apps/server/test`: create/validate/encrypt, delete blocked by roles, and
    backfill from `connectors`. `api.test.ts` already pins the `/api/providers` and `/api/keys/*`
    shapes the adapters must keep.
  - API-driver tests per flavor against the fake.
  - Live tests (`LIVE=1`).
- P2 (pipeline):
  - `spec-task.test.ts`: the DO (command → events → outbox, crash via `runInDurableObject` and a fresh
    stub, leases, FIFO).
  - `decide()` and `evaluatePrWatch` table tests.
  - The new webhook event types in `github-webhooks.test.ts`. Today's tests only cover `pr.closed`,
    `pr.review` and `installation`.
  - The `pipeline-v2` e2e suite.
- P3 (connect UX):
  - Browser tests for the add-connection wizard, the shared sign-in flow (each interaction kind), the
    model picker keyboard, roles reorder and the task page tabs.
  - Picker, role and git logic in `*.logic.ts` with unit tests.
  - Render budgets, with P8.
- Untested server areas today:
  - Bot DO turns (covered only by e2e).
  - Slack, Telegram and wake hooks.
  - Google and Apple sign-in callbacks (e2e `social` covers them end to end).
  - The board/hub state machine.
  - `Computer` (needs the fake `ctx.container` from §4).
  - The preview router (P4).
  - Maintenance cron.
  - Files and upload signatures.
- e2e:
  - `supabase` stays local-only (Postgres).
  - The full e2e run without `E2E_ONLY`: images, tools, widgets, notifications. It reuses the CI
    harness but isn't wired in, because it hasn't been run headless yet.

## P4 · Previews (04-previews.md §7)

- [x] Preview origin `c-<key>-<port>.<PREVIEW_DOMAIN>` (`apps/server/src/preview/`): 60 s `pv1` ticket →
      `__Host-swp` Partitioned cookie per label, hardening headers. No KV: the cookie is a signed grant naming
      the account, and the Computer re-checks its preview key.
- [x] `Computer.fetch` proxy via `getTcpPort(port).fetch` (Host → `localhost:<port>`, WebSockets bridged so
      HMR counts as activity), `ss` discovery, `/api/computer/servers` and `/previews(/screenshot)`.
- [x] Panel (`components/preview/*`) on Computer → Preview and beside the chat; agent tools `preview_url`,
      `preview_screenshot`, `preview_console`. Tests: `apps/server/test/preview-router.test.ts`,
      `apps/web/src/lib/preview.test.ts`. Vite HMR verified through the proxy in local `wrangler dev`.
- [ ] Deploy needs O3: wildcard DNS and a certificate for `*.preview.shipwith.si`, the Worker route, then
      `PREVIEW_DOMAIN` in the top-level vars (previews stay off until it's set). Then check a real container.

## P3 · Pipeline v2 (02-pipeline.md §11)

- [x] `packages/core/src/pipeline/`: the stages, a pure `decide(state, command) → events + effects` with
      `evolve` (the projection replays from the log), `evaluatePrWatch`, the merge/approval gates and
      the page's primary action, findings parsing, merge/dedupe, dispute carry-over and diff placement,
      prompts (council, revise, build with acceptance checklist, verify/review/CI/comment fixes, rebase,
      code review, PR text, review guide) with deterministic fallbacks, council diversity (`vendorOf`).
- [x] `apps/server/src/do/spec-task.ts`: one DO per task (`TASK` binding, migration tag `v2`). Receipts,
      events, projection and outbox in one `transactionSync`; FIFO effect worker on the alarm with 60 s
      leases, 5 tries with backoff; replay-safe effects re-run, `job.dispatch` is retired and re-sent as a
      new attempt of the same turn. Timers for the 2-minute watch tick (forced read every 30 min) and the
      monitor. Snapshot + events after `seq` (≤128, else a fresh snapshot).
- [x] AccountHub forwards v2 jobs by turn (`taskDispatch`, idempotent per turn attempt; secrets added at
      send time), their events and results, deploys (`taskDeploy`), and webhooks. v1 routes on a v2 task
      become v2 commands. Runner protocol 5: job ops `prepare`, `verify`, `review`, `rebase`, `cleanup`;
      `Shipwith-Turn:` commit trailers so a re-sent turn answers with its commit; MCP on build turns.
- [x] `SourceControl`: `findPullRequest`, `compare`, `readFile`, `getChecks`, `getFailedLogTail`,
      `listRemarks`, `submitReview`, `merge`, `watchFingerprint`; CI reads use their own read-only token.
      Webhooks `check_run`, `check_suite`, `workflow_run`, `status`, `pull_request` (synchronize,
      ready_for_review, reopened), `pull_request_review_comment`, `issue_comment` poke the watch.
- [x] Autonomy per project (`projects.autonomy`): humans merge by default (O4 as proposed); auto-merge
      and auto spec approval are opt-in. Merge from the app, deploy (existing targets), monitor, settle.
- [x] Orchestration MCP tools on `/api/mcp` with task tokens (`mcpt1`): `task_read`, `report_acceptance`,
      `request_human`, `link_pull_request`, `watch_pull_request`, `unwatch_pull_request`.
- [x] API: `PUT /api/projects/:id/pipeline`, `GET /api/coding/v2/tasks/:id?after=`,
      `POST …/commands` (person commands, idempotent by `commandId`), `GET …/diff?source=`.
- [x] Web: `/app/project/:id/task/:taskId` with the header action and its reason, stage strip, timeline,
      and the Spec, Changes, Checks, Review, Preview and Activity tabs; a Pipeline v2 toggle on Ship.
- [x] Builder picker in the task header (P2's `ModelPicker` and connection hooks): `builder.set` puts the
      person's pick ahead of the `code.builder` role for the next turns (a failed pick falls back to the
      role's chain); "Use the role's" clears it. The API checks the connection is the account's.
- [x] Tests: core `pipeline-{decide,watch,findings,scm}` (100 cases), runner protocol; server
      `spec-task.test.ts` (14, workerd, crash/replay); web `task.logic.test.ts` + `TaskPage.browser.test.tsx`;
      e2e `pipeline-v2` (33 checks, spec → settled) in CI.
- [ ] Before turning it on in production: apply 0013, give the GitHub App `checks`, `actions` and
      `statuses` read plus the new webhook events (a GitHub setting), deploy the server before a protocol 5
      CLI (older runners never get v2 jobs).
- [ ] Make v2 the default for new projects (02 §2.3), then delete `CodingPipeline` two weeks after the
      last v1 task.

### Review

**Verified.** Root `pnpm typecheck` and `pnpm test` green; all five e2e suites pass. Browser check of
the task page against a real v2 task from the e2e fakes (kept running with `E2E_KEEP=1`), at 1440 px:
review, changes, checks, spec, activity and a settled task.

**Found by the e2e, fixed.** `parseRunnerMessage` dropped unknown result fields, so verify results never
reached the server and a red check read as green; it now validates and keeps `checks`. The council's
re-review didn't see findings the writer claimed fixed, so reviewers re-raised and reopened them until
the cap; claims stay in the re-review until a reviewer closes them (`verified`).

**Decisions.** Rounds, findings and checks live in the projection (one JSON row), with a `turns` table
for job lookups; the spec's separate `rounds`/`findings` tables weren't needed. Dedupe uses word overlap
rather than embeddings. GitHub refuses REQUEST_CHANGES from the app on its own PR, so reviews fall back to
COMMENT (and to everything in the body if a line can't be placed). The PR writer and guide use the
`fast` role, with deterministic fallbacks. A job-build failure (GitHub token, api key) is a transport
error, so the turn retries. The builder picker doesn't lock to a `continuationKey` (03 §6.1): v2 turns
never resume an agent session (each prompt carries the spec), so any connection can take the next turn.

**Merged with P2 and P7** (main at 50f1a7f): kept both sides of `lib/api.ts`, `test/fixtures.ts` and
`protocol.ts`; re-ran root typecheck, tests and every e2e suite, and the browser check.

**Left for later.**
- The spec editor's tracked suggestions for council edits (findings show beside the spec instead) and
  TipTap editing on the task page (a plain editor for now).
- Several builders for one spec (the picker's `multiple`: N tasks, N branches, compare PRs), and a
  picker for the spec writer; P7's agents (`acp:*`, `opencode`, `cursor`) as a project's v1 agent
  (`coding-api.ts` `DRIVERS` still lists three). As a v2 builder or reviewer they work through connections.
- Verify's preview + Browser Rendering screenshot (04), monitor screenshots, console errors and Workers
  analytics; **Revert** from a regression and **Open fix task** with the evidence.
- Writer/builder handoff carries the spec and criteria, not yet the diff stat or last turns.
- `request_human` doesn't pause a running turn; answers reach the next turn's prompt only through the spec.
- The `gh pr create` parse in the runner (02 §5.1); agents use `link_pull_request` instead.
- The role policy `wait` (sleep until a usage window resets) isn't applied to v2 turns; they fail over.

## P2 · Connect-your-models UX (03-connect-ux.md §1-§5, §6.1, §7, §9)

- [x] Settings → Models (above Marketplace): Connections master-detail (container query, stacked with
      a back link when narrow), Roles, Usage; routes `/app/settings/models`, `/:connectionId`, `/roles`,
      `/usage`, `/new`. Marketplace model tiles link into it; old `/marketplace/<provider>` links redirect.
- [x] `connect/ConnectionAuth.tsx`: the one sign-in flow (credentials, browser + callback paste,
      device code, terminal: embedded on the cloud computer, the command to run on a runner), live via
      the flow's SSE (read with fetch, since the token is a bearer header). `OpenRouterCard` and
      `ProviderKeyCard` are gone; the OpenRouter callback page completes server-owned flows.
- [x] Add-connection wizard (Source → Account → Check) with "Use it for…" toggles that write roles.
      Whether a driver is supported is the server's answer (`unknown_driver`), not a web list, so P7's
      drivers work without a web change.
- [x] Roles editor: chains of shared-picker chips (connection · model · effort), drag or arrow-key
      reorder, + Add fallback, failover/wait policy, Defaults badge.
- [x] `chat/ModelPicker/*` replaces `ModelMenu`: connection rail (★ Favorites), search mixing
      connections, disabled rows with reasons, footer status + Open settings, ⌘1-9, traits from
      `Model.options`, lock by continuation key, Shift multi-select. Favorites and hidden models in `lib/store.ts`.
- [x] `lib/connections.ts`: `useConnections`, `useRoles`, `useCatalog`, `useConnectionModels` (shared
      resources). The old app-status hook is `useAppConnections`.
- [x] First-run "Connect your intelligence" step, in-chat recovery banner, failover notice in `RunStatus`.
- [x] Tests: logic in `*.logic.ts` (connections status table, auth flow, wizard, roles, picker, failover
      notice: 66 unit tests); browser tests for the wizard, the picker's keyboard paths and the flow.
- [x] (wave-2 gaps) Bots store a `ModelSelection` (`bots.model_selection`); provider + model mirror it for old
      clients. Done: any api connection (Groq, a second account) for chat, traits in the composer.
      Was: bots still stored `provider` + `model`: the picker mapped a connection to its old provider name, so
      a bot can't name a second account of one vendor, connections without a legacy name (Groq, Codex…)
      are listed but disabled for chat, and traits aren't offered in the composer. Needs the server to
      read `bots.model_selection` (column exists since 0012).
- [x] (wave-2 gaps) PATCH takes `host` (where the driver can run), `POST …/sign-out` keeps the connection
      (forgets a key; the CLI's own logout on the cloud computer; the command to run on your machine),
      `ApiError.data` carries the 409 `in_use` roles.
- [ ] Per-connection spend (Usage shows vendor-reported windows).
- [x] (wave-2 gaps) Chat runs of a bot on an api connection fail over along the account's `chat` role
      (`failoverLLM`) and emit `run.step.failover`. SpecTask failovers already show on the task timeline.
- [ ] Failover for plan bots' Claude Code chat turns (they run on the runner, not through `failoverLLM`).
- [x] (wave-2 gaps) Per-project roles: "Models for this project" on the Ship tab when pipeline v2 is on.

### Review

**Verified.** Root `pnpm typecheck && pnpm test` green (web 13 files, plus core, server, desktop).
Browser preview against `wrangler dev` + `scripts/fake-openrouter.mjs` at 1440 and 390, light and
dark: connections list/detail, terminal sign-in (flow + SSE), roles editing (effort saved, Defaults
badge drops), the wizard end to end on a phone, the composer picker (keyboard pick saved to the bot,
search mixing connections, offline rows disabled). No console or server errors.

**Decisions.** A bot's chat history is shipwith's own, so the composer doesn't lock the picker after
the first turn; the lock is wired for P3's task views (`lockKey`). Status order follows the spec's
table, except "Off" wins over an offline host, and "No machine connected" is told apart from offline.
Hidden models and favorites are per browser.

## The Mac app, tuned
- [x] Let a closed window go after 5 minutes (the page is asked first), start in the menu bar at login.
- [x] Runner: start on the shell's last answer, check the connection on waking, no idle sleep mid-job.
- [x] `measure-desktop.yml`: open time and memory on a real Mac, next to the published version.
- [ ] Native notifications, approvals in the menu bar, a shortcut to message an agent from anywhere.
- [ ] Release it as a new `desktop-v` version, on the user's yes.
