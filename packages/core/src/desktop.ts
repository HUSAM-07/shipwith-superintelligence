// The Mac app's bridge: what its preload puts on `window.shipwithDesktop` for app.shipwith.si, and
// the contract between the app and the runner child it supervises. Typed here so the web app, the
// Mac app and the CLI's runner entry agree without importing each other.
import type { NotificationCategory } from "./types";
import type { SetupState } from "./setup/engine";
import type { SetupRecipeId } from "./setup/recipes";

export interface DesktopRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The embedded runner, as the menu bar and the web app see it. `unpaired`: no credential yet;
 * `starting`: the child is up but its socket isn't; `online`: connected; `paused`: stopped on
 * purpose; `offline`: crashed or disconnected, retrying; `revoked` and `outdated` need the user.
 */
export type DesktopRunnerState = "unpaired" | "starting" | "online" | "paused" | "offline" | "revoked" | "outdated";

export interface DesktopRunnerStatus {
  state: DesktopRunnerState;
  /** Jobs and chat turns the runner holds right now. */
  active: number;
  runnerId?: string;
  /** Last error line, for `offline`. */
  error?: string;
  /** When the next restart is due (ms epoch), while `offline`. */
  retryAt?: number;
}

export type DesktopUpdateState =
  | { state: "idle" }
  | { state: "checking" }
  | { state: "available"; version: string }
  | { state: "downloading"; version: string; percent: number }
  | { state: "ready"; version: string }
  | { state: "error"; message: string };

export type DesktopPreviewEvent =
  | { type: "navigated"; id: string; url: string; title: string; canGoBack: boolean; canGoForward: boolean }
  | { type: "loading"; id: string; loading: boolean }
  | { type: "console"; id: string; level: "error" | "warning"; message: string; source: string; line: number }
  | { type: "failed"; id: string; url: string; error: string }
  | { type: "closed"; id: string };

/** Who is signed in, for what the app does without its window: notifications, approvals, quick messages. */
export interface DesktopAccount {
  token: string;
  /** The notification categories this person wants to be told about here (Settings, Notifications). */
  alerts: NotificationCategory[];
}

export interface ShipwithDesktop {
  platform: "darwin";
  version: string;
  channel: "latest" | "beta";
  /** This Mac's name, for the runner the web app registers. */
  hostname: string;
  runner: {
    status(): Promise<DesktopRunnerStatus>;
    onStatus(cb: (s: DesktopRunnerStatus) => void): () => void;
    /** Stores the secret from `POST /api/runners` (Keychain-backed) and starts the runner. */
    pair(credential: { runnerId: string; secret: string }): Promise<void>;
    /** Stops the runner and forgets its credential (sign-out). */
    unpair(): Promise<void>;
    pause(on: boolean): Promise<void>;
  };
  preview: {
    /** Opens `http://localhost:*` or `http://127.0.0.1:*` in a native view over `bounds` (CSS px, viewport). */
    open(o: { url: string; bounds: DesktopRect }): Promise<string>;
    setBounds(id: string, b: DesktopRect): void;
    navigate(id: string, url: string): void;
    reload(id: string): void;
    back(id: string): void;
    forward(id: string): void;
    close(id: string): void;
    /** PNG data URL of the view as it is now. */
    screenshot(id: string): Promise<string>;
    onEvent(cb: (e: DesktopPreviewEvent) => void): () => void;
  };
  updates: {
    state(): Promise<DesktopUpdateState>;
    check(): Promise<void>;
    download(): Promise<void>;
    install(): Promise<void>;
    onState(cb: (s: DesktopUpdateState) => void): () => void;
  };
  /** Missing in app versions before 0.2.0. */
  account?: {
    /** Null: signed out. The app keeps it encrypted (Keychain), so it works from login on, before any window opens. */
    set(a: DesktopAccount | null): void;
    /** The person clicked a notification or a menu: show this in-app path. */
    onOpen(cb: (path: string) => void): () => void;
  };
  pickFolder(): Promise<string | null>;
  openExternal(url: string): Promise<void>;
  setBadge(n: number): void;
  /** Opens Terminal.app running a sign-in command for an agent CLI (`claude`, `codex`…). */
  openTerminal(command: string): Promise<void>;
  /**
   * Sets agent CLIs up on this Mac (setup/engine.ts), in the main process, so it carries on with
   * the window closed and resumes after a restart. Missing in app versions before 0.1.3.
   */
  setup?: {
    state(): Promise<SetupState>;
    onState(cb: (s: SetupState) => void): () => void;
    /**
     * The app asks first in a native dialog (what installs, and from where), so a page can't
     * install anything without the person's click. Resolves false when they said no.
     */
    start(ids: SetupRecipeId[]): Promise<boolean>;
    cancel(id: SetupRecipeId): Promise<void>;
  };
}

/** What the Mac app writes to the runner child's fd 3 (never argv or env, which other processes can read). */
export interface RunnerFdConfig {
  apiUrl: string;
  runnerId: string;
  secret: string;
  name?: string;
  concurrency?: number;
  passEnv?: string[];
}

/** What the runner child tells its parent over the IPC channel. */
export type RunnerChildMessage = { type: "status"; online: boolean; active: number } | { type: "log"; line: string };

/** What the Mac app tells the runner child on that channel: the Mac woke up, so check the connection now. */
export type RunnerParentMessage = { type: "wake" };

/** Runner child exit codes the supervisor acts on instead of restarting. */
export const RUNNER_EXIT = {
  /** Bad or missing fd config: a bug in the app, don't loop. */
  config: 64,
  /** The server revoked this runner (close 4401): unpair. */
  revoked: 77,
  /** The server wants a newer runner (close 4426): update the app. */
  outdated: 78,
} as const;
