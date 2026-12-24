// Thin REST client for the shipwith app server.
import type { AgentEvent, AgentHost, Autonomy, CodingEvent, CodingTask, CommandBody, DeployKind, DriverId, DriverStatus, ProjectCoding, Repo, RunnerInfo, SpecEditResult, SpecMessage, TaskState, TurnPurpose } from "@shipwith/core";
import type { AuthFlow, Catalog, ConnectionStatus, DriverFamily, LinkView, Model, ModelSelection, ProviderId, RoleId, RolePolicy } from "@shipwith/core";
import type { Approval, Attachment, BotSummary, ContextMapData, Group, MemoryItem, Notification, NotificationCategory, Project, Routine, RunRecord, RunWeek, Skill, Span, StoredFile, Task, TranscriptEntry } from "@shipwith/core";
import type { PreparedImage } from "./images";

export const MESSAGE_PAGE = 150;

export const TOKEN_KEY = "shipwith.token";
/** Where the token lived before the rename; read once and moved. */
const LEGACY_TOKEN_KEY = "drake.token";

export function getToken(): string | null {
  try {
    const token = localStorage.getItem(TOKEN_KEY);
    if (token) return token;
    const legacy = localStorage.getItem(LEGACY_TOKEN_KEY);
    if (legacy) {
      localStorage.setItem(TOKEN_KEY, legacy);
      localStorage.removeItem(LEGACY_TOKEN_KEY);
    }
    return legacy;
  } catch {
    return null;
  }
}
export function setToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    // storage unavailable (private mode) — session-only auth
  }
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    public detail?: string,
    /** The rest of the error body (a 409 `in_use` names the roles). */
    public data: Record<string, unknown> = {},
  ) {
    super(detail || code);
  }
}

/** The server refused this token. Only the one in use ends the session: a late answer to an older one doesn't sign you out. */
function refused(token: string | null) {
  if (token === getToken()) window.dispatchEvent(new Event("shipwith:unauthorized"));
}

async function req<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const token = getToken();
  const res = await fetch(path, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : null;
  if (!res.ok) {
    if (res.status === 401 && path !== "/api/auth/login" && path !== "/api/auth/exchange") refused(token);
    throw new ApiError(res.status, json?.error ?? "error", json?.detail, json && typeof json === "object" ? json : {});
  }
  return json as T;
}

/** Raw bytes from an authed GET (file previews). */
async function bytes(path: string): Promise<ArrayBuffer> {
  const token = getToken();
  const res = await fetch(path, { headers: token ? { authorization: `Bearer ${token}` } : {} });
  if (!res.ok) {
    const json = await res.json().catch(() => null);
    if (res.status === 401) refused(token);
    throw new ApiError(res.status, json?.error ?? "error", json?.detail);
  }
  return res.arrayBuffer();
}

/** A port listening on the computer (apps/server/src/preview/proxy.ts). */
export interface PreviewServer {
  port: number;
  process: string | null;
  pid: number | null;
  cwd: string | null;
  /** Bound to 0.0.0.0; a 127.0.0.1-only server can't be previewed. */
  reachable: boolean;
}
export interface PreviewServers {
  state: "running" | "sleeping" | "unavailable";
  servers: PreviewServer[];
}
/** `enterUrl` works for a minute: it sets the preview's cookie and redirects to `path`. */
export interface PreviewLink {
  port: number;
  path: string;
  origin: string;
  host: string;
  enterUrl: string;
}
export interface PreviewShot {
  attachment: Attachment | null;
  title: string;
  label: string;
  console: { type: string; text: string }[];
}

export type Entry = TranscriptEntry & { seq?: number };

/** The Queue view: each agent's active run, waiting wakes and its runs over the last day. */
export interface QueueSnapshot {
  at: number;
  agents: {
    botId: string;
    active: { id: string; status: string; steps: number; startedAt: number } | null;
    waiting: { id: string; kind: string; text: string; receivedAt: number }[];
    runs: { id: string; status: string; startedAt: number; endedAt: number | null; waitedFrom: number }[];
  }[];
}

/** A message of yours waiting for a running agent's next step. */
export interface PendingNote {
  id: string;
  entryId: string | null;
  text: string;
  receivedAt: number;
}

