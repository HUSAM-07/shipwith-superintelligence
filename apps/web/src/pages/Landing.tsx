// The marketing page, laid out like cloudflare.com (the .cf layer in index.css): a white page with a
// dotted gutter, one framed 1200px column with square markers where its hairlines meet, centred
// headlines, orange hero and closing blocks, pill buttons. Its live demos are the product's own
// components: the iPhone scenes (components/marketing/PhoneScenes.tsx) and the CLI terminals
// (components/marketing/CliTerminal.tsx, Terminal Animation from cult-ui).
import { ArrowRight, ArrowUpRight, Bell, Bot, Brain, Check, Clock, Copy, Cpu, Download, Globe, Loader2, MessageCircle, Moon, Repeat, Send, ShieldCheck, Sun, Terminal as TerminalIcon, TriangleAlert, Users, Webhook, Zap } from "@/components/icons";
import { MotionConfig } from "motion/react";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { GithubIcon, ServiceIcon, SlackIcon, Sparkle } from "@/components/Brand";
import { PhoneScenes } from "@/components/marketing/PhoneScenes";
import { PixelDawn } from "@/components/marketing/PixelDawn";
import { BlurFade } from "@/components/ui/blur-fade";
import { Marquee } from "@/components/ui/marquee";
import { NumberTicker } from "@/components/ui/number-ticker";
import { CliTerminal, ComputerTerminal } from "@/components/marketing/CliTerminal";
import { CodeBlock } from "@/components/ui/code-block";
import { getToken } from "../lib/api";
import { desktop, MAC_DOWNLOAD, useMacDownload } from "../lib/desktop";
import { useTheme } from "../lib/theme";
import { Avatar, Logo, Wordmark } from "../components/ui";

/** Square markers on the four corners of the nearest positioned block. */
function Corners() {
  return (
    <>
      <span aria-hidden className="cf-mark -top-[5px] -left-[5px]" />
      <span aria-hidden className="cf-mark -top-[5px] -right-[5px]" />
      <span aria-hidden className="cf-mark -bottom-[5px] -left-[5px]" />
      <span aria-hidden className="cf-mark -right-[5px] -bottom-[5px]" />
    </>
  );
}

function InstallPill({ className = "cf-pill-glass" }: { className?: string }) {
  const [copied, setCopied] = useState(false);
  const cmd = "npm i -g shipwith";
  return (
    <button
      onClick={() => navigator.clipboard?.writeText(cmd).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}
      className={`cf-pill ${className} font-mono text-[14px]`}
      aria-label={`Copy ${cmd}`}
    >
      {cmd}
      {copied ? <Check size={15} /> : <Copy size={15} className="opacity-70" />}
    </button>
  );
}

/** The Mac app, which keeps this Mac online as a runner. Hidden inside the app itself. */
function MacDownloadPill({ className = "cf-pill-glass" }: { className?: string }) {
  const href = useMacDownload();
  if (desktop) return null;
  return (
    <a href={href} className={`cf-pill ${className}`}>
      <Download size={15} /> Download for Mac
    </a>
  );
}

/** A centred section headline inside the column, with room above it. */
function SectionHead({ title, sub, large = false }: { title: ReactNode; sub?: ReactNode; large?: boolean }) {
  return (
    <BlurFade inView className="px-6 pt-24 pb-14 text-center sm:pt-32 sm:pb-16">
      <h2 className={`cf-h2 mx-auto max-w-[1080px] ${large ? "cf-h2-lg" : ""}`}>{title}</h2>
      {sub && <p className="cf-sub mx-auto mt-4 max-w-[720px]">{sub}</p>}
    </BlurFade>
  );
}

/** A framed block in the column: hairlines top and bottom, markers on the corners. */
function Frame({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <div className={`relative border-y border-border ${className}`}>
      <Corners />
      {children}
    </div>
  );
}

const NAV = [
  ["#product", "Product"],
  ["#why", "Why shipwith"],
  ["#how", "How it works"],
  ["#features", "Features"],
] as const;

const SURFACES = [
  { icon: <Globe size={20} />, name: "Web", body: "The full app: bots, projects, approvals, memory, routines, and the computer's files." },
  { icon: <TerminalIcon size={20} />, name: "Terminal", body: "An interactive TUI, plus scriptable send, approve and routine commands." },
  { icon: <Send size={20} />, name: "Telegram", body: "Your own Telegram bot. Switch bots with /use, and approve actions with buttons." },
  { icon: <SlackIcon size={19} />, name: "Slack", body: "Team bots in channels and DMs. Bind a bot to a channel, approve in the thread." },
];

