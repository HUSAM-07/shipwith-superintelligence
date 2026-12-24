// Live events and paging in the real store, with only `fetch` and the socket faked.
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { botSummary } from "../../test/fixtures";
import { fakeApi, reply, type FakeApi } from "../../test/fakeApi";
import { ChatView } from "../components/Chat";
import { TooltipProvider } from "../components/ui/tooltip";
import type { Entry } from "./api";
import { lazyPart } from "./lazy";
import { actions, getState } from "./store";

let server: FakeApi;
let n = 0;
let bot = botSummary({ id: "b" });
let push: (e: object) => void = () => {};
const entry = (over: Partial<Entry>): Entry => ({ id: `ent_${++n}`, botId: bot.id, thread: "dm", kind: "assistant", role: "assistant", text: "", visible: true, surface: "web", createdAt: 1, ...over }) as Entry;
/** `count` messages ending at `last`, oldest first. */
const page = (last: number, count: number) => Array.from({ length: count }, (_, i) => entry({ id: `${bot.id}_${last - count + 1 + i}`, seq: last - count + 1 + i, text: `m${last - count + 1 + i}` }));

class FakeSocket {
  static OPEN = 1;
  readyState = 1;
  onopen?: () => void;
  onmessage?: (m: { data: string }) => void;
  constructor() {
    push = (e) => this.onmessage?.({ data: JSON.stringify(e) });
    queueMicrotask(() => this.onopen?.());
  }
  send() {}
  close() {}
}

beforeEach(() => {
  bot = botSummary({ id: `b${++n}`, name: "Duck" });
  server = fakeApi().install();
  server.get("/api/bots/:id/messages", []);
  server.get("/api/bots/:id/runs", []);
  server.get("/api/bots/:id/inbox", []);
  server.get("/api/connections", { connections: [] });
  server.get("/api/runners", []);
  server.get("/api/me", { id: "acc", email: "", name: "", settings: {} });
  server.get("/api/projects", []);
  server.get("/api/approvals", []);
  server.get("/api/groups", []);
  server.get("/api/supabase", reply(404));
  server.get("/api/notifications", { items: [], unread: 0 });
  server.get("/api/providers", {});
  server.get("/api/bots", () => [bot]);
  server.post("/api/socket-ticket", { ticket: "t" });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function live() {
  vi.stubGlobal("WebSocket", FakeSocket);
  await actions.boot();
  await vi.waitFor(() => expect(getState().connected).toBe(true));
}

it("loads one older page at a time, keeps each message once, and stops at the first", async () => {
  server.get("/api/bots/:id/messages", (r) => (r.query.get("before") ? [...page(50, 50), ...page(51, 1)] : page(200, 150)));
  await actions.loadMessages(bot.id);
  expect(getState().history[bot.id]).toBeUndefined();
  const added = await Promise.all([actions.loadOlder(bot.id), actions.loadOlder(bot.id)]);
  expect(added).toEqual([50, 0]); // 51 was already there
  expect(getState().messages[bot.id].map((e) => e.seq)).toEqual(Array.from({ length: 200 }, (_, i) => i + 1));
  await actions.loadOlder(bot.id);
  expect(server.requests.filter((r) => r.query.get("before"))).toHaveLength(1);
});

it("a page that fails to load can be asked for again", async () => {
  server.get("/api/bots/:id/messages", (r) => (r.query.get("before") ? reply(500) : page(200, 150)));
  await actions.loadMessages(bot.id);
  expect(await actions.loadOlder(bot.id)).toBe(0);
  server.get("/api/bots/:id/messages", page(50, 50));
  expect(await actions.loadOlder(bot.id)).toBe(50);
});

it("a short chat never asks for older messages", async () => {
  server.get("/api/bots/:id/messages", page(3, 3));
  await actions.loadMessages(bot.id);
  await actions.loadOlder(bot.id);
  expect(server.requests).toHaveLength(1);
});

it("a reply streams in, the stored one replaces it, and a late draft doesn't bring it back", async () => {
  await live();
  const screen = await render(
    <MemoryRouter>
      <TooltipProvider>
        <ChatView bot={bot} panelOpen={false} onTogglePanel={() => {}} onStartGroup={() => {}} />
      </TooltipProvider>
    </MemoryRouter>,
  );
  await vi.waitFor(() => expect(getState().messages[bot.id]).toEqual([]));
  push({ type: "message.draft", botId: bot.id, id: "r:0", text: "Once upon" });
  await expect.element(screen.getByText("Once upon")).toBeInTheDocument();
  push({ type: "message", botId: bot.id, entry: entry({ text: "Once upon a time" }) });
  push({ type: "message.draft", botId: bot.id, id: "r:0", text: "Once upon" });
  await expect.element(screen.getByText("Once upon a time")).toBeInTheDocument();
  await expect.element(screen.getByText("Once upon", { exact: true })).not.toBeInTheDocument();
  // Said before a tool call: it takes the draft's place too. The next step has a draft of its own.
  push({ type: "message.draft", botId: bot.id, id: "r:1", text: "Let me look" });
  push({ type: "message", botId: bot.id, entry: entry({ kind: "tool_call", text: "Let me look.", toolCalls: [{ id: "c", type: "function", function: { name: "shell", arguments: "{}" } }] }) });
  expect(getState().drafts[bot.id]).toBeUndefined();
  push({ type: "message.draft", botId: bot.id, id: "r:2", text: "Found" });
  expect(getState().drafts[bot.id]?.text).toBe("Found");
});

it("asks for the model providers when a runner changes, not on every coding step", async () => {
  await live();
  const asked = () => server.requests.filter((r) => r.path === "/api/providers").length;
  for (let i = 0; i < 5; i++) push({ type: "coding.updated", projectId: "p", taskId: "t" });
  expect(asked()).toBe(0);
  push({ type: "runners.updated" });
  await vi.waitFor(() => expect(asked()).toBe(1));
});

it("bots read before their old sections became projects are read again", async () => {
  let reads = 0;
  server.get("/api/bots", () => [{ ...bot, section: "Work", projectId: reads++ ? "prj" : null }]);
  await live();
  expect(getState().bots[bot.id].projectId).toBe("prj");
});

it("a page that can't load says so, and Try again loads it", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  let online = false;
  const Page = lazyPart<{ name: string }>(async () => {
    if (!online) throw new TypeError("Failed to fetch dynamically imported module");
    return ({ name }) => <p>Hello {name}</p>;
  });
  const screen = await render(<Page name="Duck" />);
  await expect.element(screen.getByText("This part of the app couldn't load.")).toBeInTheDocument();
  online = true;
  await screen.getByRole("button", { name: "Try again" }).click();
  await expect.element(screen.getByText("Hello Duck")).toBeInTheDocument();
});
