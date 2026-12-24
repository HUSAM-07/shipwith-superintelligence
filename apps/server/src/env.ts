import type { AgentRunParams } from "./engine/workflows";

export interface Env {
  DB: D1Database;
  FILES: R2Bucket;
  BOT: DurableObjectNamespace<import("./do/bot").BotAgent>;
  HUB: DurableObjectNamespace<import("./do/hub").AccountHub>;
  COMPUTER: DurableObjectNamespace<import("./do/computer").Computer>;
  /** Pipeline v2: one SpecTask per spec task (idFromName(taskId)). */
  TASK: DurableObjectNamespace<import("./do/spec-task").SpecTask>;
  RUN_WORKFLOW: Workflow<AgentRunParams>;
  /** Set while the data is being moved: see pause.ts. */
  PAUSED?: string;
  /** The bucket files are being copied to during a pause. */
  FILES_NEXT?: R2Bucket;
  ASSETS?: Fetcher;
  BROWSER?: Fetcher;
  /** Cloudflare Email Sending (send_email binding): opt-in email updates. Absent → email is off. */
  EMAIL?: SendEmail;
  /** The From address for email updates, e.g. `shipwith <updates@shipwith.si>`. Its domain must be onboarded. */
  EMAIL_FROM?: string;

  PUBLIC_URL: string;
  /** Server key: only a fallback for accounts whose email is in SHARED_KEY_EMAILS. Everyone else brings their own. */
  OPENROUTER_API_KEY?: string;
  OPENROUTER_BASE_URL: string;
  /** Test overrides for the direct model providers' APIs (local e2e points them at the fixture). */
  ANTHROPIC_API_BASE?: string;
  OPENAI_API_BASE?: string;
  XAI_API_BASE?: string;
  /** Local tests only: LiteLLM URL prefixes exempt from the public-https check. */
  PROXY_URL_ALLOW?: string;
  /** Where the web app sends users to authorize an OpenRouter key (PKCE). */
  OPENROUTER_AUTH_URL?: string;
  /** Comma-separated account emails allowed to use OPENROUTER_API_KEY. */
  SHARED_KEY_EMAILS?: string;
  /** Google OAuth client (GCP project drake-ihusam-core). The secret is a Worker secret. */
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** Test only: send every Google call to this base (scripts/fake-openrouter.mjs). */
  GOOGLE_TEST_BASE?: string;
  /** Sign in with Apple: team, key and Services ID (client_id) from the Apple Developer portal. */
  APPLE_TEAM_ID?: string;
  APPLE_KEY_ID?: string;
  APPLE_SERVICES_ID?: string;
  /** The Sign in with Apple .p8 key (PKCS8 PEM). A Worker secret. */
  APPLE_PRIVATE_KEY?: string;
  /** Test only: send every Apple call to this base (scripts/fake-openrouter.mjs). */
  APPLE_TEST_BASE?: string;
  /** Supabase Management API base; tests point it at the fixture. */
  SUPABASE_API_BASE?: string;
  DEFAULT_MODEL: string;
  FAST_MODEL: string;
  REVIEW_MODEL: string;
  RUN_ENGINE: "workflows" | "temporal" | "inline";
  TEMPORAL_BRIDGE_URL?: string;
  TEMPORAL_BRIDGE_TOKEN?: string;
  INTERNAL_SECRET?: string;
  ENCRYPTION_KEY?: string;
  COMPUTER_SLEEP_AFTER_MINUTES: string;
  /** Live previews of Computer ports: the wildcard preview domain (preview.shipwith.si), unset to turn them off. See preview/router.ts. */
  PREVIEW_DOMAIN?: string;
  /** Local dev only: "true" sends previews to this machine's localhost ports, so they can be tried without a container. */
  PREVIEW_DEV_HOST_PORTS?: string;
  MAX_ITERATIONS: string;
  /** The shipwith GitHub App (coding agents): id, slug and its private key + webhook secret (Worker secrets). */
  GITHUB_APP_ID?: string;
  GITHUB_APP_SLUG?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
  GITHUB_WEBHOOK_SECRET?: string;
  /** The app's OAuth client: proves an install belongs to the user finishing it (id is a var, secret a secret). */
  GITHUB_APP_CLIENT_ID?: string;
  GITHUB_APP_CLIENT_SECRET?: string;
  /** Rate limits (Cloudflare rate-limit bindings; absent in tests that don't configure them). */
  AUTH_LIMIT?: RateLimit;
  API_LIMIT?: RateLimit;
  HOOK_LIMIT?: RateLimit;
  /** Test only: GitHub API / web bases (scripts/fake-openrouter.mjs). */
  GITHUB_API_BASE?: string;
  GITHUB_WEB_BASE?: string;
  /** Managed deploys: our Cloudflare account, a token that can edit Workers for Platforms scripts, the dispatch namespace and the apps domain. */
  CF_ACCOUNT_ID?: string;
  CF_API_TOKEN?: string;
  WFP_NAMESPACE?: string;
  APPS_DOMAIN?: string;
  /** The dispatch namespace binding (Workers for Platforms) that serves managed apps. */
  APPS?: DispatchNamespace;
  /** Test only: Cloudflare and Vercel API bases. */
  CF_API_BASE?: string;
  VERCEL_API_BASE?: string;
  /** Overrides for testing against local fakes. */
  TELEGRAM_API_URL?: string;
  SLACK_API_URL?: string;
}

export interface AccountRow {
  id: string;
  email: string;
  name: string;
  settings: string;
  created_at: number;
  /** 1 once someone proved they own `email` (Google / Apple sign-in); password signups start at 0. */
  email_verified: number;
}

export interface AccountSettings {
  timezone?: string;
  quietHours?: { start: number; end: number } | null;
  proactive?: { telegram?: boolean; slack?: boolean };
  /** Email updates (src/email.ts). Off unless set: `instant` emails each new notice in those categories; `digestHour` sends a daily summary at that local hour. */
  email?: EmailPrefs;
}

export interface EmailPrefs {
  instant: import("@shipwith/core").NotificationCategory[];
  digestHour: number | null;
}

export interface BotRow {
  id: string;
  account_id: string;
  name: string;
  handle: string;
  role: string;
  model: string | null;
  provider?: string | null;
  /** 0010: a plan bot's background provider and model, JSON. */
  background?: string | null;
  /** 0012: the bot's ModelSelection, JSON (supersedes provider + model). */
  model_selection?: string | null;
  emoji: string;
  color: string;
  timezone: string;
  section: string | null;
  project_id: string | null;
  pinned: number;
  hidden: number;
  heartbeat_minutes: number | null;
  webhook_secret: string;
  created_at: number;
  /** 0006_bot_profile; absent on rows built in code before insert. */
  avatar?: string | null;
  label?: string;
  language?: string;
  notify?: number;
  voice?: string | null;
  permission?: string;
}
