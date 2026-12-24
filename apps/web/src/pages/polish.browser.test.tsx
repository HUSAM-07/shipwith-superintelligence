// Things the design guide promises, checked where they broke before.
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { botSummary } from "../../test/fixtures";
import { fakeApi, type FakeApi } from "../../test/fakeApi";
import { SettingsModal } from "../components/settings/SettingsModal";
import { TooltipProvider } from "../components/ui/tooltip";
import { actions, getState } from "../lib/store";
import { GroupPage } from "./AppPages";
import "../index.css";

let server: FakeApi;
beforeEach(() => {
  server = fakeApi().install();
  server.get("/api/me", { id: "acc", email: "", name: "Demo", settings: {} });
});
afterEach(() => vi.unstubAllGlobals());

it("opening settings focuses the dialog, not its first section", async () => {
  const screen = await render(
    <MemoryRouter>
      <TooltipProvider>
        <SettingsModal section="appearance" onClose={() => {}} />
      </TooltipProvider>
    </MemoryRouter>,
  );
  const dialog = screen.getByRole("dialog");
  await expect.element(dialog).toBeInTheDocument();
  await vi.waitFor(() => expect(document.activeElement).toBe(dialog.element()));
});

it("a group chat opens at its newest message and follows new ones", async () => {
  const bot = botSummary({ id: "b1", name: "Scout" });
  const msg = (i: number) => ({ id: `m${i}`, groupId: "g1", kind: "bot", botId: "b1", author: "Scout", text: `Message ${i}\n\n${"words ".repeat(60)}`, createdAt: i });
  const list = Array.from({ length: 20 }, (_, i) => msg(i));
  server.get("/api/groups/:id/messages", () => list);
  actions.upsertBot(bot);
  actions.setGroups([{ id: "g1", name: "Launch room", botIds: ["b1"], createdAt: 1 } as never]);
  const screen = await render(
    <div style={{ height: 500, display: "flex" }}>
      <MemoryRouter initialEntries={["/g/g1"]}>
        <TooltipProvider>
          <Routes>
            <Route path="/g/:id" element={<GroupPage />} />
          </Routes>
        </TooltipProvider>
      </MemoryRouter>
    </div>,
  );
  await expect.element(screen.getByText("Message 19")).toBeInTheDocument();
  const el = screen.container.querySelector<HTMLElement>(".scroll-edge")!;
  const fromEnd = () => el.scrollHeight - el.scrollTop - el.clientHeight;
  await vi.waitFor(() => expect(fromEnd()).toBeLessThan(2));
  expect(el.scrollTop).toBeGreaterThan(500);
  list.push(msg(20));
  await actions.loadGroup("g1");
  await expect.element(screen.getByText("Message 20")).toBeInTheDocument();
  await vi.waitFor(() => expect(fromEnd()).toBeLessThan(2));
  expect(getState().groupMessages.g1).toHaveLength(21);
});
