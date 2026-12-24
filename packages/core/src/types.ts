// Shared domain types for shipwith. Runtime-agnostic: used by the Cloudflare server,
// the Temporal worker, the web app and the CLI.
import type { ModelSelection, RunFailure } from "./runtime/types";

export type Surface = "web" | "cli" | "telegram" | "slack" | "api" | "system";

export type WakeKind =
  | "user_message"
  | "approval"
  | "bot_message"
  | "webhook"
  | "routine"
  | "heartbeat"
  /** A task from a project's Delegate board. */
  | "task";

export interface WakeEvent {
  id: string;
  botId: string;
  kind: WakeKind;
  priority: number;
  dedupeKey: string;
  surface: Surface;
  /** Text the wake carries (user message, webhook summary, routine prompt...). */
  text: string;
  /** Who produced it: user id, bot handle, routine id, webhook source. */
  author?: string;
  /** Thread the event belongs to: "dm" or a group id. */
  thread: string;
  /** Connector routing so replies go back to where the wake came from. */
  replyTo?: ReplyTarget;
  meta?: Record<string, unknown>;
  receivedAt: number;
  status: "pending" | "running" | "consumed" | "skipped";
  runId?: string;
}

export type ReplyTarget =
  | { kind: "web" }
  | { kind: "cli" }
  | { kind: "telegram"; chatId: number | string; messageId?: number }
  | { kind: "slack"; channel: string; threadTs?: string }
  | { kind: "group"; groupId: string };

/**
 * Where a bot's model calls go. API providers take the account's own key; OpenRouter is the
 * default. "claude-code" is the user's Claude plan: chat turns run inside their own signed-in
 * Claude Code on their runner, never through credentials we hold.
 */
export type ProviderId = "openrouter" | "anthropic" | "openai" | "xai" | "litellm" | "claude-code";
/** Providers whose turns run in the user's own agent CLI, on their own plan. */
export type SubscriptionProviderId = "claude-code";
export const SUBSCRIPTION_PROVIDERS: SubscriptionProviderId[] = ["claude-code"];
export const isSubscriptionProvider = (p: unknown): p is SubscriptionProviderId => SUBSCRIPTION_PROVIDERS.includes(p as SubscriptionProviderId);

export interface BotConfig {
  id: string;
  accountId: string;
  name: string;
  handle: string;
  role: string;
  model?: string;
  /** Who serves `model` (default OpenRouter). The model id is that provider's own. */
  provider?: ProviderId;
  /**
   * Subscription bots: the API provider and model for everything that isn't a chat message
   * (heartbeats, routines, webhooks, and the cheap calls). Unset: the account's first connected one.
   */
  background?: { provider: Exclude<ProviderId, SubscriptionProviderId>; model: string | null } | null;
  /**
   * The connection and model the bot runs on (01-runtimes.md §3.4). When set it wins over
   * `provider` + `model`, which mirror it (where a legacy provider name exists) for old clients.
   */
  modelSelection?: ModelSelection | null;
  emoji: string;
  color: string;
  heartbeatMinutes?: number | null;
  quietHours?: { start: number; end: number; tz: string } | null;
  timezone: string;
  createdAt: number;
  /** Character avatar (colour is `color`). Missing on old bots: derived from the id. */
  avatar?: BotAvatar | null;
  /** Short label under the name ("Manager, marketing"). */
  label?: string;
  /** "auto" or a BCP 47 tag: voice input and the reply language. */
  language?: string;
  /** Notify when background work finishes (failures and approvals always notify). */
  notify?: boolean;
  /** Read-aloud voice (a speechSynthesis voice name) and speed. */
  voice?: BotVoice | null;
  /** How much the agent may do without asking. */
  permission?: PermissionMode;
}

export interface BotAvatar {
  shape: AvatarShape;
  /** Index into the 16 faces. */
  face: number;
}

export const AVATAR_SHAPES = ["star", "heart", "cloud", "diamond", "shield", "slender", "pocket", "petal", "flower"] as const;
export type AvatarShape = (typeof AVATAR_SHAPES)[number];
export const AVATAR_FACES = 16;
/** Named avatar colours (tokens --avatar-<name>); anything else in `color` is a custom hex. */
export const AVATAR_COLORS = ["blue", "teal", "violet", "pink", "red", "orange", "cyan", "lime", "green"] as const;

const LEGACY_COLORS: Record<string, (typeof AVATAR_COLORS)[number]> = {
  "#f97316": "orange", "#22c55e": "green", "#3b82f6": "blue", "#a855f7": "violet",
  "#ef4444": "red", "#eab308": "lime", "#14b8a6": "teal", "#ec4899": "pink",
};

