// The always-on computer: one per account, shared by every bot on the account
// (bots are workflow boundaries, not security boundaries).
//
// Production: a Cloudflare Container attached to this Durable Object. It sleeps after
// COMPUTER_SLEEP_AFTER_MINUTES of inactivity (snapshot → destroy) and wakes on the next
// tool call (start from snapshot), so an idle computer costs ~nothing.
//
// It's asleep, waking, awake or stopping. `wake` is the only way in and `sleep` the only way out:
// everything that runs on it holds it for as long as it runs (`hold`), it never stops while held,
// and work that arrives while it's stopping waits for that to finish, then wakes it again.
//
// /workspace is also backed up to R2 (a tar.gz streamed as a multipart upload), because the
// container's disk is ephemeral: Cloudflare can restart it at any time without telling this
// DO, and a snapshot only exists when it went to sleep cleanly (it can be days old). Backups
// run when the computer sleeps and, while it's awake, a couple of minutes after the last
// command (at least every 10 minutes during long busy stretches). Each one stamps a generation
// number into /workspace (core/src/workspace.ts); on every start, a disk whose number is
// missing or behind the last backup is restored from R2. Restores, unexpected restarts and
// failing backups become notices the agents see on their next computer call.
//
// Local dev / no container configured: a "virtual" computer whose filesystem lives in
// this DO's SQLite and whose shell supports a safe built-in command set.
import { DurableObject } from "cloudflare:workers";
import {
  BACKUP_EXCLUDES,
  claudeCodeDriver,
  defaultDrivers,
  parseGeneration,
  restoreReason,
  runCodingJob,
  shq,
  splitLines,
  WORKSPACE_GENERATION_FILE,
  type CodingJob,
  type DriverStatus,
  type ExecResult,
  type ProcessHandle,
  type ProcessHost,
} from "@shipwith/core";
import type { Env } from "../env";
import { deferAlarm } from "../pause";
import { KEY_HEADER, LISTENERS_COMMAND, parseListeners, PORT_HEADER, proxyToPort, type Listener, type PortHost } from "../preview/proxy";
import { isPreviewHost } from "../preview/router";
import { errorPage } from "../preview/pages";
import { newPreviewKey } from "../preview/ticket";
import { Terminals, type TerminalProcess } from "./terminal";

const dec = new TextDecoder();
const enc = new TextEncoder();
/** Coding-agent checkouts and the agents' own logins live here: outside /workspace, so the R2
 * workspace backup never copies a user's Claude credentials (or a large repo). */
const AGENT_HOME = "/root";
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|\r/g;
const MAX_OUT = 64_000;
/** Compressed size cap for the R2 backup: a runaway, not a normal workspace (standard-1 has an 8 GB disk). */
const MAX_BACKUP_BYTES = 6 * 1024 ** 3;
/** Backups stream to R2 in parts this big, so the DO holds one part at a time. */
const BACKUP_PART_BYTES = 16 * 1024 * 1024;
/** Notices kept for agents that haven't made a computer call since. */
const MAX_NOTICES = 5;
/**
 * Bump when computer/Dockerfile changes. A snapshot restores the whole disk of the image it was
 * taken on, so after an image change it would hide the new image; a different revision makes the
 * next wake start clean on the new image and bring /workspace back from the R2 backup.
 */
const IMAGE_REV = "2026-10-30-iproute2";
/** The longest one process keeps the computer from sleeping: past this it has hung (a coding job's own deadline is the same). */
const MAX_HOLD_MS = 2 * 60 * 60_000;
/** An unfinished Claude sign-in is dropped after this, so the binary waiting for a code doesn't keep the computer awake. */
const LOGIN_MS = 15 * 60_000;
/** Back up this long after the last command... */
const BACKUP_DEBOUNCE_MS = 2 * 60_000;
/** ...but no later than this after the first unsaved change. */
const BACKUP_MAX_DELAY_MS = 10 * 60_000;

/**
 * Runs on every start, before any command. The disk outside /workspace is fresh each time, so
 * this can't live in the image without bumping IMAGE_REV. git needs an identity to commit, and
 * restored repos belong to uid 1001 while commands run as root ("dubious ownership").
 */
const SETUP = [
  "git config --system user.name 'shipwith agent'",
  "git config --system user.email agent@shipwith.si",
  "git config --system init.defaultBranch main",
  "git config --system --replace-all safe.directory '*'",
].join(" && ");

/** Extracts beside /workspace and swaps it in, so a failed restore leaves the old disk as it was. */
const RESTORE = [
  "set -e",
  "rm -rf /workspace.restoring /workspace.previous",
  "mkdir /workspace.restoring",
  "tar -xzf - -C /workspace.restoring",
  "if [ -d /workspace ]; then mv /workspace /workspace.previous; fi",
  "mv /workspace.restoring/workspace /workspace",
  "rm -rf /workspace.restoring /workspace.previous",
].join("\n");

/** Ports local dev probes for servers (wrangler dev's own 8787 left out). */
const DEV_PORTS = [3000, 3001, 4000, 4173, 4321, 5000, 5173, 5174, 5175, 8000, 8080, 8888];

interface Notice {
  id: number;
  at: number;
  text: string;
}

const when = (ms: number) => (ms ? `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC` : "an unknown time");

function clip(s: string): string {
  return s.length > MAX_OUT ? `${s.slice(0, MAX_OUT)}\n…[truncated ${s.length - MAX_OUT} chars]` : s;
}

function shQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

function normalize(path: string, cwd = "/workspace"): string {
  const abs = path.startsWith("/") ? path : `${cwd.replace(/\/$/, "")}/${path}`;
  const parts: string[] = [];
  for (const p of abs.split("/")) {
    if (!p || p === ".") continue;
    if (p === "..") parts.pop();
    else parts.push(p);
  }
  return `/${parts.join("/")}`;
}

export class Computer extends DurableObject<Env> {
  private sql: SqlStorage;

