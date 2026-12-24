// The thick-server harness: executes one durable step of a run against a host store.
// The host (BotAgent Durable Object, or an in-memory store in tests) persists everything;
// the harness holds no state between steps, so any step can be retried or replayed.
import { AGENT_MCP_SERVER, AGENT_READ_TOOLS, type AgentEvent } from "../adapters/agent";
import { messageToUser } from "../ask";
import { buildContext, buildSystemPrompt, entryTokens, planCompaction, summarise, type PromptInputs } from "../context";
import { LLMError, type ChatRequest, type ChatResult, type LLM } from "../llm/base";
import { collectStream } from "../llm/sse";
import type { ServerEvent } from "../protocol";
import { approvalTtlMs, autoReview, classifyAction, hardDeny, ruleReview, type ReviewInput, type ReviewTranscript } from "../review";
import { gateWake, isHumanInitiated, isUnattended, needsGate } from "../router";
import { isTerminalRun, type RunAmend } from "../run-state";
import type {
  Approval,
  BotConfig,
  ChatMessage,
  MemoryItem,
  PermissionMode,
  ReplyTarget,
  ReviewResult,
  RunRecord,
  RunStatus,
  Span,
  ToolCall,
  TranscriptEntry,
  Usage,
  WakeEvent,
} from "../types";
import { addUsage } from "../types";
import { estimateTokens, id, safeJsonParse } from "../util";
import type { WidgetData } from "../widgets";
import { executeTool } from "./execute";
import { argSummary, clip, llmName, modelFamily, modelLabel, toolService, usageFields } from "./spans";
import type {
  ApprovalOutput,
  ContextOutput,
  DelegateOutput,
  FinishOutput,
  GateOutput,
  ModelOutput,
  ReviewOutput,
  StepInput,
  StepOutput,
  ToolDecision,
  ToolOutput,
} from "./plan";
import { CORE_TOOL_NAMES, isSensitive, MANUAL_FREE, TOOL_MAP, TOOLS, toSchemas, type ToolRuntime } from "./tools";

const RUN_OVER = "the run was stopped";

export type NewEntry = Omit<TranscriptEntry, "id" | "botId" | "createdAt"> & { createdAt?: number };

export interface HarnessStore {
  bot(): BotConfig;
  getRun(runId: string): RunRecord;
  /** Moves the stored run to a status (run-state.ts). Returns it as it now is: unchanged if the move was refused. */
  moveRun(runId: string, to: RunStatus, error?: string | null): RunRecord;
  /** Records steps, usage or loaded tools on the stored run, whatever its status. */
  amendRun(runId: string, change: RunAmend): RunRecord;
  /** Entries for a thread after the latest compaction cutoff, chronological. */
  history(thread: string): TranscriptEntry[];
  compaction(thread: string): { summary: string; cutoffId: string } | null;
  setCompaction(thread: string, summary: string, cutoffId: string): void;
  append(entry: NewEntry): TranscriptEntry;
  findToolCall(runId: string, callId: string): { call: ToolCall; entry: TranscriptEntry } | null;
  coreMemory(): MemoryItem[];
  skillsIndex(): { name: string; description: string }[];
  team(): { handle: string; name: string; role: string }[];
  /** Lines describing the account's connected services (optional). */
  connections?(): string[];
  /** The project the bot works in (optional). */
  project?(): { name: string; description: string } | null;
  /** "Your setup" lines for the system prompt (optional; setup/facts.ts). */
  setup?(): string[];
  /** Events attached to the run when it started. */
  runEvents(runId: string): WakeEvent[];
  /** Pending events on the thread that arrived mid-run; attaches them to the run. */
  takeNewEvents(runId: string, thread: string): WakeEvent[];
  markEvents(runId: string, status: "consumed" | "skipped"): void;
  createApproval(approval: Approval): void;
  getApproval(approvalId: string): Approval | null;
  updateApproval(approval: Approval): void;
  /** Whether the run still waits on a decision (a delegated agent can ask for several at once). */
  hasPendingApproval(runId: string): boolean;
  emit(event: ServerEvent): void;
  /** Deliver the final reply of a human-initiated run back to the surface it came from. */
  deliverReply(run: RunRecord, text: string, target: ReplyTarget | null | undefined): Promise<void>;
  /** Trace spans (optional): upsert by id. */
  putSpan?(span: Span): void;
  /** Drops the spans under a step (ids starting with the prefix) before that step re-runs. */
  clearSpans?(runId: string, idPrefix: string): void;
}

export interface HarnessModels {
  main: string;
  fast: string;
  review: string;
  /** Use this model for the conversation instead of the bot's own (a subscription bot's background runs). */
  override?: string;
}

/** A chat turn handed to the user's own agent (Claude Code on their runner, on their plan). */
export interface DelegateRequest {
  runId: string;
  thread: string;
  /** The messages this turn answers. */
  prompt: string;
  /** The conversation so far, for when the agent's own session can't be resumed. */
  primer: string;
  /** The bot's persona, memory and team, appended to the agent's own system prompt. */
  system: string;
  model: string | null;
  permission: PermissionMode;
}

export interface DelegateResult {
  status: "completed" | "failed" | "cancelled";
  /** The agent's final reply. */
  text: string;
  error?: string;
  usage?: { tokensIn: number; tokensOut: number; cachedTokens: number } | null;
}

export interface TurnDelegate {
  /** Whether this run's turn goes to the agent (chat messages on a subscription bot). */
  handles(run: RunRecord): boolean;
  start(req: DelegateRequest): Promise<{ jobId: string; timeoutMs: number } | { error: string }>;
  /** How the job went; cancels it first when the wait timed out. */
  end(runId: string, jobId: string, timedOut: boolean): Promise<DelegateResult>;
}

/** An agent's own tool (its shell, its file edits): decided here, run on the agent's machine. */
export interface LocalToolCall {
  id: string;
  /** The agent's tool name (Bash, Edit…). */
  name: string;
  args: Record<string, unknown>;
}

