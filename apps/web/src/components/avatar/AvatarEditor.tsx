// The character editor: the big avatar in the middle, its sixteen expressions on a wheel
// around it, the nine shapes on an arc below (scroll, drag, click or arrow keys), and colours.
import { motion, useReducedMotion } from "motion/react";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { AVATAR_COLORS, AVATAR_FACES, AVATAR_SHAPES, type AvatarShape } from "@shipwith/core";
import { cn } from "@/lib/utils";
import { avatarFill, CharacterAvatar, Face, FACE_NAMES, SHAPES, tint } from "./CharacterAvatar";
import { liquidSpring } from "../../lib/motion";

export interface AvatarValue {
  shape: AvatarShape;
  face: number;
  color: string;
}

const STAGE = 296;
const RING = 116;

export function AvatarEditor({ value, onChange }: { value: AvatarValue; onChange: (v: AvatarValue) => void }) {
  const reduce = useReducedMotion();
  const fill = avatarFill(value.color);
  const set = (patch: Partial<AvatarValue>) => onChange({ ...value, ...patch });

  const faceKeys = (e: KeyboardEvent) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    set({ face: (value.face + step + AVATAR_FACES) % AVATAR_FACES });
  };

  return (
    <div className="space-y-3">
      <div className="relative mx-auto" style={{ width: STAGE, height: STAGE - 8 }}>
        {/* The expression wheel: a radiogroup you can arrow through. */}
        <div role="radiogroup" aria-label="Expression" tabIndex={0} onKeyDown={faceKeys} className="absolute inset-0 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring">
          {Array.from({ length: AVATAR_FACES }, (_, i) => {
            const a = (i / AVATAR_FACES) * Math.PI * 2 - Math.PI / 2;
            const x = STAGE / 2 + RING * Math.cos(a) - 17;
            const y = (STAGE - 8) / 2 + RING * Math.sin(a) - 17;
            const on = i === value.face;
            return (
              <motion.button
                key={i}
                type="button"
                role="radio"
                aria-checked={on}
                aria-label={FACE_NAMES[i]}
                title={FACE_NAMES[i]}
                tabIndex={-1}
                onClick={() => set({ face: i })}
                initial={reduce ? false : { opacity: 0, scale: 0.4 }}
                animate={{ opacity: 1, scale: on ? 1.12 : 1 }}
                whileHover={{ scale: 1.18 }}
                transition={{ ...liquidSpring, delay: reduce ? 0 : i * 0.015 }}
                className={cn("absolute flex h-[34px] w-[34px] items-center justify-center rounded-full", on && "ring-2 ring-foreground ring-offset-2 ring-offset-background")}
                style={{ left: x, top: y, background: tint(fill, 35) }}
              >
                <svg viewBox="30 30 40 40" width={26} height={26} aria-hidden>
                  <Face face={i} cx={50} cy={50} k={1.15} />
                </svg>
              </motion.button>
            );
          })}
        </div>
        <motion.div
          key={`${value.shape}-${value.face}`}
          className="pointer-events-none absolute"
          style={{ left: STAGE / 2 - 66, top: (STAGE - 8) / 2 - 66 }}
          initial={reduce ? false : { scale: 0.9, rotate: -4 }}
          animate={{ scale: 1, rotate: 0 }}
          transition={liquidSpring}
        >
          <CharacterAvatar shape={value.shape} face={value.face} color={value.color} size={132} />
        </motion.div>
      </div>

      <ShapeArc value={value.shape} color={value.color} onChange={(shape) => set({ shape })} />

      <div role="radiogroup" aria-label="Colour" className="flex items-center justify-between gap-1 rounded-full bg-card px-2 py-1.5">
        {AVATAR_COLORS.map((c) => (
          <Swatch key={c} on={value.color === c} label={c} onClick={() => set({ color: c })} style={{ background: `var(--avatar-${c})` }} />
        ))}
        <CustomSwatch value={value.color} onChange={(color) => set({ color })} />
      </div>
    </div>
  );
}

function Swatch({ on, label, onClick, style }: { on: boolean; label: string; onClick: () => void; style: React.CSSProperties }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn("h-6 w-6 shrink-0 rounded-full transition-transform hover:scale-110", on && "ring-2 ring-foreground ring-offset-2 ring-offset-card")}
      style={style}
    />
  );
}

/** A colour token's value as #rrggbb (the native picker only takes hex). */
function tokenHex(name: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : "";
}

