// The signed-in person's live connection, in the app itself: what needs an answer, what to notify
// about and who to message, whether or not the window (and its page) is there. The web app hands
// over its sign-in (channels.ts accountSet); a token the server refuses is forgotten.
import type { Approval, BotSummary, DesktopAccount, Notification } from "@shipwith/core";
import { createSocket, type Socket } from "@shipwith/core/socket";

const REQUEST_MS = 20_000;
/** More than this many missed (a night's sleep) become one notification. */
const MISSED_MAX = 3;

export interface QuickBot {
  id: string;
  name: string;
}

export interface AccountOptions {
  apiUrl: string;
  /** Something the menu shows changed. */
  onChange: () => void;
  onNotify: (n: Notification) => void;
  /** Several came in while the Mac was away. */
  onMissed: (count: number) => void;
  /** These were read or answered, here or on another device. */
  onRead: (which: { ids: string[] } | "all") => void;
  /** The server refused the token. */
  onRefused: () => void;
}

export class Account {
  private who: DesktopAccount | null = null;
  private socket: Socket | null = null;
  private bots = new Map<string, BotSummary>();
  private pending = new Map<string, Approval>();
  /** Newest notification seen, so a reconnect can tell what was missed. */
  private seenAt = Date.now();
  private told = new Set<string>();

  constructor(private readonly opts: AccountOptions) {}

  get signedIn(): boolean {
    return this.who !== null;
  }

  /** Waiting for an answer, oldest first. */
  get approvals(): Approval[] {
    return [...this.pending.values()].filter((a) => a.expiresAt > Date.now()).sort((a, b) => a.createdAt - b.createdAt);
  }

  approval(id: string | undefined): Approval | undefined {
    return this.approvals.find((a) => a.id === id);
  }

  /** Who can be messaged: pinned first, then by last message, as in the sidebar. */
  get people(): QuickBot[] {
    return [...this.bots.values()]
      .filter((b) => !b.hidden)
      .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || (b.lastMessage?.at ?? 0) - (a.lastMessage?.at ?? 0))
      .map((b) => ({ id: b.id, name: b.name }));
  }

  name(botId: string): string {
    return this.bots.get(botId)?.name ?? "An agent";
  }

  set(who: DesktopAccount | null): void {
    const same = who?.token === this.who?.token;
    this.who = who;
    if (same) return;
    this.socket?.stop();
    this.socket = null;
    this.bots.clear();
    this.pending.clear();
    this.told.clear();
    this.seenAt = Date.now();
    this.opts.onChange();
    if (who) {
      this.socket = this.connect(who.token);
      this.socket.wake();
    }
  }

  /** The Mac woke up: check the connection now. */
  wake(): void {
    this.socket?.wake();
  }

  /** Answers an approval; resolves to what it became, which may be someone else's earlier answer. */
  async decide(a: Approval, decision: "approve" | "reject"): Promise<Approval> {
    const token = this.token();
    const done = await this.request<Approval>(token, "POST", `/api/approvals/${encodeURIComponent(a.botId)}/${encodeURIComponent(a.id)}`, { decision });
    if (token === this.who?.token && this.pending.delete(a.id)) this.opts.onChange();
    return done;
  }

  /** `clientId` stays the same over retries, so a message can't arrive twice. */
  async send(botId: string, text: string, clientId: string): Promise<void> {
    const token = this.token();
    if (!this.bots.has(botId)) throw new Error("That agent isn't there any more.");
    await this.request(token, "POST", `/api/bots/${encodeURIComponent(botId)}/messages`, { text, clientId, surface: "web", attachments: [] });
  }

  private token(): string {
    if (!this.who) throw new Error("Open shipwith and sign in first.");
    return this.who.token;
  }

  private async request<T>(token: string, method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${this.opts.apiUrl}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_MS),
      });
    } catch {
      throw new Error("Can't reach shipwith.");
    }
    if (res.status === 401 && token === this.who?.token) {
      this.set(null);
      this.opts.onRefused();
      throw new Error("Open shipwith and sign in again.");
    }
    const json = (await res.json().catch(() => null)) as (T & { detail?: string }) | null;
    if (!res.ok) throw new Error(json?.detail ?? `shipwith answered ${res.status}.`);
    return json as T;
  }

  private connect(token: string): Socket {
    // A replaced sign-in's late answers are dropped.
    const current = () => token === this.who?.token;
    return createSocket({
      url: async () => {
        const { ticket } = await this.request<{ ticket: string }>(token, "POST", "/api/socket-ticket", { client: "web" });
        return `${this.opts.apiUrl.replace(/^http/, "ws")}/api/realtime?ticket=${encodeURIComponent(ticket)}&client=web`;
      },
      sync: async () => {
        const [bots, approvals, feed] = await Promise.all([
          this.request<BotSummary[]>(token, "GET", "/api/bots"),
          this.request<Approval[]>(token, "GET", "/api/approvals"),
          this.request<{ items: Notification[] }>(token, "GET", "/api/notifications?limit=50"),
        ]);
        if (!current()) return;
        this.bots = new Map(bots.map((b) => [b.id, b]));
        this.pending = new Map(approvals.filter((a) => a.status === "pending").map((a) => [a.id, a]));
        this.opts.onChange();
        const missed = feed.items.filter((n) => !n.readAt && n.createdAt > this.seenAt && this.wanted(n)).reverse();
        if (missed.length > MISSED_MAX) {
          for (const n of missed) this.seen(n);
          this.opts.onMissed(missed.length);
        } else for (const n of missed) this.tell(n);
      },
      onEvent: (e) => current() && this.handle(e),
      onState: () => {},
    });
  }

  private handle(e: any): void {
    switch (e.type) {
      case "approval.requested":
        this.pending.set(e.approval.id, e.approval);
        return this.opts.onChange();
      case "approval.resolved":
        if (this.pending.delete(e.approval.id)) this.opts.onChange();
        return;
      case "bot.updated": {
        const was = this.bots.get(e.bot.id);
        if (was || e.bot.name) this.bots.set(e.bot.id, { ...was, ...e.bot });
        return;
      }
      case "bot.deleted":
        this.bots.delete(e.botId);
        for (const a of this.pending.values()) if (a.botId === e.botId) this.pending.delete(a.id);
        return this.opts.onChange();
      case "notification.created":
        if (this.wanted(e.notification)) this.tell(e.notification);
        return;
      case "notifications.read":
        return this.opts.onRead(e.all ? "all" : { ids: e.ids });
    }
  }

  private wanted(n: Notification): boolean {
    return !this.told.has(n.id) && !!this.who?.alerts.includes(n.category);
  }

  private seen(n: Notification) {
    this.told.add(n.id);
    this.seenAt = Math.max(this.seenAt, n.createdAt);
  }

  private tell(n: Notification) {
    this.seen(n);
    this.opts.onNotify(n);
  }
}