/** shipwith's tools a delegated agent gets over MCP: all of them, but for the ones it has its own of. */
export const AGENT_TOOL_NAMES = TOOLS.map((t) => t.name).filter((n) => n !== "spawn_subagent" && n !== "tool_search");

/** Those tools as MCP tool definitions. */
export function agentToolSchemas(): { name: string; description: string; inputSchema: Record<string, unknown> }[] {
  return toSchemas(AGENT_TOOL_NAMES).map((s) => ({ name: s.function.name, description: s.function.description, inputSchema: s.function.parameters }));
}

/** How long a delegated agent waits on an approval: its tool call is held open meanwhile. */
export const DELEGATED_APPROVAL_MS = 15 * 60_000;

export interface HarnessLimits {
  maxIterations: number;
  compactAtTokens: number;
  keepRecentTokens: number;
  subagentMaxIterations: number;
}

export const DEFAULT_LIMITS: HarnessLimits = {
  maxIterations: 24,
  compactAtTokens: 60_000,
  keepRecentTokens: 16_000,
  subagentMaxIterations: 12,
};

export interface HarnessDeps {
  llm: LLM;
  models: HarnessModels;
  store: HarnessStore;
  runtime: ToolRuntime;
  limits?: Partial<HarnessLimits>;
  now?: () => number;
  /** Subscription bots: where chat turns go instead of the model loop. */
  delegate?: TurnDelegate;
}

export class Harness {
  private limits: HarnessLimits;
  private now: () => number;

  constructor(private deps: HarnessDeps) {
    this.limits = { ...DEFAULT_LIMITS, ...(deps.limits ?? {}) };
    this.now = deps.now ?? (() => Date.now());
  }

  get maxIterations(): number {
    return this.limits.maxIterations;
  }

  async step(runId: string, input: StepInput): Promise<StepOutput> {
    switch (input.kind) {
      case "gate":
        return this.gate(runId);
      case "context":
        return this.context(runId);
      case "delegate":
        return input.phase === "start" ? this.delegateStart(runId) : this.delegateEnd(runId, input.jobId, input.timedOut);
      case "model":
        return this.model(runId, input.iteration, input.last);
      case "review":
        return this.review(runId, input.callId);
      case "approval":
        return this.approval(input.approvalId, input.mode);
      case "tool":
        return this.tool(runId, input.callId, input.decision, input.reason);
      case "finish":
        return this.finish(runId, input.status, input.error, input.limitHit);
    }
  }

  // ---------------------------------------------------------------- steps

  private async gate(runId: string): Promise<GateOutput> {
    const { store } = this.deps;
    const run = store.getRun(runId);
    if (isTerminalRun(run.status)) return { proceed: false, reason: `run already ${run.status}` };
    const events = store.runEvents(runId);
    if (events.length === 0) return { proceed: false, reason: "no events" };
    const root = this.span(run, this.rootSpan(run));
    let decision: GateOutput = { proceed: true, reason: "human-initiated or explicit work" };
    if (needsGate(events)) {
      const fast = this.deps.models.fast;
      const gs = this.span(run, { id: `${runId}:gate`, parentId: root?.id ?? null, kind: "llm", name: "Wake gate", detail: modelLabel(fast), service: modelFamily(fast), startedAt: this.now() });
      const d = await gateWake(this.deps.llm, fast, store.bot().role, events);
      if (d.usage) this.addUsage(run, d.usage);
      this.endSpan(run, gs, { ...usageFields(d.usage), output: clip(`${d.proceed ? "Proceed" : "Skip"}: ${d.reason}`) });
      decision = { proceed: d.proceed, reason: d.reason };
    }
    if (decision.proceed) {
      // Stopped while the gate was thinking: the run stays stopped.
      if (this.move(run, "running") !== "running") return { proceed: false, reason: `run already ${run.status}` };
      for (const e of events) this.appendWake(e);
      store.emit({ type: "run.status", botId: run.botId, run });
    }
    return decision;
  }

  private async context(runId: string): Promise<ContextOutput> {
    const { store } = this.deps;
    const run = store.getRun(runId);
    if (isTerminalRun(run.status)) return { compacted: false };
    // The agent keeps its own context (its resumed session), so there's nothing to compact for it.
    if (this.deps.delegate?.handles(run)) return { compacted: false, delegate: true };
    const bot = store.bot();
    const entries = store.history(run.thread);
    const cut = planCompaction(entries, this.limits.compactAtTokens, this.limits.keepRecentTokens);
    if (cut <= 0) return { compacted: false };
    const prev = store.compaction(run.thread)?.summary ?? null;
    const fast = this.deps.models.fast;
    const cs = this.span(run, { id: `${runId}:context`, parentId: `${runId}:root`, kind: "llm", name: "Compact context", detail: modelLabel(fast), service: modelFamily(fast), startedAt: this.now(), input: `${cut} earlier messages` });
    const { summary, usage } = await summarise(this.deps.llm, fast, entries.slice(0, cut), prev, bot.timezone);
    this.endSpan(run, cs, { ...usageFields(usage), output: clip(summary) });
    store.setCompaction(run.thread, summary, entries[cut - 1].id);
    this.addUsage(run, usage);
    store.emit({ type: "run.step", botId: run.botId, runId, step: "compacted", detail: `${cut} entries summarised` });
    await this.compactionNote(run, entries, cut, prev, summary);
    return { compacted: true };
  }

