// IPC channel names, shared by the preload and the main process.
export const CH = {
  runnerStatus: "runner:status",
  runnerPair: "runner:pair",
  runnerUnpair: "runner:unpair",
  runnerPause: "runner:pause",
  runnerOnStatus: "runner:on-status",
  previewOpen: "preview:open",
  previewSetBounds: "preview:set-bounds",
  previewNavigate: "preview:navigate",
  previewReload: "preview:reload",
  previewBack: "preview:back",
  previewForward: "preview:forward",
  previewClose: "preview:close",
  previewScreenshot: "preview:screenshot",
  previewOnEvent: "preview:on-event",
  updatesState: "updates:state",
  updatesCheck: "updates:check",
  updatesDownload: "updates:download",
  updatesInstall: "updates:install",
  updatesOnState: "updates:on-state",
  accountSet: "account:set",
  accountOnOpen: "account:on-open",
  quickState: "quick:state",
  quickSend: "quick:send",
  quickDraft: "quick:draft",
  quickClose: "quick:close",
  pickFolder: "app:pick-folder",
  openExternal: "app:open-external",
  setBadge: "app:set-badge",
  openTerminal: "app:open-terminal",
  setupState: "setup:state",
  setupStart: "setup:start",
  setupCancel: "setup:cancel",
  setupOnState: "setup:on-state",
} as const;

/** Passed to the preload with `additionalArguments`, since a sandboxed preload can't ask `app`. */
export const ARG_PREFIX = "--shipwith-desktop=";
export interface PreloadInfo {
  version: string;
  channel: "latest" | "beta";
  hostname: string;
}