// Real integrations only.
const WORKS_WITH: { name: string; mark: ReactNode }[] = [
  { name: "Gmail", mark: <ServiceIcon name="gmail" size={22} /> },
  { name: "Google Drive", mark: <ServiceIcon name="google-drive" size={22} /> },
  { name: "Google Docs", mark: <ServiceIcon name="google-docs" size={22} /> },
  { name: "Slack", mark: <ServiceIcon name="slack" size={22} /> },
  { name: "Telegram", mark: <Send size={22} weight="fill" className="text-chart-3" /> },
  { name: "GitHub", mark: <ServiceIcon name="github" size={22} /> },
  { name: "Supabase", mark: <ServiceIcon name="supabase" size={22} /> },
  { name: "Vercel", mark: <ServiceIcon name="vercel" size={22} /> },
  { name: "Claude", mark: <ServiceIcon name="claude" size={22} /> },
  { name: "OpenAI", mark: <ServiceIcon name="openai" size={22} /> },
  { name: "Gemini", mark: <Sparkle size={22} id="works-gemini" /> },
];

const SCHEDULE = [
  { t: "00:00", title: "Nightly dependency audit", who: "Engineer", tag: "routine" },
  { t: "03:12", title: "Staging 5xx spike, self-healed", who: "Inbox Triage", tag: "webhook" },
  { t: "08:00", title: "Morning briefing", who: "Primary", tag: "send_to_user" },
  { t: "09:41", title: "Asks before wrangler deploy", who: "Engineer", tag: "approval" },
  { t: "13:05", title: "Research brief, three threads", who: "Researcher", tag: "sub-agents" },
  { t: "23:58", title: "Still on.", who: "Primary", tag: "heartbeat" },
];

const WAKES: [ReactNode, string][] = [
  [<MessageCircle size={16} key="m" />, "Messages"],
  [<Clock size={16} key="c" />, "Schedules"],
  [<Webhook size={16} key="w" />, "Webhooks"],
  [<Bot size={16} key="b" />, "Other bots"],
  [<ShieldCheck size={16} key="s" />, "Approvals"],
];

const ARCH = ["Web", "CLI", "Telegram", "Slack"];

const INSTALL = [
  { label: "npm", code: "npm i -g shipwith\nshipwith login" },
  { label: "pnpm", code: "pnpm add -g shipwith\nshipwith login" },
  { label: "bun", code: "bun add -g shipwith\nshipwith login" },
  { label: "yarn", code: "yarn global add shipwith\nshipwith login" },
];

type Tier = { name: string; sub: string; value: ReactNode; unit?: string; tags: string[] };
type Tab = { id: string; label: string; icon: ReactNode; title: string; body: string; visual: ReactNode; tiers: Tier[] };

