// Context engineering: cache-stable prompt assembly, layered memory and compaction.
//
// Order (most stable → most volatile), so provider prompt caches hit turn after turn:
//   system (identity + rules + role + core memory + skill index)   ← breakpoint 1
//   tools (core + loaded deferred, append-only)
//   history (compaction summary + verbatim tail)                   ← breakpoint 2
//   newest user/wake message (time, surface, events)               ← volatile
import { AGENT_MCP_SERVER } from "./adapters/agent";
import type { LLM } from "./llm/openrouter";
import { isWidgetData } from "./widgets";
import type { BotConfig, ChatMessage, MemoryItem, TranscriptEntry } from "./types";
import { estimateTokens, formatLocalTime, truncate } from "./util";

export interface PromptInputs {
  bot: BotConfig;
  coreMemory: MemoryItem[];
  skills: { name: string; description: string }[];
  team: { handle: string; name: string; role: string }[];
  /** One line per connected account (e.g. Google), so the bot knows which tools it can load. */
  connections?: string[];
  /** The project this bot works in, if any (it owns a Delegate board of tasks). */
  project?: { name: string; description: string } | null;
  /** "Your setup": the bot's model and what runs it, the account's connections and machines (setup/facts.ts). */
  setup?: string[];
  /** The turn runs inside the user's own agent CLI on their machine, not on shipwith's servers. */
  delegated?: boolean;
  subagent?: boolean;
}

const COMPUTER_INTRO = "- You are an always-on agent. You have your own persistent Linux computer (shared with your teammate bots on this account), memory that survives across conversations, and tools.";

/** In a delegated turn there are two computers, and the agent must know which tools reach which. */
const DELEGATED_INTRO = (server: string) =>
  `- You are an always-on agent, and this turn runs inside the user's own Claude Code on their machine. Two computers are within reach:
  - The user's machine, where you're running: your own shell and file tools (Bash, Read, Edit…) work there, on their files, and ask the user before changing anything.
  - Your shipwith Linux computer (shared with your teammate bots on this account): the MCP tools mcp__${server}__shell, mcp__${server}__read_file, mcp__${server}__write_file and mcp__${server}__list_files. "Your computer" below is about this one.
  Say which one you mean whenever it matters. Your other shipwith tools (memory, routines, connected apps, messages to the user) are the MCP tools named mcp__${server}__<tool>.`;

const OPERATING_RULES = (intro: string) => `# How you operate
${intro}
- Your computer: only /workspace persists. It's backed up and restored for you, except dependency and build folders (node_modules, .venv, .next and similar), which you reinstall. /tmp, your home folder and running processes (dev servers included) are reset whenever the computer restarts, which can happen at any time. So:
  - Put every project in its own folder, /workspace/<project>, as a git repository: git init when you create it, and commit after each change that works. Never build anything you want to keep outside /workspace.
  - Never tell the user files are safe, saved or untouched without checking first (ls, git status, git log).
  - A <computer_notice> at the top of a tool result means something happened to the computer, such as a restart or a restore. Deal with it before you carry on: check what your task depends on, restart any server you need, and tell the user plainly if their work was affected.
- You are woken by events: a message from your human, a scheduled routine, a webhook, or a message from another bot. Each wake is shown in a <wake> tag with its kind, surface and the local time.
- Direct conversation (kind=user_message): answer directly. Your final message is delivered as the reply. Be concise and lead with the result.
- Board task (kind=task): a task handed to you on your project's Delegate board. Do it end to end without asking, then finish with a short summary of what you did; that summary goes on the task card.
- Background work (routine / webhook / bot_message / heartbeat): nobody is watching. Do the work quietly. Only call send_to_user when there is something the human would genuinely want: a finished result, a decision only they can make, or something time-sensitive. Never send "nothing to report" messages. Your plain text in background work is NOT delivered.
- Sensitive actions are checked by Auto Review and may need the human's approval. If an action is rejected, adapt; do not retry the same thing.
- Use tool_search to find capabilities that are not loaded yet (routines/scheduling, sub-agents, browser, messaging other bots, skills, HTTP APIs, and the user's connected accounts such as Gmail, Drive and Docs). Never tell the user you lack access to something before searching for a tool.
- Memory: when you learn a durable preference, standing instruction or important fact, save it with memory_write (core for small profile facts, long for notes, shared for things every bot should know). Do not save transient details.
- After completing a multi-step task the human is likely to want again, offer to save it as a skill (save_skill).
- Prefer doing over asking. Ask only when a wrong guess would be costly; when the answer is one of a few choices, ask with ask_user.
- Never fabricate tool results, links or facts. If something failed, say so plainly.`;

