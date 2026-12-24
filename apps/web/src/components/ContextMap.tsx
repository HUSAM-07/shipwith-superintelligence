// Context Map: what fills an agent's context window. Each item of the next model call is a tile
// sized by its tokens (system prompt, tools, memory, files, chat, tool results), the unused window
// is hatched on the right. Hover a tile for its share and what it is. Pure view: no fetching here.
import type { ContextItem, ContextMapData } from "@shipwith/core";
import { Check, ChevronDown } from "@/components/icons";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Roll, ServiceIcon } from "./TraceWaterfall";

export interface ContextAgent {
  id: string;
  name: string;
  modelLabel: string;
  vendor: string;
  window: number;
}

const fmtK = (n: number) => (n < 1000 ? String(n) : n < 100_000 ? `${(n / 1000).toFixed(1)}k` : `${Math.round(n / 1000)}k`);
const fmtWindow = (n: number) => (n >= 1_000_000 ? `${n / 1_000_000}M` : `${Math.round(n / 1000)}k`);
const toolName = (n: string) => (n.charAt(0).toUpperCase() + n.slice(1)).replace(/_/g, " ");

// ---------------------------------------------------------------- treemap

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Squarified treemap that keeps the input order (so the system prompt and tools stay top-left, like
 * the call is built): rows grow while that improves their worst aspect ratio.
 */
function squarify(values: number[], r: Rect): Rect[] {
  const total = values.reduce((a, b) => a + b, 0);
  if (!total || r.w <= 0 || r.h <= 0) return values.map(() => ({ ...r, w: 0, h: 0 }));
  const scale = (r.w * r.h) / total;
  const areas = values.map((v) => v * scale);
  const out: Rect[] = [];
  const rect = { ...r };
  const worst = (row: number[], side: number) => {
    const s = row.reduce((a, b) => a + b, 0);
    return Math.max(...row.map((a) => Math.max((side * side * a) / (s * s), (s * s) / (side * side * a))));
  };
  let i = 0;
  while (i < areas.length) {
    const side = Math.min(rect.w, rect.h);
    const row = [areas[i]];
    let j = i + 1;
    while (j < areas.length && worst([...row, areas[j]], side) <= worst(row, side)) row.push(areas[j++]);
    const sum = row.reduce((a, b) => a + b, 0);
    if (rect.w >= rect.h) {
      const w = sum / rect.h;
      let y = rect.y;
      for (const a of row) {
        out.push({ x: rect.x, y, w, h: a / w });
        y += a / w;
      }
      rect.x += w;
      rect.w -= w;
    } else {
      const h = sum / rect.w;
      let x = rect.x;
      for (const a of row) {
        out.push({ x, y: rect.y, w: a / h, h });
        x += a / h;
      }
      rect.y += h;
      rect.h -= h;
    }
    i = j;
  }
  return out;
}

// ---------------------------------------------------------------- bits

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  // Measured before paint, so the first frame already has the real width.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(e.contentRect.width));
    ro.observe(el);
    setW(el.getBoundingClientRect().width);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

function ContextIcon() {
  return (
    <svg viewBox="0 0 14 14" width="13" height="13" aria-hidden>
      <rect x="0.5" y="0.5" width="7" height="13" rx="2" fill="var(--cm-accent)" />
      <rect x="9" y="0.5" width="4.5" height="6" rx="1.5" fill="var(--cm-accent)" opacity=".55" />
      <rect x="9" y="8" width="4.5" height="5.5" rx="1.5" fill="var(--cm-accent)" opacity=".3" />
    </svg>
  );
}

