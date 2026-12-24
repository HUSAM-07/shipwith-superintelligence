# Coding agents: spec → PR → deploy

A project's **Ship** tab takes a change from words to production:

1. The user describes it and can attach docs.
2. Their coding agent writes a spec.
3. They approve it, edit it, or ask for changes.
4. The agent implements it on a branch and opens a PR.
5. A preview deploys.
6. They review the PR and merge it on GitHub.
7. It deploys to production.

The agent is one of:
- the user's own **Claude Code** or **Codex**, with their own Claude plan, ChatGPT plan or API key;
- **shipwith's own agent** on their OpenRouter key (any model), for people with only an API key.

It runs where they choose.

## Editing the spec together

Step 3 happens in a shared document: the spec on the right, the conversation with the agent on the left.

- **You edit it directly.** It saves as you type. Every save bumps the spec's version, and a save is refused (409 `conflict`) if someone else saved since the version you opened. The editor then offers to keep yours or load theirs.
- **Select a passage and choose Ask agent** to have it rewritten. **Ask in the composer** to change the whole spec.
- **The agent suggests; you decide.** Its changes come back as tracked suggestions: the removed text struck through, the new text underlined. Accept or reject each one, or all of them.
  - A pending suggestion is never saved.
  - The spec can't be approved while one is pending.
- **Quick edit or Redraft.**
  - **Quick edit** is one model call on the account's OpenRouter key (`POST /api/coding/tasks/:id/spec/suggest`) and returns in seconds.
  - **Redraft** sends the coding agent back to the repository to rewrite the spec (the old "request changes").
- **The conversation is kept with the task** (`spec_messages` in the account hub), so it's there next time the spec is opened.

The client is `apps/web/src/components/coding/spec/`. It uses TipTap with Markdown in and out, and the suggestion marks are in `suggestions.ts`. It loads only when a spec is opened.

## How it fits together (adapters)

Everything sits behind four adapter families in `packages/core/src/adapters/`. Each family has one
interface, and adding a vendor means adding one adapter.

