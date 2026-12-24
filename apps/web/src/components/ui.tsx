import { motion } from "motion/react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useId, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { AVATAR_COLORS, parseAvatar, type BotAvatar, type BotStatus } from "@shipwith/core";
import { avatarDot } from "../lib/tones";
import { Toaster } from "@/components/ui/sonner";
import { ThinkingLoader } from "@/components/ui/thinking-loader";
import { morphSpring } from "../lib/motion";
import { CharacterAvatar } from "./avatar/CharacterAvatar";
import { LOGO_ACCENT, LOGO_BODY, LOGO_BOX } from "./logo-paths";

// ---------------------------------------------------------------- avatar & status

type AvatarBot = { id?: string; name?: string; avatar?: BotAvatar | null; color?: string };

/**
 * A bot's avatar: its character (shape, face, colour). Pass `bot`; `emoji`/`color` alone (old
 * call sites, marketing scenes) derive a stable character from them.
 */
export function Avatar({ bot, emoji, color, size = 28, status }: { bot?: AvatarBot; emoji?: string; color?: string; size?: number; status?: BotStatus }) {
  const seed = bot?.id ?? `${emoji ?? ""}|${color ?? ""}`;
  const a = parseAvatar(bot?.avatar ?? null, seed);
  const fill = bot?.color ?? color ?? AVATAR_COLORS[(seed.length * 7 + (seed.codePointAt(0) ?? 0)) % AVATAR_COLORS.length];
  return (
    <span className="relative inline-flex shrink-0" style={{ width: size, height: size }}>
      <CharacterAvatar shape={a.shape} face={a.face} color={fill} size={size} />
      {status && status !== "idle" && (
        <span
          className={`absolute -right-0.5 -bottom-0.5 rounded-full ${avatarDot(status)} ${status === "working" ? "orb-pulse" : ""}`}
          style={{ width: Math.max(9, size * 0.32), height: Math.max(9, size * 0.32) }}
        />
      )}
    </span>
  );
}


export function statusLabel(s: BotStatus): string {
  return s === "working" ? "Working" : s === "waiting" ? "Needs your approval" : s === "error" ? "Last run failed" : "Idle";
}

/** The "agent is working" pill: AffectUI's thinking loader with the current step as its label (no spinner). */
export function Thinking({ label }: { label?: string }) {
  return <ThinkingLoader phases={[label ?? "Thinking"]} phase={0} size="sm" variant="pill" icon={false} />;
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="label block pl-1">{label}</span>
      {children}
      {hint && <span className="block pl-1 text-[12.5px] text-muted-foreground">{hint}</span>}
    </label>
  );
}

/** Segmented control: a tone track with a raised thumb that slides between options. */
/**
 * Segmented control: a tone track with a raised thumb that slides between options. shadcn's
 * ToggleGroup (single) underneath, so it's a radio group: arrow keys move, one is always chosen.
 */
export function Segmented<T extends string>({ value, options, onChange, className = "", label }: { value: T; options: readonly T[]; onChange: (v: T) => void; className?: string; label?: string }) {
  const id = useId();
  return (
    <ToggleGroup type="single" value={value} onValueChange={(v) => v && onChange(v as T)} aria-label={label} spacing={1} className={`relative flex rounded-full bg-muted p-[3px] ${className}`}>
      {options.map((o) => (
        <ToggleGroupItem
          key={o}
          value={o}
          className={`relative z-[1] h-8 flex-1 rounded-full px-3 text-[13px] font-medium transition-colors hover:bg-transparent data-[state=on]:bg-transparent ${value === o ? "text-foreground" : "text-muted-foreground hover:text-foreground"}`}
        >
          {value === o && <motion.span layoutId={`seg-${id}`} className="absolute inset-0 -z-[1] rounded-full bg-background shadow-card" transition={morphSpring} />}
          {o}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

type ButtonProps = { children: ReactNode; className?: string; onClick?: () => void; type?: "button" | "submit"; disabled?: boolean; shimmer?: boolean; elastic?: number; to?: string; reloadDocument?: boolean; title?: string; "aria-label"?: string };

/** A pill button, or a link styled as one when `to` is set. (Named for its old glass self.) */
export function LiquidButton({ children, className = "", onClick, type = "button", disabled, to, reloadDocument, shimmer: _shimmer, elastic: _elastic, ...rest }: ButtonProps) {
  if (to) {
    return (
      <Link to={to} reloadDocument={reloadDocument} className={`btn ${className}`} {...rest}>
        {children}
      </Link>
    );
  }
  return (
    <button type={type} disabled={disabled} onClick={onClick} className={`btn ${className}`} {...rest}>
      {children}
    </button>
  );
}

// ---------------------------------------------------------------- toasts

/** Toasts (store.toast → Sonner), top centre. */
export function Toasts() {
  return <Toaster position="top-center" />;
}

export function timeAgo(at: number): string {
  const s = Math.round((Date.now() - at) / 1000);
  if (s < 45) return "now";
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  if (s < 7 * 86400) return `${Math.round(s / 86400)}d`;
  return new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function clock(at: number): string {
  return new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

export function Empty({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
      <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-muted text-muted-foreground">{icon}</div>
      <h3 className="text-[17px] font-medium">{title}</h3>
      {children && <div className="mt-1.5 max-w-sm text-[15px] text-muted-foreground">{children}</div>}
    </div>
  );
}

/**
 * The shipwith mark ("Sail"): a hull, a stepped sail and the flare (orange) pennant. On its tile by default
 * (the app icon); `tile={false}` draws the bare mark in the text colour, sized by height.
 */
export function Logo({ size = 26, tile = true }: { size?: number; tile?: boolean }) {
  const [x, y, w, h] = LOGO_BOX;
  if (!tile) {
    return (
      <svg height={size} width={(size * w) / h} viewBox={`${x} ${y} ${w} ${h}`} aria-hidden className="shrink-0">
        <path d={LOGO_BODY} fill="currentColor" />
        <path d={LOGO_ACCENT} fill="var(--logo-accent-bare)" />
      </svg>
    );
  }
  // The mark 70% of the tile wide, centred by its bounds.
  const s = (64 * 0.7) / w;
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden className="shrink-0">
      <path d="M32 0c19.6 0 25.6 1.6 28.8 4.8C64 8 64 14 64 32s0 24-3.2 27.2C57.6 62.4 51.6 64 32 64S6.4 62.4 3.2 59.2C0 56 0 50 0 32S0 8 3.2 4.8C6.4 1.6 12.4 0 32 0Z" fill="var(--logo-tile)" />
      <g transform={`translate(${32 - (x + w / 2) * s} ${32 - (y + h / 2) * s}) scale(${s})`}>
        <path d={LOGO_BODY} fill="var(--logo-mark)" />
        <path d={LOGO_ACCENT} fill="var(--logo-accent)" />
      </g>
    </svg>
  );
}

/** "shipwith" in the brand face: lowercase, PP Frama Text Regular. Size it with a text-size class. */
export function Wordmark({ className = "" }: { className?: string }) {
  return <span className={`font-brand font-normal tracking-[-0.03em] lowercase ${className}`}>shipwith</span>;
}


