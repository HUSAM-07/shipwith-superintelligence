// The realtime socket's life, as explicit states:
//
//   idle → ticketing → opening → syncing → live
//            ↑______ waiting ←______|_______|
//
// It reloads what may have been missed only once the socket is open ("syncing"), and holds the
// events that arrive meanwhile until that snapshot is in, so none is lost or overwritten by it.
// Every attempt has a number: whatever a replaced attempt still answers is ignored.
//
// For the web app and the Mac app (`@shipwith/core/socket`): it uses the browser's WebSocket, which
// the server's types don't have, so index.ts leaves it out.

export type SocketState = "idle" | "ticketing" | "opening" | "syncing" | "live" | "waiting";

const NEXT: Record<SocketState, SocketState[]> = {
  idle: ["ticketing"],
  ticketing: ["opening", "waiting", "idle"],
  opening: ["syncing", "waiting", "idle"],
  syncing: ["live", "waiting", "idle"],
  live: ["waiting", "idle"],
  waiting: ["ticketing", "idle"],
};

/** A connection attempt, its sync included, gets this long before it's given up for a new one. */
const ATTEMPT_MS = 30_000;
const PING_MS = 25_000;
/** No word from the server this long after a ping: the connection is dead, whatever the browser thinks. */
const PONG_MS = 8_000;
const MAX_WAIT_MS = 15_000;

export interface SocketDeps {
  /** A single-use URL to connect to (the session token stays in a header). */
  url: () => Promise<string>;
  /** Reload what the server may have changed while we weren't connected. */
  sync: () => Promise<void>;
  onEvent: (event: any) => void;
  onState: (state: SocketState) => void;
}

export interface Socket {
  /** Connects, or if it's waiting to retry, retries now; if it's live, checks that it still is. */
  wake: () => void;
  /** Closes for good, until the next wake. */
  stop: () => void;
  /** Sends if it can; false if not connected. */
  send: (message: object) => boolean;
}

export function createSocket(deps: SocketDeps): Socket {
  let state: SocketState = "idle";
  let attempt = 0;
  let failures = 0;
  let ws: WebSocket | null = null;
  let held: unknown[] = [];
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let attemptTimer: ReturnType<typeof setTimeout> | undefined;
  let pingTimer: ReturnType<typeof setInterval> | undefined;
  let pongTimer: ReturnType<typeof setTimeout> | undefined;

  const to = (next: SocketState): boolean => {
    if (!NEXT[state].includes(next)) return false;
    state = next;
    deps.onState(next);
    return true;
  };

  /** Lets go of the current attempt: its timers, its socket and anything it still answers. */
  const release = () => {
    attempt++;
    clearTimeout(retryTimer);
    clearTimeout(attemptTimer);
    clearInterval(pingTimer);
    clearTimeout(pongTimer);
    pongTimer = undefined;
    held = [];
    const old = ws;
    ws = null;
    old?.close();
  };

  const drop = (mine: number) => {
    if (mine !== attempt) return;
    release();
    if (to("waiting")) retryTimer = setTimeout(() => void connect(), Math.min(MAX_WAIT_MS, 500 * 2 ** failures++));
  };

  const deliver = (event: unknown) => {
    try {
      deps.onEvent(event);
    } catch (err) {
      console.error("realtime event failed", err);
    }
  };

  const ping = (mine: number) => {
    if (ws?.readyState !== WebSocket.OPEN) return drop(mine);
    ws.send('{"type":"ping"}');
    pongTimer ??= setTimeout(() => drop(mine), PONG_MS);
  };

  async function connect() {
    if (!to("ticketing")) return;
    clearTimeout(retryTimer);
    const mine = ++attempt;
    attemptTimer = setTimeout(() => drop(mine), ATTEMPT_MS);
    try {
      const url = await deps.url();
      if (mine !== attempt) return;
      to("opening");
      const sock = new WebSocket(url);
      ws = sock;
      sock.onopen = () => void opened(mine);
      sock.onclose = () => drop(mine);
      sock.onmessage = (m) => {
        if (mine !== attempt) return;
        clearTimeout(pongTimer);
        pongTimer = undefined;
        let event: unknown;
        try {
          event = JSON.parse(m.data);
        } catch {
          return; // a malformed frame
        }
        if (state === "live") deliver(event);
        else held.push(event);
      };
    } catch {
      drop(mine);
    }
  }

  async function opened(mine: number) {
    if (mine !== attempt || !to("syncing")) return;
    pingTimer = setInterval(() => ping(mine), PING_MS);
    try {
      await deps.sync();
    } catch {
      return drop(mine);
    }
    if (mine !== attempt) return;
    clearTimeout(attemptTimer);
    failures = 0;
    to("live");
    for (const event of held.splice(0)) deliver(event);
  }

  return {
    wake() {
      if (state === "live") ping(attempt);
      else if (state === "idle" || state === "waiting") {
        failures = 0;
        void connect();
      }
    },
    stop() {
      release();
      failures = 0;
      to("idle");
    },
    send(message) {
      if (state !== "live" || ws?.readyState !== WebSocket.OPEN) return false;
      ws.send(JSON.stringify(message));
      return true;
    },
  };
}
