import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RUNNER_EXIT, type DesktopRunnerStatus, type RunnerChildMessage, type RunnerFdConfig } from "@shipwith/core";
import { backoffDelay, RunnerSupervisor, STOP_GRACE_MS, type RunnerChild } from "../src/runner";

/** A runner child the test drives: it reports status and exits when told to. */
class FakeChild extends EventEmitter implements RunnerChild {
  signals: NodeJS.Signals[] = [];
  sent: unknown[] = [];
  send(m: unknown) {
    this.sent.push(m);
  }
  /** Exits on SIGTERM unless stubborn (then only on SIGKILL). */
  constructor(private stubborn = false) {
    super();
  }
  kill(signal: NodeJS.Signals) {
    this.signals.push(signal);
    if (signal === "SIGKILL" || !this.stubborn) queueMicrotask(() => this.emit("exit", null, signal));
  }
  status(online: boolean, active = 0) {
    this.emit("message", { type: "status", online, active } satisfies RunnerChildMessage);
  }
  exit(code: number | null) {
    this.emit("exit", code, null);
  }
}

const config: RunnerFdConfig = { apiUrl: "http://localhost:8787", runnerId: "r1", secret: "s" };

function setup(opts: { stubborn?: boolean } = {}) {
  const children: FakeChild[] = [];
  const states: DesktopRunnerStatus[] = [];
  const onRevoked = vi.fn();
  const sup = new RunnerSupervisor({
    launch: () => {
      const c = new FakeChild(opts.stubborn);
      children.push(c);
      return c;
    },
    onStatus: (s) => states.push(s),
    onRevoked,
  });
  return { sup, children, states, onRevoked, last: () => states[states.length - 1] };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("backoffDelay", () => {
  it("doubles from 0.5 s and caps at 10 s", () => {
    expect([0, 1, 2, 3, 4, 5, 6, 20].map(backoffDelay)).toEqual([500, 1000, 2000, 4000, 8000, 10_000, 10_000, 10_000]);
  });
});

describe("RunnerSupervisor", () => {
  it("on waking, asks a running runner to check, and starts a waiting one at once", async () => {
    const { sup, children } = setup();
    sup.wake(); // nothing paired: nothing to do
    await sup.start(config);
    sup.wake();
    expect(children[0].sent).toEqual([{ type: "wake" }]);
    for (let i = 0; i < 6; i++) {
      children.at(-1)!.exit(1);
      if (i < 5) await vi.advanceTimersByTimeAsync(10_000);
    }
    const before = children.length;
    sup.wake();
    expect(children).toHaveLength(before + 1);
    await vi.advanceTimersByTimeAsync(20_000); // the timer it replaced doesn't start another
    expect(children).toHaveLength(before + 1);
    await sup.pause(true);
    sup.wake();
    expect(children).toHaveLength(before + 1);
  });

  it("is starting until the child's socket connects, then online with its job count", async () => {
    const { sup, children, last } = setup();
    await sup.start(config);
    expect(children).toHaveLength(1);
    expect(last()).toMatchObject({ state: "starting", runnerId: "r1" });
    children[0].status(true, 2);
    expect(last()).toMatchObject({ state: "online", active: 2 });
    children[0].status(false);
    expect(last().state).toBe("offline");
    // Disconnected but alive: the child reconnects itself, nothing is restarted.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(children).toHaveLength(1);
  });

  it("restarts a crashed child with backoff 0.5 s, 1 s, 2 s… and resets after it comes online", async () => {
    const { sup, children, last } = setup();
    await sup.start(config);
    const crashAndWait = async (expected: number) => {
      children[children.length - 1].exit(1);
      expect(last()).toMatchObject({ state: "offline", error: "exited with code 1" });
      const before = children.length;
      await vi.advanceTimersByTimeAsync(expected - 1);
      expect(children.length).toBe(before);
      await vi.advanceTimersByTimeAsync(1);
      expect(children.length).toBe(before + 1);
    };
    await crashAndWait(500);
    await crashAndWait(1000);
    await crashAndWait(2000);
    children[children.length - 1].status(true);
    await crashAndWait(500);
  });

  it("caps the delay at 10 s", async () => {
    const { sup, children, last } = setup();
    await sup.start(config);
    for (let i = 0; i < 8; i++) {
      children[children.length - 1].exit(1);
      await vi.advanceTimersByTimeAsync(10_000);
    }
    children[children.length - 1].exit(1);
    expect(last().retryAt! - Date.now()).toBe(10_000);
  });

  it("stops for good on a revoked runner and tells the app to forget it", async () => {
    const { sup, children, last, onRevoked } = setup();
    await sup.start(config);
    children[0].exit(RUNNER_EXIT.revoked);
    expect(last().state).toBe("revoked");
    expect(onRevoked).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(children).toHaveLength(1);
  });

  it("doesn't restart an outdated runner or one with bad config", async () => {
    for (const [code, state] of [
      [RUNNER_EXIT.outdated, "outdated"],
      [RUNNER_EXIT.config, "offline"],
    ] as const) {
      const { sup, children, last } = setup();
      await sup.start(config);
      children[0].exit(code);
      expect(last().state).toBe(state);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(children).toHaveLength(1);
    }
  });

  it("stops with SIGTERM and doesn't restart", async () => {
    const { sup, children } = setup();
    await sup.start(config);
    await sup.stop();
    expect(children[0].signals).toEqual(["SIGTERM"]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(children).toHaveLength(1);
    expect(sup.running).toBe(false);
  });

  it("sends SIGKILL after the 5 s grace period", async () => {
    const { sup, children } = setup({ stubborn: true });
    await sup.start(config);
    let done = false;
    const stopping = sup.stop().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(STOP_GRACE_MS - 1);
    expect(done).toBe(false);
    expect(children[0].signals).toEqual(["SIGTERM"]);
    await vi.advanceTimersByTimeAsync(1);
    await stopping;
    expect(children[0].signals).toEqual(["SIGTERM", "SIGKILL"]);
  });

  it("pauses (stopping the child) and resumes", async () => {
    const { sup, children, last } = setup();
    await sup.start(config);
    await sup.pause(true);
    expect(last().state).toBe("paused");
    expect(sup.running).toBe(false);
    await sup.pause(false);
    expect(children).toHaveLength(2);
    expect(last().state).toBe("starting");
  });

  it("starts paused when paused before pairing, and a pending restart is cancelled by a pause", async () => {
    const a = setup();
    await a.sup.pause(true);
    await a.sup.start(config);
    expect(a.children).toHaveLength(0);
    expect(a.last().state).toBe("paused");

    const b = setup();
    await b.sup.start(config);
    b.children[0].exit(1);
    await b.sup.pause(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(b.children).toHaveLength(1);
  });

  it("clear() stops the child and goes back to unpaired", async () => {
    const { sup, children, last } = setup();
    await sup.start(config);
    await sup.clear();
    expect(children[0].signals).toEqual(["SIGTERM"]);
    expect(last()).toEqual({ state: "unpaired", active: 0 });
  });

  it("ignores status from a child it already replaced", async () => {
    const { sup, children, last } = setup();
    await sup.start(config);
    const old = children[0];
    await sup.start({ ...config, runnerId: "r2" });
    old.status(true, 5);
    expect(last()).toMatchObject({ state: "starting", runnerId: "r2" });
  });
});
