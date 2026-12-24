// An email an agent wants to send, shown as AffectUI's Email Draft (components/ui/email-draft-clean.tsx,
// MIT, adapted to our tokens). While it waits for approval you can send or decline it; afterwards it
// folds to a receipt. The text is the agent's exactly: approving can't change it, so it isn't editable.
import type { Approval, ToolCall } from "@shipwith/core";
import { EmailDraft } from "@/components/ui/email-draft-clean";
import type { Entry } from "@/lib/api";
import { actions, toast } from "@/lib/store";

function args(c: ToolCall): { to?: string; subject?: string; body?: string; cc?: string } {
  try {
    return JSON.parse(c.function.arguments || "{}");
  } catch {
    return {};
  }
}

/** "jonas.weber@northwind.io" → "Jonas Weber" (all the card has to go on). */
const nameFrom = (addr: string) =>
  addr
    .replace(/@.*/, "")
    .split(/[._-]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(" ");

export function EmailCard({ call, result, approval, agent }: { call: ToolCall; result?: Entry; approval?: Approval; agent: string }) {
  const a = args(call);
  const to = (a.to ?? "").split(",")[0].trim();
  const pending = approval?.status === "pending";
  // The result has the last word; until it's in, what the approval became.
  const declined = result ? /rejected|denied|expired|not executed/i.test(result.text) : !!approval && !pending && approval.status !== "approved";
  const settled = !!result || (!!approval && !pending);
  /** The card moves on only if the server says this answer is what happened. */
  const answer = async (a: "approve" | "reject") => {
    if (!approval || !pending) throw new Error("not waiting for an answer");
    const r = await actions.decide(approval, a).catch((err: Error) => {
      toast(`Couldn't send your answer: ${err.message}`, "err");
      throw err;
    });
    if (r.status !== (a === "approve" ? "approved" : "rejected")) throw new Error(r.status);
  };
  return (
    <EmailDraft
      className="max-w-[520px]"
      reference="Gmail"
      status={pending ? "Needs your approval" : declined ? "Not sent" : settled ? "Sent" : "Waiting"}
      account={a.subject ?? "(no subject)"}
      amount=""
      agent={agent}
      contacts={[{ name: nameFrom(to), email: to }]}
      attachment={null}
      tones={[{ id: "agent", label: "As written", body: () => a.body ?? "" }]}
      link={null}
      editable={false}
      undoable={false}
      initialPhase={settled ? (declined ? "discarded" : "sent") : "draft"}
      sendLabel="Approve & send"
      discardLabel="Don't send"
      onSend={() => answer("approve")}
      onDiscard={() => answer("reject")}
    />
  );
}
