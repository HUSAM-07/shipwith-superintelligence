// Connect apps → code and deploys: GitHub (the shipwith GitHub App), coding agents (your own Claude
// Code / Codex on a runner, or Claude Code in your cloud Computer), your Cloudflare and Vercel.
import { DRIVER_LABELS, type RunnerInfo } from "@shipwith/core";
import { Check, Cloud, ExternalLink, Loader2, LogOut, Trash2 } from "@/components/icons";
import { GithubIcon } from "@/components/Brand";
import { useEffect, useState } from "react";
import { api, type CodingSetup } from "../../lib/api";
import { onCodingEvent, toast } from "../../lib/store";
import { timeAgo } from "../ui";
import { IntegrationTile, type Integration } from "../IntegrationLogo";

const CARD = "rounded-xl bg-card shadow-card space-y-4 p-5";

function Head({ logo, title, sub, connected }: { logo: Integration; title: string; sub: string; connected?: boolean }) {
  return (
    <div className="flex items-center gap-3">
      <IntegrationTile name={logo} size={44} />
      <div className="min-w-0 flex-1">
        <h2 className="text-[17px] font-semibold tracking-[-0.02em]">{title}</h2>
        <p className="text-[12.5px] text-muted-foreground">{sub}</p>
      </div>
      {connected && (
        <span className="chip shrink-0 text-success">
          <Check size={12} /> connected
        </span>
      )}
    </div>
  );
}

export type CodeCard = "github" | "agents" | "cloudflare" | "vercel";

/** The code and deploy cards; `only` shows one (a Marketplace detail view). */
export function CodeAndDeployCards({ only }: { only?: CodeCard } = {}) {
  const [setup, setSetup] = useState<CodingSetup | null>(null);
  const [busy, setBusy] = useState("");
  const load = () => api.codingSetup().then(setSetup);
  useEffect(() => {
    load().catch(() => {});
    return onCodingEvent((e) => (e.type === "runners.updated" || e.type === "resynced") && load().catch(() => {}));
  }, []);
  const run = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    try {
      await fn();
      await load();
    } catch (e) {
      toast((e as Error).message, "err");
    } finally {
      setBusy("");
    }
  };
  if (!setup) return null;
  return (
    <>
      {(!only || only === "github") && <GitHubCard setup={setup} busy={busy} run={run} />}
      {(!only || only === "agents") && <AgentsCard setup={setup} busy={busy} run={run} />}
      {(!only || only === "cloudflare") && <CloudflareCard setup={setup} busy={busy} run={run} />}
      {(!only || only === "vercel") && <VercelCard setup={setup} busy={busy} run={run} />}
    </>
  );
}

type CardProps = { setup: CodingSetup; busy: string; run: (key: string, fn: () => Promise<unknown>) => Promise<void> };

