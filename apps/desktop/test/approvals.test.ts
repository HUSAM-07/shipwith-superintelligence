import { expect, it } from "vitest";
import type { Approval } from "@shipwith/core";
import { describeApproval } from "../src/approvals";

const ask = (args: Approval["args"]) => describeApproval({ tool: "gmail_send", args } as Approval);

it("shows what's asked, and says it's all there", () => {
  expect(ask({ to: "a@b.test", cc: null, count: 2 })).toEqual({ title: "gmail send", lines: ["to: a@b.test", "cc: null", "count: 2"], whole: true });
});

it.each([
  ["a long value", { command: `ls ${"x".repeat(200)}; rm -rf ~` }],
  ["many lines", { command: "ls\nrm -rf ~" }],
  ["text that reorders itself", { file: "a\u202etxt.exe" }],
  ["more than fits", Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`k${i}`, i]))],
  ["a large object", { body: { text: "y".repeat(200) } }],
])("doesn't call %s whole", (_, args) => {
  const d = ask(args);
  expect(d.whole).toBe(false);
  expect(d.lines.length).toBeLessThanOrEqual(8);
  expect(d.lines.every((l) => l.length <= 90 && !/[\n\u202e]/.test(l))).toBe(true);
});
