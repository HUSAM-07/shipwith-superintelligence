"use client";
// agentsUI Change Summary. Ours: `changes` is required (no sample data).
import { forwardRef } from "react";
import type { CSSProperties, HTMLAttributes, ReactNode } from "react";
import { cn } from "../../lib/utils";
import "./change-summary.css";

export type ChangeTone = "good" | "bad" | "neutral";
export type ChangeDirection = "up" | "down" | "flat";

export type MetricChange = {
  /** The metric, e.g. "Churn" */
  label: string;
  /** What happened, in words, e.g. "Down to 2.1% from 2.6%" */
  change: string;
  /** good, bad or neutral – sets the color */
  tone?: ChangeTone;
  /** Which way the arrow points – defaults to up */
  direction?: ChangeDirection;
};

export interface ChangeSummaryProps extends Omit<HTMLAttributes<HTMLElement>, "title"> {
  /** One row per metric */
  changes: MetricChange[];
  /** Heading in the first row of the card */
  title?: ReactNode;
  /** Small text on the right of the heading */
  period?: string;
  /** Replaces the icon in front of the heading */
  icon?: ReactNode;
  /** Shown instead of the rows when `changes` is empty */
  empty?: ReactNode;
}

const SummaryIcon = () => (
  <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" aria-hidden="true">
    <path d="M2.5 4.5h5.5M10.5 4.5h1M2.5 8h9M5.5 11.5h8" />
  </svg>
);

function Trend({ direction }: { direction: ChangeDirection }) {
  return (
    <svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {direction === "flat" ? (
        <path d="M2.5 6h7M7 3.5L9.5 6 7 8.5" />
      ) : direction === "down" ? (
        <path d="M6 2.5v7M3.5 7L6 9.5 8.5 7" />
      ) : (
        <path d="M6 9.5v-7M3.5 5L6 2.5 8.5 5" />
      )}
    </svg>
  );
}

export const ChangeSummary = forwardRef<HTMLElement, ChangeSummaryProps>(function ChangeSummary(
  { changes, title = "What's changed", period, icon, empty = "No changes yet", className, ...rest },
  ref,
) {
  const label = typeof title === "string" ? title : undefined;
  return (
    <section ref={ref} className={cn("aui-root aui-cs", className)} aria-label={label} {...rest}>
      <header className="aui-cs__head">
        <span className="aui-cs__title">
          <span className="aui-cs__icon" aria-hidden="true">
            {icon ?? <SummaryIcon />}
          </span>
          <span className="aui-cs__title-text">{title}</span>
        </span>
        {period && <span className="aui-cs__period">{period}</span>}
      </header>
      {changes.length === 0 ? (
        <p className="aui-cs__empty">{empty}</p>
      ) : (
      <dl className="aui-cs__list">
        {changes.map((c, i) => (
          <div key={`${c.label}-${i}`} className="aui-cs__row" style={{ "--_i": i } as CSSProperties}>
            <dt className="aui-cs__label">{c.label}</dt>
            <dd className="aui-cs__change">
              <span className="aui-cs__trend" data-tone={c.tone ?? "neutral"}>
                <Trend direction={c.direction ?? "up"} />
              </span>
              <span className="aui-cs__text">{c.change}</span>
            </dd>
          </div>
        ))}
      </dl>
      )}
    </section>
  );
});
ChangeSummary.displayName = "ChangeSummary";
