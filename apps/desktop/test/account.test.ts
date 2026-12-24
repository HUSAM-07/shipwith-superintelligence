// The app's own connection, with only fetch and the socket faked.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Approval, Notification } from "@shipwith/core";
import { Account } from "../src/account";

const approval = (id: string, over: Partial<Approval> = {}) => ({ id, botId: "b1", tool: "shell", args: {}, status: "pending", createdAt: 1, expiresAt: Date.now() + 60_000, ...over }) as Approval;
const notice = (id: string, over: Partial<Notification> = {}) => ({ id, botId: "b1", kind: "message", category: "needs_you", title: id, body: "", link: null, data: {}, createdAt: Date.now() + 1000, readAt: null, ...over }) as Notification;

class FakeSocket {
  static OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 1;
  onopen?: () => void;
  onclose?: () => void;
  onmessage?: (m: { data: string }) => void;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
    queueMicrotask(() => this.onopen?.());
  }
  send() {}
  close() {}
}
const push = (e: object) => FakeSocket.all.at(-1)!.onmessage?.({ data: JSON.stringify(e) });

let server: { bots: object[]; approvals: Approval[]; notifications: Notification[]; refuse: boolean };
let calls: { method: string; path: string; auth: string; body: any }[];
let on: { onChange: () => void; onNotify: (n: Notification) => void; onMissed: (n: number) => void; onRead: (w: unknown) => void; onRefused: () => void };
let account: Account;

beforeEach(async () => {
  FakeSocket.all = [];
  calls = [];
  server = { bots: [{ id: "b1", name: "Duck", lastMessage: { at: 1 } }, { id: "b2", name: "Heron", lastMessage: { at: 2 } }, { id: "b3", name: "Owl", pinned: true }, { id: "b4", name: "Gone", hidden: true }], approvals: [approval("a1")], notifications: [], refuse: false };
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    calls.push({ method: init.method!, path, auth: (init.headers as Record<string, string>).authorization, body: init.body && JSON.parse(String(init.body)) });
    if (server.refuse) return Response.json({ error: "unauthorized" }, { status: 401 });
    if (path === "/api/socket-ticket") return Response.json({ ticket: "t" });
    if (path === "/api/bots") return Response.json(server.bots);
    if (path === "/api/approvals") return Response.json(server.approvals);
    if (path === "/api/notifications") return Response.json({ items: server.notifications });
    if (path.startsWith("/api/approvals/")) return Response.json({ ...approval("a1"), status: "approved" });
    return Response.json({});
  });
  on = { onChange: vi.fn(), onNotify: vi.fn(), onMissed: vi.fn(), onRead: vi.fn(), onRefused: vi.fn() };
  account = new Account({ apiUrl: "http://x", ...on });
  account.set({ token: "tok", alerts: ["needs_you"] });
  await vi.waitFor(() => expect(account.people).toHaveLength(3));
});

afterEach(() => {
  account.set(null);
  vi.unstubAllGlobals();
});

it("knows who can be messaged, in the sidebar's order, and what waits for an answer", () => {
  expect(account.people.map((b) => b.name)).toEqual(["Owl", "Heron", "Duck"]);
  expect(account.approvals.map((a) => a.id)).toEqual(["a1"]);
  expect(FakeSocket.all[0].url).not.toContain("tok");
});

it("follows approvals as they come, are answered elsewhere and expire", () => {
  push({ type: "approval.requested", approval: approval("a2", { createdAt: 2 }) });
  push({ type: "approval.requested", approval: approval("a3", { expiresAt: Date.now() - 1 }) });
  expect(account.approvals.map((a) => a.id)).toEqual(["a1", "a2"]);
  push({ type: "approval.resolved", approval: approval("a1", { status: "rejected" }) });
  expect(account.approvals.map((a) => a.id)).toEqual(["a2"]);
});

it("answers an approval and takes it off the list", async () => {
  expect((await account.decide(account.approvals[0], "approve")).status).toBe("approved");
  expect(calls.at(-1)).toMatchObject({ method: "POST", path: "/api/approvals/b1/a1", auth: "Bearer tok", body: { decision: "approve" } });
  expect(account.approvals).toEqual([]);
});

it("notifies once, and only about what the person chose", () => {
  push({ type: "notification.created", notification: notice("n1") });
  push({ type: "notification.created", notification: notice("n1") });
  push({ type: "notification.created", notification: notice("n2", { category: "updates" }) });
  expect(vi.mocked(on.onNotify).mock.calls.map(([n]) => n.id)).toEqual(["n1"]);
  account.set({ token: "tok", alerts: ["updates"] }); // the same person changed their choice
  push({ type: "notification.created", notification: notice("n3", { category: "updates" }) });
  expect(on.onNotify).toHaveBeenCalledTimes(2);
  expect(FakeSocket.all).toHaveLength(1);
});

it("tells what was missed while asleep, and many as one", async () => {
  server.notifications = [notice("n2"), notice("n1"), notice("old", { createdAt: 5 }), notice("read", { readAt: 1 })];
  FakeSocket.all[0].onclose?.();
  account.wake();
  await vi.waitFor(() => expect(on.onNotify).toHaveBeenCalledTimes(2));
  server.notifications = Array.from({ length: 5 }, (_, i) => notice(`m${i}`, { createdAt: Date.now() + 5000 + i }));
  FakeSocket.all.at(-1)!.onclose?.();
  account.wake();
  await vi.waitFor(() => expect(on.onMissed).toHaveBeenCalledWith(5));
  expect(on.onNotify).toHaveBeenCalledTimes(2);
});

it("keeps nothing of one person for the next", async () => {
  server.bots = [];
  server.approvals = [];
  const old = FakeSocket.all[0];
  account.set({ token: "tok2", alerts: [] });
  expect(account.approvals).toEqual([]);
  old.onmessage?.({ data: JSON.stringify({ type: "approval.requested", approval: approval("theirs") }) });
  await vi.waitFor(() => expect(FakeSocket.all).toHaveLength(2));
  expect(account.approvals).toEqual([]);
});

it("forgets a sign-in the server refuses", async () => {
  server.refuse = true;
  await expect(account.send("b1", "hi", "c1")).rejects.toThrow("sign in again");
  expect(account.signedIn).toBe(false);
  expect(on.onRefused).toHaveBeenCalledTimes(1);
  await expect(account.send("b1", "hi", "c1")).rejects.toThrow("sign in first");
});
