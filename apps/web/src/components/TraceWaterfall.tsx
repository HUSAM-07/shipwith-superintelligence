// Trace Waterfall: where an agent run's time and money go. One row per span (the run, its
// sub-agents, model calls, tool calls), bars on a shared timeline, totals on top. Live runs grow
// in place: pass a ticking `now` and new spans as they arrive. Pure view: no fetching here.
import type { Span } from "@shipwith/core";
import { Bot, Brain, ChevronRight, Sparkle, Clock, Database, Folder, Globe, LayoutGrid, MessageSquare, Search, Terminal, TriangleAlert, Wrench, X } from "@/components/icons";
import { AnimatePresence, motion } from "motion/react";
import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { ServiceIcon as BrandIcon, Sparkle as GeminiMark } from "@/components/Brand";
import { morphSpring } from "../lib/motion";

export type TraceStatus = "live" | "done" | "failed";

// ---------------------------------------------------------------- formatting

export function fmtDur(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  const s = ms / 1000;
  if (s < 10) return `${s.toFixed(1)}s`;
  if (s < 60) return `${Math.floor(s)}s`;
  return `${Math.floor(s / 60)}m ${String(Math.floor(s % 60)).padStart(2, "0")}s`;
}
const fmtTick = (sec: number) => (sec === 0 ? "0s" : sec < 1 ? `${Math.round(sec * 1000)}ms` : sec < 60 ? `${+sec.toFixed(1)}s` : sec % 60 ? `${Math.floor(sec / 60)}m ${sec % 60}s` : `${sec / 60}m`);
export const fmtCost = (c: number) => (c === 0 ? "$0" : c < 0.001 ? `$${c.toFixed(4)}` : c < 0.01 ? `$${c.toFixed(3)}` : `$${c.toFixed(2)}`);
const fmtTokens = (n: number) => (n < 1000 ? String(n) : n < 100_000 ? `${(n / 1000).toFixed(1)}k` : `${Math.round(n / 1000)}k`);

/**
 * The time axis: a "nice" step that keeps it to about four labels, and an end snapped up to the
 * next tick with a little room past the latest moment. A live run starts on a 9s axis and re-scales
 * in steps as it grows; a finished run fits its own length, down to milliseconds.
 */
const STEPS = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 20, 30, 60, 90, 120, 300, 600, 900, 1800, 3600];
function axis(elapsedMs: number, live: boolean) {
  const raw = Math.max(live ? 9 : 0.04, (elapsedMs / 1000) * 1.1);
  const step = STEPS.find((s) => raw / s < 4.6) ?? 3600;
  const end = Math.ceil(raw / step - 1e-9) * step;
  const ticks: number[] = [];
  for (let i = 0; i * step < end - 1e-9; i++) ticks.push(+(i * step).toFixed(3));
  return { domain: end * 1000, ticks };
}

// ---------------------------------------------------------------- tree

interface Node {
  span: Span;
  children: Node[];
  depth: number;
  start: number;
  end: number;
  /** Own cost for leaves; children's total for agents (they have none of their own). */
  cost: number;
  tokensIn: number;
  tokensOut: number;
  descendants: number;
  leaves: Node[];
}

function buildTree(spans: Span[], endOf: (s: Span) => number): Node[] {
  const byId = new Map<string, Node>();
  for (const s of spans) byId.set(s.id, { span: s, children: [], depth: 0, start: s.startedAt, end: endOf(s), cost: s.cost, tokensIn: s.tokensIn, tokensOut: s.tokensOut, descendants: 0, leaves: [] });
  const roots: Node[] = [];
  for (const n of byId.values()) {
    const p = n.span.parentId ? byId.get(n.span.parentId) : undefined;
    (p ? p.children : roots).push(n);
  }
  const visit = (n: Node, depth: number): void => {
    n.depth = depth;
    n.children.sort((a, b) => a.start - b.start || a.span.id.localeCompare(b.span.id));
    for (const c of n.children) {
      visit(c, depth + 1);
      n.cost += c.cost;
      n.tokensIn += c.tokensIn;
      n.tokensOut += c.tokensOut;
      n.descendants += 1 + c.descendants;
      n.leaves.push(...(c.children.length ? c.leaves : [c]));
      n.end = Math.max(n.end, c.end);
    }
  };
  roots.sort((a, b) => a.start - b.start);
  for (const r of roots) visit(r, 0);
  return roots;
}

