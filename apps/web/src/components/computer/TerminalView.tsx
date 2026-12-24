// The owner's terminal on their computer (Computer page → Terminal). xterm.js draws it; the
// computer owns the shell (server: do/terminal.ts), so a reload or a dropped connection reattaches
// to the same shell and replays its recent output. The socket connects with a single-use ticket,
// never the session token. Loaded lazily: xterm only downloads when the tab opens.
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef, useState } from "react";
import { api } from "../../lib/api";

/** This browser tab's shell, so a reload reattaches to it. */
const SESSION_KEY = "shipwith.terminal";

const stored = {
  get: () => {
    try {
      return sessionStorage.getItem(SESSION_KEY);
    } catch {
      return null;
    }
  },
  set: (id: string | null) => {
    try {
      if (id) sessionStorage.setItem(SESSION_KEY, id);
      else sessionStorage.removeItem(SESSION_KEY);
    } catch {
      // storage unavailable: a reload starts a new shell
    }
  },
};

/** A theme token as rgba(), whatever CSS syntax it's written in (xterm can't parse color-mix()). */
function token(name: string): string {
  const probe = document.createElement("span");
  probe.style.color = `var(--${name})`;
  document.body.appendChild(probe);
  const css = getComputedStyle(probe).color;
  probe.remove();
  const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!ctx) return css;
  ctx.fillStyle = css;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
  return `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(3)})`;
}

const theme = () => ({ background: token("card"), foreground: token("foreground"), cursor: token("foreground"), cursorAccent: token("card"), selectionBackground: token("selection") });

type Status = { kind: "connecting" | "open" | "reconnecting" } | { kind: "exited" } | { kind: "error"; message: string };

/**
 * `typed`: a command written at the prompt but not run, so the user checks it and presses Enter
 * (a connection's sign-in). `compact`: a shorter box, for inside a form.
 */
export default function TerminalView({ typed, compact = false }: { typed?: string; compact?: boolean } = {}) {
  const host = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<Status>({ kind: "connecting" });
  /** Bumped by "New terminal" to start over. */
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const term = new Terminal({
      fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--font-mono").trim() || "monospace",
      fontSize: 13,
      cursorBlink: true,
      scrollback: 5000,
      theme: theme(),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    fit.fit();
    term.focus();

    let ws: WebSocket | null = null;
    let disposed = false;
    /** Set once the shell exits or the computer refuses: no more reconnecting. */
    let finished = false;
    let retry = 0;
    let wroteTyped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const send = (msg: object) => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify(msg));

    const reconnect = () => {
      if (disposed || finished) return;
      setStatus({ kind: "reconnecting" });
      timer = setTimeout(connect, Math.min(10_000, 1000 * 2 ** retry++));
    };

    async function connect() {
      let ticket: string;
      try {
        ticket = (await api.socketTicket()).ticket;
      } catch {
        return reconnect();
      }
      if (disposed) return;
      const q = new URLSearchParams({ ticket, cols: String(term.cols), rows: String(term.rows) });
      const session = stored.get();
      if (session) q.set("session", session);
      const sock = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/computer/terminal?${q}`);
      sock.binaryType = "arraybuffer";
      ws = sock;
      sock.onmessage = (m) => {
        if (typeof m.data !== "string") return term.write(new Uint8Array(m.data as ArrayBuffer));
        const msg = JSON.parse(m.data) as { type: string; session?: string; message?: string };
        if (msg.type === "ready") {
          // The replay that follows redraws the screen, so start from a clean one.
          term.reset();
          stored.set(msg.session ?? null);
          retry = 0;
          setStatus({ kind: "open" });
          // Once per terminal: a reconnect replays the screen, which already shows it.
          if (typed && !wroteTyped) {
            wroteTyped = true;
            send({ type: "input", data: typed });
          }
        } else if (msg.type === "exit") {
          finished = true;
          stored.set(null);
          setStatus({ kind: "exited" });
        } else if (msg.type === "error") {
          finished = true;
          setStatus({ kind: "error", message: msg.message ?? "The terminal couldn't start." });
        }
      };
      sock.onclose = () => {
        if (ws === sock) ws = null;
        reconnect();
      };
    }

    const input = term.onData((data) => send({ type: "input", data }));
    const resized = term.onResize(({ cols, rows }) => send({ type: "resize", cols, rows }));
    const sizer = new ResizeObserver(() => fit.fit());
    sizer.observe(el);
    // Follow the app's light/dark switch.
    const themer = new MutationObserver(() => (term.options.theme = theme()));
    themer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class"] });
    void connect();

    return () => {
      disposed = true;
      clearTimeout(timer);
      ws?.close();
      input.dispose();
      resized.dispose();
      sizer.disconnect();
      themer.disconnect();
      term.dispose();
    };
  }, [generation, typed]);

  const label = { connecting: "Connecting…", open: "Connected", reconnecting: "Reconnecting…", exited: "The shell exited", error: status.kind === "error" ? status.message : "" }[status.kind];
  return (
    <div data-terminal>
      <div className="flex items-center gap-2 border-b border-border px-3 py-2 text-[12.5px]">
        <span className={`h-2 w-2 shrink-0 rounded-full ${status.kind === "open" ? "bg-success" : status.kind === "error" ? "bg-destructive" : "bg-muted-foreground"}`} />
        <span className="min-w-0 flex-1 truncate text-muted-foreground">{label}</span>
        {(status.kind === "exited" || status.kind === "error") && (
          <button
            className="btn btn-ghost h-7 px-2"
            onClick={() => {
              stored.set(null);
              setStatus({ kind: "connecting" });
              setGeneration((g) => g + 1);
            }}
          >
            New terminal
          </button>
        )}
      </div>
      <div ref={host} className={compact ? "h-56 bg-card px-3 py-2" : "h-[60dvh] min-h-[220px] bg-card px-3 py-2"} />
    </div>
  );
}
