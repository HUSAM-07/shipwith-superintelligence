// Agent characters: a flat shape in the bot's colour with a face. Nine shapes, sixteen faces,
// nine palette colours (--avatar-*) or a custom hex. Drawn on a 100×100 canvas; the darker
// copy behind each shape gives it a little depth without gradients.
import { motion, useReducedMotion } from "motion/react";
import { memo, useId, type CSSProperties, type ReactNode } from "react";
import { AVATAR_COLORS, AVATAR_FACES, AVATAR_SHAPES, avatarColor, parseAvatar, type AvatarShape, type BotAvatar } from "@shipwith/core";
import { liquidSpring } from "../../lib/motion";

/** The fill for a bot colour: a palette token, or the custom hex as is. */
export function avatarFill(color: string | null | undefined): string {
  const c = avatarColor(color);
  return (AVATAR_COLORS as readonly string[]).includes(c) ? `var(--avatar-${c})` : c;
}

const shade = (fill: string, by = 28) => `color-mix(in oklab, ${fill}, var(--avatar-ink) ${by}%)`;
const tint = (fill: string, by = 55) => `color-mix(in oklab, ${fill}, var(--white) ${by}%)`;

function polygon(points: [number, number][]): string {
  return `M${points.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join(" L")} Z`;
}

function starPoints(cx: number, cy: number, outer: number, inner: number): [number, number][] {
  return Array.from({ length: 10 }, (_, i) => {
    const r = i % 2 ? inner : outer;
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)] as [number, number];
  });
}

interface ShapeDef {
  label: string;
  /** The body. `round` strokes the outline in the same colour, rounding polygon corners. */
  body: (fill: string, round: number) => ReactNode;
  /** Where the eyes sit. */
  face: [number, number];
  /** Eye scale for small or narrow shapes. */
  eye?: number;
}

const path = (d: string) => (fill: string, round: number) => <path d={d} fill={fill} stroke={fill} strokeWidth={round} strokeLinejoin="round" />;

export const SHAPES: Record<AvatarShape, ShapeDef> = {
  star: { label: "Star", body: path(polygon(starPoints(50, 54, 40, 21))), face: [50, 56], eye: 0.85 },
  heart: { label: "Heart", body: path("M50 86 C24 70 10 54 12 36 C14 20 36 14 50 30 C64 14 86 20 88 36 C90 54 76 70 50 86 Z"), face: [50, 48] },
  cloud: {
    label: "Cloud",
    body: (fill) => (
      <g fill={fill}>
        <circle cx="34" cy="58" r="19" />
        <circle cx="54" cy="44" r="23" />
        <circle cx="72" cy="58" r="17" />
        <rect x="16" y="56" width="72" height="22" rx="11" />
      </g>
    ),
    face: [52, 58],
  },
  diamond: { label: "Diamond", body: path(polygon([[50, 10], [90, 50], [50, 90], [10, 50]])), face: [50, 50] },
  shield: { label: "Shield", body: path("M50 10 L84 21 C84 52 74 74 50 90 C26 74 16 52 16 21 Z"), face: [50, 44] },
  slender: { label: "Slender", body: (fill) => <rect x="28" y="8" width="44" height="84" rx="22" fill={fill} transform="rotate(-8 50 50)" />, face: [49, 42], eye: 0.9 },
  pocket: { label: "Pocket", body: path("M22 16 H78 Q88 16 88 26 V60 Q88 88 50 88 Q12 88 12 60 V26 Q12 16 22 16 Z"), face: [50, 48] },
  petal: { label: "Petal", body: path("M50 8 C72 30 86 48 86 62 C86 80 70 90 50 90 C30 90 14 80 14 62 C14 48 28 30 50 8 Z"), face: [50, 62] },
  flower: {
    label: "Flower",
    body: (fill) => (
      <g fill={fill}>
        {Array.from({ length: 6 }, (_, i) => {
          const a = (i * Math.PI) / 3 - Math.PI / 2;
          return <circle key={i} cx={50 + 25 * Math.cos(a)} cy={50 + 25 * Math.sin(a)} r="17" />;
        })}
        <circle cx="50" cy="50" r="28" />
      </g>
    ),
    face: [50, 50],
  },
};

type Eye = "oval" | "dot" | "happy" | "line" | "big" | "wide";
type Brow = "none" | "flat" | "angry" | "worried" | "raised";

/** The sixteen faces: left eye, right eye, brows, and where they look. */
const FACES: { l: Eye; r: Eye; brow: Brow; look?: number; name: string }[] = [
  { l: "oval", r: "oval", brow: "none", name: "Calm" },
  { l: "dot", r: "dot", brow: "none", name: "Curious" },
  { l: "happy", r: "happy", brow: "none", name: "Happy" },
  { l: "line", r: "line", brow: "none", name: "Sleepy" },
  { l: "big", r: "big", brow: "none", name: "Bright" },
  { l: "oval", r: "oval", brow: "angry", name: "Focused" },
  { l: "oval", r: "oval", brow: "worried", name: "Worried" },
  { l: "happy", r: "oval", brow: "none", name: "Pleased" },
  { l: "line", r: "oval", brow: "none", name: "Wink" },
  { l: "oval", r: "oval", brow: "none", look: -3, name: "Glance left" },
  { l: "oval", r: "oval", brow: "none", look: 3, name: "Glance right" },
  { l: "wide", r: "wide", brow: "none", name: "Amazed" },
  { l: "dot", r: "dot", brow: "raised", name: "Surprised" },
  { l: "big", r: "big", brow: "worried", name: "Pleading" },
  { l: "happy", r: "happy", brow: "flat", name: "Content" },
  { l: "dot", r: "line", brow: "angry", name: "Skeptical" },
];
export const FACE_NAMES = FACES.map((f) => f.name);