const TABS: Tab[] = [
  {
    id: "wakes",
    label: "Wakes",
    icon: <Bell size={16} />,
    title: "Woken by anything",
    body: "A message from you, a routine on its schedule, a webhook, or a teammate bot. Every wake lands in the bot's inbox, and the router decides what's worth a turn.",
    visual: (
      <>
        <div className="flex items-center justify-between text-[13px]">
          <span className="text-muted-foreground">Inbox</span>
          <span className="text-brand-ink">Your bot</span>
        </div>
        <div className="mt-4 grid grid-cols-3 gap-2 sm:grid-cols-5">
          {WAKES.map(([icon, label]) => (
            <div key={label} className="flex flex-col items-center gap-1.5 rounded-md border border-dashed border-strong px-1 py-3 text-center text-[13px]">
              {icon}
              {label}
            </div>
          ))}
        </div>
        <p className="mt-4 text-center text-[13px] text-muted-foreground">Duplicates dropped · humans jump the queue · bursts merge into one turn</p>
      </>
    ),
    tiers: [
      { name: "Something wakes it", sub: "step one", value: "01", tags: ["message", "routine", "webhook"] },
      { name: "The router decides", sub: "step two", value: "02", tags: ["dedupe", "cheap gate model"] },
      { name: "It works, durably", sub: "step three", value: "03", tags: ["survives deploys", "waits hours"] },
      { name: "It reaches you, once", sub: "step four", value: "04", tags: ["web", "Telegram", "Slack"] },
    ],
  },
  {
    id: "schedule",
    label: "Schedule",
    icon: <Clock size={16} />,
    title: "A Tuesday in the life",
    body: "Six wakes between midnight and midnight. Five were handled in the background; one needed a tap from you.",
    visual: (
      <div className="divide-y divide-border text-[13.5px]">
        {SCHEDULE.map((s) => (
          <div key={s.t} className="grid grid-cols-[48px_1fr_auto] items-center gap-3 py-2">
            <span className="font-mono text-[12px] text-muted-foreground tabular-nums">{s.t}</span>
            <span className="min-w-0 truncate">
              {s.title} <span className="text-muted-foreground max-sm:hidden">· {s.who}</span>
            </span>
            <span className={`font-mono text-[11px] uppercase ${s.tag === "approval" ? "text-brand-ink" : "text-muted-foreground"}`}>{s.tag}</span>
          </div>
        ))}
      </div>
    ),
    tiers: [
      { name: "Always on", sub: "sleeps only when idle", value: <NumberTicker value={24} />, unit: "/7", tags: ["heartbeat", "routines"] },
      { name: "Surfaces", sub: "one brain behind them", value: <NumberTicker value={4} />, tags: ["Web", "CLI", "Telegram", "Slack"] },
      { name: "Approval timeout", sub: "then it moves on", value: <NumberTicker value={10} />, unit: "min", tags: ["Auto Review"] },
      { name: "Naps taken", sub: "since the first deploy", value: <NumberTicker value={0} startValue={3} direction="down" />, tags: ["still on"] },
    ],
  },
  {
    id: "architecture",
    label: "Architecture",
    icon: <Cpu size={16} />,
    title: "Thin clients, a durable server",
    body: "Every surface is a thin client to one app server. Each bot is a Durable Object; every run is a durable workflow that survives crashes and deploys.",
    visual: (
      <div className="font-mono text-[12px]">
        <div className="grid grid-cols-4 gap-2 text-center">
          {ARCH.map((s) => (
            <div key={s} className="rounded-md border border-dashed border-strong py-2">{s}</div>
          ))}
        </div>
        <div className="my-2 text-center text-muted-foreground">↓</div>
        <div className="rounded-md border border-border bg-card p-3 text-center">
          <span className="font-sans text-[14px] font-medium">App server</span> <span className="text-muted-foreground">· auth · realtime · connectors</span>
        </div>
        <div className="my-2 text-center text-muted-foreground">↓</div>
        <div className="grid grid-cols-2 gap-2 text-center">
          <div className="rounded-md bg-brand p-3 text-ink-on-brand">
            <span className="font-sans text-[14px] font-medium">BotAgent DO</span>
          </div>
          <div className="rounded-md border border-border bg-card p-3">
            <span className="font-sans text-[14px] font-medium">Workflows | Temporal</span>
          </div>
        </div>
      </div>
    ),
    tiers: [
      { name: "Bots", sub: "one Durable Object each", value: "DO", tags: ["inbox", "memory", "routines"] },
      { name: "Runs", sub: "memoised, retry-safe", value: "Workflows", tags: ["or Temporal"] },
      { name: "Computer", sub: "one per account", value: "Linux", tags: ["Containers", "backed up to R2"] },
      { name: "Models", sub: "bring your own key", value: "Any", tags: ["OpenRouter", "Anthropic", "OpenAI"] },
    ],
  },
];

/** WAI-ARIA tabs: one tab stop, arrows (and Home/End) move between tabs and select them. */
function HowTabs() {
  const [active, setActive] = useState(0);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const tab = TABS[active];
  const onKey = (e: KeyboardEvent) => {
    const last = TABS.length - 1;
    const next = { ArrowRight: active === last ? 0 : active + 1, ArrowLeft: active === 0 ? last : active - 1, Home: 0, End: last }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    setActive(next);
    refs.current[next]?.focus();
  };
  return (
    <>
      <div className="flex justify-center px-4 pb-10">
        <div role="tablist" aria-label="How it works" onKeyDown={onKey} className="cf-tabs max-w-full overflow-x-auto">
          {TABS.map((t, i) => (
            <button
              key={t.id}
              ref={(el) => { refs.current[i] = el; }}
              id={`how-tab-${t.id}`}
              role="tab"
              aria-selected={i === active}
              aria-controls="how-panel"
              tabIndex={i === active ? 0 : -1}
              onClick={() => setActive(i)}
              className="cf-tab"
            >
              {t.icon}
              {t.label}
            </button>
          ))}
        </div>
      </div>
      <Frame>
        <div id="how-panel" role="tabpanel" aria-labelledby={`how-tab-${tab.id}`} className="grid items-center gap-8 p-6 sm:p-10 lg:grid-cols-[0.9fr_1.1fr] lg:gap-16 lg:px-12">
          <div>
            <h3 className="cf-h3">{tab.title}</h3>
            <p className="mt-2 max-w-[44ch] text-foreground-2">{tab.body}</p>
          </div>
          <div className="relative border border-border p-4 sm:p-5">
            <Corners />
            {tab.visual}
          </div>
        </div>
        <div className="grid border-t border-border sm:grid-cols-2 lg:grid-cols-4">
          {tab.tiers.map((t, i) => (
            <div key={t.name} className={`flex flex-col p-6 sm:p-8 ${i > 0 ? "max-sm:border-t sm:border-l" : ""} ${i === 2 ? "sm:max-lg:border-l-0 sm:max-lg:border-t" : ""} ${i === 3 ? "sm:max-lg:border-t" : ""} border-border`}>
              <div className="font-medium">{t.name}</div>
              <div className="text-[15px] text-muted-foreground">{t.sub}</div>
              <div className="mt-4 text-[32px] leading-none font-medium tracking-[-0.03em] tabular-nums">
                {t.value}
                {t.unit && <span className="ml-1 text-[14px] font-normal tracking-normal text-muted-foreground">{t.unit}</span>}
              </div>
              <div className="mt-5 flex flex-wrap gap-2">
                {t.tags.map((tag) => (
                  <span key={tag} className="cf-tag">{tag}</span>
                ))}
              </div>
            </div>
          ))}
        </div>
      </Frame>
    </>
  );
}