// ---------------------------------------------------------------- icons

const NAMES: Record<string, string> = {
  github: "GitHub", notion: "Notion", figma: "Figma", stripe: "Stripe", hubspot: "HubSpot", slack: "Slack", gmail: "Gmail", docs: "Google Docs", drive: "Google Drive",
  terminal: "Shell", files: "Files", globe: "Web", search: "Search", database: "Database", memory: "Memory", message: "Message", bot: "Team", clock: "Routines", board: "Board", tool: "Tool",
};

function SpanIcon({ span }: { span: Span }) {
  return <ServiceIcon service={span.service} model={span.kind !== "tool"} />;
}

/** A model vendor's mark (model = true) or a tool service's icon, sized for a 22px tile. */
export function ServiceIcon({ service, model = false, size = 13 }: { service?: string; model?: boolean; size?: number }) {
  const s = service ?? "";
  if (model) {
    if (s === "anthropic") return <BrandIcon name="claude" size={size} />;
    if (s === "openai") return <BrandIcon name="openai" size={size} />;
    if (s === "google") return <GeminiMark size={size} id={`trace-gem-${size}`} />;
    return <Bot size={size} className="text-muted-foreground" />;
  }
  const i = size;
  // Third-party services show their own marks (components/Brand.tsx); our own tools use semantic colours.
  const brand: Record<string, string> = { github: "github", slack: "slack", notion: "notion", stripe: "stripe", hubspot: "hubspot", figma: "figma", gmail: "gmail", docs: "google-docs", drive: "google-drive" };
  if (brand[s]) return <BrandIcon name={brand[s]} size={i} />;
  switch (s) {
    case "search": return <Search size={i} className="text-success" />;
    case "database": return <Database size={i} className="text-chart-3" />;
    case "globe": return <Globe size={i} className="text-chart-3" />;
    case "terminal": return <Terminal size={i} className="text-foreground" />;
    case "files": return <Folder size={i} className="text-muted-foreground" />;
    case "memory": return <Brain size={i} className="text-chart-4" />;
    case "message": return <MessageSquare size={i} className="text-muted-foreground" />;
    case "bot": return <Bot size={i} className="text-muted-foreground" />;
    case "clock": return <Clock size={i} className="text-muted-foreground" />;
    case "board": return <LayoutGrid size={i} className="text-muted-foreground" />;
    default: return <Wrench size={i} className="text-muted-foreground" />;
  }
}

// ---------------------------------------------------------------- bits

/** Numbers that roll: each character slides when it changes (keyed from the right, so "9.9s" → "10s" reads well). */
export function Roll({ text, className = "" }: { text: string; className?: string }) {
  const chars = [...text];
  return (
    <span className={`inline-flex tabular-nums ${className}`} aria-label={text}>
      {chars.map((ch, i) => (
        <span key={chars.length - i} className="relative inline-flex h-[1.25em] overflow-hidden" aria-hidden>
          <AnimatePresence initial={false} mode="popLayout">
            <motion.span key={ch} className="inline-block" initial={{ y: "65%", opacity: 0.25 }} animate={{ y: 0, opacity: 1 }} exit={{ y: "-65%", opacity: 0 }} transition={{ duration: 0.32, ease: [0.22, 0.9, 0.3, 1] }}>
              {ch === " " ? "\u00a0" : ch}
            </motion.span>
          </AnimatePresence>
        </span>
      ))}
    </span>
  );
}

