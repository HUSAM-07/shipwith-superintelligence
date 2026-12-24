import {
  Activity,
  Archive,
  Layers,
  Monitor,
  ArrowUp,
  Bell,
  Bot as BotIcon,
  Brain,
  CalendarClock,
  Check,
  Clock,
  Eye,
  FileText,
  FolderOpen,
  Globe,
  ImagePlus,
  MoreHorizontal,
  PanelRight,
  Search,
  Send,
  Sparkles,
  Square,
  SquareKanban,
  Terminal,
  Users,
  Webhook,
  Wrench,
  X,
} from "@/components/icons";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ApprovalCard as AgentsApprovalCard } from "@/components/agents-ui/components/approval-card/approval-card";
import { DecisionCard } from "@/components/agents-ui/components/decision-card/decision-card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ConnectionBanner } from "./chat/ConnectionBanner";
import { useConnections, useThisRunnerId } from "../lib/connections";
import { statusView } from "../lib/connections.logic";
import { AddMenu, BotModelPicker, GoalChip, MicButton, PermissionMenu, type ComposerControls } from "./chat/ComposerTools";
import { MessageActions } from "./chat/MessageActions";
import { SetupCard } from "./MachineSetup";
import { useBotActions } from "./BotActions";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceDescription, TraceIcon, TraceLine, TraceTitle } from "@/components/ui/trace";
import { AttachmentStrip, SentAttachments } from "./chat/ComposerAttachments";
import { useChatAttachments } from "../lib/preview";
import { ComposerStatus } from "./chat/ComposerStatus";
import { RunStatus } from "./chat/RunStatus";
import { pendingAsk } from "./chat/ask.logic";
import { LoadError } from "./LoadError";
import { ShareMenu } from "./chat/ShareMenu";
import { approvalLabel, isAskData, isSetupCardData, isWidgetData, type SetupCardData, joinDriverId, LEGACY_PROVIDERS, type Approval, type Attachment, type BotSummary, type BrowserResult, type MigrationView, type RunRecord, type SupabaseStatus, type ToolCall, type WidgetData } from "@shipwith/core";
import type { Entry } from "../lib/api";
import { api } from "../lib/api";
import { actions, freshIds, streamedIds, toast, useStore, watchChat } from "../lib/store";
import { addAttachment, addFiles, composerState, removeFile, restoreDraft, takeDraft, updateDraft, uploadFile, useDraft, type OutboxItem } from "../lib/unsent";
import { providerLabel } from "../lib/models";
import { EmailCard } from "./EmailCard";
import { FilePreviewModal } from "./files/FilePreview";
import { MigrationCard, SupabaseStatusLine } from "./MigrationCard";
import { IntegrationLogo } from "./IntegrationLogo";
import { liquidSpring, materialize, morphSpring } from "../lib/motion";
import { Markdown } from "./Markdown";
import { RunReceipt, WidgetActions, WidgetView } from "./widgets";
import { Avatar, clock, statusLabel, Thinking } from "./ui";
import { STATUS_DOT } from "../lib/tones";

// ---------------------------------------------------------------- helpers

function args(c: ToolCall): Record<string, any> {
  try {
    return JSON.parse(c.function.arguments || "{}");
  } catch {
    return {};
  }
}

const TOOL: Record<string, { label: string; verb: string; icon: ReactNode }> = {
  shell: { label: "Ran a command", verb: "run a command", icon: <Terminal size={13} strokeWidth={2.6} /> },
  read_file: { label: "Read a file", verb: "read a file", icon: <FileText size={13} /> },
  write_file: { label: "Wrote a file", verb: "write a file", icon: <FileText size={13} /> },
  list_files: { label: "Listed files", verb: "list files", icon: <FolderOpen size={13} /> },
  web_fetch: { label: "Read a web page", verb: "read a web page", icon: <Globe size={13} /> },
  browser: { label: "Used the browser", verb: "use the browser", icon: <Globe size={13} /> },
  http_request: { label: "Called an API", verb: "call an API", icon: <Globe size={13} /> },
  memory_search: { label: "Searched memory", verb: "search memory", icon: <Brain size={13} /> },
  memory_write: { label: "Saved to memory", verb: "save to memory", icon: <Brain size={13} /> },
  tool_search: { label: "Found tools", verb: "find tools", icon: <Search size={13} /> },
  spawn_subagent: { label: "Delegated to a sub-agent", verb: "delegate to a sub-agent", icon: <Users size={13} /> },
  send_to_bot: { label: "Messaged a teammate", verb: "message a teammate", icon: <BotIcon size={13} /> },
  create_routine: { label: "Scheduled a routine", verb: "schedule a routine", icon: <CalendarClock size={13} /> },
  list_routines: { label: "Checked routines", verb: "check routines", icon: <CalendarClock size={13} /> },
  delete_routine: { label: "Removed a routine", verb: "remove a routine", icon: <CalendarClock size={13} /> },
  save_skill: { label: "Saved a skill", verb: "save a skill", icon: <Sparkles size={13} /> },
  load_skill: { label: "Loaded a skill", verb: "load a skill", icon: <Sparkles size={13} /> },
  show_widget: { label: "Showed a widget", verb: "show a widget", icon: <Layers size={13} /> },
  preview_url: { label: "Opened a preview", verb: "open a preview", icon: <Monitor size={13} /> },
  preview_screenshot: { label: "Screenshot of a preview", verb: "screenshot a preview", icon: <Monitor size={13} /> },
  preview_console: { label: "Read a preview's console", verb: "read a preview's console", icon: <Monitor size={13} /> },
};
const toolMeta = (name: string) => TOOL[name] ?? { label: name, verb: `use ${name}`, icon: <Wrench size={13} /> };
/** "run a command", "read a web page": what a tool call does, for a sentence. */
export const toolVerb = (name: string) => toolMeta(name).verb;

function toolSummary(c: ToolCall): string {
  const a = args(c);
  switch (c.function.name) {
    case "shell":
      return a.command;
    case "read_file":
    case "write_file":
    case "list_files":
      return a.path ?? "/workspace";
    case "web_fetch":
    case "browser":
    case "http_request":
      return a.url;
    case "preview_url":
    case "preview_screenshot":
    case "preview_console":
      return a.url ?? `localhost:${a.port}${a.path && a.path !== "/" ? a.path : ""}`;
    case "memory_write":
      return a.content;
    case "memory_search":
    case "tool_search":
      return a.query;
    case "spawn_subagent":
      return a.task;
    case "send_to_bot":
      return `@${a.handle}: ${a.text}`;
    case "create_routine":
      return `${a.name} · ${a.cron}`;
    default:
      return Object.values(a).join(" · ");
  }
}

const WAKE: Record<string, { icon: ReactNode; label: (e: Entry) => string }> = {
  routine: { icon: <Clock size={12} strokeWidth={2.5} />, label: () => "Routine fired" },
  webhook: { icon: <Webhook size={12} strokeWidth={2.5} />, label: () => "Webhook received" },
  bot_message: { icon: <BotIcon size={12} strokeWidth={2.5} />, label: (e) => `Message from @${e.author}` },
  heartbeat: { icon: <Bell size={12} strokeWidth={2.5} />, label: () => "Heartbeat" },
  task: { icon: <SquareKanban size={12} strokeWidth={2.5} />, label: () => "Task from the board" },
};

const SURFACE_LABEL: Record<string, string> = { telegram: "Telegram", slack: "Slack", cli: "Terminal", api: "API" };

