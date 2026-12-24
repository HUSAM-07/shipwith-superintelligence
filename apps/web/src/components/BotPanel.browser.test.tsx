// An agent's memory in its panel: what you change is saved, and a save that fails loses nothing.
import type { MemoryItem } from "@shipwith/core";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { botSummary } from "../../test/fixtures";
import { fakeApi, reply, type FakeApi } from "../../test/fakeApi";
import { TooltipProvider } from "@/components/ui/tooltip";
import { actions } from "../lib/store";
import { BotPanel } from "./BotPanel";

const bot = botSummary({ id: "bot_mem", name: "Duck" });
const memory = (id: string, content: string): MemoryItem => ({ id, scope: "core", content, tags: [], botId: bot.id, createdAt: Date.now() });
let server: FakeApi;

beforeEach(() => {
  actions.upsertBot(bot);
  server = fakeApi().install();
  server.get("/api/bots/:id/memory", [memory("m1", "Prefers short answers")]);
});
afterEach(() => vi.restoreAllMocks());

const panel = () =>
  render(
    <MemoryRouter>
      <TooltipProvider>
        <BotPanel bot={bot} onClose={() => {}} initialTab="Memory" />
      </TooltipProvider>
    </MemoryRouter>,
  );

it("edits and forgets, with no switches it can't honour", async () => {
  server.patch("/api/bots/:id/memory/:mid", (r) => memory("m1", (r.body as { content: string }).content));
  server.delete("/api/bots/:id/memory/:mid", { ok: true });
  const screen = await panel();
  await screen.getByRole("button", { name: /^Edit “Prefers/ }).click();
  await screen.getByRole("textbox", { name: "Edit memory" }).fill("Prefers long answers");
  const saved = server.next("PATCH", "/api/bots/:id/memory/:mid");
  await screen.getByRole("button", { name: "Save", exact: true }).first().click();
  expect((await saved).body).toEqual({ content: "Prefers long answers" });
  expect(screen.getByRole("switch").elements()).toHaveLength(0);
  expect(screen.getByRole("button", { name: /^Pause/ }).elements()).toHaveLength(0);
  const gone = server.next("DELETE", "/api/bots/:id/memory/:mid");
  await screen.getByRole("button", { name: /^Forget “Prefers long/ }).click();
  expect((await gone).params.mid).toBe("m1");
  await expect.element(screen.getByRole("button", { name: "Undo" })).toBeInTheDocument();
});

it("keeps what you wrote when it can't be saved, and saves it on Try again", async () => {
  let up = false;
  server.post("/api/bots/:id/memory", () => (up ? memory("m2", "Ships on Fridays") : reply(500, { error: "Down" })));
  const screen = await panel();
  await screen.getByRole("button", { name: "New memory" }).click();
  await screen.getByRole("textbox", { name: "New memory" }).fill("Ships on Fridays");
  await screen.getByRole("button", { name: "Save", exact: true }).click();
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Not saved: “Ships on Fridays”");
  up = true;
  await screen.getByRole("button", { name: "Try again" }).click();
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Forget “Ships on Fridays”" })).toBeInTheDocument();
});