export interface Me {
  id: string;
  email: string;
  name: string;
  plan?: "free" | "starter" | "pro" | "max";
  settings: {
    timezone?: string;
    quietHours?: { start: number; end: number } | null;
    proactive?: { telegram?: boolean; slack?: boolean };
    /** Email updates: categories emailed as they happen, and the local hour of a daily digest (null = off). */
    email?: { instant: NotificationCategory[]; digestHour: number | null };
  };
  openrouter: { connected: boolean; last4: string | null };
  /** Every model provider's connection (OpenRouter included). */
  providers?: Record<ProviderId, ProviderStatus>;
}

export interface ProviderStatus {
  connected: boolean;
  sharedKey?: boolean;
  last4?: string | null;
  /** LiteLLM: the proxy's host. */
  host?: string | null;
  /** Claude plan: the runner that answers, the Claude account signed in there, whether its CLI needs updating. */
  runner?: string | null;
  account?: string | null;
  update?: boolean;
}

export interface SignInMethods {
  password: boolean;
  providers: { google: boolean; apple: boolean };
  identities: { provider: "google" | "apple"; subject: string; email: string; createdAt: number }[];
}

export interface GoogleStatus {
  /** The server has a Google OAuth client configured. */
  available: boolean;
  configured: boolean;
  email?: string;
  gmail?: boolean;
  drive?: boolean;
  docs?: boolean;
}

export interface OpenRouterSpend {
  daily: number | null;
  weekly: number | null;
  monthly: number | null;
  limitRemaining: number | null;
  limitReset: string | null;
  budgets: { scope: string; limit: number; spend: number; resetInterval: string | null; resetsAt: string | null }[];
  freeRequests: { used: number; limit: number } | null;
}

export interface OpenRouterStatus {
  connected: boolean;
  /** True when this account runs on the server's own key instead of one it brought. */
  sharedKey: boolean;
  authUrl: string;
  last4?: string;
  label?: string | null;
  source?: "oauth" | "paste";
  valid?: boolean;
  usage?: number | null;
  limit?: number | null;
  /** What the key has spent (USD) and its caps, from OpenRouter. */
  spend?: OpenRouterSpend | null;
}

export interface SupabaseStatus {
  configured: boolean;
  projects?: { ref: string; name: string; region: string }[];
  last4?: string;
}

export interface ConnectorInfo {
  configured: boolean;
  username?: string;
  team?: string;
  /** Slack: someone redeemed a link code, so the bot listens to them (and only them). */
  ownerLinked?: boolean;
  links: { id: string; externalId: string; label: string; activeBotId: string | null; proactive: boolean }[];
  webhookUrl: string;
  interactivityUrl?: string;
}

/** A project's Delegate board as the server sends it. */
export interface Board {
  project: Project;
  agents: BotSummary[];
  tasks: Task[];
  now: number;
}

export type ProjectInput = Partial<Pick<Project, "name" | "emoji" | "color" | "description" | "defaultModel" | "defaultProvider" | "autoAssign" | "position" | "supabaseRef">>;

