// shipwith — the shipwith CLI.
import { spawn } from "node:child_process";
import { hostname, platform } from "node:os";
import { createInterface } from "node:readline/promises";
import { describeCron, messageToUser, type ServerEvent, type ToolCall } from "@shipwith/core";
import { Client, configPath, ShipwithError, loadConfig, saveConfig } from "./client";
import { VERSION } from "./version";

const c = {
  dim: (s: string) => `\x1b[2m${s}\x1b[22m`,
  bold: (s: string) => `\x1b[1m${s}\x1b[22m`,
  orange: (s: string) => `\x1b[38;2;255;149;0m${s}\x1b[39m`,
  green: (s: string) => `\x1b[32m${s}\x1b[39m`,
  red: (s: string) => `\x1b[31m${s}\x1b[39m`,
  yellow: (s: string) => `\x1b[33m${s}\x1b[39m`,
};

const HELP = `${c.orange(c.bold("shipwith"))} — always-on agents in your terminal

${c.bold("Usage")}
  shipwith                                 interactive TUI (bots, chat, approvals)
  shipwith chat [bot]                      interactive TUI, opened on a bot
  shipwith login [--server URL]            sign in (approve in the browser)
  shipwith login --email E --password P    sign in with a password
  shipwith logout | whoami | status
  shipwith key                             your OpenRouter key status
  shipwith key set                         save a key (hidden prompt, or pipe it in)
  shipwith key connect                     connect via OpenRouter in the browser
  shipwith key rm                          disconnect your key
  shipwith bots                            list bots
  shipwith bots create <name> [--role ..]  create a bot
  shipwith send <bot> <message…> [--no-wait]   send and wait for the reply
  shipwith logs <bot> [--limit N]          recent conversation
  shipwith approvals                       pending approvals
  shipwith approve <id> | reject <id>
  shipwith routines <bot>                  list routines
  shipwith routines add <bot> --name N --cron "0 9 * * 1-5" --prompt "…"
  shipwith routines rm <bot> <id>
  shipwith setup [cli…] [--yes]            install and sign in agent CLIs on this machine
                                           (claude-code, codex, acp:gemini, opencode, cursor…)
  shipwith runner [--name N]               run coding agents on this machine with your own
                                           signed-in claude / codex (Claude or ChatGPT plan)
           [--concurrency 1-4]             jobs at once (default 1; the rest queue)
           [--pass-env A,B]                extra env vars agents may see (default: an allowlist)
           [--reset]                       forget this machine's runner credential
           [--config-fd N]                 read the runner's config (JSON) from file descriptor N

${c.bold("Env")}  SHIPWITH_URL, SHIPWITH_TOKEN, SHIPWITH_CONFIG (default ${configPath})`;

function parse(argv: string[]) {
  const pos: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const [k, v] = a.slice(2).split("=");
      if (v !== undefined) flags[k] = v;
      else if (argv[i + 1] && !argv[i + 1].startsWith("--")) flags[k] = argv[++i];
      else flags[k] = true;
    } else pos.push(a);
  }
  return { pos, flags };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function login(client: Client, flags: Record<string, string | boolean>) {
  const cfg = client.cfg;
  if (typeof flags.server === "string") cfg.server = flags.server.replace(/\/$/, "");
  await client.health();
  if (typeof flags.email === "string") {
    let password = typeof flags.password === "string" ? flags.password : "";
    if (!password) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      password = await rl.question("Password: ");
      rl.close();
    }
    const r = await client.req<{ token: string; account: { email: string } }>("POST", "/api/auth/login", { email: flags.email, password, kind: "cli" });
    saveConfig({ ...cfg, token: r.token, email: r.account.email });
    console.log(`${c.green("✓")} Logged in as ${r.account.email}`);
    return;
  }
  // The approval page shows this machine's name and platform, so you can tell it's your terminal.
  const start = await client.req<{ code: string; pollSecret: string; url: string; expiresAt: number }>("POST", "/api/auth/cli/start", { host: hostname(), platform: platform() });
  console.log(`\n  Open ${c.bold(start.url)}\n  check it says ${c.bold(hostname())}, and confirm the code ${c.orange(c.bold(start.code))}\n`);
  process.stdout.write(c.dim("  waiting for approval…"));
  while (Date.now() < start.expiresAt) {
    await sleep(2000);
    const r = await client.req<{ status: string; token?: string }>("POST", "/api/auth/cli/poll", { code: start.code, pollSecret: start.pollSecret });
    if (r.status === "approved" && r.token) {
      const authed = new Client({ ...cfg, token: r.token });
      const me = await authed.me();
      saveConfig({ ...cfg, token: r.token, email: me.email });
      console.log(`\r${c.green("✓")} Logged in as ${me.email}          `);
      return;
    }
    if (r.status === "denied") throw new ShipwithError(403, "The sign-in was denied in the browser.");
    if (r.status === "expired") break;
  }
  throw new ShipwithError(408, "Login code expired. Run shipwith login again.");
}

