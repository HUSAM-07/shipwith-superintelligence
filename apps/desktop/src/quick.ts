// The quick message box: a shortcut from any app, type, Return, gone. A small native panel with its
// own page from inside the app (no network, nothing from the web), created when asked for and
// destroyed when closed, so it costs nothing in between.
import { BrowserWindow, globalShortcut, ipcMain, screen } from "electron";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { Account } from "./account";
import { CH } from "./channels";

export const SHORTCUT = "Control+Alt+Space";
const WIDTH = 620;
const HEIGHT = 168;
const MAX_TEXT = 20_000;

export class QuickMessage {
  private win: BrowserWindow | null = null;
  /** What was typed and not sent, and the id it goes out with (kept over a retry). */
  private draft = { text: "", botId: "", id: randomUUID() as string };

  constructor(private readonly account: Account) {
    const mine = (e: { sender: unknown }) => !!this.win && !this.win.isDestroyed() && e.sender === this.win.webContents;
    ipcMain.handle(CH.quickState, (e) => (mine(e) ? { bots: account.people, text: this.draft.text, botId: this.draft.botId } : null));
    ipcMain.on(CH.quickDraft, (e, text: unknown, botId: unknown) => mine(e) && this.keep(text, botId));
    ipcMain.on(CH.quickClose, (e) => mine(e) && this.close());
    ipcMain.handle(CH.quickSend, async (e, text: unknown, botId: unknown) => {
      if (!mine(e) || !this.keep(text, botId) || !this.draft.text.trim()) return "Nothing to send.";
      const sending = this.draft;
      try {
        await account.send(sending.botId, sending.text.trim(), sending.id);
      } catch (err) {
        return (err as Error).message;
      }
      // Something new may have been typed while it was on its way.
      if (this.draft === sending) this.draft = { text: "", botId: sending.botId, id: randomUUID() };
      return null;
    });
  }

  /** Takes the shortcut, or gives it back. False: another app has it. */
  shortcut(on: boolean): boolean {
    globalShortcut.unregister(SHORTCUT);
    return !on || globalShortcut.register(SHORTCUT, () => this.toggle());
  }

  toggle(): void {
    if (this.win) this.close();
    else this.open();
  }

  /** Signed out: nothing of the last person stays. */
  forget(): void {
    this.draft = { text: "", botId: "", id: randomUUID() };
    this.close();
  }

  close(): void {
    const w = this.win;
    this.win = null;
    if (w && !w.isDestroyed()) w.destroy();
  }

  open(): void {
    if (this.win) return this.win.focus();
    // On the screen being looked at, a third of the way down.
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const w = new BrowserWindow({
      width: WIDTH,
      height: HEIGHT,
      x: Math.round(area.x + (area.width - WIDTH) / 2),
      y: Math.round(area.y + area.height / 4),
      // A panel takes the keyboard without bringing the app (or its other window) forward.
      ...(process.platform === "darwin" && { type: "panel" }),
      frame: false,
      resizable: false,
      fullscreenable: false,
      minimizable: false,
      maximizable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      title: "Message an agent",
      vibrancy: "popover",
      visualEffectState: "active",
      webPreferences: { preload: join(__dirname, "quick-preload.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    this.win = w;
    w.webContents.on("will-navigate", (e) => e.preventDefault());
    w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    w.once("ready-to-show", () => w.show());
    w.on("blur", () => this.win === w && this.close());
    w.on("closed", () => this.win === w && (this.win = null));
    void w.loadFile(join(__dirname, "../assets/quick/index.html"));
  }

  /** Remembers what's in the box. A changed message is a new one; the same one sent again is a retry. */
  private keep(text: unknown, botId: unknown): boolean {
    if (typeof text !== "string" || text.length > MAX_TEXT || typeof botId !== "string" || botId.length > 200) return false;
    if (text !== this.draft.text || botId !== this.draft.botId) this.draft = { text, botId, id: randomUUID() };
    return true;
  }
}
