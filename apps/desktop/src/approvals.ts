// What an approval says in a menu or a notification. Allow is only offered there when all of it
// fits: nobody should say yes to something they were shown half of.
import type { Approval } from "@shipwith/core";

const LINE = 90;
const LINES = 8;

const text = (v: unknown): string => (typeof v === "string" ? v : (JSON.stringify(v) ?? ""));

export function describeApproval(a: Approval): { title: string; lines: string[]; whole: boolean } {
  const lines: string[] = [];
  let whole = true;
  for (const [k, v] of Object.entries(a.args)) {
    // Line breaks and control characters could hide or rearrange what's shown.
    const raw = text(v);
    const line = `${k}: ${raw}`;
    if (line.length > LINE || /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/.test(line)) whole = false;
    lines.push(clip(line.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]+/g, " ")));
  }
  if (lines.length > LINES) whole = false;
  return { title: a.tool.replace(/_/g, " "), lines: lines.slice(0, LINES), whole };
}

const clip = (s: string): string => (s.length > LINE ? `${s.slice(0, LINE - 1)}…` : s);