function AgentPicker({ agents, selected, onSelect }: { agents: ContextAgent[]; selected: ContextAgent; onSelect: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", esc);
    };
  }, [open]);
  return (
    <div ref={box} className="relative">
      <button className="cm-chip flex h-[28px] items-center gap-1.5 rounded-md pr-1.5 pl-2 text-[13px]" onClick={() => setOpen((o) => !o)} aria-haspopup="listbox" aria-expanded={open}>
        <ServiceIcon service={selected.vendor} model size={13} />
        <span className="font-medium text-foreground">{selected.name}</span>
        <span className="cm-pill rounded-sm px-1.5 text-[11px] tabular-nums">{fmtWindow(selected.window)}</span>
        <ChevronDown size={13} className={`text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      <AnimatePresence>
        {open && (
          <motion.ul
            role="listbox"
            initial={{ opacity: 0, y: -4, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.98 }}
            transition={{ duration: 0.14 }}
            className="cm-menu absolute top-[34px] left-0 z-20 w-[230px] rounded-xl p-1"
          >
            {agents.map((a) => (
              <li key={a.id}>
                <button
                  role="option"
                  aria-selected={a.id === selected.id}
                  className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left ${a.id === selected.id ? "bg-accent" : "hover:bg-accent"}`}
                  onClick={() => {
                    setOpen(false);
                    onSelect(a.id);
                  }}
                >
                  <span className="cm-tile grid h-6 w-6 shrink-0 place-items-center rounded-sm">
                    <ServiceIcon service={a.vendor} model size={12} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium text-foreground">{a.name}</span>
                    <span className="block truncate text-[11.5px] text-muted-foreground">{a.modelLabel}</span>
                  </span>
                  <span className="cm-pill rounded-sm px-1.5 text-[11px] tabular-nums">{fmtWindow(a.window)}</span>
                  {a.id === selected.id && <Check size={12} className="text-muted-foreground" />}
                </button>
              </li>
            ))}
          </motion.ul>
        )}
      </AnimatePresence>
    </div>
  );
}

// ---------------------------------------------------------------- the component

const HEIGHT = 260;
const GAP = 3;
const MIN_USED = 0.07;
/** On a phone 7% of the width is a sliver, so the used part gets at least half. */
const MIN_USED_NARROW = 0.5;
const NARROW = 560;