/** The noisy half of "Why shipwith": what running an agent in a chat tab feels like. */
// The faint waveform behind "Babysitting a chat window": fixed heights, so it never shifts between renders.
const BARS = Array.from({ length: 64 }, (_, i) => `${18 + Math.abs(Math.sin(i * 1.7) * 70 + Math.cos(i * 0.6) * 30)}%`);

const CHAOS = [
  { at: "left-[6%] top-[12%]", icon: <TriangleAlert size={14} />, text: "Tab closed. The run went with it." },
  { at: "right-[8%] top-[24%] max-sm:hidden", icon: <Clock size={14} />, text: "Waiting for you to say “continue”…" },
  { at: "left-[14%] top-[52%] max-sm:hidden", icon: <TriangleAlert size={14} />, text: "Context window full. Start a new chat?" },
  { at: "right-[4%] top-[66%]", icon: <MessageCircle size={14} />, text: "Re-explained the repo. Again." },
  { at: "left-[4%] bottom-[8%]", icon: <Bell size={14} />, text: "38 notifications, 1 that mattered" },
];

function Why() {
  return (
    <Frame className="grid lg:grid-cols-2">
      <div className="relative min-h-[380px] overflow-hidden bg-card/40 sm:min-h-[500px]">
        <div aria-hidden className="absolute inset-x-0 top-1/2 flex h-40 -translate-y-1/2 items-center justify-between gap-[3px] px-2 opacity-60">
          {BARS.map((h, i) => (
            <span key={i} className="w-[3px] rounded-full bg-brand-subtle" style={{ height: h }} />
          ))}
        </div>
        <h3 className="cf-h2 absolute inset-x-0 top-[38%] z-10 px-6 text-center">Babysitting a chat window</h3>
        {CHAOS.map((c) => (
          <div key={c.text} className={`absolute ${c.at} z-20 flex max-w-[240px] items-center gap-2 rounded-md border border-border bg-background px-3 py-2 text-[13px] text-foreground-2 shadow-xs`}>
            <span className="shrink-0 text-destructive">{c.icon}</span>
            {c.text}
          </div>
        ))}
      </div>
      <div className="cf-flare rounded-none! flex min-h-[380px] flex-col items-center justify-center gap-10 px-6 py-16 text-center sm:min-h-[500px]">
        <span aria-hidden className="cf-sun bottom-[-60%]! opacity-70" />
        <h3 className="cf-h2 text-on-brand">Shipping with shipwith</h3>
        <span className="inline-flex items-center gap-2 rounded-md border bg-glass-on-brand px-4 py-2.5 text-[15px] text-ink-on-brand">
          <Check size={16} strokeWidth={2.4} /> 6 wakes handled overnight · 1 needed you
        </span>
      </div>
    </Frame>
  );
}

const RUNS = [
  { name: "Nightly dependency audit", when: "00:00 · 0 0 * * *", state: "Done" },
  { name: "Morning briefing", when: "08:00 · 0 8 * * 1-5", state: "Running" },
  { name: "Inbox triage", when: "09:00 · 0 9 * * 1-5", state: "Queued" },
];