function GitHubCard({ setup, busy, run }: CardProps) {
  const insts = setup.github.installations;
  return (
    <section className={CARD}>
      <Head logo="github" title="GitHub" sub={insts.length ? `Installed on ${insts.map((i) => i.login).join(", ")}` : "Pick the repositories your coding agents work on. They open PRs; you merge."} connected={insts.length > 0} />
      {!setup.github.available ? (
        <p className="text-[12.5px] text-muted-foreground">GitHub isn't set up on this server yet.</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          <button className="btn btn-primary h-9" disabled={busy === "gh"} onClick={() => run("gh", async () => void (location.href = (await api.githubInstall()).url))}>
            <GithubIcon size={14} /> {insts.length ? "Add or change repositories" : "Connect GitHub"}
          </button>
          {insts.map((i) => (
            <button key={i.installationId} className="btn btn-ghost h-9 text-[12.5px] text-destructive" disabled={!!busy} onClick={() => run(`gh-${i.installationId}`, () => api.removeGithubInstallation(i.installationId))}>
              Disconnect {i.login}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

function DriverChips({ runner }: { runner: RunnerInfo }) {
  return (
    <span className="flex flex-wrap gap-1.5">
      {runner.drivers.map((d) => (
        <span key={d.id} className={`chip text-[11.5px] ${d.status.installed && d.status.signedIn ? "" : "opacity-60"}`}>
          {DRIVER_LABELS[d.id]} {d.status.installed ? (d.status.signedIn ? <Check size={11} className="text-success" /> : "· not signed in") : "· not installed"}
        </span>
      ))}
    </span>
  );
}

function AgentsCard({ setup, busy, run }: CardProps) {
  const cloud = setup.cloudClaude;
  const [login, setLogin] = useState<{ url: string | null; output: string } | null>(null);
  const [code, setCode] = useState("");
  const server = location.origin === "https://app.shipwith.si" ? "" : ` --server ${location.origin}`;
  return (
    <section className={CARD}>
      <Head logo="claude" title="Coding agents" sub="Claude Code and Codex with your own plan (Claude Max, ChatGPT Plus or Pro) or their API keys. shipwith never sees your agent's credentials." />

      <div className="space-y-2">
        <h3 className="text-[13px] font-semibold text-foreground-2">On your machine</h3>
        <p className="text-[12.5px] text-muted-foreground">Run this where you're signed in to Claude Code or Codex. It runs your agents in git worktrees under ~/.shipwith and streams what they do here.</p>
        <pre className="overflow-x-auto rounded-xl bg-muted p-3 font-mono text-[12.5px]">{`npx shipwith@latest login${server}\nnpx shipwith@latest runner`}</pre>
        {setup.runners.map((r) => (
          <div key={r.id} className="flex flex-wrap items-center gap-2 rounded-xl bg-muted px-3 py-2.5 inset-ring inset-ring-border">
            <span className={`h-2 w-2 rounded-full ${r.connected ? "bg-success" : "bg-secondary"}`} />
            <span className="text-[14px] font-medium">{r.name}</span>
            <span className="text-[12px] text-muted-foreground">{r.connected ? "online" : `seen ${timeAgo(r.lastSeen)}`}</span>
            <DriverChips runner={r} />
            {!r.connected && (
              <button className="btn btn-ghost btn-icon ml-auto h-8 w-8" aria-label={`Forget ${r.name}`} disabled={!!busy} onClick={() => run(`rm-${r.id}`, () => api.forgetRunner(r.id))}>
                <Trash2 size={14} />
              </button>
            )}
          </div>
        ))}
      </div>

      <div className="space-y-2">
        <h3 className="flex items-center gap-1.5 text-[13px] font-semibold text-foreground-2">
          <Cloud size={14} /> In your cloud Computer
        </h3>
        {!cloud.available ? (
          <p className="text-[12.5px] text-muted-foreground">Your cloud Computer isn't available on this server. Use a runner on your machine.</p>
        ) : cloud.signedIn ? (
          <div className="flex flex-wrap items-center gap-2 text-[13px]">
            <span className="chip text-success">
              <Check size={12} /> Claude Code signed in{cloud.account ? ` as ${cloud.account}` : ""}
            </span>
            <button className="btn btn-ghost h-8 text-[12.5px]" disabled={busy === "logout"} onClick={() => run("logout", () => api.claudeLogout())}>
              <LogOut size={13} /> Sign out
            </button>
          </div>
        ) : login ? (
          <div className="space-y-2">
            <p className="text-[12.5px] text-muted-foreground">Approve in Anthropic's page, then paste the code it shows you. It goes straight to Claude Code in your Computer; shipwith doesn't keep it.</p>
            {login.url ? (
              <a className="btn btn-outline h-9 w-full" href={login.url} target="_blank" rel="noreferrer">
                Open Anthropic sign-in <ExternalLink size={13} />
              </a>
            ) : (
              <pre className="max-h-40 overflow-auto rounded-xl bg-muted p-2 font-mono text-[12px] whitespace-pre-wrap">{login.output || "Starting Claude Code…"}</pre>
            )}
            <div className="flex gap-2">
              <input className="input font-mono text-[12.5px]" placeholder="Paste the code" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" />
              <button
                className="btn btn-primary h-10 shrink-0"
                disabled={!code.trim() || busy === "code"}
                onClick={() =>
                  run("code", async () => {
                    const r = await api.claudeLoginCode(code.trim());
                    setCode("");
                    if (r.status.signedIn) setLogin(null);
                    else setLogin((l) => (l ? { ...l, output: r.output } : l));
                  })
                }
              >
                {busy === "code" ? <Loader2 size={14} className="animate-spin" /> : "Finish"}
              </button>
            </div>
            <button className="btn btn-ghost h-8 text-[12.5px]" onClick={() => run("cancel", async () => (await api.claudeLoginCancel(), setLogin(null)))}>
              Cancel
            </button>
          </div>
        ) : (
          <div className="space-y-2">
            <p className="text-[12.5px] text-muted-foreground">Always-on Claude Code: the unmodified binary runs in your Computer. Sign it in once with your Claude plan through Anthropic's own sign-in. (Codex can only run on your machine: OpenAI doesn't allow its sign-in in hosted services yet.)</p>
            <button className="btn btn-outline h-9" disabled={busy === "login"} onClick={() => run("login", async () => setLogin(await api.claudeLoginStart()))}>
              {busy === "login" ? <Loader2 size={14} className="animate-spin" /> : <Cloud size={14} />} Sign in Claude Code
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

function CloudflareCard({ setup, busy, run }: CardProps) {
  const [token, setToken] = useState("");
  const [account, setAccount] = useState("");
  return (
    <section className={CARD}>
      <Head logo="cloudflare" title="Your Cloudflare" sub={
          setup.cloudflare.connected
            ? setup.cloudflare.mode === "wrangler"
              ? `Deploys with your runner's own wrangler login${setup.cloudflare.accountId ? ` (account ${setup.cloudflare.accountId})` : ""}`
              : `Account ${setup.cloudflare.accountId}`
            : "Deploy apps to your own Cloudflare account. You own the Workers; we run wrangler next to the code."
        } connected={setup.cloudflare.connected} />
      {setup.cloudflare.connected ? (
        <button className="btn btn-ghost h-8 text-[12.5px] text-destructive" disabled={!!busy} onClick={() => run("cf-rm", () => api.removeConnector("cloudflare"))}>
          Disconnect Cloudflare
        </button>
      ) : (
        <>
          <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
            <input className="input font-mono text-[12.5px]" type="password" autoComplete="off" placeholder="API token" value={token} onChange={(e) => setToken(e.target.value)} />
            <input className="input font-mono text-[12.5px]" placeholder="Account ID (32 hex)" value={account} onChange={(e) => setAccount(e.target.value)} />
            <button className="btn btn-primary h-10" disabled={!token.trim() || !/^[0-9a-f]{32}$/.test(account.trim()) || busy === "cf"} onClick={() => run("cf", async () => (await api.connectCloudflare(token.trim(), account.trim()), setToken(""), setAccount("")))}>
              Connect
            </button>
          </div>
          <p className="text-[12px] text-muted-foreground">
            Create a token with the{" "}
            <a className="underline" href="https://dash.cloudflare.com/profile/api-tokens" target="_blank" rel="noreferrer">
              "Edit Cloudflare Workers" template
            </a>{" "}
            and copy the account ID from your dashboard's sidebar. It's stored encrypted and only used for your deploys.
          </p>
          <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
            <p className="min-w-[220px] flex-1 text-[12px] text-muted-foreground">
              Agents on your machine? Skip the token: the runner deploys with that machine's own <span className="font-mono">wrangler login</span>, so no Cloudflare credential reaches shipwith. Add the account ID if you have several.
            </p>
            <button className="btn btn-outline h-9 shrink-0" disabled={!!busy || (!!account.trim() && !/^[0-9a-f]{32}$/.test(account.trim()))} onClick={() => run("cf-login", async () => (await api.connectCloudflareLogin(account.trim()), setAccount("")))}>
              Use my runner's wrangler login
            </button>
          </div>
        </>
      )}
    </section>
  );
}

function VercelCard({ setup, busy, run }: CardProps) {
  const [token, setToken] = useState("");
  const [team, setTeam] = useState("");
  return (
    <section className={CARD}>
      <Head logo="vercel" title="Vercel" sub={setup.vercel.connected ? "Vercel builds each PR and the merge; the links appear on your tasks." : "Link projects to Vercel: its Git integration builds a preview for every PR."} connected={setup.vercel.connected} />
      {setup.vercel.connected ? (
        <button className="btn btn-ghost h-8 text-[12.5px] text-destructive" disabled={!!busy} onClick={() => run("v-rm", () => api.removeConnector("vercel"))}>
          Disconnect Vercel
        </button>
      ) : (
        <>
          <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
            <input className="input font-mono text-[12.5px]" type="password" autoComplete="off" placeholder="Vercel token" value={token} onChange={(e) => setToken(e.target.value)} />
            <input className="input font-mono text-[12.5px]" placeholder="Team ID (optional)" value={team} onChange={(e) => setTeam(e.target.value)} />
            <button className="btn btn-primary h-10" disabled={!token.trim() || busy === "v"} onClick={() => run("v", async () => (await api.connectVercel(token.trim(), team.trim()), setToken(""), setTeam("")))}>
              Connect
            </button>
          </div>
          <p className="text-[12px] text-muted-foreground">
            Create one at{" "}
            <a className="underline" href="https://vercel.com/account/tokens" target="_blank" rel="noreferrer">
              vercel.com/account/tokens
            </a>
            . The repo needs the Vercel GitHub app too.
          </p>
        </>
      )}
    </section>
  );
}
