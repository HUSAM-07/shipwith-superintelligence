// IPC handlers behind window.shipwithDesktop. Every one checks that the call comes from a frame on
// the app's own origin (a page the window was somehow pointed at gets nothing), and validates its
// arguments: the renderer is a web page, not trusted code.
import { app, type BrowserWindow, dialog, ipcMain, type IpcMainEvent, type IpcMainInvokeEvent, shell } from "electron";
import { chmodSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { isSetupRecipeId, type DesktopAccount, type DesktopRect, type SetupRecipeId } from "@shipwith/core";
import { CH } from "./channels";
import { APP_ORIGIN } from "./config";
import { isAllowedTerminalCommand, isExternalUrl, isTrustedSender } from "./origin";
import type { PreviewManager } from "./preview";
import type { Updater } from "./updates";

export interface IpcDeps {
  win: () => BrowserWindow | null;
  previews: PreviewManager;
  updater: Updater;
  runner: {
    status(): unknown;
    pair(c: { runnerId: string; secret: string }): Promise<void>;
    unpair(): Promise<void>;
    pause(on: boolean): Promise<void>;
  };
  setAccount(a: DesktopAccount | null): void;
  setup: {
    state(): unknown;
    /** Confirms natively, then queues. False: the person said no. */
    start(ids: SetupRecipeId[]): Promise<boolean>;
    cancel(id: SetupRecipeId): void;
  };
}

const CATEGORIES = ["needs_you", "updates", "scheduled"] as const;

class Untrusted extends Error {}

function trusted(e: IpcMainEvent | IpcMainInvokeEvent): boolean {
  return isTrustedSender(e.senderFrame?.url, APP_ORIGIN);
}

/** An invoke handler that refuses untrusted senders. */
function handle<A extends unknown[]>(channel: string, fn: (...args: A) => unknown) {
  ipcMain.handle(channel, (e, ...args) => {
    if (!trusted(e)) throw new Untrusted(`${channel}: not allowed from ${e.senderFrame?.url ?? "an unknown frame"}`);
    return fn(...(args as A));
  });
}

/** A fire-and-forget handler that ignores untrusted senders. */
function on<A extends unknown[]>(channel: string, fn: (...args: A) => void) {
  ipcMain.on(channel, (e, ...args) => {
    if (trusted(e)) fn(...(args as A));
  });
}

const str = (v: unknown, max = 4096): string => {
  if (typeof v !== "string" || v.length > max) throw new Error("bad argument");
  return v;
};

/** Opens Terminal.app running `command`, via a throwaway .command file (no Apple Events permission needed). */
export function openInTerminal(command: string): Promise<void> {
  const file = join(tmpdir(), `shipwith-${randomUUID()}.command`);
  writeFileSync(file, `#!/bin/zsh -l\nrm -f ${JSON.stringify(file)}\n${command}\n`);
  chmodSync(file, 0o700);
  setTimeout(() => rmSync(file, { force: true }), 60_000);
  return new Promise((resolve, reject) => execFile("/usr/bin/open", ["-a", "Terminal", file], (err) => (err ? reject(err) : resolve())));
}

export function registerIpc(d: IpcDeps): void {
  handle(CH.runnerStatus, () => d.runner.status());
  handle(CH.runnerPair, (c: unknown) => {
    const { runnerId, secret } = (c ?? {}) as { runnerId?: unknown; secret?: unknown };
    return d.runner.pair({ runnerId: str(runnerId, 200), secret: str(secret, 1000) });
  });
  handle(CH.runnerUnpair, () => d.runner.unpair());
  handle(CH.runnerPause, (on: unknown) => d.runner.pause(on === true));

  handle(CH.previewOpen, (o: unknown) => {
    const { url, bounds } = (o ?? {}) as { url?: unknown; bounds?: DesktopRect };
    return d.previews.open(str(url), bounds ?? { x: 0, y: 0, width: 0, height: 0 });
  });
  on(CH.previewSetBounds, (id: unknown, b: DesktopRect) => d.previews.setBounds(str(id, 64), b));
  on(CH.previewNavigate, (id: unknown, url: unknown) => d.previews.navigate(str(id, 64), str(url)));
  on(CH.previewReload, (id: unknown) => d.previews.reload(str(id, 64)));
  on(CH.previewBack, (id: unknown) => d.previews.back(str(id, 64)));
  on(CH.previewForward, (id: unknown) => d.previews.forward(str(id, 64)));
  on(CH.previewClose, (id: unknown) => d.previews.close(str(id, 64)));
  handle(CH.previewScreenshot, (id: unknown) => d.previews.screenshot(str(id, 64)));

  handle(CH.updatesState, () => d.updater.state);
  handle(CH.updatesCheck, () => d.updater.check());
  handle(CH.updatesDownload, () => d.updater.download());
  handle(CH.updatesInstall, () => d.updater.install());

  on(CH.accountSet, (a: unknown) => {
    if (a === null) return d.setAccount(null);
    const { token, alerts } = (a ?? {}) as { token?: unknown; alerts?: unknown };
    d.setAccount({ token: str(token, 1000), alerts: CATEGORIES.filter((c) => Array.isArray(alerts) && alerts.includes(c)) });
  });

  handle(CH.pickFolder, async () => {
    const win = d.win();
    const opts = { properties: ["openDirectory", "createDirectory"] as ("openDirectory" | "createDirectory")[] };
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    return r.canceled ? null : (r.filePaths[0] ?? null);
  });
  handle(CH.openExternal, (url: unknown) => {
    if (!isExternalUrl(str(url))) throw new Error("Only web and mail links open outside the app.");
    return shell.openExternal(url as string);
  });
  on(CH.setBadge, (n: unknown) => app.setBadgeCount(typeof n === "number" && Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0));
  handle(CH.setupState, () => d.setup.state());
  handle(CH.setupStart, (ids: unknown) => {
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > 10 || !ids.every(isSetupRecipeId)) throw new Error("bad argument");
    return d.setup.start([...new Set(ids)]);
  });
  handle(CH.setupCancel, (id: unknown) => {
    if (!isSetupRecipeId(id)) throw new Error("bad argument");
    d.setup.cancel(id);
  });
  handle(CH.openTerminal, (command: unknown) => {
    if (!isAllowedTerminalCommand(str(command, 200))) throw new Error("That command can't be opened from shipwith.");
    return openInTerminal(command as string);
  });
}
