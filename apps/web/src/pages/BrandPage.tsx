// /brand: the living style guide. Everything here renders from the real tokens and components,
// so it's also the page to check after changing the design system (docs/DESIGN.md).
import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import * as Icons from "@/components/icons";
import { GithubIcon, ModelMark, ServiceIcon, SlackIcon, Sparkle } from "@/components/Brand";
import { Modal, Toggle } from "@/components/controls";
import { CardBody, cardClass, Spinner } from "@/components/DelegateBoard";
import { AgentLimitsCard } from "@/components/chat/AgentLimitsCard";
import { AttachmentStrip, SentAttachments } from "@/components/chat/ComposerAttachments";
import { EmailCard } from "@/components/EmailCard";
import { MigrationCard, SupabaseStatusLine } from "@/components/MigrationCard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Iphone } from "@/components/ui/iphone";
import { ThinkingLoader } from "@/components/ui/thinking-loader";
import { Avatar, Logo, Segmented, Wordmark } from "../components/ui";
import { AVATAR_COLORS, AVATAR_SHAPES, CharacterAvatar, FACE_NAMES, SHAPES } from "@/components/avatar/CharacterAvatar";
import { toast } from "../lib/store";
import { useTheme } from "../lib/theme";
import type { MigrationView, Task } from "@shipwith/core";

const SEMANTIC: { group: string; tokens: [string, string][] }[] = [
  { group: "Surfaces", tokens: [["background", "Page canvas"], ["card", "Cards, sidebar, columns"], ["elevated", "On a card (task cards)"], ["muted", "Fills, chips, hover"], ["secondary", "Secondary buttons, their bubbles"], ["popover", "Menus, dialogs, composer"]] },
  { group: "Text", tokens: [["foreground", "Primary text"], ["foreground-2", "Strong secondary"], ["muted-foreground", "Secondary text"], ["text-tertiary", "Hints, timestamps"]] },
  { group: "Lines", tokens: [["border-faint", "Faintest rule"], ["border", "Hairlines, card edges"], ["border-strong", "Outlined controls"], ["input", "Field borders"]] },
  { group: "Actions and states", tokens: [["primary", "Ink: primary buttons, my bubbles"], ["brand", "Cloudflare orange: brand moments, the one action, mentions"], ["flare", "Amber: the sunrise accent, never an action"], ["running", "Work in progress"], ["success", "Done, free, applied"], ["warning", "Needs attention"], ["destructive", "Errors, destructive actions"]] },
  { group: "Charts and categories", tokens: [["chart-1", "Orange"], ["chart-2", "Green"], ["chart-3", "Blue"], ["chart-4", "Violet"], ["chart-5", "Amber"], ["chart-6", "Teal"], ["chart-7", "Rose"]] },
];

const TYPE: [string, string, string][] = [
  ["font-display text-display-2xl font-medium", "Display 2xl", "Hanken Grotesk 500, 72 / 1.1: display"],
  ["font-display text-display-xl font-medium", "Display xl", "Hanken Grotesk 500, 52 / 1.15: section heads"],
  ["font-display text-display-lg font-medium", "Display lg", "Hanken Grotesk 500, 36 / 1.2: page titles"],
  ["font-display text-display-md font-medium", "Display md", "Hanken Grotesk 500, 26 / 1.25: card titles"],
  ["font-brand text-display-md", "Wordmark face", "PP Frama Text Regular: the wordmark only"],
  ["text-[17px]", "Body large", "Hanken Grotesk 17 / 1.6: intros"],
  ["text-[15px]", "Body", "Hanken Grotesk 15 / 1.5: the app's default"],
  ["text-[13px] text-muted-foreground", "Small", "Hanken Grotesk 13: meta, captions"],
  ["eyebrow", "Eyebrow", "Hanken Grotesk 13, muted, as typed"],
];

