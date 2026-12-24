// The shipwith Mac app: a window on app.shipwith.si, this Mac as an always-on runner, and a menu
// bar item. Closing the window keeps the runner online; Quit stops it. Design:
// docs/plans/next-phase/05-desktop.md.
import { app, type BrowserWindow, dialog, Menu, powerMonitor, powerSaveBlocker } from "electron";
import { execFile, spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { hostname, userInfo } from "node:os";
import { join } from "node:path";
import { confirmLines, SetupEngine, setupRecipe, type Approval, type DesktopAccount, type DesktopRunnerStatus, type RunnerFdConfig, type SetupRecipeId, type SetupState } from "@shipwith/core";
import { Account } from "./account";
import { CH } from "./channels";
import { API_URL, APP_URL, isDev, SCHEME, SMOKE_TEST } from "./config";
import { loadEnvCache, sameVars, saveEnvCache, shellVars } from "./env-cache";
import { openInTerminal, registerIpc } from "./ipc";
import { Notifier } from "./notify";
import { appPath, deepLinkTarget } from "./origin";
import { forgetRunner, loadAccount, loadPrefs, loadRunner, saveAccount, savePrefs, saveRunner } from "./pairing";
import { PreviewManager } from "./preview";
import { QuickMessage } from "./quick";
import { type RunnerChild, RunnerSupervisor } from "./runner";
import { debouncedSave, loadSetupState, macSetupHost } from "./setup";
import { hydrateEnv } from "./shell-env";
import { MenuBar } from "./tray";
import { Updater } from "./updates";
import { canLetGo, createWindow, currentPage } from "./window";
import { WindowLife } from "./window-life";

// `pnpm dev` keeps its own profile (and scheme, config.ts) so it runs beside the installed app.
if (isDev) {
  app.setPath("userData", join(app.getPath("appData"), "shipwith-dev"));
  app.setAppLogsPath(join(app.getPath("home"), "Library/Logs/shipwith-dev"));
}
// Dev: SHIPWITH_REMOTE_DEBUGGING_PORT=9223 opens the window to DevTools-protocol scripts.
if (isDev && process.env.SHIPWITH_REMOTE_DEBUGGING_PORT) app.commandLine.appendSwitch("remote-debugging-port", process.env.SHIPWITH_REMOTE_DEBUGGING_PORT);

let win: BrowserWindow | null = null;
/** Where a window that was let go left off. */
let lastPage: string | undefined;
let quitting = false;
let pendingLink: string | null = null;
let runnerEnv: NodeJS.ProcessEnv = process.env;
/** Settles once runnerEnv has a login shell's PATH, last time's or a new one; only the runner waits for it, not the window. */
let envReady: Promise<void> = Promise.resolve();

// ------------------------------------------------------------------ logs

const logFile = join(app.getPath("logs"), "main.log");
function log(line: string) {
  const stamped = `${new Date().toISOString()} ${line}\n`;
  if (isDev) process.stdout.write(stamped);
  try {
    appendFileSync(logFile, stamped);
  } catch {
    // logs are best effort
  }
}
try {
  mkdirSync(app.getPath("logs"), { recursive: true });
  if (existsSync(logFile) && statSync(logFile).size > 2_000_000) writeFileSync(logFile, "");
} catch {
  // ignore
}

// ------------------------------------------------------------------ single instance, deep links

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", (_e, argv) => {
    const link = argv.find((a) => a.startsWith(`${SCHEME}://`));
    if (link) openLink(link);
    else showWindow();
  });
  app.on("open-url", (e, url) => {
    e.preventDefault();
    if (app.isReady()) openLink(url);
    else pendingLink = url;
  });
  if (isDev && process.argv[1]) app.setAsDefaultProtocolClient(SCHEME, process.execPath, [process.argv[1]]);
  else app.setAsDefaultProtocolClient(SCHEME);
  void app.whenReady().then(boot);
}