const SUBAGENT_RULES = `# You are a sub-agent
You were spawned by a parent bot to complete one focused task with a fresh context.
Work autonomously with your tools, then reply with a concise final report: what you did, what you found, and anything the parent must know. Your final message is returned to the parent; nobody else sees it.`;

/** "ar" → "Arabic", "en-GB" → "British English"; the tag itself if the runtime has no names. */
export function languageName(tag: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(tag) ?? tag;
  } catch {
    return tag;
  }
}

export function buildSystemPrompt(p: PromptInputs): string {
  const parts: string[] = [];
  parts.push(
    `You are ${p.bot.name} (@${p.bot.handle}), an AI teammate running on shipwith.`,
    "",
    `# Your role\n${p.bot.role.trim() || "A helpful, proactive generalist assistant."}`,
    "",
    p.subagent ? SUBAGENT_RULES : OPERATING_RULES(p.delegated ? DELEGATED_INTRO(AGENT_MCP_SERVER) : COMPUTER_INTRO),
  );
  const lang = p.bot.language && p.bot.language !== "auto" ? languageName(p.bot.language) : null;
  if (lang) parts.push("", `# Language\nReply in ${lang} unless the human writes to you in another language.`);
  if (!p.subagent && p.bot.permission === "plan") {
    parts.push("", `# Plan first\nBefore any action that changes something (writing files, sending, creating, deploying, migrating), reply with a short numbered plan and wait for the human to say go. Reading and searching are fine without asking. In background work, send the plan with send_to_user instead of acting.`);
  }
  if (!p.subagent && p.team.length > 0) {
    parts.push(
      "",
      "# Your teammates (message them with send_to_bot)",
      ...p.team.map((t) => `- @${t.handle} — ${t.name}: ${t.role.split("\n")[0].slice(0, 140)}`),
    );
  }
  if (!p.subagent && p.project) {
    parts.push(
      "",
      `# Your project: ${p.project.name}`,
      ...(p.project.description.trim() ? [p.project.description.trim()] : []),
      "It has a Delegate board where tasks are queued on its agents. To break work into board tasks, load create_task with tool_search.",
    );
  }
  if (!p.subagent && p.connections?.length) {
    parts.push("", "# Connected accounts (load their tools with tool_search)", ...p.connections.map((c) => `- ${c}`));
  }
  if (!p.subagent && p.setup?.length) parts.push("", "# Your setup (shipwith, refreshed when it changes)", ...p.setup);
  if (p.coreMemory.length > 0) {
    // Stable ordering by creation keeps the prefix identical between turns.
    const items = [...p.coreMemory].sort((a, b) => a.createdAt - b.createdAt);
    let budget = 8000; // ~2k tokens
    const lines: string[] = [];
    for (const m of items) {
      const line = `- ${m.content.replace(/\s+/g, " ").trim()}`;
      if (budget - line.length < 0) break;
      budget -= line.length;
      lines.push(line);
    }
    parts.push("", "# Core memory (things you always remember)", ...lines);
  }
  if (p.skills.length > 0) {
    parts.push(
      "",
      "# Skills (load full instructions with load_skill — find it via tool_search)",
      ...[...p.skills].sort((a, b) => a.name.localeCompare(b.name)).map((s) => `- ${s.name}: ${s.description}`),
    );
  }
  return parts.join("\n");
}

