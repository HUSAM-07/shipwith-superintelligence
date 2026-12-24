// The live migration card: a Supabase migration applied table by table. Progress arrives as whole
// snapshots (tool.progress); the card plays them back at a readable pace, sweeping a scan line
// down the sample rows whenever a statement changes them. Finished cards are browsable by tab.
import { Check, KeyRound, Link2, Table2, X, Zap } from "@/components/icons";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { MigrationColumn, MigrationTable, MigrationView, SupabaseStatus } from "@shipwith/core";
import { BRAND_PATHS } from "./brand-paths";
import { chartDot } from "../lib/tones";

const ROWS = 5;
const MAX_COLS = 4;
const SCAN_MS = 1100;
const STEP_MS = 420;

export function SupabaseMark({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden className="shrink-0">
      <path fill={BRAND_PATHS.supabase.hex} d={BRAND_PATHS.supabase.path} />
    </svg>
  );
}

function Ring({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" className="bd-spin shrink-0" aria-hidden>
      <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeOpacity="0.22" strokeWidth="2" />
      <path d="M8 2a6 6 0 0 1 6 6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

// ---------------------------------------------------------------- status line

/** "⚡ Supabase  Dry-ran it on acme-prod ✓" — what the schema / dry-run / query tools did. */
export function SupabaseStatusLine({ status, pending }: { status: SupabaseStatus | null; pending: string | null }) {
  return (
    <div className="flex items-center gap-2 text-[15px]">
      <SupabaseMark size={17} />
      <span className="font-medium tracking-[-0.015em]">Supabase</span>
      <AnimatePresence mode="wait" initial={false}>
        <motion.span
          key={pending ?? status?.text}
          initial={{ opacity: 0, filter: "blur(4px)" }}
          animate={{ opacity: 1, filter: "blur(0px)" }}
          exit={{ opacity: 0, filter: "blur(4px)" }}
          transition={{ duration: 0.2 }}
          className="flex min-w-0 items-center gap-1.5 text-muted-foreground"
        >
          {pending ? <span className="shimmer-text truncate">{pending}</span> : <span className="truncate">{status?.text}</span>}
          {!pending && status && (status.ok ? <Check size={15} strokeWidth={2.6} className="text-success" /> : <X size={15} strokeWidth={2.6} className="text-destructive" />)}
        </motion.span>
      </AnimatePresence>
    </div>
  );
}

// ---------------------------------------------------------------- playback

const activeTable = (v: MigrationView): string | null => {
  if (v.current != null) return v.steps[v.current]?.table ?? null;
  const running = v.tables.find((t) => t.status === "running");
  return running?.name ?? [...v.tables].reverse().find((t) => t.status !== "pending")?.name ?? null;
};

function rowsDiffer(a: MigrationTable | undefined, b: MigrationTable | undefined): boolean {
  if (!a || !b || !a.rows.length || !b.rows.length) return false;
  return JSON.stringify(a.rows) !== JSON.stringify(b.rows) && a.rows.length === b.rows.length;
}

type Scan = { table: string; from: MigrationTable; at: number; ms: number };

/** Show live snapshots one statement at a time, at least STEP_MS each and SCAN_MS when rows change. */
function usePlayback(latest: MigrationView, live: boolean) {
  const [shown, setShown] = useState(latest);
  const [scan, setScan] = useState<Scan | null>(null);
  const queue = useRef<MigrationView[]>([]);
  const shownRef = useRef(latest);
  const last = useRef<string>("");

  useEffect(() => {
    if (!live) {
      shownRef.current = latest;
      setShown(latest);
      return;
    }
    const sig = JSON.stringify([latest.status, latest.current, latest.steps.map((s) => s.status), latest.tables.map((t) => t.rows)]);
    if (sig !== last.current) {
      last.current = sig;
      queue.current.push(latest);
    }
  }, [latest, live]);

  useEffect(() => {
    if (!live) return;
    let timer: ReturnType<typeof setTimeout>;
    const pump = () => {
      const next = queue.current.shift();
      if (!next) {
        timer = setTimeout(pump, 60);
        return;
      }
      const prev = shownRef.current;
      const table = activeTable(next);
      const before = prev.tables.find((t) => t.name === table);
      const after = next.tables.find((t) => t.name === table);
      const changed = !!table && rowsDiffer(before, after);
      // Once the real run has finished, catch up faster so the card doesn't trail the reply.
      const behind = queue.current.some((q) => q.status === "applied" || q.status === "failed") || queue.current.length > 6;
      shownRef.current = next;
      setShown(next);
      setScan(changed ? { table: table!, from: before!, at: performance.now(), ms: behind ? SCAN_MS / 2 : SCAN_MS } : null);
      timer = setTimeout(pump, changed ? (behind ? SCAN_MS / 2 : SCAN_MS) : behind ? STEP_MS / 3 : STEP_MS);
    };
    pump();
    return () => clearTimeout(timer);
  }, [live]);

  // Scan progress 0..1, driven by animation frames while a scan runs.
  const [p, setP] = useState(1);
  useEffect(() => {
    if (!scan) return setP(1);
    let raf = 0;
    const tick = () => {
      const t = Math.min(1, (performance.now() - scan.at) / (scan.ms - 150));
      setP(t);
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [scan]);

  return { shown, scan: scan && p < 1 ? { ...scan, p } : null };
}

// ---------------------------------------------------------------- cells

const short = (v: unknown) => String(v).replace(/-/g, "").slice(0, 8);

function fmtTime(v: string): string {
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return v;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function Cell({ col, value, labels }: { col: MigrationColumn; value: unknown; labels: Record<string, string> | undefined }) {
  if (value === null || value === undefined)
    return <span className="inline-flex h-[20px] items-center rounded-sm border border-dashed border-strong px-1.5 font-mono text-[10.5px] tracking-[0.06em] text-tertiary">NULL</span>;
  if (col.fk) {
    const label = labels?.[String(value)];
    if (label)
      return (
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <span className={`h-[7px] w-[7px] shrink-0 rounded-full ${chartDot(label)}`} />
          <span className="truncate">{label}</span>
        </span>
      );
  }
  if (col.pk || col.type === "uuid" || col.fk) return <span className="font-mono text-[13px] text-muted-foreground">{short(value)}</span>;
  if (/^timestamp|^date/.test(col.type)) return <span className="font-mono text-[13px] text-foreground-2">{fmtTime(String(value))}</span>;
  if (typeof value === "object") return <span className="truncate font-mono text-[12.5px] text-muted-foreground">{JSON.stringify(value)}</span>;
  return <span className="truncate">{String(value)}</span>;
}

const LABELISH = /^(name|title|body|email|slug|username|label|subject)$/;

function pickColumns(t: MigrationTable, max = MAX_COLS): MigrationColumn[] {
  const pk = t.columns.filter((c) => c.pk);
  const label = t.columns.filter((c) => !c.pk && LABELISH.test(c.name)).slice(0, 2);
  const touched = t.columns.filter((c) => c.touched);
  // With changes to show, other foreign keys and timestamps would only crowd them out.
  const rest = t.columns.filter((c) => !c.pk && !c.touched && !(touched.length && (c.fk || /^timestamp|^date/.test(c.type))));
  const out: MigrationColumn[] = [];
  for (const c of [...pk.slice(0, 1), ...label.slice(0, 1), ...touched, ...label.slice(1), ...rest]) if (!out.includes(c)) out.push(c);
  // Keep the table's own column order among the ones shown.
  const picked = out.slice(0, max);
  return t.columns.filter((c) => picked.includes(c));
}

function Grid({ table, scan, compact = false }: { table: MigrationTable; scan: (Scan & { p: number }) | null; compact?: boolean }) {
  // Compact (phone-width, e.g. the landing page mockups): three columns and no minimum width.
  const cols = pickColumns(table, compact ? 3 : MAX_COLS);
  const tmpl = `36px ${cols.map((c) => (c.pk ? "minmax(84px,0.7fr)" : c.touched ? "minmax(148px,1fr)" : "minmax(96px,1.3fr)")).join(" ")}`;
  const slots = Array.from({ length: ROWS }, (_, i) => i);
  return (
    // Narrow screens scroll the grid sideways instead of squeezing the columns.
    <div className="relative overflow-x-auto overflow-y-hidden">
      <div className={compact ? "" : "min-w-[460px]"}>
      <div className="grid border-b border-border text-[14px]" style={{ gridTemplateColumns: tmpl }}>
        <span />
        {cols.map((c) => (
          <span key={c.name} className={`flex h-[40px] items-center gap-1.5 truncate px-2 ${c.touched ? "bg-success-subtle font-medium text-success" : ""}`}>
            {c.pk && <KeyRound size={12} className="shrink-0 text-tertiary" />}
            {c.touched && (c.indexed ? <Zap size={13} className="shrink-0" /> : c.fk ? <Link2 size={13} className="shrink-0" /> : null)}
            <span className="truncate">{c.name}</span>
            {!c.touched && <span className="truncate font-mono text-[11.5px] text-tertiary">{c.type}</span>}
          </span>
        ))}
      </div>
      <div className="relative">
        {slots.map((i) => {
          const from = scan?.table === table.name ? scan.from.rows[i] : undefined;
          // Rows above the scan line already show their new values.
          const passed = !scan || scan.p > (i + 0.5) / ROWS;
          const row = passed ? table.rows[i] : (from ?? table.rows[i]);
          const fresh = !!scan && passed && from && JSON.stringify(from) !== JSON.stringify(table.rows[i]);
          return (
            <div key={i} className={`grid h-[40px] items-center border-b border-border text-[15px] last:border-0 ${fresh ? "bg-success-subtle" : ""}`} style={{ gridTemplateColumns: tmpl }}>
              <span className="pl-4 font-mono text-[12px] text-tertiary">{row ? i + 1 : ""}</span>
              {cols.map((c) => (
                <span key={c.name} className={`flex h-full min-w-0 items-center px-2 ${c.touched ? "bg-success-subtle" : ""}`}>
                  {row && <Cell col={c} value={row[c.name]} labels={table.labels[c.name]} />}
                </span>
              ))}
            </div>
          );
        })}
        {scan?.table === table.name && (
          <div className="pointer-events-none absolute inset-x-0 h-[2px]" style={{ top: `${scan.p * 100}%` }}>
            <div className="h-[2px] scan-glow bg-success" />
            <div className="absolute inset-x-0 -top-10 h-10 bg-gradient-to-b from-transparent to-success-subtle" />
          </div>
        )}
      </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- card

function useTicker(on: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

export function MigrationCard({ view: latest, live, compact = false }: { view: MigrationView; live: boolean; compact?: boolean }) {
  const { shown: v, scan } = usePlayback(latest, live);
  const done = v.status === "applied" || v.status === "failed";
  const now = useTicker(!done);
  const [picked, setPicked] = useState<string | null>(null);
  const following = activeTable(v);
  const selected = (done && picked) || following || v.tables[0]?.name;
  const visible = done ? v.tables.filter((t) => t.status !== "pending" || v.status === "applied") : v.tables.filter((t) => t.status !== "pending");
  const table = visible.find((t) => t.name === selected);
  const step = v.current != null ? v.steps[v.current] : null;
  // Time is the real run's, even while playback is still catching up with it.
  const secs = (((latest.finishedAt ?? (done ? v.finishedAt : null) ?? now) - v.startedAt) / 1000).toFixed(1);
  const sqlLine = useMemo(() => step?.sql.replace(/\s+/g, " ").trim() ?? "", [step]);

  return (
    <div className="overflow-hidden rounded-2xl bg-background shadow-card">
      <header className="flex items-center gap-3.5 px-4 py-3.5">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-elevated shadow-card">
          <SupabaseMark size={21} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[16px] font-medium tracking-[-0.015em]">{v.name}</div>
          <div className="truncate text-[14px] text-muted-foreground">
            {v.project.name} · {v.tables.length} table{v.tables.length === 1 ? "" : "s"}
          </div>
        </div>
        <AnimatePresence mode="wait" initial={false}>
          <motion.span
            key={v.status === "applied" ? "applied" : v.status === "failed" ? "failed" : "running"}
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            className={`flex shrink-0 items-center gap-1.5 text-[15px] tabular-nums ${v.status === "applied" ? "text-success" : v.status === "failed" ? "text-destructive" : "text-muted-foreground"}`}
          >
            {v.status === "applied" ? (
              <>
                <Check size={15} strokeWidth={2.6} /> Applied in {secs}s
              </>
            ) : v.status === "failed" ? (
              <>
                <X size={15} strokeWidth={2.6} /> Stopped
              </>
            ) : (
              <>
                <Ring /> {v.status === "checking" ? "Checking" : "Running"} <span className="font-medium text-foreground">{secs}s</span>
              </>
            )}
          </motion.span>
        </AnimatePresence>
      </header>

      {visible.length > 0 && (
        <div className="flex items-end gap-0.5 overflow-x-auto bg-card px-3 pt-2" role="tablist">
          {visible.map((t, i) => {
            const on = t.name === selected;
            return (
              <motion.button
                key={t.name}
                role="tab"
                aria-selected={on}
                layout
                initial={{ opacity: 0, x: -8 }}
                animate={{ opacity: 1, x: 0 }}
                disabled={!done}
                onClick={() => setPicked(t.name)}
                className={`relative flex shrink-0 items-center gap-2 rounded-t-lg px-3.5 py-2 text-[15px] transition-colors ${on ? "bg-background text-foreground" : "text-muted-foreground enabled:hover:text-foreground"}`}
              >
                {!on && i > 0 && visible[i - 1].name !== selected && <span className="absolute top-1/2 left-0 h-4 w-px -translate-y-1/2 bg-strong" />}
                <Table2 size={15} className={on ? "text-foreground-2" : "text-tertiary"} />
                {t.name}
                {t.status === "running" ? (
                  <span className="text-success">
                    <Ring />
                  </span>
                ) : t.status === "done" ? (
                  <Check size={14} strokeWidth={2.6} className="text-success" />
                ) : t.status === "failed" ? (
                  <X size={14} strokeWidth={2.6} className="text-destructive" />
                ) : null}
              </motion.button>
            );
          })}
        </div>
      )}

      {table ? <Grid table={table} scan={scan} compact={compact} /> : v.status === "checking" ? <div className="px-4 py-6 text-[14px] text-muted-foreground">Dry-running the whole migration first…</div> : null}

      <footer className="flex min-h-[52px] items-center gap-3 border-t border-border px-4 py-3 text-[14px]">
        {!done && step ? (
          <>
            <span className="shrink-0 rounded-sm bg-success-subtle px-1.5 py-0.5 text-[12.5px] font-medium text-success">{step.kind}</span>
            <AnimatePresence mode="wait" initial={false}>
              <motion.code key={step.index} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={{ duration: 0.18 }} className="truncate font-mono text-[13px] text-foreground-2">
                {sqlLine}
              </motion.code>
            </AnimatePresence>
          </>
        ) : v.status === "failed" ? (
          <span className="flex min-w-0 items-start gap-1.5 text-destructive">
            <X size={15} className="mt-0.5 shrink-0" />
            <span className="break-words">{v.error}</span>
          </span>
        ) : done ? (
          <>
            <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
              <Check size={15} strokeWidth={2.4} className="shrink-0 text-success" />
              <span className="truncate">{table?.summary ?? `${v.steps.length} statements applied`}</span>
            </span>
            <a href={v.dashboardUrl} target="_blank" rel="noreferrer" className="ml-auto flex shrink-0 items-center gap-1 rounded-full bg-success-subtle px-3 py-1 text-[13.5px] font-medium text-success hover:brightness-95">
              Open in Supabase ↗
            </a>
          </>
        ) : (
          <span className="text-muted-foreground">Starting…</span>
        )}
      </footer>
    </div>
  );
}