function eye(kind: Eye, x: number, y: number, look: number, k: number): ReactNode {
  const ink = "var(--avatar-ink)";
  const sw = 3.4 * k;
  switch (kind) {
    case "oval":
      return <ellipse cx={x + look} cy={y} rx={4.2 * k} ry={6.6 * k} fill={ink} />;
    case "dot":
      return <circle cx={x + look} cy={y} r={4 * k} fill={ink} />;
    case "happy":
      return <path d={`M${x - 5 * k} ${y + 2 * k} Q${x} ${y - 6 * k} ${x + 5 * k} ${y + 2 * k}`} stroke={ink} strokeWidth={sw} strokeLinecap="round" fill="none" />;
    case "line":
      return <path d={`M${x - 5 * k} ${y} H${x + 5 * k}`} stroke={ink} strokeWidth={sw} strokeLinecap="round" />;
    case "big":
      return (
        <g>
          <ellipse cx={x + look} cy={y} rx={5.4 * k} ry={7.8 * k} fill={ink} />
          <circle cx={x + look + 1.6 * k} cy={y - 2.8 * k} r={1.8 * k} fill="var(--white)" />
        </g>
      );
    case "wide":
      return (
        <g>
          <circle cx={x} cy={y} r={7 * k} fill="var(--white)" />
          <circle cx={x + look + 1} cy={y + 0.5} r={3.6 * k} fill={ink} />
        </g>
      );
  }
}

function brows(kind: Brow, cx: number, y: number, gap: number, k: number): ReactNode {
  if (kind === "none") return null;
  const ink = "var(--avatar-ink)";
  const by = y - 11 * k;
  const w = 5.5 * k;
  const line = (x1: number, y1: number, x2: number, y2: number, key: string) => <path key={key} d={`M${x1} ${y1} L${x2} ${y2}`} stroke={ink} strokeWidth={3 * k} strokeLinecap="round" />;
  const curve = (x: number, key: string) => <path key={key} d={`M${x - w} ${by + 1} Q${x} ${by - 4 * k} ${x + w} ${by + 1}`} stroke={ink} strokeWidth={3 * k} strokeLinecap="round" fill="none" />;
  const [lx, rx] = [cx - gap, cx + gap];
  if (kind === "raised") return [curve(lx, "l"), curve(rx, "r")];
  if (kind === "flat") return [line(lx - w, by, lx + w, by, "l"), line(rx - w, by, rx + w, by, "r")];
  const t = kind === "angry" ? 1 : -1;
  return [line(lx - w, by - 2 * t, lx + w, by + 2 * t, "l"), line(rx - w, by + 2 * t, rx + w, by - 2 * t, "r")];
}

/** Just the eyes and brows, centred on (cx, cy). */
export function Face({ face, cx, cy, k = 1 }: { face: number; cx: number; cy: number; k?: number }) {
  const f = FACES[((face % AVATAR_FACES) + AVATAR_FACES) % AVATAR_FACES];
  const gap = 10 * k;
  const look = f.look ?? 0;
  return (
    <g>
      {brows(f.brow, cx + look, cy, gap, k)}
      {eye(f.l, cx - gap, cy, look, k)}
      {eye(f.r, cx + gap, cy, look, k)}
    </g>
  );
}

export interface CharacterAvatarProps {
  shape: AvatarShape;
  /** -1 draws the shape alone (the editor's shape picker). */
  face: number;
  color: string;
  size?: number;
  className?: string;
  style?: CSSProperties;
  /** Animate shape changes (the editor's preview). */
  animate?: boolean;
  title?: string;
}

export const CharacterAvatar = memo(function CharacterAvatar({ shape, face, color, size = 32, className, style, animate, title }: CharacterAvatarProps) {
  const def = SHAPES[shape] ?? SHAPES.cloud;
  const fill = avatarFill(color);
  const reduce = useReducedMotion();
  const id = useId();
  const k = (def.eye ?? 1) * 1.35;
  const body = (
    <>
      <g transform="translate(2.5 4)">{def.body(shade(fill), 10)}</g>
      {def.body(fill, 10)}
      {face >= 0 && <Face face={face} cx={def.face[0]} cy={def.face[1]} k={k} />}
    </>
  );
  return (
    <svg viewBox="-4 -4 108 108" width={size} height={size} className={className} style={style} role={title ? "img" : undefined} aria-hidden={title ? undefined : true} aria-labelledby={title ? id : undefined}>
      {title && <title id={id}>{title}</title>}
      {animate && !reduce ? (
        <motion.g key={`${shape}`} initial={{ scale: 0.82, opacity: 0.4 }} animate={{ scale: 1, opacity: 1 }} transition={liquidSpring} style={{ transformOrigin: "50px 50px" }}>
          {body}
        </motion.g>
      ) : (
        body
      )}
    </svg>
  );
});

/** A bot's character, from its saved avatar (or the one derived from its id). */
export function BotCharacter({ bot, size, className, animate }: { bot: { id?: string; avatar?: BotAvatar | null; color?: string; name?: string }; size?: number; className?: string; animate?: boolean }) {
  const a = parseAvatar(bot.avatar ?? null, bot.id ?? bot.name ?? "bot");
  return <CharacterAvatar shape={a.shape} face={a.face} color={bot.color ?? "violet"} size={size} className={className} animate={animate} />;
}

export { AVATAR_COLORS, AVATAR_SHAPES, tint, shade };
