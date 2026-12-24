// The preview panel's empty state: what's listening on the computer, and previews opened before.
import { Clock, Monitor, TriangleAlert } from "@/components/icons";
import type { PreviewServer, PreviewServers } from "../../lib/api";
import { previewLabel, type PreviewTarget } from "../../lib/preview";

export function ServerCards({ servers, recent, onOpen }: { servers: PreviewServers | null; recent: PreviewTarget[]; onOpen: (t: PreviewTarget) => void }) {
  const listening = servers?.servers ?? [];
  const ports = new Set(listening.map((s) => s.port));
  const past = recent.filter((r) => !ports.has(r.port) || r.path !== "/");
  return (
    <div className="mx-auto flex w-full max-w-[520px] flex-col gap-6 px-4 py-8">
      <div className="text-center">
        <div className="mx-auto mb-3 flex size-12 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
          <Monitor size={22} />
        </div>
        <h3 className="text-[16px] font-medium tracking-[-0.01em]">No preview yet</h3>
        <p className="mt-1 text-[13.5px] text-muted-foreground">{intro(servers)}</p>
      </div>
      {listening.length > 0 && (
        <section aria-label="Servers">
          <h4 className="mb-2 px-1 text-[12px] font-medium text-muted-foreground">Servers</h4>
          <div className="grid gap-2">
            {listening.map((s) => (
              <ServerCard key={s.port} server={s} onOpen={() => onOpen({ port: s.port, path: "/" })} />
            ))}
          </div>
        </section>
      )}
      {past.length > 0 && (
        <section aria-label="Recent">
          <h4 className="mb-2 px-1 text-[12px] font-medium text-muted-foreground">Recent</h4>
          <div className="grid gap-2">
            {past.map((r) => (
              <button
                key={`${r.port}${r.path}`}
                className="flex items-center gap-3 rounded-xl bg-card px-3.5 py-2.5 text-left shadow-card transition-colors hover:bg-muted"
                onClick={() => onOpen(r)}
              >
                <Clock size={15} className="shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate font-mono text-[12.5px]">{previewLabel(r)}</span>
                {!ports.has(r.port) && <span className="shrink-0 text-[11.5px] text-tertiary">Not running</span>}
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function intro(servers: PreviewServers | null): string {
  if (!servers) return "Looking for running servers…";
  if (servers.state === "sleeping") return "The computer is asleep. Ask an agent to start a dev server, or type a port above.";
  if (servers.state === "unavailable") return "Previews need the cloud computer, which this server doesn't have.";
  return servers.servers.length ? "Pick a running server, or type a port above." : "Run a dev server on the computer, or type a port above.";
}

function ServerCard({ server: s, onOpen }: { server: PreviewServer; onOpen: () => void }) {
  return (
    <button className="flex items-center gap-3 rounded-xl bg-card px-3.5 py-3 text-left shadow-card transition-colors hover:bg-muted" onClick={onOpen}>
      <span className={`size-2 shrink-0 rounded-full ${s.reachable ? "bg-success" : "bg-warning"}`} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13.5px] font-medium">
          {s.process ?? "Server"} <span className="text-muted-foreground">· {s.port}</span>
        </span>
        <span className="block truncate font-mono text-[11.5px] text-muted-foreground">{s.cwd ?? `localhost:${s.port}`}</span>
      </span>
      {s.reachable ? (
        <span className="shrink-0 rounded-full bg-success-subtle px-2 py-0.5 text-[11.5px] font-medium">Listening</span>
      ) : (
        <span className="flex shrink-0 items-center gap-1 rounded-full bg-warning-subtle px-2 py-0.5 text-[11.5px] font-medium" title="It listens on 127.0.0.1 only. Restart it bound to 0.0.0.0.">
          <TriangleAlert size={12} weight="bold" className="text-warning" /> Loopback only
        </span>
      )}
    </button>
  );
}
