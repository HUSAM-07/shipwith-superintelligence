// Sending, drafts and approvals in real Chromium, through the real store and REST client.
import type { Approval } from "@shipwith/core";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { userEvent } from "vitest/browser";
import { botSummary } from "../../test/fixtures";
import { fakeApi, reply, type FakeApi } from "../../test/fakeApi";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { Entry } from "../lib/api";
import { setToken } from "../lib/api";
import { claimSession, page as nav, UNSENT_KEY, watchSession } from "../lib/session";
import { actions, getState } from "../lib/store";
import { getDraft, updateDraft } from "../lib/unsent";
import { CliApprovePage } from "../pages/AppPages";
import { ApprovalCard, ChatView, Composer } from "./Chat";

let server: FakeApi;
let n = 0;
let bot = botSummary({ id: "bot" });
const entry = (over: Partial<Entry>): Entry => ({ id: `ent_${++n}`, botId: bot.id, thread: "dm", kind: "user", role: "user", text: "", visible: true, surface: "web", createdAt: Date.now(), ...over }) as Entry;
const approval = (over: Partial<Approval> = {}): Approval => ({ id: `apr_${++n}`, botId: bot.id, runId: "r", toolCallId: "t", tool: "shell", args: { command: "ls" }, reason: "It runs a command", status: "pending", unattended: false, createdAt: Date.now(), expiresAt: Date.now() + 60_000, ...over }) as Approval;

beforeEach(() => {
  bot = botSummary({ id: `bot_${++n}`, name: "Duck" });
  actions.upsertBot(bot);
  server = fakeApi().install();
  server.get("/api/bots/:id/messages", []);
  server.get("/api/bots/:id/runs", []);
  server.get("/api/bots/:id/inbox", []);
  server.get("/api/connections", { connections: [] });
  server.get("/api/runners", []);
});
afterEach(() => vi.restoreAllMocks());

const chat = () =>
  render(
    <MemoryRouter>
      <TooltipProvider>
        <ChatView bot={bot} panelOpen={false} onTogglePanel={() => {}} onStartGroup={() => {}} />
      </TooltipProvider>
    </MemoryRouter>,
  );

it("a message that fails stays with Retry, and the retry is the same message", async () => {
  const ids: string[] = [];
  let up = false;
  server.post("/api/bots/:id/messages", (r) => {
    const b = r.body as { text: string; clientId: string };
    ids.push(b.clientId);
    return up ? { entry: entry({ text: b.text, wake: { kind: "user_message", surface: "web", at: 0, clientId: b.clientId } }), runId: null, queued: false } : reply(500, { error: "failed", detail: "The server hiccuped." });
  });
  const screen = await chat();
  await screen.getByRole("textbox").fill("hello there");
  await userEvent.keyboard("{Enter}");
  await expect.element(screen.getByText("Not sent. The server hiccuped.")).toBeInTheDocument();
  await expect.element(screen.getByText("hello there")).toBeInTheDocument();
  up = true;
  await screen.getByRole("button", { name: "Retry" }).click();
  await expect.element(screen.getByText(/Not sent/)).not.toBeInTheDocument();
  await expect.element(screen.getByText("hello there")).toBeInTheDocument();
  expect(ids).toHaveLength(2);
  expect(ids[0]).toBe(ids[1]);
  expect(getState().outbox[bot.id]).toEqual([]);
});

it("a message whose answer got lost is settled by the transcript", async () => {
  let id = "";
  server.post("/api/bots/:id/messages", (r) => ((id = (r.body as { clientId: string }).clientId), reply(502)));
  await actions.send(bot.id, "did it land?");
  expect(getState().outbox[bot.id]).toMatchObject([{ status: "failed" }]);
  server.get("/api/bots/:id/messages", () => [entry({ text: "did it land?", wake: { kind: "user_message", surface: "web", at: 0, clientId: id } })]);
  await actions.loadMessages(bot.id);
  expect(getState().outbox[bot.id]).toEqual([]);
});

it("send now interrupts the run only once the message is in", async () => {
  let ok = false;
  server.post("/api/bots/:id/messages", (r) => (ok ? { entry: entry({ text: "x" }), runId: "run_1", queued: true } : reply(500, r.body)));
  server.post("/api/bots/:id/runs/:runId/cancel", {});
  const cancels = () => server.requests.filter((r) => r.path.endsWith("/cancel")).length;
  await actions.send(bot.id, "x", [], { now: true });
  expect(cancels()).toBe(0);
  ok = true;
  await actions.send(bot.id, "x", [], { now: true });
  expect(cancels()).toBe(1);
});

it("keeps a draft per conversation, and puts it back if it couldn't be sent", async () => {
  let answer!: (ok: boolean) => void;
  const onSend = vi.fn(() => new Promise<boolean>((r) => (answer = r)));
  const composer = (key: string) => <Composer key={key} draftKey={key} placeholder="Message" onSend={onSend} />;
  const screen = await render(composer("a"));
  await screen.getByRole("textbox").fill("half a thought");
  await screen.rerender(composer("b"));
  await expect.element(screen.getByRole("textbox")).toHaveValue("");
  await screen.rerender(composer("a"));
  await expect.element(screen.getByRole("textbox")).toHaveValue("half a thought");
  await userEvent.click(screen.getByRole("button", { name: "Send" }));
  await expect.element(screen.getByRole("textbox")).toHaveValue("");
  answer(false);
  await expect.element(screen.getByRole("textbox")).toHaveValue("half a thought");
});

