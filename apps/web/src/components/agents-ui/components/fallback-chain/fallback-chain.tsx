"use client";
// agentsUI Fallback Chain. Ours: `attempts` is required (no sample data), and a cost or a time limit
// that isn't known is left out instead of shown as $0 or guessed.
import { forwardRef, useEffect, useId, useState, type HTMLAttributes, type ReactNode } from "react";
import { cn, useReducedMotion } from "../../lib/utils";
import "./fallback-chain.css";

export type FallbackStatus = "waiting" | "trying" | "failed" | "answered" | "skipped";

export type FallbackAttempt = {
  id: string;
  model: string;
  provider?: string;
  /** Provider region or deployment, shown in the hover card */
  region?: string;
  /** The model's mark, in its row */
  logo?: ReactNode;
  /** The provider's mark, in the hover card (falls back to `logo`) */
  providerLogo?: ReactNode;
  status: FallbackStatus;
  /** When this attempt started (ms, same clock as `now`) */
  startedAt?: number;
  /** How long it took once it settled (ms) */
  duration?: number;
  /** How long it gets before the next model is tried (ms) */
  timeout?: number;
  cost?: number;
  /** Shown while trying: cost grows with time */
  costPerSecond?: number;
  /** Why it failed, written out – "Rate limited · 429" */
  error?: string;
  /** What it returned, after "Answered · " – "412 tokens" */
  result?: string;
  /** Extra lines for its hover card */
  details?: Array<{ label: string; value: ReactNode }>;
};

export type ChainEnd = {
  name?: string;
  logo?: ReactNode;
  /** A preview: the prompt, or the answer */
  text?: ReactNode;
  details?: Array<{ label: string; value: ReactNode }>;
};

export interface FallbackChainProps extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
  /** The models in the order they're tried */
  attempts: FallbackAttempt[];
  title?: ReactNode;
  route?: string;
  request?: ChainEnd;
  response?: ChainEnd;
  /** A clock you control for the live timer – without it it follows real time */
  now?: number;
  /** Shows a Retry button once every model failed */
  onRetry?: () => void;
}

