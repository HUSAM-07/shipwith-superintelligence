import { Activity, Archive, Bell, Brain, ChevronDown, Copy, FolderOpen, Languages, LayoutGrid, Monitor, Pin, Play, Plus, Repeat, Settings2, Trash2, User, Volume2, X } from "@/components/icons";
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { avatarColor, describeCron, isValidCron, parseAvatar, type ApiProviderId, type BotSummary, type MemoryItem, type ProviderId, type Routine, type RunRecord } from "@shipwith/core";
import { AvatarEditor, type AvatarValue } from "./avatar/AvatarEditor";
import { BotOverview } from "./BotOverview";
import { speak } from "./chat/MessageActions";
import { MemoryPanel } from "@/components/agents-ui/components/memory-panel/memory-panel";
import { confirmAction } from "./Confirm";
import { LoadError } from "./LoadError";
import { api } from "../lib/api";
import { useAction, useLoad } from "../lib/async";
import { PROVIDER_MENU, recommendedFor } from "../lib/models";
import { actions, toast, useStore } from "../lib/store";
import { Toggle } from "./controls";
import { useBotActions } from "./BotActions";
import { RUN_DOT } from "../lib/tones";
import { Field, Segmented, timeAgo } from "./ui";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

const TABS = [
  { id: "Overview", icon: LayoutGrid },
  { id: "Profile", icon: User },
  { id: "Memory", icon: Brain },
  { id: "Routines", icon: Repeat },
  { id: "Runs", icon: Activity },
  { id: "Files", icon: FolderOpen },
  { id: "Preview", icon: Monitor },
] as const;
type Tab = (typeof TABS)[number]["id"];

/** The computer's files; React Aria (the tree) only downloads with this tab. */
const FileTree = lazy(() => import("./files/FileTree"));
/** Live previews of the computer's dev servers. */
const PreviewPanel = lazy(() => import("./preview/PreviewPanel"));

export function BotPanel({ bot, onClose, initialTab = "Overview" }: { bot: BotSummary; onClose: () => void; initialTab?: Tab }) {
  const [tab, setTab] = useState<Tab>(initialTab);
  return (
    <aside className="flex h-full w-full flex-col overflow-hidden bg-background">
      <div className="relative flex shrink-0 items-center justify-center px-12 pt-4 pb-2">
        <span className="truncate text-[15px] font-medium tracking-[-0.015em]">{bot.name}</span>
        <button className="absolute top-2.5 right-2.5 flex size-9 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground" onClick={onClose} aria-label="Close the panel">
          <X size={15} weight="bold" />
        </button>
      </div>
      {/* Seven views: icons named in a tooltip (and for screen readers); the open one shows its name. Arrow keys move between them. */}
      <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)} className="min-h-0 flex-1 gap-0">
        <TabsList aria-label="Panel" className="h-auto w-full justify-start gap-1 rounded-none bg-transparent px-3 pb-2">
          {TABS.map(({ id, icon: Icon }) => (
            <Tooltip key={id}>
              <TooltipTrigger asChild>
                <TabsTrigger value={id} aria-label={id} className="h-9 flex-none gap-1.5 rounded-lg px-2.5 text-[12.5px] text-muted-foreground hover:bg-accent hover:text-foreground data-active:bg-secondary data-active:text-foreground data-active:shadow-none">
                  <Icon size={15} weight={tab === id ? "fill" : "regular"} />
                  {tab === id && <span>{id}</span>}
                </TabsTrigger>
              </TooltipTrigger>
              {tab !== id && <TooltipContent side="bottom">{id}</TooltipContent>}
            </Tooltip>
          ))}
        </TabsList>
        {/* The preview fills the panel edge to edge, with its own toolbar. */}
        <TabsContent value={tab} className={tab === "Preview" ? "relative flex min-h-0 flex-col border-t border-border" : "relative min-h-0 overflow-y-auto px-3 pt-1 pb-6"}>
          {tab === "Preview" && (
            <Suspense fallback={<div className="py-6 text-center text-[13px] text-muted-foreground">Loading the preview…</div>}>
              <PreviewPanel className="flex-1" />
            </Suspense>
          )}
          {tab === "Overview" && <BotOverview bot={bot} onTab={setTab} />}
          {tab === "Profile" && <Profile key={bot.id} bot={bot} />}
          {tab === "Memory" && <Memory bot={bot} />}
          {tab === "Routines" && <Routines bot={bot} />}
          {tab === "Runs" && <Runs bot={bot} />}
          {tab === "Files" && (
            <Suspense fallback={<div className="py-6 text-center text-[13px] text-muted-foreground">Loading files…</div>}>
              <FileTree />
            </Suspense>
          )}
        </TabsContent>
      </Tabs>
    </aside>
  );
}