function openLink(link: string) {
  const target = deepLinkTarget(link, SCHEME, APP_URL);
  if (!target) return log(`ignored link ${link}`);
  const open = win && !win.isDestroyed();
  showWindow(target);
  if (open) void win?.loadURL(target);
}

/** A page in the app, from a notification or the menu bar. A page that's open goes there itself, so nothing on it is lost. */
function openPath(link: string) {
  const path = appPath(link, APP_URL) ?? "/app";
  const wc = win && !win.isDestroyed() ? win.webContents : null;
  showWindow(`${APP_URL}${path}`);
  if (!wc) return;
  if (!wc.isLoading() && appPath(wc.getURL(), APP_URL)) wc.send(CH.accountOnOpen, path);
  else void wc.loadURL(`${APP_URL}${path}`);
}

/** `page`: what a new window opens; one that's already there keeps its page. */
function showWindow(page?: string) {
  life.shown();
  if (app.dock && !app.dock.isVisible()) void app.dock.show();
  // A new one shows itself once it has something to show (window.ts), not an empty frame.
  if (!win || win.isDestroyed()) return void (win = makeWindow(page ?? lastPage));
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// ------------------------------------------------------------------ runner child

/** Where runner.mjs is: copied into the app (unpacked from the asar so Node's ESM loader reads a real file), or apps/cli/dist in dev. */
function runnerScript(): string {
  if (isDev) return join(app.getAppPath(), "../cli/dist/runner.mjs");
  return join(app.getAppPath().replace(/app\.asar$/, "app.asar.unpacked"), "runner/runner.mjs");
}

const runnerLog = join(app.getPath("logs"), "runner.log");
/** The runner's name: the one the web app registered it under (window.ts gives the renderer the same). */
const machineName = hostname().replace(/\.local$/, "");

function launchRunner(config: RunnerFdConfig): RunnerChild {
  const child = spawn(process.execPath, [runnerScript(), "--config-fd", "3"], {
    env: { ...runnerEnv, ELECTRON_RUN_AS_NODE: "1" },
    // stdin, stdout, stderr, the config pipe (fd 3), the IPC channel for status (fd 4).
    stdio: ["ignore", "pipe", "pipe", "pipe", "ipc"],
    // Its own process group, so stopping it also stops the agents it started.
    detached: true,
  });
  const toLog = (d: Buffer) => {
    for (const l of d.toString("utf8").split("\n")) if (l.trim()) appendFileSync(runnerLog, `${new Date().toISOString()} ${l}\n`);
  };
  child.stdout?.on("data", toLog);
  child.stderr?.on("data", toLog);
  child.on("error", (err) => log(`runner spawn error: ${err.message}`));
  // The secret goes over the pipe, never argv or env.
  const pipe = child.stdio[3] as NodeJS.WritableStream;
  pipe.end(JSON.stringify(config));
  return {
    on: (event: "message" | "exit", cb: (...a: never[]) => void) => child.on(event, cb as never),
    kill: (signal) => {
      try {
        process.kill(-child.pid!, signal);
      } catch {
        child.kill(signal);
      }
    },
    send: (m) => void (child.connected && child.send(m, () => {})), // gone meanwhile: its exit says so
  } as RunnerChild;
}

/** While an agent works, the Mac doesn't go to sleep by itself (the screen may; closing the lid still does). */
let awake: number | null = null;
function keepAwake(on: boolean) {
  if (on === (awake !== null)) return;
  if (awake === null) awake = powerSaveBlocker.start("prevent-app-suspension");
  else {
    powerSaveBlocker.stop(awake);
    awake = null;
  }
}

function broadcastRunner(s: DesktopRunnerStatus) {
  keepAwake(s.active > 0);
  menuBar?.setRunner(s);
  win?.webContents.send(CH.runnerOnStatus, s);
  if (s.state !== "starting") log(`runner ${s.state}${s.error ? `: ${s.error}` : ""}`);
}

const supervisor = new RunnerSupervisor({
  launch: launchRunner,
  onStatus: broadcastRunner,
  onRevoked: () => forgetRunner(),
  log: (line) => appendFileSync(runnerLog, `${new Date().toISOString()} ${line}\n`),
});

const runnerApi = {
  status: () => supervisor.status,
  async pair({ runnerId, secret }: { runnerId: string; secret: string }) {
    saveRunner({ apiUrl: API_URL, runnerId, secret });
    await envReady;
    await supervisor.start({ apiUrl: API_URL, runnerId, secret, name: machineName });
  },
  async unpair() {
    forgetRunner();
    await supervisor.clear();
  },
  async pause(on: boolean) {
    savePrefs({ paused: on });
    await supervisor.pause(on);
  },
};

// ------------------------------------------------------------------ the signed-in account

const account = new Account({
  apiUrl: API_URL,
  onChange: showAccount,
  onNotify: (n) => {
    // Looking at the app already: the page says it.
    if (!win?.isFocused()) notifier.show(n);
  },
  onMissed: (count) => notifier.say("missed", "While you were away", `${count} things came in from your agents.`),
  onRead: (which) => notifier.clear(which),
  onRefused: () => {
    saveAccount(API_URL, null);
    signedInChanged();
  },
});

const notifier = new Notifier({ approval: (id) => account.approval(id), decide, open: openPath });
let quick: QuickMessage | null = null;

function decide(a: Approval, answer: "approve" | "reject") {
  account.decide(a, answer).then(
    (done) => {
      if (done.status !== (answer === "approve" ? "approved" : "rejected")) notifier.say(a.id, `Already ${done.status}`, `${account.name(a.botId)}: ${a.tool.replace(/_/g, " ")}`, `/app/bot/${a.botId}`);
    },
    (err: Error) => notifier.say(a.id, "Your answer didn't go through", err.message, `/app/bot/${a.botId}`),
  );
}

function setAccount(a: DesktopAccount | null) {
  const was = account.signedIn;
  try {
    saveAccount(API_URL, a);
  } catch (err) {
    log(`couldn't keep the sign-in: ${(err as Error).message}`);
  }
  account.set(a);
  if (was !== !!a) signedInChanged();
}

function signedInChanged() {
  if (!account.signedIn) {
    quick?.forget();
    notifier.clear("all");
  }
  const wanted = account.signedIn && loadPrefs().shortcut !== false;
  if (quick && !quick.shortcut(wanted)) log("the quick message shortcut belongs to another app");
  showAccount();
}

function showAccount() {
  menuBar?.setAccount(account.signedIn ? { approvals: account.approvals.map((approval) => ({ approval, from: account.name(approval.botId) })), shortcut: loadPrefs().shortcut !== false } : null);
}

// ------------------------------------------------------------------ setting this Mac up

const loginShell = () => (process.env.SHELL?.startsWith("/") ? process.env.SHELL : userInfo().shell || "/bin/zsh");

/** Reads the login shell's PATH again, for the runner and for setup's next probe. */
async function refreshEnv(): Promise<string> {
  const hydrated = await hydrateEnv({ env: process.env, exec: shellExec, shell: loginShell() });
  runnerEnv = hydrated.env;
  if (hydrated.source === "login-shell") saveEnvCache(envFile, runnerEnv);
  log(`PATH re-read from ${hydrated.source}`);
  return hydrated.source;
}

const envFile = join(app.getPath("userData"), "shell-env.json");

/** The runner's environment at launch: last time's at once, checked against the shell while it starts. */
function readEnvAtLaunch(): Promise<void> {
  const cached = loadEnvCache(envFile, process.env);
  if (!cached) return refreshEnv().then(() => {});
  runnerEnv = cached;
  void refreshEnv().then((source) => {
    // The shell didn't answer this time: what it said last time is still the better one.
    if (source !== "login-shell") return void (runnerEnv = cached);
    if (sameVars(shellVars(cached), shellVars(runnerEnv))) return;
    log("PATH changed since last time: the runner starts again once it's idle");
    return supervisor.restartWhenIdle();
  });
  return Promise.resolve();
}

const setupFile = join(app.getPath("userData"), "setup.json");
let restartQueued = false;
const setupHost = macSetupHost({
  env: () => runnerEnv,
  shell: loginShell(),
  refreshEnv: async () => void (await refreshEnv()),
  openTerminal: openInTerminal,
  save: debouncedSave(setupFile),
  onChange: (s: SetupState) => {
    menuBar?.setSetup(s);
    win?.webContents.send(CH.setupOnState, s);
  },
  // A CLI was installed or signed in: the runner starts again (once it's idle) to report it.
  onDone(id: SetupRecipeId) {
    log(`setup: ${id} ready`);
    if (restartQueued) return;
    restartQueued = true;
    void supervisor.restartWhenIdle().finally(() => (restartQueued = false));
  },
});
const setup = new SetupEngine(setupHost, loadSetupState(setupFile));

const setupApi = {
  state: () => setup.snapshot,
  /** Asks in a native dialog (a page can't click it), then queues the steps. */
  async start(ids: SetupRecipeId[]): Promise<boolean> {
    await envReady;
    const lines = await confirmLines(ids, setupHost);
    const labels = ids.map((id) => setupRecipe(id)!.label);
    const opts = {
      type: "question" as const,
      buttons: ["Set up", "Cancel"],
      defaultId: 0,
      cancelId: 1,
      message: `Set up ${labels.join(", ")} on this Mac?`,
      detail: `${lines.join("\n\n")}\n\nIt runs on this Mac as you, and carries on with the window closed.`,
    };
    // Dev builds only (never a packaged app): SHIPWITH_DEV_SETUP_CONFIRM=yes answers for scripted tests.
    const auto = isDev && process.env.SHIPWITH_DEV_SETUP_CONFIRM === "yes";
    const r = auto ? { response: 0 } : win && !win.isDestroyed() ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts);
    if (r.response !== 0) return false;
    log(`setup: starting ${ids.join(", ")}${auto ? " (confirmed by SHIPWITH_DEV_SETUP_CONFIRM)" : ""}\n${lines.join("\n")}`);
    setup.start(ids);
    return true;
  },
  cancel: (id: SetupRecipeId) => setup.cancel(id),
};

