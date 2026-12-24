// Client ⇄ server wire protocol shared by the web app, the CLI and connectors.
import type {
  Approval,
  BotConfig,
  MemoryItem,
  Notification,
  RunRecord,
  Span,
  TranscriptEntry,
} from "./types";
import type { CodingEvent } from "./coding";
import type { AgentEvent } from "./adapters/agent";

/** Events pushed over the realtime WebSocket (/api/realtime). */
export type ServerEvent =
  | { type: "hello"; accountId: string; at: number }
  | { type: "message"; botId: string; entry: TranscriptEntry }
  /** The chat with you was cleared: drop every message you have for this bot. */
  | { type: "messages.cleared"; botId: string }
  /** A message left the transcript (a queued note taken back before the agent read it). */
  | { type: "message.removed"; botId: string; entryId: string }
  /** Messages waiting for a running agent's next step changed; clients refetch them. */
  | { type: "inbox.updated"; botId: string }
  | { type: "run.status"; botId: string; run: RunRecord }
  /** The reply the bot's agent is writing, so far (the whole text each time). Not stored: the finished message follows. */
  | { type: "message.draft"; botId: string; id: string; text: string }
  | { type: "run.step"; botId: string; runId: string; step: string; detail?: string }
  /** Live state of a long tool call (the whole state each time, so a missed event loses nothing). */
  | { type: "tool.progress"; botId: string; runId: string; toolCallId: string; data: unknown }
  /** A trace span started, grew or finished (the whole span each time). */
  | { type: "span"; botId: string; runId: string; span: Span }
  | { type: "approval.requested"; botId: string; approval: Approval }
  | { type: "approval.resolved"; botId: string; approval: Approval }
  | { type: "bot.updated"; bot: Partial<BotSummary> & { id: string } }
  /** A project's board changed (tasks or agents); clients refetch it. */
  | { type: "board.updated"; projectId: string }
  | { type: "bot.deleted"; botId: string }
  | { type: "memory.written"; botId: string; item: MemoryItem }
  | { type: "group.message"; groupId: string; entry: TranscriptEntry }
  /** A spec → PR task changed stage or fields; clients refetch it. */
  | { type: "coding.updated"; projectId: string; taskId: string }
  /** What a coding agent is doing (an AgentEvent, as stored). */
  | { type: "coding.event"; taskId: string; event: CodingEvent }
  /** A pipeline-v2 task committed events up to `seq`; clients fetch what's after their own seq. */
  | { type: "task.updated"; projectId: string; taskId: string; seq: number }
  /** What a v2 task's agent is doing right now (deltas included; the stored activity drops them). */
  | { type: "task.activity"; taskId: string; turnId: string; event: AgentEvent }
  /** A runner connected, disconnected or re-probed its agents. */
  | { type: "runners.updated" }
  | { type: "notification.created"; notification: Notification }
  /** Notifications marked read: these ids, or every one when `all`. */
  | { type: "notifications.read"; ids: string[]; all?: boolean; at: number }
  | { type: "pong"; at: number };

export type ClientEvent = { type: "ping" } | { type: "read"; botId: string };

export type BotStatus = "idle" | "working" | "waiting" | "error";

export interface BotSummary extends BotConfig {
  status: BotStatus;
  unread: number;
  attention: number;
  lastMessage?: { text: string; at: number } | null;
  section?: string | null;
  projectId?: string | null;
  /** Measured average spend per minute of run time (falls back to a per-model estimate). */
  costPerMin?: number;
  pinned: boolean;
  hidden: boolean;
}

export interface ApiError {
  error: string;
  detail?: string;
}

export interface SendMessageRequest {
  text: string;
  surface?: "web" | "cli" | "api";
  clientId?: string;
}

export interface SendMessageResponse {
  entry: TranscriptEntry;
  runId: string | null;
  queued: boolean;
}

export interface ApprovalDecisionRequest {
  decision: "approve" | "reject";
}

export const PROTOCOL_VERSION = 1;