const LANGUAGES = ["en-US", "en-GB", "ar", "es", "fr", "de", "it", "pt-BR", "nl", "sv", "pl", "tr", "ru", "uk", "hi", "ur", "bn", "id", "ms", "zh-CN", "ja", "ko"];
const languageName = (tag: string) => {
  try {
    return new Intl.DisplayNames([navigator.language], { type: "language" }).of(tag) ?? tag;
  } catch {
    return tag;
  }
};
const SPEEDS = ["0.75×", "1×", "1.25×", "1.5×"] as const;

function useVoices(): SpeechSynthesisVoice[] {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(() => ("speechSynthesis" in window ? speechSynthesis.getVoices() : []));
  useEffect(() => {
    if (!("speechSynthesis" in window)) return;
    const load = () => setVoices(speechSynthesis.getVoices());
    speechSynthesis.addEventListener("voiceschanged", load);
    return () => speechSynthesis.removeEventListener("voiceschanged", load);
  }, []);
  return voices;
}

/** The agent editor: character, name, label, description, language, notifications, voice. */
function Profile({ bot }: { bot: BotSummary }) {
  const avatar = parseAvatar(bot.avatar ?? null, bot.id);
  const [look, setLook] = useState<AvatarValue>({ shape: avatar.shape, face: avatar.face, color: avatarColor(bot.color) });
  const [text, setText] = useState({ name: bot.name, label: bot.label ?? "", role: bot.role });
  const voices = useVoices();
  const lookTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const save = async (patch: Partial<BotSummary>) => {
    try {
      actions.upsertBot(await api.updateBot(bot.id, patch));
    } catch (err) {
      toast((err as Error).message, "err");
    }
  };
  // The character saves a moment after you stop changing it (the arc scrolls through shapes).
  const changeLook = (v: AvatarValue) => {
    setLook(v);
    clearTimeout(lookTimer.current);
    lookTimer.current = setTimeout(() => save({ avatar: { shape: v.shape, face: v.face }, color: v.color }), 350);
  };
  useEffect(() => () => clearTimeout(lookTimer.current), []);
  const blurSave = (key: "name" | "label" | "role") => {
    const v = text[key].trim();
    if (key === "name" && !v) return setText({ ...text, name: bot.name });
    if (v !== (bot[key] ?? "")) save({ [key]: v });
  };
  const lang = bot.language ?? "auto";
  const voiceList = voices.filter((v) => lang === "auto" || v.lang.toLowerCase().startsWith(lang.split("-")[0].toLowerCase()));
  const rate = bot.voice?.rate ?? 1;
  const preview = () => speak(`Hi, I'm ${bot.name}. ${bot.label ? `${bot.label}.` : "Ready when you are."}`, bot, `preview-${bot.id}`, () => {});

  return (
    <div className="space-y-4">
      <AvatarEditor value={look} onChange={changeLook} />

      <div className="divide-y divide-border rounded-2xl bg-card">
        <EditRow label="Name">
          <input className="w-full rounded-lg bg-muted px-3 py-2 text-[14px] outline-none focus:ring-2 focus:ring-ring" value={text.name} maxLength={40} onChange={(e) => setText({ ...text, name: e.target.value })} onBlur={() => blurSave("name")} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
        </EditRow>
        <EditRow label="Label">
          <input className="w-full rounded-lg bg-muted px-3 py-2 text-[14px] outline-none placeholder:text-tertiary focus:ring-2 focus:ring-ring" placeholder="Manager, marketing, painter" value={text.label} maxLength={60} onChange={(e) => setText({ ...text, label: e.target.value })} onBlur={() => blurSave("label")} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
        </EditRow>
        <EditRow label="Description" top>
          <textarea className="min-h-24 w-full resize-y rounded-lg bg-muted px-3 py-2 text-[13.5px] outline-none placeholder:text-tertiary focus:ring-2 focus:ring-ring" placeholder="What this agent is for. It reads this on every wake." value={text.role} onChange={(e) => setText({ ...text, role: e.target.value })} onBlur={() => blurSave("role")} />
        </EditRow>
      </div>

      <div className="divide-y divide-border rounded-2xl bg-card">
        <div className="flex items-center gap-3 px-3.5 py-3">
          <Languages size={17} className="text-muted-foreground" />
          <span className="flex-1 text-[14px]">Language</span>
          <select className="h-8 max-w-[150px] rounded-lg bg-background px-2 text-[13px] ring-1 ring-border outline-none" value={lang} onChange={(e) => save({ language: e.target.value })} aria-label="Language">
            <option value="auto">Auto-detect</option>
            {LANGUAGES.map((l) => (
              <option key={l} value={l}>
                {languageName(l)}
              </option>
            ))}
          </select>
        </div>
        <div className="flex items-center gap-3 px-3.5 py-3">
          <Bell size={17} className="text-muted-foreground" />
          <span className="min-w-0 flex-1">
            <span className="block text-[14px]">Notifications</span>
            <span className="block text-[12px] text-muted-foreground">Notify when this agent finishes background work</span>
          </span>
          <Toggle checked={bot.notify !== false} onChange={(v) => save({ notify: v })} ariaLabel="Notify when this agent finishes" />
        </div>
      </div>

      <div className="space-y-3 rounded-2xl bg-card px-3.5 py-3">
        <div className="flex items-center gap-3">
          <Volume2 size={17} className="text-muted-foreground" />
          <span className="flex-1 text-[14px]">Voice</span>
          <button type="button" onClick={preview} aria-label="Preview voice" className="flex h-7 w-7 items-center justify-center rounded-full text-foreground-2 hover:bg-accent">
            <Play size={13} weight="fill" />
          </button>
          <select
            className="h-8 max-w-[140px] rounded-lg bg-background px-2 text-[13px] ring-1 ring-border outline-none"
            value={bot.voice?.name ?? ""}
            onChange={(e) => save({ voice: { name: e.target.value || null, rate } })}
            aria-label="Voice"
          >
            <option value="">Default</option>
            {voiceList.map((v) => (
              <option key={v.voiceURI} value={v.name}>
                {v.name.replace(/\s*\(.*\)$/, "")}
              </option>
            ))}
          </select>
        </div>
        <div>
          <div className="mb-1.5 text-[12px] text-muted-foreground">Playback speed</div>
          <Segmented value={`${rate}×` as (typeof SPEEDS)[number]} options={SPEEDS} onChange={(v) => save({ voice: { name: bot.voice?.name ?? null, rate: Number(v.replace("×", "")) } })} />
        </div>
      </div>

      <Advanced bot={bot} />
    </div>
  );
}