const Spinner = () => <span className="tw-spin inline-block h-[10px] w-[10px] shrink-0 rounded-full border-[1.5px] border-tertiary border-t-transparent" aria-label="running" />;

function Pill({ status }: { status: Span["status"] | TraceStatus }) {
  const map: Record<string, [string, string]> = {
    live: ["Live", "tw-pill-blue"],
    running: ["Running", "tw-pill-blue"],
    done: ["Done", "tw-pill-green"],
    failed: ["Failed", "tw-pill-red"],
    cancelled: ["Cancelled", "tw-pill-grey"],
  };
  const [label, cls] = map[status] ?? map.done;
  return (
    <span className={`inline-flex h-[22px] items-center gap-1.5 rounded-full px-2.5 text-[11.5px] font-medium ${cls}`}>
      {(status === "live" || status === "running") && <span className="tw-pulse h-[6px] w-[6px] rounded-full bg-current" />}
      {label}
    </span>
  );
}

// ---------------------------------------------------------------- the component

const ROW = 34;
const INDENT = 18;

/** Where a bar's label goes: after the bar, or when that would run off the edge, inside a long bar and before a short one. */
const labelAt = (start: number, end: number) => (end <= 70 ? { left: `${end}%` } : { right: `${100 - (end - start > 40 ? end : start)}%` });