const spring = morphSpring;

// ---------------------------------------------------------------- pieces

/** The computer file a tool call read or wrote, which the chip can open in a preview. */
function previewPath(call: ToolCall, result?: Entry): string | null {
  if (!result || (call.function.name !== "read_file" && call.function.name !== "write_file")) return null;
  const path = String(args(call).path ?? "");
  return path ? (path.startsWith("/") ? path : `/workspace/${path}`) : null;
}

/** The screenshots a browser call took, if it took any. */
function browserResult(call: ToolCall, result?: Entry): BrowserResult | null {
  const data = result?.data as BrowserResult | undefined;
  return (call.function.name === "browser" || call.function.name === "preview_screenshot") && data?.kind === "browser" && data.shots.length > 0 ? data : null;
}

/**
 * One tool call as a Trace line (shadcn Trace, AI Elements' Tool pattern): icon, what it did and a
 * one-line summary; it shimmers while running and opens to its input and result. Files it read or
 * wrote get an Open button, and the browser's screenshots show beneath.
 */
function ToolStep({ call, result }: { call: ToolCall; result?: Entry }) {
  const [previewing, setPreviewing] = useState(false);
  const meta = toolMeta(call.function.name);
  const path = previewPath(call, result);
  const browsed = browserResult(call, result);
  const summary = toolSummary(call);
  return (
    <div className="min-w-0">
      <div className="flex min-w-0 items-center gap-2">
        <TraceCollapsible className="w-auto min-w-0">
          <TraceCollapsibleTrigger className="max-w-full">
            <TraceLine status={result ? undefined : "running"}>
              <TraceIcon>{meta.icon}</TraceIcon>
              <TraceTitle className="shrink-0">{result ? meta.label : `${meta.verb[0].toUpperCase()}${meta.verb.slice(1)}…`}</TraceTitle>
              {summary && <TraceDescription className="min-w-0 shrink truncate font-mono text-[12.5px]">{summary}</TraceDescription>}
            </TraceLine>
          </TraceCollapsibleTrigger>
          <TraceCollapsibleContent className="space-y-2 text-[12.5px]">
            <pre className="max-h-48 overflow-auto rounded-lg bg-muted p-3 font-mono text-[12px] whitespace-pre-wrap text-foreground-2">{JSON.stringify(args(call), null, 2)}</pre>
            {result && <pre className="max-h-64 overflow-auto rounded-lg bg-muted p-3 font-mono text-[12px] whitespace-pre-wrap">{result.text}</pre>}
          </TraceCollapsibleContent>
        </TraceCollapsible>
        {path && (
          <button onClick={() => setPreviewing(true)} className="inline-flex h-7 shrink-0 items-center gap-1 self-start rounded-full px-2.5 text-[12.5px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
            <Eye size={13} /> Open
          </button>
        )}
      </div>
      {browsed && <ScreenshotStrip shots={browsed.shots} url={browsed.url} />}
      <FilePreviewModal path={previewing ? path : null} onClose={() => setPreviewing(false)} />
    </div>
  );
}

/** An argument's value as one line of text (objects as JSON). */
const argText = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));

const CARD_STATUS = { pending: "pending", approved: "approved", rejected: "denied", expired: "expired" } as const;

/**
 * A tool call waiting for the person: agentsUI's Approval Card. The arguments read as labelled rows
 * instead of a JSON dump, ⌘↵ allows and Esc denies once the card has focus, and an unattended request
 * counts down to the moment the server expires it. The card shows what the server says became of it
 * (allowed, not allowed, expired), and an answer that didn't get there keeps it open to try again.
 */
export function ApprovalCard({ approval, compact }: { approval: Approval; compact?: boolean }) {
  const bot = useStore((s) => s.bots[approval.botId]);
  const decision = useStore((s) => s.decisions[approval.id]);
  const settled = useStore((s) => s.settled[approval.id]?.status);
  const meta = toolMeta(approval.tool);
  // Failures show on the card itself, from the store.
  const decide = (answer: "approve" | "reject") => void actions.decide(approval, answer).catch(() => {});
  // The server expires unattended requests on its own clock, so the card counts to that moment and never pauses.
  const [expiresIn] = useState(() => (approval.unattended ? Math.max(0, Math.ceil((approval.expiresAt - Date.now()) / 1000)) : 0));
  const shell = approval.tool === "shell";
  const details = Object.entries(approval.args)
    .filter(([k]) => !(shell && k === "command"))
    .map(([k, v]) => {
      const text = argText(v);
      return { label: k, value: <span title={text}>{text}</span> };
    });
  return (
    <motion.div layout initial={{ opacity: 0, scale: 0.97, y: 6 }} animate={{ opacity: 1, scale: 1, y: 0 }} transition={spring}>
      <AgentsApprovalCard
        status={CARD_STATUS[settled ?? approval.status]}
        busy={decision?.phase === "deciding"}
        title={compact ? `Allow ${bot?.name ?? "this bot"} to ${meta.verb}?` : `${bot?.name ?? "A bot"} wants to ${meta.verb}`}
        description={`${approvalLabel(approval)} · ${approval.tool}`}
        icon={compact || !bot ? meta.icon : <Avatar bot={bot} size={20} />}
        preview={
          <div className="space-y-2">
            {shell && <pre className="max-h-40 overflow-auto rounded-lg bg-muted p-3 font-mono text-[12.5px] whitespace-pre-wrap text-foreground">{String(approval.args.command)}</pre>}
            <p className="text-[13px] text-muted-foreground">{approval.reason}</p>
            {decision?.phase === "failed" && (
              <p role="alert" className="text-[13px] text-destructive">
                Your answer didn't go through: {decision.error} Try again.
              </p>
            )}
          </div>
        }
        details={details}
        expiresIn={expiresIn || undefined}
        pauseOnHover={false}
        allowAlways={false}
        approveLabel="Allow"
        denyLabel="Don't allow"
        onApprove={() => decide("approve")}
        onDeny={({ reason }) => {
          // On timeout the server has already expired it; only a person's "no" is sent.
          if (reason === "user") decide("reject");
        }}
      />
    </motion.div>
  );
}

