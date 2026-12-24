// /app/bot/:id/context: what fills a bot's context window right now. Refetches (debounced) when the
// bot's conversation or run changes, so the map grows while it works.
import { contextWindow, modelLabel, modelVendor, type ContextMapData } from "@shipwith/core";
import { ArrowLeft, Layers } from "@/components/icons";
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ContextMap, type ContextAgent } from "../components/ContextMap";
import { Avatar } from "../components/ui";
import { api } from "../lib/api";
import { useStore } from "../lib/store";
import { Page, PageHeader } from "./AppPages";

export function ContextPage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const bots = useStore((s) => s.bots);
  const bot = bots[id];
  const [data, setData] = useState<(ContextMapData & { defaultModel: string }) | null>(null);
  const [missing, setMissing] = useState(false);
  // Anything that changes what the next call would send: new messages, run status, run steps.
  const pulse = useStore((s) => `${s.messages[id]?.length ?? 0}|${s.runs[id]?.status ?? ""}|${s.activity[id]?.at ?? 0}`);

  useEffect(() => {
    setData(null);
    setMissing(false);
  }, [id]);

  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(
      () =>
        api.context(id).then(
          (d) => !cancelled && setData(d),
          () => !cancelled && setMissing(true),
        ),
      data ? 500 : 0,
    );
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [id, pulse]); // eslint-disable-line react-hooks/exhaustive-deps

  const agents: ContextAgent[] = useMemo(
    () =>
      Object.values(bots)
        .filter((b) => !b.hidden)
        .map((b) => {
          const model = b.model || data?.defaultModel || "";
          return { id: b.id, name: b.name, modelLabel: modelLabel(model), vendor: modelVendor(model), window: contextWindow(model) };
        }),
    [bots, data?.defaultModel],
  );

  return (
    <div className="flex h-full flex-1 flex-col overflow-y-auto">
      <PageHeader
        width={1000}
        title="Context"
        sub={bot ? `What fills ${bot.name}'s next model call` : undefined}
        icon={bot ? <Avatar bot={bot} size={40} /> : <Layers size={21} strokeWidth={2.2} />}
        actions={
          <button className="btn btn-ghost h-9 max-sm:w-9 max-sm:px-0" onClick={() => navigate(`/app/bot/${id}`)} aria-label="Back to chat">
            <ArrowLeft size={15} /> <span className="hidden sm:inline">Back to chat</span>
          </button>
        }
      />
      <Page width={1000}>
        {missing ? (
          <p className="text-[14px] text-muted-foreground">Couldn't load this bot's context.</p>
        ) : !data ? (
          <p className="text-[14px] text-muted-foreground">Measuring the context…</p>
        ) : (
          <ContextMap data={data} agents={agents} agentId={id} onSelectAgent={(next) => navigate(`/app/bot/${next}/context`)} />
        )}
      </Page>
    </div>
  );
}
