"use client";
import {
  forwardRef,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type HTMLAttributes,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { cn, useControllable, useIsoLayoutEffect, useReducedMotion } from "../../lib/utils";
import { IconAlert, IconCheck, IconCheckCircle, IconUser } from "../../lib/icons";
import "./agent-recap.css";

/* ---------------------------------------------------------------- types */

export type RecapKind = "needs" | "failed" | "done";
export type RecapEvent = {
  id: string;
  at: Date | string | number;
  kind: RecapKind;
  title: string;
  detail?: string;
  logo?: ReactNode;
  /** many small things merged into one card – also makes its peak taller */
  count?: number;
  /** the main action's label: Approve, Merge, Send … (failed cards default to Retry) */
  action?: string;
  /** past tense of the action: Approved, Merged … */
  doneLabel?: string;
};

/** idle – waiting · working – its action runs · acted – approved / fixed · undone – a done card taken back */
export type RecapCardState = "idle" | "working" | "acted" | "undone";

export interface AgentRecapProps extends Omit<HTMLAttributes<HTMLElement>, "title"> {
  events?: RecapEvent[];
  /** when the person left – defaults to 12 hours before `until` */
  since?: Date | string | number;
  until?: Date | string | number;
  onAction?: (event: RecapEvent, action: "primary" | "review") => void | Promise<unknown>;
  onUndo?: (event: RecapEvent) => void;
  onRedo?: (event: RecapEvent) => void;
  /** Offer Undo / Redo. Without it, a done card gets a View button (onAction "review") and an acted
   *  card keeps only its past-tense label. */
  undoable?: boolean;
  limit?: number;
  replay?: number;
  title?: ReactNode;
  locale?: string;
  /** state per event id (controlled) */
  cardStates?: Record<string, RecapCardState>;
  defaultCardStates?: Record<string, RecapCardState>;
  onCardStatesChange?: (states: Record<string, RecapCardState>) => void;
}

type CardState = RecapCardState;
const NO_STATES: Record<string, RecapCardState> = {};

const LANES: Array<{ kind: RecapKind; label: string; empty: string; Icon: (p: { size?: number }) => ReactNode }> = [
  { kind: "needs", label: "Needs you", empty: "Nothing waits for you", Icon: IconUser },
  { kind: "failed", label: "Failed", empty: "Nothing failed", Icon: IconAlert },
  { kind: "done", label: "Done", empty: "Nothing finished yet", Icon: IconCheckCircle },
];

const toMs = (v: Date | string | number | undefined) => (v === undefined ? NaN : new Date(v).getTime());

function span(ms: number) {
  const m = Math.max(0, Math.round(ms / 60000));
  const h = Math.floor(m / 60);
  return h ? `${h}h ${m % 60}m` : `${m}m`;
}

/* ---------------------------------------------------------------- component */

export const AgentRecap = forwardRef<HTMLElement, AgentRecapProps>(function AgentRecap(
  {
    events = [],
    since,
    until,
    onAction,
    onUndo,
    onRedo,
    undoable = true,
    limit = 3,
    replay = 1800,
    title = "While you were away",
    locale,
    cardStates,
    defaultCardStates = NO_STATES,
    onCardStatesChange,
    className,
    style,
    ...rest
  },
  ref,
) {
  const uid = useId();
  const reduced = useReducedMotion();
  const [renderedAt] = useState(() => Date.now());
  const to = Number.isFinite(toMs(until)) ? toMs(until) : renderedAt;
  const from = Number.isFinite(toMs(since)) ? toMs(since) : to - 12 * 3600000;
  const range = Math.max(1, to - from);
  const iso = (t: number) => (Number.isFinite(t) ? new Date(t).toISOString() : undefined);

  const timeFmt = useMemo(() => new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" }), [locale]);
  const fullFmt = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: "full", timeStyle: "short" }), [locale]);
  const numFmt = useMemo(() => new Intl.NumberFormat(locale), [locale]);

  /* events with a readable time, oldest first */
  const list = useMemo(
    () =>
      events
        .map((e) => ({ e, t: toMs(e.at) }))
        .filter((x) => Number.isFinite(x.t))
        .sort((a, b) => a.t - b.t),
    [events],
  );

  /* ----- chart geometry ----- */
  const chartRef = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(772);
  useIsoLayoutEffect(() => {
    const el = chartRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    setW(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  const H = 96;
  const top = 12;
  const base = H - 5;
  const maxCount = Math.max(1, ...list.map((x) => x.e.count ?? 1));
  const sigma = Math.max(10, w / 45);
  const peaks = list.map(({ e, t }) => {
    const x = Math.min(w, Math.max(0, ((t - from) / range) * w));
    const h = 0.62 + 0.38 * (Math.log(1 + (e.count ?? 1)) / Math.log(1 + Math.max(maxCount, 2)));
    return { e, t, x, h };
  });
  const valueAt = (x: number) => {
    let v = 0;
    for (const p of peaks) v += p.h * Math.exp(-((x - p.x) ** 2) / (2 * sigma * sigma));
    return Math.min(1, v);
  };
  const yAt = (x: number) => base - valueAt(x) * (base - top);
  const pts: string[] = [];
  for (let x = 0; x <= w; x += 2) pts.push(`${x},${yAt(x).toFixed(1)}`);
  pts.push(`${w},${yAt(w).toFixed(1)}`);
  const line = `M${pts.join("L")}`;
  const area = `${line}L${w},${H}L0,${H}Z`;
  const hourMs = 3600000;
  const firstHour = Math.ceil(from / hourMs) * hourMs;
  const hours: number[] = [];
  for (let t = firstHour; t < to; t += hourMs) hours.push(((t - from) / range) * w);

  /* ----- replay ----- */
  const [p, setP] = useState(() => (replay > 0 && !reduced ? 0 : 1));
  useEffect(() => {
    if (replay <= 0 || reduced) {
      setP(1);
      return;
    }
    let raf = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const k = Math.min(1, (now - start) / replay);
      setP(k);
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [replay, reduced]);
  const head = p * w;
  const shown = (x: number) => p >= 1 || x <= head + 0.5;

  /* ----- hover / focus link between chart and cards ----- */
  const [lit, setLit] = useState<string | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const onChartMove = (ev: ReactPointerEvent<HTMLDivElement>) => {
    const r = ev.currentTarget.getBoundingClientRect();
    const x = Math.min(w, Math.max(0, ev.clientX - r.left));
    let best: (typeof peaks)[number] | undefined;
    for (const pk of peaks) if (Math.abs(pk.x - x) < 22 && (!best || Math.abs(pk.x - x) < Math.abs(best.x - x))) best = pk;
    setCursor(best ? best.x : x);
    setLit(best ? best.e.id : null);
  };
  const litPeak = peaks.find((pk) => pk.e.id === lit);

  /* ----- card actions ----- */
  const [states, setStates] = useControllable<Record<string, CardState>>(cardStates, defaultCardStates, onCardStatesChange);
  const [announce, setAnnounce] = useState("");
  const btnRefs = useRef(new Map<string, HTMLButtonElement>());
  const pendingFocus = useRef<string | null>(null);
  useEffect(() => {
    const k = pendingFocus.current;
    if (!k) return;
    pendingFocus.current = null;
    btnRefs.current.get(k)?.focus();
  });
  const setState = (id: string, s: CardState) => setStates((m) => ({ ...m, [id]: s }));
  const stateOf = (e: RecapEvent): CardState => states[e.id] ?? "idle";
  const mainLabel = (e: RecapEvent) => e.action ?? (e.kind === "failed" ? "Retry" : "Approve");
  const pastLabel = (e: RecapEvent) =>
    e.doneLabel ?? (e.kind === "failed" ? "Fixed" : e.action ? `${e.action.replace(/e$/, "")}ed` : "Done");

  const workingLabel = (e: RecapEvent) => (mainLabel(e) === "Retry" ? "Retrying" : "Working");
  const runMain = async (e: RecapEvent) => {
    const res = onAction?.(e, "primary");
    if (res && typeof (res as Promise<unknown>).then === "function") {
      setState(e.id, "working");
      setAnnounce(`${workingLabel(e) === "Retrying" ? "Retrying" : "Working on"}: ${e.title}`);
      try {
        await res;
      } catch {
        setState(e.id, "idle");
        setAnnounce(`Couldn't ${mainLabel(e).toLowerCase()}: ${e.title}`);
        pendingFocus.current = `${e.id}:main`;
        return;
      }
    }
    setState(e.id, "acted");
    setAnnounce(`${pastLabel(e)}: ${e.title}`);
    if (undoable) pendingFocus.current = `${e.id}:undo`;
  };
  const undo = (e: RecapEvent) => {
    onUndo?.(e);
    if (e.kind === "done") {
      setState(e.id, "undone");
      pendingFocus.current = `${e.id}:redo`;
    } else {
      setState(e.id, "idle");
      pendingFocus.current = `${e.id}:main`;
    }
    setAnnounce(`Undone: ${e.title}`);
  };
  const redo = (e: RecapEvent) => {
    onRedo?.(e);
    setState(e.id, "idle");
    setAnnounce(`Redone: ${e.title}`);
    pendingFocus.current = `${e.id}:undo`;
  };
  const btnRef = (k: string) => (el: HTMLButtonElement | null) => {
    if (el) btnRefs.current.set(k, el);
    else btnRefs.current.delete(k);
  };

  const byKind = (k: RecapKind) => peaks.filter((pk) => pk.e.kind === k);
  /* what is still open in a lane: acted needs / fixed failures leave it, so does a done card that was undone */
  const open = (pk: (typeof peaks)[number]) => {
    const st = stateOf(pk.e);
    return pk.e.kind === "done" ? st !== "undone" : st !== "acted";
  };
  const count = (k: RecapKind) => byKind(k).filter((pk) => shown(pk.x) && open(pk)).length;
  const actedCount = peaks.filter((pk) => pk.e.kind !== "done" && shown(pk.x) && stateOf(pk.e) === "acted").length;
  const totals = { done: count("done") + actedCount, needs: count("needs"), failed: count("failed") };
  const dotKind = (e: RecapEvent) => (e.kind !== "done" && stateOf(e) === "acted" ? "done" : e.kind);

  return (
    <section
      ref={ref}
      className={cn("aui-root aui-rcp", className)}
      aria-labelledby={`${uid}-title`}
      style={{ ["--_rows" as string]: limit, ...style }}
      {...rest}
    >
      <p className="aui-sr-only" aria-live="polite">
        {announce}
      </p>
      <div className="aui-rcp__panel">
        <header className="aui-rcp__head">
          <div>
            <h2 id={`${uid}-title`} className="aui-rcp__title">
              {title}
            </h2>
            <p className="aui-rcp__since">
              <span>
                Since <time dateTime={iso(from)} title={fullFmt.format(from)}>{timeFmt.format(from)}</time>
              </span>
              <span className="aui-rcp__pill aui-tnum">{span(to - from)}</span>
            </p>
          </div>
          <ul className="aui-rcp__counts" aria-label="Summary">
            <li>
              <IconCheckCircle size={14} />
              <b className="aui-tnum">{totals.done}</b> done
            </li>
            <li>
              <IconUser size={14} />
              <b className="aui-tnum">{totals.needs}</b> {totals.needs === 1 ? "needs" : "need"} you
            </li>
            <li>
              <IconAlert size={14} />
              <b className="aui-tnum">{totals.failed}</b> failed
            </li>
          </ul>
        </header>

        <div
          ref={chartRef}
          className="aui-rcp__chart"
          aria-hidden="true"
          onPointerMove={onChartMove}
          onPointerLeave={() => {
            setCursor(null);
            setLit(null);
          }}
        >
          <svg width={w} height={H} viewBox={`0 0 ${w} ${H}`}>
            <defs>
              <linearGradient id={`${uid}-fade`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="currentColor" stopOpacity="0.07" />
                <stop offset="1" stopColor="currentColor" stopOpacity="0" />
              </linearGradient>
              <clipPath id={`${uid}-clip`}>
                <rect x={0} y={-4} width={Math.max(0, head)} height={H + 8} />
              </clipPath>
            </defs>
            <g className="aui-rcp__grid">
              {hours.map((x) => (
                <line key={x} x1={x} x2={x} y1={0} y2={H} />
              ))}
              {[0.25, 0.5, 0.75].map((f) => (
                <line key={f} x1={0} x2={w} y1={H * f} y2={H * f} />
              ))}
            </g>
            <g clipPath={`url(#${uid}-clip)`}>
              <path d={area} fill={`url(#${uid}-fade)`} className="aui-rcp__area" />
              <path d={line} className="aui-rcp__line" />
            </g>
          </svg>
          <span className="aui-rcp__frame" />
          {cursor !== null && <span className="aui-rcp__cursor" style={{ left: cursor }} />}
          {peaks.map((pk) =>
            shown(pk.x) ? (
              <span
                key={pk.e.id}
                className="aui-rcp__dot"
                data-kind={dotKind(pk.e)}
                data-lit={lit === pk.e.id ? "" : undefined}
                style={{ left: pk.x, top: yAt(pk.x) }}
              />
            ) : null,
          )}
          {litPeak && (
            <span
              className="aui-rcp__tip"
              style={{ left: Math.min(w - 100, Math.max(100, litPeak.x)) }}
            >
              {timeFmt.format(litPeak.t)} · {litPeak.e.title}
            </span>
          )}
        </div>
        <div className="aui-rcp__ends" aria-hidden="true">
          <span>{timeFmt.format(from)}</span>
          <span>{timeFmt.format(to)}</span>
        </div>
      </div>

      <div className="aui-rcp__board">
        {LANES.map(({ kind, label, empty, Icon }) => {
          const all = byKind(kind);
          const cards = all.slice(0, limit);
          return (
            <div key={kind} className="aui-rcp__lane" data-kind={kind}>
              <h3 className="aui-rcp__lane-head">
                <span>
                  <Icon size={14} />
                  {label}
                </span>
                <span className="aui-rcp__lane-n aui-tnum" aria-label={`${count(kind)} ${count(kind) === 1 ? "item" : "items"}`}>
                  {count(kind)}
                </span>
              </h3>
              <ul className="aui-rcp__cards">
                {all.length === 0 && <li className="aui-rcp__empty">{empty}</li>}
                {cards.map(({ e, t, x }) => {
                  const st = stateOf(e);
                  const acted = st === "acted" || (kind === "done" && st === "idle");
                  return (
                    <li
                      key={e.id}
                      className="aui-rcp__card"
                      data-shown={shown(x) ? "" : undefined}
                      data-lit={lit === e.id ? "" : undefined}
                      data-state={st}
                      onPointerEnter={() => setLit(e.id)}
                      onPointerLeave={() => setLit((l) => (l === e.id ? null : l))}
                      onFocus={() => setLit(e.id)}
                      onBlur={() => setLit((l) => (l === e.id ? null : l))}
                    >
                      <span className="aui-rcp__card-top">
                        <span className="aui-rcp__mark" data-acted={kind !== "done" && st === "acted" ? "" : undefined} aria-hidden="true">
                          {kind !== "done" && st === "acted" ? <IconCheck size={12} strokeWidth={2.2} /> : (e.logo ?? e.title.slice(0, 1))}
                        </span>
                        <span className="aui-rcp__card-title aui-truncate">{e.title}</span>
                      </span>
                      <span className="aui-rcp__card-meta">
                        <span className="aui-rcp__detail aui-truncate" title={e.detail}>
                          {e.detail}
                        </span>
                        {e.count !== undefined && <span className="aui-rcp__tag aui-tnum">{numFmt.format(e.count)}</span>}
                        <time className="aui-rcp__time aui-tnum" dateTime={iso(t)} title={fullFmt.format(t)}>
                          {timeFmt.format(t)}
                        </time>
                      </span>
                      <span className="aui-rcp__card-foot">
                        <span className="aui-rcp__status">
                          {kind === "done" ? (
                            <span className="aui-rcp__state" data-tone={st === "undone" ? "off" : "ok"} key={st}>
                              {st === "undone" ? "Undone" : "Done"}
                            </span>
                          ) : st === "acted" ? (
                            <span className="aui-rcp__state" data-tone="ok" key="acted">
                              {pastLabel(e)}
                            </span>
                          ) : st === "working" ? (
                            <span className="aui-rcp__working" key="working">
                              {workingLabel(e)}…
                            </span>
                          ) : null}
                        </span>
                        {!undoable && kind === "done" ? (
                          <button type="button" className="aui-rcp__btn" aria-label={`View: ${e.title}`} onClick={() => onAction?.(e, "review")}>
                            View
                          </button>
                        ) : !undoable && acted ? null : kind === "done" ? (
                          st === "undone" ? (
                            <button ref={btnRef(`${e.id}:redo`)} type="button" className="aui-rcp__btn" aria-label={`Redo: ${e.title}`} onClick={() => redo(e)}>
                              Redo
                            </button>
                          ) : (
                            <button ref={btnRef(`${e.id}:undo`)} type="button" className="aui-rcp__btn" aria-label={`Undo: ${e.title}`} onClick={() => undo(e)}>
                              Undo
                            </button>
                          )
                        ) : acted ? (
                          <button ref={btnRef(`${e.id}:undo`)} type="button" className="aui-rcp__btn" aria-label={`Undo: ${e.title}`} onClick={() => undo(e)}>
                            Undo
                          </button>
                        ) : (
                          <>
                            {kind === "needs" && (
                              <button
                                type="button"
                                className="aui-rcp__btn"
                                aria-label={`Review: ${e.title}`}
                                disabled={st === "working"}
                                onClick={() => onAction?.(e, "review")}
                              >
                                Review
                              </button>
                            )}
                            <button
                              ref={btnRef(`${e.id}:main`)}
                              type="button"
                              className="aui-rcp__btn aui-rcp__btn--main"
                              aria-label={`${mainLabel(e)}: ${e.title}`}
                              disabled={st === "working"}
                              onClick={() => runMain(e)}
                            >
                              {st === "working" && <span className="aui-ring-spinner" aria-hidden="true" />}
                              <span className="aui-rcp__btn-label">{mainLabel(e)}</span>
                            </button>
                          </>
                        )}
                      </span>
                    </li>
                  );
                })}
              </ul>
              {all.length > limit && <p className="aui-rcp__more">+{all.length - limit} more</p>}
            </div>
          );
        })}
      </div>
    </section>
  );
});
AgentRecap.displayName = "AgentRecap";
