// Which question the Decision Card shows: the newest one an agent asked with ask_user that you
// haven't written anything after. Any reply answers it, picked or typed, here or on Telegram.
import { isAskData, type AskData } from "@shipwith/core";
import type { Entry } from "../../lib/api";

export interface PendingAsk {
  /** The tool call that asked. */
  id: string;
  ask: AskData;
}

export function pendingAsk(entries: Entry[]): PendingAsk | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.kind === "user" && (!e.wake || e.wake.kind === "user_message")) return null;
    if (e.kind === "tool_result" && isAskData(e.data)) return { id: e.toolCallId ?? e.id, ask: e.data };
  }
  return null;
}
