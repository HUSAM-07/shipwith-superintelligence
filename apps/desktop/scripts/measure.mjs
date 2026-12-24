// How fast the app opens and how much memory it takes, with its window open and after it's closed:
//
//   node scripts/measure.mjs <app binary>      (…/shipwith.app/Contents/MacOS/shipwith)
//
// Works on any version, since it looks from outside (Chromium's debugging port and the system's own
// memory counts), so two builds can be compared. Prints one JSON line (and each run on stderr). Both open the web app built in
// this repository (`pnpm --filter @shipwith/web build` first), served from here and signed out, so
// neither the network nor an account changes the numbers.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const [bin] = process.argv.slice(2);
if (!bin) throw new Error("usage: measure.mjs <app binary>");
const RUNS = Number(process.env.RUNS ?? 3);
const PORT = 9333;

const WEB = join(import.meta.dirname, "../../server/public");
const TYPES = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".webmanifest": "application/json" };
const web = createServer((req, res) => {
  const path = normalize(new URL(req.url, "http://x").pathname);
  if (path.startsWith("/api")) return res.writeHead(401, { "content-type": "application/json" }).end('{"error":"unauthorized"}');
  const wanted = join(WEB, path);
  const file = existsSync(wanted) && statSync(wanted).isFile() ? wanted : join(WEB, "index.html");
  res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" }).end(readFileSync(file));
});
await new Promise((ok) => web.listen(0, "localhost", ok));
const APP = `http://localhost:${web.address().port}`;

/** The app and everything under it. */
function tree(root) {
  const rows = execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" }).trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number));
  const pids = [root];
  for (let i = 0; i < pids.length; i++) for (const [pid, ppid] of rows) if (ppid === pids[i]) pids.push(pid);
  return pids;
}

const hasRenderer = (root) => execFileSync("ps", ["-o", "args=", "-p", tree(root).join(",")], { encoding: "utf8" }).includes("--type=renderer");

/** MB for each kind of process, as Activity Monitor counts it (memory shared between them isn't counted for each). */
function memory(root) {
  const by = {};
  for (const pid of tree(root)) {
    try {
      const args = execFileSync("ps", ["-o", "args=", "-p", String(pid)], { encoding: "utf8" });
      const kind = args.match(/--utility-sub-type=(\w+)/)?.[1] ?? args.match(/--type=([\w-]+)/)?.[1] ?? (pid === root ? "main" : "other");
      const m = execFileSync("footprint", ["-p", String(pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).match(/Footprint: ([\d.]+) (KB|MB|GB)/);
      by[kind] = Math.round((by[kind] ?? 0) + Number(m[1]) * { KB: 1 / 1024, MB: 1, GB: 1024 }[m[2]]);
    } catch {
      // gone, or a helper such as ps itself
    }
  }
  if (!by.main) throw new Error("couldn't read the app's memory");
  return by;
}

const total = (by) => Object.values(by).reduce((a, b) => a + b, 0);

const pages = async () => {
  const list = await fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.json(), () => []);
  return list.filter((t) => t.type === "page" && t.webSocketDebuggerUrl);
};

async function evaluate(page, expression) {
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((ok, no) => ((ws.onopen = ok), (ws.onerror = no)));
  const answer = new Promise((ok) => (ws.onmessage = (m) => ok(JSON.parse(m.data).result?.result?.value)));
  ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
  const value = await Promise.race([answer, sleep(5000)]);
  ws.close();
  return value;
}

/**
 * Presses the window's red button. A page's own window.close() isn't the same: Chromium ends it
 * without asking the app. Needs a Mac that lets this script use System Events (Actions runners do).
 */
function pressClose(pid) {
  const window = `first window of (first process whose unix id is ${pid})`;
  execFileSync("osascript", ["-e", `tell application "System Events" to click (first button of (${window}) whose subrole is "AXCloseButton")`]);
}

/** Polls until `f` returns something, or gives up. */
async function until(f, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    const v = await f().catch(() => null);
    if (v) return v;
  }
  return null;
}

async function run(profile) {
  const began = Date.now();
  const app = spawn(bin, [`--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`], { stdio: "ignore", env: { ...process.env, SHIPWITH_APP_URL: APP, SHIPWITH_API_URL: APP, SHIPWITH_RELEASE_AFTER_MS: "3000" } });
  const exited = new Promise((r) => app.once("exit", r));
  try {
    const painted = await until(async () => {
      const [page] = await pages();
      return page && evaluate(page, "(() => { const p = performance.getEntriesByName('first-contentful-paint')[0]; return p && performance.timeOrigin + p.startTime; })()");
    }, 30_000);
    if (!painted) throw new Error("the window never painted");
    await sleep(5000);
    const open = memory(app.pid);
    pressClose(app.pid);
    // Chromium keeps a page's process for its service worker, up to 30 s after the page has gone. A
    // version that only hides the window keeps it for good.
    await until(async () => !hasRenderer(app.pid), 50_000);
    await sleep(1000);
    const closed = memory(app.pid);
    const result = { openMs: Math.round(painted - began), openMB: total(open), closedMB: total(closed), pageKept: hasRenderer(app.pid) };
    console.error(JSON.stringify({ ...result, open, closed }));
    return result;
  } finally {
    app.kill("SIGKILL");
    await exited;
  }
}

const profile = mkdtempSync(join(tmpdir(), "shipwith-measure-"));
const runs = [];
// The same profile throughout: the first run fills its caches, the later ones are an everyday launch.
for (let i = 0; i <= RUNS; i++) runs.push(await run(profile));
rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
web.close();
const [first, ...rest] = runs;
const median = (k) => rest.map((r) => r[k]).sort((a, b) => a - b)[Math.floor(rest.length / 2)];
console.log(JSON.stringify({ firstOpenMs: first.openMs, openMs: median("openMs"), openMB: median("openMB"), closedMB: median("closedMB"), pageKept: rest.some((r) => r.pageKept) }));
