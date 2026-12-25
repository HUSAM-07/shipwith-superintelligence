import { useState } from "react";
import { ArrowRight, Check } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

const examples = [
  { name: "Inbox", brief: "Flag the emails that need a reply by morning.", reply: "Two need you. I drafted replies to both." },
  { name: "Code", brief: "Review the latest pull request while I’m away.", reply: "I found a missing retry and left a review on the PR." },
  { name: "Research", brief: "Catch me up on this week’s release notes.", reply: "Your brief is ready, with three changes worth a look." },
] as const;

/** A local sample of the handoff, with no account, network calls or real tasks. */
export function HandoffDemo() {
  const [sent, setSent] = useState(false);
  return (
    <Tabs defaultValue="Inbox" onValueChange={() => setSent(false)} className="handoff">
      <div className="handoff-head">
        <span className="inline-flex items-center gap-2"><span aria-hidden className="size-1.5 rounded-full bg-brand" /> Try a handoff</span>
        <TabsList aria-label="Example task" variant="line" className="gap-0 p-0">
          {examples.map(({ name }) => (
            <TabsTrigger key={name} value={name} className="handoff-tab">{name}</TabsTrigger>
          ))}
        </TabsList>
      </div>
      {examples.map(({ name, brief, reply }) => (
        <TabsContent key={name} value={name} className="handoff-body">
          <div aria-live="polite" aria-atomic="true" className="min-w-0">
            <div className="handoff-label">{sent ? "Agent reply" : "Your brief"}</div>
            <p key={String(sent)} className="handoff-message">{sent ? reply : brief}</p>
          </div>
          <Button type="button" variant="secondary" size="sm" onClick={() => setSent(!sent)} className="handoff-action">
            {sent ? <><Check size={14} /> Reset</> : <>Run example <ArrowRight size={14} /></>}
          </Button>
        </TabsContent>
      ))}
    </Tabs>
  );
}
