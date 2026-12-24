// macOS notifications for what the account says needs telling. A click opens the page it's about;
// an approval shown in full can be answered right there.
import { Notification as Native } from "electron";
import type { Approval, Notification } from "@shipwith/core";
import { describeApproval } from "./approvals";

export interface NotifierOptions {
  approval: (id: string | undefined) => Approval | undefined;
  decide: (a: Approval, answer: "approve" | "reject") => void;
  open: (path: string) => void;
}

export class Notifier {
  /** Kept while they're up: a collected one loses its click. */
  private up = new Map<string, Native>();

  constructor(private readonly opts: NotifierOptions) {}

  show(n: Notification): void {
    const a = n.kind === "approval" ? this.opts.approval(n.data.approvalId) : undefined;
    const d = a && describeApproval(a);
    const answerable = !!d?.whole;
    this.put(
      n.id,
      new Native({
        title: n.title,
        body: answerable ? [d.title, ...d.lines].join("\n") : n.body,
        actions: answerable ? [{ type: "button", text: "Allow" }, { type: "button", text: "Don't allow" }] : [],
      }),
      n.link ?? "/app",
      (i) => a && this.opts.decide(a, i === 0 ? "approve" : "reject"),
    );
  }

  say(id: string, title: string, body: string, path = "/app"): void {
    this.put(id, new Native({ title, body }), path);
  }

  /** Read or answered elsewhere: take them down. */
  clear(which: { ids: string[] } | "all"): void {
    for (const id of which === "all" ? [...this.up.keys()] : which.ids) {
      this.up.get(id)?.close();
      this.up.delete(id);
    }
  }

  private put(id: string, native: Native, path: string, onAction?: (index: number) => void) {
    if (!Native.isSupported()) return;
    const done = (then?: () => void) => () => {
      this.up.delete(id);
      then?.();
    };
    native.on("click", done(() => this.opts.open(path)));
    native.on("action", (_e, index) => done(() => onAction?.(index))());
    native.on("close", done());
    this.up.set(id, native);
    native.show();
  }
}
