// The Files page in real Chromium, through the real REST client.
import type { StoredFile } from "@shipwith/core";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { userEvent } from "vitest/browser";
import { botSummary, project } from "../../test/fixtures";
import { fakeApi, reply, type FakeApi } from "../../test/fakeApi";
import { ConfirmHost } from "../components/Confirm";
import { actions, board } from "../lib/store";
import { getDraft } from "../lib/unsent";
import { FilesPage } from "./FilesPage";

let server: FakeApi;
let files: StoredFile[];
const file = (id: string, over: Partial<StoredFile> = {}): StoredFile => ({ id, name: `${id}.pdf`, url: `/files/${id}`, mime: "application/pdf", size: 2048, kind: "file", projectId: null, botId: null, createdAt: Date.now(), ...over }) as StoredFile;

beforeEach(async () => {
  files = [file("brief", { projectId: "p1" }), file("notes")];
  server = fakeApi().install();
  server.get("/api/files", () => ({ files, more: false }));
  server.get("/api/projects", [project("p1", "Launch")]);
  await board.loadProjects();
});
afterEach(() => vi.restoreAllMocks());

const page = (at = "/app/files") =>
  render(
    <MemoryRouter initialEntries={[at]}>
      <Routes>
        <Route path="/app/files" element={<FilesPage onNewProject={() => {}} />} />
        <Route path="/app/files/:folder" element={<FilesPage onNewProject={() => {}} />} />
        <Route path="/app/bot/:id" element={<p>The chat</p>} />
      </Routes>
      <ConfirmHost />
    </MemoryRouter>,
  );

it("opens a project's folder and shows only its files", async () => {
  const screen = await page();
  await expect.element(screen.getByRole("link", { name: "Download notes.pdf" })).toBeInTheDocument();
  await screen.getByRole("link", { name: /Launch/ }).click();
  await expect.element(screen.getByRole("heading", { name: "Launch" })).toBeInTheDocument();
  await expect.element(screen.getByRole("link", { name: "Download brief.pdf" })).toBeInTheDocument();
  await expect.element(screen.getByRole("link", { name: "Download notes.pdf" })).not.toBeInTheDocument();
});

it("asks before deleting, and keeps the file when you say no", async () => {
  let deleted = 0;
  server.delete("/api/files/:id", () => (deleted++, { ok: true }));
  const screen = await page();
  const ask = async () => {
    await screen.getByRole("button", { name: "More for notes.pdf" }).click();
    await screen.getByRole("menuitem", { name: "Delete…" }).click();
  };
  await ask();
  await screen.getByRole("button", { name: "Cancel" }).click();
  expect(deleted).toBe(0);
  await expect.element(screen.getByRole("alertdialog")).not.toBeInTheDocument();
  await ask();
  await screen.getByRole("button", { name: "Delete file" }).click();
  await expect.element(screen.getByRole("link", { name: "Download notes.pdf" })).not.toBeInTheDocument();
  expect(deleted).toBe(1);
});

it("renames, and Escape leaves the name alone", async () => {
  const names: unknown[] = [];
  server.patch("/api/files/:id", (r) => (names.push(r.body), { ...file("notes"), ...(r.body as object) }));
  const screen = await page();
  const edit = async () => {
    await screen.getByRole("button", { name: /^More for/ }).nth(1).click();
    await screen.getByRole("menuitem", { name: "Rename" }).click();
    const box = screen.getByRole("textbox", { name: "File name" });
    await expect.element(box).toHaveFocus();
    return box;
  };
  const box = await edit();
  await box.fill("other.pdf");
  await userEvent.keyboard("{Escape}");
  expect(names).toEqual([]);
  await (await edit()).fill("plan.pdf");
  await userEvent.keyboard("{Enter}");
  await expect.element(screen.getByRole("link", { name: "Download plan.pdf" })).toBeInTheDocument();
  expect(names).toEqual([{ name: "plan.pdf" }]);
});

it("starts a chat with a file attached", async () => {
  actions.upsertBot(botSummary({ id: "bot_files", name: "Scout" }));
  const screen = await page();
  await screen.getByRole("button", { name: "More for notes.pdf" }).click();
  await screen.getByRole("menuitem", { name: "Use in a chat" }).click();
  await screen.getByRole("menuitem", { name: "Scout" }).click();
  await expect.element(screen.getByText("The chat")).toBeInTheDocument();
  expect(getDraft("bot:bot_files").files.map((f) => f.name)).toEqual(["notes.pdf"]);
});

it("says when it can't load, and loads on Try again", async () => {
  let up = false;
  server.get("/api/files", () => (up ? { files, more: false } : reply(500, { error: "The server is having trouble" })));
  const screen = await page();
  await expect.element(screen.getByText("Couldn't load your files")).toBeInTheDocument();
  up = true;
  await screen.getByRole("button", { name: "Try again" }).click();
  await expect.element(screen.getByRole("link", { name: "Download notes.pdf" })).toBeInTheDocument();
});