export function TraceWaterfall({ title, status, spans, now, className = "" }: { title: string; status: TraceStatus; spans: Span[]; now: number; className?: string }) {
  const live = status === "live";
  const runEnd = useMemo(() => Math.max(...spans.map((s) => s.endedAt ?? s.startedAt), 0), [spans]);
  const endOf = (s: Span) => s.endedAt ?? (live ? Math.max(now, s.startedAt) : runEnd);
  const roots = useMemo(() => buildTree(spans, endOf), [spans, live ? now : runEnd]); // eslint-disable-line react-hooks/exhaustive-deps

  const t0 = roots.length ? Math.min(...roots.map((r) => r.start)) : now;
  const tEnd = live ? Math.max(now, t0) : Math.max(t0, ...roots.map((r) => r.end));
  const elapsed = tEnd - t0;
  const { domain, ticks } = axis(elapsed, live);
  const pct = (t: number) => ((t - t0) / domain) * 100;

  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [hover, setHover] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const wrap = useRef<HTMLDivElement>(null);

  // Flat list of visible rows.
  const rows: Node[] = [];
  const all: Node[] = [];
  const walk = (n: Node, shown: boolean) => {
    all.push(n);
    if (shown) rows.push(n);
    for (const c of n.children) walk(c, shown && !collapsed.has(n.span.id));
  };
  for (const r of roots) walk(r, true);

  const leaves = all.filter((n) => !n.children.length && n.span.kind !== "agent");
  const slowest = leaves.length > 1 ? leaves.reduce((a, b) => (b.end - b.start > a.end - a.start ? b : a)) : null;
  const totals = {
    cost: spans.reduce((s, x) => s + x.cost, 0),
    tokens: spans.reduce((s, x) => s + x.tokensIn + x.tokensOut, 0),
    llm: spans.filter((s) => s.kind === "llm").length,
    tools: spans.filter((s) => s.kind === "tool").length,
    errors: spans.filter((s) => s.status === "failed").length,
  };

  useEffect(() => {
    if (!selected) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setSelected(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected]);

  const toggle = (id: string) =>
    setCollapsed((c) => {
      const next = new Set(c);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });

  const selIndex = rows.findIndex((r) => r.span.id === selected);
  const sel = selIndex >= 0 ? rows[selIndex] : null;

  return (
    <div className={`trace tw-card w-full overflow-hidden rounded-2xl ${className}`}>
      {/* Header */}
      <div className="flex h-[44px] items-center gap-2 px-4">
        <Sparkle size={13} className="shrink-0 fill-current text-running" />
        <span className="text-[13px] font-medium text-foreground">Trace</span>
        <span className="min-w-0 truncate text-[13px] text-muted-foreground">{title}</span>
        <span className="ml-auto shrink-0">
          <Pill status={status} />
        </span>
      </div>

      <div className="mx-2 mb-2 overflow-hidden rounded-xl tw-panel">
        {/* Metrics: two rows of three on phones, one row of six from sm up */}
        <div className="grid grid-cols-3 gap-y-3 border-b border-border py-3 sm:grid-cols-6">
          {(
            [
              ["Duration", fmtDur(elapsed)],
              ["Cost", fmtCost(totals.cost)],
              ["Tokens", fmtTokens(totals.tokens)],
              ["LLM calls", String(totals.llm)],
              ["Tool calls", String(totals.tools)],
              ["Errors", String(totals.errors)],
            ] as const
          ).map(([label, value], i) => (
            <div key={label} className={`border-border px-3 sm:px-4 ${i % 3 ? "border-l" : ""} ${i === 3 ? "sm:border-l" : ""}`}>
              <div className="text-[11.5px] text-muted-foreground">{label}</div>
              <Roll text={value} className={`mt-0.5 text-[15px] font-medium ${label === "Errors" && totals.errors ? "text-destructive" : "text-foreground"}`} />
            </div>
          ))}
        </div>

        {/* The waterfall scrolls sideways on narrow screens rather than squashing the timeline. */}
        <div className="overflow-x-auto">
          <div className="min-w-[600px] sm:min-w-[720px]" ref={wrap}>
            {/* Table. --tw-name is the span column's minimum width. */}
            <div className="relative tw-cols grid pb-1.5">
              {/* Axis */}
              <div className="flex h-[30px] items-center border-b border-r border-border px-4 text-[11.5px] text-muted-foreground">Span</div>
              <div className="relative h-[30px] border-b border-border">
                {ticks.map((t) => (
                  <span key={t} className="absolute top-1/2 -translate-y-1/2 pl-1.5 text-[11px] text-muted-foreground tabular-nums transition-[left] duration-500" style={{ left: `${pct(t0 + t * 1000)}%` }}>
                    {fmtTick(t)}
                  </span>
                ))}
              </div>

              {/* Grid lines and the live "now" line, behind the bars */}
              <div className="pointer-events-none absolute top-0 right-0 bottom-0 tw-timeline">
                {ticks.map((t) => (
                  <span key={t} className="absolute top-[30px] bottom-0 w-px bg-border-faint transition-[left] duration-500" style={{ left: `${pct(t0 + t * 1000)}%` }} />
                ))}
                {live && (
                  <span className="absolute top-[22px] bottom-0 w-px bg-running" style={{ left: `${pct(now)}%` }}>
                    <span className="absolute -top-[3px] -left-[3px] h-[7px] w-[7px] rounded-full bg-running" />
                  </span>
                )}
              </div>

              {/* Rows */}
              {rows.map((n) => {
                const s = n.span;
                const open = n.children.length > 0 && !collapsed.has(s.id);
                const isCollapsed = n.children.length > 0 && collapsed.has(s.id);
                const running = s.endedAt === null && live;
                const failed = s.status === "failed";
                const hot = hover === s.id || selected === s.id;
                const dur = n.end - n.start;
                const label = `${fmtDur(dur)}${n.cost > 0 ? ` · ${fmtCost(n.cost)}` : ""}`;
                const pick = () => setSelected((x) => (x === s.id ? null : s.id));
                const rowEvents = {
                  onMouseEnter: () => setHover(s.id),
                  onMouseLeave: () => setHover((h) => (h === s.id ? null : h)),
                  onClick: pick,
                };
                // The tree cell is the row's keyboard handle: Tab to it, Enter or Space opens its detail.
                const keyboard = {
                  role: "button",
                  tabIndex: 0,
                  "aria-pressed": selected === s.id,
                  onKeyDown: (e: ReactKeyboardEvent) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      pick();
                    }
                  },
                  onFocus: () => setHover(s.id),
                  onBlur: () => setHover((h) => (h === s.id ? null : h)),
                } as const;
                return (
                  <Fragment key={s.id}>
                    {/* Left: tree */}
                    <div {...rowEvents} {...keyboard} className={`tw-in relative flex cursor-pointer items-center gap-2 border-r border-border pr-3 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset ${hot ? "bg-accent" : ""}`} style={{ height: ROW, paddingLeft: 12 + n.depth * INDENT }}>
                      {Array.from({ length: n.depth }, (_, d) => (
                        <span key={d} className="absolute top-0 bottom-0 w-px bg-border" style={{ left: 12 + d * INDENT + 6 }} />
                      ))}
                      {n.children.length ? (
                        <button
                          className="grid h-4 w-4 shrink-0 place-items-center rounded text-tertiary hover:text-foreground"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggle(s.id);
                          }}
                          aria-label={open ? "Collapse" : "Expand"}
                        >
                          <ChevronRight size={13} className={`transition-transform duration-200 ${open ? "rotate-90" : ""}`} />
                        </button>
                      ) : (
                        <span className="w-4 shrink-0" />
                      )}
                      <span className="grid h-[22px] w-[22px] shrink-0 place-items-center rounded-sm tw-tile">
                        <SpanIcon span={s} />
                      </span>
                      <span className="min-w-0 truncate text-[13px]">
                        <span className="font-medium text-foreground">{s.name}</span>
                        {s.detail && <span className="ml-1.5 text-muted-foreground">{s.detail}</span>}
                      </span>
                      {running && <Spinner />}
                      {failed && <TriangleAlert size={12} className="shrink-0 text-destructive" />}
                      {isCollapsed && <span className="ml-auto shrink-0 rounded-sm bg-muted px-1.5 py-px text-[11px] text-muted-foreground tabular-nums">+{n.descendants}</span>}
                    </div>

                    {/* Right: bar */}
                    <div {...rowEvents} className={`tw-in relative cursor-pointer ${hot ? "bg-accent" : ""}`} style={{ height: ROW }}>
                      {isCollapsed ? (
                        <div className="absolute top-1/2 h-[5px] -translate-y-1/2" style={{ left: `${pct(n.start)}%`, width: `${Math.max(0.3, pct(n.end) - pct(n.start))}%` }}>
                          {n.leaves.map((l) => (
                            <span
                              key={l.span.id}
                              data-seg={l.span.status === "failed" ? "err" : l.span.kind === "llm" ? "llm" : "tool"}
                              className="tw-seg absolute top-0 h-full rounded-full transition-[left,width] duration-300"
                              style={{
                                left: `${((l.start - n.start) / Math.max(1, n.end - n.start)) * 100}%`,
                                width: `max(3px, ${((l.end - l.start) / Math.max(1, n.end - n.start)) * 100}%)`,
                              }}
                            />
                          ))}
                        </div>
                      ) : (
                        <span
                          className={`absolute top-1/2 h-[14px] -translate-y-1/2 rounded-sm border transition-[left,width] duration-300 ease-linear ${failed ? "tw-bar-err" : s.kind === "llm" ? "tw-bar-llm" : s.kind === "tool" ? "tw-bar-tool" : "tw-bar-agent"} ${running ? "tw-running" : ""} ${hot ? "tw-hot" : ""}`}
                          style={{ left: `${pct(n.start)}%`, width: `max(4px, ${pct(n.end) - pct(n.start)}%)` }}
                        />
                      )}
                      <span className="absolute top-1/2 flex -translate-y-1/2 items-center gap-2 px-2 text-[12px] whitespace-nowrap text-muted-foreground tabular-nums transition-[left] duration-300 ease-linear" style={labelAt(pct(n.start), pct(n.end))}>
                        {label}
                        {slowest?.span.id === s.id && <span className="rounded-sm bg-warning-subtle px-1.5 py-px text-[11px] font-medium text-warning">Slowest</span>}
                      </span>
                    </div>
                  </Fragment>
                );
              })}

              {/* Detail card, under the selected row */}
              <AnimatePresence>
                {sel && (
                  <Detail
                    key={sel.span.id}
                    node={sel}
                    t0={t0}
                    top={30 + (selIndex + 1) * ROW + 6}
                    leftPct={pct(sel.start)}
                    onClose={() => setSelected(null)}
                  />
                )}
              </AnimatePresence>
            </div>
            {/* Room for the detail card under the last rows */}
            {sel && <div style={{ height: Math.max(0, 300 - (rows.length - selIndex - 1) * ROW) }} />}
          </div>
        </div>
      </div>
    </div>
  );
}