/** Reads a secret without echoing it: from a pipe when stdin isn't a TTY, else from a masked prompt. */
async function readSecret(prompt: string): Promise<string> {
  if (!process.stdin.isTTY) {
    let data = "";
    for await (const chunk of process.stdin) data += chunk;
    return data.trim();
  }
  process.stdout.write(prompt);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.setEncoding("utf8");
  return new Promise((resolve, reject) => {
    let value = "";
    const done = (fn: () => void) => {
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdin.off("data", onData);
      process.stdout.write("\n");
      fn();
    };
    const onData = (s: string) => {
      for (const ch of s) {
        if (ch === "\r" || ch === "\n") return done(() => resolve(value.trim()));
        if (ch === "\u0003") return done(() => reject(new ShipwithError(130, "Cancelled.")));
        if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1);
        else value += ch;
      }
    };
    process.stdin.on("data", onData);
  });
}

function openBrowser(url: string): void {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
  spawn(cmd, [url], { stdio: "ignore", detached: true }).on("error", () => {}).unref();
}

async function keyCommand(client: Client, sub: string | undefined) {
  switch (sub ?? "status") {
    case "status": {
      const s = await client.keyStatus();
      if (s.last4) {
        const usage = s.usage != null ? ` · $${s.usage.toFixed(4)} used${s.limit != null ? ` of $${s.limit}` : ""}` : "";
        console.log(`${s.valid === false ? c.red("✗ rejected by OpenRouter") : c.green("✓ connected")}  key …${s.last4}${s.source === "oauth" ? c.dim(" (OpenRouter login)") : ""}${usage}`);
      } else if (s.sharedKey) console.log(`${c.green("✓")} using the server's shared key ${c.dim("(shipwith key set to use your own)")}`);
      else {
        console.log(`${c.yellow("!")} No OpenRouter key. Your bots can't reply until you add one:`);
        console.log(`  ${c.bold("shipwith key connect")}   or   ${c.bold("pbpaste | shipwith key set")}`);
      }
      return;
    }
    case "set": {
      const key = await readSecret("OpenRouter key (input hidden): ");
      if (!key) throw new ShipwithError(2, "No key given.");
      const s = await client.setKey(key);
      return console.log(`${c.green("✓")} Saved key …${s.last4}`);
    }
    case "connect": {
      const url = `${client.cfg.server}/app/connect`;
      openBrowser(url);
      return console.log(`Opening ${c.bold(url)}, then click ${c.bold("Connect OpenRouter")}. Check with ${c.bold("shipwith key")}.`);
    }
    case "rm":
      await client.removeKey();
      return console.log("OpenRouter key removed.");
    default:
      throw new ShipwithError(2, "Usage: shipwith key [status|set|connect|rm]");
  }
}

function renderCall(call: ToolCall): string {
  let a: any = {};
  try {
    a = JSON.parse(call.function.arguments);
  } catch {
    // ignore
  }
  return `${call.function.name} ${String(a.command ?? a.path ?? a.url ?? a.query ?? a.task ?? "").slice(0, 100)}`;
}

/** Send a message and stream the bot's work until the run finishes. */
async function sendAndWait(client: Client, botRef: string, text: string, wait: boolean) {
  const bot = await client.resolveBot(botRef);
  let done!: () => void;
  const finished = new Promise<void>((r) => (done = r));
  let runId: string | null = null;
  const early: ServerEvent[] = [];
  const handle = (e: ServerEvent) => {
    if (!("botId" in e) || e.botId !== bot.id) return;
    if (e.type === "message" && e.entry.runId === runId) {
      const en = e.entry;
      if (en.kind === "assistant" && en.text.trim()) console.log(`${c.orange(c.bold(`${bot.emoji} ${bot.name}`))} ${en.text}`);
      for (const call of en.toolCalls ?? []) {
        const said = messageToUser(call);
        if (said !== null) console.log(`${c.orange(c.bold(`${bot.emoji} ${bot.name}`))} ${c.yellow("→ you")} ${said}`);
        else console.log(c.dim(`  ⚙ ${renderCall(call)}`));
      }
    }
    if (e.type === "approval.requested" && e.approval.runId === runId) {
      console.log(c.yellow(`  ⚠ approval needed for ${e.approval.tool}: ${e.approval.reason}`));
      console.log(c.yellow(`    shipwith approve ${e.approval.id}   |   shipwith reject ${e.approval.id}`));
    }
    if (e.type === "run.status" && e.run.id === runId && ["completed", "failed", "cancelled", "skipped"].includes(e.run.status)) {
      if (e.run.status !== "completed") console.log(c.dim(`  run ${e.run.status}${e.run.error ? `: ${e.run.error}` : ""}`));
      console.log(c.dim(`  ${e.run.steps} steps · $${e.run.usage.cost.toFixed(4)}`));
      done();
    }
  };
  const stop = wait
    ? client.subscribe((e) => {
        if (!runId) early.push(e);
        else handle(e);
      })
    : () => {};
  if (wait) await sleep(300); // let the socket connect before the run starts
  const r = await client.send(bot.id, text);
  runId = r.runId;
  if (!wait || !runId) {
    stop();
    console.log(`${c.green("✓")} sent to ${bot.name}${r.queued ? " (queued behind its current work)" : ""}`);
    return;
  }
  for (const e of early.splice(0)) handle(e);
  const timeout = setTimeout(() => {
    console.log(c.dim("  still working — it will keep going in the background. Check later: shipwith logs " + bot.handle));
    done();
  }, 10 * 60_000);
  await finished;
  clearTimeout(timeout);
  stop();
  await client.read(bot.id).catch(() => {});
}

