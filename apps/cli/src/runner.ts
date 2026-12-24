// `shipwith runner`: runs coding agents on this machine, the way T3 Code does. It starts your own
// installed, signed-in `claude` and `codex` (your Claude plan or ChatGPT plan, or their API keys),
// in git worktrees under ~/.shipwith, and streams what they do to shipwith. Your agent credentials
// never leave this machine; shipwith only sends a short-lived token for the one repo a job works on.
//
// Security model: the runner registers once with your CLI sign-in and gets its own credential
// (runner.json), which can only open this runner's socket and upload builds for jobs sent to it.
// The socket connects with a single-use ticket, never a token in the URL. Agents get an
// environment built from an allowlist (no shipwith credentials), and one job runs at a time per
// worktree.
import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { hostname, homedir, platform } from "node:os";
import { join } from "node:path";
import { agentProbe, defaultDrivers, isEphemeral, probeLocalModelServers, probesDiffer, RUNNER_LIMITS, RUNNER_PROTOCOL, runChatJob, runCodingJob, splitLines, type AgentProbe, type ChatJob, type CodingJob, type ProcessHandle, type ProcessHost, type RunnerMessage, type ServerToRunner } from "@shipwith/core";
import { configDir, forgetRunnerCredential, loadRunnerCredential, saveRunnerCredential, type Config, type RunnerCredential } from "./client";
import { VERSION } from "./version";

const STDERR_KEEP = 8000;

/** The hub answers this itself (no Durable Object wakes up); no answer for LIVENESS_MS means the socket is dead. */
const PING = '{"type":"ping"}';
const PONG = '{"type":"pong"}';
const PING_MS = 15_000;
const LIVENESS_MS = 45_000;
/** Reconnects wait up to this long (jittered, so a server restart isn't met by every runner at once). */
const MAX_BACKOFF_MS = 10_000;
/** After the Mac wakes, a socket that doesn't answer in this long is replaced. */
const WAKE_ANSWER_MS = 5000;
/** A ticket or a connection that takes longer won't come: a sleep or a network change can leave either hanging. */
const CONNECT_MS = 15_000;
/** What waits for the next connection while there's none: every result, and up to this many events. */
const OUTBOX_EVENTS = 1000;
/** A sent result is sent again after a reconnect for this long, in case it went down a dying socket. */
const RESEND_RESULTS_MS = 3 * 60_000;
/** How often the agents are probed again (a sign-in, an update); shipwith can also ask any time. */
const WATCH_MS = 5 * 60_000;

/**
 * What agents and builds may see of this machine's environment: system basics, the agents' own
 * sign-in variables and common toolchains. Never shipwith's own credentials. Add more with
 * `--pass-env NAME`.
 */
const ENV_ALLOW = [
  /^(PATH|HOME|USER|LOGNAME|SHELL|LANG|LANGUAGE|TERM|COLORTERM|TMPDIR|TZ|EDITOR|SSH_AUTH_SOCK)$/,
  /^LC_/,
  /^XDG_(CONFIG|DATA|CACHE|STATE|RUNTIME)_(HOME|DIR)$/,
  /^(ANTHROPIC|CLAUDE|CLAUDE_CODE|OPENAI|CODEX)_/,
  /^(HTTPS?_PROXY|NO_PROXY|https?_proxy|no_proxy|NODE_EXTRA_CA_CERTS|SSL_CERT_FILE)$/,
  /^(NVM_DIR|VOLTA_HOME|PNPM_HOME|BUN_INSTALL|DENO_INSTALL|GOPATH|GOROOT|CARGO_HOME|RUSTUP_HOME|JAVA_HOME|ANDROID_HOME|PYENV_ROOT|VIRTUAL_ENV|CONDA_PREFIX)$/,
];

export function agentEnv(env: NodeJS.ProcessEnv, extra: string[] = []): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined || /^(SHIPWITH|DRAKE)_/.test(k)) continue;
    if (extra.includes(k) || ENV_ALLOW.some((re) => re.test(k))) out[k] = v;
  }
  return out;
}

