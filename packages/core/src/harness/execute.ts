// Tool execution. Pure dispatch over the host-provided ToolRuntime.
import { parseAsk } from "../ask";
import { describeCron, isValidCron } from "../cron";
import { validateWidget } from "../widgets";
import { isSetupStep } from "../setup/card";
import { SETUP_RECIPES } from "../setup/recipes";
import type { MemoryScope } from "../types";
import { truncate } from "../util";
import { GOOGLE_TOOLS, searchTools, TOOL_MAP, type GoogleToolName, type ToolRuntime } from "./tools";

export interface ToolOutcome {
  output: string;
  ok: boolean;
  /** Deferred tools to add to the run (from tool_search). */
  loadTools?: string[];
  /** Structured result for the UI, saved on the transcript entry. Never shown to the model. */
  data?: unknown;
  /** The turn ends once the calls of this step are done (ask_user). */
  endsTurn?: boolean;
}

/** Per-call context for tools that report live progress or must resume after an engine retry. */
export interface ToolContext {
  callId: string;
  progress(data: unknown): void;
}

const MAX_OUTPUT = 12_000;

export function htmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<(br|\/p|\/div|\/h[1-6]|\/li|\/tr)>/gi, "\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n\s*\n+/g, "\n\n")
    .trim();
}

function normPath(p: unknown): string {
  const s = String(p ?? "").trim() || "/workspace";
  return s.startsWith("/") ? s : `/workspace/${s.replace(/^\.\//, "")}`;
}

/** Tools that touch the computer: their results lead with any notice it has for this agent. */
const COMPUTER_TOOLS = new Set(["shell", "read_file", "write_file", "list_files"]);

export async function executeTool(
  name: string,
  args: Record<string, unknown>,
  rt: ToolRuntime,
  loaded: string[],
  ctx: ToolContext = { callId: "", progress: () => {} },
): Promise<ToolOutcome> {
  const out = await runTool(name, args, rt, loaded, ctx);
  if (!COMPUTER_TOOLS.has(name) || !rt.computer.notices) return out;
  // Asked after the call, since the call is what wakes (and maybe restores) the computer.
  const notice = await rt.computer.notices().catch(() => null);
  return notice ? { ...out, output: `<computer_notice>\n${notice}\n</computer_notice>\n\n${out.output}` } : out;
}

