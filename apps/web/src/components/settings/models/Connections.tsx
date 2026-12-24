// Settings → Models → Connections (03-connect-ux.md §2): the list beside the selected connection's
// detail where there's room, stacked with a back button where there isn't (a container query, so
// it follows the settings panel's width rather than the window's).
import { useMemo, useState } from "react";
import { ArrowLeft, Plus, RefreshCw, Wrench } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { api, type ConnectionView } from "../../../lib/api";
import { connectionsStore, useConnections, useThisRunnerId } from "../../../lib/connections";
import { hostLabel, statusView, usageBars } from "../../../lib/connections.logic";
import { toast } from "../../../lib/store";
import { ConnectionTile } from "../../connect/ConnectionMark";
import { canSetUp, openMachineSetup } from "../../MachineSetup";
import { ConnectionDetail } from "./ConnectionDetail";
import { ago, StatusDot, UsageBars } from "./parts";

export function Connections({ selectedId, go }: { selectedId: string | null; go: (path: string) => void }) {
  const { connections, runners, checkedAt, error } = useConnections();
  const thisRunnerId = useThisRunnerId();
  const [checking, setChecking] = useState(false);
  const now = Date.now();
  const list = connections ?? [];
  // Wide: the first connection's detail shows until one is picked. Narrow: only a picked one.
  const selected = list.find((c) => c.id === selectedId) ?? null;
  const shown = selected ?? list[0] ?? null;

  const header = (
    <div className="flex items-center gap-2">
      <Button size="sm" onClick={() => go("/app/settings/models/new")}>
        <Plus /> Add connection
      </Button>
      {canSetUp && (
        <Button size="sm" variant="outline" onClick={() => openMachineSetup()}>
          <Wrench /> Set up this Mac
        </Button>
      )}
      <Button
        size="sm"
        variant="ghost"
        className="ml-auto text-muted-foreground"
        disabled={checking || !list.length}
        onClick={async () => {
          setChecking(true);
          await connectionsStore.checkAll();
          setChecking(false);
        }}
      >
        <RefreshCw className={cn(checking && "animate-spin")} /> {checking ? "Checking…" : ago(checkedAt, now)}
      </Button>
    </div>
  );

  if (connections === null) {
    return (
      <div className="space-y-4">
        {header}
        {error ? <p className="text-[13.5px] text-destructive">{error}</p> : <div className="h-40 animate-pulse rounded-2xl bg-card" />}
      </div>
    );
  }

  if (!list.length) {
    return (
      <div className="space-y-4">
        {header}
        <div className="rounded-2xl bg-card px-6 py-10 text-center">
          <p className="text-[15px] font-medium">Connect your intelligence</p>
          <p className="mx-auto mt-1 max-w-sm text-[13px] text-muted-foreground">Your Claude or ChatGPT plan through your own Mac, or an API key. Your agents, specs and reviews run on what you connect here.</p>
          <Button className="mt-4" onClick={() => go("/app/settings/models/new")}>
            <Plus /> Add connection
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="@container space-y-4">
      <div className={cn(selected && "hidden @2xl:block")}>{header}</div>
      <div className="grid grid-cols-1 gap-5 @2xl:grid-cols-[17rem_1fr]">
        <ul aria-label="Connections" className={cn("space-y-1", selected && "hidden @2xl:block")}>
          {list.map((c) => (
            <ConnectionRow key={c.id} c={c} active={c.id === shown?.id} runners={runners} thisRunnerId={thisRunnerId} now={now} onOpen={() => go(`/app/settings/models/${c.id}`)} />
          ))}
        </ul>
        {shown && (
          <div className={cn("min-w-0", !selected && "hidden @2xl:block")}>
            {selected && (
              <button type="button" onClick={() => go("/app/settings/models")} className="mb-3 -ml-1 flex items-center gap-1 rounded-lg px-1 py-0.5 text-[13px] text-muted-foreground hover:text-foreground @2xl:hidden">
                <ArrowLeft size={14} /> Connections
              </button>
            )}
            <ConnectionDetail key={shown.id} connection={shown} go={go} />
          </div>
        )}
      </div>
    </div>
  );
}

function ConnectionRow({ c, active, runners, thisRunnerId, now, onOpen }: { c: ConnectionView; active: boolean; runners: ReturnType<typeof useConnections>["runners"]; thisRunnerId: string | null; now: number; onOpen: () => void }) {
  const v = useMemo(() => statusView(c, { runners, now, thisRunnerId }), [c, runners, now, thisRunnerId]);
  const bars = c.family === "agent" ? usageBars(c.status) : [];
  const toggle = async (on: boolean) => {
    try {
      connectionsStore.upsert((await api.updateConnection(c.id, { disabled: !on })).connection);
    } catch (e) {
      toast((e as Error).message, "err");
    }
  };
  return (
    <li className={cn("group relative flex items-start gap-3 rounded-2xl px-3 py-2.5 transition-colors", active ? "bg-accent" : "hover:bg-muted")}>
      <button type="button" onClick={onOpen} aria-current={active ? "true" : undefined} className="absolute inset-0 rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label={`${c.label}: ${v.headline}`} />
      <ConnectionTile driverId={c.driverId} color={c.color} size={34} className={cn(c.disabled && "opacity-50")} />
      <div className="pointer-events-none min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className={cn("truncate text-[14px] font-medium", c.disabled && "text-muted-foreground")}>{c.label}</span>
          <StatusDot tone={v.tone} />
        </div>
        <div className="truncate text-[12.5px] text-muted-foreground">
          {v.headline}
          {v.detail ? ` · ${v.detail}` : ""}
        </div>
        <span className="block truncate text-[12px] text-tertiary">{hostLabel(c, runners, thisRunnerId)}</span>
        {bars.length > 0 && (
          <div className="mt-1.5 max-w-40">
            <UsageBars bars={bars} now={now} />
          </div>
        )}
      </div>
      <Switch className="relative mt-1" checked={!c.disabled} onCheckedChange={toggle} aria-label={c.disabled ? `Turn on ${c.label}` : `Turn off ${c.label}`} />
    </li>
  );
}