/** ProcessHost on this machine (child_process). */
export function nodeHost(baseEnv: NodeJS.ProcessEnv = process.env): ProcessHost {
  return {
    kind: "node",
    async spawn(command, args, opts = {}): Promise<ProcessHandle> {
      const child = spawn(command, args, { cwd: opts.cwd, env: { ...baseEnv, ...opts.env }, stdio: ["pipe", "pipe", "pipe"] });
      let stderr = "";
      child.stderr.setEncoding("utf8").on("data", (d: string) => (stderr = (stderr + d).slice(-STDERR_KEEP)));
      child.stdout.setEncoding("utf8");
      const exited = new Promise<number>((resolve) => {
        child.on("error", (err) => {
          stderr += `\n${err.message}`;
          resolve(127);
        });
        child.on("close", (code) => resolve(code ?? 1));
      });
      return {
        lines: splitLines(child.stdout as AsyncIterable<string>),
        write: (line) => new Promise((resolve, reject) => child.stdin.write(`${line}\n`, (err) => (err ? reject(err) : resolve()))),
        closeStdin: async () => void child.stdin.end(),
        kill: async () => void child.kill("SIGTERM"),
        exited,
        stderr: () => stderr,
      };
    },
    exec(command, opts = {}) {
      return new Promise((resolve) => {
        // Not a login shell: the runner uses the PATH it was started with (a profile could reorder it).
        const child = spawn("bash", ["-c", command], { cwd: opts.cwd, env: { ...baseEnv, ...opts.env } });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (d) => (stdout += d));
        child.stderr.on("data", (d) => (stderr += d));
        const timer = opts.timeoutMs ? setTimeout(() => child.kill("SIGKILL"), opts.timeoutMs) : null;
        child.on("error", (err) => resolve({ stdout, stderr: `${stderr}${err.message}`, exitCode: 127 }));
        child.on("close", (code) => {
          if (timer) clearTimeout(timer);
          resolve({ stdout, stderr, exitCode: code ?? 1 });
        });
      });
    },
    readFileBase64: async (path) => (await readFile(path)).toString("base64"),
  };
}

export interface RunnerOptions {
  cfg: Config;
  name?: string;
  root?: string;
  /** Jobs run at once on this machine (1 by default, at most 4); the rest wait their turn here. */
  concurrency?: number;
  /** Extra environment variables agents may see (`--pass-env`). */
  passEnv?: string[];
  log?: (line: string) => void;
  /** A credential handed in (the Mac app's, from fd 3): used instead of runner.json and never re-registered. */
  credential?: RunnerCredential;
  /** Called when the socket connects or drops and when the number of held jobs changes. */
  onStatus?: (s: { online: boolean; active: number }) => void;
  /** Hands over a function to call when this machine wakes from sleep: it checks the connection at once, or stops waiting to reconnect. */
  onWake?: (check: () => void) => void;
}

class RunnerError extends Error {
  constructor(
    message: string,
    readonly reason?: "revoked" | "outdated",
  ) {
    super(message);
  }
}

async function post<T>(server: string, path: string, auth: string, body?: unknown, signal?: AbortSignal): Promise<{ status: number; json: T | null }> {
  const res = await fetch(`${server}${path}`, { method: "POST", headers: { authorization: `Bearer ${auth}`, "content-type": "application/json" }, body: JSON.stringify(body ?? {}), signal });
  return { status: res.status, json: (await res.json().catch(() => null)) as T | null };
}

/** This machine's runner credential: the saved one, or a new one registered with your CLI sign-in. */
async function credential(cfg: Config, name: string): Promise<RunnerCredential> {
  const saved = loadRunnerCredential(cfg.server);
  if (saved) return saved;
  if (!cfg.token) throw new RunnerError("Not signed in. Run: npx shipwith@latest login");
  const r = await post<{ runnerId: string; secret: string }>(cfg.server, "/api/runners", cfg.token, { name, platform: platform() });
  if (r.status === 401) throw new RunnerError("Your sign-in expired. Run: npx shipwith@latest login");
  if (!r.json?.secret) throw new RunnerError(`Couldn't register this runner (${r.status})`);
  const cred = { server: cfg.server, runnerId: r.json.runnerId, secret: r.json.secret };
  saveRunnerCredential(cred);
  return cred;
}

/** One job at a time per worktree, across processes too: a lock file holding the owner's pid. */
function lockWorktree(root: string, taskId: string): (() => void) | null {
  mkdirSync(join(root, "locks"), { recursive: true });
  const path = join(root, "locks", `${taskId.replace(/[^\w-]/g, "")}.lock`);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(path, "wx");
      writeSync(fd, String(process.pid));
      closeSync(fd);
      return () => rmSync(path, { force: true });
    } catch {
      // Held: by a live process, wait; by a dead one (crash), take it over.
      const pid = Number(readFileSync(path, "utf8").trim());
      let alive = false;
      try {
        alive = !!pid && process.kill(pid, 0);
      } catch {
        alive = false;
      }
      if (alive) return null;
      rmSync(path, { force: true });
    }
  }
  return null;
}