it("won't send without a file that failed to upload", async () => {
  const onSend = vi.fn();
  updateDraft("up", () => ({ text: "see attached", files: [{ key: "f", name: "report.pdf", progress: 40, error: "too big" }] }));
  const screen = await render(<Composer draftKey="up" allowAttachments placeholder="Message" onSend={onSend} />);
  await expect.element(screen.getByText(/Couldn't upload report.pdf/)).toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  await screen.getByRole("button", { name: "Remove report.pdf" }).click();
  await screen.getByRole("button", { name: "Send" }).click();
  expect(onSend).toHaveBeenCalledWith("see attached", [], { now: false });
  expect(getDraft("up").text).toBe("");
});

it("an approval shows what the server says, not what was clicked", async () => {
  const a = approval();
  let answer: unknown = reply(503, { error: "failed", detail: "Down for a moment." });
  server.post("/api/approvals/:bot/:id", () => answer);
  const screen = await render(<ApprovalCard approval={a} />);
  await screen.getByRole("button", { name: /^Allow/ }).click();
  await expect.element(screen.getByText(/Your answer didn't go through: Down for a moment/)).toBeInTheDocument();
  await expect.element(screen.getByText("Approved", { exact: false })).not.toBeInTheDocument();
  answer = { ...a, status: "expired" };
  await screen.getByRole("button", { name: /^Allow/ }).click();
  await expect.element(screen.getByText(/^Expired · /)).toBeInTheDocument();
});

it("a double click answers an approval once", async () => {
  const a = approval();
  server.post("/api/approvals/:bot/:id", () => ({ ...a, status: "approved" }));
  const [x, y] = await Promise.all([actions.decide(a, "approve"), actions.decide(a, "reject")]);
  expect([x.status, y.status]).toEqual(["approved", "approved"]);
  expect(server.requests).toHaveLength(1);
});

it("the CLI page only approves the code in the box", async () => {
  let slow!: (v: unknown) => void;
  server.get("/api/auth/cli/request", (r) => (r.query.get("code") === "AAAA-1111" ? new Promise((res) => (slow = res)) : reply(404)));
  const screen = await render(
    <MemoryRouter initialEntries={["/cli?code=AAAA-1111"]}>
      <Routes>
        <Route path="/cli" element={<CliApprovePage />} />
      </Routes>
    </MemoryRouter>,
  );
  await vi.waitFor(() => expect(slow).toBeTypeOf("function"));
  await screen.getByRole("textbox").fill("BBBB-2222");
  await expect.element(screen.getByText(/expired or was already used/)).toBeInTheDocument();
  slow({ host: "mac-a", platform: "darwin", ip: "", location: "", createdAt: Date.now() });
  await new Promise((r) => setTimeout(r, 50));
  await expect.element(screen.getByText("mac-a")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
});

it("another tab signing in as someone else, or out, reloads this one with nothing kept", () => {
  const go = vi.spyOn(nav, "go").mockImplementation(() => {});
  setToken("tok_a");
  expect(claimSession()).toBe(true);
  const stop = watchSession("/login");
  const changed = () => window.dispatchEvent(new StorageEvent("storage", { key: "shipwith.token" }));
  changed();
  expect(go).not.toHaveBeenCalled();
  sessionStorage.setItem(UNSENT_KEY, "{}");
  setToken("tok_b");
  changed();
  expect(go).toHaveBeenLastCalledWith("/app");
  expect(sessionStorage.getItem(UNSENT_KEY)).toBeNull();
  setToken(null);
  changed();
  expect(go).toHaveBeenLastCalledWith("/login");
  stop();
});

const question = (id = "call_ask"): Entry[] => {
  const args = { question: "Which host?", options: [{ title: "Cloudflare", recommended: true }, { title: "Vercel", summary: "What you use now" }] };
  return [
    entry({ text: "Set up hosting" }),
    entry({ kind: "tool_call", role: "assistant", toolCalls: [{ id, type: "function", function: { name: "ask_user", arguments: JSON.stringify(args) } }] }),
    entry({ kind: "tool_result", role: "tool", toolCallId: id, text: "Asked.", data: { kind: "ask", ...args } }),
  ];
};

it("an agent's question shows its options over the composer, and picking one answers it", async () => {
  server.get("/api/bots/:id/messages", question());
  const screen = await chat();
  await expect.element(screen.getByRole("option", { name: /Cloudflare/ })).toBeInTheDocument();
  server.post("/api/bots/:id/messages", (r) => ({ entry: entry({ text: (r.body as { text: string }).text }) }));
  const sent = server.next("POST", "/api/bots/:id/messages");
  await screen.getByRole("option", { name: /Vercel/ }).click();
  expect((await sent).body).toMatchObject({ text: "Vercel" });
  await expect.element(screen.getByRole("option", { name: /Cloudflare/ })).not.toBeInTheDocument();
});

it("a question you already answered doesn't come back", async () => {
  server.get("/api/bots/:id/messages", [...question(), entry({ text: "Neither, use Fly" })]);
  const screen = await chat();
  await expect.element(screen.getByText("Neither, use Fly")).toBeInTheDocument();
  await expect.element(screen.getByText("Which host?")).toBeInTheDocument();
  expect(screen.getByRole("option").elements()).toHaveLength(0);
});

it("an unread chat stays unread while something covers it", async () => {
  bot = { ...bot, unread: 2 };
  actions.upsertBot(bot);
  server.post("/api/bots/:id/read", { ok: true });
  const view = (covered: boolean) => (
    <MemoryRouter>
      <TooltipProvider>
        <ChatView bot={bot} covered={covered} panelOpen={false} onTogglePanel={() => {}} onStartGroup={() => {}} />
      </TooltipProvider>
    </MemoryRouter>
  );
  const screen = await render(view(true));
  await expect.element(screen.getByText("Say hello to Duck")).toBeInTheDocument();
  expect(getState().bots[bot.id].unread).toBe(2);
  await screen.rerender(view(false));
  await expect.poll(() => getState().bots[bot.id].unread).toBe(0);
});