  /**
   * Compaction is the moment to show the person their context: a UI-only note (never sent to the
   * model) with a Context Map of what's in memory now and the history tokens before and after.
   */
  private async compactionNote(run: RunRecord, entries: TranscriptEntry[], cut: number, prev: string | null, summary: string): Promise<void> {
    const { store, runtime } = this.deps;
    const before = entries.reduce((n, e) => n + entryTokens(e), estimateTokens(prev ?? ""));
    const after = entries.slice(cut).reduce((n, e) => n + entryTokens(e), estimateTokens(summary));
    let data: WidgetData = { kind: "widget", widget: "context", props: {} };
    try {
      if (runtime.showWidget) data = (await runtime.showWidget("context", {})).data;
    } catch {
      // The note still says what happened; the map can be opened from there.
    }
    const entry = store.append({
      runId: run.id,
      thread: run.thread,
      kind: "system_note",
      role: "user",
      text: `Earlier messages were summarised to keep the conversation within the context window (${cut} messages, ~${Math.round(before / 1000)}k → ~${Math.round(after / 1000)}k tokens).`,
      visible: true,
      surface: "system",
      data: { ...data, reason: "compaction", tokens: { before, after } } satisfies WidgetData,
    });
    store.emit({ type: "message", botId: run.botId, entry });
  }

  private async model(runId: string, iteration: number, last: boolean): Promise<ModelOutput> {
    const { store, llm } = this.deps;
    const run = store.getRun(runId);
    if (isTerminalRun(run.status)) return { toolCalls: [], cancelled: true };
    const bot = store.bot();

    if (iteration > 0) {
      for (const e of store.takeNewEvents(runId, run.thread)) this.appendWake(e);
    }

    const messages = this.buildMessages(run, bot);
    const tools = toSchemas([...CORE_TOOL_NAMES, ...run.loadedTools]);
    store.emit({ type: "run.step", botId: run.botId, runId, step: "thinking" });
    const model = this.chatModel();
    const ms = this.span(run, {
      id: `${runId}:model:${iteration}`,
      parentId: `${runId}:root`,
      kind: "llm",
      name: "Model call",
      detail: modelLabel(model),
      service: modelFamily(model),
      startedAt: this.now(),
      input: iteration === 0 ? clip(this.latestRequest(run.thread)) : undefined,
    });
    let res: Awaited<ReturnType<LLM["chat"]>>;
    try {
      res = await this.reply(run, `${runId}:${iteration}`, {
        model,
        messages: messages.messages,
        cacheBreakpoints: messages.cacheBreakpoints,
        tools,
        toolChoice: last ? "none" : "auto",
        maxTokens: 4096,
      });
    } catch (err) {
      this.endSpan(run, ms, { status: "failed", error: clip((err as Error).message, 300) });
      throw err;
    }

    const calls = last ? [] : res.toolCalls.filter((c) => c.function.name);
    this.endSpan(run, ms, {
      name: llmName(res.content, calls),
      ...usageFields(res.usage),
      output: clip(res.content || calls.map((c) => `${c.function.name}(${argSummary(safeJsonParse(c.function.arguments, null))})`).join(", ")),
    });
    this.amend(run, (r) => ({ steps: r.steps + 1, usage: addUsage(r.usage, res.usage) }));
    // Stopped while the model was answering: count what it cost, but don't post it or act on it.
    if (isTerminalRun(run.status)) return { toolCalls: [], cancelled: true };
    const human = isHumanInitiated(run.primaryKind);
    const hasSend = calls.some((c) => messageToUser(c) !== null);
    const entry = store.append({
      runId,
      thread: run.thread,
      kind: calls.length ? "tool_call" : "assistant",
      role: "assistant",
      text: res.content ?? "",
      toolCalls: calls.length ? calls : null,
      visible: (human && !!res.content?.trim()) || hasSend,
      author: bot.handle,
      surface: "system",
    });
    store.emit({ type: "message", botId: run.botId, entry });
    return { toolCalls: calls.map((c) => ({ id: c.id, name: c.function.name })) };
  }

  /**
   * The bot's permission mode applied to one of its tool calls.
   * - Manual: every tool call waits for you, except replying to you.
   * - Auto (and Plan, which also proposes a plan first): Auto Review. Changeless tools and workspace
   *   edits run, known-harmful actions ask, and the classifier decides the rest; harmful asks.
   * - Bypass: never asks.
   * In every mode a catastrophic command (rm -rf /, piping a download into a shell) never runs.
   */
  private async review(runId: string, callId: string): Promise<ReviewOutput> {
    const { store } = this.deps;
    const run = store.getRun(runId);
    if (isTerminalRun(run.status)) return { verdict: "deny", reason: RUN_OVER };
    const found = store.findToolCall(runId, callId);
    if (!found) return { verdict: "deny", reason: "tool call not found" };
    const name = found.call.function.name;
    const args = safeJsonParse<Record<string, unknown> | null>(found.call.function.arguments, null);
    if (!args || !TOOL_MAP.has(name)) return { verdict: "allow", reason: "invalid call; tool step will report the error" };
    const mode = store.bot().permission ?? "auto";
    const unattended = isUnattended(run.primaryKind);
    const sensitive = isSensitive(name, args);
    const denied = sensitive ? hardDeny(args) : null;
    if (denied) return { verdict: "deny", reason: `rule: ${denied}` };
    if (mode === "manual") return MANUAL_FREE.has(name) ? { verdict: "allow", reason: "manual: replying to you" } : this.ask(run, callId, name, args, "Manual mode asks before every tool call.", unattended, "manual");
    if (mode === "bypass") return { verdict: "allow", reason: "bypass mode" };
    const input: ReviewInput = { tool: name, args, sensitive, botRole: store.bot().role, request: this.latestRequest(run.thread), unattended, transcript: this.reviewTranscript(run, callId) };
    const result = ruleReview(input) ?? (await this.classify(run, callId, input));
    if (result.verdict === "ask") return this.ask(run, callId, name, args, result.reason, unattended, "auto");
    return { verdict: result.verdict, reason: `${result.by}: ${result.reason}` };
  }