// ------------------------------------------------------------------ boot

let menuBar: MenuBar | null = null;
let previews: PreviewManager | null = null;
let updater: Updater | null = null;

/** Lets a window that has been closed for a while go: the page is most of the app's memory. */
const life = new WindowLife({
  // Set by scripts/measure.mjs, which can't wait minutes.
  afterMs: Number(process.env.SHIPWITH_RELEASE_AFTER_MS) || undefined,
  canRelease: async () => !!win && !win.isDestroyed() && !previews?.count && (await canLetGo(win)),
  release: () => {
    if (!win || win.isDestroyed()) return;
    lastPage = currentPage(win);
    log("window let go");
    win.destroy();
  },
});

function makeWindow(page?: string): BrowserWindow {
  const w = createWindow(app.getVersion(), page);
  // Close keeps the runner online: the window hides (then goes, window-life.ts) and the app lives in the menu bar.
  w.on("close", (e) => {
    if (quitting) return;
    e.preventDefault();
    w.hide();
    app.dock?.hide();
    life.hidden();
  });
  w.on("closed", () => {
    if (win === w) win = null;
  });
  previews = new PreviewManager(w, (ev) => w.webContents.send(CH.previewOnEvent, ev));
  return w;
}

function shellExec(file: string, args: string[], timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: timeoutMs, maxBuffer: 1024 * 1024, env: process.env }, (err, stdout) => resolve(err && !stdout ? null : stdout));
  });
}