export const api = {
  signup: (b: { email: string; password: string; name?: string; timezone?: string }) => req<{ token: string }>("POST", "/api/auth/signup", b),
  login: (b: { email: string; password: string }) => req<{ token: string }>("POST", "/api/auth/login", b),
  /** Which "Continue with …" buttons this server can offer. */
  providers: () => req<{ google: boolean; apple: boolean }>("GET", "/api/auth/providers"),
  /** Trades the one-time code a Google / Apple sign-in hands back for a session token. */
  exchange: (code: string, verifier?: string) => req<{ token: string; created: boolean }>("POST", "/api/auth/exchange", { code, verifier }),
  logout: () => req("POST", "/api/auth/logout"),
  me: () => req<Me>("GET", "/api/me"),
  updateSettings: (b: Partial<Me["settings"]>) => req<Me["settings"]>("PATCH", "/api/settings", b),
  testEmail: () => req<{ ok: true; to: string }>("POST", "/api/email/test"),
  approveCli: (code: string) => req("POST", "/api/auth/cli/approve", { code }),
  denyCli: (code: string) => req("POST", "/api/auth/cli/deny", { code }),
  cliRequest: (code: string) => req<{ host: string; platform: string; ip: string; location: string; createdAt: number }>("GET", `/api/auth/cli/request?code=${encodeURIComponent(code)}`),
  /** A 30-second, single-use ticket for the realtime socket (keeps the token out of the URL). */
  socketTicket: () => req<{ ticket: string; expiresAt: number }>("POST", "/api/socket-ticket", { client: "web" }),
  tokens: () => req<{ id: string; kind: string; label: string; createdAt: number; expiresAt: number | null; lastUsedAt: number | null }[]>("GET", "/api/tokens"),
  revokeToken: (id: string) => req("DELETE", `/api/tokens/${id}`),
  createToken: (label: string) => req<{ token: string }>("POST", "/api/tokens", { label }),

  bots: () => req<BotSummary[]>("GET", "/api/bots"),
  bot: (id: string) => req<BotSummary & { webhookUrl: string }>("GET", `/api/bots/${id}`),
  createBot: (b: Partial<BotSummary>) => req<BotSummary>("POST", "/api/bots", b),
  updateBot: (id: string, b: Partial<BotSummary> & { heartbeatMinutes?: number | null }) => req<BotSummary>("PATCH", `/api/bots/${id}`, b),
  deleteBot: (id: string) => req("DELETE", `/api/bots/${id}`),
  /** Clear the chat with an agent (409 while it's working). */
  clearMessages: (id: string) => req("DELETE", `/api/bots/${id}/messages`),
  /** The conversation's shareable thread ID (minted on first ask, new after a clear). */
  threadId: (id: string) => req<{ id: string }>("GET", `/api/bots/${id}/thread`),
  /** The newest `MESSAGE_PAGE` messages, or the ones before `before`. Fewer means there are no older ones. */
  messages: (id: string, opts: { before?: number; activity?: boolean } = {}) =>
    req<Entry[]>("GET", `/api/bots/${id}/messages?limit=${MESSAGE_PAGE}${opts.before ? `&before=${opts.before}` : ""}${opts.activity ? "&activity=1" : ""}`),
  send: (id: string, text: string, clientId: string, attachments: Attachment[] = []) =>
    req<{ entry: Entry | null; runId: string | null; queued: boolean }>("POST", `/api/bots/${id}/messages`, { text, clientId, surface: "web", attachments: attachments.map((a) => a.id) }, AbortSignal.timeout(30_000)),
  /** Uploads an attachment (a prepared image or any file), reporting progress from 0 to 100. XHR, since fetch can't report upload progress. */
  upload: (file: PreparedImage | { blob: Blob; name: string }, onProgress?: (percent: number) => void, projectId?: string | null): Promise<StoredFile> =>
    new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/api/uploads");
      const token = getToken();
      if (token) xhr.setRequestHeader("authorization", `Bearer ${token}`);
      xhr.setRequestHeader("content-type", file.blob.type || "application/octet-stream");
      xhr.setRequestHeader("x-file-name", encodeURIComponent(file.name));
      if (projectId) xhr.setRequestHeader("x-project-id", projectId);
      if ("width" in file) {
        xhr.setRequestHeader("x-image-width", String(file.width));
        xhr.setRequestHeader("x-image-height", String(file.height));
      }
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(Math.min(99, Math.round((e.loaded / e.total) * 100)));
      xhr.onload = () => {
        let json: any = null;
        try {
          json = JSON.parse(xhr.responseText);
        } catch {
          // not JSON
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          onProgress?.(100);
          resolve(json as StoredFile);
        } else reject(new ApiError(xhr.status, json?.error ?? "upload_failed", json?.detail));
      };
      xhr.onerror = () => reject(new ApiError(0, "upload_failed", "The upload didn't reach the server."));
      xhr.send(file.blob);
    }),
  uploads: () => req<{ files: StoredFile[]; more: boolean }>("GET", "/api/files"),
  updateUpload: (id: string, b: { name?: string; projectId?: string | null }) => req<StoredFile>("PATCH", `/api/files/${id}`, b),
  deleteUpload: (id: string) => req("DELETE", `/api/files/${id}`),
  read: (id: string) => req("POST", `/api/bots/${id}/read`),
  runs: (id: string, limit = 30) => req<RunRecord[]>("GET", `/api/bots/${id}/runs?limit=${limit}`),
  weeks: (id: string) => req<{ current: RunWeek; previous: RunWeek }>("GET", `/api/bots/${id}/weeks`),
  cancelRun: (id: string, runId: string) => req<RunRecord>("POST", `/api/bots/${id}/runs/${runId}/cancel`),
  queue: () => req<QueueSnapshot>("GET", "/api/queue"),
  /** Steering: notes waiting for a running agent's next step, and taking one back. */
  pendingNotes: (id: string) => req<PendingNote[]>("GET", `/api/bots/${id}/inbox`),
  retractNote: (id: string, eventId: string) => req("DELETE", `/api/bots/${id}/inbox/${eventId}`),
  /** What fills the bot's next model call (the Context Map). */
  context: (id: string) => req<ContextMapData & { defaultModel: string }>("GET", `/api/bots/${id}/context`),
  /** A run with its trace spans (every model and tool call: time, tokens, cost). */
  /** /trace, /context: posts the widget into the chat (no model call). */
  postWidget: (id: string, widget: "trace" | "context") => req<Entry>("POST", `/api/bots/${id}/widgets`, { widget }),
  trace: (id: string, runId: string) => req<{ run: RunRecord; spans: Span[] }>("GET", `/api/bots/${id}/runs/${runId}/trace`),

  feedback: (botId: string, entryId: string, value: "up" | "down" | null) => req("POST", `/api/bots/${botId}/feedback`, { entryId, value }),

  notifications: (before?: number) => req<{ items: Notification[]; unread: number }>("GET", `/api/notifications?limit=50${before ? `&before=${before}` : ""}`),
  readNotifications: (b: { ids: string[] } | { all: true }) => req<{ ids: string[] }>("POST", "/api/notifications/read", b),

  approvals: () => req<Approval[]>("GET", "/api/approvals"),
  decide: (botId: string, id: string, decision: "approve" | "reject") => req<Approval>("POST", `/api/approvals/${botId}/${id}`, { decision }),

  routines: (id: string) => req<Routine[]>("GET", `/api/bots/${id}/routines`),
  addRoutine: (id: string, b: { name: string; cron: string; prompt: string; tz?: string }) => req<Routine>("POST", `/api/bots/${id}/routines`, b),
  updateRoutine: (id: string, rid: string, b: Partial<Routine>) => req<Routine>("PATCH", `/api/bots/${id}/routines/${rid}`, b),
  deleteRoutine: (id: string, rid: string) => req("DELETE", `/api/bots/${id}/routines/${rid}`),
  runRoutine: (id: string, rid: string) => req("POST", `/api/bots/${id}/routines/${rid}/run`),

  memory: (id: string) => req<MemoryItem[]>("GET", `/api/bots/${id}/memory`),
  addMemory: (id: string, b: { scope: string; content: string }) => req<MemoryItem>("POST", `/api/bots/${id}/memory`, b),
  updateMemory: (id: string, mid: string, content: string) => req<MemoryItem>("PATCH", `/api/bots/${id}/memory/${mid}`, { content }),
  deleteMemory: (id: string, mid: string) => req("DELETE", `/api/bots/${id}/memory/${mid}`),
  sharedMemory: () => req<MemoryItem[]>("GET", "/api/memory/shared"),
  deleteShared: (mid: string) => req("DELETE", `/api/memory/shared/${mid}`),

  skills: () => req<Skill[]>("GET", "/api/skills"),
  addSkill: (b: { name: string; description: string; body: string }) => req("POST", "/api/skills", b),
  deleteSkill: (id: string) => req("DELETE", `/api/skills/${id}`),

  groups: () => req<Group[]>("GET", "/api/groups"),
  createGroup: (b: { name: string; botIds: string[] }) => req<Group>("POST", "/api/groups", b),
  deleteGroup: (id: string) => req("DELETE", `/api/groups/${id}`),
  groupMessages: (id: string) => req<Entry[]>("GET", `/api/groups/${id}/messages`),
  sendGroup: (id: string, text: string) => req<Entry>("POST", `/api/groups/${id}/messages`, { text }),

  computer: () => req<{ provider: string; state: string; detail?: string }>("GET", "/api/computer"),
  files: (path: string) => req<{ name: string; type: "file" | "dir"; size?: number }[]>("GET", `/api/computer/files?path=${encodeURIComponent(path)}`),
  rawFile: (path: string) => bytes(`/api/computer/raw?path=${encodeURIComponent(path)}`),
  sleepComputer: () => req("POST", "/api/computer/sleep"),
  previewServers: () => req<PreviewServers>("GET", "/api/computer/servers"),
  openPreview: (port: number, path = "/") => req<PreviewLink>("POST", "/api/computer/previews", { port, path }),
  previewScreenshot: (b: { port: number; path: string; width: number; height: number }) => req<PreviewShot>("POST", "/api/computer/previews/screenshot", b),

  google: () => req<GoogleStatus>("GET", "/api/connectors/google"),
  startGoogle: () => req<{ url: string }>("POST", "/api/connectors/google/start"),
  openrouterKey: () => req<OpenRouterStatus>("GET", "/api/keys/openrouter"),
  setOpenrouterKey: (key: string) => req("PUT", "/api/keys/openrouter", { key }),
  exchangeOpenrouter: (code: string, verifier: string) => req("POST", "/api/keys/openrouter/exchange", { code, verifier }),
  removeOpenrouterKey: () => req("DELETE", "/api/keys/openrouter"),
  modelProviders: () => req<Record<ProviderId, ProviderStatus>>("GET", "/api/providers"),
  /** The models the account's key can use on a direct provider (not OpenRouter, whose catalogue is public). */
  providerModels: (provider: ProviderId) => req<{ models: string[] }>("GET", `/api/providers/${provider}/models`),
  setProviderKey: (provider: ProviderId, key: string, baseUrl?: string) => req<ProviderStatus & { models: number }>("PUT", `/api/keys/${provider}`, { key, baseUrl }),
  removeProviderKey: (provider: ProviderId) => req("DELETE", `/api/keys/${provider}`),

  projects: () => req<Project[]>("GET", "/api/projects"),
  createProject: (b: ProjectInput) => req<Project>("POST", "/api/projects", b),
  updateProject: (id: string, b: ProjectInput) => req<Project>("PATCH", `/api/projects/${id}`, b),
  deleteProject: (id: string) => req("DELETE", `/api/projects/${id}`),
  board: (id: string) => req<Board>("GET", `/api/projects/${id}/board`),
  createTask: (projectId: string, b: { title: string; body?: string; botId?: string }) => req<Task>("POST", `/api/projects/${projectId}/tasks`, b),
  updateTask: (id: string, b: { title?: string; body?: string; estimateMin?: number; position?: number }) => req<Task>("PATCH", `/api/tasks/${id}`, b),
  assignTask: (id: string, botId: string, position?: number) => req<Task>("POST", `/api/tasks/${id}/assign`, { botId, position }),
  unassignTask: (id: string, position?: number) => req<Task>("POST", `/api/tasks/${id}/unassign`, { position }),
  deleteTask: (id: string) => req("DELETE", `/api/tasks/${id}`),

  supabase: () => req<SupabaseStatus>("GET", "/api/connectors/supabase"),
  connectSupabase: (token: string) => req<SupabaseStatus>("PUT", "/api/connectors/supabase", { token }),
  refreshSupabase: () => req<SupabaseStatus>("POST", "/api/connectors/supabase/refresh"),

  connectors: () => req<{ telegram: ConnectorInfo; slack: ConnectorInfo }>("GET", "/api/connectors"),
  setupTelegram: (botToken: string) => req<{ username: string; linkUrl: string; code: string }>("PUT", "/api/connectors/telegram", { botToken }),
  telegramLink: () => req<{ linkUrl: string; code: string }>("POST", "/api/connectors/telegram/link"),
  setupSlack: (botToken: string, signingSecret: string) => req<{ team: string; code: string }>("PUT", "/api/connectors/slack", { botToken, signingSecret }),
  slackLink: () => req<{ code: string }>("POST", "/api/connectors/slack/link"),
  removeConnector: (kind: string) => req("DELETE", `/api/connectors/${kind}`),
  /** Sign-in methods: the password plus Google / Apple identities linked to this account. */
  identities: () => req<SignInMethods>("GET", "/api/auth/identities"),
  /** Starts connecting a provider; the browser goes to `url`. `move` confirms taking it from another account. */
  linkProvider: (provider: "google" | "apple", move = false) => req<{ url: string }>("POST", `/api/auth/${provider}/link`, { move }),
  unlinkProvider: (provider: string, subject: string) => req("DELETE", `/api/auth/identities/${provider}/${encodeURIComponent(subject)}`),
  updateLink: (id: string, b: { proactive?: boolean; activeBotId?: string }) => req("PATCH", `/api/links/${id}`, b),
  deleteLink: (id: string) => req("DELETE", `/api/links/${id}`),

  // coding agents (spec → PR → deploy)
  codingSetup: () => req<CodingSetup>("GET", "/api/coding/setup"),
  githubInstall: () => req<{ url: string }>("POST", "/api/github/install"),
  githubRepos: () => req<Repo[]>("GET", "/api/github/repos"),
  removeGithubInstallation: (id: string) => req("DELETE", `/api/github/installations/${id}`),
  projectCoding: (projectId: string) => req<{ coding: ProjectCoding; tasks: CodingTask[] } & Partial<PipelineSettings>>("GET", `/api/projects/${projectId}/coding`),
  setProjectCoding: (projectId: string, b: { repo?: string | null; agent?: { driver: DriverId; host: AgentHost; runnerId?: string | null; model?: string | null } | null; deploy?: { kind: DeployKind | "none" } }) =>
    req<ProjectCoding>("PUT", `/api/projects/${projectId}/coding`, b),
  createSpec: (projectId: string, b: { title: string; body: string; docs: { name: string; text: string }[] }) => req<CodingTask>("POST", `/api/projects/${projectId}/specs`, b),
  codingTask: (id: string) => req<{ task: CodingTask; events: CodingEvent[]; messages: SpecMessage[] }>("GET", `/api/coding/tasks/${id}`),
  /** Saves the spec. With `baseVersion`, refuses (409 conflict) if someone else saved since. */
  editSpec: (id: string, spec: string, baseVersion?: number) => req<CodingTask>("PUT", `/api/coding/tasks/${id}/spec`, { spec, baseVersion }),
  /** Asks the agent for a change to a selected passage, or (no selection) the whole spec. Nothing is saved. */
  suggestSpec: (id: string, instruction: string, selection: { text: string; before?: string; after?: string } | null) =>
    req<SpecEditResult>("POST", `/api/coding/tasks/${id}/spec/suggest`, { instruction, selection }),
  approveSpec: (id: string) => req<CodingTask>("POST", `/api/coding/tasks/${id}/approve`),
  requestChanges: (id: string, feedback: string) => req<CodingTask>("POST", `/api/coding/tasks/${id}/changes`, { feedback }),
  retryCoding: (id: string) => req<CodingTask>("POST", `/api/coding/tasks/${id}/retry`),
  cancelCoding: (id: string) => req<CodingTask>("POST", `/api/coding/tasks/${id}/cancel`),
  // pipeline v2 (a SpecTask per task)
  setPipeline: (projectId: string, b: { pipeline?: "v1" | "v2"; autonomy?: Partial<Autonomy>; config?: Partial<PipelineConfig> }) => req<PipelineSettings>("PUT", `/api/projects/${projectId}/pipeline`, b),
  taskV2: (id: string, after?: number) => req<TaskSnapshot>("GET", `/api/coding/v2/tasks/${id}${after !== undefined ? `?after=${after}` : ""}`),
  taskCommand: (id: string, body: TaskCommandBody & { commandId?: string }) => req<{ receipt: TaskReceipt }>("POST", `/api/coding/v2/tasks/${id}/commands`, body),
  taskDiff: (id: string, source: string) => req<TaskDiff>("GET", `/api/coding/v2/tasks/${id}/diff?source=${encodeURIComponent(source)}`),
  runners: () => req<RunnerInfo[]>("GET", "/api/runners"),
  forgetRunner: (id: string) => req("DELETE", `/api/runners/${id}`),
  /** Registers a runner (the Mac app pairs itself this way) and returns its credential, shown once. */
  registerRunner: (name: string, platform: string) => req<{ runnerId: string; secret: string }>("POST", "/api/runners", { name, platform }),
  connectVercel: (token: string, teamId: string) => req<{ label: string }>("PUT", "/api/connectors/vercel", { token, teamId }),
  connectCloudflare: (apiToken: string, accountId: string) => req<{ label: string }>("PUT", "/api/connectors/cloudflare", { apiToken, accountId }),
  connectCloudflareLogin: (accountId: string) => req<{ label: string }>("PUT", "/api/connectors/cloudflare", { useWranglerLogin: true, accountId: accountId || undefined }),
  claudeStatus: () => req<CloudClaude>("GET", "/api/computer/claude"),
  claudeLoginStart: () => req<{ output: string; url: string | null }>("POST", "/api/computer/claude/login"),
  claudeLoginCode: (code: string) => req<{ output: string; status: DriverStatus }>("POST", "/api/computer/claude/login/code", { code }),
  claudeLoginCancel: () => req("DELETE", "/api/computer/claude/login"),
  claudeLogout: () => req<DriverStatus>("POST", "/api/computer/claude/logout"),

  // connections: every source of intelligence (01-runtimes.md §3.3)
  connections: () => req<{ connections: ConnectionView[] }>("GET", "/api/connections"),
  createConnection: (b: NewConnection) => req<{ connection: ConnectionView }>("POST", "/api/connections", b),
  updateConnection: (id: string, b: { label?: string; color?: string | null; disabled?: boolean; host?: string; config?: Record<string, unknown> }) => req<{ connection: ConnectionView }>("PATCH", `/api/connections/${id}`, b),
  /** 409 `in_use` while a role chain still names it; `inUseRoles(err)` reads which. */
  deleteConnection: (id: string) => req<{ ok: true }>("DELETE", `/api/connections/${id}`),
  /** Keeps the connection and its roles. On the user's own machine the answer is the command to run there. */
  signOutConnection: (id: string) => req<{ connection: ConnectionView; command?: string }>("POST", `/api/connections/${id}/sign-out`),
  checkConnection: (id: string) => req<{ status: ConnectionStatus }>("POST", `/api/connections/${id}/check`),
  connectionModels: (id: string) => req<{ models: Model[] }>("GET", `/api/connections/${id}/models`),
  startAuth: (id: string, method?: string) => req<{ flow: AuthFlow }>("POST", `/api/connections/${id}/auth`, method ? { method } : {}),
  actOnAuth: (id: string, flowId: string, action: "complete" | "respond" | "cancel", payload?: Record<string, unknown>) => req<{ flow: AuthFlow }>("POST", `/api/connections/${id}/auth/${flowId}`, { action, payload }),
  roles: (projectId?: string | null) => req<{ roles: EffectiveRole[] }>("GET", `/api/roles${projectId ? `?project=${encodeURIComponent(projectId)}` : ""}`),
  setRole: (role: RoleId, b: { chain: ModelSelection[]; policy?: Partial<RolePolicy> }, projectId?: string | null) =>
    req<{ role: EffectiveRole }>("PUT", `/api/roles/${role}${projectId ? `?project=${encodeURIComponent(projectId)}` : ""}`, b),
  catalog: () => req<Catalog>("GET", "/api/catalog"),
};