  /** The owner's terminals (Computer page → Terminal); see terminal.ts. */
  private terminals: Terminals;
  private lastTerminalTouch = 0;
  private lastPreviewTouch = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.terminals = new Terminals(
      (size, onOutput, onExit) => (this.container ? this.containerTerminal(size, onOutput, onExit) : Promise.resolve(this.virtualTerminal(onOutput))),
      () => {
        // Typing keeps the computer awake; recording it once every half minute is enough.
        if (Date.now() - this.lastTerminalTouch < 30_000) return;
        this.lastTerminalTouch = Date.now();
        this.touch(true);
      },
      () => this.sleepAfterMs,
    );
    this.sql.exec(`CREATE TABLE IF NOT EXISTS vfs (path TEXT PRIMARY KEY, content TEXT NOT NULL, is_dir INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)`);
  }

  private get container(): Container | undefined {
    return this.ctx.container;
  }

  get mode(): "container" | "virtual" {
    return this.container ? "container" : "virtual";
  }

  private kvGet(k: string): string | null {
    const r = this.sql.exec<{ v: string }>(`SELECT v FROM kv WHERE k = ?`, k).toArray();
    return r[0]?.v ?? null;
  }
  private kvSet(k: string, v: string | null): void {
    if (v == null) this.sql.exec(`DELETE FROM kv WHERE k = ?`, k);
    else this.sql.exec(`INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`, k, v);
  }

  // ------------------------------------------------------------- lifecycle

  private get sleepAfterMs(): number {
    return (Number(this.env.COMPUTER_SLEEP_AFTER_MINUTES) || 15) * 60_000;
  }

  private num(k: string): number {
    return Number(this.kvGet(k) ?? 0);
  }

  private waking: Promise<void> | null = null;
  private stopping: Promise<void> | null = null;
  /** What's running on it now. Only in memory: if this object is evicted, so is what it was waiting for. */
  private held = 0;

  /** Keeps the computer awake until released. Taken before waking it, so it can't stop in between. */
  private hold(changed: boolean): () => void {
    this.held++;
    let open = true;
    const release = () => {
      if (!open) return;
      open = false;
      clearTimeout(timer);
      this.held--;
      this.touch(changed);
    };
    const timer = setTimeout(release, MAX_HOLD_MS);
    return release;
  }

  /** Wakes the computer and runs `fn` on it, holding it meanwhile. `changed`: it may have modified files. */
  private async use<T>(changed: boolean, fn: (c: Container) => Promise<T>): Promise<T> {
    const release = this.hold(changed);
    try {
      await this.wake();
      return await fn(this.container!);
    } finally {
      release();
    }
  }

  /** Start the container if needed. Concurrent callers share one wake, so nobody runs before the restore finishes. */
  private wake(): Promise<void> {
    this.waking ??= (async () => {
      await this.stopping;
      await this.startContainer();
    })().finally(() => {
      this.waking = null;
    });
    return this.waking;
  }

  private async startContainer(): Promise<void> {
    const c = this.container;
    if (!c || c.running) return;
    if (this.kvGet("image_rev") !== IMAGE_REV) this.kvSet("snapshot", null);
    const snap = this.kvGet("snapshot");
    let fromSnapshot = false;
    try {
      if (snap) {
        c.start({ enableInternet: true, containerSnapshot: { id: snap } });
        fromSnapshot = true;
      } else c.start({ enableInternet: true });
    } catch {
      // Snapshot unusable (expired / image changed): start clean.
      this.kvSet("snapshot", null);
      c.start({ enableInternet: true });
    }
    // Backstop: let the platform stop it if our alarm never fires.
    await c.setInactivityTimeout(this.sleepAfterMs + 5 * 60_000).catch(() => {});
    const now = Date.now();
    // It was awake and we never put it to sleep: Cloudflare stopped it (a host restart, out of memory, the backstop).
    const wokeAt = this.num("woke_at");
    const unexpected = wokeAt > 0 && this.num("slept_at") < wokeAt;
    if (unexpected) console.warn(`computer ${this.ctx.id.toString()} stopped unexpectedly (awake since ${new Date(wokeAt).toISOString()})`);
    this.kvSet("woke_at", String(now));
    this.kvSet("image_rev", IMAGE_REV);
    await this.shell(SETUP).catch((err) => console.error("computer setup failed", err));
    try {
      const reason = await this.restoreIfBehind(fromSnapshot);
      if (reason) {
        console.warn(`computer ${this.ctx.id.toString()}: /workspace restored from R2 (${reason})`);
        this.addNotice(
          `The computer restarted at ${when(now)} and /workspace was restored from the backup taken at ${when(this.num("backup_at"))}. Changes made after that backup are gone, and so is anything outside /workspace. Dependency and build folders (${BACKUP_EXCLUDES.join(", ")}) aren't backed up, so reinstall them where you need them. Check what your task depends on (ls, git status) before you continue, and tell the user plainly if their work was affected.`,
        );
      } else if (unexpected) {
        this.addNotice(`The computer restarted unexpectedly at ${when(now)}. /workspace is intact, but running processes (dev servers, watchers) stopped and anything outside /workspace was reset.`);
      }
    } catch (err) {
      console.error("workspace restore failed", err);
      this.addNotice(`The computer restarted at ${when(now)} and /workspace couldn't be restored from its backup (${(err as Error).message}). Files may be missing or out of date: check before you continue, and tell the user.`);
    }
  }

  /** A short command straight on the container, for wake-time work (`run` would wait for the wake it's part of). */
  private async shell(command: string, stdin?: ReadableStream<Uint8Array>): Promise<string> {
    const proc = await this.container!.exec(["bash", "-c", command], { stdin, stdout: "pipe", stderr: "pipe" });
    const out = await proc.output();
    if (out.exitCode !== 0) throw new Error(dec.decode(out.stderr).trim().split("\n").at(-1) || `exited with ${out.exitCode}`);
    return dec.decode(out.stdout);
  }

  /**
   * Brings /workspace back from R2 when the disk is behind the last backup: a fresh disk, a stale
   * snapshot, or a restart we weren't told about. Returns why it restored, or null.
   */
  private async restoreIfBehind(fromSnapshot: boolean): Promise<string | null> {
    const backedUp = this.num("backup_gen");
    let reason: string | null;
    if (backedUp > 0) {
      const disk = parseGeneration(await this.shell(`cat ${shq(WORKSPACE_GENERATION_FILE)} 2>/dev/null || true`));
      reason = restoreReason(disk, backedUp);
    } else {
      // Only backups from before generations: no snapshot, or the backup is newer than it.
      reason = !fromSnapshot || this.num("backup_at") > this.num("snapshot_at") ? "legacy backup" : null;
    }
    return reason && (await this.restore()) ? reason : null;
  }

  // ------------------------------------------------------------- notices for the agents

  private notices(): Notice[] {
    return JSON.parse(this.kvGet("notices") ?? "[]") as Notice[];
  }

  /** Something every agent should hear on its next computer call: a restore, a restart, failing backups. */
  private addNotice(text: string): void {
    const id = this.num("notice_seq") + 1;
    this.kvSet("notice_seq", String(id));
    this.kvSet("notices", JSON.stringify([...this.notices(), { id, at: Date.now(), text }].slice(-MAX_NOTICES)));
  }

  /** The notices from the last day that `agentId` hasn't seen yet, each shown once per agent. */
  async noticesFor(agentId: string): Promise<string | null> {
    const seen = this.num(`notice_seen:${agentId}`);
    const fresh = this.notices().filter((n) => n.id > seen && Date.now() - n.at < 86_400_000);
    if (!fresh.length) return null;
    this.kvSet(`notice_seen:${agentId}`, String(fresh.at(-1)!.id));
    return fresh.map((n) => n.text).join("\n");
  }

  /** Records activity (`changed`: the command may have modified files) and schedules the next alarm. */
  private touch(changed: boolean): void {
    const now = Date.now();
    this.kvSet("last_active", String(now));
    if (changed && !this.kvGet("dirty_since")) this.kvSet("dirty_since", String(now));
    this.scheduleAlarm();
  }

  /** One alarm drives both jobs: the debounced backup and going to sleep. */
  private scheduleAlarm(): void {
    const last = this.num("last_active");
    let at = last + this.sleepAfterMs;
    const dirtySince = this.num("dirty_since");
    if (dirtySince) at = Math.min(at, last + BACKUP_DEBOUNCE_MS, dirtySince + BACKUP_MAX_DELAY_MS);
    this.ctx.storage.setAlarm(Math.max(at, Date.now() + 1000));
  }

  async alarm(): Promise<void> {
    if (await deferAlarm(this.env, this.ctx.storage)) return;
    const c = this.container;
    if (!c || !c.running) return;
    const now = Date.now();
    const last = this.num("last_active");
    if (this.held) this.kvSet("last_active", String(now)); // still working
    else if (now - last >= this.sleepAfterMs - 1000) {
      await this.sleep();
      return;
    }
    const dirtySince = this.num("dirty_since");
    if (dirtySince && (now - last >= BACKUP_DEBOUNCE_MS - 1000 || now - dirtySince >= BACKUP_MAX_DELAY_MS - 1000)) {
      await this.backup().catch((err) => console.error("workspace backup failed", err));
    }
    this.scheduleAlarm();
  }

  /**
   * Back up /workspace, snapshot the machine and stop it. The next tool call wakes it. Stays awake
   * (`busy`) if something is running on it, or used it while it was being saved.
   */
  async sleep(): Promise<{ snapshot: string | null; busy?: boolean }> {
    const c = this.container;
    if (!c || !c.running || this.stopping) return { snapshot: this.kvGet("snapshot") };
    const lastActive = this.kvGet("last_active");
    const busy = () => this.held > 0 || this.kvGet("last_active") !== lastActive;
    const stayAwake = () => {
      this.scheduleAlarm();
      return { snapshot: null, busy: true };
    };
    if (busy()) return stayAwake();
    if (this.kvGet("dirty_since")) await this.backup().catch((err) => console.error("workspace backup failed", err));
    if (busy()) return stayAwake();
    let id: string | null = null;
    try {
      const snap = await c.snapshotContainer({ name: `shipwith-${Date.now()}` });
      id = snap.id;
      this.kvSet("snapshot", id);
      this.kvSet("snapshot_at", String(Date.now()));
    } catch (err) {
      if (this.kvGet("dirty_since")) {
        // Neither the backup nor a snapshot holds the latest changes: stay awake and try again.
        console.error("computer can't sleep safely: backup and snapshot both failed", err);
        this.kvSet("last_active", String(Date.now()));
        this.scheduleAlarm();
        return { snapshot: null };
      }
      // R2 has /workspace, and the generation check restores it over an older snapshot.
    }
    // The last check and the stop have no await between them: from here on, new work waits for `stopping`.
    if (busy()) return stayAwake();
    this.terminals.closeAll("The computer went to sleep.");
    this.stopping = (async () => {
      await c.destroy().catch(() => {});
      this.kvSet("slept_at", String(Date.now()));
    })().finally(() => {
      this.stopping = null;
    });
    await this.stopping;
    return { snapshot: id };
  }

  // ------------------------------------------------------------- R2 backup of /workspace

  /** Where backups live: one object per backup, newest three kept (a bad backup never replaces the last good one). */
  private get backupPrefix(): string {
    return `computers/${this.ctx.id.toString()}/`;
  }
  /** The single object older versions wrote; still restored when it's all there is. */
  private get legacyBackupKey(): string {
    return `${this.backupPrefix}workspace.tar.gz`;
  }

  /**
   * tar.gz /workspace inside the container into R2. Never throws: a failure is logged, kept for
   * the status, and (the first time in a row) told to the agents, because their work isn't safe.
   */
  async backup(): Promise<{ bytes: number } | null> {
    const c = this.container;
    if (!c?.running) return null;
    const startedAt = Date.now();
    // Every attempt gets its own number, so a disk stamped by a failed attempt never matches a later good backup.
    const gen = this.num("backup_seq") + 1;
    this.kvSet("backup_seq", String(gen));
    const key = `${this.backupPrefix}workspace-${String(startedAt).padStart(15, "0")}.tar.gz`;
    let bytes: number;
    try {
      bytes = await this.uploadWorkspace(gen, key, startedAt);
    } catch (err) {
      const message = (err as Error).message;
      console.error("workspace backup failed", err);
      if (!this.kvGet("backup_error")) {
        this.addNotice(`Backing up /workspace failed (${message}), so work on the computer isn't safe from a restart until a backup succeeds. Commit what matters in git, and tell the user if important work is at risk.`);
      }
      this.kvSet("backup_error", JSON.stringify({ at: startedAt, message }));
      return null;
    }
    this.kvSet("backup_error", null);
    this.kvSet("backup_key", key);
    this.kvSet("backup_at", String(startedAt));
    this.kvSet("backup_gen", String(gen));
    // Keep the newest three generations.
    const list = await this.env.FILES.list({ prefix: `${this.backupPrefix}workspace-` });
    const old = list.objects.map((o) => o.key).sort().slice(0, -3);
    if (old.length) await this.env.FILES.delete(old).catch((err) => console.error("pruning old backups failed", err));
    // Changes made while tar was running stay dirty and get the next backup.
    if (this.num("last_active") <= startedAt) this.kvSet("dirty_since", null);
    return { bytes };
  }

  /** Stamps generation `gen` into /workspace, then streams the archive into a multipart upload, one part in memory at a time. */
  private async uploadWorkspace(gen: number, key: string, startedAt: number): Promise<number> {
    const marker = shq(WORKSPACE_GENERATION_FILE);
    const excludes = BACKUP_EXCLUDES.map((d) => `--exclude=${shq(d)}`).join(" ");
    const proc = await this.container!.exec(["bash", "-c", `mkdir -p "$(dirname ${marker})" && echo ${gen} > ${marker} && tar -czf - ${excludes} -C / workspace`], { stdout: "pipe", stderr: "pipe" });
    const stderr = new Response(proc.stderr).text();
    const upload = await this.env.FILES.createMultipartUpload(key, { httpMetadata: { contentType: "application/gzip" }, customMetadata: { at: String(startedAt), generation: String(gen) } });
    const parts: R2UploadedPart[] = [];
    let part = new Uint8Array(BACKUP_PART_BYTES);
    let fill = 0;
    let size = 0;
    const flush = async () => {
      parts.push(await upload.uploadPart(parts.length + 1, part.subarray(0, fill)));
      part = new Uint8Array(BACKUP_PART_BYTES);
      fill = 0;
    };
    const reader = proc.stdout!.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_BACKUP_BYTES) throw new Error(`/workspace is over ${MAX_BACKUP_BYTES / 1024 ** 3} GB compressed`);
        for (let off = 0; off < value.byteLength; ) {
          const n = Math.min(BACKUP_PART_BYTES - fill, value.byteLength - off);
          part.set(value.subarray(off, off + n), fill);
          fill += n;
          off += n;
          if (fill === BACKUP_PART_BYTES) await flush();
        }
      }
      // GNU tar exits 1 when a file changed while it was read; the archive is still usable.
      const code = await proc.exitCode;
      if (code > 1) throw new Error((await stderr).trim().split("\n").at(-1) || `tar exited with ${code}`);
      if (fill > 0 || parts.length === 0) await flush();
      await upload.complete(parts);
      return size;
    } catch (err) {
      await reader.cancel().catch(() => {});
      try {
        proc.kill();
      } catch {
        // already exited
      }
      await upload.abort().catch(() => {});
      throw err;
    }
  }

  /** Replace /workspace with the R2 backup, if there is one. */
  private async restore(): Promise<boolean> {
    const c = this.container;
    if (!c) return false;
    const latest = this.kvGet("backup_key");
    const obj = (latest ? await this.env.FILES.get(latest) : null) ?? (await this.env.FILES.get(this.legacyBackupKey));
    if (!obj) return false;
    await this.shell(RESTORE, obj.body);
    this.kvSet("restored_at", String(Date.now()));
    return true;
  }

  async status(): Promise<{ provider: string; state: "running" | "sleeping" | "unknown"; detail?: string }> {
    const c = this.container;
    if (!c) return { provider: "virtual", state: "running", detail: "Virtual computer (no container configured): files persist, shell supports built-ins only." };
    const backupAt = this.num("backup_at");
    const failed = JSON.parse(this.kvGet("backup_error") ?? "null") as { at: number; message: string } | null;
    const backup = [
      backupAt ? ` · /workspace backed up ${new Date(backupAt).toISOString()}` : "",
      failed ? ` · last backup FAILED ${new Date(failed.at).toISOString()}: ${failed.message}` : "",
      this.num("restored_at") ? ` · last restored from backup ${new Date(this.num("restored_at")).toISOString()}` : "",
    ].join("");
    return {
      provider: "cloudflare-container",
      state: c.running ? "running" : "sleeping",
      detail: (c.running ? `awake since ${new Date(Number(this.kvGet("woke_at") ?? Date.now())).toISOString()}` : "sleeping — wakes on the next tool call") + backup,
    };
  }

  // ------------------------------------------------------------- operations

  async exec(command: string, opts: { cwd?: string; timeoutMs?: number } = {}): Promise<ExecResult> {
    return this.run(command, opts, true);
  }

  /** `changes`: whether the command may modify files (and so needs a backup). */
  private async run(command: string, opts: { cwd?: string; timeoutMs?: number }, changes: boolean): Promise<ExecResult> {
    if (!this.container) return this.virtualExec(command, opts.cwd ?? "/workspace");
    return this.use(changes, async (c) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 120_000);
      try {
        const proc = await c.exec(["bash", "-lc", command], { cwd: opts.cwd ?? "/workspace", signal: ctrl.signal, stdout: "pipe", stderr: "pipe" });
        const out = await proc.output();
        return { stdout: clip(dec.decode(out.stdout)), stderr: clip(dec.decode(out.stderr)), exitCode: out.exitCode };
      } catch (err) {
        if (ctrl.signal.aborted) return { stdout: "", stderr: `Timed out after ${opts.timeoutMs ?? 120_000}ms`, exitCode: 124 };
        throw err;
      } finally {
        clearTimeout(timer);
      }
    });
  }

  async readFile(path: string): Promise<string> {
    const p = normalize(path);
    if (!this.container) {
      const row = this.sql.exec<{ content: string; is_dir: number }>(`SELECT content, is_dir FROM vfs WHERE path = ?`, p).toArray()[0];
      if (!row) throw new Error(`No such file: ${p}`);
      if (row.is_dir) throw new Error(`${p} is a directory`);
      return row.content;
    }
    const r = await this.run(`cat -- ${shQuote(p)}`, {}, false);
    if (r.exitCode !== 0) throw new Error(r.stderr.trim() || `cannot read ${p}`);
    return r.stdout;
  }

  /** A file's bytes, for previews (images, PDFs and the like that readFile's text would mangle). */
  async readRaw(path: string, maxBytes: number): Promise<Uint8Array> {
    const p = normalize(path);
    if (!this.container) {
      const bytes = enc.encode(await this.readFile(p));
      if (bytes.byteLength > maxBytes) throw new Error(`${p} is too large to preview`);
      return bytes;
    }
    const f = shQuote(p);
    const out = await this.use(false, async (c) => {
      const proc = await c.exec(["bash", "-c", `[ -f ${f} ] || exit 2; [ "$(stat -c %s -- ${f})" -le ${maxBytes} ] || exit 3; cat -- ${f}`], { stdout: "pipe", stderr: "pipe" });
      return proc.output();
    });
    if (out.exitCode === 2) throw new Error(`No such file: ${p}`);
    if (out.exitCode === 3) throw new Error(`${p} is too large to preview`);
    if (out.exitCode !== 0) throw new Error(dec.decode(out.stderr).trim() || `cannot read ${p}`);
    return new Uint8Array(out.stdout);
  }

  async writeFile(path: string, content: string): Promise<void> {
    const p = normalize(path);
    if (!this.container) {
      this.ensureDirs(p.slice(0, p.lastIndexOf("/")) || "/");
      this.sql.exec(
        `INSERT INTO vfs (path, content, is_dir, updated_at) VALUES (?, ?, 0, ?) ON CONFLICT(path) DO UPDATE SET content = excluded.content, is_dir = 0, updated_at = excluded.updated_at`,
        p,
        content,
        Date.now(),
      );
      return;
    }
    const dir = p.slice(0, p.lastIndexOf("/")) || "/";
    const out = await this.use(true, async (c) => {
      const proc = await c.exec(["bash", "-c", `mkdir -p ${shQuote(dir)} && cat > ${shQuote(p)}`], { stdin: new Blob([content]).stream(), stdout: "pipe", stderr: "pipe" });
      return proc.output();
    });
    if (out.exitCode !== 0) throw new Error(dec.decode(out.stderr).trim() || `cannot write ${p}`);
  }

  async listFiles(path: string): Promise<{ name: string; type: "file" | "dir"; size?: number }[]> {
    const p = normalize(path || "/workspace");
    if (!this.container) {
      const prefix = p === "/" ? "/" : `${p}/`;
      const rows = this.sql
        .exec<{ path: string; is_dir: number; size: number }>(`SELECT path, is_dir, length(content) AS size FROM vfs WHERE path LIKE ? ORDER BY path`, `${prefix}%`)
        .toArray();
      return rows
        .filter((r) => !r.path.slice(prefix.length).includes("/"))
        .map((r) => ({ name: r.path.slice(prefix.length), type: r.is_dir ? ("dir" as const) : ("file" as const), size: r.is_dir ? undefined : r.size }));
    }
    const r = await this.run(`find ${shQuote(p)} -mindepth 1 -maxdepth 1 -printf '%y\\t%s\\t%f\\n' | sort -k3`, {}, false);
    if (r.exitCode !== 0) throw new Error(r.stderr.trim() || `cannot list ${p}`);
    return r.stdout
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [t, size, name] = line.split("\t");
        return { name, type: t === "d" ? ("dir" as const) : ("file" as const), size: t === "d" ? undefined : Number(size) };
      });
  }

  // ------------------------------------------------------------- terminals

  /**
   * The Worker forwards terminal sockets here once it has checked the ticket (api.ts), and preview
   * requests once the preview router has checked the cookie (preview/router.ts). A preview request
   * is told apart by its hostname, which only the router can forward, never by a header alone.
   */
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const port = request.headers.get(PORT_HEADER);
    if (port && isPreviewHost(url.host, this.env)) return this.preview(request, Number(port), request.headers.get(KEY_HEADER));
    if (url.pathname === "/api/computer/terminal" && request.headers.get("upgrade") === "websocket") return this.terminals.connect(url);
    return new Response("not found", { status: 404 });
  }

  // ------------------------------------------------------------- previews (docs/plans/next-phase/04-previews.md)

  /** This computer's preview key, the <key> in c-<key>-<port>.<preview domain>. Minted on first use. */
  async previewKey(): Promise<string> {
    let key = this.kvGet("preview_key");
    if (!key) {
      key = newPreviewKey();
      this.kvSet("preview_key", key);
    }
    return key;
  }

  /**
   * Where previews reach ports: the container, or in local dev (PREVIEW_DEV_HOST_PORTS) the
   * developer's own localhost, so the proxy, cookies and HMR can be tried without a container.
   */
  private get portHost(): PortHost | null {
    if (this.container) return this.container;
    if (this.env.PREVIEW_DEV_HOST_PORTS !== "true") return null;
    return { running: true, getTcpPort: () => ({ fetch: (req) => fetch(req) }) };
  }

  private async preview(request: Request, port: number, key: string | null): Promise<Response> {
    // The router checked the cookie against the hostname's key; this checks the key is still ours.
    if (!key || key !== this.kvGet("preview_key")) return errorPage(404, "No such preview", "This preview address is no longer valid. Open it again from shipwith.");
    const host = this.portHost;
    if (!host) return errorPage(503, "Previews need the cloud computer", "This server runs a virtual computer, which can't run dev servers.");
    return proxyToPort(host, request, port, () => {
      // An open preview keeps the computer awake; recording it once every half minute is enough.
      if (Date.now() - this.lastPreviewTouch < 30_000) return;
      this.lastPreviewTouch = Date.now();
      this.touch(false);
    });
  }

  /** Ports something listens on, for the preview panel's Servers list. Never wakes the computer, and isn't activity. */
  async servers(): Promise<{ state: "running" | "sleeping" | "unavailable"; servers: Listener[] }> {
    const c = this.container;
    if (c) {
      if (!c.running || this.waking || this.stopping) return { state: "sleeping", servers: [] };
      return { state: "running", servers: parseListeners(await this.shell(LISTENERS_COMMAND).catch(() => "")) };
    }
    if (this.env.PREVIEW_DEV_HOST_PORTS !== "true") return { state: "unavailable", servers: [] };
    // Local dev: no `ss` to run, so knock on the usual dev-server ports of this machine.
    const probe = async (port: number): Promise<Listener | null> => {
      try {
        const res = await fetch(`http://localhost:${port}/`, { signal: AbortSignal.timeout(500), redirect: "manual" });
        await res.body?.cancel();
        return { port, process: null, pid: null, cwd: null, reachable: true };
      } catch {
        return null;
      }
    };
    const found = await Promise.all(DEV_PORTS.map(probe));
    return { state: "running", servers: found.filter((l): l is Listener => !!l) };
  }

  /** A login shell in a real PTY, as the same user and in the same place as the agents' commands. */
  private async containerTerminal(size: { cols: number; rows: number }, onOutput: (bytes: Uint8Array) => void, onExit: (code: number) => void): Promise<TerminalProcess> {
    // Held only while it starts: after that typing keeps the computer awake, not an open terminal.
    const proc = await this.use(false, (c) => c.exec(["bash", "-lc", "export TERM=xterm-256color COLORTERM=truecolor; exec bash -l"], { cwd: "/workspace", pty: size, stdin: "pipe", stdout: "pipe" }));
    const stdin = proc.stdin!.getWriter();
    void (async () => {
      const reader = proc.stdout!.getReader();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        onOutput(value);
      }
    })().catch(() => {});
    proc.exitCode.then(onExit, () => onExit(-1));
    // Resizing or signalling a process that has already exited throws; a throw in a socket
    // listener would close the socket, so swallow it.
    const quietly = (fn: () => void) => {
      try {
        fn();
      } catch {
        // exited
      }
    };
    return {
      input: (data) => void stdin.write(enc.encode(data)).catch(() => {}),
      resize: (cols, rows) => quietly(() => proc.resize(cols, rows)),
      close: () => quietly(() => proc.kill()),
    };
  }

  /** Local dev without a container: a line-at-a-time prompt over the built-in commands. */
  private virtualTerminal(onOutput: (bytes: Uint8Array) => void): TerminalProcess {
    const out = (text: string) => onOutput(enc.encode(text.replace(/\r?\n/g, "\r\n")));
    const prompt = () => out("\x1b[1m/workspace\x1b[0m $ ");
    let line = "";
    out("Virtual computer: built-in commands only (ls, cat, echo, pwd, mkdir, rm, wc, date, touch, head, tail).\n");
    prompt();
    return {
      input: (data) => {
        for (const ch of data) {
          if (ch === "\r" || ch === "\n") {
            out("\n");
            if (line.trim()) {
              const r = this.virtualExec(line, "/workspace");
              const text = r.stdout + r.stderr;
              out(text && !text.endsWith("\n") ? `${text}\n` : text);
            }
            line = "";
            prompt();
          } else if (ch === "\x7f" || ch === "\b") {
            if (line) out("\b \b");
            line = line.slice(0, -1);
          } else if (ch === "\x03") {
            line = "";
            out("^C\n");
            prompt();
          } else if (ch >= " ") {
            line += ch;
            out(ch);
          }
        }
      },
      resize: () => {},
      close: () => {},
    };
  }

  // ------------------------------------------------------------- virtual mode

  private ensureDirs(dir: string): void {
    let cur = "";
    for (const part of dir.split("/").filter(Boolean)) {
      cur += `/${part}`;
      this.sql.exec(`INSERT OR IGNORE INTO vfs (path, content, is_dir, updated_at) VALUES (?, '', 1, ?)`, cur, Date.now());
    }
  }

  private virtualExec(command: string, cwd: string): ExecResult {
    const ok = (stdout: string): ExecResult => ({ stdout, stderr: "", exitCode: 0 });
    const fail = (stderr: string, code = 1): ExecResult => ({ stdout: "", stderr, exitCode: code });
    if (/[|;&`$<>]/.test(command.replace(/>>?\s*\S+\s*$/, ""))) {
      return fail("The virtual computer supports single built-in commands only (ls, cat, echo, pwd, mkdir, rm, wc, date, touch, head, tail). Configure the Cloudflare Container computer for a full shell.", 2);
    }
    const redirect = command.match(/^(.*?)\s*(>>?)\s*(\S+)\s*$/);
    const [line, op, target] = redirect ? [redirect[1], redirect[2], redirect[3]] : [command, null, null];
    const args = (line.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((a) => a.replace(/^["']|["']$/g, ""));
    const cmd = args.shift() ?? "";
    let res: ExecResult;
    try {
      switch (cmd) {
        case "pwd":
          res = ok(`${cwd}\n`);
          break;
        case "echo":
          res = ok(`${args.join(" ")}\n`);
          break;
        case "date":
          res = ok(`${new Date().toUTCString()}\n`);
          break;
        case "whoami":
          res = ok("shipwith\n");
          break;
        case "ls": {
          const dir = args.filter((a) => !a.startsWith("-"))[0] ?? cwd;
          const items = this.listFilesSync(normalize(dir, cwd));
          res = ok(items.map((i) => (i.type === "dir" ? `${i.name}/` : i.name)).join("\n") + (items.length ? "\n" : ""));
          break;
        }
        case "cat":
        case "head":
        case "tail": {
          const files = args.filter((a) => !a.startsWith("-"));
          const out: string[] = [];
          for (const f of files) {
            const row = this.sql.exec<{ content: string }>(`SELECT content FROM vfs WHERE path = ? AND is_dir = 0`, normalize(f, cwd)).toArray()[0];
            if (!row) return fail(`${cmd}: ${f}: No such file or directory`);
            const lines = row.content.split("\n");
            out.push(cmd === "head" ? lines.slice(0, 10).join("\n") : cmd === "tail" ? lines.slice(-10).join("\n") : row.content);
          }
          res = ok(out.join(""));
          break;
        }
        case "wc": {
          const f = args.filter((a) => !a.startsWith("-"))[0];
          const row = f ? this.sql.exec<{ content: string }>(`SELECT content FROM vfs WHERE path = ?`, normalize(f, cwd)).toArray()[0] : null;
          if (!row) return fail(`wc: ${f}: No such file`);
          res = ok(`${row.content.split("\n").length - 1} ${row.content.split(/\s+/).filter(Boolean).length} ${row.content.length} ${f}\n`);
          break;
        }
        case "mkdir":
          for (const d of args.filter((a) => !a.startsWith("-"))) this.ensureDirs(normalize(d, cwd));
          res = ok("");
          break;
        case "touch":
          for (const f of args) {
            const p = normalize(f, cwd);
            this.ensureDirs(p.slice(0, p.lastIndexOf("/")));
            this.sql.exec(`INSERT OR IGNORE INTO vfs (path, content, is_dir, updated_at) VALUES (?, '', 0, ?)`, p, Date.now());
          }
          res = ok("");
          break;
        case "rm":
          for (const f of args.filter((a) => !a.startsWith("-"))) {
            const p = normalize(f, cwd);
            this.sql.exec(`DELETE FROM vfs WHERE path = ? OR path LIKE ?`, p, `${p}/%`);
          }
          res = ok("");
          break;
        default:
          return fail(`${cmd}: not available on the virtual computer. Configure the Cloudflare Container computer for a full Linux shell.`, 127);
      }
    } catch (err) {
      return fail((err as Error).message);
    }
    if (op && target && res.exitCode === 0) {
      const p = normalize(target, cwd);
      const prev = op === ">>" ? (this.sql.exec<{ content: string }>(`SELECT content FROM vfs WHERE path = ?`, p).toArray()[0]?.content ?? "") : "";
      this.ensureDirs(p.slice(0, p.lastIndexOf("/")));
      this.sql.exec(
        `INSERT INTO vfs (path, content, is_dir, updated_at) VALUES (?, ?, 0, ?) ON CONFLICT(path) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at`,
        p,
        prev + res.stdout,
        Date.now(),
      );
      return ok("");
    }
    return res;
  }

  private listFilesSync(p: string) {
    const prefix = p === "/" ? "/" : `${p}/`;
    return this.sql
      .exec<{ path: string; is_dir: number }>(`SELECT path, is_dir FROM vfs WHERE path LIKE ? ORDER BY path`, `${prefix}%`)
      .toArray()
      .filter((r) => !r.path.slice(prefix.length).includes("/"))
      .map((r) => ({ name: r.path.slice(prefix.length), type: r.is_dir ? "dir" : "file" }));
  }

  // ------------------------------------------------------------- coding agents (cloud host)

  /** The container as a ProcessHost, for coding agents (Claude Code) and their git/build steps. */
  private agentHost(): ProcessHost {
    const c = this.container!;
    const exports = (env?: Record<string, string>) =>
      Object.entries(env ?? {})
        .map(([k, v]) => `export ${k}=${shq(v)}; `)
        .join("");
    return {
      kind: "container",
      spawn: async (command, args, opts = {}): Promise<ProcessHandle> => {
        const stdin = new TransformStream<Uint8Array, Uint8Array>();
        const writer = stdin.writable.getWriter();
        const ctrl = new AbortController();
        const line = `${exports({ HOME: AGENT_HOME, ...opts.env })}exec ${[command, ...args].map(shq).join(" ")}`;
        // Held until the process exits: an agent can work for an hour without another command from us.
        const release = this.hold(true);
        let proc: ExecProcess;
        try {
          await this.wake();
          proc = await c.exec(["bash", "-lc", line], { cwd: opts.cwd ?? AGENT_HOME, stdin: stdin.readable, stdout: "pipe", stderr: "pipe", signal: ctrl.signal });
        } catch (err) {
          release();
          throw err;
        }
        void proc.exitCode.then(release, release);
        let stderr = "";
        void (async () => {
          for await (const chunk of proc.stderr!.pipeThrough(new TextDecoderStream())) stderr = (stderr + chunk).slice(-8000);
        })().catch(() => {});
        return {
          lines: splitLines(proc.stdout!.pipeThrough(new TextDecoderStream()) as unknown as AsyncIterable<string>),
          write: (l) => writer.write(enc.encode(`${l}\n`)),
          closeStdin: () => writer.close().catch(() => {}),
          kill: async () => {
            ctrl.abort();
            proc.kill();
          },
          exited: proc.exitCode,
          stderr: () => stderr,
        };
      },
      exec: (command, opts = {}) => this.run(`${exports({ HOME: AGENT_HOME, ...opts.env })}${command}`, { cwd: opts.cwd ?? AGENT_HOME, timeoutMs: opts.timeoutMs }, false),
      readFileBase64: async (path) => {
        const out = await this.use(false, async () => {
          const proc = await c.exec(["bash", "-c", `base64 -w0 ${shq(path)}`], { stdout: "pipe", stderr: "pipe" });
          return proc.output();
        });
        if (out.exitCode !== 0) throw new Error(`Can't read ${path}`);
        return dec.decode(out.stdout).trim();
      },
    };
  }

  /**
   * Runs a coding job for the account's hosted agent, reporting to its AccountHub as it goes.
   * Returns at once; the job carries on in the background.
   */
  async startCodingJob(accountId: string, job: CodingJob): Promise<{ accepted: boolean; error?: string }> {
    if (!this.container) return { accepted: false, error: "Cloud agents need the Computer container, which isn't configured on this server. Use a runner on your machine (npx shipwith runner) instead." };
    const hub = this.env.HUB.get(this.env.HUB.idFromName(accountId));
    const work = (async () => {
      const result = await runCodingJob(job, { host: this.agentHost(), root: `${AGENT_HOME}/.shipwith`, drivers: defaultDrivers(), emit: (event) => hub.codingJobEvent(accountId, job.jobId, event) });
      if (result.artifact) {
        // Builds can be large; the hub reads them back from R2.
        const key = `coding-artifacts/${accountId}/${job.jobId}.json`;
        await this.env.FILES.put(key, JSON.stringify(result.artifact), { httpMetadata: { contentType: "application/json" } });
        delete result.artifact;
        result.artifactKey = key;
      }
      await hub.codingJobResult(accountId, job.jobId, result);
    })().catch((err) => hub.codingJobResult(accountId, job.jobId, { ok: false, error: (err as Error).message }));
    this.ctx.waitUntil(work);
    return { accepted: true };
  }

  // ------------------------------------------------------------- Claude Code sign-in (cloud)
  //
  // The unmodified `claude` binary signs the user in with Anthropic's own flow: it prints a URL,
  // the user approves in their browser and pastes the code back. We only relay the terminal: the
  // credentials the binary saves stay in the container (outside /workspace, never backed up), and
  // nothing here reads or stores them.

  private login: { proc: ProcessHandle; output: string } | null = null;

  async claudeStatus(): Promise<DriverStatus & { available: boolean; detail?: string }> {
    if (!this.container) return { available: false, installed: false, version: null, signedIn: null };
    const status = await claudeCodeDriver.probe(this.agentHost());
    if (status.installed) return { available: true, ...status };
    // Why not: what the binary says, where it is, and the machine it's on.
    const why = await this.agentHost()
      .exec("command -v claude || echo 'claude: not on PATH'; claude --version 2>&1 | tail -5; uname -m", { timeoutMs: 30_000 })
      .catch((err: Error) => ({ stdout: "", stderr: err.message, exitCode: 1 }));
    return { available: true, ...status, detail: `${why.stdout}${why.stderr}`.trim().slice(-1500) };
  }

  private async loginOutput(waitMs: number, until: (out: string) => boolean): Promise<string> {
    const start = Date.now();
    while (Date.now() - start < waitMs && this.login && !until(this.login.output)) await new Promise((r) => setTimeout(r, 250));
    return (this.login?.output ?? "").replace(ANSI, "");
  }

  async claudeLoginStart(): Promise<{ output: string; url: string | null }> {
    if (!this.container) throw new Error("The cloud Computer isn't available on this server");
    await this.claudeLoginCancel();
    // `script` gives the binary a terminal, which its sign-in expects.
    const proc = await this.agentHost().spawn("script", ["-qfc", "claude auth login", "/dev/null"], { env: { BROWSER: "none" } });
    const state = { proc, output: "" };
    this.login = state;
    const expire = setTimeout(() => this.login === state && void this.claudeLoginCancel(), LOGIN_MS);
    void proc.exited.catch(() => {}).then(() => clearTimeout(expire));
    void (async () => {
      for await (const l of proc.lines) state.output = `${state.output}${l}\n`.slice(-6000);
    })().catch(() => {});
    const output = await this.loginOutput(20_000, (o) => /https:\/\/\S+/.test(o));
    return { output, url: output.replace(ANSI, "").match(/https:\/\/[^\s]+/)?.[0] ?? null };
  }

  async claudeLoginInput(text: string): Promise<{ output: string; status: DriverStatus }> {
    if (!this.login) throw new Error("No sign-in in progress");
    await this.login.proc.write(text.trim());
    const before = this.login.output.length;
    const output = await this.loginOutput(15_000, (o) => o.length > before && /success|logged in|signed in|error|invalid/i.test(o.slice(before)));
    const status = await claudeCodeDriver.probe(this.agentHost());
    if (status.signedIn) await this.claudeLoginCancel();
    return { output, status };
  }

  async claudeLoginCancel(): Promise<void> {
    const l = this.login;
    this.login = null;
    await l?.proc.kill().catch(() => {});
  }

  async claudeLogout(): Promise<DriverStatus> {
    return this.agentLogout("claude-code");
  }

  /** Signs an agent CLI out of the vendor account on this computer, with the CLI's own sign-out. */
  async agentLogout(driverId: string): Promise<DriverStatus> {
    const drivers = defaultDrivers();
    const d = drivers.has(driverId) ? drivers.get(driverId) : null;
    if (!d?.login?.logout) throw new Error(`${d?.label ?? driverId} has no sign-out command.`);
    if (!this.container) return { installed: false, version: null, signedIn: null };
    await this.agentHost().exec(d.login.logout, { timeoutMs: 20_000 });
    return d.probe(this.agentHost());
  }
}
