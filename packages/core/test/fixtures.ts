// Test fixtures: an in-memory HarnessStore and a scripted LLM.
import { askText } from "../src/ask";
import type { ChatRequest, ChatResult, LLM } from "../src/llm/openrouter";
import type { HarnessStore, NewEntry } from "../src/harness/harness";
import type { Computer, ToolRuntime } from "../src/harness/tools";
import type { ServerEvent } from "../src/protocol";
import { advanceRun, amendRun, type RunAmend } from "../src/run-state";
import type { Approval, BotConfig, MemoryItem, RunRecord, RunStatus, Span, TranscriptEntry, WakeEvent } from "../src/types";
import { EMPTY_USAGE } from "../src/types";
import { id } from "../src/util";

export type Script = (req: ChatRequest, n: number) => Partial<ChatResult>;

export class ScriptedLLM implements LLM {
  calls: ChatRequest[] = [];
  constructor(private script: Script) {}
  async chat(req: ChatRequest): Promise<ChatResult> {
    this.calls.push(req);
    const r = this.script(req, this.calls.length - 1);
    return {
      content: r.content ?? "",
      toolCalls: r.toolCalls ?? [],
      finishReason: "stop",
      model: req.model,
      usage: r.usage ?? { promptTokens: 100, completionTokens: 20, cachedTokens: 0, cost: 0.001 },
    };
  }
}

export function call(name: string, args: Record<string, unknown>, callId = id("call")) {
  return { id: callId, type: "function" as const, function: { name, arguments: JSON.stringify(args) } };
}

export const bot: BotConfig = {
  id: "bot_1",
  accountId: "acct_1",
  name: "Duck",
  handle: "duck",
  role: "Personal assistant for testing.",
  emoji: "🦆",
  color: "#f97316",
  timezone: "UTC",
  createdAt: 0,
};

export class MemoryStore implements HarnessStore {
  entries: TranscriptEntry[] = [];
  runs = new Map<string, RunRecord>();
  events: WakeEvent[] = [];
  approvals = new Map<string, Approval>();
  emitted: ServerEvent[] = [];
  replies: string[] = [];
  memories: MemoryItem[] = [];
  comp = new Map<string, { summary: string; cutoffId: string }>();
  spans = new Map<string, Span>();

  bot() {
    return bot;
  }
  getRun(runId: string) {
    const r = this.runs.get(runId);
    if (!r) throw new Error(`no run ${runId}`);
    return structuredClone(r); // a copy, as the real store hands out
  }
  moveRun(runId: string, to: RunStatus, error?: string | null) {
    const next = advanceRun(this.getRun(runId), to, Date.now(), error);
    this.runs.set(runId, next);
    return structuredClone(next);
  }
  amendRun(runId: string, change: RunAmend) {
    const next = amendRun(this.getRun(runId), change);
    this.runs.set(runId, next);
    return structuredClone(next);
  }
  hasPendingApproval(runId: string) {
    return [...this.approvals.values()].some((a) => a.runId === runId && a.status === "pending");
  }
  history(thread: string) {
    const c = this.comp.get(thread);
    let list = this.entries.filter((e) => e.thread === thread);
    if (c) list = list.slice(list.findIndex((e) => e.id === c.cutoffId) + 1);
    return list;
  }
  compaction(thread: string) {
    return this.comp.get(thread) ?? null;
  }
  setCompaction(thread: string, summary: string, cutoffId: string) {
    this.comp.set(thread, { summary, cutoffId });
  }
  append(e: NewEntry) {
    const entry: TranscriptEntry = { ...e, id: id("ent"), botId: bot.id, createdAt: e.createdAt ?? Date.now() };
    this.entries.push(entry);
    return entry;
  }
  findToolCall(runId: string, callId: string) {
    for (const e of this.entries) {
      if (e.runId !== runId) continue;
      const c = e.toolCalls?.find((t) => t.id === callId);
      if (c) return { call: c, entry: e };
    }
    return null;
  }
  coreMemory() {
    return this.memories.filter((m) => m.scope === "core");
  }
  skillsIndex() {
    return [];
  }
  team() {
    return [];
  }
  runEvents(runId: string) {
    return this.events.filter((e) => e.runId === runId);
  }
  takeNewEvents(runId: string, thread: string) {
    const out = this.events.filter((e) => e.status === "pending" && e.thread === thread);
    for (const e of out) {
      e.runId = runId;
      e.status = "running";
    }
    return out;
  }
  markEvents(runId: string, status: "consumed" | "skipped") {
    for (const e of this.events) if (e.runId === runId) e.status = status;
  }
  createApproval(a: Approval) {
    this.approvals.set(a.id, { ...a });
  }
  getApproval(aid: string) {
    const a = this.approvals.get(aid);
    return a ? { ...a } : null;
  }
  updateApproval(a: Approval) {
    this.approvals.set(a.id, { ...a });
  }
  emit(e: ServerEvent) {
    this.emitted.push(e);
  }
  async deliverReply(_run: RunRecord, text: string) {
    this.replies.push(text);
  }
  putSpan(span: Span) {
    this.spans.set(span.id, { ...span });
  }
  clearSpans(runId: string, prefix: string) {
    for (const [k, v] of this.spans) if (v.runId === runId && k.startsWith(prefix)) this.spans.delete(k);
  }