  /** Auto Review's classifier on one action, shown as a step and traced with what it cost. */
  private async classify(run: RunRecord, callId: string, input: ReviewInput): Promise<ReviewResult> {
    const { store } = this.deps;
    store.emit({ type: "run.step", botId: run.botId, runId: run.id, step: "reviewing", detail: input.tool });
    const started = this.now();
    const result = await classifyAction(this.deps.llm, this.deps.models.review, input);
    if (result.usage) {
      this.addUsage(run, result.usage);
      const m = this.deps.models.review;
      this.span(run, { id: `${run.id}:review:${callId}`, parentId: `${run.id}:root`, kind: "llm", name: "Auto review", detail: modelLabel(m), service: modelFamily(m), startedAt: started, endedAt: this.now(), status: "done", ...usageFields(result.usage), input: clip(`${input.tool} ${JSON.stringify(input.args)}`, 300), output: clip(`${result.verdict}: ${result.reason}`) });
    }
    return result;
  }

  /**
   * What the classifier reads besides the action: your messages (and, for background work, what
   * woke the agent) and the actions this run already took. Never tool output or the agent's prose.
   */
  private reviewTranscript(run: RunRecord, callId: string): ReviewTranscript {
    const { store } = this.deps;
    const history = store.history(run.thread);
    const user = history.filter((e) => e.kind === "user" && e.text).map((e) => e.text);
    if (!isHumanInitiated(run.primaryKind)) for (const e of store.runEvents(run.id)) if (e.text && !user.includes(e.text)) user.push(e.text);
    const actions = history
      .filter((e) => e.runId === run.id && e.toolCalls?.length)
      .flatMap((e) => e.toolCalls ?? [])
      .filter((c) => c.id !== callId)
      .map((c) => `${c.function.name} ${c.function.arguments}`);
    return { user: user.slice(-6), actions };
  }

  /** Park the run on a human decision. */
  private ask(run: RunRecord, callId: string, name: string, args: Record<string, unknown>, reason: string, unattended: boolean, by: Approval["by"]): ReviewOutput {
    const { store } = this.deps;
    const runId = run.id;
    // Stopped while Auto Review was reading: nobody should be asked about a run that's over.
    if (this.move(run, "waiting_approval") !== "waiting_approval") return { verdict: "deny", reason: RUN_OVER };
    // A delegated agent holds its tool call open while it waits, so its approvals can't wait a day.
    const ttl = this.deps.delegate?.handles(run) ? DELEGATED_APPROVAL_MS : approvalTtlMs(unattended);
    const approval: Approval = {
      id: id("apr"),
      botId: run.botId,
      runId,
      toolCallId: callId,
      tool: name,
      args: args as Approval["args"],
      reason,
      by,
      unattended,
      status: "pending",
      createdAt: this.now(),
      expiresAt: this.now() + ttl,
    };
    store.createApproval(approval);
    store.emit({ type: "approval.requested", botId: run.botId, approval });
    store.emit({ type: "run.status", botId: run.botId, run });
    return { verdict: "ask", reason, approvalId: approval.id, timeoutMs: ttl };
  }

  private async approval(approvalId: string, mode: "check" | "expire"): Promise<ApprovalOutput> {
    const { store } = this.deps;
    const a = store.getApproval(approvalId);
    if (!a) return { status: "expired" };
    if (mode === "expire" && a.status === "pending") {
      a.status = "expired";
      a.resolvedAt = this.now();
      store.updateApproval(a);
      store.emit({ type: "approval.resolved", botId: a.botId, approval: a });
    }
    if (a.status !== "pending") {
      const run = store.getRun(a.runId);
      if (run.status === "waiting_approval" && !store.hasPendingApproval(a.runId)) {
        this.move(run, "running");
        store.emit({ type: "run.status", botId: run.botId, run });
      }
    }
    return { status: a.status };
  }

  private async tool(runId: string, callId: string, decision: string, reason?: string): Promise<ToolOutput> {
    const { ok, endsTurn } = await this.runTool(runId, callId, decision, reason);
    return { ok, ...(endsTurn ? { endsTurn } : {}) };
  }

  private async runTool(runId: string, callId: string, decision: string, reason?: string): Promise<{ ok: boolean; output: string; endsTurn?: boolean }> {
    const { store, runtime } = this.deps;
    const run = store.getRun(runId);
    const found = store.findToolCall(runId, callId);
    if (!found) return { ok: false, output: "Tool call not found." };
    const name = found.call.function.name;
    let output: string;
    let ok = false;
    let data: unknown;
    let ran = false;
    let endsTurn: boolean | undefined;

    const args = safeJsonParse<Record<string, unknown> | null>(found.call.function.arguments, null);
    if (isTerminalRun(run.status)) output = notExecuted("deny", RUN_OVER);
    else if (decision === "deny" || decision === "rejected" || decision === "expired") output = notExecuted(decision, reason);
    else if (!args) output = `Invalid JSON arguments for ${name}.`;
    else if (!TOOL_MAP.has(name)) output = `Unknown tool "${name}".`;
    else if (!CORE_TOOL_NAMES.includes(name) && !run.loadedTools.includes(name))
      output = `Tool "${name}" is not loaded. Call tool_search first.`;
    else {
      store.emit({ type: "run.step", botId: run.botId, runId, step: "tool", detail: name });
      ran = true;
      const spanId = `${runId}:tool:${callId}`;
      store.clearSpans?.(runId, `${spanId}:`); // a retried step re-runs its sub-agent from scratch
      const model = this.chatModel();
      const ts =
        name === "spawn_subagent"
          ? this.span(run, { id: spanId, parentId: `${runId}:root`, kind: "agent", name: "Sub-agent", detail: modelLabel(model), service: modelFamily(model), startedAt: this.now(), input: clip(args.task) })
          : this.span(run, { id: spanId, parentId: `${runId}:root`, kind: "tool", name, detail: argSummary(args), service: toolService(name), startedAt: this.now(), input: clip(args) });
      if (name === "spawn_subagent") {
        const r = await this.runSubagent(run, String(args.task ?? ""), spanId);
        output = r;
        ok = true;
      } else {
        const res = await executeTool(name, args, runtime, run.loadedTools, {
          callId,
          progress: (d) => store.emit({ type: "tool.progress", botId: run.botId, runId, toolCallId: callId, data: d }),
        });
        output = res.output;
        ok = res.ok;
        data = res.data;
        endsTurn = res.endsTurn;
        if (res.loadTools?.length) {
          const load = res.loadTools;
          this.amend(run, (r) => ({ loadedTools: [...new Set([...r.loadedTools, ...load])] }));
        }
      }
      this.endSpan(run, ts, { status: ok ? "done" : "failed", output: clip(output), ...(ok ? {} : { error: clip(output.split("\n")[0], 240) }) });
    }
    if (!ran) {
      // Not executed (denied, rejected, expired, invalid): still a point on the trace.
      const at = this.now();
      this.span(run, { id: `${runId}:tool:${callId}`, parentId: `${runId}:root`, kind: "tool", name, detail: argSummary(args), service: toolService(name), startedAt: at, endedAt: at, status: "cancelled", output: clip(output) });
    }

    const entry = store.append({
      runId,
      thread: run.thread,
      kind: "tool_result",
      role: "tool",
      text: output,
      toolCallId: callId,
      toolName: name,
      visible: false,
      surface: "system",
      ...(data === undefined ? {} : { data }),
    });
    store.emit({ type: "message", botId: run.botId, entry });
    return { ok, output, endsTurn };
  }

