// The side panel's overview: what the agent is, how full its context is, what it's connected to,
// the code changes in its project, and its latest runs. Each card folds; the panel remembers which.
import { STAGE_LABELS, type BotSummary, type CodingTask, type ContextMapData, type RunRecord } from "@shipwith/core";
import { RUN_DOT } from "../lib/tones";
import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ChevronRight, ExternalLink, GitPullRequest } from "@/components/icons";
import { ChangeSummary, type MetricChange } from "@/components/agents-ui/components/change-summary/change-summary";
import { cn } from "@/lib/utils";
import { PERMISSIONS } from "./chat/ComposerTools";
import { IntegrationTile } from "./IntegrationLogo";
import { api } from "../lib/api";
import { useAppConnections, type AppId, type Connection } from "../lib/connections";
import { useStore } from "../lib/store";
import { weekChanges } from "./overview.logic";
import { timeAgo } from "./ui";

const FOLDED_KEY = "shipwith.panel.folded";
const readFolded = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(FOLDED_KEY) ?? "[]");
  } catch {
    return [];
  }
};

function Card({ id, title, summary, tone, action, children }: { id: string; title: string; summary?: ReactNode; tone?: "attention"; action?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(() => !readFolded().includes(id));
  const toggle = () => {
    setOpen(!open);
    try {
      const rest = readFolded().filter((x) => x !== id);
      localStorage.setItem(FOLDED_KEY, JSON.stringify(open ? [...rest, id] : rest));
    } catch {
      /* private mode: the fold just isn't remembered */
    }
  };
  return (
    <section className="rounded-xl bg-card shadow-card">
      <button type="button" aria-expanded={open} onClick={toggle} className="flex h-10 w-full items-center gap-2 px-3 text-left">
        <ChevronRight size={12} weight="bold" className={cn("shrink-0 text-muted-foreground transition-transform duration-150", open && "rotate-90")} />
        <span className="text-[13px] font-medium">{title}</span>
        <span className={cn("ml-auto truncate text-[12px]", tone === "attention" ? "text-destructive" : "text-muted-foreground")}>{summary}</span>
      </button>
      <div className={cn("grid transition-[grid-template-rows] duration-200 ease-out", open ? "grid-rows-[1fr]" : "grid-rows-[0fr]")}>
        <div className="overflow-hidden" inert={!open}>
          <div className="px-3 pb-3 text-[12.5px]">{children}</div>
          {action && <div className="border-t border-border px-3 py-2 text-[12.5px]">{action}</div>}
        </div>
      </div>
    </section>
  );
}

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex items-baseline gap-3 py-1">
    <span className="w-24 shrink-0 text-muted-foreground">{label}</span>
    <span className="min-w-0 flex-1 truncate">{children}</span>
  </div>
);