function Swatch({ token, note }: { token: string; note: string }) {
  const [value, setValue] = useState("");
  const { theme } = useTheme();
  useEffect(() => {
    // Resolve the token to a concrete colour by letting the browser compute it.
    const probe = document.createElement("span");
    probe.style.color = `var(--${token})`;
    document.body.appendChild(probe);
    setValue(getComputedStyle(probe).color);
    probe.remove();
  }, [token, theme]);
  return (
    <div className="flex min-w-0 items-center gap-3 rounded-lg bg-card p-2.5">
      <span className="h-10 w-10 shrink-0 rounded-md ring-1 ring-border" style={{ background: `var(--${token})` }} />
      <span className="min-w-0">
        <span className="block font-mono text-[12.5px]">--{token}</span>
        <span className="block truncate text-[12.5px] text-muted-foreground">{note}</span>
        <span className="block truncate font-mono text-[11px] text-tertiary">{value}</span>
      </span>
    </div>
  );
}

function Block({ id, title, children, sub }: { id: string; title: string; sub?: ReactNode; children: ReactNode }) {
  return (
    <section id={id} className="border-t border-border py-14">
      <div className="eyebrow">{id}</div>
      <h2 className="mt-3 text-display-md font-medium">{title}</h2>
      {sub && <p className="mt-2 max-w-[70ch] text-[15px] text-muted-foreground">{sub}</p>}
      <div className="mt-8">{children}</div>
    </section>
  );
}

const sampleTask: Task = { id: "s", projectId: "p", title: "Fix flaky checkout test", body: "", services: ["github"], estimateMin: 20, estimating: false, status: "unassigned", botId: null, position: 0, runId: null, cost: null, summary: null, createdBy: "user", createdAt: 0, startedAt: null, finishedAt: null };

const sampleMigration: MigrationView = {
  name: "add_workspaces",
  project: { ref: "acmeprod", name: "acme-prod" },
  status: "applied",
  startedAt: 0,
  finishedAt: 9900,
  error: null,
  current: null,
  dashboardUrl: "#",
  steps: [{ index: 0, sql: "alter table users add column workspace_id uuid references workspaces", kind: "Schema", table: "users", status: "done", ms: 40 }],
  tables: [
    {
      name: "users",
      status: "done",
      created: false,
      columns: [
        { name: "id", type: "uuid", pk: true, fk: null, touched: false, indexed: true },
        { name: "name", type: "text", pk: false, fk: null, touched: false, indexed: false },
        { name: "workspace_id", type: "uuid", pk: false, fk: { table: "workspaces", column: "id" }, touched: true, indexed: false },
      ],
      rows: [
        { id: "8c1f02ab", name: "Ava Chen", workspace_id: "w1" },
        { id: "3e9d71c4", name: "Liam Patel", workspace_id: "w2" },
        { id: "d3c1b7e5", name: "Noah Kim", workspace_id: null },
      ],
      labels: { workspace_id: { w1: "acme", w2: "globex" } },
      rowCount: 1284,
      summary: "1,284 users, each in their workspace",
    },
  ],
};

// The Kobra set is large, so it loads on its own after the rest of the page.
const KobraSection = lazy(() => import("./brand/kobra/KobraSection").then((m) => ({ default: m.KobraSection })));

const ICONS = Object.entries(Icons).filter(([n, v]) => typeof v === "object" && n !== "default" && /^[A-Z]/.test(n)) as [string, Icons.IconComponent][];