/**
 * Follows a sign-in flow's server-sent updates until it ends or `signal` aborts. The server closes
 * the stream after a minute; this reconnects while the flow is still going. (EventSource can't
 * send the bearer token, so this reads the stream with fetch.)
 */
export async function followAuthFlow(connectionId: string, flowId: string, onFlow: (f: AuthFlow) => void, signal: AbortSignal): Promise<void> {
  const done = (p: string) => p === "succeeded" || p === "failed" || p === "cancelled";
  let failures = 0;
  while (!signal.aborted && failures < 5) {
    let last: AuthFlow | null = null;
    try {
      const token = getToken();
      const res = await fetch(`/api/connections/${connectionId}/auth/${flowId}/events`, { headers: token ? { authorization: `Bearer ${token}` } : {}, signal });
      if (!res.ok || !res.body) throw new Error(String(res.status));
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = "";
      for (;;) {
        const { value, done: end } = await reader.read();
        if (end) break;
        buf += value;
        let i: number;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const line = buf.slice(0, i).split("\n").find((l) => l.startsWith("data: "));
          buf = buf.slice(i + 2);
          if (!line) continue;
          last = JSON.parse(line.slice(6)) as AuthFlow;
          onFlow(last);
        }
      }
      // A stream that said nothing counts against the retries, so a broken endpoint stops.
      failures = last ? 0 : failures + 1;
      if (last && done(last.phase)) return;
    } catch {
      if (signal.aborted) return;
      failures++;
    }
    await new Promise((r) => setTimeout(r, 1500 * (failures + 1)));
  }
}

