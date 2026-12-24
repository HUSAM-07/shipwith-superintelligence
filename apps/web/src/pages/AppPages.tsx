import { ArrowLeft, File, Folder, Hash, Moon, Plus, RefreshCw, Sparkles, Terminal, Trash2 } from "@/components/icons";
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import type { MemoryItem, Skill } from "@shipwith/core";
import { ApprovalCard, Composer, type Mention } from "../components/Chat";
import { confirmAction } from "../components/Confirm";
import { LoadError } from "../components/LoadError";
import { useAction, useLoad } from "../lib/async";
import { FilePreview } from "../components/files/FilePreview";
import { NotificationPanel } from "../components/NotificationCenter";
import { Markdown } from "../components/Markdown";
import { Avatar, clock, Empty, Field, Segmented, Thinking } from "../components/ui";
import { api } from "../lib/api";
import { takeOpenRouterVerifier } from "../lib/openrouter";
import { actions, toast, useStore, watchChat } from "../lib/store";

/** A page's title. `width` matches the `Page` below it, so the two line up. */
export function PageHeader({ title, sub, icon, actions: right, width = 860 }: { title: string; sub?: string; icon: ReactNode; actions?: ReactNode; width?: number }) {
  return (
    <header className="shrink-0 px-5 pt-16 pb-2 sm:px-8 md:pt-8">
      <div className="mx-auto flex items-center gap-3" style={{ maxWidth: width }}>
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground">{icon}</span>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-display-md font-medium">{title}</h1>
          {sub && <div className="truncate text-[14px] text-muted-foreground">{sub}</div>}
        </div>
        {right}
      </div>
    </header>
  );
}

