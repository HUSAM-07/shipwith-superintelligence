// Tool registry. Core tools are always in the prompt; deferred tools are discovered with
// `tool_search` and appended to the run's tool list (append-only → prompt cache stays warm).
import type { ToolSchema } from "../llm/openrouter";
import { widgetCatalogPrompt, widgetNames, type WidgetData, type WidgetName } from "../widgets";
import type { Attachment, MemoryItem, MemoryScope, Routine, Skill } from "../types";
import { ASK_MAX_OPTIONS, ASK_MIN_OPTIONS, type AskData } from "../ask";
import type { ToolContext } from "./execute";
import { credentialPath, inWorkspace } from "../review";
import { SETUP_RECIPES } from "../setup/recipes";
import type { SetupCardData, SetupStep } from "../setup/card";

export interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

/** The always-on computer (shared by all bots of an account). */
export interface Computer {
  exec(command: string, opts?: { cwd?: string; timeoutMs?: number }): Promise<ExecResult>;
  readFile(path: string): Promise<string>;
  writeFile(path: string, content: string): Promise<void>;
  listFiles(path: string): Promise<{ name: string; type: "file" | "dir"; size?: number }[]>;
  status(): Promise<{ provider: string; state: "running" | "sleeping" | "unknown"; detail?: string }>;
  /** What happened to the computer since this agent last asked (a restore, a restart, failing backups), or null. */
  notices?(): Promise<string | null>;
}

/** Capabilities the host (BotAgent) provides to tools. */
export interface ToolRuntime {
  botId: string;
  botHandle: string;
  computer: Computer;
  sendToUser(text: string, urgency: "low" | "normal" | "urgent"): Promise<{ delivered: string[] }>;
  /** ask_user: puts a question to the user. Missing where nobody can answer it (a board task, a group). */
  askUser?: (ask: AskData) => Promise<{ delivered: string[] }>;
  memorySearch(query: string, limit: number): Promise<MemoryItem[]>;
  memoryWrite(scope: MemoryScope, content: string, tags: string[]): Promise<MemoryItem>;
  createRoutine(input: { name: string; cron: string; prompt: string; tz?: string }): Promise<Routine>;
  listRoutines(): Promise<Routine[]>;
  deleteRoutine(id: string): Promise<boolean>;
  saveSkill(input: { name: string; description: string; body: string }): Promise<Skill>;
  loadSkill(name: string): Promise<Skill | null>;
  sendToBot(handle: string, text: string): Promise<{ ok: boolean; detail: string }>;
  fetch: typeof fetch;
  /** Text for the model, plus the screenshots it took for the chat (`data`). */
  browser?: (url: string, actions: BrowserAction[]) => Promise<{ output: string; data?: BrowserResult }>;
  /** Gmail / Drive / Docs on the account's connected Google account. Returns text for the model. */
  google?: (tool: GoogleToolName, args: Record<string, unknown>) => Promise<string>;
  /** Put a task on a project's Delegate board. Returns text for the model. */
  createTask?: (input: { title: string; body: string; project?: string; agent?: string }) => Promise<string>;
  /** Resolves a widget for the chat (a context snapshot, a trace's run id). Returns text for the model and the widget. */
  showWidget?: (widget: WidgetName, props: Record<string, string>) => Promise<{ output: string; data: WidgetData }>;
  /** Live previews of dev servers on the computer (needs the preview domain; Browser Rendering for screenshots). */
  preview?: {
    url(port: number, path?: string): Promise<string>;
    screenshot(target: { port?: number; url?: string; path?: string; width?: number }): Promise<{ output: string; data?: BrowserResult }>;
    console(port: number, path?: string): Promise<string>;
  };
  /** setup_status: the bot's model, the account's connections and machines, in detail. */
  setupStatus?: () => Promise<string>;
  /** suggest_setup: posts a setup card for the user to click. Returns text for the model and the card. */
  suggestSetup?: (s: { step: SetupStep; machine: string | null; reason: string }) => Promise<{ output: string; data: SetupCardData }>;
  /** The account's connected Supabase (Management API). */
  supabase?: (tool: SupabaseToolName, args: Record<string, unknown>, ctx: ToolContext) => Promise<{ ok: boolean; output: string; data?: unknown }>;
}