  private async finish(runId: string, status: "completed" | "skipped" | "failed" | "cancelled", error?: string, limitHit?: boolean): Promise<FinishOutput> {
    const { store } = this.deps;
    const run = store.getRun(runId);
    if (isTerminalRun(run.status)) return { status: run.status }; // already finished (idempotent)

    const human = isHumanInitiated(run.primaryKind);

    if (status === "completed" && human) {
      const history = store.history(run.thread).filter((e) => e.runId === runId);
      const lastText = [...history].reverse().find((e) => e.kind === "assistant" && e.text.trim());
      const sentToUser = history.some((e) => e.toolCalls?.some((c) => messageToUser(c) !== null));
      if (lastText) await store.deliverReply(run, lastText.text, run.replyTo);
      else if (!sentToUser && limitHit) {
        const note = "I ran out of steps before finishing. Tell me to continue and I'll pick up where I left off.";
        const entry = store.append({ runId, thread: run.thread, kind: "assistant", role: "assistant", text: note, visible: true, author: store.bot().handle, surface: "system" });
        store.emit({ type: "message", botId: run.botId, entry });
        await store.deliverReply(run, note, run.replyTo);
      }
    }
    if (status === "failed" && human) {
      const note = `Something went wrong while working on that: ${error ?? "unknown error"}`;
      const entry = store.append({ runId, thread: run.thread, kind: "system_note", role: "user", text: note, visible: true, surface: "system" });
      store.emit({ type: "message", botId: run.botId, entry });
      await store.deliverReply(run, note, run.replyTo).catch(() => {});
    }

    // Stopped while the reply was going out: Stop has already closed the run.
    if (this.move(run, status, error) !== status) return { status: run.status };
    this.span(run, { ...this.rootSpan(run), endedAt: run.endedAt, status: status === "failed" ? "failed" : status === "cancelled" ? "cancelled" : "done", ...(error ? { error: clip(error, 300) } : {}) });
    store.markEvents(runId, status === "skipped" ? "skipped" : "consumed");
    store.emit({ type: "run.status", botId: run.botId, run });
    return { status };
  }

  // ---------------------------------------------------------------- delegated turns

  /** Hands the turn to the user's own agent, with the bot's persona and the conversation so far. */
  private async delegateStart(runId: string): Promise<DelegateOutput> {
    const { store, delegate } = this.deps;
    const run = store.getRun(runId);
    if (!delegate) return { jobId: null, error: "This bot has no agent to hand its turn to" };
    if (isTerminalRun(run.status)) return { jobId: null, error: RUN_OVER };
    const bot = store.bot();
    // Every tool is loaded up front: the agent sees the whole list over MCP (it has its own tool search).
    this.amend(run, () => ({ loadedTools: AGENT_TOOL_NAMES.filter((n) => !CORE_TOOL_NAMES.includes(n)) }));
    const system = buildSystemPrompt({ ...this.promptInputs(bot), delegated: true });
    const prompt = store
      .runEvents(runId)
      .map((e) => e.text.trim())
      .filter(Boolean)
      .join("\n\n");
    store.emit({ type: "run.step", botId: run.botId, runId, step: "thinking" });
    const r = await delegate.start({ runId, thread: run.thread, prompt, primer: this.primer(run), system, model: bot.model || null, permission: bot.permission ?? "auto" });
    if ("error" in r) return { jobId: null, error: r.error };
    return { jobId: r.jobId, timeoutMs: r.timeoutMs };
  }

  /** Records how the agent's turn went: its usage (on the user's plan, so no cost) and its reply. */
  private async delegateEnd(runId: string, jobId: string, timedOut: boolean): Promise<DelegateOutput> {
    const { store, delegate } = this.deps;
    const run = store.getRun(runId);
    const r: DelegateResult = delegate ? await delegate.end(runId, jobId, timedOut) : { status: "failed", text: "", error: "This bot has no agent" };
    // Steps as for a model turn: one per tool call (counted as they came), plus the reply.
    if (r.status === "completed") this.amend(run, (c) => ({ steps: c.steps + 1 }));
    if (r.usage) this.addUsage(run, { promptTokens: r.usage.tokensIn, completionTokens: r.usage.tokensOut, cachedTokens: r.usage.cachedTokens, cost: 0 });
    // Stopped while the agent was wrapping up: count what it used, but don't post it.
    if (isTerminalRun(run.status)) return { status: "cancelled" };
    const replied = store.history(run.thread).some((e) => e.runId === runId && e.kind === "assistant" && e.text.trim());
    if (r.status === "completed" && !replied && r.text.trim()) {
      const entry = store.append({ runId, thread: run.thread, kind: "assistant", role: "assistant", text: r.text.trim(), visible: true, author: store.bot().handle, surface: "system" });
      store.emit({ type: "message", botId: run.botId, entry });
    }
    return { status: r.status, ...(r.error ? { error: r.error } : {}) };
  }