const SEGMENTS = 40;
const secs = (ms: number) => (ms < 1000 ? `${Math.round(ms)}ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.floor(ms / 60_000)}m ${Math.floor((ms % 60_000) / 1000)}s`);
const money = (n: number) => (n < 0.00005 ? "$0" : n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(3)}`);
const BADGE: Record<FallbackStatus, string> = { trying: "Trying", failed: "Failed", answered: "Answered", skipped: "Not needed", waiting: "Waiting" };

function RouteIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
      <circle cx="4" cy="12" r="1.6" fill="currentColor" stroke="none" />
      <path d="M4 10.2V9c0-1.4 1.1-2.5 2.5-2.5h3A2.5 2.5 0 0 0 9.5 1.5H4.5" />
      <path d="M6 0.2L4.3 1.5 6 2.8" />
    </svg>
  );
}
function ReplyIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M3 4.5A1.5 1.5 0 0 1 4.5 3h7A1.5 1.5 0 0 1 13 4.5v5a1.5 1.5 0 0 1-1.5 1.5H8l-3 2.5V11h-.5A1.5 1.5 0 0 1 3 9.5v-5Z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      <path d="M5.75 6.25h4.5M5.75 8.25h2.75" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}
function ClockIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <circle cx="6" cy="6" r="4.6" stroke="currentColor" strokeWidth="1.2" />
      <path d="M6 3.6V6l1.6 1" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  );
}

// branch geometry: model rows are 60px tall with 10px gaps, wires are 48px wide
const W = 48;
const curve = (y0: number, y1: number) => `M0 ${y0}C${W * 0.55} ${y0} ${W * 0.45} ${y1} ${W} ${y1}`;

export const FallbackChain = forwardRef<HTMLDivElement, FallbackChainProps>(function FallbackChain(
  { attempts, title = "Request", route, request, response, now: nowProp, onRetry, className, ...rest },
  ref,
) {
  const reduced = useReducedMotion();
  const anyTrying = attempts.some((a) => a.status === "trying");
  const [clock, setClock] = useState(0);
  useEffect(() => {
    if (nowProp !== undefined || !anyTrying) return;
    setClock(Date.now());
    const t = setInterval(() => setClock(Date.now()), 100);
    return () => clearInterval(t);
  }, [nowProp, anyTrying]);
  const now = nowProp ?? clock;
  const uid = useId();
  const [hover, setHover] = useState<string | null>(null);

  const elapsed = (a: FallbackAttempt) =>
    a.duration ?? (a.status === "trying" && a.startedAt !== undefined ? (now ? Math.max(0, now - a.startedAt) : 0) : undefined);
  const costOf = (a: FallbackAttempt) =>
    a.cost ?? (a.status === "trying" && a.costPerSecond ? ((elapsed(a) ?? 0) / 1000) * a.costPerSecond : undefined);

  const n = attempts.length;
  const tryingIdx = attempts.findIndex((a) => a.status === "trying");
  const answered = attempts.find((a) => a.status === "answered");
  const allFailed = n > 0 && attempts.every((a) => a.status === "failed");
  const started = attempts.filter((a) => a.status !== "waiting" && a.status !== "skipped");
  const totalMs = started.reduce((s, a) => s + (elapsed(a) ?? 0), 0);
  const costKnown = attempts.some((a) => costOf(a) !== undefined);
  const totalCost = attempts.reduce((s, a) => s + (costOf(a) ?? 0), 0);
  const nextIdx = tryingIdx >= 0 ? attempts.findIndex((a, i) => i > tryingIdx && a.status === "waiting") : -1;
  const phase = answered ? "answered" : allFailed ? "failed" : started.length ? "trying" : "waiting";

  const state =
    phase === "answered" ? (
      "Answered"
    ) : phase === "failed" ? (
      `All ${n} failed`
    ) : phase === "trying" ? (
      <>
        Attempt <b>{Math.max(1, tryingIdx + 1 || started.length)}</b> of {n}
      </>
    ) : (
      "Waiting"
    );

  const statusText = (a: FallbackAttempt, i: number) =>
    a.status === "trying"
      ? "Trying…"
      : a.status === "failed"
        ? a.error ?? "Failed"
        : a.status === "answered"
          ? a.result
            ? `Answered · ${a.result}`
            : "Answered"
          : a.status === "skipped"
            ? "Not needed"
            : i === nextIdx
              ? "Up next"
              : "Waiting";

  const H = n * 60 + Math.max(0, n - 1) * 10;
  const cy = H / 2;
  const my = (i: number) => i * 70 + 30;

  const pop = (id: string, content: ReactNode, place: "start" | "center" | "end", above = false) => (
    <span
      className="aui-fbkc__pop"
      role="tooltip"
      id={`${uid}-${id}`}
      data-place={place}
      data-above={above ? "" : undefined}
      data-show={hover === id ? "" : undefined}
    >
      {content}
    </span>
  );
  const rows = (list: Array<{ label: string; value: ReactNode }>) => (
    <span className="aui-fbkc__pop-rows">
      {list.map((r, i) => (
        <span className="aui-fbkc__pop-row" key={i}>
          <span className="aui-fbkc__pop-label">{r.label}</span>
          <span className="aui-fbkc__pop-value">{r.value}</span>
        </span>
      ))}
    </span>
  );
  const hov = (id: string) => ({
    tabIndex: 0,
    "aria-describedby": `${uid}-${id}`,
    onPointerEnter: () => setHover(id),
    onPointerLeave: () => setHover((h) => (h === id ? null : h)),
    onFocus: () => setHover(id),
    onBlur: () => setHover((h) => (h === id ? null : h)),
  });
  const head = (logo: ReactNode, name: ReactNode, sub: ReactNode, badge?: { text: string; tone: string }) => (
    <span className="aui-fbkc__pop-head">
      {logo && <span className="aui-fbkc__pop-logo">{logo}</span>}
      <span className="aui-fbkc__pop-who">
        <span className="aui-fbkc__pop-title">{name}</span>
        {sub && <span className="aui-fbkc__pop-sub">{sub}</span>}
      </span>
      {badge && (
        <span className="aui-fbkc__pop-badge" data-status={badge.tone}>
          {badge.text}
        </span>
      )}
    </span>
  );
  const light = (id: string, d: string) => (
    <>
      <defs>
        <linearGradient id={id} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2={W * 0.7} y2="0">
          <stop offset="0" stopColor="var(--aui-fbkc-try)" stopOpacity="0" />
          <stop offset="0.5" stopColor="var(--aui-fbkc-try)" stopOpacity="1" />
          <stop offset="1" stopColor="var(--aui-fbkc-try)" stopOpacity="0" />
          {!reduced && (
            <animateTransform
              attributeName="gradientTransform"
              type="translate"
              from={`${-W * 0.7} 0`}
              to={`${W} 0`}
              dur="1.4s"
              repeatCount="indefinite"
              calcMode="spline"
              keyTimes="0;1"
              keySplines="0.45 0 0.55 1"
            />
          )}
        </linearGradient>
      </defs>
      <path className="aui-fbkc__light" d={d} stroke={`url(#${id})`} />
    </>
  );
  const gid = uid.replace(/[^a-zA-Z0-9_-]/g, "");

  return (
    <div {...rest} ref={ref} className={cn("aui-root aui-fbkc", className)} data-live={phase === "trying" ? "" : undefined}>
      <header className="aui-fbkc__bar">
        <span className="aui-fbkc__title">{title}</span>
        <span className="aui-fbkc__summary" role="status" data-state={phase}>
          <span className="aui-fbkc__state" key={phase}>
            {state}
          </span>
          <span className="aui-fbkc__total aui-tnum" aria-label="Time so far">
            <ClockIcon />
            {secs(totalMs)}
          </span>
          {costKnown && (
            <span className="aui-fbkc__total aui-tnum" aria-label="Cost so far">
              {money(totalCost)}
            </span>
          )}
          {allFailed && onRetry && (
            <button type="button" className="aui-btn aui-btn--secondary aui-btn--xs" onClick={onRetry}>
              Retry
            </button>
          )}
        </span>
      </header>

      <div className="aui-fbkc__card">
        <div className="aui-fbkc__flow">
          <div className="aui-fbkc__node aui-fbkc__node--from" {...hov("req")}>
            <span className="aui-fbkc__node-icon">
              <RouteIcon />
            </span>
            <span className="aui-fbkc__node-text">
              <span className="aui-fbkc__node-title">Request</span>
              {route && <span className="aui-fbkc__node-sub">{route}</span>}
            </span>
            {pop(
              "req",
              <>
                {head(request?.logo, request?.name ?? "Request", route)}
                {request?.text && <span className="aui-fbkc__pop-quote">{request.text}</span>}
                {rows([...(request?.details ?? []), { label: "Tried so far", value: `${started.length} of ${n}` }])}
              </>,
              "start",
            )}
          </div>

          <svg className="aui-fbkc__wires" width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
            {attempts.map((a, i) => (
              <g key={a.id}>
                <path className="aui-fbkc__wire" data-status={a.status} d={curve(cy, my(i))} pathLength={1} />
                {a.status === "trying" && light(`${gid}-w${i}`, curve(cy, my(i)))}
              </g>
            ))}
          </svg>

          <ol className="aui-fbkc__models" aria-label="Models, in the order they're tried">
            {attempts.map((a, i) => {
              const t = elapsed(a);
              const c = costOf(a);
              const timeout = a.timeout;
              const fill = t === undefined || !timeout ? 0 : Math.min(SEGMENTS, Math.max(a.status === "trying" ? 1 : 0, Math.floor((t / timeout) * SEGMENTS)));
              const id = `m${i}`;
              return (
                <li key={a.id} className="aui-fbkc__model" data-status={a.status} data-next={i === nextIdx ? "" : undefined} {...hov(id)}>
                  <span className="aui-fbkc__logo" aria-hidden="true">
                    <span className="aui-fbkc__mark">{a.logo ?? a.model.slice(0, 2)}</span>
                    <span className="aui-fbkc__n">{i + 1}</span>
                  </span>
                  <span className="aui-fbkc__who">
                    <span className="aui-fbkc__top">
                      <span className="aui-fbkc__name">{a.model}</span>
                      {a.provider && <span className="aui-fbkc__provider">{a.provider}</span>}
                    </span>
                    <span className="aui-fbkc__status">{statusText(a, i)}</span>
                  </span>
                  <span className="aui-fbkc__meta aui-tnum">
                    {t !== undefined ? (
                      <>
                        <span className="aui-fbkc__time">{secs(t)}</span>
                        {c !== undefined && <span className="aui-fbkc__cost">{money(c)}</span>}
                      </>
                    ) : (
                      <span>–</span>
                    )}
                  </span>
                  {timeout !== undefined && (
                    <span className="aui-fbkc__blocks" aria-hidden="true">
                      {Array.from({ length: SEGMENTS }, (_, s) => (
                        <i key={s} data-on={s < fill ? "" : undefined} data-head={a.status === "trying" && s === fill - 1 ? "" : undefined} />
                      ))}
                    </span>
                  )}
                  {pop(
                    id,
                    <>
                      {head(a.providerLogo ?? a.logo, a.provider ?? a.model, a.region, { text: BADGE[a.status], tone: a.status })}
                      {rows([
                        { label: "Model", value: a.model },
                        ...(t !== undefined ? [{ label: "Time", value: timeout ? `${secs(t)} of ${secs(timeout)}` : secs(t) }] : []),
                        ...(c !== undefined ? [{ label: "Cost", value: money(c) }] : []),
                        ...(a.details ?? []),
                        ...(a.error && a.status === "failed" ? [{ label: "Why", value: <span className="aui-fbkc__pop-err">{a.error}</span> }] : []),
                      ])}
                    </>,
                    "center",
                    n > 2 && i >= Math.ceil(n / 2),
                  )}
                </li>
              );
            })}
          </ol>

          <svg className="aui-fbkc__wires" width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
            {attempts.map((a, i) => (
              <path key={a.id} className="aui-fbkc__wire aui-fbkc__wire--out" data-status={a.status === "answered" ? "answered" : "idle"} d={curve(my(i), cy)} pathLength={1} />
            ))}
          </svg>

          <div className="aui-fbkc__node aui-fbkc__node--to" data-state={phase} {...hov("res")}>
            <span className="aui-fbkc__node-icon">
              <ReplyIcon />
            </span>
            <span className="aui-fbkc__node-text">
              <span className="aui-fbkc__node-title">Response</span>
              <span className="aui-fbkc__node-sub" key={phase}>
                {answered ? answered.result ?? `From ${answered.model}` : allFailed ? "No answer" : "Waiting…"}
              </span>
            </span>
            {pop(
              "res",
              <>
                {head(
                  response?.logo,
                  response?.name ?? "Response",
                  answered ? `from ${answered.model}` : allFailed ? "Every model failed" : "Waiting for an answer",
                  answered ? { text: "Delivered", tone: "answered" } : allFailed ? { text: "Failed", tone: "failed" } : { text: "Pending", tone: "waiting" },
                )}
                {answered && response?.text && <span className="aui-fbkc__pop-quote">{response.text}</span>}
                {rows([
                  { label: "Total time", value: secs(totalMs) },
                  ...(costKnown ? [{ label: "Total cost", value: money(totalCost) }] : []),
                  { label: "Attempts", value: `${started.length} of ${n}` },
                  ...(answered ? response?.details ?? [] : []),
                ])}
              </>,
              "end",
            )}
          </div>
        </div>
      </div>
    </div>
  );
});
FallbackChain.displayName = "FallbackChain";