export const SUPABASE_TOOLS = ["supabase_query", "supabase_schema", "supabase_dry_run", "supabase_apply_migration"] as const;
export type SupabaseToolName = (typeof SUPABASE_TOOLS)[number];

/** Gmail is send-only: no inbox reading or drafts, so the connector needs no restricted Google scopes. */
export const GOOGLE_TOOLS = ["gmail_send", "drive_search", "docs_create", "docs_read", "docs_append"] as const;
export type GoogleToolName = (typeof GOOGLE_TOOLS)[number];

export type BrowserAction =
  | { type: "click"; selector: string }
  | { type: "type"; selector: string; text: string }
  | { type: "wait"; ms: number }
  | { type: "extract"; selector?: string }
  | { type: "screenshot" };

/** What a `browser` call shows in the chat: where it ended up and what the page looked like. */
export interface BrowserResult {
  kind: "browser";
  url: string;
  title: string;
  shots: Attachment[];
}

export interface ToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  /** Core tools are always loaded; others are found with tool_search. */
  core: boolean;
  /** Whether Auto Review must look at calls to this tool. */
  sensitive: boolean | ((args: Record<string, unknown>) => boolean);
  /** Short tags to improve tool_search recall. */
  keywords?: string[];
  /** Not available to sub-agents. */
  parentOnly?: boolean;
}

const str = (description: string) => ({ type: "string", description });