export function ContextMap({
  data,
  agents,
  agentId,
  onSelectAgent,
  className = "",
}: {
  data: ContextMapData;
  agents: ContextAgent[];
  agentId: string;
  onSelectAgent: (id: string) => void;
  className?: string;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<{
    id: string;
    x: number;
    y: number;
  } | null>(null);
  const selected = agents.find((a) => a.id === agentId) ?? {
    id: agentId,
    name: "Agent",
    modelLabel: data.modelLabel,
    vendor: data.vendor,
    window: data.window,
  };
  const used = Math.min(data.used, data.window);
  const free = Math.max(0, data.window - used);
  const pct = Math.round((used / data.window) * 100);

  // The used part gets a share of the width equal to its share of the window (with a floor so
  // small contexts stay readable); the free window takes the rest.
  const minUsed = width < NARROW ? MIN_USED_NARROW : MIN_USED;
  const usedW = width ? Math.min(width, Math.max(width * minUsed, (width * used) / data.window)) : 0;
  const rects = useMemo(
    () =>
      squarify(
        data.items.map((i) => i.tokens),
        { x: 0, y: 0, w: usedW, h: HEIGHT },
      ),
    [data.items, usedW],
  );
  const hovered = hover ? data.items.find((i) => i.id === hover.id) : undefined;

  return (
    <div className={`cmap w-full ${className}`}>
      <div className="mb-2.5 flex flex-wrap items-center gap-2">
        <span className="flex items-center gap-1.5 text-[13px] font-medium text-foreground">
          <ContextIcon /> Context
        </span>
        <AgentPicker agents={agents.length ? agents : [selected]} selected={selected} onSelect={onSelectAgent} />
        <span className="ml-auto flex items-center gap-2 text-[13px] tabular-nums">
          <span>
            <Roll text={fmtK(used)} className="font-medium text-foreground" />
            <span className="text-muted-foreground"> / {fmtWindow(data.window)}</span>
          </span>
          <span className="cm-pill rounded-sm px-1.5 py-px text-[12px]">
            <Roll text={`${pct}%`} />
          </span>
        </span>
      </div>

      <div className="cm-frame relative rounded-xl p-[3px]">
        <div ref={ref} className="relative overflow-hidden rounded-md" style={{ height: HEIGHT }} onMouseLeave={() => setHover(null)}>
          {/* Tiles mount once the width is known, at their size, instead of growing out of 0. */}
          {width > 0 &&
            data.items.map((it, i) => {
              const r = rects[i];
              if (!r) return null;
              const w = Math.max(0, r.w - GAP);
              const h = Math.max(0, r.h - GAP);
              const dim = hover && hover.id !== it.id;
              return (
                <div
                  key={it.id}
                  className={`cm-t cm-${it.kind} absolute overflow-hidden rounded-sm px-2 py-1.5 transition-[left,top,width,height,opacity] duration-500 ease-[cubic-bezier(.2,.8,.2,1)]`}
                  style={{
                    left: r.x,
                    top: r.y,
                    width: w,
                    height: h,
                    opacity: dim ? 0.38 : 1,
                  }}
                  onMouseMove={(e) => {
                    const box = ref.current!.getBoundingClientRect();
                    setHover({
                      id: it.id,
                      x: e.clientX - box.left,
                      y: e.clientY - box.top,
                    });
                  }}
                >
                  {w > 26 && h > 16 && (
                    <>
                      <div className="flex items-center gap-1 text-[12px] leading-[16px] font-medium whitespace-nowrap text-kind">
                        {it.service && it.kind !== "tools" && it.kind !== "result" && it.kind !== "system" && it.service !== "files" && it.service !== "memory" && it.service !== "terminal" && (
                          <span className="shrink-0">
                            <ServiceIcon service={it.service} size={11} />
                          </span>
                        )}
                        {it.name}
                      </div>
                      {h > 32 && (
                        <div className="text-[11.5px] leading-[16px] whitespace-nowrap text-kind-sub tabular-nums">
                          {fmtK(it.tokens)}
                          {w > 96 && ` · ${it.label}`}
                        </div>
                      )}
                    </>
                  )}
                </div>
              );
            })}

          {/* The unused window */}
          {width > 0 && (
            <div
              className="cm-free absolute rounded-sm px-2 py-1.5 transition-[left,width,opacity] duration-500 ease-[cubic-bezier(.2,.8,.2,1)]"
              style={{
                left: usedW,
                top: 0,
                width: Math.max(0, width - usedW - GAP),
                height: HEIGHT - GAP,
                opacity: hover && hover.id !== "free" ? 0.5 : 1,
              }}
              onMouseMove={(e) => {
                const box = ref.current!.getBoundingClientRect();
                setHover({
                  id: "free",
                  x: e.clientX - box.left,
                  y: e.clientY - box.top,
                });
              }}
            >
              <div className="text-[12px] leading-[16px] text-muted-foreground">Free</div>
              <div className="text-[11.5px] leading-[16px] text-tertiary tabular-nums">{fmtK(free)}</div>
            </div>
          )}

        </div>

        {/* Hover card: outside the clipped box, so a long tool list can hang below the map. */}
        <AnimatePresence>
          {hover && <HoverCard key="card" item={hovered} free={hover.id === "free" ? free : null} window={data.window} compactAt={data.compactAt} x={hover.x + 3} y={hover.y + 3} width={width} />}
        </AnimatePresence>
      </div>
    </div>
  );
}

function HoverCard({
  item,
  free,
  window,
  compactAt,
  x,
  y,
  width,
}: {
  item: ContextItem | null | undefined;
  free: number | null;
  window: number;
  compactAt: number;
  x: number;
  y: number;
  width: number;
}) {
  if (!item && free === null) return null;
  const cardW = item?.tools ? 300 : 250;
  const left = Math.min(Math.max(8, x + 14), Math.max(8, width - cardW - 8));
  const top = Math.min(y + 16, HEIGHT - 70);
  return (
    <motion.div
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.12 }}
      className="cm-card pointer-events-none absolute z-10 rounded-lg px-3 py-2.5"
      style={{ left, top, width: cardW }}
    >
      {item ? (
        <>
          <div className="flex items-center gap-2 text-[13px] font-medium text-foreground">
            <span className={`cm-${item.kind} h-[10px] w-[10px] shrink-0 rounded-xs border`} />
            <span className="truncate">{item.name}</span>
          </div>
          <div className="mt-0.5 text-[12px] text-muted-foreground tabular-nums">
            {item.label} · {fmtK(item.tokens)} tokens · {((item.tokens / window) * 100).toFixed(1)}%
          </div>
          {item.detail && <div className="mt-1 text-[12px] text-foreground-2">{item.detail}</div>}
          {item.tools && (
            <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1">
              {item.tools.slice(0, 24).map((t) => (
                <span key={t.name} className="flex min-w-0 items-center gap-1.5 text-[12px] text-foreground-2">
                  <span className="grid w-3.5 shrink-0 place-items-center">
                    <ServiceIcon service={t.service} size={11} />
                  </span>
                  <span className="truncate">{toolName(t.name)}</span>
                </span>
              ))}
              {item.tools.length > 24 && <span className="text-[12px] text-muted-foreground">+{item.tools.length - 24} more</span>}
            </div>
          )}
        </>
      ) : (
        <>
          <div className="text-[13px] font-medium text-foreground">Free</div>
          <div className="mt-0.5 text-[12px] text-muted-foreground tabular-nums">
            {fmtK(free!)} tokens · {((free! / window) * 100).toFixed(1)}% of the window
          </div>
          <div className="mt-1 text-[12px] text-foreground-2">Older messages are summarised once the conversation passes {fmtK(compactAt)}.</div>
        </>
      )}
    </motion.div>
  );
}
