// A project's Ship tab: spec → PR → deploy. Write what you want (attach the docs it should follow),
// review the spec the agent writes, approve it, review the PR it opens, merge on GitHub, and it
// ships. The agent is the user's own Claude Code or Codex, on their machine or in the cloud.
import { DEPLOY_LABELS, DRIVER_LABELS, STAGE_LABELS, type AgentEvent, type AgentHost, type CodingEvent, type CodingStage, type CodingTask, type DeployKind, type DriverId, type Project, type ProjectCoding, type Repo } from "@shipwith/core";
import { AlertTriangle, Ban, Check, Cloud, ExternalLink, FileText, GitPullRequest, Laptop, Loader2, Maximize2, Paperclip, Pencil, RotateCcw, Rocket, Settings2, Terminal, X } from "@/components/icons";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, ApiError, type CodingSetup } from "../../lib/api";
import { onCodingEvent, toast } from "../../lib/store";
import { Modal } from "../controls";
import { Markdown } from "../Markdown";
import { Field, Segmented, timeAgo } from "../ui";
import { GithubIcon } from "@/components/Brand";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { RolesEditor } from "../settings/models/RolesEditor";

// The editor (TipTap) loads when a spec is first opened.
const SpecWorkspace = lazy(() => import("./spec/SpecWorkspace").then((m) => ({ default: m.SpecWorkspace })));

const CARD = "rounded-xl bg-card shadow-card";
const ACTIVE: CodingStage[] = ["drafting_spec", "implementing", "deploying", "merged"];

/** The four lanes the stages fall into. */
const LANES: { key: string; label: string; stages: CodingStage[]; icon: typeof FileText }[] = [
  { key: "spec", label: "Spec", stages: ["drafting_spec", "spec_review"], icon: FileText },
  { key: "build", label: "Build", stages: ["implementing"], icon: Terminal },
  { key: "review", label: "PR review", stages: ["pr_review"], icon: GitPullRequest },
  { key: "live", label: "Shipped", stages: ["merged", "deploying", "deployed"], icon: Rocket },
];

function useRun() {
  const [busy, setBusy] = useState("");
  const run = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      toast((e as Error).message, "err");
    } finally {
      setBusy("");
    }
  };
  return { busy, run };
}