const fmtTokens = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k` : String(n));

const CONNECTORS: { id: AppId; name: string; tile: Parameters<typeof IntegrationTile>[0]["name"] }[] = [
  { id: "openrouter", name: "OpenRouter", tile: "openrouter" },
  { id: "google", name: "Google", tile: "google" },
  { id: "supabase", name: "Supabase", tile: "supabase" },
  { id: "github", name: "GitHub", tile: "github" },
  { id: "agents", name: "Coding agents", tile: "claude" },
  { id: "cloudflare", name: "Cloudflare", tile: "cloudflare" },
  { id: "vercel", name: "Vercel", tile: "vercel" },
  { id: "telegram", name: "Telegram", tile: "telegram" },
  { id: "slack", name: "Slack", tile: "slack" },
];

const LIVE_STAGES = new Set<CodingTask["stage"]>(["drafting_spec", "spec_review", "implementing", "pr_review", "merged", "deploying"]);

export function BotOverview({ bot, onTab }: { bot: BotSummary; onTab: (tab: "Profile" | "Runs") => void }) {
  const live = useStore((s) => s.runs[bot.id]?.status);
  const [ctx, setCtx] = useState<(ContextMapData & { defaultModel: string }) | null>(null);
  const [runs, setRuns] = useState<RunRecord[] | null>(null);
  const [tasks, setTasks] = useState<CodingTask[] | null>(null);
  const [week, setWeek] = useState<MetricChange[] | null>(null);
  const connections = useAppConnections();

  useEffect(() => {
    api.context(bot.id).then(setCtx, () => setCtx(null));
    api.runs(bot.id, 3).then(setRuns, () => setRuns([]));
    api.weeks(bot.id).then((w) => setWeek(weekChanges(w.current, w.previous)), () => setWeek(null));
  }, [bot.id, live]);
  useEffect(() => {
    if (!bot.projectId) return setTasks(null);
    api.projectCoding(bot.projectId).then((r) => setTasks(r.tasks), () => setTasks(null));
  }, [bot.projectId]);

  const pct = ctx ? Math.min(100, Math.round((ctx.used / Math.max(1, ctx.window)) * 100)) : null;
  const linked = CONNECTORS.filter((c) => connections[c.id] && connections[c.id] !== "off");
  const attention = linked.filter((c) => connections[c.id] === "attention").length;
  const open = tasks?.filter((t) => LIVE_STAGES.has(t.stage)) ?? [];
  const permission = PERMISSIONS[bot.permission ?? "auto"];

  return (
    <div className="space-y-2.5">
      <Card id="agent" title="Agent" summary={ctx?.modelLabel} action={<button className="-my-1.5 rounded-md px-1.5 py-1.5 text-muted-foreground hover:bg-muted hover:text-foreground" onClick={() => onTab("Profile")}>Edit profile →</button>}>
        <Row label="Model">{ctx ? `${ctx.modelLabel}${bot.model ? "" : " (default)"}` : "…"}</Row>
        <Row label="Permission">
          {permission.label} <span className="text-muted-foreground">· {permission.sub.toLowerCase()}</span>
        </Row>
        <Row label="Wakes">{bot.heartbeatMinutes ? `Every ${bot.heartbeatMinutes} min` : "When messaged"}</Row>
        <Row label="Time zone">{bot.timezone}</Row>
      </Card>

      {week && <ChangeSummary title="This week" period="against the 7 days before" changes={week} />}

      <Card id="context" title="Context" summary={pct === null ? undefined : `${pct}%`} action={<Link className="text-muted-foreground hover:text-foreground" to={`/app/bot/${bot.id}/context`}>Open the context map →</Link>}>
        {ctx ? (
          <>
            <div className="relative h-1.5 overflow-hidden rounded-full bg-muted" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? 0} aria-label="Context used">
              <div className="h-full rounded-full bg-primary transition-[width] duration-300" style={{ width: `${pct}%` }} />
              {ctx.compactAt > 0 && <span className="absolute inset-y-0 w-px bg-foreground/40" style={{ left: `${Math.min(100, (ctx.compactAt / ctx.window) * 100)}%` }} title="Compacts here" />}
            </div>
            <div className="mt-2 flex justify-between text-muted-foreground">
              <span>
                {fmtTokens(ctx.used)} of {fmtTokens(ctx.window)} tokens
              </span>
              {ctx.compactAt > 0 && <span>compacts at {fmtTokens(ctx.compactAt)}</span>}
            </div>
          </>
        ) : (
          <div className="h-8 animate-pulse rounded-md bg-muted" />
        )}
      </Card>

      <Card
        id="connectors"
        title="Connectors"
        summary={attention ? `${attention} to reconnect` : `${linked.length} connected`}
        tone={attention ? "attention" : undefined}
        action={
          <Link className="text-muted-foreground hover:text-foreground" to="/app/settings/marketplace">
            Manage in the Marketplace →
          </Link>
        }
      >
        {linked.length ? (
          <ul className="space-y-0.5">
            {linked.map((c) => (
              <li key={c.id}>
                <Link to={`/app/settings/marketplace/${c.id}`} className="-mx-1.5 flex items-center gap-2.5 rounded-md px-1.5 py-1 hover:bg-accent">
                  <IntegrationTile name={c.tile} size={22} />
                  <span className="flex-1">{c.name}</span>
                  <ConnectionDot state={connections[c.id]!} />
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground">Nothing connected yet. Connect apps so the agent can work in them.</p>
        )}
      </Card>

      {bot.projectId && tasks && (
        <Card
          id="changes"
          title="Changes"
          summary={open.length ? `${open.length} in progress` : `${tasks.length} total`}
          action={
            <Link className="text-muted-foreground hover:text-foreground" to={`/app/project/${bot.projectId}?tab=Ship`}>
              Open Ship →
            </Link>
          }
        >
          {tasks.length ? (
            <ul className="space-y-0.5">
              {(open.length ? open : tasks).slice(0, 4).map((t) => (
                <li key={t.id} className="flex items-center gap-2 py-1">
                  <GitPullRequest size={13} className="shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">{t.title}</span>
                  {t.prUrl ? (
                    <a className="flex shrink-0 items-center gap-1 text-muted-foreground hover:text-foreground" href={t.prUrl} target="_blank" rel="noreferrer">
                      #{t.prNumber} <ExternalLink size={11} />
                    </a>
                  ) : (
                    <span className="shrink-0 text-muted-foreground">{STAGE_LABELS[t.stage]}</span>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted-foreground">No code changes in this project yet.</p>
          )}
        </Card>
      )}

      <Card id="runs" title="Runs" summary={runs?.[0] ? timeAgo(runs[0].startedAt) : undefined} action={<button className="-my-1.5 rounded-md px-1.5 py-1.5 text-muted-foreground hover:bg-muted hover:text-foreground" onClick={() => onTab("Runs")}>All runs →</button>}>
        {runs?.length ? (
          <ul className="space-y-0.5">
            {runs.map((r) => (
              <li key={r.id}>
                <Link to={`/app/bot/${bot.id}/run/${r.id}`} className="-mx-1.5 flex items-center gap-2 rounded-md px-1.5 py-1 hover:bg-accent">
                  <span className={cn("size-1.5 shrink-0 rounded-full", RUN_DOT[r.status] ?? "bg-muted-foreground")} />
                  <span className="capitalize">{r.status.replace("_", " ")}</span>
                  <span className="truncate text-muted-foreground">· {r.primaryKind.replace("_", " ")}</span>
                  <span className="ml-auto shrink-0 text-muted-foreground tabular-nums">${r.usage.cost.toFixed(3)}</span>
                </Link>
              </li>
            ))}
          </ul>
        ) : runs ? (
          <p className="text-muted-foreground">No runs yet.</p>
        ) : (
          <div className="h-8 animate-pulse rounded-md bg-muted" />
        )}
      </Card>
    </div>
  );
}

function ConnectionDot({ state }: { state: Connection }) {
  return state === "attention" ? <span className="text-[11.5px] text-destructive">Reconnect</span> : <span className="size-1.5 rounded-full bg-success" aria-label="Connected" />;
}
