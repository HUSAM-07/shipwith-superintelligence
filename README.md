# shipwith

**Always-on, proactive AI teammates.** Every shipwith bot has its own memory and its own
schedule, and your bots share a cloud computer to work on. Give one a job, close your laptop, and hear back only when
it matters: on the web, in your terminal, on Telegram, or in Slack.

![shipwith web app](docs/screenshots/app-chat.png)

Live at **https://app.shipwith.si**. (Formerly *Drake*: drake.ihusam.tech redirects there, and the
old address keeps serving the API, webhooks and file links.)

shipwith follows the architecture from Lee Robinson's Stanford CS146S lecture
[*How always-on agents work*](https://youtu.be/L1OBRtfPS34), which is about Grok Bot. It
runs on **Cloudflare**, uses **OpenRouter** for inference, and executes each run durably
on **Cloudflare Workflows** or **Temporal**.

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md): the reference architecture taken from
  the lecture, with sources and how confident each claim is
- [`docs/TECHNICAL_DESIGN.md`](docs/TECHNICAL_DESIGN.md): the technical design this code
  follows
- [`docs/DESIGN.md`](docs/DESIGN.md): the design system. The marketing site uses the
  Vercel Ship language (Geist Sans/Mono/Pixel, a hairline grid). The app is Apple-style
  monochrome Liquid Glass: white accent, black canvas, 50% opaque glass, and sourced
  glass motion (illumination, elasticity, morphing, materialize)

## What's in the box

| Path | What it is |
| --- | --- |
| `packages/core` | Runtime-agnostic harness: durable run plan, router and cost-ladder gate, Auto Review, context engineering (cache-stable prompts, compaction, layered memory), tools and tool search, sub-agents, cron, OpenRouter client |
| `apps/server` | **Central app server**, a Cloudflare Worker: Hono API, `BotAgent` DO (one per bot), `AccountHub` DO (realtime and groups), `Computer` DO (one container per account), `AgentRunWorkflow`, D1, R2, and the Telegram and Slack connectors |
| `apps/temporal` | Temporal engine: worker, HTTP bridge and Dockerfile, plus a Cloudflare Containers host (`apps/temporal/cloudflare`) |
| `apps/web` | React 19 + Vite + Tailwind 4 + React Aria + Motion: a Vercel Ship-style landing page and the Grok Bot-style app in monochrome Liquid Glass |
| `apps/cli` | `shipwith` on npm: Ink TUI and scriptable commands |

## How a turn works

```
web · cli · telegram · slack ──► app server ──► BotAgent DO ── router: dedupe · priority · coalesce · cheap gate
                                                    │
                                    RunEngine: Cloudflare Workflows | Temporal     (same core plan)
                                                    │
                             gate → context → [model → review → (approval) → tool]* → finish
                                                    │
                     Computer (container, sleeps when idle) · OpenRouter · memory · routines · send_to_user
```

- **Wake triggers:** your messages, cron routines, webhooks (`/hooks/wake/:bot/:secret`),
  other bots, and approvals.
- **Router:** drops duplicates, puts humans first, and folds messages that arrive
  mid-run into the run that's already going. Background wakes hit a cheap model first,
  so idle bots cost almost nothing.
- **Durable runs:** every model call and tool call is a memoised step, so retries never
  repeat side effects. Approvals wait durably, and unattended ones expire after 10
  minutes.
- **Thin clients, thick server:** in background work, `send_to_user` is the only way a
  bot can reach you.

## Run it locally

```bash
pnpm install
cp apps/server/.dev.vars.example apps/server/.dev.vars   # optional shared key; see below
pnpm --filter @shipwith/server db:migrate:local
pnpm --filter @shipwith/web build                           # builds the SPA into apps/server/public
pnpm --filter @shipwith/server dev                          # http://localhost:8787
```

Open http://localhost:8787 and sign up. Your first bot, **Primary**, is already there.

shipwith is bring-your-own-key. Each account connects its own OpenRouter key under
*Connect apps*, either through OpenRouter's one-click login or by pasting a key.

A bot can also run directly on Anthropic, OpenAI or xAI, or on the account's own LiteLLM
proxy (its URL plus a key). The provider is picked in the composer's model menu, and each
key is checked against the provider's model list before it's saved, encrypted.

A bot can also answer chat on the user's **Claude plan**: each message runs in their own
signed-in Claude Code on their `shipwith runner`, never through credentials shipwith holds. The
bot's tools reach Claude Code over shipwith's MCP server (`/api/mcp`), with a token for that one
run. Every local command or file edit asks shipwith's approval tool, under the bot's permission
mode. Heartbeats, routines and webhooks still run on an API provider.