/** Connects to shipwith and runs the jobs it sends until the process is stopped. */
export async function runRunner(opts: RunnerOptions): Promise<never> {
  const { cfg } = opts;
  const log = opts.log ?? ((l) => console.log(l));
  const name = opts.name ?? hostname();
  const root = opts.root ?? process.env.SHIPWITH_RUNNER_ROOT ?? join(homedir(), ".shipwith");
  const concurrency = Math.max(1, Math.min(4, opts.concurrency ?? 1));
  const host = nodeHost(agentEnv(process.env, opts.passEnv));
  const drivers = defaultDrivers();
  // Claude's file tools may not open shipwith's own folder (sign-in and runner credential).
  const denyPaths = [configDir];
  /** Jobs this machine holds: running, or waiting for a free slot. */
  const held = new Map<string, { job: CodingJob; ctrl: AbortController; running: boolean }>();
  /** Chat turns: a lane of their own (a chat reply never waits behind a build), one per bot. */
  const chats = new Map<string, { job: ChatJob; ctrl: AbortController }>();
  const activeIds = () => [...held.keys(), ...chats.keys()];
  let cred = opts.credential ?? (await credential(cfg, name));
  let online = false;
  const status = (on = online) => opts.onStatus?.({ online: (online = on), active: activeIds().length });
  let backoff = 1000;
  /** What waking up means right now: check the open socket, or reconnect without waiting. */
  let onWake: (() => void) | null = null;
  opts.onWake?.(() => onWake?.());

  /** The open socket, once its hello has gone (the server drops anything before it). */
  let deliver: ((m: RunnerMessage) => void) | null = null;
  /** Messages waiting for the next hello: results always, events up to a cap; drafts and deltas don't wait. */
  const outbox: RunnerMessage[] = [];
  /**
   * Results sent lately, by job id, which may have gone down a dying socket: every hello lists
   * their jobs as held (so the server keeps them for the result) and sends them again. The server
   * ignores a result for a job that's already done.
   */
  const recentResults = new Map<string, { m: RunnerMessage; at: number }>();
  const recent = () => {
    for (const [id, r] of recentResults) if (Date.now() - r.at > RESEND_RESULTS_MS) recentResults.delete(id);
    return recentResults;
  };
  const sendNow = (m: RunnerMessage) => {
    if (m.type === "result") recent().set(m.jobId, { m, at: Date.now() });
    if (deliver) return deliver(m);
    if (m.type === "result") return; // the next hello sends it
    if (m.type === "event" && isEphemeral(m.event)) return;
    outbox.push(m);
    if (outbox.length > OUTBOX_EVENTS) outbox.shift();
  };

  // Probes have no side effects: version and status commands, GETs to local model servers.
  const probe = async (): Promise<AgentProbe[]> => [...(await Promise.all(drivers.forHost("node").map(async (d) => agentProbe(d.id, await d.probe(host))))), ...(await probeLocalModelServers())];
  /** What shipwith was last told; null until the first probe. */
  let reported: AgentProbe[] | null = null;
  /** Started now, so the first probes run while the ticket and the socket are on their way. */
  const firstProbe = probe();
  /** The first hello waits for the probes (shipwith routes by them); a reconnect sends the last ones and checks after. */
  const hello = async (): Promise<Extract<RunnerMessage, { type: "hello" }>> => {
    reported ??= await firstProbe;
    return { type: "hello", protocol: RUNNER_PROTOCOL, name, platform: platform(), version: VERSION, drivers: [], agents: reported.map((a) => ({ ...a, supported: true })), active: [...new Set([...activeIds(), ...[...recent().keys()].reverse()])].slice(0, RUNNER_LIMITS.active) };
  };
  /** Sends `status` when the agents changed (or always, when the server asked). */
  const sendStatus = async (send: (m: RunnerMessage) => void, force: boolean) => {
    const now = await probe();
    if (!force && reported && !probesDiffer(now, reported)) return;
    reported = now;
    send({ type: "status", agents: now.map((a) => ({ ...a, supported: true })) });
  };

  for (;;) {
    // A ticket per connection: the secret stays in a header, the URL carries a single-use ticket.
    const t = await post<{ ticket: string }>(cfg.server, "/api/runner/ticket", cred.secret, undefined, AbortSignal.timeout(CONNECT_MS)).catch(() => null);
    if (t?.status === 401) {
      if (opts.credential) throw new RunnerError("This runner was removed from shipwith.", "revoked");
      forgetRunnerCredential();
      log("This runner was removed or its credential revoked. Registering it again…");
      cred = await credential(cfg, name);
      continue;
    }
    if (t?.json?.ticket) {
      const closed = await new Promise<{ code: number; reason: string }>((resolve) => {
        const ws = new WebSocket(`${cfg.server.replace(/^http/, "ws")}/api/runner?ticket=${encodeURIComponent(t.json!.ticket)}`);
        const send = (m: RunnerMessage) => {
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m));
        };
        let beat: ReturnType<typeof setInterval> | null = null;
        let watch: ReturnType<typeof setInterval> | null = null;
        let live: ReturnType<typeof setInterval> | null = null;
        let heard = Date.now();
        let asked: ReturnType<typeof setTimeout> | null = null;
        const giveUp = (reason: string) => {
          ws.close();
          finish({ code: 1006, reason });
        };
        const connecting = setTimeout(() => giveUp("connecting took too long"), CONNECT_MS);
        onWake = () => {
          if (asked || ws.readyState !== WebSocket.OPEN) return;
          const before = heard;
          ws.send(PING);
          asked = setTimeout(() => {
            asked = null;
            if (heard === before) giveUp("no answer after waking up");
          }, WAKE_ANSWER_MS);
        };
        let ended = false;
        // Once per socket: a dead one's late close event must not touch the next connection.
        const finish = (r: { code: number; reason: string }) => {
          if (ended) return;
          ended = true;
          deliver = null;
          onWake = null;
          for (const t of [connecting, asked]) if (t) clearTimeout(t);
          for (const t of [beat, watch, live]) if (t) clearInterval(t);
          resolve(r);
        };
        ws.addEventListener("open", async () => {
          clearTimeout(connecting);
          backoff = 1000;
          heard = Date.now();
          // After a sleep or a network change the socket can stay "open" with nothing behind it: ping, and give up on silence.
          live = setInterval(() => {
            if (Date.now() - heard < LIVENESS_MS) {
              if (ws.readyState === WebSocket.OPEN) ws.send(PING);
              return;
            }
            log(`No answer from shipwith for ${LIVENESS_MS / 1000}s.`);
            giveUp("no answer");
          }, PING_MS);
          const cached = reported !== null;
          const h = await hello();
          if (ended || ws.readyState !== WebSocket.OPEN) return;
          send(h);
          // Only now: the server ignores a runner's events and results until its hello.
          deliver = send;
          for (const m of [...outbox.splice(0), ...[...recent().values()].map((r) => r.m)]) send(m);
          status(true);
          if (cached) void sendStatus(send, false).catch(() => {});
          log(`Connected to ${cfg.server} as runner "${name}" (${concurrency === 1 ? "one job at a time" : `${concurrency} jobs at a time`}).`);
          for (const a of h.agents) {
            if (!a.installed && a.id.includes(":")) continue; // local model servers that aren't running
            const label = drivers.has(a.id) ? drivers.get(a.id).label : a.id.split(":").pop();
            const who = a.account?.email ?? a.account?.plan;
            log(`  ${label}: ${a.installed ? `${a.version ?? "installed"}${a.auth === "authenticated" ? (a.id.includes(":") ? `, ${a.models?.length ?? 0} models` : `, signed in${who ? ` (${who})` : ""}`) : a.auth === "unauthenticated" ? ", not signed in" : ""}` : "not installed"}`);
          }
          log("Waiting for work. Leave this running; Ctrl+C to stop.");
          // Heartbeats keep the leases on held jobs; without them shipwith hands the work to another runner.
          // With none held there's nothing to keep, and a beat would only wake the server.
          beat = setInterval(() => {
            if (activeIds().length) send({ type: "heartbeat", active: activeIds() });
          }, 20_000);
          // A sign-in or update on this machine shows up without a reconnect.
          watch = setInterval(() => void sendStatus(send, false).catch(() => {}), WATCH_MS);
        });
        ws.addEventListener("message", async (ev) => {
          if (ended) return;
          heard = Date.now();
          if (ev.data === PONG) return;
          let m: ServerToRunner;
          try {
            m = JSON.parse(String(ev.data));
          } catch {
            return;
          }
          // Final word from the server: stop here rather than wait for the socket to finish closing.
          if (m.type === "revoked" || m.type === "update") {
            ws.close();
            finish({ code: m.type === "revoked" ? 4401 : 4426, reason: m.message });
            return;
          }
          if (m.type === "probe") await sendStatus(send, true);
          if (m.type === "cancel") {
            chats.get(m.jobId)?.ctrl.abort();
            const h = held.get(m.jobId);
            h?.ctrl.abort();
            if (h && !h.running) held.delete(m.jobId);
          }
          if (m.type === "chat" && !chats.has(m.job.jobId)) {
            // A bot answers one message at a time; a newer turn for the same bot replaces an older one.
            for (const [id, c] of chats) {
              if (c.job.botId !== m.job.botId) continue;
              c.ctrl.abort();
              chats.delete(id);
            }
            const c = { job: m.job, ctrl: new AbortController() };
            chats.set(m.job.jobId, c);
            void runChat(c.job, c.ctrl);
          }
          if (m.type === "job" && !held.has(m.job.jobId)) {
            held.set(m.job.jobId, { job: m.job, ctrl: new AbortController(), running: false });
            pump();
          }
        });
        ws.addEventListener("close", (e) => finish({ code: e.code, reason: e.reason }));
        ws.addEventListener("error", () => {
          // close follows
        });
      });
      deliver = null;
      status(false);
      if (closed.code === 4426) throw new RunnerError(closed.reason || "This shipwith CLI is out of date. Run: npx shipwith@latest runner", "outdated");
      if (closed.code === 4401) {
        if (!opts.credential) forgetRunnerCredential();
        throw new RunnerError("This runner was removed from shipwith. Run `npx shipwith@latest runner` again to add it back.", "revoked");
      }
    }
    const wait = backoff / 2 + (Math.random() * backoff) / 2;
    log(`Disconnected. Reconnecting in ${Math.max(1, Math.round(wait / 1000))}s…`);
    const woke = await new Promise<boolean>((r) => {
      const timer = setTimeout(() => r(false), wait);
      onWake = () => {
        clearTimeout(timer);
        r(true);
      };
    });
    onWake = null;
    backoff = woke ? 1000 : Math.min(backoff * 2, MAX_BACKOFF_MS);
  }

  /** Starts waiting jobs while there are free slots and their worktree isn't busy. */
  function pump() {
    const running = [...held.values()].filter((h) => h.running).length;
    let free = concurrency - running;
    for (const h of held.values()) {
      if (free <= 0) break;
      if (h.running || [...held.values()].some((o) => o.running && o.job.taskId === h.job.taskId)) continue;
      const unlock = lockWorktree(root, h.job.taskId);
      if (!unlock) continue;
      h.running = true;
      free--;
      void runJob(h.job, h.ctrl, unlock);
    }
    status();
  }

  async function runChat(job: ChatJob, ctrl: AbortController) {
    log(`→ chat for a bot (${drivers.get(job.driver).label})`);
    status();
    try {
      const result = await runChatJob(job, { host, root, drivers, denyPaths, signal: ctrl.signal, emit: (event) => sendNow({ type: "event", jobId: job.jobId, event }) });
      log(result.ok ? "✓ chat reply sent" : `✗ chat failed: ${result.error?.split("\n")[0]}`);
      sendNow({ type: "result", jobId: job.jobId, result });
    } finally {
      chats.delete(job.jobId);
      status();
    }
  }

  async function runJob(job: CodingJob, ctrl: AbortController, unlock: () => void) {
    log(`→ ${job.op} for ${job.repo.fullName} (${job.branch})`);
    try {
      const result = await runCodingJob(job, { host, root, drivers, denyPaths, signal: ctrl.signal, emit: (event) => sendNow({ type: "event", jobId: job.jobId, event }) });
      if (result.artifact) {
        // Builds can be megabytes; WebSocket messages can't. Upload it (runner credential) and send the key.
        try {
          const res = await fetch(`${cfg.server}/api/runner/artifacts/${job.jobId}`, { method: "POST", headers: { authorization: `Bearer ${cred.secret}`, "content-type": "application/json" }, body: JSON.stringify(result.artifact) });
          if (!res.ok) throw new Error(`upload failed (${res.status})`);
          result.artifactKey = ((await res.json()) as { key: string }).key;
        } catch (err) {
          result.ok = false;
          result.error = `Couldn't upload the build: ${(err as Error).message}`;
        }
        delete result.artifact;
      }
      log(result.ok ? `✓ ${job.op} done` : `✗ ${job.op} failed: ${result.error?.split("\n")[0]}`);
      sendNow({ type: "result", jobId: job.jobId, result });
    } finally {
      unlock();
      held.delete(job.jobId);
      pump();
    }
  }
}

export { RunnerError };