function BotHeader({ bot, onTogglePanel, panelOpen, onStartGroup, rows }: { bot: BotSummary; onTogglePanel: () => void; panelOpen: boolean; onStartGroup: () => void; rows: Row[] }) {
  const botActions = useBotActions(bot);
  const run = useStore((s) => s.runs[bot.id]);
  const active = run && ["queued", "running", "waiting_approval"].includes(run.status);
  const navigate = useNavigate();
  useEffect(() => {
    if (!run) actions.loadLatestRun(bot.id).catch(() => {});
  }, [bot.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const iconBtn = "pointer-events-auto flex h-9 w-9 items-center justify-center rounded-full text-foreground-2 transition-colors hover:bg-accent hover:text-foreground data-[state=open]:bg-accent";
  return (
    <header className="pointer-events-none absolute inset-x-0 top-0 z-20 flex items-center gap-1 p-3 pl-16 md:pl-4">
      <button
        type="button"
        onClick={onTogglePanel}
        aria-pressed={panelOpen}
        title={panelOpen ? "Hide details" : `${bot.name}: details`}
        className="pointer-events-auto flex min-w-0 items-center gap-2 rounded-full bg-background/80 py-1 pr-3.5 pl-1 ring-1 ring-border backdrop-blur transition-colors hover:bg-accent aria-pressed:ring-strong"
      >
        <Avatar bot={bot} size={24} />
        <span className="truncate text-[14px] font-medium tracking-[-0.015em]">{bot.name}</span>
        {bot.status !== "idle" && <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${STATUS_DOT[bot.status]} ${bot.status === "working" ? "orb-pulse" : ""}`} title={statusLabel(bot.status)} />}
      </button>
      <div className="flex-1" />
      <AnimatePresence>
        {active && (
          <motion.button key="stop" {...materialize} type="button" onClick={() => actions.interrupt(bot.id)} className="pointer-events-auto mr-1 inline-flex h-9 items-center gap-1.5 rounded-full bg-muted px-3 text-[13px] font-medium text-foreground transition-colors hover:bg-secondary" title="Stop the current run">
            <Square size={11} weight="fill" /> Stop
          </motion.button>
        )}
      </AnimatePresence>
      <ShareMenu botId={bot.id} conversation={() => transcriptMarkdown(bot, rows)} className={iconBtn} />
      <Tooltip>
        <TooltipTrigger asChild>
          <button type="button" className={`${iconBtn} aria-pressed:bg-accent aria-pressed:text-foreground`} onClick={onTogglePanel} aria-pressed={panelOpen} aria-label={panelOpen ? "Hide details" : "Show details"}>
            <PanelRight size={17} weight={panelOpen ? "fill" : "regular"} />
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom">{panelOpen ? "Hide details" : "Show details"}</TooltipContent>
      </Tooltip>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" className={iconBtn} aria-label="Conversation options">
            <MoreHorizontal size={18} />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" sideOffset={6} className="w-[240px] rounded-2xl p-1.5">
          <DropdownMenuLabel className="text-[12px] font-normal text-muted-foreground">In this conversation</DropdownMenuLabel>
          <DropdownMenuItem onSelect={onTogglePanel} className="gap-2.5 rounded-lg py-2 text-[14px]">
            <Avatar bot={bot} size={18} /> Edit {bot.name}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onStartGroup} className="gap-2.5 rounded-lg py-2 text-[14px]">
            <Users size={16} /> Start a group chat
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => navigate(`/app/bot/${bot.id}/context`)} className="gap-2.5 rounded-lg py-2 text-[14px]">
            <Layers size={16} /> Context window
          </DropdownMenuItem>
          {run && (
            <DropdownMenuItem onSelect={() => navigate(`/app/bot/${bot.id}/run/${run.id}`)} className="gap-2.5 rounded-lg py-2 text-[14px]">
              <Activity size={16} /> {active ? "Watch the run live" : "Last run's trace"}
              {run.usage?.cost ? <span className="ml-auto font-mono text-[11px] text-muted-foreground">${run.usage.cost.toFixed(3)}</span> : null}
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          {botActions.items}
        </DropdownMenuContent>
      </DropdownMenu>
      {botActions.dialogs}
    </header>
  );
}

/** The visible conversation as Markdown, for "Copy conversation". */
function transcriptMarkdown(bot: BotSummary, rows: Row[]): string {
  const out: string[] = [];
  for (const r of rows) {
    if (r.kind === "user" && r.entry.text && !r.unsent) out.push(`**You:** ${r.entry.text}`);
    else if (r.kind === "assistant") out.push(`**${bot.name}:** ${r.entry.text}`);
    else if (r.kind === "send") out.push(`**${bot.name}:** ${r.text}`);
  }
  return out.join("\n\n");
}

// ---------------------------------------------------------------- feed

type Row =
  /** `unsent`: the server hasn't confirmed it yet. */
  | { kind: "user"; entry: Entry; unsent?: OutboxItem }
  | { kind: "wake"; entry: Entry }
  | { kind: "assistant"; entry: Entry; bot: BotSummary }
  | { kind: "send"; entry: Entry; text: string; bot: BotSummary }
  | { kind: "tools"; key: string; calls: { call: ToolCall; result?: Entry; approval?: Approval }[] }
  /** Supabase schema / dry-run / query calls in a row collapse into one status line that updates in place. */
  | { kind: "supabase"; key: string; call: ToolCall; result?: Entry; botId: string }
  | { kind: "migration"; call: ToolCall; result?: Entry; approval?: Approval }
  | { kind: "email"; call: ToolCall; result?: Entry; approval?: Approval; bot: BotSummary }
  /** A widget: one the agent showed (show_widget) or the app posted (/trace, compaction). */
  | { kind: "widget"; key: string; data: WidgetData; botId: string; label?: string; runId: string | null }
  /** A setup step the agent suggested (suggest_setup): a card with a button. */
  | { kind: "setup"; key: string; data: SetupCardData }
  | { kind: "note"; entry: Entry };

const SUPABASE_STATUS_TOOLS = new Set(["supabase_schema", "supabase_dry_run", "supabase_query"]);

/** A message on its way (or that failed), as a row after everything the server has. */
const unsentRow = (item: OutboxItem, botId: string): Row => ({
  kind: "user",
  unsent: item,
  entry: { id: item.id, botId, thread: "dm", kind: "user", role: "user", text: item.text, attachments: item.attachments, visible: true, surface: "web", createdAt: item.createdAt },
});

function buildRows(entries: Entry[], bot: BotSummary, approvals: Approval[]): Row[] {
  const results = new Map<string, Entry>();
  for (const e of entries) if (e.kind === "tool_result" && e.toolCallId) results.set(e.toolCallId, e);
  const rows: Row[] = [];
  for (const e of entries) {
    if (e.kind === "user") {
      if (e.wake && e.wake.kind !== "user_message") rows.push({ kind: "wake", entry: e });
      else rows.push({ kind: "user", entry: e });
    } else if (e.kind === "assistant") {
      if (e.text.trim()) rows.push({ kind: "assistant", entry: e, bot });
    } else if (e.kind === "tool_call") {
      if (e.text.trim() && e.visible) rows.push({ kind: "assistant", entry: e, bot });
      // tool_search is plumbing (loading tools), not something the user needs to see.
      for (const c of (e.toolCalls ?? []).filter((c) => c.function.name !== "send_to_user" && c.function.name !== "tool_search")) {
        const last = rows[rows.length - 1];
        const result = results.get(c.id);
        // A question reads as something the agent said; its options are on the card over the composer.
        if (isAskData(result?.data)) {
          rows.push({ kind: "send", entry: e, text: result.data.question, bot });
          continue;
        }
        // Once decided, a card stays until the call it was about has its result.
        const found = approvals.find((a) => a.toolCallId === c.id);
        const approval = found?.status === "pending" || !result ? found : undefined;
        if (SUPABASE_STATUS_TOOLS.has(c.function.name)) {
          if (last?.kind === "supabase") Object.assign(last, { call: c, result });
          else rows.push({ kind: "supabase", key: `${e.id}-sb`, call: c, result, botId: bot.id });
        } else if (c.function.name === "supabase_apply_migration") rows.push({ kind: "migration", call: c, result, approval: approval?.status === "approved" ? undefined : approval });
        else if (c.function.name === "gmail_send") rows.push({ kind: "email", call: c, result, approval, bot });
        else if (c.function.name === "show_widget" && isWidgetData(result?.data)) rows.push({ kind: "widget", key: c.id, data: result.data, botId: bot.id, runId: e.runId ?? null });
        else if (isSetupCardData(result?.data)) rows.push({ kind: "setup", key: c.id, data: result.data });
        else if (last?.kind === "tools") last.calls.push({ call: c, result, approval });
        else rows.push({ kind: "tools", key: `${e.id}-${c.id}`, calls: [{ call: c, result, approval }] });
      }
      for (const c of e.toolCalls ?? []) if (c.function.name === "send_to_user") rows.push({ kind: "send", entry: e, text: String(args(c).text ?? ""), bot });
    } else if (e.kind === "system_note") {
      if (isWidgetData(e.data)) rows.push({ kind: "widget", key: e.id, data: e.data, botId: bot.id, label: e.text, runId: e.runId ?? null });
      else rows.push({ kind: "note", entry: e });
    }
  }
  return rows;
}

function rowTime(r: Row): number | null {
  if ("entry" in r) return r.entry.createdAt;
  if (r.kind === "tools") return r.calls[0]?.result?.createdAt ?? null;
  return null;
}

function dayLabel(at: number): string {
  const d = new Date(at);
  const today = new Date();
  const y = new Date(today);
  y.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === y.toDateString()) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", ...(d.getFullYear() !== today.getFullYear() ? { year: "numeric" } : {}) });
}

const rowKey = (r: Row) => (r.kind === "tools" || r.kind === "supabase" || r.kind === "widget" || r.kind === "setup" ? r.key : r.kind === "migration" || r.kind === "email" ? r.call.id : r.kind === "send" ? `${r.entry.id}-send-${r.text.slice(0, 40)}` : r.kind === "user" ? (r.entry.wake?.clientId ?? r.entry.id) : r.entry.id);

/** The Supabase project a call targets, for "Reading acme-prod's schema" before the result names it. */
function useSupabaseName(call: ToolCall, botId: string | undefined): string | null {
  const projects = useStore((s) => s.supabase?.projects ?? []);
  const linked = useStore((s) => {
    const pid = botId ? s.bots[botId]?.projectId : null;
    return pid ? (s.projects.find((p) => p.id === pid)?.supabaseRef ?? null) : null;
  });
  const named = args(call).project as string | undefined;
  const p = projects.find((x) => x.ref === named || x.name === named) ?? projects.find((x) => x.ref === linked) ?? (projects.length === 1 ? projects[0] : null);
  return p?.name ?? named ?? null;
}

function SupabaseRow({ call, result, botId }: { call: ToolCall; result?: Entry; botId?: string }) {
  const name = useSupabaseName(call, botId);
  const on = name ?? "the database";
  const pending = result
    ? null
    : call.function.name === "supabase_schema"
      ? `Reading ${name ? `${name}'s` : "the"} schema`
      : call.function.name === "supabase_dry_run"
        ? `Dry-running it on ${on}`
        : `Querying ${on}`;
  const status = (result?.data as SupabaseStatus | undefined) ?? (result ? { kind: "supabase-status" as const, project: { ref: "", name: on }, ok: !/fail|error/i.test(result.text.slice(0, 80)), text: result.text.split("\n")[0].slice(0, 90) } : null);
  return <SupabaseStatusLine status={status} pending={pending} />;
}

function MigrationRow({ call, result, approval }: { call: ToolCall; result?: Entry; approval?: Approval }) {
  const progress = useStore((s) => s.progress[call.id]) as MigrationView | undefined;
  // Cards that start while we watch play back live; ones loaded from history render finished.
  const live = useRef(!result).current;
  const view = (result?.data as MigrationView | undefined) ?? progress;
  if (approval) return <ApprovalCard approval={approval} compact />;
  if (!view) return result ? <Trace><ToolStep call={call} result={result} /></Trace> : <SupabaseStatusLine status={null} pending="Preparing the migration" />;
  return <MigrationCard view={view} live={live} />;
}

/** Words of a reply that arrived while you watched fade in out of a blur, one after another. */
function RevealMarkdown({ text, reveal, className }: { text: string; reveal: boolean; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const done = useRef(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !reveal || done.current) return;
    done.current = true;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    while (walker.nextNode()) nodes.push(walker.currentNode as Text);
    let i = 0;
    for (const node of nodes) {
      const frag = document.createDocumentFragment();
      for (const part of node.data.split(/(\s+)/)) {
        if (!part) continue;
        if (/^\s+$/.test(part)) frag.append(part);
        else {
          const span = document.createElement("span");
          span.className = "blur-word";
          span.style.animationDelay = `${Math.min(i++ * 32, 1600)}ms`;
          span.textContent = part;
          frag.append(span);
        }
      }
      node.replaceWith(frag);
    }
  }, [reveal]);
  return (
    <div ref={ref}>
      <Markdown text={text} className={className} />
    </div>
  );
}

const MENTION_STYLE: Record<string, string> = { Supabase: "bg-success-subtle text-success" };

/** "@Supabase" in a sent message becomes a chip. */
function WithMentions({ text }: { text: string }) {
  const parts = text.split(/(@(?:Supabase|Google|Gmail|Drive|Docs)\b)/);
  return (
    <>
      {parts.map((p, i) =>
        i % 2 ? (
          <span key={i} className={`rounded-sm px-1.5 py-[1px] font-medium ${MENTION_STYLE[p.slice(1)] ?? "bg-secondary"}`}>
            {p.slice(1)}
          </span>
        ) : (
          p
        ),
      )}
    </>
  );
}

function UnsentStatus({ botId, item }: { botId: string; item: OutboxItem }) {
  if (item.status === "sending") return <span role="status">Sending…</span>;
  const link = "rounded-sm font-semibold underline-offset-2 hover:underline";
  return (
    <span role="alert" className="flex flex-wrap items-center justify-end gap-x-2 text-destructive">
      <span>Not sent. {item.error}</span>
      <button type="button" className={link} onClick={() => void actions.resend(botId, item.id)}>
        Retry
      </button>
      <button type="button" className={`${link} text-muted-foreground`} onClick={() => actions.discard(botId, item.id)}>
        Delete
      </button>
    </span>
  );
}

function RowView({ row }: { row: Row }) {
  switch (row.kind) {
    case "user":
      return (
        <div className="flex justify-end">
          <div className="flex max-w-[min(82%,600px)] flex-col items-end">
            {row.entry.attachments?.length ? <SentAttachments attachments={row.entry.attachments} /> : null}
            {row.entry.text && (
              <div className="bubble-me px-4 py-2.5 text-[16px] leading-[1.38] tracking-[-0.018em] whitespace-pre-wrap">
                <WithMentions text={row.entry.text} />
              </div>
            )}
            <div className="mt-1 pr-2 text-[11px] font-medium text-muted-foreground">
              {row.unsent ? (
                <UnsentStatus botId={row.entry.botId} item={row.unsent} />
              ) : (
                <>
                  {row.entry.surface && SURFACE_LABEL[row.entry.surface] ? `via ${SURFACE_LABEL[row.entry.surface]} · ` : ""}
                  {clock(row.entry.createdAt)}
                </>
              )}
            </div>
          </div>
        </div>
      );
    case "wake": {
      const w = WAKE[row.entry.wake!.kind] ?? WAKE.heartbeat;
      return (
        <div className="flex justify-center">
          <div className="inline-flex max-w-full items-center gap-2 rounded-full bg-muted py-1 pr-3 pl-1 text-[12.5px] inset-ring inset-ring-border">
            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">{w.icon}</span>
            <span className="shrink-0 font-semibold">{w.label(row.entry)}</span>
            <span className="truncate text-muted-foreground">{row.entry.text.replace(/^Routine "[^"]+" fired\.\s*/, "").replace(/^Task: /, "").split("\n")[0]}</span>
            <span className="shrink-0 text-tertiary">{clock(row.entry.createdAt)}</span>
          </div>
        </div>
      );
    }
    case "assistant":
    case "send": {
      const text = row.kind === "send" ? row.text : row.entry.text;
      return (
        <div className="group flex flex-col items-start">
          {row.kind === "send" && (
            <span className="mb-1 inline-flex h-5 items-center gap-1 rounded-full px-2 text-[11px] font-medium text-foreground-2 inset-ring inset-ring-strong">
              <Send size={9} strokeWidth={2.6} /> Sent to you
            </span>
          )}
          {/* Replies are plain prose (AI Elements' Message): only your messages sit in bubbles. */}
          <div className={`max-w-[min(100%,680px)] text-[16px] leading-[1.55] ${!row.entry.visible && row.kind === "assistant" ? "opacity-60" : ""}`}>
            {row.kind === "send" ? <Markdown text={row.text} /> : <RevealMarkdown text={row.entry.text} reveal={freshIds.has(row.entry.id)} />}
          </div>
          <div className="mt-1 flex min-h-7 flex-wrap items-center gap-x-2 pl-1">
            <span className="inline-flex items-center gap-1.5 text-[12.5px] text-muted-foreground">
              <Avatar bot={row.bot} size={16} />
              <span className="font-medium text-foreground-2">{row.bot.name}</span>
              <span className="text-tertiary">{clock(row.entry.createdAt)}</span>
            </span>
            <MessageActions bot={row.bot} entryId={row.entry.id} text={text} feedback={row.entry.feedback} className="transition-opacity sm:opacity-0 sm:group-focus-within:opacity-100 sm:group-hover:opacity-100 pointer-coarse:opacity-100" />
          </div>
        </div>
      );
    }
    case "tools":
      return (
        <Trace className="gap-1.5">
          {row.calls.map((c) => (
            <div key={c.call.id} className="min-w-0">
              <ToolStep call={c.call} result={c.result} />
              {c.approval && (
                <div className="my-3 max-w-[560px]">
                  <ApprovalCard approval={c.approval} compact />
                </div>
              )}
            </div>
          ))}
        </Trace>
      );
    case "supabase":
      return (
        <div>
          <SupabaseRow call={row.call} result={row.result} botId={row.botId} />
        </div>
      );
    case "email":
      return (
        <div>
          <EmailCard call={row.call} result={row.result} approval={row.approval} agent={row.bot.name} />
        </div>
      );
    case "migration":
      return (
        <div>
          <MigrationRow call={row.call} result={row.result} approval={row.approval} />
        </div>
      );
    case "widget":
      return (
        <div className="min-w-0 space-y-2">
          {row.label && row.data.reason !== "asked" && (
            <div className="flex items-center gap-1.5 text-[12.5px] text-muted-foreground">
              {row.data.reason === "compaction" ? <Archive size={12} /> : <Layers size={12} />} {row.label}
            </div>
          )}
          <WidgetView botId={row.botId} data={row.data} />
        </div>
      );
    case "setup":
      return <SetupCard data={row.data} />;
    case "note":
      return <div className="mx-auto max-w-md rounded-2xl bg-muted px-4 py-2.5 text-center text-[13px] text-muted-foreground">{row.entry.text}</div>;
  }
}

const SUGGESTIONS = [
  { icon: <Sparkles size={15} />, text: "What can you do for me?" },
  { icon: <CalendarClock size={15} />, text: "Every weekday at 9am, send me a short briefing" },
  { icon: <Globe size={15} />, text: "Research the best note-taking apps and summarise" },
  { icon: <Brain size={15} />, text: "Remember that I prefer concise answers" },
];

/** The reply as the agent writes it; the finished message takes its place. On its own, so new words redraw only this. */
function DraftReply({ botId }: { botId: string }) {
  const draft = useStore((s) => s.drafts[botId]);
  if (!draft) return null;
  return (
    <div aria-busy="true" className="max-w-[min(100%,680px)] text-[16px] leading-[1.55]">
      <Markdown text={draft.text} />
    </div>
  );
}

/** Whether this tab is the one on screen. */
function usePageVisible(): boolean {
  return useSyncExternalStore(
    (f) => {
      document.addEventListener("visibilitychange", f);
      return () => document.removeEventListener("visibilitychange", f);
    },
    () => document.visibilityState === "visible",
  );
}

export function ChatView({ bot, panelOpen, covered = false, onTogglePanel, onStartGroup }: { bot: BotSummary; panelOpen: boolean; /** Settings or the panel is over it, so nobody is reading it. */ covered?: boolean; onTogglePanel: () => void; onStartGroup: () => void }) {
  const entries = useStore((s) => s.messages[bot.id]);
  const approvals = useStore((s) => s.approvals);
  const settled = useStore((s) => s.settled);
  const unsent = useStore((s) => s.outbox[bot.id]);
  // The bot's own provider needs a key (OpenRouter unless it runs on another).
  const provider = bot.provider ?? "openrouter";
  const needsKey = useStore((s) => (s.me?.providers ? s.me.providers[provider]?.connected === false : provider === "openrouter" && !!s.me?.openrouter && !s.me.openrouter.connected));
  // A bot still on the default provider while another connection works (say, Claude Code on this
  // Mac): point at the model picker, not at a key the user may not want.
  const { connections, runners } = useConnections();
  const thisRunnerId = useThisRunnerId();
  const usable = !bot.modelSelection && needsKey ? (connections ?? []).find((c) => !c.disabled && statusView(c, { runners, now: Date.now(), thisRunnerId }).kind === "ok") : undefined;
  const supabaseOn = useStore((s) => !!s.supabase?.configured);
  const project = useStore((s) => (bot.projectId ? s.projects.find((p) => p.id === bot.projectId) : undefined));
  const mentions = useMemo<Mention[]>(() => (supabaseOn ? [{ name: "Supabase", description: "Databases, auth and storage", icon: <IntegrationLogo name="supabase" size={17} /> }] : []), [supabaseOn]);
  const scroller = useRef<HTMLDivElement>(null);
  const [stick, setStick] = useState(true);

  const [loadError, setLoadError] = useState<string | null>(null);
  const loadMessages = () => {
    setLoadError(null);
    return actions.loadMessages(bot.id).catch((e) => setLoadError((e as Error).message));
  };

  useEffect(() => watchChat(bot.id), [bot.id]);
  useEffect(() => {
    if (!entries) void loadMessages();
  }, [bot.id, entries]); // eslint-disable-line react-hooks/exhaustive-deps
  // Read means seen: not while the tab is in the background or something covers the chat.
  const seen = usePageVisible() && !covered;
  useEffect(() => {
    if (seen) actions.markRead(bot.id);
  }, [bot.id, entries?.length, bot.unread, seen]);

  const rows = useMemo(
    () => [...buildRows(entries ?? [], bot, [...approvals, ...Object.values(settled)]), ...(unsent ?? []).map((i) => unsentRow(i, bot.id))],
    [entries, bot, approvals, settled, unsent],
  );
  // Run receipts: each run's record, loaded once and kept current by run.status events.
  const liveRun = useStore((s) => s.runs[bot.id]);
  const [runs, setRuns] = useState<Record<string, RunRecord>>({});
  useEffect(() => {
    setRuns({});
    api.runs(bot.id, 50).then((list) => setRuns(Object.fromEntries(list.map((r) => [r.id, r])))).catch(() => {});
  }, [bot.id]);
  useEffect(() => {
    if (liveRun) setRuns((m) => ({ ...m, [liveRun.id]: liveRun }));
  }, [liveRun]);
  /** The row each run's receipt sits under: its last message in the feed. */
  const receiptAt = useMemo(() => {
    const at = new Map<number, string>();
    const seen = new Set<string>();
    for (let i = rows.length - 1; i >= 0; i--) {
      const r = rows[i];
      const runId = r.kind === "widget" ? r.runId : r.kind === "assistant" || r.kind === "send" || r.kind === "note" ? r.entry.runId : null;
      if (runId && !seen.has(runId) && !(r.kind === "widget" && r.data.reason === "command")) {
        seen.add(runId);
        at.set(i, runId);
      }
    }
    return at;
  }, [rows]);
  /** A day chip ("Today", "Yesterday", "Mon 12 Oct") above the first row of each day. */
  const dividerAt = useMemo(() => {
    const at = new Map<number, string>();
    let last = "";
    rows.forEach((r, i) => {
      const t = rowTime(r);
      if (t == null) return;
      const key = new Date(t).toDateString();
      if (key !== last) at.set(i, dayLabel(t));
      last = key;
    });
    return at;
  }, [rows]);
  const widgetActions = useMemo(() => ({ botId: bot.id, ask: (text: string) => actions.send(bot.id, text) }), [bot.id]);
  const commands = useMemo<Command[]>(
    () => [
      { name: "trace", description: "Where the latest run's time and money went", icon: <Activity size={16} />, run: () => api.postWidget(bot.id, "trace").catch((e) => toast((e as Error).message, "err")) },
      { name: "context", description: "What fills the context window right now", icon: <Layers size={16} />, run: () => api.postWidget(bot.id, "context").catch((e) => toast((e as Error).message, "err")) },
    ],
    [bot.id],
  );
  const orphanApprovals = approvals.filter((a) => a.botId === bot.id && !(entries ?? []).some((e) => e.toolCalls?.some((c) => c.id === a.toolCallId)));

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick) el.scrollTop = el.scrollHeight;
  }, [rows.length, stick, entries]);
  // Content can grow without new entries (a reply being written, a live migration card, images loading): keep pinned.
  const content = useRef<HTMLDivElement>(null);
  const stickRef = useRef(stick);
  stickRef.current = stick;
  useEffect(() => {
    const el = scroller.current;
    if (!el || !content.current) return;
    // The scroller shrinks too when the composer grows (a long draft, attachments, a notice).
    const ro = new ResizeObserver(() => stickRef.current && (el.scrollTop = el.scrollHeight));
    ro.observe(content.current);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const onScroll = async () => {
    const el = scroller.current;
    if (!el) return;
    setStick(el.scrollHeight - el.scrollTop - el.clientHeight < 80);
    if (el.scrollTop < 40 && entries?.length) {
      const fromEnd = el.scrollHeight - el.scrollTop;
      const n = await actions.loadOlder(bot.id);
      if (n) requestAnimationFrame(() => (el.scrollTop = el.scrollHeight - fromEnd));
    }
  };

  const working = bot.status === "working";
  // The question it's waiting on, until you write anything back.
  const question = useMemo(() => (unsent?.length ? null : pendingAsk(entries ?? [])), [entries, unsent]);

  return (
    <div className="relative flex h-full min-w-0 flex-1 flex-col">
      <BotHeader bot={bot} onTogglePanel={onTogglePanel} panelOpen={panelOpen} onStartGroup={onStartGroup} rows={rows} />
      <div ref={scroller} onScroll={onScroll} className="scroll-edge flex-1 overflow-y-auto">
        <div ref={content} className="mx-auto w-full max-w-[760px] space-y-5 px-4 pt-24 pb-6 sm:px-6">
          {entries && rows.length === 0 && (
            <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={spring} className="flex flex-col items-center pt-[6vh] text-center">
              <motion.span initial={{ scale: 0.9, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={morphSpring}>
                <Avatar bot={bot} size={76} />
              </motion.span>
              <h2 className="mt-5 text-[22px] leading-tight font-medium tracking-[-0.02em]">Say hello to {bot.name}</h2>
              <p className="mt-2 max-w-md text-[15px] leading-snug text-muted-foreground">{bot.label || bot.role.split("\n")[0] || "Your always-on teammate. Give it a job and it keeps working after you close the tab."}</p>
              {/* One-tap prompts (AI Elements' Suggestion): quiet pills that send straight away. */}
              <div className="mt-8 flex w-full max-w-xl flex-wrap justify-center gap-2">
                {SUGGESTIONS.map((s) => (
                  <button
                    key={s.text}
                    type="button"
                    onClick={() => actions.send(bot.id, s.text)}
                    className="inline-flex min-h-9 items-center gap-2 rounded-full px-3.5 py-1.5 text-left text-[14px] leading-snug text-foreground-2 ring-1 ring-border transition-colors hover:bg-muted hover:text-foreground active:scale-[0.98]"
                  >
                    <span className="shrink-0 text-muted-foreground">{s.icon}</span>
                    {s.text}
                  </button>
                ))}
              </div>
            </motion.div>
          )}
          {!entries && (loadError ? <LoadError what="this chat" error={loadError} onRetry={loadMessages} /> : (
            <div className="pt-20 text-center">
              <Thinking />
            </div>
          ))}
          <WidgetActions.Provider value={widgetActions}>
            <AnimatePresence initial={false}>
              {rows.map((r, i) => {
                const runId = receiptAt.get(i);
                const run = runId ? runs[runId] : undefined;
                const day = dividerAt.get(i);
                return (
                  <motion.div key={rowKey(r)} layout="position" initial={"entry" in r && streamedIds.has(r.entry.id) ? false : { opacity: 0, y: 10, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={spring}>
                    {day && (
                      <div className="mb-5 flex justify-center">
                        <span className="rounded-full bg-muted px-3 py-1 text-[12px] font-medium text-muted-foreground">{day}</span>
                      </div>
                    )}
                    <RowView row={r} />
                    {run && (
                      <div className="mt-1.5">
                        <RunReceipt key={run.id} botId={bot.id} run={run} />
                      </div>
                    )}
                  </motion.div>
                );
              })}
            </AnimatePresence>
          </WidgetActions.Provider>
          {orphanApprovals.map((a) => (
            <ApprovalCard key={a.id} approval={a} />
          ))}
          <DraftReply botId={bot.id} />
          <RunStatus bot={bot} />
        </div>
      </div>
      <Composer
        key={bot.id}
        draftKey={`bot:${bot.id}`}
        allowAttachments
        mentions={mentions}
        commands={commands}
        placeholder={working ? `Steer ${bot.name}…` : mentions.length ? "Ask anything, @ for connectors, / for views" : `Message ${bot.name}, or / for views`}
        status={<ComposerStatus bot={bot} project={project} busy={working} />}
        onSend={(t, attachments, opts) => void actions.send(bot.id, t, attachments, opts)}
        toolbar={(c) => ({
          left: (
            <>
              <AddMenu bot={bot} c={c} allowFiles />
              <PermissionMenu bot={bot} />
            </>
          ),
          right: (
            <>
              <BotModelPicker bot={bot} />
              <MicButton c={c} language={bot.language} />
            </>
          ),
        })}
        notice={
          <>
            {question && (
              <DecisionCard
                key={question.id}
                className="mb-2"
                decisions={[{ id: question.id, question: question.ask.question, task: bot.name, options: question.ask.options.map((o) => ({ ...o, id: o.title })) }]}
                onDecide={(_, answer) => void actions.send(bot.id, typeof answer === "string" ? answer : "option" in answer ? answer.option : answer.text)}
              />
            )}
            {bot.hidden ? (
            // Archived: paused until you write to it (sending brings it back) or unarchive it here.
            <div className="flex items-center justify-between gap-3 rounded-2xl bg-card px-4 py-2.5 text-[13px] ring-1 ring-border">
              <span className="text-foreground-2">{bot.name} is archived, so its routines and heartbeat are paused. Sending a message brings it back.</span>
              <button type="button" className="shrink-0 font-medium hover:text-foreground" onClick={async () => actions.upsertBot(await api.updateBot(bot.id, { hidden: false }))}>
                Unarchive
              </button>
            </div>
          ) :
          needsKey &&
          (usable ? (
            <div className="flex items-center justify-between gap-3 rounded-2xl bg-card px-4 py-2.5 text-[13px] ring-1 ring-border">
              <span className="text-foreground-2">
                {bot.name} doesn't have a model yet. You're connected to <span className="font-medium text-foreground">{usable.label}</span>: pick one of its models below.
              </span>
            </div>
          ) : provider === "claude-code" ? (
            <div className="flex items-center justify-between gap-3 rounded-2xl bg-card px-4 py-2.5 text-[13px] ring-1 ring-border">
              <span className="text-foreground-2">
                {bot.name} replies in your own Claude Code. Start your runner where you're signed in: <code className="font-mono text-[12px] text-foreground">npx shipwith@latest runner</code>
              </span>
            </div>
          ) : (
            <Link to={`/app/settings/models/new?source=${encodeURIComponent(joinDriverId(LEGACY_PROVIDERS[provider].driver, LEGACY_PROVIDERS[provider].flavor))}`} className="flex items-center justify-between gap-3 rounded-2xl bg-card px-4 py-2.5 text-[13px] ring-1 ring-border hover:text-foreground">
              <span className="text-foreground-2">
                Connect your {providerLabel(provider)} {provider === "litellm" ? "proxy" : "key"} so {bot.name} can reply.
              </span>
              <span className="shrink-0 font-medium">Connect →</span>
            </Link>
          )) || <ConnectionBanner bot={bot} />}
          </>
        }
      />
    </div>
  );
}

export interface Mention {
  name: string;
  description: string;
  icon: ReactNode;
}

/** A "/" command: runs in the app, no message is sent. */
export interface Command {
  name: string;
  description: string;
  icon: ReactNode;
  run: () => void;
}

/** Text with complete @Mentions (and the one being typed) in the mention colour. */
function renderMentions(text: string, mentions: Mention[]): ReactNode[] {
  const names = mentions.map((m) => m.name).join("|");
  return text.split(new RegExp(`(@(?:${names})\\b|@\\w*$)`)).map((p, i) =>
    i % 2 ? (
      <span key={i} className="text-brand">
        {p}
      </span>
    ) : (
      <span key={i}>{p}</span>
    ),
  );
}


/** What the agent's browser showed, under its tool chip. Each opens full size in a new tab. */
function ScreenshotStrip({ shots, url }: { shots: Attachment[]; url: string }) {
  return (
    <div className="mt-2 mb-1 ml-1 flex gap-2 overflow-x-auto">
      {shots.map((a) => (
        <a key={a.id} href={a.url} target="_blank" rel="noreferrer" title={url} className="block w-[min(320px,70vw)] shrink-0 overflow-hidden rounded-xl bg-muted shadow-card">
          <img src={a.url} alt={`Screenshot of ${url}`} loading="lazy" width={a.width} height={a.height} className="aspect-[16/10] w-full object-cover object-top" />
        </a>
      ))}
    </div>
  );
}

/** The composer, under the messages (in the layout, so it never covers them). */
export function Composer({
  draftKey,
  placeholder,
  onSend,
  hint,
  notice,
  allowAttachments = false,
  mentions = [],
  commands = [],
  chip,
  status,
  toolbar,
}: {
  /** The conversation this writes in: its draft is kept under this name while you're elsewhere. */
  draftKey: string;
  placeholder: string;
  /** `now` (⌘/Ctrl+Enter): act on it at once, stopping what the agent is doing. Resolving to false puts the draft back. */
  onSend: (text: string, attachments: Attachment[], opts: { now: boolean }) => void | Promise<boolean>;
  hint?: string;
  /** Shown above the input, inside the floating composer (e.g. "connect your key"). */
  notice?: ReactNode;
  /** Files and images, by the Add menu, drag and drop or paste. */
  allowAttachments?: boolean;
  /** Connectors offered when you type "@". */
  mentions?: Mention[];
  /** Views offered when the message starts with "/" (e.g. /trace). */
  commands?: Command[];
  /** A small pill inside the composer, e.g. the agent's project. */
  chip?: ReactNode;
  /** A strip tucked behind the composer's top edge (branch, project, context). */
  status?: ReactNode;
  /** Controls under the input (Add, Permission, Model, mic), given a handle on the composer. */
  toolbar?: (c: ComposerControls) => { left?: ReactNode; right?: ReactNode };
}) {
  const draft = useDraft(draftKey);
  const { text, goal, files: pending } = draft;
  const state = composerState(draft);
  const setText = (t: string) => updateDraft(draftKey, () => ({ text: t }));
  const setGoal = (g: string | null) => updateDraft(draftKey, () => ({ goal: g }));
  const [caret, setCaret] = useState(0);
  const [pick, setPick] = useState(0);
  const [dismissed, setDismissed] = useState("");
  const mirror = useRef<HTMLDivElement>(null);
  // "@Sup|" before the caret opens the connector card; the rest of the name shows as ghost text.
  const at = mentions.length ? /(^|\s)@(\w*)$/.exec(text.slice(0, caret)) : null;
  // "/tr" at the start offers the matching commands in the same card.
  const slash = commands.length ? /^\/(\w*)$/.exec(text) : null;
  const query = slash ? slash[1] : (at?.[2] ?? "");
  const matches: (Mention & { command?: Command })[] = slash
    ? commands.filter((c) => c.name.startsWith(query.toLowerCase())).map((c) => ({ name: `/${c.name}`, description: c.description, icon: c.icon, command: c }))
    : at
      ? mentions.filter((m) => m.name.toLowerCase().startsWith(query.toLowerCase()))
      : [];
  const open = matches.length > 0 && dismissed !== text;
  const choice = open ? matches[Math.min(pick, matches.length - 1)] : null;
  const ghost = choice && !slash && caret === text.length ? choice.name.slice(query.length) : "";
  useEffect(() => setPick(0), [query]);
  const runCommand = (c: Command) => {
    c.run();
    setText("");
    setCaret(0);
  };
  const accept = (m: Mention & { command?: Command }) => {
    if (m.command) return runCommand(m.command);
    const before = text.slice(0, caret).replace(/@(\w*)$/, `@${m.name} `);
    const next = before + text.slice(caret).replace(/^\w+/, "");
    setText(next);
    requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.setSelectionRange(before.length, before.length);
      setCaret(before.length);
    });
  };
  const ref = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${Math.min(220, el.scrollHeight)}px`;
  }, [text]);
  useEffect(() => ref.current?.focus(), []);
  const add = (files: Iterable<File>) => addFiles(draftKey, files).forEach((why) => toast(why, "err"));
  // A screenshot from the preview panel ("Attach to chat") lands here, already uploaded.
  useChatAttachments(allowAttachments, (a) => addAttachment(draftKey, a));
  const submit = (now = false) => {
    const exact = commands.find((c) => text.trim() === `/${c.name}`);
    if (exact && pending.length === 0) return runCommand(exact);
    if (state !== "ready") return;
    const sent = takeDraft(draftKey);
    void onSend(sent.text, sent.attachments, { now })?.then((ok) => ok || restoreDraft(draftKey, sent.draft));
  };
  const ready = state === "ready";
  const controls: ComposerControls = {
    text,
    setText: (t) => {
      setText(t);
      setCaret(t.length);
    },
    attach: () => fileInput.current?.click(),
    insert: (piece) => {
      const at = ref.current?.selectionStart ?? text.length;
      const before = text.slice(0, at);
      const lead = before && !/\s$/.test(before) ? " " : "";
      const next = before + lead + piece + text.slice(at);
      setText(next);
      requestAnimationFrame(() => {
        const pos = (before + lead + piece).length;
        ref.current?.focus();
        ref.current?.setSelectionRange(pos, pos);
        setCaret(pos);
      });
    },
    setGoal,
  };
  const tools = toolbar?.(controls);
  return (
    <div className="relative z-20 shrink-0 px-3 pb-3 sm:px-6 sm:pb-5">
      <div className="relative mx-auto w-full max-w-[760px]">
        {/* Transient things float above the composer; anything that stays is in the layout. */}
        <AnimatePresence>
          {hint && (
            <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 6 }} className="pointer-events-none absolute inset-x-0 bottom-full mb-2 flex justify-center">
              <span className="glass rounded-full px-3 py-1 text-[12px] font-medium text-foreground-2">{hint}</span>
            </motion.div>
          )}
        </AnimatePresence>
        {notice && <div className="mb-2 empty:hidden">{notice}</div>}
        <AnimatePresence>
          {open && (
            <motion.div
              initial={{ opacity: 0, y: 6, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 6, scale: 0.98 }}
              transition={{ duration: 0.16 }}
              className="glass absolute bottom-full left-0 z-30 mb-2 w-full max-w-[400px] overflow-hidden rounded-2xl p-1.5"
              role="listbox"
            >
              {matches.map((m, i) => (
                <button
                  key={m.name}
                  role="option"
                  aria-selected={m === choice}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    accept(m);
                  }}
                  onMouseEnter={() => setPick(i)}
                  className={`flex w-full items-start gap-2.5 rounded-xl px-3 py-2 text-left ${m === choice ? "bg-secondary" : ""}`}
                >
                  <span className="mt-0.5">{m.icon}</span>
                  <span className="min-w-0">
                    <span className="block text-[15px] font-medium tracking-[-0.015em]">{m.name}</span>
                    <span className="block truncate text-[13px] text-muted-foreground">{m.description}</span>
                  </span>
                </button>
              ))}
            </motion.div>
          )}
        </AnimatePresence>
        {status}
        <div
          className="relative z-10 rounded-[26px] bg-background p-2 shadow-flyout ring-1 ring-border"
          onDragOver={allowAttachments ? (e) => e.preventDefault() : undefined}
          onDrop={
            allowAttachments
              ? (e) => {
                  e.preventDefault();
                  add(e.dataTransfer.files);
                }
              : undefined
          }
        >
          {pending.length > 0 && <AttachmentStrip items={pending} onRemove={(k) => removeFile(draftKey, k)} onRetry={(k) => void uploadFile(draftKey, k)} />}
          {state === "upload_failed" && (
            <p role="alert" className="px-3 pb-1 text-[12.5px] text-destructive">
              Couldn't upload {pending.filter((p) => p.error).map((p) => p.name).join(", ")}. Try again or remove it to send.
            </p>
          )}
          {(chip || goal) && (
            <div className="flex flex-wrap items-center gap-1.5 px-2 pt-1">
              {chip}
              {goal && <GoalChip goal={goal} onClear={() => setGoal(null)} />}
            </div>
          )}
          {allowAttachments && (
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                add(e.target.files ?? []);
                e.target.value = "";
              }}
            />
          )}
          <div className="relative min-w-0 px-2">
            {mentions.length > 0 && (
              // Mirror under the transparent textarea: colours mentions and shows the ghost completion.
              <div ref={mirror} aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden px-2 py-2 text-[16px] leading-[1.38] tracking-[-0.018em] break-words whitespace-pre-wrap">
                {renderMentions(text, mentions)}
                {ghost && <span className="text-brand opacity-45">{ghost}</span>}
              </div>
            )}
            <textarea
              data-composer // its text is a draft, kept (lib/letGo.ts)
              onScroll={(e) => mirror.current && (mirror.current.scrollTop = e.currentTarget.scrollTop)}
              onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
              onPaste={
                allowAttachments
                  ? (e) => {
                      const files = [...e.clipboardData.files];
                      if (files.length) {
                        e.preventDefault();
                        add(files);
                      }
                    }
                  : undefined
              }
              ref={ref}
              rows={1}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setCaret(e.target.selectionStart ?? e.target.value.length);
              }}
              onKeyDown={(e) => {
                if (choice && (e.key === "Tab" || e.key === "Enter") && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  accept(choice);
                  return;
                }
                if (open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
                  e.preventDefault();
                  setPick((p) => (p + (e.key === "ArrowDown" ? 1 : matches.length - 1)) % matches.length);
                  return;
                }
                if (open && e.key === "Escape") {
                  e.preventDefault();
                  setDismissed(text);
                  return;
                }
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  submit(true);
                  return;
                }
                // Touch keyboards have no Shift+Enter: there Return is a new line and Send sends.
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && !matchMedia("(pointer: coarse)").matches) {
                  e.preventDefault();
                  submit();
                }
              }}
              placeholder={placeholder}
              aria-label={placeholder}
              className={`relative block max-h-[min(220px,30dvh)] w-full resize-none bg-transparent py-2 text-[16px] leading-[1.38] tracking-[-0.018em] outline-none placeholder:truncate placeholder:text-tertiary focus-visible:outline-none ${mentions.length ? "text-transparent caret-foreground" : ""}`}
            />
          </div>
          <div className="flex items-center gap-1 pt-0.5">
            {tools?.left ??
              (allowAttachments && (
                <button type="button" className="flex h-9 w-9 items-center justify-center rounded-full text-foreground-2 transition-colors hover:bg-accent hover:text-foreground" onClick={() => fileInput.current?.click()} aria-label="Attach files">
                  <ImagePlus size={18} />
                </button>
              ))}
            <div className="flex-1" />
            {tools?.right}
            <motion.span animate={{ scale: ready ? 1 : 0.9, opacity: ready ? 1 : 0.35 }} transition={liquidSpring} className="relative ml-0.5 shrink-0">
              <button type="button" className="flex h-9 w-9 items-center justify-center rounded-full bg-brand text-brand-foreground transition-colors hover:bg-brand-hover disabled:pointer-events-none" disabled={!ready} onClick={() => submit()} aria-label="Send">
                <ArrowUp size={18} weight="bold" />
              </button>
            </motion.span>
          </div>
        </div>
      </div>
    </div>
  );
}
