// The one window: app.shipwith.si with no title bar (the traffic lights sit over the web sidebar,
// which leaves room for them under [data-desktop]). It never leaves the app's origin: other links
// open in the browser, and the renderer runs sandboxed with only the preload's bridge.
import { BrowserWindow, shell } from "electron";
import { hostname } from "node:os";
import { join } from "node:path";
import { ARG_PREFIX, type PreloadInfo } from "./channels";
import { APP_ORIGIN, APP_URL, CHANNEL } from "./config";
import { canNavigate, isExternalUrl } from "./origin";
import { withTimeout } from "./window-life";

const BACKGROUND = "#14161c";

function offlinePage(): string {
  const html = `<!doctype html><meta charset="utf-8"><title>shipwith</title>
<style>html{background:${BACKGROUND};color:#f4f5f7;font:15px -apple-system,system-ui;height:100%;display:grid;place-items:center;-webkit-app-region:drag}
div{text-align:center}p{color:#9aa0ab;margin:6px 0 20px}a{color:#f4f5f7;background:#0297de;padding:9px 18px;border-radius:999px;text-decoration:none;-webkit-app-region:no-drag}</style>
<div><b>Can't reach shipwith</b><p>Your runner keeps trying in the background.</p><a href="${APP_URL}/app">Try again</a></div>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

/**
 * Whether the page can go without losing anything (the web app's lib/letGo.ts answers). The offline
 * page holds nothing; a page that can't answer stays.
 */
export async function canLetGo(win: BrowserWindow): Promise<boolean> {
  const wc = win.webContents;
  if (wc.getURL().startsWith("data:")) return true;
  if (wc.isLoading() || !canNavigate(wc.getURL(), APP_ORIGIN)) return false;
  return withTimeout(wc.executeJavaScript("window.shipwithCanLetGo?.() === true"), 2000);
}

/** The page to come back to, or the app's start. */
export function currentPage(win: BrowserWindow): string {
  const url = win.webContents.getURL();
  return url.startsWith(`${APP_ORIGIN}/`) ? url : `${APP_URL}/app`;
}

export function createWindow(version: string, url = `${APP_URL}/app`): BrowserWindow {
  const info: PreloadInfo = { version, channel: CHANNEL, hostname: hostname().replace(/\.local$/, "") };
  const win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    show: false,
    title: "shipwith",
    backgroundColor: BACKGROUND,
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 16, y: 16 },
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: true,
      additionalArguments: [`${ARG_PREFIX}${encodeURIComponent(JSON.stringify(info))}`],
    },
  });

  // Google turns away sign-in from user agents that name an embedding framework.
  win.webContents.setUserAgent(win.webContents.getUserAgent().replace(/ (Electron|shipwith)\/\S+/g, ""));

  win.once("ready-to-show", () => win.show());
  win.webContents.on("will-navigate", (e) => {
    if (canNavigate(e.url, APP_ORIGIN)) return;
    e.preventDefault();
    if (isExternalUrl(e.url)) void shell.openExternal(e.url);
  });
  win.webContents.on("will-redirect", (e) => {
    if (!canNavigate(e.url, APP_ORIGIN)) e.preventDefault();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isExternalUrl(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  // No <webview>s: previews are native views the main process owns.
  win.webContents.on("will-attach-webview", (e) => e.preventDefault());
  win.webContents.on("did-fail-load", (_e, code, _desc, url, isMainFrame) => {
    // -3 is ERR_ABORTED: a navigation replaced by another, not a failure.
    if (!isMainFrame || code === -3 || url.startsWith("data:")) return;
    void win.loadURL(offlinePage());
    if (!win.isVisible()) win.show();
  });

  void win.loadURL(url);
  return win;
}
