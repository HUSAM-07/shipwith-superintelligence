// The models a run went through, drawn only when it had to leave one (a usage limit, a sign-out):
// agentsUI's Fallback Chain. Live under the working agent, and in the run's receipt afterwards.
import { isRunActive, type RunHop, type RunRecord } from "@shipwith/core";
import { FallbackChain } from "@/components/agents-ui/components/fallback-chain/fallback-chain";
import { peekModels, useConnections } from "../../lib/connections";
import { DriverMark } from "../connect/ConnectionMark";
import { chainOf, failoverNotice } from "./RunStatus.logic";

export function RunChain({ run }: { run: RunRecord }) {
  return run.failovers?.length ? <Chain run={run} hops={run.failovers} /> : null;
}

function Chain({ run, hops }: { run: RunRecord; hops: RunHop[] }) {
  const { connections } = useConnections();
  const conns = connections ?? [];
  const models = (id: string) => peekModels(id).data;
  const last = hops[hops.length - 1];
  return (
    <FallbackChain
      title={isRunActive(run) ? "Switched model" : "Models this run used"}
      aria-label={failoverNotice(last, conns, models)}
      attempts={chainOf(run, conns, models).map(({ driverId, ...a }) => ({ ...a, logo: driverId ? <DriverMark driverId={driverId} size={16} /> : undefined }))}
    />
  );
}