export function Page({ children, width = 860 }: { children: ReactNode; width?: number }) {
  return (
    <div className="flex-1 overflow-y-auto px-5 pt-4 pb-12 sm:px-8">
      <div className="mx-auto w-full" style={{ maxWidth: width }}>
        {children}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- inbox

export function InboxPage() {
  // Approvals from before the notification feed existed have no notice; show them on their own.
  const orphans = useStore((s) => s.approvals.filter((a) => !s.notifications.items.some((n) => n.data.approvalId === a.id)));
  return (
    <div className="flex h-full flex-1 flex-col">
      <Page width={720}>
        <div className="pt-12 md:pt-4">
          {orphans.length > 0 && (
            <div className="mb-6 space-y-3">
              <h2 className="text-[13px] font-medium text-muted-foreground">Waiting on you</h2>
              {orphans.map((a) => (
                <ApprovalCard key={a.id} approval={a} />
              ))}
            </div>
          )}
          <NotificationPanel page />
        </div>
      </Page>
    </div>
  );
}

// ---------------------------------------------------------------- group

export function GroupPage() {
  const { id = "" } = useParams();
  const group = useStore((s) => s.groups.find((g) => g.id === id));
  const messages = useStore((s) => s.groupMessages[id]);
  const bots = useStore((s) => s.bots);
  const navigate = useNavigate();
  useEffect(() => {
    if (id) actions.loadGroup(id).catch(() => {});
    return watchChat(id);
  }, [id]);
  // Opens at the newest message and stays there, unless you've scrolled up.
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !content.current) return;
    stick.current = true;
    const pin = () => {
      if (stick.current) el.scrollTop = el.scrollHeight;
    };
    pin();
    const ro = new ResizeObserver(pin);
    ro.observe(content.current);
    ro.observe(el);
    return () => ro.disconnect();
  }, [id, !!group]); // eslint-disable-line react-hooks/exhaustive-deps
  const members = group ? group.botIds.map((b) => bots[b]).filter(Boolean) : [];
  const mentions = useMemo<Mention[]>(() => members.map((m) => ({ name: m.handle, description: m.name, icon: <Avatar bot={m} size={18} /> })), [members.map((m) => m.id).join()]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!group) return <Empty icon={<Hash size={18} />} title="Group not found" />;
  const working = members.filter((m) => m.status === "working");
  const onScroll = () => {
    const el = scroller.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };
  return (
    <div className="relative flex h-full min-w-0 flex-1 flex-col">
      <header className="pointer-events-none absolute inset-x-0 top-0 z-20 flex items-center gap-1 p-3 pl-16 md:pl-4">
        <div className="pointer-events-auto flex min-w-0 items-center gap-2 rounded-full bg-background/80 py-1 pr-3.5 pl-1.5 ring-1 ring-border backdrop-blur">
          <span className="flex -space-x-1.5">
            {members.slice(0, 4).map((m) => (
              <span key={m.id} className="rounded-full ring-2 ring-background">
                <Avatar bot={m} size={22} />
              </span>
            ))}
          </span>
          <span className="truncate text-[14px] font-medium tracking-[-0.015em]">{group.name}</span>
        </div>
        <div className="flex-1" />
        <button
          className="pointer-events-auto flex h-9 w-9 items-center justify-center rounded-full text-foreground-2 transition-colors hover:bg-accent hover:text-destructive"
          aria-label="Delete group chat"
          title="Delete group chat"
          onClick={async () => {
            if (!(await confirmAction({ title: `Delete ${group.name}?`, body: "The group chat and its messages are gone for good. The agents in it stay.", action: "Delete group chat" }))) return;
            try {
              await api.deleteGroup(group.id);
              actions.setGroups(await api.groups());
              navigate("/app");
            } catch (e) {
              toast((e as Error).message, "err");
            }
          }}
        >
          <Trash2 size={16} />
        </button>
      </header>
      <div ref={scroller} onScroll={onScroll} className="scroll-edge flex-1 overflow-y-auto">
        <div ref={content} className="mx-auto max-w-[760px] space-y-5 px-4 pt-28 pb-6 sm:px-6">
          {messages?.length === 0 && (
            <div className="flex flex-col items-center pt-[8vh] text-center">
              <span className="flex -space-x-3">
                {members.map((m) => (
                  <span key={m.id} className="rounded-full ring-4 ring-background">
                    <Avatar bot={m} size={52} />
                  </span>
                ))}
              </span>
              <h2 className="mt-5 text-[22px] font-medium tracking-[-0.02em]">Say hello to {members.map((m) => m.name).join(", ")}</h2>
              <p className="mt-2 max-w-md text-[15px] text-muted-foreground">
                Everyone sees your messages. They hand off to each other with @mentions, like <span className="font-mono">@{members[1]?.handle ?? "scout"}</span>.
              </p>
            </div>
          )}
          {messages?.map((m) => {
            const b = m.botId ? bots[m.botId] : null;
            if (m.kind === "user")
              return (
                <div key={m.id} className="rise flex justify-end">
                  <div className="bubble-me max-w-[82%] px-4 py-2.5 text-[16px] leading-[1.38] whitespace-pre-wrap">{m.text}</div>
                </div>
              );
            return (
              <div key={m.id} className="rise flex flex-col items-start">
                {/* Plain, as in an agent's own chat: only your messages sit in bubbles. */}
                <div className="max-w-[min(100%,680px)] text-[16px] leading-[1.55]">
                  <Markdown text={m.text} />
                </div>
                <span className="mt-1 inline-flex items-center gap-1.5 pl-1 text-[12.5px] text-muted-foreground">
                  {b && <Avatar bot={b} size={16} />}
                  <span className="font-medium text-foreground-2">{b?.name ?? m.author}</span>
                  <span className="text-tertiary">{clock(m.createdAt)}</span>
                </span>
              </div>
            );
          })}
          {working.length > 0 && <Thinking label={`${working.map((w) => w.name).join(", ")} working`} />}
        </div>
      </div>
      <Composer
        key={group.id}
        draftKey={`group:${group.id}`}
        placeholder={`Message ${group.name}, @ to mention one of them`}
        mentions={mentions}
        onSend={async (t) => {
          try {
            await api.sendGroup(group.id, t);
            return true;
          } catch (err) {
            toast(`Not sent: ${(err as Error).message}`, "err");
            return false;
          }
        }}
      />
    </div>
  );
}

// ---------------------------------------------------------------- computer

