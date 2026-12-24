// The runner child (apps/cli) across a sleep: with a fake socket and server, since what matters is
// how soon it notices and connects again.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runRunner } from "../../cli/src/runner";

class FakeSocket extends EventTarget {
  static OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 0;
  /** False: the network went away without telling anyone, as in a sleep. */
  answers = true;
  sent: string[] = [];
  constructor(readonly url: string) {
    super();
    FakeSocket.all.push(this);
  }
  open() {
    this.readyState = 1;
    this.dispatchEvent(new Event("open"));
  }
  send(m: string) {
    this.sent.push(m);
    if (this.answers && m.includes("ping")) queueMicrotask(() => this.say('{"type":"pong"}'));
  }
  say(data: string) {
    this.dispatchEvent(new MessageEvent("message", { data }));
  }
  close() {
    this.readyState = 3;
  }
}

let wake: () => void;
let tickets: ReturnType<typeof vi.fn>;
let path: string | undefined;

const sockets = () => FakeSocket.all;
const settle = () => vi.advanceTimersByTimeAsync(0);

async function online() {
  await vi.waitFor(() => expect(sockets().length).toBeGreaterThan(0));
  sockets().at(-1)!.open();
  await vi.waitFor(() => expect(sockets().at(-1)!.sent.some((m) => m.includes('"hello"'))).toBe(true));
}

beforeEach(() => {
  path = process.env.PATH;
  process.env.PATH = "/nowhere"; // no agents to probe
  FakeSocket.all = [];
  tickets = vi.fn(async (url: string) => {
    if (!url.includes("/ticket")) throw new Error("not running");
    return Response.json({ ticket: "t" });
  });
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("fetch", tickets);
  vi.useFakeTimers();
  const run = runRunner({ cfg: { server: "http://x" }, credential: { server: "http://x", runnerId: "r", secret: "s" }, log: () => {}, onWake: (check) => (wake = check) });
  run.catch(() => {});
});

afterEach(async () => {
  // The server's final word ends the loop.
  sockets().at(-1)?.say('{"type":"revoked","message":"done"}');
  await settle();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  process.env.PATH = path;
});

it("replaces a socket that went quiet in the sleep within seconds of waking", async () => {
  await online();
  sockets()[0].answers = false;
  wake();
  wake(); // resume and unlock both arrive
  await vi.advanceTimersByTimeAsync(4900);
  expect(sockets()).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1200);
  expect(sockets()).toHaveLength(2);
});

it("keeps a socket that still answers", async () => {
  await online();
  wake();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(sockets()).toHaveLength(1);
});

it("stops waiting to reconnect when the Mac wakes", async () => {
  await online();
  tickets.mockImplementation(async () => Promise.reject(new Error("offline")));
  sockets()[0].dispatchEvent(Object.assign(new Event("close"), { code: 1006, reason: "" }));
  await vi.advanceTimersByTimeAsync(60_000);
  const before = tickets.mock.calls.length;
  wake();
  await settle();
  expect(tickets.mock.calls.length).toBe(before + 1);
});

it("gives up on a connection that never opens", async () => {
  await vi.waitFor(() => expect(sockets()).toHaveLength(1));
  await vi.advanceTimersByTimeAsync(17_000);
  expect(sockets().length).toBeGreaterThan(1);
});