export const TOOLS: ToolDef[] = [
  {
    name: "send_to_user",
    description:
      "Send a message to your human. This is the ONLY way to reach them during background work (routines, webhooks, messages from other bots). Use it when you have finished something, need a decision, or found something they would want to know. Do not use it for routine progress chatter. During a direct conversation your final reply is delivered automatically — you don't need this tool to answer.",
    parameters: {
      type: "object",
      properties: {
        text: str("Message in Markdown. Lead with the point."),
        urgency: { type: "string", enum: ["low", "normal", "urgent"], description: "urgent bypasses quiet hours" },
      },
      required: ["text"],
    },
    core: true,
    sensitive: false,
    parentOnly: true,
  },
  {
    name: "ask_user",
    description:
      "Ask your human to choose, as a card with 2 to 4 options they can click (they can also type their own answer). Use it only when you can't go on without a decision that is theirs: a real choice between different outcomes, where guessing wrong would cost them. Never for permission (sensitive tools already ask), for things you can look up or undo, or for open questions (write those as your reply). Asking ends your turn; the answer arrives as their next message.",
    parameters: {
      type: "object",
      properties: {
        question: str("One short question that makes sense on its own"),
        options: {
          type: "array",
          minItems: ASK_MIN_OPTIONS,
          maxItems: ASK_MAX_OPTIONS,
          items: {
            type: "object",
            properties: {
              title: str("The choice in a few words"),
              summary: str("What it means for them, in one short line (optional)"),
              recommended: { type: "boolean", description: "Mark the one you'd pick (at most one)" },
            },
            required: ["title"],
          },
        },
      },
      required: ["question", "options"],
    },
    core: true,
    sensitive: false,
    parentOnly: true,
  },
  {
    name: "show_widget",
    description: widgetCatalogPrompt(),
    parameters: {
      type: "object",
      properties: {
        widget: { type: "string", enum: widgetNames(), description: "Which widget." },
        runId: str("trace only: the run to show (default: your latest finished run here)."),
      },
      required: ["widget"],
    },
    core: true,
    sensitive: false,
    parentOnly: true,
    keywords: ["trace", "context", "memory", "timing", "cost", "widget"],
  },
  {
    name: "shell",
    description:
      "Run a shell command on your always-on Linux computer (shared with the other bots on this account). Working directory defaults to /workspace, the only place files survive a restart. Output is truncated.",
    parameters: {
      type: "object",
      properties: { command: str("Command to run with bash -lc"), cwd: str("Working directory") },
      required: ["command"],
    },
    core: true,
    sensitive: true,
    keywords: ["terminal", "bash", "run", "install", "code"],
  },
  {
    name: "read_file",
    description: "Read a text file from your computer.",
    parameters: { type: "object", properties: { path: str("Absolute or /workspace-relative path") }, required: ["path"] },
    core: true,
    // Workspace files read freely. Anything else (home, /root, /etc) goes to review, and credential
    // files always ask: an injected page could otherwise read a login and fetch it out in a URL.
    sensitive: (args) => typeof args.path !== "string" || !inWorkspace(args.path) || credentialPath(args.path),
  },
  {
    name: "write_file",
    description: "Create or overwrite a text file on your computer.",
    parameters: {
      type: "object",
      properties: { path: str("File path"), content: str("Full file contents") },
      required: ["path", "content"],
    },
    core: true,
    sensitive: true,
  },
  {
    name: "list_files",
    description: "List a directory on your computer.",
    parameters: { type: "object", properties: { path: str("Directory, default /workspace") } },
    core: true,
    sensitive: false,
  },
  {
    name: "web_fetch",
    description: "Fetch a URL (GET) and return readable text. Use for docs, articles, APIs.",
    parameters: { type: "object", properties: { url: str("http(s) URL") }, required: ["url"] },
    core: true,
    sensitive: false,
    keywords: ["internet", "http", "download", "read page"],
  },
  {
    name: "memory_search",
    description: "Search your long-term memory and the account's shared memory.",
    parameters: {
      type: "object",
      properties: { query: str("What to look for"), limit: { type: "number" } },
      required: ["query"],
    },
    core: true,
    sensitive: false,
  },
  {
    name: "memory_write",
    description:
      "Save a durable fact. scope=core: small always-remembered profile facts (preferences, standing instructions). scope=long: searchable notes. scope=shared: facts every bot on the account should know. The user can see and edit all memories.",
    parameters: {
      type: "object",
      properties: {
        scope: { type: "string", enum: ["core", "long", "shared"] },
        content: str("The fact, self-contained"),
        tags: { type: "array", items: { type: "string" } },
      },
      required: ["scope", "content"],
    },
    core: true,
    // Shared memory reaches every bot on the account, so it's reviewed; a bot's own memory isn't.
    sensitive: (args) => args.scope === "shared",
  },
  {
    name: "tool_search",
    description:
      "Find additional tools by describing what you need (e.g. 'schedule a recurring task', 'delegate to a sub-agent', 'browser', 'message another bot', 'save a skill'). Matching tools become available for the rest of this run.",
    parameters: { type: "object", properties: { query: str("Capability you need") }, required: ["query"] },
    core: true,
    sensitive: false,
  },
  // ---- deferred ----
  {
    name: "spawn_subagent",
    description:
      "Delegate a focused sub-task to a sub-agent with a fresh, empty working context. Returns only its final summary. Good for research, long investigations, or parallelisable chunks.",
    parameters: {
      type: "object",
      properties: { task: str("Complete, self-contained task description and expected output") },
      required: ["task"],
    },
    core: false,
    sensitive: false,
    parentOnly: true,
    keywords: ["delegate", "subagent", "parallel", "research", "worker"],
  },
  {
    name: "send_to_bot",
    description: "Send a message to another bot on this account by handle. It wakes that bot.",
    parameters: {
      type: "object",
      properties: { handle: str("Target bot handle, e.g. 'researcher'"), text: str("Message") },
      required: ["handle", "text"],
    },
    core: false,
    sensitive: false,
    parentOnly: true,
    keywords: ["team", "handoff", "agent", "message bot", "coordinate"],
  },
  {
    name: "create_routine",
    description:
      "Schedule a recurring routine for yourself. cron is 5-field (min hour dom month dow) or @daily/@hourly/@weekdays. The prompt is what you will be told when it fires.",
    parameters: {
      type: "object",
      properties: {
        name: str("Short name"),
        cron: str("Cron expression"),
        prompt: str("Instruction delivered to you when the routine fires"),
        tz: str("IANA timezone, default the bot's timezone"),
      },
      required: ["name", "cron", "prompt"],
    },
    core: false,
    sensitive: true,
    parentOnly: true,
    keywords: ["schedule", "cron", "recurring", "every day", "remind", "timer"],
  },
  {
    name: "list_routines",
    description: "List your scheduled routines.",
    parameters: { type: "object", properties: {} },
    core: false,
    sensitive: false,
    keywords: ["schedule", "cron", "routines"],
  },
  {
    name: "delete_routine",
    description: "Delete one of your routines by id.",
    parameters: { type: "object", properties: { id: str("Routine id") }, required: ["id"] },
    core: false,
    sensitive: false,
    parentOnly: true,
    keywords: ["schedule", "cron", "remove routine"],
  },
  {
    name: "save_skill",
    description:
      "Save a reusable skill (steps, decision rules, expected output, safety boundaries) after successfully completing a task, so you or other bots can repeat it.",
    parameters: {
      type: "object",
      properties: {
        name: str("kebab-case name"),
        description: str("One line: when to use it"),
        body: str("Markdown instructions"),
      },
      required: ["name", "description", "body"],
    },
    core: false,
    // Skills are shared by every bot on the account and steer what they do, so writing one is reviewed.
    sensitive: true,
    keywords: ["skill", "playbook", "remember how", "procedure"],
  },
  {
    name: "load_skill",
    description: "Load the full instructions of a skill listed in your skill index.",
    parameters: { type: "object", properties: { name: str("Skill name") }, required: ["name"] },
    core: false,
    sensitive: false,
    keywords: ["skill", "playbook", "instructions"],
  },
  {
    name: "browser",
    description:
      "Open a URL in a real headless browser, optionally perform actions (click/type/wait/extract/screenshot), and return the page text. Use for JS-heavy sites or interacting with web apps. The user sees a screenshot of the final page in the chat; add screenshot actions to show them steps along the way.",
    parameters: {
      type: "object",
      properties: {
        url: str("URL"),
        actions: {
          type: "array",
          items: {
            type: "object",
            properties: {
              type: { type: "string", enum: ["click", "type", "wait", "extract", "screenshot"] },
              selector: { type: "string" },
              text: { type: "string" },
              ms: { type: "number" },
            },
            required: ["type"],
          },
        },
      },
      required: ["url"],
    },
    core: false,
    sensitive: true,
    keywords: ["browser", "website", "click", "login", "web app", "screenshot", "javascript"],
  },
  // ---- Previews of dev servers running on the computer ----
  {
    name: "preview_url",
    description:
      "Get the live preview of a dev server running on your computer, by port. Says whether the port is listening and reachable (servers must bind 0.0.0.0, not 127.0.0.1) and gives the preview address. The user opens previews from shipwith's Preview panel; call this after starting a server so you can tell them it's ready.",
    parameters: {
      type: "object",
      properties: { port: { type: "number", description: "Port the dev server listens on, e.g. 5173" }, path: str("Path to open (default /)") },
      required: ["port"],
    },
    core: false,
    sensitive: false,
    keywords: ["preview", "dev server", "localhost", "port", "vite", "next", "running app"],
  },
  {
    name: "preview_screenshot",
    description:
      "Screenshot a dev server running on your computer in a real browser (the user sees the image in the chat) and get its title, console errors and page text. Use it to check what you built renders. Pass a port, or a localhost URL.",
    parameters: {
      type: "object",
      properties: {
        port: { type: "number", description: "Port of the dev server" },
        url: str("Instead of port: a URL such as http://localhost:5173/settings"),
        path: str("Path to open (default /)"),
        width: { type: "number", description: "Viewport width in px: 1280 desktop (default), 768 tablet, 390 phone" },
      },
    },
    core: false,
    sensitive: false,
    keywords: ["preview", "screenshot", "dev server", "localhost", "render", "check ui", "visual"],
  },
  {
    name: "preview_console",
    description: "Load a dev server running on your computer in a real browser and return its console messages, page errors and failed requests, errors first.",
    parameters: {
      type: "object",
      properties: { port: { type: "number", description: "Port of the dev server" }, path: str("Path to open (default /)") },
      required: ["port"],
    },
    core: false,
    sensitive: false,
    keywords: ["preview", "console", "errors", "dev server", "debug", "javascript errors"],
  },
  {
    name: "http_request",
    description: "Make an HTTP request with any method, headers and body (APIs, webhooks).",
    parameters: {
      type: "object",
      properties: {
        method: { type: "string", enum: ["GET", "POST", "PUT", "PATCH", "DELETE"] },
        url: str("URL"),
        headers: { type: "object", additionalProperties: { type: "string" } },
        body: str("Request body"),
      },
      required: ["method", "url"],
    },
    core: false,
    sensitive: (args) => String(args.method ?? "GET").toUpperCase() !== "GET",
    keywords: ["api", "post", "webhook", "rest"],
  },
  // ---- Google (needs the account's Google connection) ----
  {
    name: "gmail_send",
    description: "Send an email from the user's Gmail. Only when the user clearly wants it sent. shipwith can't read the user's inbox.",
    parameters: {
      type: "object",
      properties: { to: str("Recipient address(es), comma-separated"), subject: str("Subject"), body: str("Plain-text body"), cc: str("Cc address(es)") },
      required: ["to", "subject", "body"],
    },
    core: false,
    sensitive: true,
    keywords: ["gmail", "email", "send", "reply", "mail"],
  },
  {
    name: "drive_search",
    description: "List Google Drive files shipwith can access (files it created or the user opened with shipwith), optionally filtered by name.",
    parameters: { type: "object", properties: { name: str("Part of the file name (optional)") } },
    core: false,
    sensitive: false,
    keywords: ["drive", "google drive", "files", "documents", "folder"],
  },
  {
    name: "docs_create",
    description: "Create a Google Doc in the user's Drive with a title and plain-text content. Returns its link.",
    parameters: { type: "object", properties: { title: str("Document title"), content: str("Initial text") }, required: ["title"] },
    core: false,
    sensitive: false,
    keywords: ["google docs", "docs", "document", "write", "create", "report", "google"],
  },
  {
    name: "docs_read",
    description: "Read the text of a Google Doc by id or link.",
    parameters: { type: "object", properties: { document: str("Document id or https://docs.google.com/... link") }, required: ["document"] },
    core: false,
    sensitive: false,
    keywords: ["google docs", "docs", "document", "read", "google"],
  },
  {
    name: "docs_append",
    description: "Append text to the end of a Google Doc by id or link.",
    parameters: { type: "object", properties: { document: str("Document id or link"), text: str("Text to append") }, required: ["document", "text"] },
    core: false,
    sensitive: true,
    keywords: ["google docs", "docs", "document", "append", "edit", "update"],
  },
  {
    name: "supabase_schema",
    description:
      "Read a Supabase database's schema: tables with columns, types, keys, foreign keys, indexes and row counts. project is a Supabase project name or ref; it defaults to the one linked to your shipwith project. Pass tables to focus on a few.",
    parameters: {
      type: "object",
      properties: {
        project: str("Supabase project name or ref (optional)"),
        tables: { type: "array", items: { type: "string" }, description: "Only these tables (optional)" },
      },
    },
    core: false,
    sensitive: false,
    keywords: ["supabase", "database", "postgres", "schema", "tables", "columns", "db", "sql"],
  },
  {
    name: "supabase_query",
    description: "Run a read-only SQL query on a Supabase database and get rows back (max 200). For writes, use supabase_dry_run then supabase_apply_migration.",
    parameters: { type: "object", properties: { project: str("Supabase project name or ref (optional)"), sql: str("A SELECT query") }, required: ["sql"] },
    core: false,
    sensitive: false,
    keywords: ["supabase", "database", "postgres", "query", "select", "sql", "rows", "db"],
  },
  {
    name: "supabase_dry_run",
    description:
      "Check a migration against a Supabase database without changing it: runs the whole script inside a transaction and rolls it back. Reports success or the exact Postgres error. Always dry-run before supabase_apply_migration.",
    parameters: { type: "object", properties: { project: str("Supabase project name or ref (optional)"), sql: str("The migration SQL") }, required: ["sql"] },
    core: false,
    sensitive: false,
    keywords: ["supabase", "migration", "dry run", "test", "check", "sql", "database", "postgres", "schema change"],
  },
  {
    name: "supabase_apply_migration",
    description:
      "Apply a migration to a Supabase database, statement by statement, while the user watches a live card of each table changing. It dry-runs first and stops at the first error. name is a short snake_case migration name. summaries optionally maps table name to a one-line result shown when that table is done (e.g. {\"users\": \"1,284 users, each in their workspace\"}). Tell the user in one sentence what you're applying before calling it.",
    parameters: {
      type: "object",
      properties: {
        project: str("Supabase project name or ref (optional)"),
        name: str("snake_case migration name, e.g. add_workspaces"),
        sql: str("The migration SQL"),
        summaries: { type: "object", additionalProperties: { type: "string" }, description: "table → one-line summary (optional)" },
      },
      required: ["name", "sql"],
    },
    core: false,
    sensitive: true,
    keywords: ["supabase", "migration", "apply", "migrate", "alter table", "database", "postgres", "sql", "schema change"],
  },
  {
    name: "create_task",
    description:
      "Put a task on a project's Delegate board, where the user (or Auto mode) hands it to an agent who does it end to end. Use it to break bigger work into tasks. Write the title as a short imperative; put details and acceptance criteria in body. project defaults to your own project.",
    parameters: {
      type: "object",
      properties: {
        title: str("Short imperative title, e.g. 'Draft Q3 investor update'"),
        body: str("Details, links and what done looks like"),
        project: str("Project name, if not your own project"),
        agent: str("Handle of an agent in that project to queue it on directly (optional)"),
      },
      required: ["title"],
    },
    core: false,
    sensitive: false,
    keywords: ["task", "board", "delegate", "kanban", "todo", "queue", "assign", "project", "plan"],
  },
  {
    name: "setup_status",
    description:
      "Your setup in detail: the model you run on and what serves it, the user's model connections and their status, and each machine connected to shipwith with the agent CLIs it has (installed, signed in, versions). Use it before answering what you run on, why something isn't available, or what to set up.",
    parameters: { type: "object", properties: {} },
    core: false,
    sensitive: false,
    keywords: ["setup", "status", "which model", "what am i running", "runner", "machine", "mac", "installed", "signed in", "claude code", "codex", "connection", "why can't you"],
  },
  {
    name: "suggest_setup",
    description:
      "Offer the user one setup step as a card with a button in the chat: connecting a computer to shipwith (step \"runner\"), or installing and signing in an agent CLI. In the Mac app the button sets it up for them after they confirm; elsewhere it shows the commands. You never install anything yourself. Use it when the user wants something that step would give them, at most once per step per conversation.",
    parameters: {
      type: "object",
      properties: {
        step: { type: "string", enum: ["runner", ...SETUP_RECIPES.map((r) => r.id)], description: "What to set up" },
        machine: str("The machine's name, from setup_status, when the user has more than one (optional)"),
        reason: str("One short sentence for the card: what it gives the user"),
      },
      required: ["step", "reason"],
    },
    core: false,
    sensitive: false,
    parentOnly: true,
    keywords: ["setup", "install", "sign in", "log in", "connect", "runner", "mac app", "claude code", "codex", "gemini", "cli"],
  },
];