function EditRow({ label, top, children }: { label: string; top?: boolean; children: ReactNode }) {
  return (
    <label className={`flex gap-3 px-3.5 py-2.5 ${top ? "items-start" : "items-center"}`}>
      <span className={`w-[84px] shrink-0 text-[14px] ${top ? "pt-2" : ""}`}>{label}</span>
      <span className="min-w-0 flex-1">{children}</span>
    </label>
  );
}

/** Settings people change less: project, timezone, model id, heartbeat, webhook, pin/hide/delete. */
function Advanced({ bot }: { bot: BotSummary }) {
  const projects = useStore((s) => s.projects);
  const botActions = useBotActions(bot);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ provider: bot.provider ?? ("openrouter" as ProviderId), model: bot.model ?? "", timezone: bot.timezone, projectId: bot.projectId ?? "", heartbeat: bot.heartbeatMinutes ? String(bot.heartbeatMinutes) : "", bgProvider: bot.background?.provider ?? "", bgModel: bot.background?.model ?? "" });
  const [webhook, setWebhook] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    setForm({ provider: bot.provider ?? "openrouter", model: bot.model ?? "", timezone: bot.timezone, projectId: bot.projectId ?? "", heartbeat: bot.heartbeatMinutes ? String(bot.heartbeatMinutes) : "", bgProvider: bot.background?.provider ?? "", bgModel: bot.background?.model ?? "" });
    if (open) api.bot(bot.id).then((b) => setWebhook(b.webhookUrl)).catch(() => {});
  }, [bot.id, open]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    setSaving(true);
    try {
      const b = await api.updateBot(bot.id, { model: form.model || null, provider: form.provider, timezone: form.timezone, projectId: form.projectId || null, heartbeatMinutes: form.heartbeat ? Number(form.heartbeat) : null, ...(form.provider === "claude-code" ? { background: form.bgProvider ? { provider: form.bgProvider as ApiProviderId, model: form.bgModel || null } : null } : {}) } as Partial<BotSummary>);
      actions.upsertBot(b);
      toast("Saved", "ok");
    } catch (err) {
      toast((err as Error).message, "err");
    } finally {
      setSaving(false);
    }
  };

  const toggle = async (key: "pinned" | "hidden") => {
    const b = await api.updateBot(bot.id, { [key]: !bot[key] });
    actions.upsertBot(b);
  };

  return (
    <div className="rounded-2xl bg-card">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex w-full items-center gap-3 px-3.5 py-3 text-left text-[14px]">
        <Settings2 size={17} className="text-muted-foreground" />
        <span className="flex-1">More settings</span>
        <ChevronDown size={15} className={`text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div className="space-y-4 border-t border-border px-3.5 pt-3 pb-4">
          <div className="grid grid-cols-2 gap-2">
            <Field label="Timezone">
              <input className="input" value={form.timezone} onChange={(e) => setForm({ ...form, timezone: e.target.value })} />
            </Field>
            <Field label="Project">
              <select className="input" value={form.projectId} onChange={(e) => setForm({ ...form, projectId: e.target.value })}>
                <option value="">None</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.emoji} {p.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-2">
            <Field label="Provider">
              <select className="input" value={form.provider} onChange={(e) => setForm({ ...form, provider: e.target.value as ProviderId, model: "" })}>
                {PROVIDER_MENU.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Model id">
              <input className="input font-mono text-[12.5px]" placeholder={form.provider === "litellm" ? "your proxy's model name" : (recommendedFor(form.provider)[2]?.id ?? recommendedFor(form.provider)[0]?.id ?? "")} value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} />
            </Field>
          </div>
          <p className="-mt-2 text-[12px] text-muted-foreground">Or pick one from the model menu in the composer. An empty model uses the provider's default.</p>
          {form.provider === "claude-code" && (
            <>
              <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-2">
                <Field label="Background work on">
                  <select className="input" value={form.bgProvider} onChange={(e) => setForm({ ...form, bgProvider: e.target.value, bgModel: "" })}>
                    <option value="">First connected</option>
                    {PROVIDER_MENU.filter((p) => p.id !== "claude-code").map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Background model id">
                  <input className="input font-mono text-[12.5px]" placeholder="provider's default" disabled={!form.bgProvider} value={form.bgModel} onChange={(e) => setForm({ ...form, bgModel: e.target.value })} />
                </Field>
              </div>
              <p className="-mt-2 text-[12px] text-muted-foreground">Chat runs in your own Claude Code on your plan. Routines, heartbeats and webhooks run on this API provider instead.</p>
            </>
          )}
          <Field label="Heartbeat (minutes)" hint="Off by default. Each heartbeat goes through a cheap gate model first, so a quiet agent costs almost nothing.">
            <input className="input" type="number" min={5} placeholder="off" value={form.heartbeat} onChange={(e) => setForm({ ...form, heartbeat: e.target.value })} />
          </Field>
          <button className="btn btn-primary w-full" onClick={save} disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </button>

          <div className="space-y-2 border-t border-border pt-4">
            <span className="label">Webhook (wakes this agent)</span>
            <div className="flex gap-2">
              <input className="input font-mono text-[11px]" readOnly value={webhook} />
              <button className="btn btn-outline h-10 w-10 p-0" onClick={() => navigator.clipboard.writeText(webhook).then(() => toast("Copied"))} aria-label="Copy webhook URL">
                <Copy size={14} />
              </button>
            </div>
            <p className="text-xs text-muted-foreground">POST any payload. A cheap model decides whether it deserves a full turn.</p>
          </div>

          <div className="flex gap-2 border-t border-border pt-4">
            <button className="btn btn-outline flex-1" onClick={() => toggle("pinned")}>
              <Pin size={14} /> {bot.pinned ? "Unpin" : "Pin"}
            </button>
            <button className="btn btn-outline flex-1" onClick={() => botActions.update({ hidden: !bot.hidden }, bot.hidden ? `${bot.name} is back` : `Archived ${bot.name}: its routines and heartbeat are paused`)}>
              <Archive size={14} /> {bot.hidden ? "Unarchive" : "Archive"}
            </button>
            <button className="btn btn-outline text-destructive" onClick={() => botActions.confirm("delete")} aria-label="Delete agent">
              <Trash2 size={14} />
            </button>
            {botActions.dialogs}
          </div>
        </div>
      )}
    </div>
  );
}

const SCOPES: Record<"core" | "long", string> = { core: "Core", long: "Long-term" };
const scopeOf = (category: string): "core" | "long" => (category === SCOPES.core ? "core" : "long");
const day = (at: number) => new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });

function Memory({ bot }: { bot: BotSummary }) {
  const list = useLoad(() => api.memory(bot.id), [bot.id]);
  const lastMemory = useStore((s) => s.lastMemory);
  /** What you wrote that the server didn't take, so it isn't lost. */
  const [unsaved, setUnsaved] = useState<{ text: string; category: string } | null>(null);
  const { busy, run } = useAction();
  useEffect(() => {
    if (lastMemory) void list.reload();
  }, [lastMemory?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  /** The panel already shows the change; a refusal says so and brings back what the server has. */
  const save = (change: () => Promise<unknown>) =>
    change().catch((e) => {
      toast(`Couldn't change its memory: ${(e as Error).message}`, "err");
      void list.reload();
    });
  const add = async (m: { id: string; text: string; category: string }) => {
    list.set((all) => [...all, { id: m.id, scope: scopeOf(m.category), content: m.text, tags: [], createdAt: Date.now() }]);
    try {
      const saved = await api.addMemory(bot.id, { scope: scopeOf(m.category), content: m.text });
      list.set((all) => all.map((x) => (x.id === m.id ? saved : x)));
      return true;
    } catch {
      list.set((all) => all.filter((x) => x.id !== m.id));
      setUnsaved({ text: m.text, category: m.category });
      return false;
    }
  };

  if (!list.data) return list.error ? <LoadError what="its memory" error={list.error} onRetry={list.reload} /> : <div className="h-64 animate-pulse rounded-2xl bg-muted" />;
  return (
    <div className="space-y-4">
      <MemoryPanel
        key={bot.id}
        title="What it remembers"
        memories={list.data.filter((m) => m.scope !== "shared").map((m) => ({ id: m.id, text: m.content, category: SCOPES[m.scope === "core" ? "core" : "long"], date: day(m.createdAt) }))}
        categories={[SCOPES.core, SCOPES.long]}
        maxHeight={420}
        labels={{ placeholder: "Teach it something…", empty: "Nothing yet. It saves what it learns, or teach it something below.", newCategory: "Kind of memory" }}
        onChange={() => {}} // controlled: the handlers below change the list
        onAdd={(m) => void add(m)}
        onEdit={(id, text) => {
          list.set((all) => all.map((m) => (m.id === id ? { ...m, content: text } : m)));
          void save(() => api.updateMemory(bot.id, id, text));
        }}
        onForget={(id) => {
          list.set((all) => all.filter((m) => m.id !== id));
          void save(() => api.deleteMemory(bot.id, id));
        }}
        onRestore={(m) => void add(m)}
      />
      {unsaved && (
        <div role="alert" className="flex items-start gap-2 rounded-xl bg-destructive-subtle px-3 py-2.5 text-[12.5px]">
          <span className="min-w-0 flex-1">
            Not saved: “{unsaved.text}”
          </span>
          <button
            type="button"
            className="shrink-0 font-medium"
            disabled={busy}
            onClick={() => run(async () => (await add({ ...unsaved, id: crypto.randomUUID() })) && setUnsaved(null))}
          >
            Try again
          </button>
          <button type="button" className="shrink-0 text-muted-foreground" onClick={() => setUnsaved(null)}>
            Dismiss
          </button>
        </div>
      )}
      <p className="px-1 text-[12.5px] text-muted-foreground">Core memory is in every prompt; long-term memory is searched when relevant. What every agent shares is under Skills &amp; memory.</p>
    </div>
  );
}