| Family | Interface | Adapters |
|---|---|---|
| `AgentDriver` (after T3 Code's `ProviderAdapterV2`) | `probe`, `openSession → runTurn(prompt, plan\|build)`, yielding one normalised `AgentEvent` union of upserts | `claude-code` (unmodified `claude -p --output-format stream-json`), `codex` (`codex app-server`, JSON-RPC over stdio), `shipwith` (our tool loop over the LLM interface; read-only tools in plan turns, plus write/edit/shell in build turns; the account's OpenRouter key goes with each job) |
| `ProcessHost` (where it runs) | `spawn`, `exec`, `readFileBase64` | `node` (the `shipwith runner` CLI), `container` (the user's Computer) |
| `SourceControl` | repos, short-lived tokens, PRs, comments, webhooks | `github` (a GitHub App) |
| `DeployTarget` (+ `Backend`) | `preview`, `promote` | `shipwith-cloudflare` (Workers for Platforms), `cloudflare` (the user's own account), `vercel`; `supabase` adds the app's env vars |

`runCodingJob()` (`packages/core/src/coding.ts`) is the one function both hosts run for a job:
- `spec`: a plan-mode turn;
- `build`: a build-mode turn, then commit and push;
- `artifact`: build the app for a managed deploy;
- `deploy`: deploy to the user's own Cloudflare.

The server side is `CodingPipeline` (`apps/server/src/do/coding.ts`), inside each account's
`AccountHub`, so changes to one account's tasks happen one at a time. It owns:
- the stage machine and the human gates;
- runner sockets;
- the GitHub webhooks;
- everything that needs *our* credentials (installation tokens, opening PRs, managed deploys).

Jobs are built when they're sent, with fresh tokens, so no secret is stored with a job that's waiting
for a runner.

## Where agents run, and why it's allowed

- **On the user's machine (`npx shipwith runner`).** This is T3 Code's model.
  - The runner starts the user's own installed, signed-in `claude` and `codex` in git worktrees under `~/.shipwith`, and streams normalised events up.
  - The agents' credentials never leave that machine. shipwith only sends a short-lived token for the repo being worked on.
  - Codex's app-server is permitted for local apps.
- **In the user's cloud Computer (Claude Code only).**
  - Anthropic permits the unmodified Claude Code binary in hosted sandboxes when each user signs in with their own plan or key through Anthropic's own flow, and the platform neither stores nor intermediates their credentials.
  - Our relay only passes the terminal through (the sign-in URL out, the pasted code in).
  - The binary keeps its credentials in `/root`, outside the `/workspace` backup.
- **Codex in the cloud is off.** OpenAI doesn't permit app-server authentication in hosted services. Hosted use would need its "Sign in with ChatGPT" partner programme.

### Chat on the user's Claude plan

A bot on the "Claude plan" provider (`claude-code`) answers chat messages in the user's own Claude Code, on their runner. shipwith never sees or routes the plan's credentials: the runner starts the unmodified `claude` binary, signed in by the user.

- **The job.** For each chat message the bot's run plan sends a `chat` job (runner protocol 3), then waits durably for `turn-<jobId>`, as it waits for approvals. The job carries the new messages, the bot's persona (`--append-system-prompt`) and the Claude Code session to resume. If that session can't be resumed, it also carries the conversation so far.
- **shipwith's tools over MCP.** The job carries an MCP server entry for `/api/mcp`, with a token signed for that one run (HMAC, about an hour). The runner writes it to a 0600 file passed with `--mcp-config` and deletes the file after the turn. The token is refused once the run ends or the job changes.
- **Approvals.** shipwith's tools are pre-approved in Claude Code (`--allowedTools mcp__shipwith`) because shipwith reviews them when they're called. Its read-only tools never ask. Anything else, such as a shell command or a file edit, goes to `--permission-prompt-tool mcp__shipwith__approve`, which applies the bot's permission mode:
  - Auto: Auto Review decides. A command reviews as the `shell` tool, so its rules apply (a delete or force push asks). Anything else goes to the two-stage classifier.
  - Manual: always asks.
  - Plan: refuses.
  - Bypass: allows.
  Approvals show in chat. The agent's call is held open meanwhile, for up to 15 minutes.
- **Background work.** Heartbeats, routines and webhooks run on the bot's background API provider, or the account's first connected one, never on the plan.

## Your own Cloudflare

- **Two ways to connect.**
  - An account API token: works for runners and cloud agents.
  - The runner machine's own `wrangler login`: runners only, and no Cloudflare credential reaches shipwith.
- **A PR's preview** is `wrangler versions upload --preview-alias pr-<n>`. Before the app's first production deploy there's no Worker to add a version to, so the preview becomes its own Worker, `<app>-pr-<n>`. After the merge, `wrangler deploy` ships production and deletes that preview Worker. It only ever deletes the one the task recorded.
- **A repo without a Wrangler config** is served as static assets through a generated config. An `.assetsignore` keeps `.git`, `.env*` and keys from being published, and the generated files are removed afterwards. Worktrees ignore `.shipwith-*`, so scratch files are never committed.
- **Verified for real (2026-10-25)** against a Cloudflare account using a runner's `wrangler login`, with throwaway Workers that were deleted afterwards. The preview Worker served the change and didn't serve `/.git`. Production served the merged app. The preview Worker was removed after the merge.

## Plans

- Coding agents and hosted deploys need **Pro or Max**, read from `accounts.plan`.
- The server owner's `SHARED_KEY_EMAILS` count as Max.
- Until billing sets the plan, set it with `POST /internal/plan` (header `x-shipwith-internal: $INTERNAL_SECRET`, body `{ "email", "plan" }`).

## Production setup (one time)

### 1. GitHub App

Create it at github.com/settings/apps/new (or under the organisation):

| Setting | Value |
|---|---|
| Name / homepage | shipwith / `https://app.shipwith.si` |
| Callback URL (Identifying and authorizing users) | `https://app.shipwith.si/api/github/callback` |
| Request user authorization (OAuth) during installation | **On** (required: it proves the installation belongs to the person finishing it) |
| Webhook URL | `https://app.shipwith.si/hooks/github`, with a random secret |
| Repository permissions | Contents: read & write · Pull requests: read & write · Metadata: read · (Workflows: read & write, if agents may edit `.github/workflows`) |
| Subscribe to events | Pull request · Pull request review |
| Where it can be installed | Any account |

Then:
- vars in `apps/server/wrangler.jsonc`: `GITHUB_APP_ID`, `GITHUB_APP_SLUG` (the app's URL name);
- vars: `GITHUB_APP_CLIENT_ID` (the app's Client ID; not secret);
- secrets (`npx wrangler secret put …` from `apps/server`): `GITHUB_APP_PRIVATE_KEY` (the downloaded `.pem`), `GITHUB_WEBHOOK_SECRET` and `GITHUB_APP_CLIENT_SECRET` (generate one under Client secrets).

**Why OAuth during installation.** An installation id is a small, guessable number. The callback
only links an installation to an account when GitHub's OAuth code for the person finishing the
install shows they can see it (`GET /user/installations`), and an installation already linked to
another account is never moved. Without the client secret configured, installs are refused.

### 2. Hosted deploys (Workers for Platforms): deferred

> **Decision, 2026-10-25: not bought yet. Revisit before selling the Pro and Max plans.**
>
> **Why it's off:**
> - The Cloudflare account (`22d85cc3a000928da154b1f41ead366e`) has no Workers for Platforms, so `wrangler dispatch-namespace list` returns code 10121.
> - Buying it is a $25/mo subscription in the dashboard (`dash.cloudflare.com/<account>/workers-for-platforms`).
> - We chose to ship without it for now.
>
> **What works without it:**
> - Production runs with GitHub, local runners, cloud Claude Code, your own Cloudflare and Vercel.
> - The "shipwith hosts it" deploy option shows *Not set up here* and the API refuses it (`managed_unavailable`). No code change is needed to turn it on later.
>
> **What it would give us:**
> - Preview links on `*.apps.shipwith.si` for every PR, and hosted production apps, for Pro and Max.
> - It's the main paid-plan feature in the billing plan (`docs/plans/billing-inference-infra.md`).
> - Without it, paid users still get coding agents, but they deploy to their own Cloudflare or Vercel.
>
> **Questions to settle when we come back:**
> - Buy it now, or wait until the first paying users?
> - Is $25/mo plus usage covered by the plan prices?
> - Should hosted apps live in this account or a separate one, to keep customer code apart from ours?
>
> **To turn it on:**
> 1. Buy it in the dashboard.
> 2. Do steps 1–4 below.
> 3. Deploy.
> 4. Check a preview on `<app>-pr-<n>.apps.shipwith.si`.

1. Run `npx wrangler dispatch-namespace create shipwith-apps`. Workers for Platforms is $25/mo and includes 20M requests.
2. In `apps/server/wrangler.jsonc`:
   - `"dispatch_namespaces": [{ "binding": "APPS", "namespace": "shipwith-apps" }]`
   - a route `*.apps.shipwith.si/*` on the shipwith.si zone
   - vars `WFP_NAMESPACE: "shipwith-apps"`, `APPS_DOMAIN: "apps.shipwith.si"`, `CF_ACCOUNT_ID`
3. DNS: a proxied wildcard record `*.apps` (AAAA `100::`) on shipwith.si.
4. Secret `CF_API_TOKEN`: an account token with **Workers Scripts: Edit**. It stays on the server; it's never sent to a host, where user code runs.

### 3. Computer image

`apps/server/computer/Dockerfile` installs `@anthropic-ai/claude-code`. The next `scripts/deploy.sh`
rebuilds the image (with Podman). Things to know:

- **Bump `IMAGE_REV` in `src/do/computer.ts` whenever the Dockerfile changes.** A container snapshot restores the whole disk of the image it was taken on, so without the bump an account's Computer keeps waking on the old image. With it, the next wake starts clean and restores `/workspace` from R2.
- **Cloudflare rolls a new image out gradually.** A running instance can stay on the old image for a while after the deploy.
- **Don't run `claude` in a `RUN` step.** It's an x86-64 Bun binary, and on an arm64 build machine it runs under emulation and aborts. It runs natively on Cloudflare.
- **Diagnosing:** `GET /api/computer/claude` returns `detail` when the binary isn't usable there (PATH, the binary's own output, and the architecture).

### 4. Migration

```bash
npx wrangler d1 migrations apply DB --remote --env=""
```

The migration is `0004_coding.sql`; run it from `apps/server`.

## Runner security

`shipwith runner` runs agents on someone's own machine, so it gets the least it needs:

- **Its own credential.** On first start it registers with the user's CLI sign-in (`POST /api/runners`) and stores a runner secret in `~/.config/shipwith/runner.json` (0600, folder 0700). The secret can only open that runner's socket (`/api/runner/ticket` → `/api/runner?ticket=`) and upload builds for jobs sent to it. The server stores its hash only. Removing the runner (Settings → Developer, or `DELETE /api/runners/:id`) revokes it and closes the socket.
- **No tokens in URLs.** Sockets (web, CLI, runner) connect with a 30-second, single-use ticket obtained with the token in a header. The API reads tokens from the `Authorization` header only.
- **Server-issued identity.** The hub binds a runner socket to the runner id from its credential; messages can't claim another id. Events and results are accepted only from the socket the job was sent to, and never for cloud jobs.
- **Validated input.** Every runner message goes through `parseRunnerMessage` (`packages/core/src/runner-protocol.ts`): strict shapes, size caps (16 KB events, 2,000 per job, 200 KB results), 40-hex SHAs, safe session ids and branch names.
- **Least-privilege GitHub tokens.** A job's token covers one repository (contents and pull requests write), lasts about an hour, and reaches git through a credential helper reading an environment variable, never a URL, the repo's config or the command line.
- **Leases.** A sent job has a 90-second lease the runner renews with heartbeats (cloud jobs: 20 minutes, renewed by their events). An expired lease puts the job back in the queue; after three attempts or two hours the task fails with a notice. `hello` lists the jobs the runner still holds, so reconnecting never runs one twice, and a per-worktree lock file stops two jobs sharing a worktree.
- **The agent's environment.** Built from an allowlist (system basics, the agents' own `ANTHROPIC_*`/`OPENAI_*` variables, common toolchains; `--pass-env` adds more), never `SHIPWITH_*`. Claude Code's file tools are denied `~/.config/shipwith`. **An agent with a shell still runs as the user**: for untrusted repositories, run the runner on a separate machine, in a container or as a separate user.
- **Chat jobs.** They run in their own lane, one per bot, in `~/.shipwith/chat/<botId>`. They aren't resent after a lost lease or a restart; the bot says what happened instead.
- **Reviews.** Only reviews from the repository's owners, members and collaborators (`author_association`) can send the agent back to work; others are ignored and the PR says so.

## Releasing the CLI

The `shipwith` npm package is `apps/cli`, bundled by tsup with `@shipwith/core` inside (no runtime workspace dependencies). The version comes from `apps/cli/package.json`.

1. **First release (by hand, once).** npm needs the package to exist before a trusted publisher can be attached:
   ```bash
   cd apps/cli && npx -y pnpm@10.28.0 pack && npm publish shipwith-0.3.0.tgz --access public
   ```
   npm asks you to approve with your passkey in the browser. Then `npm view shipwith dist-tags.latest` should show the version (right after publishing it can briefly show a placeholder).
2. **Trusted publishing.** On npmjs.com → shipwith → Settings → Trusted publisher: GitHub Actions, repository `HUSAM-07/shipwith-superintelligence`, workflow `release-cli.yml`, environment `npm`. From then on no npm token exists anywhere.
3. **Every release after that.** Bump `apps/cli/package.json`, merge, then push a tag: `git tag cli-v0.3.1 && git push origin cli-v0.3.1`. `.github/workflows/release-cli.yml` checks the tag matches the version, runs the tests, packs, installs the tarball in a clean folder and runs it, then publishes.
4. **Protocol changes.** When the runner protocol changes, bump `RUNNER_PROTOCOL` in `packages/core/src/coding.ts`; the server tells older runners to update instead of misreading them.
5. Deprecate the old name once: `npm deprecate drake-cli "Renamed to shipwith: npx shipwith@latest"`.

## Testing

- `packages/core` vitest: the drivers against recorded stream-json and app-server transcripts, the GitHub App JWT and webhook signatures, and the Workers for Platforms and Vercel adapters against fake APIs.
- `scripts/e2e.mjs` → `codingChecks()`:
  - It runs a real `shipwith runner` against fake `claude`/`codex` (`scripts/fake-agents/`) on an isolated PATH, so it never touches a developer's real agents.
  - It uses a fake GitHub App backed by bare git repos and a fake Workers for Platforms (`scripts/fake-coding.mjs`).
  - It goes through every gate up to production.
  - `E2E_ONLY=coding` runs just these checks. They need `E2E_INTERNAL_SECRET` and `E2E_GITHUB_WEBHOOK_SECRET` from `.dev.vars`.