async function boot() {
  // The login shell can take seconds (a slow rc file): read it while the window loads.
  envReady = readEnvAtLaunch();
  // The socket rarely survives a sleep, and a Mac being unlocked is one about to be used.
  const wake = () => {
    supervisor.wake();
    account.wake();
  };
  powerMonitor.on("resume", wake);
  powerMonitor.on("unlock-screen", wake);

  Menu.setApplicationMenu(appMenu());
  // Opened by macOS at login: only the menu bar and the runner, no window (and none of its memory) until it's wanted.
  if (app.getLoginItemSettings().wasOpenedAtLogin && !SMOKE_TEST && !pendingLink) app.dock?.hide();
  else if (!pendingLink) win = makeWindow();

  updater = new Updater(
    (s) => {
      menuBar?.setUpdate(s);
      win?.webContents.send(CH.updatesOnState, s);
    },
    () => supervisor.stop(),
    log,
  );
  registerIpc({
    win: () => win,
    get previews() {
      return previews!;
    },
    updater,
    runner: runnerApi,
    setup: setupApi,
    setAccount,
  });
  menuBar = new MenuBar({
    open: () => showWindow(),
    pause: (on) => void runnerApi.pause(on),
    checkUpdates: () => void updater?.check(),
    installUpdate: () => void updater?.install(),
    quit: () => app.quit(),
    decide,
    openPath,
    quickMessage: () => quick?.open(),
    setShortcut: (on) => {
      savePrefs({ shortcut: on });
      signedInChanged();
    },
  });
  quick = new QuickMessage(account);
  updater.schedule();

  if (SMOKE_TEST) return smokeTest();

  account.set(loadAccount(API_URL));
  signedInChanged();

  if (pendingLink) openLink(pendingLink);
  const saved = loadRunner(API_URL);
  if (loadPrefs().paused) await supervisor.pause(true);
  await envReady;
  // Setup that was under way when the app quit carries on (each step checks first).
  setup.resume();
  if (saved) await supervisor.start({ apiUrl: API_URL, runnerId: saved.runnerId, secret: saved.secret, name: machineName });
  else broadcastRunner(supervisor.status);
}