const PRESETS = [
  { label: "Weekdays 9am", cron: "0 9 * * 1-5" },
  { label: "Daily 8am", cron: "0 8 * * *" },
  { label: "Hourly", cron: "0 * * * *" },
  { label: "Mondays 10am", cron: "0 10 * * 1" },
];

function Routines({ bot }: { bot: BotSummary }) {
  const { data: list, error, reload: load } = useLoad<Routine[]>(() => api.routines(bot.id), [bot.id]);
  const { busy, run } = useAction();
  const [form, setForm] = useState({ name: "", cron: "0 9 * * 1-5", prompt: "" });
  const [adding, setAdding] = useState(false);
  const runs = useStore((s) => s.runs[bot.id]);
  useEffect(() => {
    if (runs) void load(); // a run may have added or moved one
  }, [runs?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const valid = isValidCron(form.cron);
  const add = async () => {
    if (!form.name.trim() || !valid) return;
    if (!(await run(() => api.addRoutine(bot.id, { ...form, tz: bot.timezone })))) return;
    setForm({ name: "", cron: "0 9 * * 1-5", prompt: "" });
    setAdding(false);
    load();
  };
  return (
    <div className="space-y-3">
      <p className="text-[12.5px] text-muted-foreground">Routines wake {bot.name} on a schedule, even when you're offline. Bots can also schedule their own.</p>
      {!list && error && <LoadError what="its routines" error={error} onRetry={load} />}
      {list?.map((r) => (
        <div key={r.id} className="rounded-2xl bg-card shadow-card p-3">
          <div className="flex items-center gap-2">
            <span className="flex-1 truncate text-[13.5px] font-medium">{r.name}</span>
            <Toggle checked={r.enabled} onChange={async () => { await run(() => api.updateRoutine(bot.id, r.id, { enabled: !r.enabled })); void load(); }} ariaLabel={`${r.name} enabled`} />
          </div>
          <div className="mt-1 text-[12px] text-muted-foreground">
            {describeCron(r.cron)} · {r.tz}
            {r.enabled && r.nextRunAt ? ` · next ${new Date(r.nextRunAt).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" })}` : ""}
          </div>
          {r.prompt && <p className="mt-2 line-clamp-3 text-[12.5px] text-foreground-2">{r.prompt}</p>}
          <div className="mt-2 flex gap-1">
            <button className="btn btn-ghost h-8 px-2.5 text-[12.5px]" disabled={busy} onClick={() => void run(() => api.runRoutine(bot.id, r.id), `Running ${r.name}`)}>
              <Play size={12} /> Run now
            </button>
            <button className="btn btn-ghost h-8 px-2.5 text-[12.5px]" disabled={busy} onClick={async () => { if ((await confirmAction({ title: `Delete ${r.name}?`, body: `${bot.name} stops doing this on its schedule. To stop it for a while, switch it off instead.`, action: "Delete routine" })) && (await run(() => api.deleteRoutine(bot.id, r.id)))) void load(); }}>
              <Trash2 size={12} /> Delete
            </button>
          </div>
        </div>
      ))}
      {list?.length === 0 && !adding && <div className="rounded-2xl border border-dashed border-strong p-4 text-center text-[12.5px] text-muted-foreground">No routines yet.</div>}
      {adding ? (
        <div className="space-y-3 rounded-2xl bg-card shadow-card p-3">
          <Field label="Name">
            <input className="input" placeholder="Morning briefing" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </Field>
          <Field label="Schedule" hint={valid ? `${describeCron(form.cron)} (${bot.timezone})` : "min hour day month weekday"}>
            <input className={`input font-mono text-[12.5px] ${valid ? "" : "border-destructive"}`} value={form.cron} onChange={(e) => setForm({ ...form, cron: e.target.value })} />
          </Field>
          <div className="flex flex-wrap gap-1.5">
            {PRESETS.map((p) => (
              <button key={p.cron} className="chip hover:border-strong" onClick={() => setForm({ ...form, cron: p.cron })}>
                {p.label}
              </button>
            ))}
          </div>
          <Field label="What should it do?">
            <textarea className="input min-h-20 text-[13px]" placeholder="Check my calendar and inbox, then send me a 5-bullet briefing." value={form.prompt} onChange={(e) => setForm({ ...form, prompt: e.target.value })} />
          </Field>
          <div className="flex gap-2">
            <button className="btn btn-ghost flex-1" onClick={() => setAdding(false)}>Cancel</button>
            <button className="btn btn-primary flex-1" disabled={!form.name.trim() || !valid || busy} onClick={add}>Add routine</button>
          </div>
        </div>
      ) : (
        <button className="btn btn-outline w-full" onClick={() => setAdding(true)}>
          <Plus size={14} /> New routine
        </button>
      )}
    </div>
  );
}


function Runs({ bot }: { bot: BotSummary }) {
  const { data: runs, error, reload } = useLoad<RunRecord[]>(() => api.runs(bot.id), [bot.id]);
  const live = useStore((s) => s.runs[bot.id]);
  useEffect(() => {
    if (live) void reload();
  }, [live?.id, live?.status]); // eslint-disable-line react-hooks/exhaustive-deps
  const total = (runs ?? []).reduce((n, r) => n + (r.usage?.cost ?? 0), 0);
  return (
    <div className="space-y-2">
      <p className="text-[12.5px] text-muted-foreground">
        Every wake is a durable run on <span className="font-medium text-foreground-2">{runs?.[0]?.engine ?? "the run engine"}</span>. Recent spend: ${total.toFixed(4)}.
      </p>
      {!runs && error && <LoadError what="its runs" error={error} onRetry={reload} />}
      {runs?.map((r) => (
        <Link
          key={r.id}
          to={`/app/bot/${bot.id}/run/${r.id}`}
          className="group block rounded-2xl bg-card p-3 text-[12.5px] shadow-card transition-shadow hover:ring-1 hover:ring-strong"
        >
          <div className="flex items-center gap-2">
            <span className={`h-2 w-2 rounded-full ${RUN_DOT[r.status] ?? "bg-muted-foreground"}`} />
            <span className="font-medium capitalize">{r.status.replace("_", " ")}</span>
            <span className="text-muted-foreground">· {r.primaryKind.replace("_", " ")}</span>
            <span className="ml-auto text-muted-foreground">{timeAgo(r.startedAt)}</span>
          </div>
          <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground">
            <span>{r.steps} steps</span>
            <span>{(r.usage.promptTokens / 1000).toFixed(1)}k in · {r.usage.cachedTokens ? `${Math.round((r.usage.cachedTokens / Math.max(1, r.usage.promptTokens)) * 100)}% cached` : "no cache"}</span>
            <span>${r.usage.cost.toFixed(4)}</span>
            {r.loadedTools.length > 0 && <span>+{r.loadedTools.join(", ")}</span>}
          </div>
          {r.error && <div className="mt-1.5 text-destructive">{r.error}</div>}
          <div className="mt-1.5 text-[12px] text-muted-foreground transition-colors group-hover:text-foreground">View trace →</div>
        </Link>
      ))}
      {runs?.length === 0 && <div className="text-[12.5px] text-muted-foreground">No runs yet.</div>}
    </div>
  );
}
