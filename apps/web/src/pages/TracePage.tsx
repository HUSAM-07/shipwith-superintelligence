// /app/bot/:id/run/:runId: one run's trace. Loads it once, then live span events from the
// realtime socket keep it growing while the run is active.
import { Activity, ArrowLeft } from "@/components/icons";
import { useNavigate, useParams } from "react-router-dom";
import { TraceWaterfall } from "../components/TraceWaterfall";
import { useTrace } from "../components/widgets";
import { Avatar } from "../components/ui";
import { useStore } from "../lib/store";
import { Page, PageHeader } from "./AppPages";

export function TracePage() {
  const { id = "", runId = "" } = useParams();
  const navigate = useNavigate();
  const bot = useStore((s) => s.bots[id]);
  const { run, spans, status, now, loading, missing, title: runTitle } = useTrace(id, runId);
  const title = runTitle || bot?.name || "Run";

  return (
    <div className="flex h-full flex-1 flex-col overflow-y-auto">
      <PageHeader
        width={1000}
        title="Trace"
        sub={run ? `${bot?.name ?? "Bot"} · ${new Date(run.startedAt).toLocaleString()}` : undefined}
        icon={bot ? <Avatar bot={bot} size={40} /> : <Activity size={21} strokeWidth={2.2} />}
        actions={
          <button className="btn btn-ghost h-9 max-sm:w-9 max-sm:px-0" onClick={() => navigate(`/app/bot/${id}`)} aria-label="Back to chat">
            <ArrowLeft size={15} /> <span className="hidden sm:inline">Back to chat</span>
          </button>
        }
      />
      <Page width={1000}>
        {missing ? (
          <p className="text-[14px] text-muted-foreground">This run isn't available. Traces are kept for a bot's latest 200 runs.</p>
        ) : loading ? (
          <p className="text-[14px] text-muted-foreground">Loading the trace…</p>
        ) : spans.length === 0 ? (
          <p className="text-[14px] text-muted-foreground">This run finished before traces were recorded, so there's nothing to show yet. New runs get a full trace.</p>
        ) : (
          <TraceWaterfall title={title} status={status} spans={spans} now={now} />
        )}
      </Page>
    </div>
  );
}