Calls to direct providers are priced from OpenRouter's published per-token rates. Bots
whose provider has no key reply with a link to connect one. The server's
`OPENROUTER_API_KEY` is only a fallback for accounts whose email is listed in
`SHARED_KEY_EMAILS`.
For live UI development, run `pnpm --filter @shipwith/web dev` (port 5173; it proxies
`/api` to 8787).

In local dev the computer is *virtual*: files persist in a Durable Object, and the shell
supports a safe built-in set of commands. With the container binding deployed, you get a
full Linux box.

### CLI

```bash
pnpm --filter shipwith build
node apps/cli/dist/index.js login --server http://localhost:8787   # approve in the browser
node apps/cli/dist/index.js                                        # interactive TUI
node apps/cli/dist/index.js send primary "what's on today?"
node apps/cli/dist/index.js approvals | approve <id> | routines primary
```

From npm: `npm i -g shipwith`, then `shipwith login` (it defaults to https://app.shipwith.si) and `shipwith key connect`. A login from the old `drake-cli` carries over.

### Temporal engine

```bash
temporal server start-dev                                          # or Temporal Cloud
cd apps/temporal && pnpm build && SHIPWITH_URL=http://127.0.0.1:8787 INTERNAL_SECRET=… BRIDGE_TOKEN=… node dist/main.js
# app server: RUN_ENGINE=temporal TEMPORAL_BRIDGE_URL=http://127.0.0.1:8080
```

On Cloudflare: `cd apps/temporal/cloudflare && npx wrangler deploy` runs Temporal, the
worker and the bridge in a Cloudflare Container. For production durability, point
`TEMPORAL_ADDRESS` at Temporal Cloud and set `RUN_EMBEDDED_TEMPORAL=0`.

## Deploy to Cloudflare

```bash
cd apps/server
npx wrangler d1 create drake                  # put the id in wrangler.jsonc (resource names kept from the Drake days)
npx wrangler r2 bucket create drake-files
npx wrangler secret put OPENROUTER_API_KEY
npx wrangler secret put INTERNAL_SECRET
npx wrangler secret put ENCRYPTION_KEY
pnpm db:migrate
cd ../.. && pnpm run deploy                    # scripts/deploy.sh: builds the web app, then wrangler deploy
```

`scripts/deploy.sh` builds the `Computer` container image with Docker when its daemon is
running. Otherwise it starts Podman and builds through `scripts/podman-docker.sh`, a
`docker` shim that drops wrangler's buildx-only flags and reports the digest the
registry actually received (Podman recompresses layers on push).

Production deploys normally run from GitHub Actions on every green push to main
(`.github/workflows/deploy.yml`). When Actions can't run, do the same from your machine:

```bash
pnpm ci:local              # the checks ci.yml runs (it calls this script), one log each; `--skip e2e` or name jobs to run fewer
pnpm release --dry-run     # main = origin/main, checks passed, migrations only add, build: changes nothing
pnpm release               # then applies migrations, deploys tagged with the commit, checks /api/health
```

A full `ci:local` pass on a clean checkout stamps the commit, so `release` doesn't run the
checks twice.

Set `PUBLIC_URL` to your deployed URL; Telegram and Slack webhooks are registered
against it. Models are configurable with `DEFAULT_MODEL`, `FAST_MODEL` and
`REVIEW_MODEL` (OpenRouter ids), or per bot in the UI.

## Connectors

- **Telegram:** open *Connect apps* and paste a BotFather token. shipwith registers the
  webhook (secret-token verified) and gives you a one-time link that binds your chat.
  Commands are `/bots`, `/use <handle>` and `/routines`, and approvals arrive as inline
  buttons.
- **Slack:** paste the bot token and signing secret, then add the shown Events and
  Interactivity URLs to your Slack app. Requests are verified with HMAC. Mention the bot
  or DM it, and `@shipwith use <handle>` binds a bot to a channel.

## Tests

```bash
pnpm --filter @shipwith/core test        # unit tests: plan, harness, router, review, context, cron
node scripts/fake-openrouter.mjs &    # TEST FIXTURE: scripted model + fake Telegram/Slack APIs
pnpm --filter @shipwith/server dev &     # with .dev.vars pointing OPENROUTER_BASE_URL etc. at the fixture
node scripts/e2e.mjs                  # 37 end-to-end checks against the real Workers runtime
SHIPWITH_URL=… EXPECT_ENGINE=temporal node scripts/e2e.mjs   # the same suite on the Temporal engine
node scripts/screenshots.mjs          # Playwright screenshots → docs/screenshots
```

## Screenshots

| | |
| --- | --- |
| ![Landing](docs/screenshots/landing-light.png) | ![Sign in](docs/screenshots/login.png) |
| ![Approval](docs/screenshots/app-approval.png) | ![Inspector](docs/screenshots/app-panel-routines.png) |
| ![Spotlight search](docs/screenshots/app-palette.png) | ![Light mode](docs/screenshots/app-chat-light.png) |