async function runTool(name: string, args: Record<string, unknown>, rt: ToolRuntime, loaded: string[], ctx: ToolContext): Promise<ToolOutcome> {
  try {
    switch (name) {
      case "send_to_user": {
        const text = String(args.text ?? "").trim();
        if (!text) return { ok: false, output: "text is required" };
        const urgency = (["low", "normal", "urgent"].includes(String(args.urgency)) ? args.urgency : "normal") as
          | "low"
          | "normal"
          | "urgent";
        const r = await rt.sendToUser(text, urgency);
        return { ok: true, output: `Delivered to: ${r.delivered.join(", ") || "web inbox"}` };
      }
      case "ask_user": {
        const ask = parseAsk(args);
        if ("error" in ask) return { ok: false, output: ask.error };
        if (!rt.askUser) return { ok: false, output: "Nobody can answer a question here. Decide yourself, and say what you chose in your summary." };
        await rt.askUser(ask);
        return { ok: true, output: "Asked. End your turn now: their answer comes as their next message.", data: ask, endsTurn: true };
      }
      case "shell": {
        const command = String(args.command ?? "");
        if (!command) return { ok: false, output: "command is required" };
        const r = await rt.computer.exec(command, { cwd: args.cwd ? normPath(args.cwd) : "/workspace", timeoutMs: 120_000 });
        const body = [r.stdout && `stdout:\n${r.stdout}`, r.stderr && `stderr:\n${r.stderr}`].filter(Boolean).join("\n");
        return { ok: r.exitCode === 0, output: truncate(`exit code ${r.exitCode}\n${body}`, MAX_OUTPUT) };
      }
      case "read_file": {
        const content = await rt.computer.readFile(normPath(args.path));
        return { ok: true, output: truncate(content, MAX_OUTPUT) };
      }
      case "write_file": {
        const path = normPath(args.path);
        const content = String(args.content ?? "");
        await rt.computer.writeFile(path, content);
        return { ok: true, output: `Wrote ${content.length} bytes to ${path}` };
      }
      case "list_files": {
        const items = await rt.computer.listFiles(normPath(args.path));
        if (items.length === 0) return { ok: true, output: "(empty)" };
        return {
          ok: true,
          output: items.map((i) => `${i.type === "dir" ? "d" : "-"} ${i.name}${i.size != null ? ` (${i.size}b)` : ""}`).join("\n"),
        };
      }
      case "web_fetch": {
        const url = String(args.url ?? "");
        if (!/^https?:\/\//i.test(url)) return { ok: false, output: "url must start with http:// or https://" };
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 20_000);
        try {
          const res = await rt.fetch(url, {
            headers: { "user-agent": "shipwithBot/0.1 (+https://app.shipwith.si)", accept: "text/html,application/json,text/plain,*/*" },
            signal: ctrl.signal,
          });
          const type = res.headers.get("content-type") ?? "";
          const raw = await res.text();
          const text = type.includes("html") ? htmlToText(raw) : raw;
          return { ok: res.ok, output: truncate(`HTTP ${res.status} ${type}\n\n${text}`, MAX_OUTPUT) };
        } finally {
          clearTimeout(timer);
        }
      }
      case "http_request": {
        const url = String(args.url ?? "");
        if (!/^https?:\/\//i.test(url)) return { ok: false, output: "url must start with http(s)://" };
        const method = String(args.method ?? "GET").toUpperCase();
        const res = await rt.fetch(url, {
          method,
          headers: (args.headers as Record<string, string>) ?? {},
          body: method === "GET" ? undefined : (args.body as string | undefined),
        });
        return { ok: res.ok, output: truncate(`HTTP ${res.status}\n${await res.text()}`, MAX_OUTPUT) };
      }
      case "memory_search": {
        const items = await rt.memorySearch(String(args.query ?? ""), Math.min(Number(args.limit) || 8, 20));
        if (items.length === 0) return { ok: true, output: "No matching memories." };
        return { ok: true, output: items.map((m) => `[${m.scope}] ${m.content}${m.tags.length ? ` (#${m.tags.join(" #")})` : ""}`).join("\n") };
      }
      case "memory_write": {
        const scope = (["core", "long", "shared"].includes(String(args.scope)) ? args.scope : "long") as MemoryScope;
        const content = String(args.content ?? "").trim();
        if (!content) return { ok: false, output: "content is required" };
        const tags = Array.isArray(args.tags) ? args.tags.map(String).slice(0, 8) : [];
        const item = await rt.memoryWrite(scope, content, tags);
        return { ok: true, output: `Saved ${scope} memory ${item.id}.` };
      }
      case "tool_search": {
        const found = searchTools(String(args.query ?? ""), loaded);
        if (found.length === 0) return { ok: true, output: "No additional tools matched. Your loaded tools are all that's available for that." };
        return {
          ok: true,
          loadTools: found.map((t) => t.name),
          output: `Loaded tools (now callable):\n${found.map((t) => `- ${t.name}: ${t.description}`).join("\n")}`,
        };
      }
      case "send_to_bot": {
        const r = await rt.sendToBot(String(args.handle ?? "").replace(/^@/, ""), String(args.text ?? ""));
        return { ok: r.ok, output: r.detail };
      }
      case "supabase_query":
      case "supabase_schema":
      case "supabase_dry_run":
      case "supabase_apply_migration": {
        if (!rt.supabase) return { ok: false, output: "Supabase isn't connected. Ask the user to connect it under Connect Apps." };
        const r = await rt.supabase(name, args, ctx);
        return { ok: r.ok, output: truncate(r.output, MAX_OUTPUT), data: r.data };
      }
      case "show_widget": {
        const v = validateWidget(args.widget, { runId: args.runId });
        if (!v.ok) return { ok: false, output: v.error };
        if (!rt.showWidget) return { ok: false, output: "Widgets can't be shown here." };
        const r = await rt.showWidget(v.widget, v.props);
        return { ok: true, output: r.output, data: r.data };
      }
      case "create_task": {
        if (!rt.createTask) return { ok: false, output: "The Delegate board isn't available here." };
        const title = String(args.title ?? "").trim();
        if (!title) return { ok: false, output: "Give the task a title." };
        const out = await rt.createTask({
          title,
          body: String(args.body ?? ""),
          project: args.project ? String(args.project) : undefined,
          agent: args.agent ? String(args.agent).replace(/^@/, "") : undefined,
        });
        return { ok: true, output: out };
      }
      case "create_routine": {
        const cron = String(args.cron ?? "");
        if (!isValidCron(cron)) return { ok: false, output: `Invalid cron "${cron}". Use 5 fields: min hour dom month dow.` };
        const r = await rt.createRoutine({
          name: String(args.name ?? "routine"),
          cron,
          prompt: String(args.prompt ?? ""),
          tz: args.tz ? String(args.tz) : undefined,
        });
        return {
          ok: true,
          output: `Routine ${r.id} "${r.name}" scheduled (${describeCron(r.cron)}, ${r.tz}). Next run: ${r.nextRunAt ? new Date(r.nextRunAt).toISOString() : "n/a"}`,
        };
      }
      case "list_routines": {
        const list = await rt.listRoutines();
        if (list.length === 0) return { ok: true, output: "No routines." };
        return {
          ok: true,
          output: list.map((r) => `${r.id} · ${r.name} · ${describeCron(r.cron)} (${r.tz}) · ${r.enabled ? "on" : "off"} · ${r.prompt.slice(0, 80)}`).join("\n"),
        };
      }
      case "delete_routine": {
        const ok = await rt.deleteRoutine(String(args.id ?? ""));
        return { ok, output: ok ? "Deleted." : "No routine with that id." };
      }
      case "save_skill": {
        const s = await rt.saveSkill({
          name: String(args.name ?? "").trim(),
          description: String(args.description ?? "").trim(),
          body: String(args.body ?? ""),
        });
        return { ok: true, output: `Saved skill "${s.name}". It now appears in every bot's skill index.` };
      }
      case "setup_status": {
        if (!rt.setupStatus) return { ok: false, output: "Setup details aren't available here." };
        return { ok: true, output: await rt.setupStatus() };
      }
      case "suggest_setup": {
        if (!rt.suggestSetup) return { ok: false, output: "Setup cards can't be shown here." };
        if (!isSetupStep(args.step)) return { ok: false, output: `Unknown step "${String(args.step)}". Use "runner" or one of: ${SETUP_RECIPES.map((r) => r.id).join(", ")}.` };
        const reason = String(args.reason ?? "").trim().slice(0, 200);
        const r = await rt.suggestSetup({ step: args.step, machine: args.machine ? String(args.machine).slice(0, 100) : null, reason });
        return { ok: true, output: r.output, data: r.data };
      }
      case "load_skill": {
        const s = await rt.loadSkill(String(args.name ?? ""));
        return s ? { ok: true, output: `# Skill: ${s.name}\n${s.description}\n\n${s.body}` } : { ok: false, output: "No such skill." };
      }
      case "browser": {
        if (!rt.browser) return { ok: false, output: "Browser is not configured on this server (needs the Browser Rendering binding). Use web_fetch instead." };
        const r = await rt.browser(String(args.url ?? ""), Array.isArray(args.actions) ? (args.actions as any) : []);
        return { ok: true, output: truncate(r.output, MAX_OUTPUT), data: r.data };
      }
      case "preview_url":
      case "preview_screenshot":
      case "preview_console": {
        if (!rt.preview) return { ok: false, output: "Previews aren't available on this server." };
        const port = args.port == null ? undefined : Number(args.port);
        const path = args.path == null ? undefined : String(args.path);
        if (name === "preview_url") return { ok: true, output: await rt.preview.url(Number(port), path) };
        if (name === "preview_console") return { ok: true, output: truncate(await rt.preview.console(Number(port), path), MAX_OUTPUT) };
        const r = await rt.preview.screenshot({ port, url: args.url == null ? undefined : String(args.url), path, width: args.width == null ? undefined : Number(args.width) });
        return { ok: true, output: truncate(r.output, MAX_OUTPUT), data: r.data };
      }
      default:
        if ((GOOGLE_TOOLS as readonly string[]).includes(name)) {
          if (!rt.google) return { ok: false, output: "Google isn't set up on this server." };
          return { ok: true, output: truncate(await rt.google(name as GoogleToolName, args), MAX_OUTPUT) };
        }
        if (!TOOL_MAP.has(name)) return { ok: false, output: `Unknown tool "${name}".` };
        return { ok: false, output: `Tool "${name}" must be handled by the harness.` };
    }
  } catch (err) {
    return { ok: false, output: `Error: ${(err as Error).message ?? String(err)}` };
  }
}