function Features() {
  return (
    <Frame>
      <div className="grid lg:grid-cols-3">
        {/* routines: the run list */}
        <div className="flex flex-col justify-between gap-10 p-6 sm:p-8 lg:col-span-2">
          <div className="flex gap-4">
            <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-md bg-brand text-on-brand">
              <Clock size={26} />
            </span>
            <div className="min-w-0 flex-1 divide-y divide-border rounded-md bg-brand-wash text-[14px]">
              {RUNS.map((r, i) => (
                <div key={r.name} className={`grid grid-cols-[1fr_auto] items-center gap-4 px-4 py-3 sm:grid-cols-[1fr_1fr_auto] ${i === 2 ? "opacity-50" : ""}`}>
                  <span className="truncate text-brand-ink">{r.name}</span>
                  <span className="font-mono text-[12px] text-brand-ink max-sm:hidden">{r.when}</span>
                  <span className="inline-flex items-center gap-1.5 text-brand-ink">
                    {r.state}
                    {r.state === "Done" && <Check size={14} strokeWidth={3} />}
                    {r.state === "Running" && <Loader2 size={14} className="animate-spin" />}
                  </span>
                </div>
              ))}
            </div>
          </div>
          <div>
            <h3 className="cf-h3">Routines that run themselves</h3>
            <p className="mt-1.5 max-w-[52ch] text-foreground-2">Schedules in plain cron, in your timezone. Bots can set their own: “every weekday at 9, brief me.”</p>
          </div>
        </div>
        {/* the computer: the orange cell */}
        <div className="cf-flare rounded-none! flex flex-col gap-3 p-6 sm:p-8">
          <TerminalIcon size={22} />
          <h3 className="cf-h3 mt-2">A computer to work on</h3>
          <p>A persistent Linux machine per account, shared by your bots: terminal, files and browser. It sleeps when idle and wakes on the next task, right where it left off.</p>
          <ComputerTerminal className="mt-auto pt-2" />
        </div>
      </div>
      <div className="grid border-t border-border lg:grid-cols-3">
        {/* Auto Review */}
        <div className="flex flex-col justify-end gap-2 p-6 sm:p-8 lg:min-h-[320px]">
          <ShieldCheck size={20} />
          <h3 className="cf-h3 mt-2">Auto Review</h3>
          <p className="text-foreground-2">An independent model checks every sensitive action. Unattended approvals expire in 10 minutes.</p>
        </div>
        {/* teams of bots: sub-agents */}
        <div className="grid grid-cols-1 gap-8 overflow-hidden border-border p-6 max-lg:border-t sm:p-8 lg:col-span-2 lg:grid-cols-[0.8fr_1.2fr] lg:border-l lg:pr-0">
          <div>
            <h3 className="cf-h3">Teams of bots</h3>
            <p className="mt-1.5 text-foreground-2">Named bots with jobs, grouped into projects with a shared task board. They message each other and fan out sub-agents that start fresh.</p>
            <div className="mt-6 flex -space-x-2.5">
              {["⛵", "🦉", "🦖", "🐝", "🦊"].map((e) => (
                <span key={e} className="rounded-full ring-4 ring-background">
                  <Avatar emoji={e} size={40} />
                </span>
              ))}
            </div>
          </div>
          <div className="flex min-w-0 flex-col gap-3 lg:-mr-px">
            <div className="overflow-hidden rounded-md border border-border bg-background p-4 text-[13px] lg:rounded-r-none">
              <div className="text-foreground-2">Research brief, three threads in parallel…</div>
              <div className="mt-2 flex items-center gap-2 text-brand-ink">
                <span className="h-1.5 w-1.5 rounded-full bg-brand" /> 3 sub-agents launched
              </div>
              <div className="mt-3 space-y-2 font-mono text-[12px]">
                {[
                  ["researcher", "reading 3 sources · 41k tokens"],
                  ["engineer", "npm test · 214 passed"],
                  ["reviewer", "flagged 2 risks"],
                ].map(([who, what]) => (
                  <div key={who} className="flex items-center gap-2 whitespace-nowrap">
                    <span className="text-tertiary">↳</span>
                    <span className="rounded bg-brand-subtle px-1.5 py-0.5 text-brand-ink">{who}</span>
                    <span className="text-muted-foreground">→ {what}</span>
                  </div>
                ))}
              </div>
            </div>
            <div className="flex items-center justify-between rounded-md border border-border bg-background py-2 pr-2 pl-4 font-mono text-[13px] lg:rounded-r-none">
              <span className="text-muted-foreground">&gt; brief me at 9</span>
              <span className="rounded-md bg-brand px-3 py-1 font-sans text-[13px] text-ink-on-brand">Enter ↵</span>
            </div>
          </div>
        </div>
      </div>
      <div className="grid border-t border-border md:grid-cols-3">
        {[
          { icon: <Brain size={20} />, title: "Memory you can see", body: "Core facts in every prompt, notes searched on demand, shared facts for the team. Edit any of it." },
          { icon: <Zap size={20} />, title: "Cheapest step first", body: "Cache-stable prompts, tools loaded on demand, self-compacting context. Background wakes go to a small model first." },
          { icon: <Repeat size={20} />, title: "Durable by default", body: "Every model call and tool call is a memoised step, so retries never send a message twice." },
        ].map((f, i) => (
          <div key={f.title} className={`p-6 sm:p-8 ${i ? "border-border max-md:border-t md:border-l" : ""}`}>
            {f.icon}
            <h3 className="cf-h3 mt-4">{f.title}</h3>
            <p className="mt-1.5 text-foreground-2">{f.body}</p>
          </div>
        ))}
      </div>
    </Frame>
  );
}

