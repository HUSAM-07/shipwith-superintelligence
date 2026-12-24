// Questions an agent puts to the person (the ask_user tool). The app shows the question as a card
// over the composer until it's answered; Telegram, Slack and the terminal get the same words as a
// numbered list. The answer is an ordinary message, so nothing waits on it and nothing can expire.
import type { ToolCall } from "./types";
import { safeJsonParse } from "./util";

export interface AskOption {
  title: string;
  summary?: string;
  recommended?: boolean;
}

/** What an ask_user call leaves on its result, for the card. */
export interface AskData {
  kind: "ask";
  question: string;
  options: AskOption[];
}

export const ASK_MIN_OPTIONS = 2;
export const ASK_MAX_OPTIONS = 4;

/** The question an ask_user call makes, or why it can't be asked. */
export function parseAsk(args: Record<string, unknown>): AskData | { error: string } {
  const question = String(args.question ?? "").trim().slice(0, 300);
  if (!question) return { error: "question is required" };
  const seen = new Set<string>();
  const options: AskOption[] = [];
  for (const o of Array.isArray(args.options) ? args.options : []) {
    const title = String((typeof o === "string" ? o : (o as AskOption | null)?.title) ?? "").trim().slice(0, 80);
    if (!title || seen.has(title.toLowerCase())) continue;
    seen.add(title.toLowerCase());
    const { summary, recommended } = (typeof o === "object" && o ? o : {}) as AskOption;
    options.push({
      title,
      ...(typeof summary === "string" && summary.trim() ? { summary: summary.trim().slice(0, 160) } : {}),
      // One recommendation at most: two would be no advice at all.
      ...(recommended === true && !options.some((x) => x.recommended) ? { recommended: true } : {}),
    });
  }
  if (options.length < ASK_MIN_OPTIONS || options.length > ASK_MAX_OPTIONS) return { error: `Give ${ASK_MIN_OPTIONS} to ${ASK_MAX_OPTIONS} different options. For an open question, just write it as your reply.` };
  return { kind: "ask", question, options };
}

export const isAskData = (d: unknown): d is AskData => typeof d === "object" && d !== null && (d as AskData).kind === "ask" && Array.isArray((d as AskData).options);

/** The question as plain text, for places without the card. */
export const askText = (a: AskData): string =>
  [a.question, "", ...a.options.map((o, i) => `${i + 1}. ${o.title}${o.summary ? `: ${o.summary}` : ""}${o.recommended ? " (recommended)" : ""}`)].join("\n");

/** What a tool call says to the person (send_to_user, ask_user), or null for any other tool. */
export function messageToUser(call: ToolCall): string | null {
  const { name } = call.function;
  if (name !== "send_to_user" && name !== "ask_user") return null;
  const args = safeJsonParse<Record<string, unknown> | null>(call.function.arguments, null) ?? {};
  if (name === "send_to_user") return String(args.text ?? "");
  const ask = parseAsk(args);
  return "error" in ask ? null : askText(ask);
}
