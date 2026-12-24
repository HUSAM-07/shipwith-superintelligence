// The bridge app.shipwith.si sees as `window.shipwithDesktop` (typed in @shipwith/core desktop.ts).
// Sandboxed: this file is bundled into one CommonJS file with only `electron` external, because a
// sandboxed preload can't require anything else. It forwards calls; the main process checks the
// sender's origin and validates every argument.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type { ShipwithDesktop } from "@shipwith/core";
import { ARG_PREFIX, CH, type PreloadInfo } from "./channels";

const info: PreloadInfo = JSON.parse(decodeURIComponent(process.argv.find((a) => a.startsWith(ARG_PREFIX))?.slice(ARG_PREFIX.length) ?? "%7B%7D"));

/** Subscribes to a push channel; returns the unsubscribe function. */
function listen<T>(channel: string, cb: (value: T) => void): () => void {
  const handler = (_: IpcRendererEvent, value: T) => cb(value);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.off(channel, handler);
}

const bridge: ShipwithDesktop = {
  platform: "darwin",
  version: info.version,
  channel: info.channel,
  hostname: info.hostname,
  runner: {
    status: () => ipcRenderer.invoke(CH.runnerStatus),
    onStatus: (cb) => listen(CH.runnerOnStatus, cb),
    pair: (credential) => ipcRenderer.invoke(CH.runnerPair, credential),
    unpair: () => ipcRenderer.invoke(CH.runnerUnpair),
    pause: (on) => ipcRenderer.invoke(CH.runnerPause, on),
  },
  preview: {
    open: (o) => ipcRenderer.invoke(CH.previewOpen, o),
    setBounds: (id, b) => ipcRenderer.send(CH.previewSetBounds, id, b),
    navigate: (id, url) => ipcRenderer.send(CH.previewNavigate, id, url),
    reload: (id) => ipcRenderer.send(CH.previewReload, id),
    back: (id) => ipcRenderer.send(CH.previewBack, id),
    forward: (id) => ipcRenderer.send(CH.previewForward, id),
    close: (id) => ipcRenderer.send(CH.previewClose, id),
    screenshot: (id) => ipcRenderer.invoke(CH.previewScreenshot, id),
    onEvent: (cb) => listen(CH.previewOnEvent, cb),
  },
  updates: {
    state: () => ipcRenderer.invoke(CH.updatesState),
    check: () => ipcRenderer.invoke(CH.updatesCheck),
    download: () => ipcRenderer.invoke(CH.updatesDownload),
    install: () => ipcRenderer.invoke(CH.updatesInstall),
    onState: (cb) => listen(CH.updatesOnState, cb),
  },
  account: {
    set: (a) => ipcRenderer.send(CH.accountSet, a),
    onOpen: (cb) => listen(CH.accountOnOpen, cb),
  },
  pickFolder: () => ipcRenderer.invoke(CH.pickFolder),
  openExternal: (url) => ipcRenderer.invoke(CH.openExternal, url),
  setBadge: (n) => ipcRenderer.send(CH.setBadge, n),
  openTerminal: (command) => ipcRenderer.invoke(CH.openTerminal, command),
  setup: {
    state: () => ipcRenderer.invoke(CH.setupState),
    onState: (cb) => listen(CH.setupOnState, cb),
    start: (ids) => ipcRenderer.invoke(CH.setupStart, ids),
    cancel: (id) => ipcRenderer.invoke(CH.setupCancel, id),
  },
};

contextBridge.exposeInMainWorld("shipwithDesktop", bridge);
