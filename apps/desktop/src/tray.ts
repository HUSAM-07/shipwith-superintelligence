// The menu bar item: the runner's state at a glance, and the app's few settings. Closing the
// window leaves this (and the runner) running.
import { app, Menu, nativeImage, Tray } from "electron";
import { join } from "node:path";
import type { DesktopRunnerStatus, DesktopUpdateState, SetupState } from "@shipwith/core";
import { setupLabel } from "./setup";

export interface TrayActions {
  open(): void;
  pause(on: boolean): void;
  checkUpdates(): void;
  installUpdate(): void;
  quit(): void;
}

export function runnerLabel(s: DesktopRunnerStatus): string {
  switch (s.state) {
    case "online":
      return `● Online${s.active ? ` · ${s.active} ${s.active === 1 ? "job" : "jobs"}` : ""}`;
    case "starting":
      return "○ Connecting…";
    case "paused":
      return "○ Paused";
    case "unpaired":
      return "○ Not set up: open shipwith to use this Mac";
    case "revoked":
      return "⚠ Removed from shipwith";
    case "outdated":
      return "⚠ Update needed";
    default:
      return "⚠ Offline";
  }
}

export class MenuBar {
  private tray: Tray;
  private runner: DesktopRunnerStatus = { state: "unpaired", active: 0 };
  private update: DesktopUpdateState = { state: "idle" };
  private setup: string | null = null;
  /** What the menu shows now, so a status that changes nothing doesn't rebuild it (or close it under the pointer). */
  private shown = "";

  constructor(private readonly actions: TrayActions) {
    const icon = nativeImage.createFromPath(join(__dirname, "../assets/trayTemplate.png"));
    icon.setTemplateImage(true);
    this.tray = new Tray(icon);
    this.render();
  }

  setRunner(s: DesktopRunnerStatus): void {
    this.runner = s;
    this.render();
  }

  setSetup(s: SetupState): void {
    const next = setupLabel(s);
    if (next === this.setup) return;
    this.setup = next;
    this.render();
  }

  setUpdate(s: DesktopUpdateState): void {
    this.update = s;
    this.render();
  }

  private render() {
    const login = app.getLoginItemSettings();
    const s = this.runner;
    const u = this.update;
    const next = JSON.stringify([runnerLabel(s), s.state, s.error, u, this.setup, login.openAtLogin]);
    if (next === this.shown) return;
    this.shown = next;
    const updateItem: Electron.MenuItemConstructorOptions =
      u.state === "ready"
        ? { label: `Restart to update to ${u.version}`, click: () => this.actions.installUpdate() }
        : u.state === "downloading"
          ? { label: `Downloading ${u.version}… ${u.percent}%`, enabled: false }
          : { label: u.state === "checking" ? "Checking for updates…" : "Check for updates", enabled: u.state !== "checking", click: () => this.actions.checkUpdates() };
    this.tray.setToolTip(`shipwith: ${runnerLabel(s).replace(/^\S+ /, "")}`);
    this.tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: runnerLabel(s), enabled: false },
        ...(s.state === "offline" && s.error ? [{ label: s.error.slice(0, 60), enabled: false }] : []),
        ...(this.setup ? [{ label: this.setup, enabled: false }] : []),
        { type: "separator" },
        { label: "Open shipwith", click: () => this.actions.open() },
        s.state === "paused"
          ? { label: "Resume runner", click: () => this.actions.pause(false) }
          : { label: "Pause runner", enabled: s.state !== "unpaired" && s.state !== "revoked", click: () => this.actions.pause(true) },
        { type: "separator" },
        updateItem,
        {
          label: "Launch at login",
          type: "checkbox",
          checked: login.openAtLogin,
          click: (item) => {
            app.setLoginItemSettings({ openAtLogin: item.checked });
            this.render();
          },
        },
        { type: "separator" },
        { label: "Quit shipwith", accelerator: "Command+Q", click: () => this.actions.quit() },
      ]),
    );
  }
}