/** A bot's colour as an avatar colour name, or a custom #hex. Old bots' palette hexes map to names. */
export function avatarColor(color: string | null | undefined): string {
  const c = (color ?? "").trim().toLowerCase();
  if ((AVATAR_COLORS as readonly string[]).includes(c)) return c;
  if (LEGACY_COLORS[c]) return LEGACY_COLORS[c];
  return /^#[0-9a-f]{6}$/.test(c) ? c : "violet";
}

export interface BotVoice {
  name: string | null;
  rate: number;
}

/**
 * auto: ask only for risky actions (the default). manual: ask before every action with side
 * effects. plan: propose a plan and wait for a go-ahead first. bypass: never ask.
 */
export type PermissionMode = "auto" | "manual" | "plan" | "bypass";
export const PERMISSION_MODES: PermissionMode[] = ["auto", "manual", "plan", "bypass"];

/** Stable avatar for a bot that never chose one. */
export function defaultAvatar(seed: string): BotAvatar {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  h >>>= 0;
  return { shape: AVATAR_SHAPES[h % AVATAR_SHAPES.length], face: (h >>> 8) % AVATAR_FACES };
}

export function parseAvatar(raw: unknown, seed: string): BotAvatar {
  const v = (typeof raw === "string" ? safeJson(raw) : raw) as Partial<BotAvatar> | null;
  const d = defaultAvatar(seed);
  return {
    shape: v && AVATAR_SHAPES.includes(v.shape as AvatarShape) ? (v.shape as AvatarShape) : d.shape,
    face: v && Number.isInteger(v.face) && v.face! >= 0 && v.face! < AVATAR_FACES ? v.face! : d.face,
  };
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

export type NotificationKind =
  | "approval"
  | "message"
  | "routine.done"
  | "routine.failed"
  | "run.failed"
  | "task.done"
  | "task.failed"
  | "coding.review"
  | "coding.deployed"
  | "coding.failed";

/** The notification panel's tabs. */
export type NotificationCategory = "needs_you" | "scheduled" | "updates";

export interface Notification {
  id: string;
  botId: string | null;
  kind: NotificationKind;
  category: NotificationCategory;
  title: string;
  body: string;
  /** In-app path to open. */
  link: string | null;
  data: { approvalId?: string; runId?: string; taskId?: string; projectId?: string; routineId?: string; [k: string]: unknown };
  createdAt: number;
  readAt: number | null;
}

export type ChatRole = "system" | "user" | "assistant" | "tool";

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export type ContentPart =
  | { type: "text"; text: string; cache_control?: { type: "ephemeral" } }
  | { type: "image_url"; image_url: { url: string }; cache_control?: { type: "ephemeral" } };

/** A file a person attached to a message. `url` is a signed link the model provider and the bot's computer can fetch. */
export interface Attachment {
  id: string;
  /** Images also go to the model's vision; other files are listed with their link for the computer to fetch. */
  kind: "image" | "file";
  name: string;
  mime: string;
  size: number;
  url: string;
  width?: number;
  height?: number;
}

/** A person's file, as the Files page lists it. */
export interface StoredFile extends Attachment {
  projectId: string | null;
  /** The agent it was first sent to. */
  botId: string | null;
  createdAt: number;
}

/** What an agent did in a week, for the comparison in its overview. */
export interface RunWeek {
  finished: number;
  failed: number;
  cost: number;
  /** Time spent working, in ms. */
  ms: number;
}

/** OpenAI-compatible chat message as sent to OpenRouter. */
export interface ChatMessage {
  role: ChatRole;
  content: string | ContentPart[] | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
}

export type TranscriptKind =
  | "user"
  | "assistant"
  | "tool_call"
  | "tool_result"
  | "summary"
  | "system_note";

/** A row of a bot's durable transcript. Both the model context and the UI derive from it. */
export interface TranscriptEntry {
  id: string;
  botId: string;
  runId?: string | null;
  thread: string;
  kind: TranscriptKind;
  role: ChatRole;
  /** Display text (user message, assistant text, tool result text). */
  text: string;
  author?: string | null;
  surface?: Surface | null;
  toolCalls?: ToolCall[] | null;
  toolCallId?: string | null;
  toolName?: string | null;
  /** Whether the user saw this as a message (vs. background activity). */
  visible: boolean;
  /** For user entries: wake metadata used to build the <wake> envelope. */
  wake?: { kind: WakeKind; surface: Surface; at: number; author?: string; /** The sender's own id for the message: how an app knows its message arrived. */ clientId?: string } | null;
  /** Images (and later other files) attached to a user message. */
  attachments?: Attachment[] | null;
  /** Structured result a tool returned for the UI (e.g. a migration card's final state). */
  data?: unknown;
  /** The human's rating of an assistant message. */
  feedback?: "up" | "down" | null;
  createdAt: number;
}

export type RunStatus =
  | "queued"
  | "running"
  | "waiting_approval"
  | "completed"
  | "skipped"
  | "failed"
  | "cancelled";

export interface Usage {
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  cost: number;
}

export interface RunRecord {
  id: string;
  botId: string;
  engine: "workflows" | "temporal" | "inline";
  status: RunStatus;
  wakeIds: string[];
  primaryKind: WakeKind;
  surface: Surface;
  replyTo?: ReplyTarget | null;
  thread: string;
  /** The conversation's shareable ID (`thr_…`), quoted when reporting a problem. Runs before thread IDs have none. */
  threadId?: string;
  steps: number;
  usage: Usage;
  error?: string | null;
  loadedTools: string[];
  /** Each time the run moved off a model that failed (a usage limit, a sign-out), in order. Absent: it never did. */
  failovers?: RunHop[];
  startedAt: number;
  endedAt?: number | null;
}

/** One failover: the link that failed, the one that took over (null: none left), why and when. */
export interface RunHop {
  from: ModelSelection;
  to: ModelSelection | null;
  failure: RunFailure;
  at: number;
}

/**
 * One timed piece of a run, for the trace waterfall: the run itself and sub-agents ("agent"),
 * model calls ("llm") and tool calls ("tool"). Agent spans carry no cost of their own; their
 * totals are the sum of their children.
 */
export interface Span {
  /** Deterministic from the run step (e.g. `<runId>:tool:<callId>`), so a retried step overwrites it. */
  id: string;
  runId: string;
  parentId: string | null;
  kind: "agent" | "llm" | "tool";
  name: string;
  /** Model for agents and model calls; a short argument summary for tools. */
  detail: string;
  /** Icon hint: a model family ("anthropic", "openai"…) or a tool service ("github", "gmail"…). */
  service?: string;
  status: "running" | "done" | "failed" | "cancelled";
  startedAt: number;
  endedAt: number | null;
  tokensIn: number;
  tokensOut: number;
  cost: number;
  input?: string;
  output?: string;
  error?: string;
}

export type ReviewVerdict = "allow" | "ask" | "deny";

export interface ReviewResult {
  verdict: ReviewVerdict;
  reason: string;
  by: "rule" | "model" | "policy";
  /** Set when the review model was called. */
  usage?: Usage;
}

export type ApprovalStatus = "pending" | "approved" | "rejected" | "expired";

export interface Approval {
  id: string;
  botId: string;
  runId: string;
  toolCallId: string;
  tool: string;
  args: Record<string, string | number | boolean | null | object>;
  reason: string;
  /** Who asked: Manual mode (every tool call) or Auto Review (it judged this one risky). */
  by?: "manual" | "auto";
  unattended: boolean;
  status: ApprovalStatus;
  createdAt: number;
  expiresAt: number;
  resolvedAt?: number | null;
}

export type MemoryScope = "core" | "long" | "shared";

export interface MemoryItem {
  id: string;
  scope: MemoryScope;
  content: string;
  tags: string[];
  botId?: string | null;
  createdAt: number;
}

export interface Skill {
  id: string;
  name: string;
  description: string;
  body: string;
  createdBy?: string | null;
  createdAt: number;
}

export interface Routine {
  id: string;
  botId: string;
  name: string;
  cron: string;
  tz: string;
  prompt: string;
  enabled: boolean;
  nextRunAt: number | null;
  lastRunAt?: number | null;
  createdAt: number;
}

export interface Group {
  id: string;
  name: string;
  botIds: string[];
  createdAt: number;
}

export const EMPTY_USAGE: Usage = { promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0 };

export function addUsage(a: Usage, b: Partial<Usage>): Usage {
  return {
    promptTokens: a.promptTokens + (b.promptTokens ?? 0),
    completionTokens: a.completionTokens + (b.completionTokens ?? 0),
    cachedTokens: a.cachedTokens + (b.cachedTokens ?? 0),
    cost: a.cost + (b.cost ?? 0),
  };
}

// ---------------------------------------------------------------- projects + Delegate board

export interface Project {
  id: string;
  name: string;
  slug: string;
  emoji: string;
  color: string;
  description: string;
  defaultModel: string | null;
  /** Who serves `defaultModel` (null: OpenRouter). */
  defaultProvider: ProviderId | null;
  autoAssign: boolean;
  supabaseRef: string | null;
  position: number;
  createdAt: number;
}

export type TaskStatus = "unassigned" | "queued" | "running" | "done" | "failed" | "cancelled";

/** A unit of delegated work on a project's board. */
export interface Task {
  id: string;
  projectId: string;
  title: string;
  body: string;
  /** Services the task touches (github, slack, notion, …), for the card's icons. */
  services: string[];
  estimateMin: number;
  /** True while the cheap model is still estimating. */
  estimating: boolean;
  status: TaskStatus;
  botId: string | null;
  position: number;
  runId: string | null;
  cost: number | null;
  summary: string | null;
  createdBy: string;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
}
