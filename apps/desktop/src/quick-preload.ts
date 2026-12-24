// The quick message box's bridge (quick.ts checks that calls come from its window).
import { contextBridge, ipcRenderer } from "electron";
import { CH } from "./channels";

contextBridge.exposeInMainWorld("quick", {
  state: () => ipcRenderer.invoke(CH.quickState),
  /** Null once it's sent, else what went wrong. */
  send: (text: string, botId: string) => ipcRenderer.invoke(CH.quickSend, text, botId),
  draft: (text: string, botId: string) => ipcRenderer.send(CH.quickDraft, text, botId),
  close: () => ipcRenderer.send(CH.quickClose),
});