const TerminalView = lazy(() => import("../components/computer/TerminalView"));
const PreviewPanel = lazy(() => import("../components/preview/PreviewPanel"));

export function ComputerPage() {
  const [status, setStatus] = useState<{ provider: string; state: string; detail?: string } | null>(null);
  const [path, setPath] = useState("/workspace");
  const [items, setItems] = useState<{ name: string; type: "file" | "dir"; size?: number }[] | null>(null);
  const [file, setFile] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const [searchParams] = useSearchParams();
  const [view, setView] = useState<"Files" | "Terminal" | "Preview">(searchParams.get("view") === "preview" ? "Preview" : "Files");
  const load = async (p = path) => {
    setErr("");
    setFile(null);
    try {
      setItems(await api.files(p));
    } catch (e) {
      setItems([]);
      setErr((e as Error).message);
    }
  };
  useEffect(() => {
    api.computer().then(setStatus);
  }, []);
  useEffect(() => {
    load(path);
  }, [path]); // eslint-disable-line react-hooks/exhaustive-deps
  const crumbs = path.split("/").filter(Boolean);
  return (
    <div className="flex h-full flex-1 flex-col">
      <PageHeader
        title="Computer"
        sub="One always-on Linux machine, shared by every bot on your account"
        width={960}
        icon={<Terminal size={21} strokeWidth={2.2} />}
        actions={
          <button className="btn btn-ghost h-8 w-8 p-0" onClick={() => { load(); api.computer().then(setStatus); }} aria-label="Refresh">
            <RefreshCw size={15} />
          </button>
        }
      />
      <Page width={960}>
        <div className="rounded-xl bg-card shadow-card mb-5 flex flex-wrap items-center gap-4 p-4">
          <span className={`h-2.5 w-2.5 rounded-full ${status?.state === "running" ? "bg-success" : "bg-muted"}`} />
          <div className="min-w-0 flex-1">
            <div className="text-[14px] font-medium capitalize">{status ? `${status.state} · ${status.provider}` : "Checking…"}</div>
            <div className="text-[12.5px] text-muted-foreground">{status?.detail}</div>
          </div>
          {status?.provider === "cloudflare-container" && status.state === "running" && (
            <button className="btn btn-outline h-8" onClick={async () => { try { await api.sleepComputer(); toast("Computer is going to sleep"); } catch (e) { toast((e as Error).message, "err"); } setStatus(await api.computer()); }}>
              <Moon size={14} /> Sleep now
            </button>
          )}
        </div>
        <Segmented
          label="View"
          className="mb-3 w-72 max-w-full"
          value={view}
          options={["Files", "Terminal", "Preview"] as const}
          onChange={(v) => {
            setView(v);
            // The terminal may have changed files.
            if (v === "Files") load();
          }}
        />
        {view === "Preview" ? (
          <div className="rounded-xl bg-card shadow-card flex h-[min(720px,calc(100dvh-260px))] min-h-[420px] flex-col overflow-hidden">
            <Suspense fallback={<div className="px-4 py-10 text-center text-sm text-muted-foreground">Loading the preview…</div>}>
              <PreviewPanel className="flex-1" />
            </Suspense>
          </div>
        ) : view === "Terminal" ? (
          <div className="rounded-xl bg-card shadow-card overflow-hidden">
            <Suspense fallback={<div className="px-4 py-10 text-center text-sm text-muted-foreground">Loading the terminal…</div>}>
              <TerminalView />
            </Suspense>
          </div>
        ) : (
          <div className="rounded-xl bg-card shadow-card overflow-hidden">
            <div className="flex items-center gap-1 border-b border-border px-3 py-2 font-mono text-[12.5px]">
              <button className="rounded px-1.5 py-0.5 text-muted-foreground hover:bg-muted hover:text-foreground" onClick={() => setPath("/")}>/</button>
              {crumbs.map((c, i) => (
                <span key={i} className="flex items-center gap-1">
                  <button className="rounded px-1.5 py-0.5 hover:bg-muted" onClick={() => setPath(`/${crumbs.slice(0, i + 1).join("/")}`)}>{c}</button>
                  {i < crumbs.length - 1 && <span className="text-muted-foreground">/</span>}
                </span>
              ))}
            </div>
            {file ? (
              <div>
                <div className="border-b border-border px-3 py-2">
                  <button className="btn btn-ghost h-7 px-2 text-[12.5px]" onClick={() => setFile(null)}><ArrowLeft size={13} /> Back</button>
                </div>
                <FilePreview path={file} />
              </div>
            ) : (
              <div className="divide-y divide-border">
                {path !== "/" && (
                  <button className="flex w-full items-center gap-2.5 px-4 py-2 text-left text-[13px] text-muted-foreground hover:bg-muted" onClick={() => setPath(path.split("/").slice(0, -1).join("/") || "/")}>
                    <ArrowLeft size={14} /> ..
                  </button>
                )}
                {items?.map((it) => (
                  <button
                    key={it.name}
                    className="flex w-full items-center gap-2.5 px-4 py-2 text-left text-[13px] hover:bg-muted"
                    onClick={() => {
                      const p = `${path === "/" ? "" : path}/${it.name}`;
                      if (it.type === "dir") setPath(p);
                      else setFile(p);
                    }}
                  >
                    {it.type === "dir" ? <Folder size={15} className="text-primary" /> : <File size={15} className="text-muted-foreground" />}
                    <span className="flex-1 font-mono text-[12.5px]">{it.name}</span>
                    {it.size != null && <span className="text-[11.5px] text-muted-foreground">{it.size < 1024 ? `${it.size} B` : `${(it.size / 1024).toFixed(1)} KB`}</span>}
                  </button>
                ))}
                {items?.length === 0 && <div className="px-4 py-8 text-center text-sm text-muted-foreground">{err || "Empty. Ask a bot to make something."}</div>}
              </div>
            )}
          </div>
        )}
      </Page>
    </div>
  );
}