/** A connection as the API shows it: never a secret (apps/server/src/connections/store.ts). */
export interface ConnectionView {
  id: string;
  /** `driver` or `driver:flavor`. */
  driverId: string;
  driver: string;
  flavor: string | null;
  family: DriverFamily | null;
  /** False when this server version doesn't know the driver (a newer runner reported it). */
  supported: boolean;
  label: string;
  /** An accent token name ("chart-3"), never a hex. */
  color: string | null;
  /** "server" | "computer" | "runner:<id>" | "runner:*" | "any". */
  host: string;
  /** Where its driver can run ("server", "runner", "computer"), for the host picker. */
  hosts: string[];
  /** The CLI's own sign-out, for agents that have one. */
  logout: string | null;
  disabled: boolean;
  public: { last4?: string; host?: string; source?: "paste" | "oauth" | "backfill" | "runner"; legacyKind?: string; keyLabel?: string | null };
  status: ConnectionStatus | null;
  createdAt: number;
  updatedAt: number;
}

export interface NewConnection {
  driver: string;
  flavor?: string | null;
  label?: string;
  host?: string;
  color?: string | null;
  config?: Record<string, unknown>;
}

/** A role's chain as it applies now: its own, the account's, or the default from the connections. */
export interface EffectiveRole {
  role: RoleId;
  chain: ModelSelection[];
  policy: RolePolicy;
  source: "project" | "account" | "default";
  links: LinkView[];
}