async function main() {
  const { pos, flags } = parse(process.argv.slice(2));
  const cfg = loadConfig();
  const client = new Client(cfg);
  const [cmd, sub, ...rest] = pos;

  if (flags.help || cmd === "help" || flags.h) return console.log(HELP);
  if (flags.version || cmd === "version") return console.log(`shipwith ${VERSION}`);

  switch (cmd) {
    case undefined:
    case "chat": {
      if (!cfg.token) {
        console.log(`Not logged in. Run ${c.bold("shipwith login")} first.`);
        process.exitCode = 1;
        return;
      }
      if (!process.stdin.isTTY) throw new ShipwithError(2, "The interactive UI needs a TTY. Use `shipwith send <bot> <message>` in scripts.");
      const { runTui } = await import("./tui");
      return runTui(client, sub);
    }
    case "login":
      return login(client, flags);
    case "logout":
      if (cfg.token) await client.req("POST", "/api/auth/logout").catch(() => {});
      saveConfig({ server: cfg.server });
      return console.log("Logged out.");
    case "whoami": {
      const me = await client.me();
      const key = me.openrouter ? (me.openrouter.connected ? c.green(" · OpenRouter connected") : c.yellow(" · no OpenRouter key (shipwith key)")) : "";
      return console.log(`${me.email} on ${cfg.server}${key}`);
    }
    case "key":
      return keyCommand(client, sub);
    case "setup": {
      const { runSetup, SetupError } = await import("./setup");
      try {
        return await runSetup([sub, ...rest].filter(Boolean), { yes: flags.yes === true || flags.y === true });
      } catch (err) {
        if (err instanceof SetupError) {
          console.error(`${c.red("✗")} ${err.message}`);
          process.exitCode = 1;
          return;
        }
        throw err;
      }
    }
    case "runner": {
      const { runRunner, RunnerError } = await import("./runner");
      if (flags.reset) {
        const { forgetRunnerCredential } = await import("./client");
        forgetRunnerCredential();
        console.log(`${c.green("✓")} Forgot this machine's runner credential; the next run registers it again.`);
        return;
      }
      if (typeof flags["config-fd"] === "string") {
        const { runFromFd } = await import("./runner-fd");
        process.exitCode = await runFromFd(Number(flags["config-fd"]));
        return;
      }
      try {
        return await runRunner({
          cfg,
          name: typeof flags.name === "string" ? flags.name : undefined,
          concurrency: typeof flags.concurrency === "string" ? Number(flags.concurrency) || 1 : 1,
          passEnv: typeof flags["pass-env"] === "string" ? flags["pass-env"].split(",").map((x) => x.trim()).filter(Boolean) : [],
        });
      } catch (err) {
        if (err instanceof RunnerError) {
          console.error(`${c.red("✗")} ${err.message}`);
          process.exitCode = 1;
          return;
        }
        throw err;
      }
    }
    case "status": {
      const h = await client.health();
      const bots = cfg.token ? await client.bots() : [];
      console.log(`${c.bold("server")}  ${cfg.server}  ${h.ok ? c.green("ok") : c.red("down")}  engine=${h.engine} llm=${h.llm}`);
      for (const b of bots) console.log(`  ${b.emoji} ${b.name.padEnd(18)} ${b.status.padEnd(8)} ${b.unread ? c.orange(`${b.unread} unread`) : ""}${b.attention ? c.yellow(` ${b.attention} approval`) : ""}`);
      return;
    }
    case "bots": {
      if (sub === "create") {
        const name = rest.join(" ");
        if (!name) throw new ShipwithError(2, "Usage: shipwith bots create <name> [--role ...]");
        const b = await client.createBot({ name, role: typeof flags.role === "string" ? flags.role : "" });
        return console.log(`${c.green("✓")} created ${b.emoji} ${b.name} (@${b.handle})`);
      }
      const bots = await client.bots();
      for (const b of bots) {
        const st = b.status === "working" ? c.orange("working") : b.status === "waiting" ? c.yellow("waiting") : c.dim(b.status);
        console.log(`${b.emoji} ${c.bold(b.name.padEnd(18))} ${c.dim(`@${b.handle}`.padEnd(18))} ${st}${b.unread ? c.orange(` · ${b.unread} unread`) : ""}`);
      }
      return;
    }
    case "send": {
      const text = rest.join(" ") || (typeof flags.message === "string" ? flags.message : "");
      if (!sub || !text) throw new ShipwithError(2, "Usage: shipwith send <bot> <message…>");
      return sendAndWait(client, sub, text, !flags["no-wait"]);
    }
    case "logs": {
      const bot = await client.resolveBot(sub);
      const entries = await client.messages(bot.id, Number(flags.limit ?? 40));
      for (const e of entries) {
        const time = c.dim(new Date(e.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }));
        if (e.kind === "user") console.log(`${time} ${e.wake && e.wake.kind !== "user_message" ? c.dim(`[${e.wake.kind}] ${e.text.split("\n")[0]}`) : `${c.bold("you")} ${e.text}`}`);
        else if (e.kind === "assistant" && e.text.trim()) console.log(`${time} ${c.orange(c.bold(bot.name))} ${e.text}`);
        else if (e.kind === "tool_call") for (const call of e.toolCalls ?? []) console.log(`${time} ${messageToUser(call) !== null ? `${c.orange(c.bold(bot.name))} ${c.yellow("→ you")} ${messageToUser(call)}` : c.dim(`⚙ ${renderCall(call)}`)}`);
      }
      return;
    }
    case "approvals": {
      const list = await client.approvals();
      if (!list.length) return console.log("Nothing waiting for approval.");
      const bots = await client.bots();
      for (const a of list) {
        const b = bots.find((x) => x.id === a.botId);
        console.log(`${c.yellow("⚠")} ${c.bold(a.id)}  ${b?.emoji} ${b?.name}  ${a.tool}: ${a.tool === "shell" ? a.args.command : JSON.stringify(a.args).slice(0, 80)}`);
        console.log(c.dim(`   Auto Review: ${a.reason}`));
      }
      return;
    }
    case "approve":
    case "reject": {
      if (!sub) throw new ShipwithError(2, `Usage: shipwith ${cmd} <approval-id>`);
      const a = (await client.approvals()).find((x) => x.id === sub);
      if (!a) throw new ShipwithError(404, "No pending approval with that id.");
      const r = await client.decide(a.botId, a.id, cmd === "approve" ? "approve" : "reject");
      return console.log(`${r.status === "approved" ? c.green("✓") : "✗"} ${a.tool} ${r.status}`);
    }
    case "routines": {
      if (sub === "add") {
        const bot = await client.resolveBot(rest[0]);
        const r = await client.addRoutine(bot.id, { name: String(flags.name ?? "routine"), cron: String(flags.cron ?? ""), prompt: String(flags.prompt ?? ""), tz: typeof flags.tz === "string" ? flags.tz : undefined });
        return console.log(`${c.green("✓")} ${r.name}: ${describeCron(r.cron)} (${r.tz}) · next ${r.nextRunAt ? new Date(r.nextRunAt).toLocaleString() : "—"}`);
      }
      if (sub === "rm") {
        const bot = await client.resolveBot(rest[0]);
        await client.deleteRoutine(bot.id, rest[1]);
        return console.log(`${c.green("✓")} removed`);
      }
      const bot = await client.resolveBot(sub);
      const list = await client.routines(bot.id);
      if (!list.length) return console.log(`${bot.name} has no routines.`);
      for (const r of list) console.log(`${r.enabled ? c.green("●") : c.dim("○")} ${c.bold(r.name)} ${c.dim(r.id)}  ${describeCron(r.cron)} (${r.tz})${r.prompt ? `\n   ${c.dim(r.prompt.slice(0, 100))}` : ""}`);
      return;
    }
    default:
      console.log(HELP);
      process.exitCode = 1;
  }
}

main().then(
  () => {
    if (process.argv[2] !== undefined && process.argv[2] !== "chat") process.exit(process.exitCode ?? 0);
  },
  (err) => {
    console.error(c.red(`✗ ${err instanceof ShipwithError ? err.message : (err as Error).stack ?? err}`));
    process.exit(1);
  },
);