  /** The conversation before this run, for an agent whose own session can't be resumed. */
  private primer(run: RunRecord): string {
    const { store } = this.deps;
    const summary = store.compaction(run.thread)?.summary;
    // The messages this turn answers are its prompt, not its history.
    const own = new Set(store.runEvents(run.id).map((e) => e.meta?.entryId));
    const lines = store
      .history(run.thread)
      .filter((e) => e.runId !== run.id && !own.has(e.id) && e.visible && (e.kind === "user" || e.kind === "assistant") && e.text.trim())
      .slice(-30)
      .map((e) => `${e.kind === "user" ? "User" : "You"}: ${e.text.trim()}`);
    const text = [summary ? `Summary of earlier messages: ${summary}` : "", ...lines].filter(Boolean).join("\n\n");
    return text.length > 12_000 ? `…${text.slice(-12_000)}` : text;
  }

  /**
   * What the delegated agent did, as it happens: its replies become chat messages and its own
   * tools (shell, file edits) show as tool calls. shipwith's tools are recorded by agentToolCall.
   */
  agentEvent(runId: string, e: AgentEvent): void {
    const { store } = this.deps;
    const run = store.getRun(runId);
    if (run.endedAt) return;
    if (e.type === "message.updated" && e.done && e.text.trim()) {
      const entry = store.append({ runId, thread: run.thread, kind: "assistant", role: "assistant", text: e.text.trim(), visible: true, author: store.bot().handle, surface: "system" });
      store.emit({ type: "message", botId: run.botId, entry });
    } else if (e.type === "item.updated" && !e.name.startsWith(`mcp__${AGENT_MCP_SERVER}__`)) {
      const key = e.kind === "command" ? "command" : e.kind === "file_change" ? "file_path" : "detail";
      const call: LocalToolCall = { id: e.id, name: e.name, args: e.detail ? { [key]: e.detail } : {} };
      if (e.status === "running") {
        this.recordAgentCall(run, call);
        store.emit({ type: "run.step", botId: run.botId, runId, step: "tool", detail: e.name });
      } else this.recordAgentResult(run, call, e.output ?? "", e.status === "done");
    }
  }

  /**
   * A tool call from the delegated agent, over MCP. shipwith's own tools are reviewed and run here,
   * exactly like the model's; the agent's local tools (`local`: its shell, its file edits) are only
   * decided here, under the bot's permission mode, and run on the agent's machine.
   */
  async agentToolCall(
    runId: string,
    call: LocalToolCall,
    local: boolean,
    wait: (approvalId: string, timeoutMs: number) => Promise<ToolDecision>,
  ): Promise<{ decision: ToolDecision; ok: boolean; output: string }> {
    const { store } = this.deps;
    const run = store.getRun(runId);
    if (run.endedAt) return { decision: "deny", ok: false, output: "This turn is already over." };
    this.recordAgentCall(run, call);
    const review = local ? await this.reviewLocal(run, call) : await this.review(runId, call.id);
    let decision: ToolDecision = review.verdict === "allow" ? "allow" : "deny";
    if (review.verdict === "ask" && review.approvalId) {
      decision = await wait(review.approvalId, review.timeoutMs ?? DELEGATED_APPROVAL_MS);
      await this.approval(review.approvalId, decision === "expired" ? "expire" : "check");
    }
    if (!local) return { decision, ...(await this.runTool(runId, call.id, decision, review.reason)) };
    const allowed = decision === "allow" || decision === "approved";
    const output = allowed ? "" : notExecuted(decision as "deny" | "rejected" | "expired", review.reason);
    if (!allowed) this.recordAgentResult(store.getRun(runId), call, output, false);
    return { decision, ok: allowed, output };
  }

  /** The bot's permission mode applied to the agent's own tools. Auto: Auto Review decides. */
  private async reviewLocal(run: RunRecord, call: LocalToolCall): Promise<ReviewOutput> {
    const { store } = this.deps;
    const mode = store.bot().permission ?? "auto";
    if (AGENT_READ_TOOLS.includes(call.name)) return { verdict: "allow", reason: "read-only" };
    if (mode === "bypass") return { verdict: "allow", reason: "bypass mode" };
    if (mode === "plan") return { verdict: "deny", reason: "plan mode: nothing on your machine changes" };
    if (mode === "manual") return this.ask(run, call.id, call.name, call.args, "Manual mode asks before every change on your machine.", false, "manual");
    // A local Bash command reviews as the shell tool, so the shell rules (catastrophic, harmful, safe reads) apply.
    const input: ReviewInput = {
      tool: call.name === "Bash" ? "shell" : `${call.name} (on the user's machine)`,
      args: call.args,
      sensitive: true,
      botRole: store.bot().role,
      request: this.latestRequest(run.thread),
      unattended: false,
      transcript: this.reviewTranscript(run, call.id),
    };
    const result = ruleReview(input) ?? (await this.classify(run, call.id, input));
    if (result.verdict === "ask") return this.ask(run, call.id, call.name, call.args, result.reason, false, "auto");
    return { verdict: result.verdict, reason: `${result.by}: ${result.reason}` };
  }

