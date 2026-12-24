import { expect, it } from "vitest";
import type { StatusView } from "../../lib/connections.logic";
import { onboarding } from "./onboarding.logic";

const view = (kind: StatusView["kind"], tone: StatusView["tone"] = "quiet"): StatusView => ({ kind, tone, headline: "", detail: "", action: null });

it("asks a new account, and only a working connection or a skip ends it", () => {
  expect(onboarding(null, null)).toEqual({ step: null, open: false }); // not loaded yet
  expect(onboarding(null, [])).toEqual({ step: null, open: true });
  expect(onboarding("connecting", [])).toEqual({ step: "connecting", open: true }); // picked a source, then backed out
  expect(onboarding("connecting", [view("key_rejected", "error")]).open).toBe(true);
  expect(onboarding("connecting", [view("checking", "pending")]).open).toBe(false);
  expect(onboarding("connecting", [view("ok")])).toEqual({ step: "done", open: false });
  expect(onboarding("skipped", [])).toEqual({ step: "skipped", open: false });
  expect(onboarding("done", [view("signed_out", "error")]).open).toBe(false); // broke later: the chat says so
});
it("doesn't interrupt an account whose only connection needs attention", () => expect(onboarding(null, [view("signed_out", "error")]).open).toBe(false));