  // helpers
  startRun(event: Partial<WakeEvent> & { text: string }): RunRecord {
    const runId = id("run");
    const kind = event.kind ?? "user_message";
    const ev: WakeEvent = {
      id: id("evt"),
      botId: bot.id,
      kind,
      priority: 100,
      dedupeKey: id("k"),
      surface: event.surface ?? "web",
      text: event.text,
      thread: "dm",
      receivedAt: Date.now(),
      status: "running",
      runId,
      meta: event.meta,
    };
    if (kind === "user_message") {
      const entry = this.append({
        runId: null,
        thread: "dm",
        kind: "user",
        role: "user",
        text: event.text,
        visible: true,
        surface: "web",
        wake: { kind, surface: "web", at: ev.receivedAt },
      });
      ev.meta = { ...(ev.meta ?? {}), entryId: entry.id };
    }
    this.events.push(ev);
    const run: RunRecord = {
      id: runId,
      botId: bot.id,
      engine: "inline",
      status: "queued",
      wakeIds: [ev.id],
      primaryKind: kind,
      surface: ev.surface,
      thread: "dm",
      steps: 0,
      usage: { ...EMPTY_USAGE },
      loadedTools: [],
      startedAt: Date.now(),
    };
    this.runs.set(runId, run);
    return run;
  }
}

export class FakeComputer implements Computer {
  files = new Map<string, string>();
  commands: string[] = [];
  async exec(command: string) {
    this.commands.push(command);
    return { stdout: `ran: ${command}`, stderr: "", exitCode: 0 };
  }
  async readFile(path: string) {
    const f = this.files.get(path);
    if (f == null) throw new Error(`ENOENT ${path}`);
    return f;
  }
  async writeFile(path: string, content: string) {
    this.files.set(path, content);
  }
  async listFiles() {
    return [...this.files.keys()].map((name) => ({ name, type: "file" as const }));
  }
  async status() {
    return { provider: "fake", state: "running" as const };
  }
}

export function runtime(store: MemoryStore, computer = new FakeComputer()): ToolRuntime & { sent: string[] } {
  const sent: string[] = [];
  return {
    sent,
    botId: bot.id,
    botHandle: bot.handle,
    computer,
    async sendToUser(text) {
      sent.push(text);
      return { delivered: ["web"] };
    },
    async askUser(ask) {
      sent.push(askText(ask));
      return { delivered: ["web"] };
    },
    async memorySearch() {
      return store.memories;
    },
    async memoryWrite(scope, content, tags) {
      const m = { id: id("mem"), scope, content, tags, createdAt: Date.now() };
      store.memories.push(m);
      return m;
    },
    async createRoutine(i) {
      return { id: "rt_1", botId: bot.id, name: i.name, cron: i.cron, tz: i.tz ?? "UTC", prompt: i.prompt, enabled: true, nextRunAt: Date.now() + 1000, createdAt: Date.now() };
    },
    async listRoutines() {
      return [];
    },
    async deleteRoutine() {
      return true;
    },
    async saveSkill(i) {
      return { id: "sk_1", ...i, createdAt: Date.now() };
    },
    async loadSkill() {
      return null;
    },
    async sendToBot() {
      return { ok: true, detail: "sent" };
    },
    fetch: async () => new Response("<html><body><h1>Hello</h1><p>World</p></body></html>", { headers: { "content-type": "text/html" } }),
  };
}
