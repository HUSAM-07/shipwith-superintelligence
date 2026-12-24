"use client";
// agentsUI Memory Panel. Ours: `memories` is required (no sample data), and the "Use memory" switch
// and the pause buttons are drawn only when something handles them.
import {
  forwardRef,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type HTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { cn, useControllable, useIsoLayoutEffect, useReducedMotion } from "../../lib/utils";
import "./memory-panel.css";

export type Memory = {
  id: string;
  text: string;
  category: string;
  /** Shown as given, e.g. "From chat" */
  source?: string;
  /** Shown as given, e.g. "Oct 12" */
  date?: string;
  paused?: boolean;
};

/** Every piece of copy in the panel. Pass a partial object to `labels` to translate or reword. */
export type MemoryPanelLabels = {
  switchLabel: string;
  offNote: ReactNode;
  /** Label of the chip that shows every category */
  all: string;
  categories: string;
  search: string;
  closeSearch: string;
  empty: string;
  noMatch: (query: string) => string;
  add: string;
  placeholder: string;
  newCategory: string;
  cancel: string;
  save: string;
  paused: string;
  edit: string;
  pause: string;
  resume: string;
  forget: string;
  editField: string;
  undo: string;
  editHint: string;
  addHint: string;
  forgot: string;
  /** The noun after the count in the last row */
  noun: (count: number) => string;
  pausedCount: string;
  /** Last row while memory is off */
  off: string;
  /** Last row while a memory is hovered or focused: "<category> · <one of these>" */
  hotUsed: string;
  hotPaused: string;
  hotOff: string;
};

export const DEFAULT_MEMORY_LABELS: MemoryPanelLabels = {
  switchLabel: "Use memory",
  offNote: "The assistant won't use or save memories in new chats. Nothing here is deleted.",
  all: "All",
  categories: "Category",
  search: "Search memories",
  closeSearch: "Close search",
  empty: "No memories here",
  noMatch: (query) => `No memory mentions “${query}”`,
  add: "New memory",
  placeholder: "Something the assistant should remember…",
  newCategory: "Category of the new memory",
  cancel: "Cancel",
  save: "Save",
  paused: "Paused",
  edit: "Edit",
  pause: "Pause",
  resume: "Resume",
  forget: "Forget",
  editField: "Edit memory",
  undo: "Undo",
  editHint: "Enter to save · Esc to cancel",
  addHint: "Pick a category · Enter to save",
  forgot: "Forgot",
  noun: (count) => (count === 1 ? "memory" : "memories"),
  pausedCount: "paused",
  off: "Memory is off",
  hotUsed: "used in answers",
  hotPaused: "paused, not used in answers",
  hotOff: "memory is off",
};

/** The value of `filter` that shows every category. */
export const MEMORY_FILTER_ALL = "All";

export interface MemoryPanelProps extends Omit<HTMLAttributes<HTMLDivElement>, "onChange" | "onPause" | "title"> {
  memories: Memory[];
  /** Called with the full list after any change. With it the panel shows exactly the memories you pass */
  onChange?: (memories: Memory[]) => void;
  onAdd?: (memory: Memory) => void;
  onEdit?: (id: string, text: string) => void;
  onPause?: (id: string, paused: boolean) => void;
  /** A memory was forgotten – it can still come back with Undo */
  onForget?: (id: string) => void;
  /** A forgotten memory was brought back with Undo, at its old place */
  onRestore?: (memory: Memory) => void;
  /** The Use memory switch, controlled */
  enabled?: boolean;
  defaultEnabled?: boolean;
  onEnabledChange?: (enabled: boolean) => void;
  /** The selected category chip, controlled – `"All"` shows everything */
  filter?: string;
  defaultFilter?: string;
  onFilterChange?: (filter: string) => void;
  /** The search field, controlled */
  searchOpen?: boolean;
  defaultSearchOpen?: boolean;
  onSearchOpenChange?: (open: boolean) => void;
  query?: string;
  defaultQuery?: string;
  onQueryChange?: (query: string) => void;
  /** Order of the groups and the choices for new memories */
  categories?: string[];
  title?: string;
  /** Height of the list in px before it scrolls */
  maxHeight?: number;
  /** How long Undo stays in the last row after forgetting, in ms */
  undoFor?: number;
  /** Source given to memories added in the panel */
  addedSource?: string;
  /** A button in the last row of the card – Undo takes its place for a moment after forgetting */
  action?: { label: string; onClick: () => void };
  /** Any of the panel's copy – see DEFAULT_MEMORY_LABELS */
  labels?: Partial<MemoryPanelLabels>;
}

/** Time a forgotten row takes to fold away before it leaves the list. */
const FOLD_MS = 320;

const GLYPHS = {
  info: "M8 1.5a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13Zm0 5.4a.6.6 0 0 0-.6.6v3.6a.6.6 0 0 0 1.2 0V7.5a.6.6 0 0 0-.6-.6Zm0-2.3a.8.8 0 1 0 0 1.6.8.8 0 0 0 0-1.6Z",
  search: "M7.2 11.9a4.7 4.7 0 1 0 0-9.4 4.7 4.7 0 0 0 0 9.4ZM10.6 10.6l2.9 2.9",
  x: "m4.5 4.5 7 7m0-7-7 7",
  edit: "M9.8 3.7l2.5 2.5M3 13l.6-3 6.9-6.9a1.4 1.4 0 0 1 2 0l.4.4a1.4 1.4 0 0 1 0 2L6 12.4 3 13Z",
  pause:
    "M4.5 3.5a1 1 0 0 1 1-1h1a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-1a1 1 0 0 1-1-1v-9Zm4 0a1 1 0 0 1 1-1h1a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-1a1 1 0 0 1-1-1v-9Z",
  play: "M4.5 3.4v9.2a.9.9 0 0 0 1.37.77l7.4-4.6a.9.9 0 0 0 0-1.54l-7.4-4.6A.9.9 0 0 0 4.5 3.4Z",
  trash:
    "M2.5 4.5h11M6.5 4.5V3.2a.7.7 0 0 1 .7-.7h1.6a.7.7 0 0 1 .7.7v1.3M4 4.5l.6 8a1.1 1.1 0 0 0 1.1 1h4.6a1.1 1.1 0 0 0 1.1-1l.6-8M6.8 7.2v3.6M9.2 7.2v3.6",
  plus: "M8 3.5v9M3.5 8h9",
  undo: "M5.5 3.5 3 6l2.5 2.5M3.2 6h6.3a3.5 3.5 0 0 1 0 7H7",
} as const;
const SOLID: ReadonlyArray<keyof typeof GLYPHS> = ["info", "pause", "play"];

function Glyph({ name }: { name: keyof typeof GLYPHS }) {
  return (
    <svg className="aui-mem__glyph" viewBox="0 0 16 16" data-solid={SOLID.includes(name) ? "true" : undefined} aria-hidden="true">
      <path d={GLYPHS[name]} fillRule="evenodd" />
    </svg>
  );
}

/** A count that steps to its new value instead of jumping. */
function Count({ value, from }: { value: number; from?: number }) {
  const reduced = useReducedMotion();
  const [shown, setShown] = useState(from ?? value);
  const current = useRef(shown);
  useEffect(() => {
    const start = current.current;
    if (start === value) return;
    const set = (v: number) => {
      if (v === current.current) return;
      current.current = v;
      setShown(v);
    };
    if (reduced) return set(value);
    const t0 = performance.now();
    let raf = requestAnimationFrame(function tick(now) {
      const p = Math.min(1, (now - t0) / 200);
      set(Math.round(start + (value - start) * (1 - (1 - p) ** 3)));
      if (p < 1) raf = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(raf);
  }, [value, reduced]);
  return <>{shown}</>;
}

/** Crossfades the status text: the old line fades out on top of the new one fading in. */
function Swap({ id, children }: { id: string; children: ReactNode }) {
  const last = useRef({ id, node: children });
  const [shownId, setShownId] = useState(id);
  const [old, setOld] = useState<{ id: string; node: ReactNode } | null>(null);
  if (shownId !== id) {
    setShownId(id);
    setOld(last.current);
  }
  useEffect(() => {
    last.current = { id, node: children };
  });
  useEffect(() => {
    if (!old) return;
    const t = setTimeout(() => setOld(null), 220);
    return () => clearTimeout(t);
  }, [old]);
  return (
    <span className="aui-mem__swap">
      {old && old.id !== id && (
        <span className="aui-mem__swap-item" data-out="" aria-hidden="true" key={old.id}>
          {old.node}
        </span>
      )}
      <span className="aui-mem__swap-item" key={id}>
        {children}
      </span>
    </span>
  );
}

const today = () => new Date().toLocaleDateString("en-US", { month: "short", day: "numeric" });

const fit = (el: HTMLTextAreaElement | null) => {
  if (!el) return;
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight}px`;
};

export const MemoryPanel = forwardRef<HTMLDivElement, MemoryPanelProps>(function MemoryPanel(
  {
    memories,
    onChange,
    onAdd,
    onEdit,
    onPause,
    onForget,
    onRestore,
    enabled,
    defaultEnabled = true,
    onEnabledChange,
    filter: filterProp,
    defaultFilter = MEMORY_FILTER_ALL,
    onFilterChange,
    searchOpen,
    defaultSearchOpen = false,
    onSearchOpenChange,
    query: queryProp,
    defaultQuery = "",
    onQueryChange,
    categories,
    title = "Memory",
    maxHeight = 360,
    undoFor = 5000,
    addedSource = "You added",
    action,
    labels,
    className,
    style,
    ...rest
  },
  ref,
) {
  const uid = useId();
  const t = { ...DEFAULT_MEMORY_LABELS, ...labels };
  const reduced = useReducedMotion();

  const [inner, setInner] = useState(memories);
  const list = onChange ? memories : inner;
  const commit = (next: Memory[]) => {
    if (!onChange) setInner(next);
    onChange?.(next);
  };
  // timers commit against the latest list, not the one they closed over
  const latest = useRef({ list, commit, onForget });
  latest.current = { list, commit, onForget };

  const [isOn, setOn] = useControllable(enabled, defaultEnabled, onEnabledChange);
  const [filter, setFilterValue] = useControllable(filterProp, defaultFilter, onFilterChange);
  const [searching, setSearching] = useControllable(searchOpen, defaultSearchOpen, onSearchOpenChange);
  const [query, setQuery] = useControllable(queryProp, defaultQuery, onQueryChange);

  const cats = useMemo(() => {
    const seen = [...(categories ?? [])];
    for (const m of list) if (!seen.includes(m.category)) seen.push(m.category);
    return seen;
  }, [categories, list]);

  const [editing, setEditing] = useState<{ id: string; draft: string } | null>(null);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [pickedCat, setPickedCat] = useState<string | null>(null);
  const [leaving, setLeaving] = useState<string[]>([]);
  const [forgotten, setForgotten] = useState<{ memory: Memory; index: number } | null>(null);
  const [reveal, setReveal] = useState<{ id: string; fresh: boolean } | null>(null);
  const [fade, setFade] = useState(false);
  const [hot, setHot] = useState<string | null>(null);

  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const foldTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const seen = useRef<{ total: number; paused: number } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const chipsRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const searchOpenRef = useRef<HTMLButtonElement>(null);
  const editRef = useRef<HTMLTextAreaElement>(null);
  const newRef = useRef<HTMLTextAreaElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const undoRef = useRef<HTMLButtonElement>(null);

  // Where focus goes once the state change that a handler started has rendered.
  const afterRender = useRef<(() => void) | null>(null);
  useEffect(() => {
    const run = afterRender.current;
    afterRender.current = null;
    run?.();
  });

  useEffect(() => {
    const timers = foldTimers.current;
    return () => {
      if (undoTimer.current) clearTimeout(undoTimer.current);
      timers.forEach((timer) => clearTimeout(timer));
      timers.clear();
    };
  }, []);

  const rowOf = (id: string) =>
    Array.from(listRef.current?.querySelectorAll<HTMLElement>("[data-memory]") ?? []).find((el) => el.dataset.memory === id);

  // A row that came back (or was just added) is scrolled into view inside the list only.
  useEffect(() => {
    if (!reveal) return;
    const box = listRef.current;
    const row = rowOf(reveal.id);
    if (box && row) {
      const frame = box.getBoundingClientRect();
      const top = row.getBoundingClientRect().top;
      const bottom = top + row.offsetHeight;
      const by = top < frame.top ? top - frame.top - 4 : bottom > frame.bottom ? bottom - frame.bottom + 4 : 0;
      if (by) box.scrollTo({ top: box.scrollTop + by, behavior: reduced ? "auto" : "smooth" });
    }
    const timer = setTimeout(() => setReveal(null), 450);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reveal]);

  const gone = new Set(leaving);
  const ghost = forgotten && !list.some((m) => m.id === forgotten.memory.id) ? forgotten : null;
  if (ghost) gone.add(ghost.memory.id);
  // the forgotten row stays in place, folded, so Undo can unfold it where it was
  const drawn = ghost ? [...list.slice(0, ghost.index), ghost.memory, ...list.slice(ghost.index)] : list;
  const kept = list.filter((m) => !gone.has(m.id));
  const total = kept.length;
  const pausedTotal = kept.filter((m) => m.paused).length;
  const countOf = (cat: string) => kept.filter((m) => m.category === cat).length;
  const q = query.trim().toLowerCase();
  const shows = (m: Memory) =>
    !gone.has(m.id) &&
    (filter === MEMORY_FILTER_ALL || m.category === filter) &&
    (!q || m.text.toLowerCase().includes(q));
  const anyShown = drawn.some(shows);

  const chipOptions = [MEMORY_FILTER_ALL, ...cats];
  const newCat = pickedCat && cats.includes(pickedCat) ? pickedCat : filter !== MEMORY_FILTER_ALL && cats.includes(filter) ? filter : cats[0];
  const chipKey = chipOptions.map((c) => `${c}${countOf(c)}`).join("|");

  // the chips fade at the edge only while more of them hide past it
  useEffect(() => {
    const el = chipsRef.current;
    if (!el) return;
    const check = () => setFade(el.scrollLeft + el.clientWidth < el.scrollWidth - 1);
    check();
    el.addEventListener("scroll", check, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(check);
    observer?.observe(el);
    return () => {
      el.removeEventListener("scroll", check);
      observer?.disconnect();
    };
  }, [chipKey]);

  useIsoLayoutEffect(() => fit(editRef.current), [editing?.id, editing?.draft]);
  useIsoLayoutEffect(() => fit(newRef.current), [draft, adding]);

  /* ---------- actions ---------- */
  const setFilter = (next: string) => {
    setPickedCat(null);
    setFilterValue(next);
  };

  const pause = (m: Memory) => {
    commit(list.map((x) => (x.id === m.id ? { ...x, paused: !m.paused } : x)));
    onPause?.(m.id, !m.paused);
  };

  const forget = (m: Memory) => {
    const index = list.findIndex((x) => x.id === m.id);
    if (index < 0 || leaving.includes(m.id)) return;
    if (editing?.id === m.id) setEditing(null);
    const hadFocus = !!rowOf(m.id)?.contains(document.activeElement);
    setLeaving((ids) => [...ids, m.id]);
    foldTimers.current.set(
      m.id,
      setTimeout(() => {
        foldTimers.current.delete(m.id);
        setLeaving((ids) => ids.filter((x) => x !== m.id));
        latest.current.commit(latest.current.list.filter((x) => x.id !== m.id));
        latest.current.onForget?.(m.id);
        // Undo shows up once the row is gone, and stays for undoFor from then on
        undoTimer.current = setTimeout(() => setForgotten(null), undoFor);
        // the folded row is inert, so focus fell back to the page – hand it to Undo instead
        const active = document.activeElement;
        if (hadFocus && (!active || active === document.body)) afterRender.current = () => undoRef.current?.focus();
      }, FOLD_MS),
    );
    setForgotten({ memory: m, index });
    if (undoTimer.current) clearTimeout(undoTimer.current);
  };

  const undo = () => {
    if (!forgotten) return;
    if (undoTimer.current) clearTimeout(undoTimer.current);
    const { memory, index } = forgotten;
    const folding = foldTimers.current.get(memory.id);
    if (folding) {
      // still folding away – nothing was removed yet, so just stop it
      clearTimeout(folding);
      foldTimers.current.delete(memory.id);
    } else {
      const base = list.filter((x) => x.id !== memory.id);
      commit([...base.slice(0, index), memory, ...base.slice(index)]);
      onRestore?.(memory);
    }
    setLeaving((ids) => ids.filter((x) => x !== memory.id));
    setForgotten(null);
    setReveal({ id: memory.id, fresh: false });
    if (undoRef.current === document.activeElement)
      afterRender.current = () => rowOf(memory.id)?.querySelector<HTMLElement>('[data-act="forget"]')?.focus();
  };

  const startEdit = (m: Memory) => {
    setEditing({ id: m.id, draft: m.text });
    afterRender.current = () => {
      const el = editRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    };
  };
  const endEdit = (save: boolean) => {
    if (!editing) return;
    const { id, draft: value } = editing;
    const text = value.trim();
    if (save && text && text !== list.find((x) => x.id === id)?.text) {
      commit(list.map((x) => (x.id === id ? { ...x, text } : x)));
      onEdit?.(id, text);
    }
    setEditing(null);
    afterRender.current = () => rowOf(id)?.querySelector<HTMLElement>('[data-act="edit"]')?.focus();
  };

  const openAdd = () => {
    setDraft("");
    setAdding(true);
    // the editor is still folded shut at this point – focusing must not scroll its clip
    afterRender.current = () => newRef.current?.focus({ preventScroll: true });
  };
  const closeAdd = () => {
    setAdding(false);
    afterRender.current = () => addRef.current?.focus();
  };
  const saveAdd = () => {
    const text = draft.trim();
    if (!text) return;
    const memory: Memory = {
      id: `m-${Date.now().toString(36)}`,
      text,
      category: newCat ?? "General",
      source: addedSource,
      date: today(),
    };
    commit([...list, memory]);
    onAdd?.(memory);
    setDraft("");
    setReveal({ id: memory.id, fresh: true });
    closeAdd();
  };

  const openSearch = () => {
    setSearching(true);
    afterRender.current = () => searchRef.current?.focus();
  };
  const closeSearch = () => {
    setQuery("");
    setSearching(false);
    afterRender.current = () => searchOpenRef.current?.focus();
  };

  const editKeys = (e: KeyboardEvent<HTMLTextAreaElement>, save: () => void, cancel: () => void) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      save();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      cancel();
    }
  };

  const radioKeys = (e: KeyboardEvent<HTMLElement>, options: string[], value: string | undefined, set: (v: string) => void) => {
    const i = Math.max(0, options.indexOf(value ?? ""));
    let n = -1;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") n = (i + 1) % options.length;
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") n = (i - 1 + options.length) % options.length;
    else if (e.key === "Home") n = 0;
    else if (e.key === "End") n = options.length - 1;
    if (n < 0) return;
    e.preventDefault();
    set(options[n]);
    // focusing also brings the chip into view when the row scrolls sideways
    e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')[n]?.focus();
  };

  /* ---------- status line ---------- */
  // the memory under the pointer or holding focus – the last row says how it is used
  const hotMemory = hot ? kept.find((m) => m.id === hot && shows(m)) : undefined;
  // the forgotten memory is named once its row has folded away; until then the counts roll down
  const undoable = forgotten && !leaving.includes(forgotten.memory.id) ? forgotten : null;
  let status: { id: string; node: ReactNode };
  if (undoable)
    status = {
      id: `forgot-${undoable.memory.id}`,
      node: (
        <span className="aui-mem__forgot">
          <span className="aui-mem__flat">{t.forgot} “</span>
          <b className="aui-mem__quote">{undoable.memory.text}</b>
          <span className="aui-mem__flat">”</span>
        </span>
      ),
    };
  else if (editing) status = { id: "edit", node: t.editHint };
  else if (adding) status = { id: "add", node: t.addHint };
  else if (hotMemory) {
    const hint = !isOn ? t.hotOff : hotMemory.paused ? t.hotPaused : t.hotUsed;
    status = {
      id: `hot-${hotMemory.category}-${hint}`,
      node: (
        <>
          <b>{hotMemory.category}</b> · {hint}
        </>
      ),
    };
  } else if (!isOn) status = { id: "off", node: t.off };
  else
    status = {
      id: "count",
      node: (
        <>
          <b className="aui-tnum">
            <Count value={total} from={seen.current?.total} />
          </b>{" "}
          {t.noun(total)}
          {pausedTotal > 0 && (
            <>
              {" · "}
              <Count value={pausedTotal} from={seen.current?.paused} /> {t.pausedCount}
            </>
          )}
        </>
      ),
    };

  // What the count line last showed, so it rolls on from there when it comes back.
  const countShown = status.id === "count";
  useEffect(() => {
    if (countShown) seen.current = { total, paused: pausedTotal };
  });

  const row = (m: Memory) => {
    const on = shows(m);
    const isEditing = editing?.id === m.id;
    const quoted = `“${m.text}”`;
    return (
      <li
        key={m.id}
        className={cn("aui-mem__fold aui-mem__fold--row", reveal?.fresh && reveal.id === m.id && "aui-mem__fold--new")}
        data-open={on ? "" : undefined}
        data-leaving={gone.has(m.id) ? "" : undefined}
        inert={!on}
      >
        <div className="aui-mem__clip">
          <div
            className="aui-mem__item"
            data-memory={m.id}
            data-paused={m.paused ? "" : undefined}
            data-editing={isEditing ? "" : undefined}
            data-hot={hot === m.id ? "" : undefined}
            onPointerEnter={() => setHot(m.id)}
            onPointerLeave={() => setHot((id) => (id === m.id ? null : id))}
            onFocus={() => setHot(m.id)}
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget)) setHot((id) => (id === m.id ? null : id));
            }}
          >
            {isEditing ? (
              <textarea
                ref={editRef}
                className="aui-mem__edit"
                aria-label={t.editField}
                rows={1}
                value={editing.draft}
                onChange={(e) => setEditing({ id: m.id, draft: e.target.value })}
                onKeyDown={(e) =>
                  editKeys(
                    e,
                    () => endEdit(true),
                    () => endEdit(false),
                  )
                }
              />
            ) : (
              <p className="aui-mem__text">{m.text}</p>
            )}
            <div className="aui-mem__meta">
              {(m.source || m.date) && (
                <span className="aui-mem__source">
                  {m.source && (
                    <span className="aui-mem__source-name" title={m.source}>
                      {m.source}
                    </span>
                  )}
                  {m.source && m.date && <span className="aui-mem__dot">{" · "}</span>}
                  {m.date && <span className="aui-mem__date">{m.date}</span>}
                </span>
              )}
              <span className="aui-mem__tag" data-on={m.paused ? "" : undefined} aria-hidden={!m.paused}>
                {t.paused}
              </span>
              {isEditing ? (
                <span className="aui-mem__acts aui-mem__acts--edit">
                  <button type="button" className="aui-mem__text-btn" onClick={() => endEdit(false)}>
                    {t.cancel}
                  </button>
                  <button
                    type="button"
                    className="aui-mem__text-btn aui-mem__text-btn--main"
                    disabled={!editing.draft.trim()}
                    onClick={() => endEdit(true)}
                  >
                    {t.save}
                  </button>
                </span>
              ) : (
                <span className="aui-mem__acts">
                  <button
                    type="button"
                    className="aui-mem__icon"
                    data-act="edit"
                    title={t.edit}
                    aria-label={`${t.edit} ${quoted}`}
                    onClick={() => startEdit(m)}
                  >
                    <Glyph name="edit" />
                  </button>
                  {onPause && <button
                    type="button"
                    className="aui-mem__icon"
                    data-act="pause"
                    title={m.paused ? t.resume : t.pause}
                    aria-label={`${m.paused ? t.resume : t.pause} ${quoted}`}
                    onClick={() => pause(m)}
                  >
                    <span className="aui-mem__icon-swap" key={m.paused ? "play" : "pause"}>
                      <Glyph name={m.paused ? "play" : "pause"} />
                    </span>
                  </button>}
                  <button
                    type="button"
                    className="aui-mem__icon aui-mem__icon--forget"
                    data-act="forget"
                    title={t.forget}
                    aria-label={`${t.forget} ${quoted}`}
                    onClick={() => forget(m)}
                  >
                    <Glyph name="trash" />
                  </button>
                </span>
              )}
            </div>
          </div>
        </div>
      </li>
    );
  };

  return (
    <div
      role="group"
      aria-labelledby={`${uid}-title`}
      {...rest}
      ref={ref}
      className={cn("aui-root aui-mem", className)}
      data-off={isOn ? undefined : ""}
      style={{ "--_max": `${maxHeight}px`, ...style } as CSSProperties}
    >
      <div className="aui-mem__card">
        <div className="aui-mem__head">
          <span className="aui-mem__title" id={`${uid}-title`} title={title}>
            {title}
          </span>
          <span className="aui-mem__count aui-tnum" aria-hidden="true">
            <Count value={total} />
          </span>
          {onEnabledChange && <button
            type="button"
            role="switch"
            aria-checked={isOn}
            aria-controls={`${uid}-note`}
            className="aui-mem__switch"
            onClick={() => setOn(!isOn)}
          >
            <span className="aui-mem__switch-label">{t.switchLabel}</span>
            <span className="aui-mem__track" aria-hidden="true">
              <span className="aui-mem__knob" />
            </span>
          </button>}
        </div>

        <div className="aui-mem__fold" data-open={isOn ? undefined : ""} id={`${uid}-note`} inert={isOn}>
          <div className="aui-mem__clip">
            <p className="aui-mem__note">
              <Glyph name="info" />
              <span>{t.offNote}</span>
            </p>
          </div>
        </div>

        <div className="aui-mem__filters" data-searching={searching ? "" : undefined}>
          <div
            ref={chipsRef}
            className="aui-mem__chips"
            role="radiogroup"
            aria-label={t.categories}
            data-fade={fade ? "" : undefined}
            inert={searching}
            onKeyDown={(e) => radioKeys(e, chipOptions, filter, setFilter)}
          >
            {chipOptions.map((c) => (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={filter === c}
                tabIndex={filter === c ? 0 : -1}
                className="aui-mem__chip"
                onClick={() => setFilter(c)}
              >
                {c === MEMORY_FILTER_ALL ? t.all : c}
                <span className="aui-mem__chip-count aui-tnum">
                  <Count value={c === MEMORY_FILTER_ALL ? total : countOf(c)} />
                </span>
              </button>
            ))}
          </div>
          <div className="aui-mem__search" inert={!searching}>
            <Glyph name="search" />
            <input
              ref={searchRef}
              type="text"
              className="aui-mem__input"
              aria-label={t.search}
              placeholder={t.search}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Escape") return;
                e.preventDefault();
                e.stopPropagation();
                closeSearch();
              }}
            />
            <button type="button" className="aui-mem__icon" aria-label={t.closeSearch} onClick={closeSearch}>
              <Glyph name="x" />
            </button>
          </div>
          <button
            ref={searchOpenRef}
            type="button"
            className="aui-mem__icon aui-mem__search-open"
            aria-label={t.search}
            aria-expanded={searching}
            inert={searching}
            onClick={openSearch}
          >
            <Glyph name="search" />
          </button>
        </div>

        <div className="aui-mem__list aui-scroll" ref={listRef}>
          {cats.map((cat) => {
            const rows = drawn.filter((m) => m.category === cat);
            if (!rows.length) return null;
            const open = rows.some(shows);
            return (
              <section key={cat} className="aui-mem__fold" data-open={open ? "" : undefined} aria-label={cat} inert={!open}>
                <div className="aui-mem__clip">
                  <h3 className="aui-mem__group">{cat}</h3>
                  <ul className="aui-mem__items">{rows.map(row)}</ul>
                </div>
              </section>
            );
          })}
          <div className="aui-mem__fold" data-open={anyShown ? undefined : ""} inert={anyShown}>
            <div className="aui-mem__clip">
              <p className="aui-mem__empty">{q ? t.noMatch(query.trim()) : t.empty}</p>
            </div>
          </div>
        </div>

        <div className="aui-mem__bottom">
          <div className="aui-mem__fold" data-open={adding ? undefined : ""} inert={adding}>
            <div className="aui-mem__clip">
              <button
                ref={addRef}
                type="button"
                className="aui-mem__add"
                aria-expanded={adding}
                aria-controls={`${uid}-new`}
                onClick={openAdd}
              >
                <Glyph name="plus" />
                {t.add}
              </button>
            </div>
          </div>
          <div className="aui-mem__fold" data-open={adding ? "" : undefined} id={`${uid}-new`} inert={!adding}>
            <div className="aui-mem__clip">
              {/* Esc anywhere in the editor closes it; the fields inside handle their own keys first */}
              <div
                className="aui-mem__new"
                onKeyDown={(e) => {
                  if (e.key !== "Escape") return;
                  e.preventDefault();
                  closeAdd();
                }}
              >
                <textarea
                  ref={newRef}
                  className="aui-mem__edit aui-mem__edit--new"
                  aria-label={t.add}
                  placeholder={t.placeholder}
                  rows={1}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => editKeys(e, saveAdd, closeAdd)}
                />
                <div className="aui-mem__new-row">
                  {cats.length > 0 && (
                    <div
                      className="aui-mem__cats"
                      role="radiogroup"
                      aria-label={t.newCategory}
                      onKeyDown={(e) => radioKeys(e, cats, newCat, setPickedCat)}
                    >
                      {cats.map((c) => (
                        <button
                          key={c}
                          type="button"
                          role="radio"
                          aria-checked={newCat === c}
                          tabIndex={newCat === c ? 0 : -1}
                          className="aui-mem__cat"
                          title={c}
                          onClick={() => setPickedCat(c)}
                        >
                          <span className="aui-mem__cat-label">{c}</span>
                        </button>
                      ))}
                    </div>
                  )}
                  <span className="aui-mem__acts aui-mem__acts--edit">
                    <button type="button" className="aui-mem__text-btn" onClick={closeAdd}>
                      {t.cancel}
                    </button>
                    <button
                      type="button"
                      className="aui-mem__text-btn aui-mem__text-btn--main"
                      onClick={saveAdd}
                      disabled={!draft.trim()}
                    >
                      {t.save}
                    </button>
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="aui-mem__foot">
        <span className="aui-mem__caption" aria-live="polite">
          <Swap id={status.id}>{status.node}</Swap>
        </span>
        {undoable ? (
          <button ref={undoRef} type="button" className="aui-mem__action aui-mem__action--undo" onClick={undo} key="undo">
            <Glyph name="undo" />
            {t.undo}
          </button>
        ) : (
          action && (
            <button type="button" className="aui-mem__action" onClick={action.onClick} key="action">
              {action.label}
            </button>
          )
        )}
      </div>
    </div>
  );
});
MemoryPanel.displayName = "MemoryPanel";