export function BrandPage() {
  const { theme, pref, setPref } = useTheme();
  const [seg, setSeg] = useState<"Board" | "Agents" | "Settings">("Board");
  const [on, setOn] = useState(true);
  const [modal, setModal] = useState(false);
  return (
    <div className="min-h-full bg-background text-foreground">
      <header className="sticky top-0 z-30 border-b border-border bg-background/85 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-[1100px] items-center gap-3 px-6">
          <Link to="/" className="flex items-center gap-2.5">
            <Logo size={24} />
            <Wordmark className="text-[17px]" />
          </Link>
          <span className="text-muted-foreground">/ brand</span>
          <div className="ml-auto w-[220px]">
            <Segmented value={pref === "system" ? "Auto" : pref === "light" ? "Light" : "Dark"} options={["Auto", "Light", "Dark"] as const} onChange={(v) => setPref(v === "Auto" ? "system" : v === "Light" ? "light" : "dark")} />
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-[1100px] px-6 pb-24">
        <div className="py-16">
          <div className="eyebrow">Design system</div>
          <h1 className="mt-4 text-display-lg font-medium sm:text-display-xl">shipwith brand guidelines</h1>
          <p className="mt-4 max-w-[62ch] text-[17px] leading-[1.6] text-muted-foreground">
            White and neutral ink after cloudflare.com, one Cloudflare orange for the one action and an amber flare for the sunrise, Hanken Grotesk for words and Fragment Mono for machines, Phosphor icons, and flat surfaces stepped by tone. Everything on this page renders from the live tokens and components ({theme} theme). The rules are in docs/DESIGN.md.
          </p>
        </div>

        <Block id="logo" title="Logo" sub="Sail: a hull and a stepped sail on a 64-unit grid, with the pennant, in the brand Cloudflare orange, as the one accent. On its Night tile in light mode; the tile inverts in dark mode. Keep clear space of half the tile around it, and don't recolour, stretch or put it on busy imagery.">
          <div className="flex flex-wrap items-center gap-8 rounded-xl bg-card p-8">
            <Logo size={64} />
            <Logo size={44} tile={false} />
            <span className="flex items-center gap-3">
              <Logo size={36} />
              <Wordmark className="text-[30px]" />
            </span>
            <span className="text-[13px] text-muted-foreground">Wordmark: PP Frama Text Regular, lowercase, -0.03em. The mark is the height of two lines of the wordmark when they stack.</span>
          </div>
        </Block>

        <Block id="colour" title="Colour" sub="Components use only these semantic tokens (as Tailwind utilities: bg-card, text-muted-foreground, border-border, bg-brand…). Primitives are Cursor's palette, measured from cursor.com. scripts/check-design.mjs fails the build on raw colours.">
          <div className="space-y-8">
            {SEMANTIC.map((g) => (
              <div key={g.group}>
                <h3 className="mb-3 text-[15px] font-medium">{g.group}</h3>
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {g.tokens.map(([t, n]) => (
                    <Swatch key={t} token={t} note={n} />
                  ))}
                </div>
              </div>
            ))}
          </div>
        </Block>

        <Block id="type" title="Type" sub="Matched to cloudflare.com with open fonts. Hanken Grotesk for body, UI and headings (500, -0.025em), the closest free match to Cloudflare's STK Bureau Sans. Fragment Mono for code, times and IDs, after Apercu Mono. PP Frama Text (Pangram Pangram) is the wordmark face. Weights: 400 body and the wordmark, 500 headings and labels.">
          <div className="divide-y divide-border rounded-xl bg-card">
            {TYPE.map(([cls, name, spec]) => (
              <div key={name} className="flex flex-col gap-1 px-6 py-5 sm:flex-row sm:items-baseline sm:gap-6">
                <span className="w-32 shrink-0 font-mono text-[12px] text-muted-foreground">{name}</span>
                <span className={`min-w-0 flex-1 truncate ${cls}`}>Agents that never clock out</span>
                <span className="shrink-0 text-[12.5px] text-tertiary">{spec}</span>
              </div>
            ))}
          </div>
        </Block>

        <Block id="icons" title="Icons" sub={`Phosphor only, through components/icons.tsx (${ICONS.length} icons). Regular weight in UI at 16–20px, bold at 12–14px, fill for active states. Third-party services use their own marks (components/Brand.tsx), never recoloured.`}>
          <div className="grid grid-cols-4 gap-1 rounded-xl bg-card p-3 sm:grid-cols-8 lg:grid-cols-12">
            {ICONS.map(([name, Icon]) => (
              <div key={name} title={name} className="flex aspect-square flex-col items-center justify-center gap-1.5 rounded-md text-foreground-2 hover:bg-muted">
                <Icon size={20} />
                <span className="w-full truncate px-1 text-center text-[9.5px] text-tertiary">{name}</span>
              </div>
            ))}
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-5 rounded-xl bg-card p-5">
            {["gmail", "google-drive", "google-docs", "slack", "github", "supabase", "vercel", "notion", "figma", "stripe", "hubspot", "linear", "claude", "openai"].map((n) => (
              <ServiceIcon key={n} name={n} size={22} />
            ))}
            <Sparkle size={22} id="brand-gemini" />
            <SlackIcon size={20} />
            <GithubIcon size={20} />
          </div>
        </Block>

        <Block id="components" title="Components" sub="shadcn/ui (new-york, Radix) for primitives; Magic UI, Spectrum UI and AffectUI for richer pieces, each recoloured to the tokens and drawn with Phosphor. Product components below are the real ones.">
          <div className="grid gap-4 *:min-w-0 lg:grid-cols-2">
            <div className="space-y-5 rounded-xl bg-card p-6">
              <h3 className="text-[15px] font-medium">Buttons</h3>
              <div className="flex flex-wrap gap-2">
                <button className="btn btn-primary">Primary</button>
                <button className="btn btn-secondary">Secondary</button>
                <button className="btn btn-outline">Outline</button>
                <button className="btn btn-ghost">Ghost</button>
                <button className="btn btn-brand">Brand (rare)</button>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button>shadcn default</Button>
                <Button variant="secondary">Secondary</Button>
                <Button variant="outline">Outline</Button>
                <Button variant="destructive">Destructive</Button>
              </div>
              <h3 className="pt-2 text-[15px] font-medium">Fields and controls</h3>
              <input className="input" placeholder="you@acme.io" />
              <Segmented value={seg} options={["Board", "Agents", "Settings"] as const} onChange={setSeg} />
              <div className="flex items-center gap-6">
                <Toggle checked={on} onChange={setOn} label="Auto" />
                <button className="btn btn-outline" onClick={() => setModal(true)}>
                  Open a dialog
                </button>
                <button className="btn btn-ghost" onClick={() => toast("Saved", "ok")}>
                  Toast
                </button>
              </div>
              <div className="flex flex-wrap gap-2">
                <Badge>Default</Badge>
                <Badge variant="secondary">Secondary</Badge>
                <span className="chip">chip</span>
                <span className="rounded-sm bg-success-subtle px-1.5 py-0.5 text-[13px] font-medium text-success">Free</span>
                <span className="inline-flex items-center gap-1.5 rounded-md bg-running-subtle px-2 py-1 text-[13px] font-medium text-running">
                  <Spinner /> Running
                </span>
                <span className="rounded-sm bg-destructive-subtle px-1.5 py-0.5 text-[13px] font-medium text-destructive">Failed</span>
                <span className="kbd">⌘K</span>
              </div>
            </div>
            <div className="space-y-5 rounded-xl bg-card p-6">
              <h3 className="text-[15px] font-medium">Conversation</h3>
              <div className="flex justify-end">
                <div className="bubble-me px-4 py-2.5 text-[15px]">
                  Can we run this migration on <span className="rounded-sm bg-success-subtle px-1.5 font-medium text-success">Supabase</span>
                </div>
              </div>
              <div className="flex gap-3">
                <Avatar emoji="🦉" size={30} />
                <div className="bubble-them px-4 py-2.5 text-[15px]">Dry run passed. Applying it now.</div>
              </div>
              <SupabaseStatusLine status={{ kind: "supabase-status", project: { ref: "r", name: "acme-prod" }, ok: true, text: "Dry-ran it on acme-prod" }} pending={null} />
              <ThinkingLoader phases={["Thinking", "Reading the schema", "Writing the migration"]} interval={1600} loop size="sm" />
              <h3 className="pt-2 text-[15px] font-medium">Board pieces</h3>
              <div className="rounded-xl bg-card p-2 ring-1 ring-border">
                <div className={cardClass}>
                  <CardBody task={sampleTask} />
                </div>
              </div>
              <div className="flex items-center gap-3">
                <ModelMark model="anthropic/claude-sonnet-4.5" emoji="🤖" size={36} />
                <ModelMark model="openai/gpt-5.1" emoji="🤖" size={36} />
                <ModelMark model="google/gemini-2.5-flash" emoji="🤖" size={36} />
                <Avatar emoji="⛵" size={36} />
                <Avatar emoji="🦉" size={36} />
              </div>
            </div>
          </div>
          <div className="mt-4 grid gap-4 *:min-w-0 lg:grid-cols-2">
            <div className="rounded-xl bg-card p-6">
              <h3 className="mb-4 text-[15px] font-medium">Approval: email draft (AffectUI)</h3>
              <EmailCard
                agent="Engineer"
                call={{ id: "c", type: "function", function: { name: "gmail_send", arguments: JSON.stringify({ to: "jonas@northwind.io", subject: "Your renewal quote", body: "Hi Jonas, your Growth plan renews on October 9 for $8,900 a year." }) } }}
                result={{ id: "r", botId: "b", thread: "dm", kind: "tool_result", role: "tool", text: "Sent.", visible: false, createdAt: 0 }}
              />
            </div>
            <div className="rounded-xl bg-card p-6">
              <h3 className="mb-4 text-[15px] font-medium">Migration card</h3>
              <MigrationCard view={sampleMigration} live={false} compact />
            </div>
          </div>
          <div className="mt-4 grid gap-4 *:min-w-0 lg:grid-cols-2">
            <div className="rounded-xl bg-card p-6">
              <h3 className="mb-4 text-[15px] font-medium">Agent limits card (from the composer's context ring)</h3>
              <div className="mx-auto max-w-[360px] overflow-hidden rounded-2xl bg-popover shadow-flyout">
                <AgentLimitsCard
                  defaultExpanded
                  context={{
                    max: 200_000,
                    marker: { at: 60_000, label: "Older messages get summarised at 60k tokens." },
                    segments: [
                      { id: "system", label: "System prompt", tokens: 4200, tone: "cm-system bg-kind" },
                      { id: "tools", label: "Tool definitions", tokens: 9800, tone: "cm-tools bg-kind" },
                      { id: "file", label: "Files", tokens: 15400, tone: "cm-file bg-kind", items: [{ label: "spec.md", tokens: 9100 }, { label: "schema.sql", tokens: 6300 }] },
                      { id: "chat", label: "Chat", tokens: 38600, tone: "cm-chat bg-kind" },
                    ],
                  }}
                  plan="pro"
                  planHref="/app/settings"
                  limits={[
                    { label: "Daily budget", used: 0.38, detail: "Resets in 2 hr 46 min", value: "$3.80 of $10" },
                    { label: "Monthly budget", used: 0.81, detail: "Resets Sat 5:30 AM", value: "$81 of $100" },
                  ]}
                  stats={[
                    { label: "Today", value: "$3.80" },
                    { label: "This week", value: "$22.40" },
                    { label: "This month", value: "$81" },
                  ]}
                />
              </div>
            </div>
            <div className="rounded-xl bg-card p-6">
              <h3 className="mb-4 text-[15px] font-medium">Composer attachments</h3>
              <div className="rounded-[26px] bg-background p-2 ring-1 ring-border">
                <AttachmentStrip
                  onRemove={() => {}}
                  onRetry={() => {}}
                  items={[
                    { key: "a", name: "brief.pdf", progress: 100, attachment: { id: "fil_a", kind: "file", name: "brief.pdf", mime: "application/pdf", size: 1, url: "#" } },
                    { key: "b", name: "q3-numbers.xlsx", progress: 57 },
                    { key: "c", name: "launch.key", progress: 0 },
                    { key: "d", name: "types.tsx", progress: 100, attachment: { id: "fil_d", kind: "file", name: "types.tsx", mime: "text/plain", size: 1, url: "#" } },
                    { key: "e", name: "huge.mov", progress: 0, error: "Files can be up to 25 MB" },
                  ]}
                />
                <div className="px-2 py-2 text-[16px] text-tertiary">Message your agent</div>
              </div>
              <div className="mt-4 flex justify-end">
                <SentAttachments attachments={[{ id: "fil_x", kind: "file", name: "payroll-october.docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", size: 48_200, url: "#" }]} />
              </div>
            </div>
          </div>
          <div className="mt-4 rounded-xl bg-card p-6">
            <h3 className="mb-4 text-[15px] font-medium">Device mockup (Magic UI)</h3>
            <div className="mx-auto w-[200px]">
              <Iphone>
                <div className="flex size-full items-center justify-center bg-background">
                  <Logo size={48} />
                </div>
              </Iphone>
            </div>
          </div>
        </Block>

        <Block id="avatars" title="Agent avatars" sub="Every agent is a character: one of nine shapes, sixteen faces and nine palette colours (or a custom one), chosen in the agent editor. The character palette (--avatar-*) is for avatars only, never for UI chrome. Shapes are flat with one darker copy behind for depth.">
          <div className="space-y-6 rounded-xl bg-card p-6">
            <div className="flex flex-wrap items-end gap-5">
              {AVATAR_SHAPES.map((shape, i) => (
                <div key={shape} className="flex flex-col items-center gap-2">
                  <CharacterAvatar shape={shape} face={i} color={AVATAR_COLORS[i]} size={64} />
                  <span className="font-mono text-[12px] text-muted-foreground">{SHAPES[shape].label}</span>
                </div>
              ))}
            </div>
            <div className="flex flex-wrap gap-3">
              {FACE_NAMES.map((name, face) => (
                <div key={name} className="flex w-[72px] flex-col items-center gap-1.5" title={name}>
                  <CharacterAvatar shape="pocket" face={face} color="violet" size={44} />
                  <span className="truncate text-center text-[11px] text-muted-foreground">{name}</span>
                </div>
              ))}
            </div>
          </div>
        </Block>

        <Block id="motion" title="Motion" sub="One easing (--ease-out), three durations (150, 250, 400 ms). Things settle; nothing bounces. Every loop pauses offscreen and everything respects prefers-reduced-motion.">
          <div className="grid gap-2 sm:grid-cols-3">
            {[
              ["150ms", "Hover, press, colour"],
              ["250ms", "Menus, chips appearing, tab switches"],
              ["400ms", "Cards moving between places, sheets"],
            ].map(([d, use]) => (
              <div key={d} className="rounded-lg bg-card p-4">
                <div className="font-mono text-[13px]">{d}</div>
                <div className="text-[13px] text-muted-foreground">{use}</div>
              </div>
            ))}
          </div>
        </Block>

        <Block id="kobra" title="Kobra components" sub="The full Kobra set (kobra.systems/components), rebuilt in components/kobra/ on our tokens, icons and motion: every variant and state, keyboard and screen-reader behaviour, reduced motion and phone widths. Paid Kobra components are original implementations from their observed behaviour; nothing is copied.">
          <Suspense fallback={<div className="h-40 rounded-xl bg-card" />}>
            <KobraSection />
          </Suspense>
        </Block>

        <Block id="voice" title="Voice" sub="Plain, specific, a little dry. Say what happened and what's next. No exclamation marks, no 'seamless', no 'unleash'.">
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="rounded-lg bg-success-subtle p-4 text-[14px]">
              <b className="text-success">Do</b>
              <p className="mt-1">"Applied in 9.9s. Every user, project and message now belongs to a workspace."</p>
            </div>
            <div className="rounded-lg bg-destructive-subtle p-4 text-[14px]">
              <b className="text-destructive">Don't</b>
              <p className="mt-1">"🎉 Success! Your migration was seamlessly completed!"</p>
            </div>
          </div>
        </Block>
      </main>
      <Modal open={modal} onClose={() => setModal(false)} title="A dialog">
        <p className="text-[15px] text-muted-foreground">Dialogs are centred cards on larger screens and bottom sheets on phones.</p>
        <div className="mt-5 flex justify-end gap-2">
          <button className="btn btn-ghost" onClick={() => setModal(false)}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={() => setModal(false)}>
            Done
          </button>
        </div>
      </Modal>
    </div>
  );
}