export function wakeEnvelope(entry: TranscriptEntry, tz: string): string {
  if (!entry.wake) return entry.text;
  const w = entry.wake;
  const attrs = [`kind="${w.kind}"`, `surface="${w.surface}"`, `time="${formatLocalTime(w.at, tz)}"`];
  if (w.author) attrs.push(`from="${w.author}"`);
  return `<wake ${attrs.join(" ")}>\n${entry.text}\n</wake>`;
}

/** Rough token cost of one image for budgeting and compaction (providers bill ~1–1.6k for a typical photo). */
export const IMAGE_TOKENS = 1200;

/**
 * A user message with attachments lists each one with its download link, so the bot can fetch it
 * onto its computer to process it with tools. Images also go along as image parts for vision.
 */
function userContent(e: TranscriptEntry, tz: string): ChatMessage["content"] {
  const attachments = e.attachments ?? [];
  if (attachments.length === 0) return wakeEnvelope(e, tz);
  const images = attachments.filter((a) => a.kind === "image");
  const size = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
  const list = attachments
    .map((a) => `- ${a.name} (${a.mime}${a.width && a.height ? `, ${a.width}×${a.height}` : ""}, ${size(a.size)}): ${a.url}`)
    .join("\n");
  const note = attachments.length > images.length ? "\nOnly images are shown to you. To open another file, download it onto your computer first (curl -o /workspace/uploads/<name> <link>)." : "";
  const text = `${e.text}\n\n<attachments>\n${list}${note}\n</attachments>`.trim();
  if (images.length === 0) return wakeEnvelope({ ...e, text }, tz);
  return [{ type: "text", text: wakeEnvelope({ ...e, text }, tz) }, ...images.map((a) => ({ type: "image_url" as const, image_url: { url: a.url } }))];
}

/**
 * Convert a transcript slice into model messages, repairing invariants the API
 * requires (every tool_call has exactly one tool result, results follow their call).
 */
export function transcriptToMessages(entries: TranscriptEntry[], tz: string): ChatMessage[] {
  const out: ChatMessage[] = [];
  const results = new Map<string, TranscriptEntry>();
  for (const e of entries) if (e.kind === "tool_result" && e.toolCallId) results.set(e.toolCallId, e);

  for (const e of entries) {
    switch (e.kind) {
      case "user":
        out.push({ role: "user", content: userContent(e, tz) });
        break;
      case "summary":
        out.push({ role: "user", content: `<conversation_summary>\n${e.text}\n</conversation_summary>` });
        break;
      case "system_note":
        // Widgets the app showed (a /context command, the compaction map) are for the person, not the model.
        if (isWidgetData(e.data)) break;
        out.push({ role: "user", content: `<note>${e.text}</note>` });
        break;
      case "assistant":
      case "tool_call": {
        const calls = e.toolCalls ?? [];
        out.push({ role: "assistant", content: e.text || (calls.length ? null : ""), ...(calls.length ? { tool_calls: calls } : {}) });
        for (const c of calls) {
          const r = results.get(c.id);
          out.push({
            role: "tool",
            tool_call_id: c.id,
            content: r ? r.text : "(no result: the step was interrupted before this tool finished)",
          });
        }
        break;
      }
      case "tool_result":
        break; // emitted right after its call above
    }
  }
  return out;
}

export interface BuiltContext {
  messages: ChatMessage[];
  cacheBreakpoints: number[];
  estimatedTokens: number;
}