export function ShipTab({ project }: { project: Project }) {
  const [coding, setCoding] = useState<ProjectCoding | null>(null);
  const [tasks, setTasks] = useState<CodingTask[]>([]);
  const [setup, setSetup] = useState<CodingSetup | null>(null);
  const [editing, setEditing] = useState(false);
  const [modalTask, setOpen] = useState<string | null>(null);
  const [pipeline, setPipeline] = useState<"v1" | "v2">("v1");
  const navigate = useNavigate();
  /** v2 tasks have their own page; v1 tasks open in the modal. */
  const open = (id: string) => (tasks.find((t) => t.id === id)?.pipeline === "v2" ? navigate(`/app/project/${project.id}/task/${id}`) : setOpen(id));

  const load = () =>
    api.projectCoding(project.id).then((r) => {
      setCoding(r.coding);
      setTasks(r.tasks);
      setPipeline(r.pipeline === "v2" ? "v2" : "v1");
    });
  useEffect(() => {
    load().catch((e) => toast((e as Error).message, "err"));
    api.codingSetup().then(setSetup).catch(() => {});
    return onCodingEvent((e) => {
      if (e.type === "resynced" || (e.type === "coding.updated" && e.projectId === project.id)) load().catch(() => {});
      if (e.type === "runners.updated" || e.type === "resynced") api.codingSetup().then(setSetup).catch(() => {});
    });
  }, [project.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!coding || !setup) return <div className="h-[360px] animate-pulse rounded-2xl bg-muted" />;
  const ready = !!(coding.repo && coding.agent);
  const stopped = tasks.filter((t) => t.stage === "failed" || t.stage === "cancelled");

  return (
    <div className="space-y-5">
      {ready ? <SetupSummary coding={coding} setup={setup} onEdit={() => setEditing(true)} /> : <SetupIntro setup={setup} onSetUp={() => setEditing(true)} />}
      {ready && <PipelineToggle projectId={project.id} value={pipeline} onChange={setPipeline} />}
      {ready && pipeline === "v2" && <ProjectRoles projectId={project.id} />}
      {ready && <NewSpec project={project} setup={setup} onCreated={(t) => (t.pipeline === "v2" ? navigate(`/app/project/${project.id}/task/${t.id}`) : (setTasks((x) => [t, ...x]), setOpen(t.id)))} />}
      {ready && tasks.length > 0 && (
        <div className="@container">
          <div className="grid gap-3 @3xl:grid-cols-4">
            {LANES.map((lane) => {
              const items = tasks.filter((t) => lane.stages.includes(t.stage));
              return (
                <section key={lane.key} className="min-w-0 rounded-2xl bg-muted/70 p-2.5 inset-ring inset-ring-border">
                  <h3 className="flex items-center gap-1.5 px-1.5 pb-2 text-[13px] font-semibold text-foreground-2">
                    <lane.icon size={14} strokeWidth={2.3} /> {lane.label}
                    <span className="ml-auto text-[12px] font-medium text-muted-foreground tabular-nums">{items.length}</span>
                  </h3>
                  <div className="space-y-2">
                    {items.map((t) => (
                      <TaskCard key={t.id} task={t} onOpen={() => open(t.id)} />
                    ))}
                    {!items.length && <div className="px-1.5 pb-1 text-[12.5px] text-muted-foreground">Nothing here</div>}
                  </div>
                </section>
              );
            })}
          </div>
          {stopped.length > 0 && (
            <div className="mt-4 space-y-2">
              <h3 className="px-1 text-[13px] font-semibold text-foreground-2">Stopped</h3>
              {stopped.map((t) => (
                <TaskCard key={t.id} task={t} onOpen={() => open(t.id)} />
              ))}
            </div>
          )}
        </div>
      )}
      <SetupDialog open={editing} project={project} coding={coding} setup={setup} onClose={() => setEditing(false)} onSaved={(c) => (setCoding(c), setEditing(false))} />
      <TaskModal taskId={modalTask} coding={coding} onClose={() => setOpen(null)} />
    </div>
  );
}

// ---------------------------------------------------------------- setup

/** Pipeline v2 (a spec council, verify, AI review, CI watch, merge here) is a per-project opt-in for now. */
function PipelineToggle({ projectId, value, onChange }: { projectId: string; value: "v1" | "v2"; onChange: (v: "v1" | "v2") => void }) {
  const [busy, setBusy] = useState(false);
  const set = async (v: "v1" | "v2") => {
    setBusy(true);
    try {
      onChange((await api.setPipeline(projectId, { pipeline: v })).pipeline);
    } catch (e) {
      toast((e as Error).message, "err");
    } finally {
      setBusy(false);
    }
  };
  return (
    <label className={`${CARD} flex items-center gap-3 px-4 py-3 text-[13px]`}>
      <input type="checkbox" checked={value === "v2"} disabled={busy} onChange={(e) => set(e.target.checked ? "v2" : "v1")} />
      <span className="min-w-0 flex-1">
        <span className="font-medium">Pipeline v2 (preview)</span>
        <span className="block text-muted-foreground">New tasks get a spec council, verification, AI review on the PR, CI watching and merging from here. Running tasks keep their pipeline.</span>
      </span>
    </label>
  );
}

/** v2 tasks pick their spec writer, reviewers and builder from roles: this project's own, else the account's. */
function ProjectRoles({ projectId }: { projectId: string }) {
  return (
    <Collapsible className={`${CARD} px-4 py-3`}>
      <CollapsibleTrigger className="flex w-full items-center gap-2 text-left text-[13px]">
        <span className="min-w-0 flex-1">
          <span className="font-medium">Models for this project</span>
          <span className="block text-muted-foreground">Who writes and reviews specs, builds and reviews code. Unset roles use your account's, in Settings → Models.</span>
        </span>
        <Settings2 size={15} className="shrink-0 text-muted-foreground" />
      </CollapsibleTrigger>
      <CollapsibleContent className="pt-3">
        <RolesEditor projectId={projectId} />
      </CollapsibleContent>
    </Collapsible>
  );
}

function SetupIntro({ setup, onSetUp }: { setup: CodingSetup; onSetUp: () => void }) {
  return (
    <section className={`${CARD} space-y-3 p-5`}>
      <div className="flex items-center gap-3">
        <span className="avatar-shape flex h-11 w-11 items-center justify-center bg-primary text-primary-foreground">
          <Rocket size={20} strokeWidth={2.3} />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-[17px] font-semibold tracking-[-0.02em]">Spec → PR → shipped</h2>
          <p className="text-[12.5px] text-muted-foreground">Describe a change. Your coding agent writes a spec, you approve it, it opens a PR, you merge, it ships.</p>
        </div>
      </div>
      <ol className="list-decimal space-y-1 pl-5 text-[13px] text-foreground-2">
        <li>
          Connect GitHub and pick the repositories in <Link className="underline" to="/app/connect">Connect apps</Link>
          {setup.github.installations.length ? <span className="text-success"> · done</span> : null}.
        </li>
        <li>Choose this project's repo, its agent (Claude Code or Codex, with your own plan) and where it deploys.</li>
      </ol>
      <button className="btn btn-primary h-10" onClick={onSetUp}>
        <Settings2 size={15} /> Set up this project
      </button>
    </section>
  );
}

function SetupSummary({ coding, setup, onEdit }: { coding: ProjectCoding; setup: CodingSetup; onEdit: () => void }) {
  const agent = coding.agent!;
  const runner = agent.host === "local" ? setup.runners.find((r) => (agent.runnerId ? r.id === agent.runnerId : r.connected)) : null;
  const where = agent.host === "cloud" ? "your cloud Computer" : runner ? `${runner.name}${runner.connected ? "" : " (offline)"}` : "your machine (no runner yet)";
  return (
    <div className="flex flex-wrap items-center gap-2 text-[13px]">
      <a className="chip max-w-full truncate" href={coding.repo!.htmlUrl} target="_blank" rel="noreferrer">
        <GithubIcon size={13} /> {coding.repo!.fullName}
      </a>
      <span className="chip">
        {agent.host === "cloud" ? <Cloud size={13} /> : <Laptop size={13} />} {DRIVER_LABELS[agent.driver]}
        {agent.driver === "shipwith" && agent.model ? ` (${agent.model})` : ""} · {where}
      </span>
      <span className="chip">
        <Rocket size={13} /> {coding.deploy.kind === "none" ? "No deploys" : DEPLOY_LABELS[coding.deploy.kind]}
      </span>
      <button className="btn btn-ghost h-8 text-[12.5px]" onClick={onEdit}>
        <Settings2 size={13} /> Change
      </button>
      {agent.host === "local" && !runner?.connected && <RunnerHint />}
    </div>
  );
}

function RunnerHint() {
  return (
    <div className="w-full rounded-xl bg-muted px-4 py-3 text-[13px] text-foreground-2 inset-ring inset-ring-border">
      Start the runner on the machine where you're signed in to Claude Code or Codex. It uses your own plan; your credentials never leave that machine:
      <pre className="mt-2 overflow-x-auto rounded-lg bg-card p-2 font-mono text-[12.5px]">{`npx shipwith@latest login${location.origin === "https://app.shipwith.si" ? "" : ` --server ${location.origin}`}\nnpx shipwith@latest runner`}</pre>
    </div>
  );
}

/** The agents the switch names; the newer CLI agents (ACP, OpenCode, Cursor) are under "Other". */
const AGENT_CHOICE: Partial<Record<DriverId, "Claude Code" | "Codex" | "API key">> = { "claude-code": "Claude Code", codex: "Codex", shipwith: "API key" };
const OTHER_AGENTS = (Object.keys(DRIVER_LABELS) as DriverId[]).filter((d) => !AGENT_CHOICE[d]);
/** Agents that only run on the user's machine (Codex by OpenAI's rules, the others by their own sign-in). */
const localOnly = (d: DriverId) => d === "codex" || OTHER_AGENTS.includes(d);

const DEPLOY_OPTIONS: { kind: DeployKind | "none"; title: string; sub: string }[] = [
  { kind: "shipwith-cloudflare", title: "shipwith hosts it", sub: "On Cloudflare, with a preview link for every PR. Pro and Max." },
  { kind: "cloudflare", title: "Your Cloudflare", sub: "Deploys to your own account with your token: previews and production are yours." },
  { kind: "vercel", title: "Vercel", sub: "Vercel builds every push (needs the Vercel GitHub app on the repo); we show the links." },
  { kind: "none", title: "Don't deploy", sub: "Stop at the merged PR." },
];

function SetupDialog({ open, project, coding, setup, onClose, onSaved }: { open: boolean; project: Project; coding: ProjectCoding; setup: CodingSetup; onClose: () => void; onSaved: (c: ProjectCoding) => void }) {
  const [repos, setRepos] = useState<Repo[] | null>(null);
  const [repo, setRepo] = useState(coding.repo?.fullName ?? "");
  const [driver, setDriver] = useState<DriverId>(coding.agent?.driver ?? "claude-code");
  const [host, setHost] = useState<AgentHost>(coding.agent?.host ?? "local");
  const [runnerId, setRunnerId] = useState(coding.agent?.runnerId ?? "");
  const [model, setModel] = useState(coding.agent?.model ?? "");
  const [deploy, setDeploy] = useState<DeployKind | "none">(coding.deploy.kind);
  const { busy, run } = useRun();
  useEffect(() => {
    if (!open) return;
    api.githubRepos().then(setRepos, () => setRepos([]));
  }, [open]);
  const disabled = (k: DeployKind | "none") =>
    k === "shipwith-cloudflare" ? (!setup.entitlements.managedDeploys ? "Pro plan" : !setup.managedDeploys.available ? "Not set up here" : null) : k === "cloudflare" && !setup.cloudflare.connected ? "Connect it first" : k === "vercel" && !setup.vercel.connected ? "Connect it first" : null;
  const save = () =>
    run("save", async () => {
      onSaved(await api.setProjectCoding(project.id, { repo: repo || null, agent: { driver, host: localOnly(driver) ? "local" : host, runnerId: runnerId || null, model: driver === "shipwith" ? model.trim() || null : null }, deploy: { kind: deploy } }));
      toast("Saved", "ok");
    });
  return (
    <Modal open={open} onClose={onClose} title="Ship settings" width={560}>
      <div className="space-y-5">
        <Field label="Repository" hint={setup.github.installations.length ? "Repositories you gave the shipwith GitHub app" : undefined}>
          {repos && repos.length === 0 ? (
            <Link className="btn btn-outline h-10 w-full" to="/app/connect">
              <GithubIcon size={14} /> Connect GitHub first
            </Link>
          ) : (
            <select className="input" value={repo} onChange={(e) => setRepo(e.target.value)} disabled={!repos}>
              <option value="">{repos ? "Pick a repository" : "Loading…"}</option>
              {repos?.map((r) => (
                <option key={r.fullName} value={r.fullName}>
                  {r.fullName}
                  {r.private ? " (private)" : ""}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field
          label="Coding agent"
          hint={
            driver === "shipwith"
              ? "shipwith's own agent, on your OpenRouter key: any model, billed to your key."
              : OTHER_AGENTS.includes(driver)
                ? `Your own ${DRIVER_LABELS[driver]} CLI, signed in with its own account on your machine.`
                : "Runs with your own Claude plan or ChatGPT plan (or their API keys)."
          }
        >
          <Segmented
            value={AGENT_CHOICE[driver] ?? "Other"}
            options={["Claude Code", "Codex", "Other", "API key"] as const}
            onChange={(v) => setDriver(v === "Codex" ? "codex" : v === "API key" ? "shipwith" : v === "Other" ? (OTHER_AGENTS.includes(driver) ? driver : OTHER_AGENTS[0]) : "claude-code")}
          />
        </Field>
        {OTHER_AGENTS.includes(driver) && (
          <Field label="Agent">
            <select className="input" value={driver} onChange={(e) => setDriver(e.target.value as DriverId)}>
              {OTHER_AGENTS.map((d) => (
                <option key={d} value={d}>
                  {DRIVER_LABELS[d]}
                </option>
              ))}
            </select>
          </Field>
        )}
        {driver === "shipwith" && (
          <Field label="Model" hint="An OpenRouter model id. Empty: the default model.">
            <input className="input font-mono text-[13px]" placeholder="anthropic/claude-sonnet-4.5" value={model} onChange={(e) => setModel(e.target.value)} />
          </Field>
        )}
        <Field
          label="Where it runs"
          hint={
            driver === "codex"
              ? "Codex runs on your machine: OpenAI doesn't allow its sign-in in hosted services yet."
              : localOnly(driver)
                ? `${DRIVER_LABELS[driver]} runs on your machine, through \`npx shipwith@latest runner\`.`
              : host === "cloud"
                ? "Your cloud Computer, always on. Sign Claude Code in once under Connect apps."
                : "Your machine, through `npx shipwith@latest runner`. Nothing runs while it's off."
          }
        >
          <Segmented value={localOnly(driver) || host === "local" ? "Your machine" : "Cloud"} options={localOnly(driver) ? (["Your machine"] as const) : (["Your machine", "Cloud"] as const)} onChange={(v) => setHost(v === "Cloud" ? "cloud" : "local")} />
        </Field>
        {(localOnly(driver) || host === "local") && setup.runners.length > 0 && (
          <Field label="Runner">
            <select className="input" value={runnerId} onChange={(e) => setRunnerId(e.target.value)}>
              <option value="">Any connected runner</option>
              {setup.runners.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name} {r.connected ? "· online" : `· seen ${timeAgo(r.lastSeen)}`}
                </option>
              ))}
            </select>
          </Field>
        )}
        <Field label="Deploys">
          <div className="space-y-2">
            {DEPLOY_OPTIONS.map((o) => {
              const why = disabled(o.kind);
              return (
                <button
                  key={o.kind}
                  type="button"
                  disabled={!!why}
                  onClick={() => setDeploy(o.kind)}
                  className={`flex w-full items-start gap-3 rounded-xl px-3.5 py-3 text-left inset-ring inset-ring-border transition-colors disabled:opacity-50 ${deploy === o.kind ? "bg-secondary inset-ring-[1.5px] inset-ring-foreground" : "bg-muted hover:bg-secondary"}`}
                >
                  <span className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full ${deploy === o.kind ? "bg-primary text-primary-foreground" : "inset-ring-[1.5px] inset-ring-strong"}`}>{deploy === o.kind && <Check size={10} strokeWidth={3} />}</span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2 text-[14px] font-medium">
                      {o.title} {why && <span className="chip text-[11px]">{why}</span>}
                    </span>
                    <span className="block text-[12.5px] text-muted-foreground">{o.sub}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </Field>
        <button className="btn btn-primary h-10 w-full" disabled={!repo || busy === "save"} onClick={save}>
          Save
        </button>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- new spec

function NewSpec({ project, setup, onCreated }: { project: Project; setup: CodingSetup; onCreated: (t: CodingTask) => void }) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [docs, setDocs] = useState<{ name: string; text: string }[]>([]);
  const file = useRef<HTMLInputElement>(null);
  const { busy, run } = useRun();
  const attach = async (files: FileList | null) => {
    for (const f of Array.from(files ?? []).slice(0, 10)) {
      if (f.size > 200_000) {
        toast(`${f.name} is over 200 KB`, "err");
        continue;
      }
      const text = await f.text();
      setDocs((d) => [...d.filter((x) => x.name !== f.name), { name: f.name, text }]);
    }
  };
  const submit = () =>
    run("create", async () => {
      try {
        const t = await api.createSpec(project.id, { title: title.trim(), body, docs });
        setTitle("");
        setBody("");
        setDocs([]);
        onCreated(t);
      } catch (e) {
        if (e instanceof ApiError && e.code === "upgrade_required") toast("Coding agents are on the Pro and Max plans.", "err");
        else throw e;
      }
    });
  return (
    <section className={`${CARD} space-y-3 p-4`}>
      <input className="input text-[15px] font-medium" placeholder="What should change? e.g. Add dark mode" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
      <textarea className="input min-h-[84px] resize-y py-2.5 text-[14px]" placeholder="Details, constraints, links… the agent reads the repo and these, then writes a spec for you to approve." value={body} onChange={(e) => setBody(e.target.value)} />
      <div className="flex flex-wrap items-center gap-2">
        {docs.map((d) => (
          <span key={d.name} className="chip max-w-[220px]">
            <FileText size={12} /> <span className="truncate">{d.name}</span>
            <button className="-mr-1 rounded-full p-0.5 hover:bg-secondary" aria-label={`Remove ${d.name}`} onClick={() => setDocs((x) => x.filter((y) => y.name !== d.name))}>
              <X size={11} />
            </button>
          </span>
        ))}
        <input ref={file} type="file" multiple accept=".md,.markdown,.txt,.json,.yaml,.yml,.csv,text/*" className="hidden" onChange={(e) => (attach(e.target.files), (e.target.value = ""))} />
        <button className="btn btn-ghost h-8 text-[12.5px]" onClick={() => file.current?.click()}>
          <Paperclip size={13} /> Attach docs
        </button>
        <span className="flex-1" />
        {!setup.entitlements.codingAgents && <span className="text-[12px] text-muted-foreground">Pro plan</span>}
        <button className="btn btn-primary h-9" disabled={!title.trim() || busy === "create"} onClick={submit}>
          {busy === "create" ? <Loader2 size={14} className="animate-spin" /> : <FileText size={14} />} Write spec
        </button>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- cards + task view

function StageChip({ stage }: { stage: CodingStage }) {
  const tone = stage === "failed" ? "text-destructive" : stage === "deployed" ? "text-success" : stage === "spec_review" || stage === "pr_review" ? "font-semibold text-foreground" : "";
  return (
    <span className={`chip text-[11.5px] ${tone}`}>
      {ACTIVE.includes(stage) ? <Loader2 size={11} className="animate-spin" /> : stage === "deployed" ? <Check size={11} /> : stage === "failed" ? <AlertTriangle size={11} /> : stage === "cancelled" ? <Ban size={11} /> : <span className="h-1.5 w-1.5 rounded-full bg-current" />}
      {stage === "spec_review" || stage === "pr_review" ? `${STAGE_LABELS[stage]} · you` : STAGE_LABELS[stage]}
    </span>
  );
}

function TaskCard({ task, onOpen }: { task: CodingTask; onOpen: () => void }) {
  return (
    <button onClick={onOpen} className="block w-full min-w-0 rounded-xl bg-card px-3 py-2.5 text-left shadow-card transition-transform active:scale-[0.99]">
      <div className="truncate text-[14px] font-medium">{task.title}</div>
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        <StageChip stage={task.stage} />
        {task.prNumber && <span className="chip text-[11.5px]">#{task.prNumber}</span>}
      </div>
      {task.waiting && <div className="mt-1.5 text-[12px] text-muted-foreground">{task.waiting}</div>}
    </button>
  );
}

const STEPS: { label: string; stages: CodingStage[] }[] = [
  { label: "Spec", stages: ["drafting_spec"] },
  { label: "Review", stages: ["spec_review"] },
  { label: "Build", stages: ["implementing"] },
  { label: "PR", stages: ["pr_review"] },
  { label: "Live", stages: ["merged", "deploying", "deployed"] },
];

function Stepper({ stage }: { stage: CodingStage }) {
  const at = STEPS.findIndex((s) => s.stages.includes(stage));
  return (
    <ol className="flex items-center gap-1">
      {STEPS.map((s, i) => (
        <li key={s.label} className="flex min-w-0 flex-1 items-center gap-1">
          <span className={`h-1.5 flex-1 rounded-full ${at === -1 ? "bg-secondary" : i < at || stage === "deployed" ? "bg-foreground" : i === at ? "animate-pulse bg-foreground/60" : "bg-secondary"}`} />
          <span className={`text-[11.5px] ${i === at ? "font-semibold text-foreground" : "text-muted-foreground"}`}>{s.label}</span>
        </li>
      ))}
    </ol>
  );
}

/** The latest state of every entity in the stream (events are upserts). */
function fold(events: CodingEvent[]) {
  const latest = new Map<string, { e: AgentEvent; purpose: string; seq: number }>();
  const usage: Record<string, { tokensIn: number; tokensOut: number; costUsd: number | null }> = {};
  for (const ev of events) {
    const e = ev.event;
    if (e.type === "usage.updated") usage[ev.purpose] = { tokensIn: e.tokensIn, tokensOut: e.tokensOut, costUsd: e.costUsd };
    else if (e.type === "message.updated" || e.type === "item.updated") latest.set(`${ev.jobId}:${e.id}`, { e, purpose: ev.purpose, seq: latest.get(`${ev.jobId}:${e.id}`)?.seq ?? ev.seq });
    else if (e.type === "turn.terminal" && e.status === "failed") latest.set(`${ev.jobId}:terminal`, { e, purpose: ev.purpose, seq: ev.seq });
  }
  return { rows: [...latest.values()].sort((a, b) => a.seq - b.seq), usage };
}

const PURPOSE: Record<string, string> = { spec: "Spec", build: "Build", preview: "Preview", promote: "Deploy" };

function Activity({ events }: { events: CodingEvent[] }) {
  const { rows, usage } = useMemo(() => fold(events), [events]);
  if (!rows.length) return null;
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2 text-[12px] text-muted-foreground">
        <span className="font-semibold text-foreground-2">Agent activity</span>
        {Object.entries(usage).map(([p, u]) => (
          <span key={p} className="tabular-nums">
            {PURPOSE[p] ?? p}: {Math.round((u.tokensIn + u.tokensOut) / 100) / 10}k tokens{u.costUsd != null ? ` · $${u.costUsd.toFixed(3)}` : ""}
          </span>
        ))}
      </div>
      <ul className="max-h-[300px] space-y-1 overflow-y-auto rounded-xl bg-muted p-2 text-[13px] inset-ring inset-ring-border">
        {rows.map(({ e, seq }) => (
          <li key={seq} className="flex min-w-0 items-start gap-2 rounded-lg px-2 py-1.5">
            {e.type === "message.updated" ? (
              <span className="line-clamp-3 min-w-0 flex-1 whitespace-pre-wrap text-foreground-2" title={e.text.length > 2000 ? undefined : e.text}>
                {e.text}
              </span>
            ) : e.type === "item.updated" ? (
              <>
                <span className="mt-0.5 shrink-0 text-muted-foreground">{e.status === "running" ? <Loader2 size={13} className="animate-spin" /> : e.status === "failed" ? <AlertTriangle size={13} className="text-destructive" /> : e.kind === "file_change" ? <Pencil size={13} /> : <Terminal size={13} />}</span>
                <span className="min-w-0 flex-1">
                  <span className="font-medium">{e.name}</span> <span className="font-mono text-[12px] break-all text-muted-foreground">{e.detail}</span>
                </span>
              </>
            ) : e.type === "turn.terminal" ? (
              <span className="text-destructive">{e.error}</span>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

function TaskModal({ taskId, coding, onClose }: { taskId: string | null; coding: ProjectCoding; onClose: () => void }) {
  const [data, setData] = useState<{ task: CodingTask; events: CodingEvent[] } | null>(null);
  const [specOpen, setSpecOpen] = useState(false);
  const [feedback, setFeedback] = useState("");
  const { busy, run } = useRun();
  useEffect(() => {
    setData(null);
    setSpecOpen(false);
    setFeedback("");
    if (!taskId) return;
    const load = () => api.codingTask(taskId).then(setData);
    load().catch((e) => toast((e as Error).message, "err"));
    return onCodingEvent((e) => {
      if (e.type === "resynced" || (e.type === "coding.updated" && e.taskId === taskId)) load().catch(() => {});
      if (e.type === "coding.event" && e.taskId === taskId && e.event.seq) setData((d) => (d && !d.events.some((x) => x.seq === e.event.seq) ? { ...d, events: [...d.events, e.event] } : d));
    });
  }, [taskId]);
  const t = data?.task;
  const act = (key: string, fn: () => Promise<CodingTask>) =>
    run(key, async () => {
      const task = await fn();
      setData((d) => (d ? { ...d, task } : d));
      setFeedback("");
    });

  return (
    <Modal open={!!taskId} onClose={onClose} title={t?.title ?? "Task"} width={720}>
      {!t ? (
        <div className="h-48 animate-pulse rounded-xl bg-muted" />
      ) : (
        <div className="space-y-4">
          <Stepper stage={t.stage} />
          <div className="flex flex-wrap items-center gap-2 text-[13px]">
            <StageChip stage={t.stage} />
            {t.branch && <span className="chip font-mono text-[11.5px]">{t.branch}</span>}
            {t.prUrl && (
              <a className="chip" href={t.prUrl} target="_blank" rel="noreferrer">
                <GitPullRequest size={12} /> PR #{t.prNumber} <ExternalLink size={11} />
              </a>
            )}
            {t.previewUrl && (
              <a className="chip" href={t.previewUrl} target="_blank" rel="noreferrer">
                Preview <ExternalLink size={11} />
              </a>
            )}
            {t.deployUrl && (
              <a className="chip text-success" href={t.deployUrl} target="_blank" rel="noreferrer">
                <Rocket size={12} /> Live <ExternalLink size={11} />
              </a>
            )}
            <span className="ml-auto text-[12px] text-muted-foreground">{timeAgo(t.createdAt)}</span>
          </div>
          {t.waiting && <div className="rounded-xl bg-muted px-4 py-3 text-[13px] text-foreground-2 inset-ring inset-ring-border">{t.waiting}</div>}
          {t.error && (
            <div className="flex items-start gap-2 rounded-xl bg-destructive-subtle px-4 py-3 text-[13px] inset-ring inset-ring-destructive/30">
              <AlertTriangle size={15} className="mt-0.5 shrink-0 text-destructive" />
              <span className="min-w-0 flex-1 font-mono text-[12px] break-words whitespace-pre-wrap">{t.error}</span>
              {t.stage === "failed" && (
                <button className="btn btn-outline h-8 shrink-0 text-[12.5px]" disabled={busy === "retry"} onClick={() => act("retry", () => api.retryCoding(t.id))}>
                  <RotateCcw size={13} /> Retry
                </button>
              )}
            </div>
          )}

          {t.stage === "spec_review" && (
            <div className="rounded-xl bg-muted px-4 py-3 text-[13px] text-foreground-2 inset-ring inset-ring-border">
              Read the spec. Approve it and the agent implements it on <span className="font-mono">{t.branch}</span>, or ask for changes and it rewrites it.
            </div>
          )}
          {t.stage === "pr_review" && (
            <div className="rounded-xl bg-muted px-4 py-3 text-[13px] text-foreground-2 inset-ring inset-ring-border">
              Review the PR on GitHub and merge it there; {coding.deploy.kind === "none" ? "that's the end of the line." : "shipwith deploys it to production after the merge."} Ask for changes here (or request changes in a GitHub review) for another pass.
            </div>
          )}

          {t.spec && (
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <h3 className="text-[13px] font-semibold text-foreground-2">{t.stage === "spec_review" ? "Spec for your review" : "Approved spec"}</h3>
                <button className="btn btn-ghost ml-auto h-7 text-[12px]" onClick={() => setSpecOpen(true)}>
                  {t.stage === "spec_review" ? (
                    <>
                      <Pencil size={12} /> Edit with the agent
                    </>
                  ) : (
                    <>
                      <Maximize2 size={12} /> Open
                    </>
                  )}
                </button>
              </div>
              <button className="block max-h-[360px] w-full overflow-y-auto rounded-xl bg-muted px-4 py-3 text-left text-[14px] inset-ring inset-ring-border" onClick={() => setSpecOpen(true)}>
                <Markdown text={t.spec} />
              </button>
              {specOpen && (
                <Suspense fallback={null}>
                  <SpecWorkspace taskId={t.id} open onClose={() => setSpecOpen(false)} onTask={(task) => setData((d) => (d ? { ...d, task } : d))} />
                </Suspense>
              )}
            </div>
          )}

          {(t.stage === "spec_review" || t.stage === "pr_review") && (
            <div className="space-y-2">
              <textarea className="input min-h-[64px] resize-y py-2.5 text-[14px]" placeholder={t.stage === "spec_review" ? "What should the spec change?" : "What should change in the PR?"} value={feedback} onChange={(e) => setFeedback(e.target.value)} />
              <div className="flex flex-wrap gap-2">
                {t.stage === "spec_review" && (
                  <button className="btn btn-primary h-9" disabled={!!busy} onClick={() => act("approve", () => api.approveSpec(t.id))}>
                    <Check size={14} /> Approve spec
                  </button>
                )}
                <button className="btn btn-outline h-9" disabled={!feedback.trim() || !!busy} onClick={() => act("changes", () => api.requestChanges(t.id, feedback.trim()))}>
                  Request changes
                </button>
              </div>
            </div>
          )}

          <Activity events={data.events} />

          {!["deployed", "cancelled", "merged", "deploying"].includes(t.stage) && (
            <button className="btn btn-ghost h-8 text-[12.5px] text-destructive" disabled={busy === "cancel"} onClick={() => act("cancel", () => api.cancelCoding(t.id))}>
              <Ban size={13} /> Cancel task
            </button>
          )}
        </div>
      )}
    </Modal>
  );
}
