// The socket's states against a fake WebSocket and a fake clock.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSocket, type SocketState } from "../src/socket";

class FakeSocket {
  static OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  onopen?: () => void;
  onclose?: () => void;
  onmessage?: (m: { data: string }) => void;
  constructor(public url: string) {
    FakeSocket.all.push(this);
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  say(event: object) {
    this.onmessage?.({ data: JSON.stringify(event) });
  }
  send(m: string) {
    this.sent.push(m);
  }
  close() {
    this.readyState = 3; // like a dead network: `onclose` may never come
  }
}

const tick = () => vi.advanceTimersByTimeAsync(0);
function setup(over: { url?: () => Promise<string>; sync?: () => Promise<void> } = {}) {
  const states: SocketState[] = [];
  const events: unknown[] = [];
  const url = vi.fn(over.url ?? (async () => "ws://x"));
  const sync = vi.fn(over.sync ?? (async () => {}));
  const socket = createSocket({ url, sync, onEvent: (e) => events.push(e), onState: (s) => states.push(s) });
  return { socket, states, events, url, sync };
}
const last = () => FakeSocket.all.at(-1)!;

beforeEach(() => {
  vi.useFakeTimers();
  FakeSocket.all = [];
  vi.stubGlobal("WebSocket", FakeSocket);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("reloads once it's open, and holds events until that's in", async () => {
  let loaded!: () => void;
  const s = setup({ sync: () => new Promise((r) => (loaded = r)) });
  s.socket.wake();
  await tick();
  expect(s.sync).not.toHaveBeenCalled();
  last().open();
  last().say({ n: 1 });
  expect(s.events).toEqual([]);
  expect(s.socket.send({ type: "read" })).toBe(false);
  loaded();
  await tick();
  expect(s.states).toEqual(["ticketing", "opening", "syncing", "live"]);
  last().say({ n: 2 });
  expect(s.events).toEqual([{ n: 1 }, { n: 2 }]);
  expect(s.socket.send({ type: "read" })).toBe(true);
});

it("a connection that stopped answering is replaced, and the old one is ignored", async () => {
  const s = setup();
  s.socket.wake();
  await tick();
  const first = last();
  first.open();
  await tick();
  await vi.advanceTimersByTimeAsync(25_000);
  expect(first.sent).toEqual(['{"type":"ping"}']);
  first.say({ type: "pong" });
  await vi.advanceTimersByTimeAsync(24_000);
  expect(s.states.at(-1)).toBe("live"); // it answered
  await vi.advanceTimersByTimeAsync(1_000 + 8_000);
  expect(s.states.at(-1)).toBe("waiting"); // it didn't
  await vi.advanceTimersByTimeAsync(500);
  expect(FakeSocket.all).toHaveLength(2);
  first.say({ late: true });
  first.onclose?.();
  last().open();
  await tick();
  expect(s.states.at(-1)).toBe("live");
  expect(s.events).not.toContainEqual({ late: true });
  expect(s.sync).toHaveBeenCalledTimes(2);
});

it("waits longer after each failure; coming back online tries at once", async () => {
  const s = setup({ url: () => Promise.reject(new Error("offline")) });
  s.socket.wake();
  await vi.advanceTimersByTimeAsync(500 + 1000 + 2000);
  expect(s.url).toHaveBeenCalledTimes(4);
  await vi.advanceTimersByTimeAsync(100);
  s.socket.wake();
  s.socket.wake(); // online and tab visible together: one attempt
  expect(s.url).toHaveBeenCalledTimes(5);
});

it("a failed reload reconnects instead of going live on old data; a hung one is given up", async () => {
  const s = setup({ sync: () => Promise.reject(new Error("500")) });
  s.socket.wake();
  await tick();
  last().open();
  await tick();
  expect(s.states).toEqual(["ticketing", "opening", "syncing", "waiting"]);
  const hung = setup({ sync: () => new Promise(() => {}) });
  hung.socket.wake();
  await tick();
  last().open();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(hung.states).toContain("waiting");
});

it("stopped while connecting stays stopped", async () => {
  let give!: (url: string) => void;
  const s = setup({ url: () => new Promise((r) => (give = r)) });
  s.socket.wake();
  s.socket.stop();
  give("ws://x");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(s.states).toEqual(["ticketing", "idle"]);
  expect(FakeSocket.all).toHaveLength(0);
});