function Detail({ node, t0, top, leftPct, onClose }: { node: Node; t0: number; top: number; leftPct: number; onClose: () => void }) {
  const s = node.span;
  const sub = s.kind === "agent" ? (s.parentId ? "Sub-agent" : "Agent") : s.kind === "llm" ? "LLM call" : "Tool call";
  const via = s.kind === "tool" ? NAMES[s.service ?? ""] ?? s.service : s.detail;
  const facts: [string, string][] = [
    ["Duration", fmtDur(node.end - node.start)],
    ["Started", `+${fmtDur(node.start - t0)}`],
  ];
  if (node.cost > 0) facts.push(["Cost", fmtCost(node.cost)]);
  if (node.tokensIn || node.tokensOut) facts.push(["Tokens in", fmtTokens(node.tokensIn)], ["Tokens out", fmtTokens(node.tokensOut)]);
  if (node.children.length) facts.push(["Spans", String(node.descendants)]);
  return (
    <motion.div
      initial={{ opacity: 0, y: -6, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: -4, scale: 0.98 }}
      transition={morphSpring}
      className="tw-detail absolute z-10 w-[min(300px,calc(100vw-24px))] rounded-xl p-3"
      // Under the span's bar: the timeline column starts at max(--tw-name, 34%) and takes the rest.
      style={{ top, left: `clamp(8px, calc(max(var(--tw-name), 34%) + (100% - max(var(--tw-name), 34%)) * ${(leftPct / 100).toFixed(4)} - 12px), calc(100% - 308px))` }}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 grid h-[26px] w-[26px] shrink-0 place-items-center rounded-sm tw-tile">
          <SpanIcon span={s} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-medium text-foreground">{s.name}</div>
          <div className="truncate text-[11.5px] text-muted-foreground">
            {sub}
            {via ? ` · ${via}` : ""}
          </div>
        </div>
        <Pill status={s.status} />
        <button className="grid h-5 w-5 place-items-center rounded text-tertiary hover:text-foreground" onClick={onClose} aria-label="Close">
          <X size={13} />
        </button>
      </div>
      <div className="mt-3 grid grid-cols-3 gap-x-3 gap-y-2.5 rounded-lg bg-border-faint p-2.5">
        {facts.map(([k, v]) => (
          <div key={k}>
            <div className="text-[10.5px] text-muted-foreground">{k}</div>
            <div className="text-[13px] font-medium text-foreground tabular-nums">{v}</div>
          </div>
        ))}
      </div>
      {s.error && (
        <div className="mt-2.5 flex gap-2 rounded-lg bg-destructive-subtle p-2.5 text-[12px] leading-snug text-destructive">
          <TriangleAlert size={13} className="mt-px shrink-0" />
          {s.error}
        </div>
      )}
      {s.input && (
        <div className="mt-2.5">
          <div className="text-[10.5px] text-muted-foreground">Input</div>
          <div className="mt-0.5 line-clamp-3 text-[12px] leading-snug text-foreground-2">{s.input}</div>
        </div>
      )}
      {s.output && (
        <div className="mt-2">
          <div className="text-[10.5px] text-muted-foreground">Output</div>
          <div className="mt-0.5 line-clamp-3 text-[12px] leading-snug text-foreground-2">{s.output}</div>
        </div>
      )}
    </motion.div>
  );
}