// ---------------------------------------------------------------- skills & shared memory

export function SkillsPage() {
  const { data: skills, ...skillsLoad } = useLoad<Skill[]>(() => api.skills(), []);
  const { data: shared, ...sharedLoad } = useLoad<MemoryItem[]>(() => api.sharedMemory(), []);
  const { busy, run } = useAction();
  const [open, setOpen] = useState<string | null>(null);
  const [form, setForm] = useState<{ name: string; description: string; body: string } | null>(null);
  const removeSkill = async (s: Skill) => {
    if (!(await confirmAction({ title: `Delete ${s.name}?`, body: "Every agent on your account loses this playbook.", action: "Delete skill" }))) return;
    if (await run(() => api.deleteSkill(s.id), `Deleted ${s.name}`)) void skillsLoad.reload();
  };
  const forget = async (m: MemoryItem) => {
    if (!(await confirmAction({ title: "Forget this for every agent?", body: `“${m.content.slice(0, 200)}”`, action: "Forget" }))) return;
    if (await run(() => api.deleteShared(m.id))) void sharedLoad.reload();
  };
  return (
    <div className="flex h-full flex-1 flex-col">
      <PageHeader title="Skills & memory" sub="Reusable playbooks and facts every bot on your account can use" icon={<Sparkles size={21} strokeWidth={2.2} />} actions={<button className="btn btn-primary h-8" onClick={() => setForm({ name: "", description: "", body: "" })}><Plus size={14} /> Skill</button>} />
      <Page>
        {form && (
          <div className="rounded-xl bg-card shadow-card mb-5 space-y-3 p-4">
            <Field label="Name"><input className="input font-mono" placeholder="weekly-report" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
            <Field label="When to use it"><input className="input" placeholder="Compile the weekly metrics report" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></Field>
            <Field label="Instructions (Markdown)"><textarea className="input min-h-40 font-mono text-[12.5px]" value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} /></Field>
            <div className="flex justify-end gap-2">
              <button className="btn btn-ghost" onClick={() => setForm(null)}>Cancel</button>
              <button className="btn btn-primary" disabled={busy} onClick={async () => { if (await run(() => api.addSkill(form))) { setForm(null); void skillsLoad.reload(); } }}>{busy ? "Saving…" : "Save skill"}</button>
            </div>
          </div>
        )}
        <h2 className="section-label mb-2">Skills · {skills?.length ?? 0}</h2>
        <div className="space-y-2">
          {!skills && skillsLoad.error && <LoadError what="your skills" error={skillsLoad.error} onRetry={skillsLoad.reload} />}
          {skills?.map((s) => (
            <div key={s.id} className="rounded-xl bg-card shadow-card overflow-hidden">
              <button className="flex w-full items-center gap-3 px-4 py-3 text-left" onClick={() => setOpen(open === s.id ? null : s.id)}>
                <Sparkles size={15} className="text-primary" />
                <span className="min-w-0 flex-1">
                  <span className="block font-mono text-[13px] font-medium">{s.name}</span>
                  <span className="block truncate text-[12.5px] text-muted-foreground">{s.description}</span>
                </span>
                <span className="text-[11.5px] text-muted-foreground">by {s.createdBy ?? "you"}</span>
              </button>
              {open === s.id && (
                <div className="border-t border-border px-4 py-3">
                  <Markdown text={s.body} />
                  <button className="btn btn-ghost mt-3 h-7 px-2 text-[12px] text-destructive" disabled={busy} onClick={() => void removeSkill(s)}><Trash2 size={12} /> Delete</button>
                </div>
              )}
            </div>
          ))}
          {skills?.length === 0 && <div className="rounded-xl border border-dashed border-strong p-6 text-center text-sm text-muted-foreground">No skills yet. After a bot finishes a task you'll want again, ask it to "save that as a skill".</div>}
        </div>
        <h2 className="section-label mt-8 mb-2">Shared memory · {shared?.length ?? 0}</h2>
        <div className="space-y-1.5">
          {!shared && sharedLoad.error && <LoadError what="shared memory" error={sharedLoad.error} onRetry={sharedLoad.reload} />}
          {shared?.map((m) => (
            <div key={m.id} className="group flex items-start gap-2 rounded-2xl bg-card shadow-card px-3 py-2.5 text-[13px]">
              <span className="flex-1">{m.content}</span>
              <button className="-m-2 flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground opacity-0 group-hover:opacity-100 hover:text-destructive focus-visible:opacity-100 pointer-coarse:opacity-100" disabled={busy} onClick={() => void forget(m)} aria-label="Forget"><Trash2 size={13} /></button>
            </div>
          ))}
          {shared?.length === 0 && <div className="text-sm text-muted-foreground">Facts every bot should know land here.</div>}
        </div>
      </Page>
    </div>
  );
}