const FLOATS = [
  { at: "left-[9%] top-[14%] -rotate-12", icon: <Clock size={22} /> },
  { at: "left-[4%] top-[52%] rotate-6", icon: <Webhook size={22} /> },
  { at: "left-[20%] top-[40%] -rotate-6 max-md:hidden", icon: <Bot size={22} /> },
  { at: "right-[14%] top-[8%] rotate-12", icon: <ShieldCheck size={22} /> },
  { at: "right-[5%] top-[38%] -rotate-12", icon: <TerminalIcon size={22} /> },
  { at: "right-[22%] top-[44%] rotate-6 max-md:hidden", icon: <Send size={22} /> },
];

const BAND = [
  [<Moon size={15} key="a" />, "Asleep when idle, awake on the next wake"],
  [<Repeat size={15} key="b" />, "Durable runs on Workflows or Temporal"],
  [<ShieldCheck size={15} key="c" />, "Auto Review on every sensitive action"],
  [<Globe size={15} key="d" />, "Web, terminal, Telegram and Slack"],
  [<Users size={15} key="e" />, "Teams of bots with a shared board"],
] as const;

export function Landing() {
  const authed = !!getToken();
  const { theme, toggle: toggleTheme } = useTheme();
  const cta = authed ? "/app" : "/signup";
  // Like cloudflare.com, the bar folds to the mark and one brand pill once the page scrolls. A
  // sentinel at the top flips it, so nothing runs per scroll event. Folded items are inert: hidden
  // things can't keep the keyboard's focus.
  const top = useRef<HTMLDivElement>(null);
  const heroRef = useRef<HTMLDivElement>(null);
  const heroContentRef = useRef<HTMLDivElement>(null);
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const io = new IntersectionObserver(([e]) => setScrolled(!e.isIntersecting));
    if (top.current) io.observe(top.current);
    return () => io.disconnect();
  }, []);
  const fold = `transition-opacity duration-200 ease-out ${scrolled ? "pointer-events-none opacity-0" : ""}`;

  return (
    <MotionConfig reducedMotion="user">
      <div className="cf relative min-h-full overflow-x-clip">
        <div ref={top} aria-hidden className="absolute inset-x-0 top-0 h-6" />
        {/* nav */}
        <header className="pointer-events-none fixed inset-x-0 top-0 z-50 pt-[env(safe-area-inset-top)]">
          <nav className="mx-auto flex h-[72px] max-w-[1480px] items-center gap-2 px-4 md:px-6">
            <Link to="/" className="pointer-events-auto flex items-center gap-2.5 rounded-md py-2" aria-label="shipwith home">
              <Logo size={28} />
              <Wordmark className={`text-[19px] ${fold}`} />
            </Link>
            <div inert={scrolled} className={`pointer-events-auto mx-auto hidden items-center lg:flex ${fold}`}>
              {NAV.map(([href, label]) => (
                <a key={href} href={href} className="rounded-md px-3 py-1.5 font-medium transition-colors hover:bg-muted">
                  {label}
                </a>
              ))}
            </div>
            <div className="pointer-events-auto ml-auto flex items-center gap-2 lg:ml-0">
              {authed ? (
                <Link to="/app" className="cf-pill cf-pill-brand">Open shipwith</Link>
              ) : (
                <>
                  <a href="https://github.com/HUSAM-07/shipwith-superintelligence" inert={scrolled} className={`cf-pill max-sm:hidden ${fold}`}>
                    <GithubIcon size={15} /> Source
                  </a>
                  <Link to="/login" inert={scrolled} className={`cf-pill max-sm:hidden ${fold}`}>Log in</Link>
                  <Link to="/signup" className={`cf-pill ${scrolled ? "cf-pill-brand" : ""}`}>Sign up</Link>
                </>
              )}
            </div>
          </nav>
        </header>

        <main>
          {/* hero: the dawn block, inset from the page edge */}
          <section className="bg-background px-1 pt-[72px] md:px-2">
            <div className="mx-auto max-w-[1480px] md:pt-2 md:pb-3">
              <div ref={heroRef} className="cf-flare cf-flare-pixel flex min-h-[560px] items-center justify-center md:h-[720px]">
                <span aria-hidden className="cf-sun" />
                <PixelDawn hoverTarget={heroRef} clearTarget={heroContentRef} />
                <div ref={heroContentRef} className="flex max-w-[1080px] flex-col items-start gap-10 px-6 pt-16 pb-44 text-left md:items-center md:pt-8 md:pb-48 md:text-center">
                  <BlurFade delay={0.05}>
                    <a href="#product" className="cf-pill cf-pill-glass h-auto! py-1.5 pr-3 pl-2.5 text-[14px]">
                      <span className="h-2 w-2 rounded-full bg-background" />
                      Always on · Web, CLI, Telegram, Slack
                      <ArrowRight size={14} />
                    </a>
                  </BlurFade>
                  <BlurFade delay={0.1}>
                    <h1 className="cf-h1 text-on-brand">
                      Agents that never clock out
                      <br className="max-md:hidden" /> and only wake you when it matters
                    </h1>
                  </BlurFade>
                  <BlurFade delay={0.16}>
                    <p className="text-ink-on-brand max-w-[56ch] text-[17px] leading-[1.45] md:max-w-none">
                      They're named AI teammates with a shared cloud computer, memory and a schedule.
                      <br className="max-md:hidden" /> Give one a job, close the laptop and hear back wherever you are.
                    </p>
                  </BlurFade>
                  <BlurFade delay={0.22} className="flex flex-wrap items-center gap-3">
                    <Link to={cta} className="cf-pill cf-pill-light">
                      {authed ? "Open shipwith" : "Start shipping"}
                    </Link>
                    <MacDownloadPill />
                    <InstallPill />
                  </BlurFade>
                </div>
              </div>
            </div>
          </section>

          <div className="px-4 md:px-8">
            <div className="cf-col">
              {/* the product: phones, then the four surfaces */}
              <section id="product" className="scroll-mt-16">
                <SectionHead title="Talk, delegate, approve." sub="One app server behind every surface, so a task started in Slack can be approved from Telegram and watched finish in your terminal." />
                <div className="px-4 pb-16 sm:px-8">
                  <PhoneScenes />
                </div>
                <Frame className="grid sm:grid-cols-2 lg:grid-cols-4">
                  {SURFACES.map((s, i) => (
                    <div key={s.name} className={`p-6 sm:p-8 ${i ? "border-border max-sm:border-t sm:border-l" : ""} ${i === 2 ? "sm:max-lg:border-t sm:max-lg:border-l-0" : ""} ${i === 3 ? "sm:max-lg:border-t" : ""}`}>
                      {s.icon}
                      <h3 className="cf-h3 mt-3">{s.name}</h3>
                      <p className="mt-1 text-[15px] text-foreground-2">{s.body}</p>
                    </div>
                  ))}
                </Frame>
              </section>

              {/* works with, and what one sentence does */}
              <section>
                <SectionHead title="Plugged into the tools you already use" sub="Real connectors, not screenshots." />
                <Frame>
                  <div className="flex items-center gap-2 overflow-hidden border-b border-border px-4 py-3">
                    <span className="flex shrink-0 gap-1.5 pr-2" aria-hidden>
                      {[0, 1, 2].map((d) => <span key={d} className="h-2.5 w-2.5 rounded-full border border-strong" />)}
                    </span>
                    <Marquee pauseOnHover className="[--duration:40s] [--gap:0.5rem] [mask-image:linear-gradient(90deg,transparent,black_6%,black_94%,transparent)]">
                      {WORKS_WITH.map((w) => (
                        <span key={w.name} className="flex items-center gap-2 rounded-md px-3 py-1.5 text-[14px] text-foreground-2">
                          {w.mark}
                          {w.name}
                        </span>
                      ))}
                    </Marquee>
                  </div>
                  <div className="p-4 sm:p-10 lg:px-24 lg:py-14">
                    <BlurFade inView className="grid grid-cols-1 items-center gap-10 rounded-xl border border-border bg-card p-6 sm:p-10 lg:grid-cols-[1.1fr_1fr]">
                      <div className="min-w-0">
                        <p className="text-[24px] leading-[1.2] font-medium tracking-[-0.02em] sm:text-[30px]">
                          <span className="text-brand-ink">“Triage my inbox every weekday at 9.”</span> One sentence, and Primary writes its own routine, then reports back only when something needs you.
                        </p>
                        <p className="mt-6 text-[14px] text-muted-foreground">
                          <span className="font-medium text-foreground">Primary</span>, your first bot, waiting the moment you sign up. Or start from your terminal:
                        </p>
                        <CodeBlock className="mt-3" tabs={INSTALL} />
                      </div>
                      <CliTerminal />
                    </BlurFade>
                  </div>
                </Frame>
              </section>

              {/* why */}
              <section id="why" className="scroll-mt-16">
                <SectionHead title="Why shipwith" sub="Everything an agent needs to keep working while you don't." />
                <Why />
              </section>

              {/* how it works: tabs */}
              <section id="how" className="scroll-mt-16">
                <SectionHead large title="Asleep when idle. Relentless when there's work." sub="(Background wakes go to a cheap model first.)" />
                <HowTabs />
              </section>

              {/* features */}
              <section id="features" className="scroll-mt-16">
                <SectionHead title="Built like infrastructure" sub="Feels like a teammate: a computer, a memory and a safety net for every bot." />
                <Features />
                <div className="h-24 sm:h-32" />
              </section>
            </div>
          </div>

          {/* closing block */}
          <section className="bg-background px-1 pt-1 md:p-2">
            <div className="cf-flare mx-auto max-w-[1480px]">
              <span aria-hidden className="cf-sun bottom-[-48%]!" />
              {FLOATS.map((f) => (
                <span key={f.at} aria-hidden className={`cf-float ${f.at}`}>{f.icon}</span>
              ))}
              <BlurFade inView className="relative flex flex-col items-center px-6 pt-24 pb-28 text-center sm:pt-28 sm:pb-36">
                <h2 className="cf-h2 cf-h2-lg text-on-brand">Give it a job. Close the laptop.</h2>
                <p className="text-ink-on-brand mt-5 max-w-[60ch] text-[17px] leading-[1.45]">Primary is waiting the moment you sign up. It already knows how to use its computer, and it'll only ping you when something needs you.</p>
                <div className="mt-9 flex flex-wrap justify-center gap-3">
                  <Link to={cta} className="cf-pill cf-pill-light">
                    Get started <ArrowRight size={16} />
                  </Link>
                  <MacDownloadPill />
                  <InstallPill />
                </div>
              </BlurFade>
              <div className="cf-band relative py-3.5">
                <Marquee className="[--duration:45s] [--gap:3rem]">
                  {BAND.map(([icon, label]) => (
                    <span key={label} className="flex items-center gap-2 text-[14px]">
                      {icon}
                      {label}
                    </span>
                  ))}
                </Marquee>
              </div>
            </div>
          </section>

          {/* footer */}
          <footer className="bg-background">
            <div className="mx-auto max-w-[1480px] px-4 pt-14 pb-10 md:px-8">
              <div className="grid gap-10 lg:grid-cols-[1fr_4fr]">
                <Link to="/" className="flex items-center gap-2.5 self-start">
                  <Logo size={24} />
                  <Wordmark className="text-[17px]" />
                </Link>
                <div className="grid grid-cols-2 gap-x-6 gap-y-10 sm:grid-cols-4">
                  {[
                    ["Product", [["#product", "Overview"], ["#why", "Why shipwith"], ["#how", "How it works"], ["#features", "Features"]]],
                    ["Surfaces", [["/app", "Web app"], [MAC_DOWNLOAD, "Mac app"], ["#product", "Terminal"], ["#product", "Telegram"], ["#product", "Slack"]]],
                    ["Resources", [["https://github.com/HUSAM-07/shipwith-superintelligence", "Source"], ["/brand", "Brand"], ["/login", "Log in"], ["/signup", "Sign up"]]],
                    ["Legal", [["/privacy", "Privacy"], ["/terms", "Terms"]]],
                  ].map(([head, links]) => (
                    <div key={head as string}>
                      <div className="text-[13px] text-muted-foreground">{head as string}</div>
                      <ul className="mt-3 space-y-2 text-[15px]">
                        {(links as string[][]).map(([href, label]) => (
                          <li key={label}>
                            <a href={href} className="inline-flex items-center gap-1 transition-colors hover:text-brand-ink">
                              {label}
                              {href.startsWith("http") && <ArrowUpRight size={12} />}
                            </a>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              </div>
            </div>
            <div className="border-t border-dashed border-strong">
              <div className="mx-auto flex max-w-[1480px] flex-wrap items-center gap-x-6 gap-y-2 px-4 py-4 text-[13px] text-muted-foreground md:px-8">
                <span>© 2026 shipwith</span>
                <span className="inline-flex items-center gap-2">
                  <span className="h-2 w-2 rounded-full bg-success" /> All bots always on
                </span>
                <span className="ml-auto inline-flex items-center gap-4">
                  <a href="/privacy" className="text-foreground transition-colors hover:text-brand-ink">Privacy</a>
                  <a href="/terms" className="transition-colors hover:text-foreground">Terms</a>
                  <button onClick={toggleTheme} className="cf-pill h-9 w-9 p-0" aria-label="Toggle appearance" title="Toggle appearance">
                    {theme === "dark" ? <Sun size={14} /> : <Moon size={14} />}
                  </button>
                </span>
              </div>
            </div>
          </footer>
        </main>
      </div>
    </MotionConfig>
  );
}