/** The rainbow swatch: a native colour picker for any colour. */
function CustomSwatch({ value, onChange }: { value: string; onChange: (hex: string) => void }) {
  const custom = value.startsWith("#");
  return (
    <label
      title="Custom colour"
      className={cn("relative h-6 w-6 shrink-0 cursor-pointer overflow-hidden rounded-full transition-transform hover:scale-110", custom && "ring-2 ring-foreground ring-offset-2 ring-offset-card")}
      style={{ background: custom ? value : "conic-gradient(var(--avatar-red), var(--avatar-orange), var(--avatar-lime), var(--avatar-green), var(--avatar-cyan), var(--avatar-blue), var(--avatar-violet), var(--avatar-pink), var(--avatar-red))" }}
    >
      <input type="color" aria-label="Custom colour" className="absolute inset-0 cursor-pointer opacity-0" value={custom ? value : tokenHex("--avatar-violet")} onChange={(e) => onChange(e.target.value.toLowerCase())} />
    </label>
  );
}

const ITEM = 64;

/**
 * The shapes on an arc: a horizontal scroller that snaps a shape to the centre, which is the
 * choice. Items rise and grow toward the middle. Scroll, drag, click or use the arrow keys.
 */
function ShapeArc({ value, color, onChange }: { value: AvatarShape; color: string; onChange: (s: AvatarShape) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState(0);
  const [width, setWidth] = useState(0);
  const settle = useRef<ReturnType<typeof setTimeout>>(undefined);
  const drag = useRef<{ x: number; left: number } | null>(null);
  /** Set while the app (not the person) is scrolling the arc: that scroll never changes the shape. */
  const auto = useRef(false);
  const index = AVATAR_SHAPES.indexOf(value);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  // Once the padding that centres the ends is known (and whenever it changes), centre the choice.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !width) return;
    auto.current = true;
    el.scrollLeft = index * ITEM;
    setScroll(el.scrollLeft);
  }, [width]); // eslint-disable-line react-hooks/exhaustive-deps
  // An outside change (keyboard, click) scrolls the arc to it.
  useEffect(() => {
    const el = ref.current;
    if (el && Math.round(el.scrollLeft / ITEM) !== index) {
      auto.current = true;
      el.scrollTo({ left: index * ITEM, behavior: "smooth" });
    }
  }, [index]);

  const onScroll = () => {
    const el = ref.current!;
    setScroll(el.scrollLeft);
    clearTimeout(settle.current);
    settle.current = setTimeout(() => {
      if (auto.current) return void (auto.current = false);
      const i = Math.max(0, Math.min(AVATAR_SHAPES.length - 1, Math.round(el.scrollLeft / ITEM)));
      if (AVATAR_SHAPES[i] !== value) onChange(AVATAR_SHAPES[i]);
    }, 110);
  };
  const keys = (e: KeyboardEvent) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    onChange(AVATAR_SHAPES[(index + step + AVATAR_SHAPES.length) % AVATAR_SHAPES.length]);
  };
  const pad = Math.max(0, width / 2 - ITEM / 2);
  return (
    <div className="relative">
      <div
        ref={ref}
        role="radiogroup"
        aria-label="Shape"
        tabIndex={0}
        onKeyDown={keys}
        onScroll={onScroll}
        onWheel={() => (auto.current = false)}
        onTouchStart={() => (auto.current = false)}
        onPointerDown={(e) => {
          auto.current = false;
          if (e.pointerType !== "mouse") return;
          drag.current = { x: e.clientX, left: ref.current!.scrollLeft };
          ref.current!.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => drag.current && (ref.current!.scrollLeft = drag.current.left - (e.clientX - drag.current.x))}
        onPointerUp={() => (drag.current = null)}
        className="no-scrollbar flex h-[96px] cursor-grab snap-x snap-mandatory items-end overflow-x-auto pb-1 outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
        style={{ paddingLeft: pad, paddingRight: pad }}
      >
        {AVATAR_SHAPES.map((s, i) => {
          // Distance from the centre in items: drives the arc (lift) and the scale.
          const d = (i * ITEM - scroll) / ITEM;
          const lift = Math.min(1, (d * d) / 9) * 26;
          const scale = Math.max(0.62, 1 - Math.abs(d) * 0.11);
          const on = s === value;
          return (
            <button
              key={s}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={SHAPES[s].label}
              title={SHAPES[s].label}
              tabIndex={-1}
              onClick={() => onChange(s)}
              className="flex h-[64px] w-[64px] shrink-0 snap-center items-center justify-center"
              style={{ transform: `translateY(${-lift}px) scale(${scale})` }}
            >
              <span className={cn("flex h-[54px] w-[54px] items-center justify-center rounded-2xl transition-colors", on && "bg-background ring-1 ring-strong")}>
                <CharacterAvatar shape={s} face={-1} color={color} size={42} />
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