/** `--smoke-test` (CI, on the packaged app): exit 0 once the window has painted and a runner child is alive. */
async function smokeTest() {
  const timeout = setTimeout(() => {
    log("smoke test: timed out");
    app.exit(1);
  }, 60_000);
  const shown = new Promise<void>((r) => (win!.isVisible() ? r() : win!.once("show", () => r())));
  // A credential that can't connect: the runner starts, fails to reach the server and keeps retrying.
  await envReady;
  await supervisor.start({ apiUrl: "http://127.0.0.1:9", runnerId: "smoke-test", secret: "smoke-test" });
  await shown;
  await new Promise((r) => setTimeout(r, 3000));
  const ok = supervisor.running && supervisor.status.state !== "offline";
  log(`smoke test: window shown, runner ${supervisor.status.state}${ok ? "" : " (not running)"}`);
  clearTimeout(timeout);
  await supervisor.stop();
  app.exit(ok ? 0 : 1);
}

function appMenu(): Menu {
  return Menu.buildFromTemplate([
    { role: "appMenu" },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [{ role: "reload" }, ...(isDev ? [{ role: "toggleDevTools" } as const] : []), { type: "separator" }, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" }],
    },
    { role: "windowMenu" },
  ]);
}

// ------------------------------------------------------------------ lifecycle

app.on("activate", () => showWindow());
app.on("window-all-closed", () => {
  // Stay in the menu bar.
});

// Quit waits for the runner to stop (SIGTERM, 5 s grace), so jobs end cleanly and no orphan keeps them.
app.on("before-quit", (e) => {
  quitting = true;
  if (!supervisor.running) return;
  e.preventDefault();
  void supervisor.stop().finally(() => app.quit());
});