export const TOOL_MAP = new Map(TOOLS.map((t) => [t.name, t]));

export const CORE_TOOL_NAMES = TOOLS.filter((t) => t.core).map((t) => t.name);

/** Manual mode asks before every tool call except these: talking to you, and finding a tool to load. */
export const MANUAL_FREE = new Set(["send_to_user", "ask_user", "show_widget", "tool_search"]);


export function isSensitive(name: string, args: Record<string, unknown>): boolean {
  const def = TOOL_MAP.get(name);
  if (!def) return false;
  return typeof def.sensitive === "function" ? def.sensitive(args) : def.sensitive;
}

export function toSchemas(names: string[], opts: { subagent?: boolean } = {}): ToolSchema[] {
  // Sorted core first in definition order, then deferred in load order: stable prefix.
  const out: ToolSchema[] = [];
  for (const name of names) {
    const def = TOOL_MAP.get(name);
    if (!def) continue;
    if (opts.subagent && def.parentOnly) continue;
    out.push({ type: "function", function: { name: def.name, description: def.description, parameters: def.parameters } });
  }
  return out;
}

/** Keyword search over deferred tools. Deterministic, no model call. */
export function searchTools(query: string, loaded: string[], limit = 3): ToolDef[] {
  const q = query.toLowerCase();
  const words = q.split(/[^a-z0-9]+/).filter((w) => w.length > 2);
  const scored = TOOLS.filter((t) => !t.core && !loaded.includes(t.name))
    .map((t) => {
      const hay = `${t.name.replace(/_/g, " ")} ${t.description} ${(t.keywords ?? []).join(" ")}`.toLowerCase();
      let score = 0;
      if (q.includes(t.name) || q.includes(t.name.replace(/_/g, " "))) score += 10;
      for (const k of t.keywords ?? []) if (q.includes(k)) score += 4;
      for (const w of words) if (hay.includes(w)) score += 1;
      return { t, score };
    })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((s) => s.t);
}