  /** A tool call entry (and trace span) for the agent's call, once per call id. */
  private recordAgentCall(run: RunRecord, call: LocalToolCall): void {
    const { store } = this.deps;
    if (store.findToolCall(run.id, call.id)) return;
    this.amend(run, (r) => ({ steps: r.steps + 1 }));
    const toolCall: ToolCall = { id: call.id, type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } };
    const entry = store.append({ runId: run.id, thread: run.thread, kind: "tool_call", role: "assistant", text: "", toolCalls: [toolCall], visible: false, author: store.bot().handle, surface: "system" });
    store.emit({ type: "message", botId: run.botId, entry });
    this.span(run, { id: `${run.id}:tool:${call.id}`, parentId: `${run.id}:root`, kind: "tool", name: call.name, detail: argSummary(call.args), service: toolService(call.name === "Bash" ? "shell" : call.name), startedAt: entry.createdAt, input: clip(call.args) });
  }

  /** The result of the agent's own tool, once per call id. */
  private recordAgentResult(run: RunRecord, call: LocalToolCall, output: string, ok: boolean): void {
    const { store } = this.deps;
    this.recordAgentCall(run, call);
    if (store.history(run.thread).some((e) => e.kind === "tool_result" && e.toolCallId === call.id)) return;
    const found = store.findToolCall(run.id, call.id);
    const entry = store.append({ runId: run.id, thread: run.thread, kind: "tool_result", role: "tool", text: output, toolCallId: call.id, toolName: call.name, visible: false, surface: "system" });
    store.emit({ type: "message", botId: run.botId, entry });
    const startedAt = found?.entry.createdAt ?? this.now();
    this.span(run, { id: `${run.id}:tool:${call.id}`, parentId: `${run.id}:root`, kind: "tool", name: call.name, detail: argSummary(found ? safeJsonParse(found.call.function.arguments, null) : call.args), service: toolService(call.name === "Bash" ? "shell" : call.name), startedAt, endedAt: this.now(), status: ok ? "done" : "failed", output: clip(output), ...(ok ? {} : { error: clip(output.split("\n")[0], 240) }) });
  }

  // ---------------------------------------------------------------- helpers

  /** The conversation's model: the bot's own, unless the host overrides it (background runs). */
  private chatModel(): string {
    return this.deps.models.override ?? (this.deps.store.bot().model || this.deps.models.main);
  }

  private appendWake(e: WakeEvent): void {
    const { store } = this.deps;
    // Human messages are written to the transcript the moment they arrive (so every
    // surface shows them immediately); only background wakes are materialised here.
    if (e.meta && typeof e.meta.entryId === "string") return;
    const entry = store.append({
      runId: e.runId ?? null,
      thread: e.thread,
      kind: "user",
      role: "user",
      text: e.text,
      author: e.author ?? null,
      surface: e.surface,
      visible: e.kind === "user_message",
      wake: { kind: e.kind, surface: e.surface, at: e.receivedAt, author: e.author },
      createdAt: e.receivedAt,
    });
    store.emit({ type: "message", botId: e.botId, entry });
  }

  /**
   * The model's turn. When someone is waiting in the chat and the provider can stream, the reply
   * shows there as it's written (`message.draft`, under `draftId`); the stored message replaces it.
   */
  private async reply(run: RunRecord, draftId: string, req: ChatRequest): Promise<ChatResult> {
    const { store, llm } = this.deps;
    if (!llm.stream || run.thread !== "dm" || !isHumanInitiated(run.primaryKind)) return llm.chat(req);
    let text = "";
    let nextAt = 0;
    let started = false;
    try {
      return await collectStream(llm.stream(req), req.model, (d) => {
        started = true;
        if (d.type !== "text") return;
        text += d.text;
        const now = this.now();
        // Each draft is the whole text so far, so a long reply sends them further apart.
        if (now < nextAt || !text.trim() || isTerminalRun(store.getRun(run.id).status)) return;
        nextAt = now + 100 + text.length / 40;
        store.emit({ type: "message.draft", botId: run.botId, id: draftId, text });
      });
    } catch (err) {
      // A stream that broke off, or a server that can't stream: ask again for the whole reply.
      if (!started && err instanceof LLMError && (err.retryable || [401, 402, 403].includes(err.status))) throw err;
      return llm.chat(req);
    }
  }

  /** What the system prompt is built from, for a model turn or a delegated one. */
  promptInputs(bot: BotConfig): PromptInputs {
    const { store } = this.deps;
    return { bot, coreMemory: store.coreMemory(), skills: store.skillsIndex(), team: store.team(), connections: store.connections?.() ?? [], project: store.project?.() ?? null, setup: store.setup?.() ?? [] };
  }

  private buildMessages(run: RunRecord, bot: BotConfig) {
    const { store } = this.deps;
    const system = buildSystemPrompt(this.promptInputs(bot));
    const comp = store.compaction(run.thread);
    let history = store.history(run.thread);
    if (comp) {
      history = [
        {
          id: "summary",
          botId: bot.id,
          thread: run.thread,
          kind: "summary",
          role: "user",
          text: comp.summary,
          visible: false,
          createdAt: 0,
        },
        ...history,
      ];
    }
    return buildContext(system, history, bot.timezone);
  }

  private latestRequest(thread: string): string {
    const h = this.deps.store.history(thread);
    for (let i = h.length - 1; i >= 0; i--) if (h[i].kind === "user") return h[i].text;
    return "";
  }

  /** The run itself: the top of its trace. Agent spans add up their children's cost. */
  private rootSpan(run: RunRecord): Omit<Span, "runId" | "tokensIn" | "tokensOut" | "cost" | "endedAt" | "status"> {
    const bot = this.deps.store.bot();
    const model = this.chatModel();
    const input = clip(this.deps.store.runEvents(run.id).map((e) => e.text).join("\n"));
    return { id: `${run.id}:root`, parentId: null, kind: "agent", name: bot.name, detail: modelLabel(model), service: modelFamily(model), startedAt: run.startedAt, ...(input ? { input } : {}) };
  }

  /** Records or updates a span and pushes it live. A no-op for hosts that don't store spans. */
  private span(run: RunRecord, s: Omit<Span, "runId" | "tokensIn" | "tokensOut" | "cost" | "endedAt" | "status"> & Partial<Span>): Span | null {
    const { store } = this.deps;
    if (!store.putSpan) return null;
    const span: Span = { runId: run.id, tokensIn: 0, tokensOut: 0, cost: 0, endedAt: null, status: "running", ...s };
    store.putSpan(span);
    store.emit({ type: "span", botId: run.botId, runId: run.id, span });
    return span;
  }

  private endSpan(run: RunRecord, span: Span | null, patch: Partial<Span>): void {
    if (span) this.span(run, { ...span, endedAt: this.now(), status: "done", ...patch });
  }

  private addUsage(run: RunRecord, usage: Partial<Usage>): void {
    this.amend(run, (r) => ({ usage: addUsage(r.usage, usage) }));
  }

  /** Records a change on the stored run and brings this step's copy up to date (its status too). */
  private amend(run: RunRecord, change: RunAmend): void {
    Object.assign(run, this.deps.store.amendRun(run.id, change));
  }

  /** Moves the stored run and brings this step's copy up to date. Returns the status it really has now. */
  private move(run: RunRecord, to: RunStatus, error?: string | null): RunStatus {
    Object.assign(run, this.deps.store.moveRun(run.id, to, error));
    return run.status;
  }

  /** Sub-agent: fresh context, same tools minus parent-only ones, non-durable inner loop. */
  private async runSubagent(run: RunRecord, task: string, spanId: string): Promise<string> {
    const { store, llm, runtime } = this.deps;
    const bot = store.bot();
    if (!task.trim()) return "spawn_subagent needs a task.";
    const loaded: string[] = run.loadedTools.filter((t) => !TOOL_MAP.get(t)?.parentOnly);
    const messages: ChatMessage[] = [
      { role: "system", content: buildSystemPrompt({ bot, coreMemory: store.coreMemory(), skills: store.skillsIndex(), team: [], subagent: true }) },
      { role: "user", content: task },
    ];
    const model = this.chatModel();
    for (let i = 0; i < this.limits.subagentMaxIterations; i++) {
      const last = i === this.limits.subagentMaxIterations - 1;
      const ms = this.span(run, { id: `${spanId}:sub:${i}`, parentId: spanId, kind: "llm", name: "Model call", detail: modelLabel(model), service: modelFamily(model), startedAt: this.now(), input: i === 0 ? clip(task) : undefined });
      let res: Awaited<ReturnType<LLM["chat"]>>;
      try {
        res = await llm.chat({
          model,
          messages,
          tools: toSchemas([...CORE_TOOL_NAMES, ...loaded], { subagent: true }),
          toolChoice: last ? "none" : "auto",
          maxTokens: 4096,
          cacheBreakpoints: [0],
        });
      } catch (err) {
        this.endSpan(run, ms, { status: "failed", error: clip((err as Error).message, 300) });
        throw err;
      }
      this.addUsage(run, res.usage);
      const calls = last ? [] : res.toolCalls;
      this.endSpan(run, ms, { name: llmName(res.content, calls), ...usageFields(res.usage), output: clip(res.content || calls.map((c) => c.function.name).join(", ")) });
      messages.push({ role: "assistant", content: res.content || (calls.length ? null : ""), ...(calls.length ? { tool_calls: calls } : {}) });
      if (calls.length === 0) return `Sub-agent report:\n${res.content || "(no report)"}`;
      for (const c of calls) {
        const name = c.function.name;
        const args = safeJsonParse<Record<string, unknown> | null>(c.function.arguments, null);
        const ts = this.span(run, { id: `${spanId}:sub:${i}:${c.id}`, parentId: spanId, kind: "tool", name, detail: argSummary(args), service: toolService(name), startedAt: this.now(), input: clip(args) });
        let toolOk = true;
        let out: string;
        if (!args) [out, toolOk] = ["Invalid JSON arguments.", false];
        else if (TOOL_MAP.get(name)?.parentOnly) [out, toolOk] = [`${name} is not available to sub-agents.`, false];
        else {
          let allowed = true;
          if (isSensitive(name, args)) {
            const r = await autoReview(llm, this.deps.models.review, {
              tool: name,
              args,
              sensitive: true,
              botRole: bot.role,
              request: task,
              unattended: true,
            });
            if (r.usage) {
              this.addUsage(run, r.usage);
              const rm = this.deps.models.review;
              const at = this.now();
              this.span(run, { id: `${spanId}:sub:${i}:${c.id}:review`, parentId: spanId, kind: "llm", name: "Auto review", detail: modelLabel(rm), service: modelFamily(rm), startedAt: at, endedAt: at, status: "done", ...usageFields(r.usage), output: clip(`${r.verdict}: ${r.reason}`) });
            }
            if (r.verdict !== "allow") {
              allowed = false;
              toolOk = false;
              out = `Not executed (${r.verdict}: ${r.reason}). Sub-agents cannot request approval; report this to the parent.`;
            }
          }
          if (allowed) {
            const res2 = await executeTool(name, args, runtime, loaded);
            out = res2.output;
            toolOk = res2.ok;
            for (const t of res2.loadTools ?? []) if (!loaded.includes(t) && !TOOL_MAP.get(t)?.parentOnly) loaded.push(t);
          }
        }
        this.endSpan(run, ts, { status: toolOk ? "done" : "failed", output: clip(out!), ...(toolOk ? {} : { error: clip(out!.split("\n")[0], 240) }) });
        messages.push({ role: "tool", tool_call_id: c.id, content: out! });
      }
      store.emit({ type: "run.step", botId: run.botId, runId: run.id, step: "subagent", detail: `iteration ${i + 1}` });
    }
    return "Sub-agent stopped at its step limit without a final report.";
  }
}

/** What a tool call that didn't run returns, so the model (or agent) knows why. */
function notExecuted(decision: "deny" | "rejected" | "expired", reason?: string): string {
  if (decision === "deny") return `Not executed — Auto Review denied this action (${reason ?? "policy"}).`;
  if (decision === "rejected") return "Not executed — your human rejected this action. Do not retry it; adapt or ask them what they want instead.";
  return "Not executed — the approval request expired without an answer. Continue without it, and mention it to the human if it matters.";
}