/** Where OpenRouter sends the user back after they approve a key. */
export function OpenRouterCallbackPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [error, setError] = useState("");
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return; // the code is single-use; StrictMode would otherwise run this twice
    started.current = true;
    const code = params.get("code");
    // A connection's sign-in flow (Settings → Models): the server holds the verifier.
    const flow = params.get("flow");
    const connection = params.get("connection");
    if (code && flow && connection) {
      api
        .actOnAuth(connection, flow, "complete", { code })
        .then(async ({ flow: f }) => {
          if (f.phase !== "succeeded") throw new Error(f.message || "OpenRouter didn't finish the sign-in. Start again.");
          actions.setMe(await api.me());
          toast("OpenRouter connected");
          navigate(`/app/settings/models/${connection}`, { replace: true });
        })
        .catch((e) => setError((e as Error).message));
      return;
    }
    const verifier = takeOpenRouterVerifier();
    if (!code || !verifier) {
      setError("This sign-in link has expired. Start again from Settings → Models.");
      return;
    }
    api
      .exchangeOpenrouter(code, verifier)
      .then(async () => {
        actions.setMe(await api.me());
        toast("OpenRouter connected");
        navigate("/app/settings/models", { replace: true });
      })
      .catch((e) => setError((e as Error).message));
  }, []);
  return (
    <div className="flex flex-1 items-center justify-center p-8">
      {error ? (
        <Empty icon={<Sparkles size={22} />} title="Couldn't connect OpenRouter">
          <p className="mb-4 text-[13px] text-muted-foreground">{error}</p>
          <button className="btn btn-primary h-10" onClick={() => navigate("/app/settings/models", { replace: true })}>Back to Models</button>
        </Empty>
      ) : (
        <Thinking label="Connecting OpenRouter" />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- CLI login approval

export function CliApprovePage() {
  const [params] = useSearchParams();
  const [code, setCode] = useState(params.get("code") ?? "");
  const [done, setDone] = useState<"approved" | "denied" | null>(null);
  const [who, setWho] = useState<{ host: string; platform: string; ip: string; location: string; createdAt: number } | null | "unknown">(null);
  const me = useStore((s) => s.me);
  const valid = useMemo(() => /^[A-Z0-9]{4}-[A-Z0-9]{4}$/i.test(code.trim()), [code]);
  // Show which terminal is asking before anyone approves it (a link alone could be a phishing lure).
  useEffect(() => {
    setWho(null); // what's shown, and what Approve acts on, is always for the code in the box
    if (!valid) return;
    let live = true;
    api.cliRequest(code.trim()).then(
      (r) => live && setWho(r),
      () => live && setWho("unknown"),
    );
    return () => {
      live = false;
    };
  }, [code, valid]);
  const [deciding, setDeciding] = useState(false);
  const decide = async (approve: boolean) => {
    setDeciding(true);
    try {
      if (approve) await api.approveCli(code.trim());
      else await api.denyCli(code.trim());
      setDone(approve ? "approved" : "denied");
    } catch (e) {
      toast((e as Error).message, "err");
    } finally {
      setDeciding(false);
    }
  };
  const known = who && who !== "unknown" ? who : null;
  return (
    <div className="flex h-full flex-1 items-center justify-center p-6">
      <div className="w-full max-w-sm rounded-2xl bg-card p-6 text-center">
        <Terminal className="mx-auto text-foreground" />
        <h1 className="mt-3 text-lg font-medium">Sign in the shipwith CLI</h1>
        {done === "approved" ? (
          <p className="mt-2 text-sm text-muted-foreground">Done. That terminal is signed in as {me?.email}. You can close this tab.</p>
        ) : done === "denied" ? (
          <p className="mt-2 text-sm text-muted-foreground">Denied. That terminal won't be signed in.</p>
        ) : (
          <>
            <p className="mt-2 text-sm text-muted-foreground">Check the code matches the one in your terminal.</p>
            <input className="input mt-4 text-center font-mono text-lg tracking-widest uppercase" value={code} disabled={deciding} aria-label="Code from your terminal" onChange={(e) => setCode(e.target.value)} placeholder="ABCD-1234" />
            {known && (
              <div className="mt-4 rounded-xl bg-background px-4 py-3 text-left text-[13px] ring-1 ring-border">
                <div className="font-medium">
                  A terminal on <span className="font-mono">{known.host || "an unnamed machine"}</span>
                  {known.platform ? ` (${known.platform})` : ""} wants to act as {me?.email}.
                </div>
                <div className="mt-1 text-muted-foreground">
                  {[known.location, known.ip].filter(Boolean).join(" · ") || "Location unknown"} · {timeAgoShort(known.createdAt)}
                </div>
                <div className="mt-2 text-muted-foreground">Only approve if you just ran <span className="font-mono">shipwith login</span> yourself.</div>
              </div>
            )}
            {who === "unknown" && <p className="mt-3 text-[13px] text-destructive">That code has expired or was already used.</p>}
            <div className="mt-4 grid grid-cols-2 gap-2">
              <button className="btn btn-outline" disabled={!known || deciding} onClick={() => decide(false)}>
                Deny
              </button>
              <button className="btn btn-primary" disabled={!known || deciding} onClick={() => decide(true)}>
                Approve
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

const timeAgoShort = (at: number) => {
  const s = Math.round((Date.now() - at) / 1000);
  return s < 60 ? "just now" : `${Math.round(s / 60)} min ago`;
};
