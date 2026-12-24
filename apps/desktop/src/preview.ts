// Local previews: dev servers on this Mac shown in native WebContentsViews laid over the web app's
// preview panel (the renderer sends the panel's rect, and again on every resize). Each view is
// sandboxed on its own `persist:preview` session, so a dev server's cookies and storage never mix
// with the app's, and it may only browse localhost; other links open in the browser.
import { type BrowserWindow, type Rectangle, session, shell, WebContentsView } from "electron";
import { randomUUID } from "node:crypto";
import type { DesktopPreviewEvent, DesktopRect } from "@shipwith/core";
import { isExternalUrl, isPreviewUrl } from "./origin";

const PARTITION = "persist:preview";
const MAX_VIEWS = 4;

function clampRect(b: DesktopRect, zoom: number): Rectangle {
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.round(v * zoom)) : 0);
  return { x: n(b?.x), y: n(b?.y), width: n(b?.width), height: n(b?.height) };
}

export class PreviewManager {
  private views = new Map<string, WebContentsView>();

  constructor(
    private readonly win: BrowserWindow,
    private readonly emit: (e: DesktopPreviewEvent) => void,
  ) {
    const s = session.fromPartition(PARTITION);
    // A dev server gets no camera, microphone, notifications or the like through us.
    s.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
    s.setPermissionCheckHandler(() => false);
    // The app reloading or navigating forgets its panels; their views go with them.
    win.webContents.on("did-navigate", () => this.closeAll());
    win.webContents.on("render-process-gone", () => this.closeAll());
  }

  async open(url: string, bounds: DesktopRect): Promise<string> {
    if (!isPreviewUrl(url)) throw new Error("Previews open http://localhost or 127.0.0.1 only.");
    if (this.views.size >= MAX_VIEWS) throw new Error(`At most ${MAX_VIEWS} previews at once.`);
    const id = randomUUID();
    const view = new WebContentsView({ webPreferences: { partition: PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false } });
    const wc = view.webContents;
    this.views.set(id, view);
    this.win.contentView.addChildView(view);
    this.setBounds(id, bounds);

    const navigated = () => this.emit({ type: "navigated", id, url: wc.getURL(), title: wc.getTitle(), canGoBack: wc.navigationHistory.canGoBack(), canGoForward: wc.navigationHistory.canGoForward() });
    wc.on("did-navigate", navigated);
    wc.on("did-navigate-in-page", navigated);
    wc.on("page-title-updated", navigated);
    wc.on("did-start-loading", () => this.emit({ type: "loading", id, loading: true }));
    wc.on("did-stop-loading", () => this.emit({ type: "loading", id, loading: false }));
    wc.on("did-fail-load", (_e, code, desc, failedUrl, isMainFrame) => {
      if (isMainFrame && code !== -3) this.emit({ type: "failed", id, url: failedUrl, error: desc });
    });
    wc.on("console-message", (e) => {
      if (e.level === "error" || e.level === "warning") this.emit({ type: "console", id, level: e.level, message: e.message.slice(0, 4000), source: e.sourceId, line: e.lineNumber });
    });
    wc.on("will-navigate", (e) => {
      if (isPreviewUrl(e.url)) return;
      e.preventDefault();
      if (isExternalUrl(e.url)) void shell.openExternal(e.url);
    });
    wc.setWindowOpenHandler(({ url: next }) => {
      if (isPreviewUrl(next)) void wc.loadURL(next);
      else if (isExternalUrl(next)) void shell.openExternal(next);
      return { action: "deny" };
    });
    wc.on("will-attach-webview", (e) => e.preventDefault());
    wc.on("render-process-gone", () => this.emit({ type: "failed", id, url: wc.getURL(), error: "The preview crashed." }));

    wc.loadURL(url).catch(() => {}); // did-fail-load reports it
    return id;
  }

  get count(): number {
    return this.views.size;
  }

  setBounds(id: string, b: DesktopRect): void {
    this.views.get(id)?.setBounds(clampRect(b, this.win.webContents.getZoomFactor()));
  }

  navigate(id: string, url: string): void {
    if (isPreviewUrl(url)) this.views.get(id)?.webContents.loadURL(url).catch(() => {});
  }

  reload(id: string): void {
    this.views.get(id)?.webContents.reload();
  }

  back(id: string): void {
    this.views.get(id)?.webContents.navigationHistory.goBack();
  }

  forward(id: string): void {
    this.views.get(id)?.webContents.navigationHistory.goForward();
  }

  async screenshot(id: string): Promise<string> {
    const view = this.views.get(id);
    if (!view) throw new Error("No such preview.");
    return (await view.webContents.capturePage()).toDataURL();
  }

  close(id: string): void {
    const view = this.views.get(id);
    if (!view) return;
    this.views.delete(id);
    this.win.contentView.removeChildView(view);
    view.webContents.close();
    this.emit({ type: "closed", id });
  }

  closeAll(): void {
    for (const id of [...this.views.keys()]) this.close(id);
  }
}
