import { expect, it } from "vitest";
import { weekChanges } from "./overview.logic";

const week = (over = {}) => ({ finished: 4, failed: 0, cost: 0.5, ms: 600_000, ...over });

it("says nothing without two weeks to compare", () => {
  expect(weekChanges(week(), week({ finished: 0 }))).toBeNull();
  expect(weekChanges(week({ finished: 0 }), week())).toBeNull();
});

it("calls more finished runs good, more failures bad, and cost neither", () => {
  const rows = Object.fromEntries(weekChanges(week({ finished: 6, failed: 2, cost: 1.5 }), week())!.map((r) => [r.label, r]));
  expect(rows["Runs finished"]).toMatchObject({ change: "6, up from 4", tone: "good", direction: "up" });
  expect(rows["Runs failed"]).toMatchObject({ change: "2, up from 0", tone: "bad" });
  expect(rows["Cost"]).toMatchObject({ change: "$1.50, up from $0.500", tone: "neutral" });
  expect(rows["Time working"]).toMatchObject({ change: "10 min, the same", direction: "flat" });
});

it("leaves out failures and cost when neither week had any", () => {
  expect(weekChanges(week({ cost: 0 }), week({ cost: 0 }))!.map((r) => r.label)).toEqual(["Runs finished", "Time working"]);
});
