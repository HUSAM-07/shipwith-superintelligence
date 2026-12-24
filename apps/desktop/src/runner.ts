// The runner child: `runner.mjs --config-fd 3` (apps/cli) run with Electron's own binary as Node,
// supervised here. Ready means its socket to shipwith is connected (it says so over IPC). If it
// dies it comes back after 0.5 s, doubling to at most 10 s; once it has been online the delay
// resets. Revoked and outdated runners stop for good until the user acts. Stopping is SIGTERM to
// its process group (the runner and the agents it started), then SIGKILL after 5 s.
import { RUNNER_EXIT, type DesktopRunnerStatus, type RunnerChildMessage, type RunnerFdConfig, type RunnerParentMessage } from "@shipwith/core";

export const BACKOFF_MIN_MS = 500;
export const BACKOFF_MAX_MS = 10_000;
export const STOP_GRACE_MS = 5000;

/** Delay before restart number `attempt` (0-based): 0.5 s, 1 s, 2 s, 4 s, 8 s, 10 s, 10 s… */
export function backoffDelay(attempt: number): number {
  return Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** Math.max(0, attempt));
}

/** The bits of a child process the supervisor uses (a ChildProcess, or a fake in tests). */
export interface RunnerChild {
  on(event: "message", cb: (m: RunnerChildMessage) => void): unknown;
  on(event: "exit", cb: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  /** Signals the child's whole process group. */
  kill(signal: NodeJS.Signals): void;
  send(m: RunnerParentMessage): void;
}

export interface SupervisorOptions {
  launch: (config: RunnerFdConfig) => RunnerChild;
  onStatus: (s: DesktopRunnerStatus) => void;
  /** The server revoked this runner: forget the credential. */
  onRevoked?: () => void;
  log?: (line: string) => void;
}

export class RunnerSupervisor {
  private config: RunnerFdConfig | null = null;
  private child: RunnerChild | null = null;
  private exited: Promise<void> | null = null;
  private attempt = 0;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private stopping = false;
  private paused = false;
  private current: DesktopRunnerStatus = { state: "unpaired", active: 0 };

  constructor(private readonly opts: SupervisorOptions) {}

  get status(): DesktopRunnerStatus {
    return this.current;
  }

  get running(): boolean {
    return this.child !== null;
  }

  /** Starts (or restarts with) this config, unless paused. */
  async start(config: RunnerFdConfig): Promise<void> {
    await this.stop();
    this.config = config;
    this.attempt = 0;
    if (this.paused) return this.set({ state: "paused", active: 0, runnerId: config.runnerId });
    this.spawn();
  }

  async pause(on: boolean): Promise<void> {
    this.paused = on;
    if (on) {
      await this.stop();
      this.set({ state: this.config ? "paused" : "unpaired", active: 0, runnerId: this.config?.runnerId });
    } else if (this.config && !this.child) {
      this.attempt = 0;
      this.spawn();
    }
  }

  /**
   * Starts the runner again with the same credential once it holds no jobs, so it picks up a new
   * environment (a CLI just installed) without cutting a job short. A paused runner stays paused.
   */
  async restartWhenIdle(pollMs = 5000): Promise<void> {
    while (this.current.active > 0) await new Promise((r) => setTimeout(r, pollMs));
    if (this.config && !this.paused) await this.start(this.config);
  }

  /** The Mac woke up: a runner that's running checks its connection, one waiting to start again starts now. */
  wake(): void {
    if (this.child) return this.child.send({ type: "wake" });
    if (!this.restartTimer) return;
    clearTimeout(this.restartTimer);
    this.restartTimer = null;
    this.attempt = 0;
    if (this.config && !this.paused) this.spawn();
  }

  get isPaused(): boolean {
    return this.paused;
  }

  /** Stops the child and forgets the config (sign-out). */
  async clear(): Promise<void> {
    await this.stop();
    this.config = null;
    this.set({ state: "unpaired", active: 0 });
  }

  /** SIGTERM, then SIGKILL after the grace period; resolves once the child has exited. */
  async stop(): Promise<void> {
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
    const child = this.child;
    if (!child || !this.exited) return;
    this.stopping = true;
    const exited = this.exited;
    child.kill("SIGTERM");
    const kill = setTimeout(() => child.kill("SIGKILL"), STOP_GRACE_MS);
    await exited;
    clearTimeout(kill);
    this.stopping = false;
  }

  private spawn() {
    const config = this.config!;
    this.set({ state: "starting", active: 0, runnerId: config.runnerId });
    let child: RunnerChild;
    try {
      child = this.opts.launch(config);
    } catch (err) {
      this.opts.log?.(`runner didn't start: ${(err as Error).message}`);
      return this.scheduleRestart((err as Error).message);
    }
    this.child = child;
    this.exited = new Promise((resolve) => {
      child.on("exit", (code, signal) => {
        this.child = null;
        this.exited = null;
        resolve();
        this.onExit(code, signal);
      });
    });
    child.on("message", (m) => {
      if (m?.type === "log") this.opts.log?.(m.line);
      if (m?.type !== "status" || this.child !== child) return;
      if (m.online) this.attempt = 0;
      this.set({ state: m.online ? "online" : "offline", active: m.active, runnerId: config.runnerId });
    });
  }

  private onExit(code: number | null, signal: NodeJS.Signals | null) {
    const runnerId = this.config?.runnerId;
    if (this.stopping || !this.config) return;
    if (code === RUNNER_EXIT.revoked) {
      this.config = null;
      this.set({ state: "revoked", active: 0, runnerId, error: "This Mac was removed from shipwith." });
      this.opts.onRevoked?.();
      return;
    }
    if (code === RUNNER_EXIT.outdated) return this.set({ state: "outdated", active: 0, runnerId, error: "shipwith needs a newer version of this app." });
    if (code === RUNNER_EXIT.config) return this.set({ state: "offline", active: 0, runnerId, error: "The runner couldn't read its settings." });
    this.scheduleRestart(signal ? `stopped by ${signal}` : `exited with code ${code}`);
  }

  private scheduleRestart(error: string) {
    const delay = backoffDelay(this.attempt++);
    this.opts.log?.(`runner ${error}; restarting in ${delay} ms`);
    this.set({ state: "offline", active: 0, runnerId: this.config?.runnerId, error, retryAt: Date.now() + delay });
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (this.config && !this.paused && !this.child) this.spawn();
    }, delay);
  }

  private set(s: DesktopRunnerStatus) {
    this.current = s;
    this.opts.onStatus(s);
  }
}