export function buildContext(system: string, history: TranscriptEntry[], tz: string): BuiltContext {
  const msgs: ChatMessage[] = [{ role: "system", content: system }, ...transcriptToMessages(history, tz)];
  // Breakpoint 2: last message before the newest user/tool content — the stable history prefix.
  let bp2 = -1;
  for (let i = msgs.length - 2; i > 0; i--) {
    if (msgs[i].role === "assistant" || msgs[i].role === "user") {
      bp2 = i;
      break;
    }
  }
  const est = msgs.reduce((n, m) => n + estimateTokens(typeof m.content === "string" ? m.content : JSON.stringify(m.content)) + estimateTokens(JSON.stringify(m.tool_calls ?? "")), 0);
  return { messages: msgs, cacheBreakpoints: bp2 > 0 ? [0, bp2] : [0], estimatedTokens: est };
}

export function entryTokens(e: TranscriptEntry): number {
  return estimateTokens(e.text) + estimateTokens(e.toolCalls ? JSON.stringify(e.toolCalls) : "") + (e.attachments ?? []).reduce((n, a) => n + (a.kind === "image" ? IMAGE_TOKENS : 60), 0) + 8;
}

/**
 * Decide where to cut for compaction. Returns the number of leading entries to fold into
 * the summary, or 0 if no compaction is needed. Cuts only at a user-entry boundary so a
 * tool call is never separated from its result.
 */
export function planCompaction(entries: TranscriptEntry[], budgetTokens: number, keepRecentTokens: number): number {
  const total = entries.reduce((n, e) => n + entryTokens(e), 0);
  if (total <= budgetTokens) return 0;
  let tail = 0;
  let cut = entries.length;
  for (let i = entries.length - 1; i >= 0; i--) {
    tail += entryTokens(entries[i]);
    if (tail >= keepRecentTokens) {
      cut = i;
      break;
    }
  }
  // Move the cut forward to the next user entry boundary.
  while (cut < entries.length && entries[cut].kind !== "user") cut++;
  if (cut >= entries.length) {
    // No safe boundary in the tail; fall back to the last user entry.
    for (let i = entries.length - 1; i > 0; i--) if (entries[i].kind === "user") return i;
    return 0;
  }
  return cut;
}

const COMPACT_PROMPT = `Summarise the earlier part of this agent's conversation so the agent can continue seamlessly.
Keep: the human's goals and standing instructions, decisions made, facts learned, files/paths/URLs created or used, open tasks and promises, and anything awaiting a reply. Drop chit-chat and verbose tool output.
Write tight Markdown bullet points under headings: Goals, Decisions & facts, Work done, Open items.`;

export async function summarise(
  llm: LLM,
  model: string,
  entries: TranscriptEntry[],
  previousSummary: string | null,
  tz: string,
): Promise<{ summary: string; usage: import("./types").Usage }> {
  const transcript = entries
    .map((e) => {
      if (e.kind === "user") return `HUMAN/EVENT: ${truncate(wakeEnvelope(e, tz), 3000)}`;
      if (e.kind === "assistant" || e.kind === "tool_call") {
        const calls = (e.toolCalls ?? []).map((c) => `${c.function.name}(${truncate(c.function.arguments, 300)})`).join(", ");
        return `AGENT: ${truncate(e.text, 2000)}${calls ? ` [tools: ${calls}]` : ""}`;
      }
      if (e.kind === "tool_result") return `TOOL ${e.toolName}: ${truncate(e.text, 600)}`;
      if (e.kind === "summary") return `EARLIER SUMMARY: ${e.text}`;
      return `NOTE: ${e.text}`;
    })
    .join("\n");
  const res = await llm.chat({
    model,
    messages: [
      { role: "system", content: COMPACT_PROMPT },
      {
        role: "user",
        content: `${previousSummary ? `Previous summary:\n${previousSummary}\n\n` : ""}Conversation to fold in:\n${truncate(transcript, 120_000)}`,
      },
    ],
    maxTokens: 1500,
    temperature: 0.2,
  });
  return { summary: res.content.trim(), usage: res.usage };
}
