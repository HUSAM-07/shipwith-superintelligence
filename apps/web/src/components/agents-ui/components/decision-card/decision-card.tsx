"use client";
// agentsUI Decision Card, as it ships apart from its colours and the demo styles left out of its css.
import {
  forwardRef,
  useEffect,
  useId,
  useRef,
  useState,
  type HTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { cn, useControllable } from "../../lib/utils";
import { IconArrowUp, IconChevronLeft, IconChevronRight } from "../../lib/icons";
import "./decision-card.css";

export type DecisionOption = {
  id: string;
  title: ReactNode;
  summary?: ReactNode;
  recommended?: boolean;
  /** For a pick: the picture in the tile */
  preview?: ReactNode;
  /** What this option would hold up or block */
  blocks?: ReactNode;
};
export type Decision = {
  id: string;
  question: ReactNode;
  task?: ReactNode;
  kind?: "decision" | "pick" | "approval";
  options?: DecisionOption[];
  facts?: { label: ReactNode; value: ReactNode }[];
};
export type DecisionAnswer = { option: string } | { text: string } | "approve" | "decline";

export type DecisionCardLabels = {
  needsYou: string;
  later: string;
  show: string;
  recommended: string;
  approve: string;
  decline: string;
  own: string;
  send: string;
  previous: string;
  next: string;
  waiting: (n: number) => string;
  of: (i: number, n: number) => string;
  /** Announced after an answer */
  answered: (what: string) => string;
  /** Announced when nothing else waits */
  done: string;
};

export interface DecisionCardProps extends Omit<HTMLAttributes<HTMLDivElement>, "onChange"> {
  /** The open decisions, oldest first – drop an answered one from the array in onDecide */
  decisions?: Decision[];
  onDecide?: (id: string, answer: DecisionAnswer) => void;
  /** Later or Esc folded the card to one line */
  onLater?: (id: string) => void;
  /** Controlled fold state */
  folded?: boolean;
  /** Start folded to "n decisions waiting · Show" */
  defaultFolded?: boolean;
  onFoldedChange?: (folded: boolean) => void;
  /** Controlled id of the decision on top (the pager) */
  active?: string;
  /** Id of the decision to show first */
  defaultActive?: string;
  onActiveChange?: (id: string) => void;
  /** Change it to bring the card up – it unfolds, pulses once and focuses the selected row */
  reveal?: number;
  labels?: Partial<DecisionCardLabels>;
}

export const DEFAULT_DECISION_CARD_LABELS: DecisionCardLabels = {
  needsYou: "Needs you",
  later: "Later",
  show: "Show",
  recommended: "Recommended",
  approve: "Approve",
  decline: "Decline",
  own: "Something else…",
  send: "Send",
  previous: "Previous decision",
  next: "Next decision",
  waiting: (n) => `${n} ${n === 1 ? "decision" : "decisions"} waiting`,
  of: (i, n) => `${i} of ${n}`,
  answered: (what) => `Answered: ${what}`,
  done: "Nothing else waits",
};

type Choice = { key: string; label: ReactNode; words: string; answer: DecisionAnswer; option?: DecisionOption };

const plain = (n: ReactNode, fallback: string) => (typeof n === "string" || typeof n === "number" ? String(n) : fallback);

function choicesOf(d: Decision, L: DecisionCardLabels): Choice[] {
  if (d.kind === "approval") {
    return [
      { key: "approve", label: L.approve, words: L.approve, answer: "approve" },
      { key: "decline", label: L.decline, words: L.decline, answer: "decline" },
    ];
  }
  return (d.options ?? []).map((o) => ({ key: o.id, label: o.title, words: plain(o.title, o.id), answer: { option: o.id }, option: o }));
}
const startIndex = (d: Decision) => Math.max(0, d.kind === "approval" ? 0 : (d.options ?? []).findIndex((o) => o.recommended));

export const DecisionCard = forwardRef<HTMLDivElement, DecisionCardProps>(function DecisionCard(
  {
    decisions = [],
    onDecide,
    onLater,
    folded: foldedProp,
    defaultFolded = false,
    onFoldedChange,
    active,
    defaultActive,
    onActiveChange,
    reveal,
    labels,
    className,
    ...rest
  },
  ref,
) {
  const L = { ...DEFAULT_DECISION_CARD_LABELS, ...labels };
  const uid = useId();
  const [answered, setAnswered] = useState<string[]>([]);
  const open = decisions.filter((d) => !answered.includes(d.id));
  const [activeId, setActiveId] = useControllable<string | undefined>(active, defaultActive, onActiveChange as ((id: string | undefined) => void) | undefined);
  const found = open.findIndex((d) => d.id === activeId);
  const i = found < 0 ? 0 : found;
  const current = open[i];
  const [folded, setFolded] = useControllable(foldedProp, defaultFolded, onFoldedChange);
  const [selState, setSelState] = useState(() => ({ id: current?.id, n: current ? startIndex(current) : 0 }));
  const sel = selState.id === current?.id ? selState.n : current ? startIndex(current) : 0;
  const setSel = (n: number) => setSelState({ id: current?.id, n });
  const [text, setText] = useState("");
  const [announce, setAnnounce] = useState("");
  const [pulse, setPulse] = useState(0);
  const optRefs = useRef<(HTMLElement | null)[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const showRef = useRef<HTMLButtonElement>(null);
  const pendingFocus = useRef<"row" | "show" | null>(null);
  const lastShown = useRef<Decision | undefined>(current);
  if (current) lastShown.current = current;
  const shown = current ?? lastShown.current;

  // forget answered ids once the parent dropped them
  useEffect(() => {
    setAnswered((a) => (a.some((id) => !decisions.some((d) => d.id === id)) ? a.filter((id) => decisions.some((d) => d.id === id)) : a));
  }, [decisions]);

  // a new decision on top: clear the field
  const shownId = current?.id;
  useEffect(() => {
    setText("");
  }, [shownId]);

  // move focus where it belongs after a change – never back to the page
  useEffect(() => {
    const p = pendingFocus.current;
    if (!p) return;
    pendingFocus.current = null;
    const raf = requestAnimationFrame(() => {
      if (p === "show") showRef.current?.focus();
      else (optRefs.current.find((el) => el?.getAttribute("aria-selected") === "true") ?? inputRef.current)?.focus();
    });
    return () => cancelAnimationFrame(raf);
  });

  // reveal: unfold, pulse once, focus the selected row
  const firstReveal = useRef(true);
  useEffect(() => {
    if (firstReveal.current) {
      firstReveal.current = false;
      return;
    }
    if (reveal === undefined) return;
    setFolded(false);
    setPulse((p) => p + 1);
    pendingFocus.current = "row";
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reveal]);

  const gone = !current;
  const root = (children?: ReactNode) => (
    <div ref={ref} className={cn("aui-root aui-dcc", className)} data-gone={gone ? "" : undefined} {...rest}>
      <span className="aui-sr-only" role="status" aria-live="polite">
        {announce}
      </span>
      {children}
    </div>
  );
  if (!shown) return root();

  const choices = choicesOf(shown, L);

  const answer = (a: DecisionAnswer, words: string) => {
    if (!current) return;
    const left = open.length - 1;
    setAnswered((x) => [...x, current.id]);
    setAnnounce(`${L.answered(words)}. ${left ? L.waiting(left) : L.done}`);
    if (left) pendingFocus.current = "row";
    setActiveId((open[i + 1] ?? open[i - 1])?.id);
    onDecide?.(current.id, a);
  };
  const pickChoice = (c: Choice) => answer(c.answer, c.words);
  const sendText = () => {
    const t = text.trim();
    if (t) answer({ text: t }, t);
  };
  const later = () => {
    if (!current) return;
    setFolded(true);
    setAnnounce(`${L.later} – ${L.waiting(open.length)}`);
    pendingFocus.current = "show";
    onLater?.(current.id);
  };
  const show = () => {
    setFolded(false);
    if (current) setSelState({ id: current.id, n: startIndex(current) });
    pendingFocus.current = "row";
  };
  const page = (d: number) => {
    if (open.length < 2) return;
    setActiveId(open[(i + d + open.length) % open.length].id);
  };

  const focusOpt = (n: number) => {
    setSel(n);
    optRefs.current[n]?.focus();
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!current) return;
    const inField = e.target === inputRef.current;
    if (e.key === "Escape") {
      e.preventDefault();
      later();
      return;
    }
    if (!inField && /^[1-9]$/.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const n = Number(e.key) - 1;
      if (n < choices.length) {
        e.preventDefault();
        pickChoice(choices[n]);
      } else if (n === choices.length) {
        e.preventDefault();
        inputRef.current?.focus();
      }
    }
  };

  const onListKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const tiles = shown.kind === "pick";
    const next = e.key === "ArrowDown" || (tiles && e.key === "ArrowRight");
    const prev = e.key === "ArrowUp" || (tiles && e.key === "ArrowLeft");
    if (next) {
      e.preventDefault();
      if (sel >= choices.length - 1) inputRef.current?.focus();
      else focusOpt(sel + 1);
    } else if (prev) {
      e.preventDefault();
      focusOpt(Math.max(0, sel - 1));
    } else if (e.key === "Home") {
      e.preventDefault();
      focusOpt(0);
    } else if (e.key === "End") {
      e.preventDefault();
      focusOpt(choices.length - 1);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      pickChoice(choices[sel]);
    }
  };

  const qId = `${uid}-q`;
  const kind = shown.kind ?? "decision";
  const ownKey = choices.length + 1;
  const filled = !!text.trim();

  const optionProps = (n: number, c: Choice) => ({
    ref: (el: HTMLElement | null) => {
      optRefs.current[n] = el;
    },
    role: "option" as const,
    "aria-selected": sel === n,
    "aria-keyshortcuts": String(n + 1),
    tabIndex: sel === n ? 0 : -1,
    onClick: () => pickChoice(c),
    onFocus: () => setSel(n),
  });

  return root(
    <div className="aui-dcc__wrap" inert={gone}>
      <div className="aui-dcc__inner">
        {folded ? (
          <div className="aui-dcc__folded" key="folded">
            <span className="aui-dcc__badge">{L.needsYou}</span>
            <span className="aui-dcc__folded-text aui-truncate">{L.waiting(open.length)}</span>
            <button type="button" ref={showRef} className="aui-dcc__link" onClick={show}>
              {L.show}
            </button>
          </div>
        ) : (
          <div
            className="aui-dcc__box"
            role="group"
            aria-labelledby={qId}
            onKeyDown={onKey}
            key={`box-${pulse}`}
            data-pulse={pulse ? "" : undefined}
          >
            <div className="aui-dcc__head">
              <span className="aui-dcc__badge">{L.needsYou}</span>
              <span className="aui-dcc__task aui-truncate">{shown.task}</span>
              <span className="aui-dcc__tools">
                {open.length > 1 && (
                  <span className="aui-dcc__pager">
                    <button type="button" className="aui-dcc__page" aria-label={L.previous} onClick={() => page(-1)}>
                      <IconChevronLeft size={12} strokeWidth={2} />
                    </button>
                    <span className="aui-dcc__count aui-tnum">{L.of(i + 1, open.length)}</span>
                    <button type="button" className="aui-dcc__page" aria-label={L.next} onClick={() => page(1)}>
                      <IconChevronRight size={12} strokeWidth={2} />
                    </button>
                  </span>
                )}
                <button type="button" className="aui-dcc__link" aria-keyshortcuts="Escape" onClick={later}>
                  {L.later}
                </button>
              </span>
            </div>
            <div className="aui-dcc__body" key={shown.id}>
              <p className="aui-dcc__q" id={qId}>
                {shown.question}
              </p>
              {kind === "approval" && !!shown.facts?.length && (
                <dl className="aui-dcc__facts">
                  {shown.facts.map((f, n) => (
                    <div className="aui-dcc__fact" key={n}>
                      <dt>{f.label}</dt>
                      <dd>{f.value}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {kind === "pick" ? (
                <div
                  className="aui-dcc__tiles"
                  role="listbox"
                  aria-labelledby={qId}
                  aria-orientation="horizontal"
                  onKeyDown={onListKey}
                  style={{ gridTemplateColumns: `repeat(${Math.max(3, choices.length)}, minmax(0, 1fr))` }}
                >
                  {choices.map((c, n) => (
                    <button type="button" className="aui-dcc__tile" key={c.key} {...optionProps(n, c)}>
                      <span className="aui-dcc__frame" aria-hidden="true">
                        {c.option?.preview}
                      </span>
                      {c.option?.recommended && <span className="aui-dcc__tag aui-dcc__tag--tile">{L.recommended}</span>}
                      <span className="aui-dcc__row">
                        <span className="aui-dcc__key aui-tnum">{n + 1}</span>
                        <span className="aui-dcc__text">
                          <span className="aui-dcc__title">{c.label}</span>
                          {c.option?.summary && <span className="aui-dcc__summary aui-truncate">{c.option.summary}</span>}
                        </span>
                        {c.option?.recommended && <span className="aui-dcc__tag aui-dcc__tag--row">{L.recommended}</span>}
                      </span>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="aui-dcc__rows" role="listbox" aria-labelledby={qId} onKeyDown={onListKey}>
                  {choices.map((c, n) => (
                    <button
                      type="button"
                      className="aui-dcc__option"
                      key={c.key}
                      {...optionProps(n, c)}
                    >
                      <span className="aui-dcc__key aui-dcc__key--lg aui-tnum">{n + 1}</span>
                      <span className="aui-dcc__text">
                        <span className="aui-dcc__title">{c.label}</span>
                        {c.option?.summary && <span className="aui-dcc__summary aui-truncate">{c.option.summary}</span>}
                      </span>
                      {c.option?.blocks && <span className="aui-dcc__blocks">{c.option.blocks}</span>}
                      {c.option?.recommended && <span className="aui-dcc__tag aui-dcc__tag--row">{L.recommended}</span>}
                    </button>
                  ))}
                </div>
              )}
              <div className="aui-dcc__own" data-filled={filled ? "" : undefined} onClick={() => inputRef.current?.focus()}>
                <span className="aui-dcc__key aui-dcc__key--lg aui-tnum" aria-hidden="true">
                  {ownKey}
                </span>
                <input
                  ref={inputRef}
                  className="aui-dcc__input"
                  placeholder={L.own}
                  aria-label={`${L.own.replace(/[….]+$/, "")}: ${plain(shown.question, "")}`}
                  aria-keyshortcuts={String(ownKey)}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      sendText();
                    } else if (e.key === "ArrowUp" && !text) {
                      e.preventDefault();
                      focusOpt(choices.length - 1);
                    }
                  }}
                />
                <button type="button" className="aui-dcc__send" aria-label={L.send} disabled={!filled} onClick={sendText}>
                  <IconArrowUp size={11} strokeWidth={2.2} />
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>,
  );
});
DecisionCard.displayName = "DecisionCard";
