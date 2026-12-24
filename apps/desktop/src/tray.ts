// The menu bar item: the runner's state at a glance, and the app's few settings. Closing the
// window leaves this (and the runner) running.
import { app, Menu, nativeImage, Tray } from "electron";
import { join } from "node:path";
import type { Approval, DesktopRunnerStatus, DesktopUpdateState, SetupState } from "@shipwith/core";
import { describeApproval } from "./approvals";
import { SHORTCUT } from "./quick";
import { setupLabel } from "./setup";

export interface TrayActions {
  open(): void;
  pause(on: boolean): void;
  checkUpdates(): void;
  installUpdate(): void;
  quit(): void;
  decide(a: Approval, answer: "approve" | "reject"): void;
  openPath(path: string): void;
  quickMessage(): void;
  setShortcut(on: boolean): void;
}

/** What the menu shows of the account; null while signed out. */
export interface TrayAccount {
  approvals: { approval: Approval; from: string }[];
  shortcut: boolean;
}

/** Approvals listed one by one; the rest are behind "Open shipwith". */
const LISTED = 6;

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

/** Menus read & as "underline the next letter". */
const plain = (label: string) => label.replace(/&/g, "&&");

export class MenuBar {
  private tray: Tray;
  private runner: DesktopRunnerStatus = { state: "unpaired", active: 0 };
  private update: DesktopUpdateState = { state: "idle" };
  private setup: string | null = null;
  private account: TrayAccount | null = null;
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

  setAccount(a: TrayAccount | null): void {
    this.account = a;
    this.render();
  }

  setUpdate(s: DesktopUpdateState): void {
    this.update = s;
    this.render();
  }

  private approvalItem({ approval, from }: TrayAccount["approvals"][number]): Electron.MenuItemConstructorOptions {
    const d = describeApproval(approval);
    const decide = (answer: "approve" | "reject") => () => this.actions.decide(approval, answer);
    return {
      label: `${from}: ${d.title}`,
      submenu: [
        ...d.lines.map((label) => ({ label: plain(label), enabled: false })),
        ...(d.lines.length ? [{ type: "separator" as const }] : []),
        ...(d.whole ? [{ label: "Allow", click: decide("approve") }] : []),
        { label: "Don't allow", click: decide("reject") },
        { label: d.whole ? "Open in shipwith" : "Review in shipwith…", click: () => this.actions.openPath(`/app/bot/${approval.botId}`) },
      ],
    };
  }

  private render() {
    const login = app.getLoginItemSettings();
    const s = this.runner;
    const u = this.update;
    const next = JSON.stringify([runnerLabel(s), s.state, s.error, u, this.setup, login.openAtLogin, this.account]);
    if (next === this.shown) return;
    this.shown = next;
    const updateItem: Electron.MenuItemConstructorOptions =
      u.state === "ready"
        ? { label: `Restart to update to ${u.version}`, click: () => this.actions.installUpdate() }
        : u.state === "downloading"
          ? { label: `Downloading ${u.version}… ${u.percent}%`, enabled: false }
          : { label: u.state === "checking" ? "Checking for updates…" : "Check for updates", enabled: u.state !== "checking", click: () => this.actions.checkUpdates() };
    this.tray.setToolTip(`shipwith: ${runnerLabel(s).replace(/^\S+ /, "")}`);
    const waiting = this.account?.approvals ?? [];
    this.tray.setTitle(waiting.length ? ` ${waiting.length}` : "", { fontType: "monospacedDigit" });
    this.tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: runnerLabel(s), enabled: false },
        ...(s.state === "offline" && s.error ? [{ label: s.error.slice(0, 60), enabled: false }] : []),
        ...(this.setup ? [{ label: this.setup, enabled: false }] : []),
        { type: "separator" },
        ...(waiting.length ? [{ label: "Needs your answer", enabled: false }, ...waiting.slice(0, LISTED).map((w) => this.approvalItem(w)), { type: "separator" as const }] : []),
        ...(this.account ? [{ label: "Message an agent…", ...(this.account.shortcut && { accelerator: SHORTCUT, registerAccelerator: false }), click: () => this.actions.quickMessage() }] : []),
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
        ...(this.account
          ? [{ label: "Shortcut to message an agent", type: "checkbox" as const, checked: this.account.shortcut, click: (item: Electron.MenuItem) => this.actions.setShortcut(item.checked) }]
          : []),
        { type: "separator" },
        { label: "Quit shipwith", accelerator: "Command+Q", click: () => this.actions.quit() },
      ]),
    );
  }
}