export type CloudClaude = DriverStatus & { available: boolean };

export interface PipelineConfig {
  setup: string | null;
  checks: { name: string; command: string }[] | null;
  monitorWindowMin: number;
}
export interface PipelineSettings {
  pipeline: "v1" | "v2";
  autonomy: Autonomy;
  config: PipelineConfig;
}
/** What a person may send a v2 task (the server refuses everything else). */
export type TaskCommandBody = Extract<CommandBody, { type: "spec.edit" | "question.answer" | "council.confirm" | "spec.approve" | "spec.request_changes" | "pr.approve" | "pr.request_changes" | "merge.request" | "retry" | "cancel" | "settle" | "builder.set" }>;
export interface TaskReceipt {
  commandId: string;
  status: "applied" | "refused" | "duplicate";
  seq: number;
  error?: string;
}
export interface TaskEventRow {
  seq: number;
  type: string;
  data: Record<string, any>;
  at: number;
}
export interface TaskActivityRow {
  seq: number;
  turnId: string;
  event: AgentEvent;
  at: number;
}
export interface TaskSnapshot {
  task: TaskState | null;
  seq: number;
  events: TaskEventRow[];
  reset: boolean;
  activity: TaskActivityRow[];
  outbox: { id: string; type: string; status: string; attempts: number; lastError: string | null }[];
}
export interface TaskDiff {
  source: string;
  base: string;
  head: string;
  diff: string;
  turns: { id: string; sha: string; purpose: TurnPurpose; summary: string | null }[];
}

export interface CodingSetup {
  entitlements: { plan: "free" | "starter" | "pro" | "max"; codingAgents: boolean; managedDeploys: boolean };
  github: { available: boolean; installations: { installationId: string; login: string }[] };
  managedDeploys: { available: boolean; domain: string | null };
  vercel: { connected: boolean; teamId?: string | null };
  cloudflare: { connected: boolean; accountId?: string | null; mode?: "token" | "wrangler" };
  runners: RunnerInfo[];
  cloudClaude: CloudClaude;
}
