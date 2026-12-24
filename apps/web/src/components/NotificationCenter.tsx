// The notification center: what agents did while you weren't looking. A popover from the
// sidebar bell on desktop, a bottom sheet on phones, and the full /app/inbox page. Rows come
// from the server feed (lib/store `notes`) and update live.
import { AnimatePresence, motion } from "motion/react";
import { useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import type { Notification, NotificationKind } from "@shipwith/core";
import {
  Bell,
  CalendarCheck,
  CheckCheck,
  CheckCircle2,
  GitPullRequest,
  MessageCircle,
  Rocket,
  ShieldCheck,
  TriangleAlert,
  type IconComponent,
} from "@/components/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { actions, notes, useStore } from "../lib/store";
import { MD, useMediaQuery } from "../lib/useMediaQuery";
import { Avatar, timeAgo } from "./ui";
import { liquidSpring } from "../lib/motion";

type Tab = "all" | "needs_you" | "scheduled";
const TABS: { id: Tab; label: string }[] = [
  { id: "all", label: "All" },
  { id: "needs_you", label: "Needs you" },
  { id: "scheduled", label: "Scheduled" },
];

const KIND_ICON: Record<NotificationKind, { icon: IconComponent; tone: string }> = {
  approval: { icon: ShieldCheck, tone: "text-foreground" },
  message: { icon: MessageCircle, tone: "text-foreground" },
  "routine.done": { icon: CalendarCheck, tone: "text-success" },
  "routine.failed": { icon: TriangleAlert, tone: "text-destructive" },
  "run.failed": { icon: TriangleAlert, tone: "text-destructive" },
  "task.done": { icon: CheckCircle2, tone: "text-success" },
  "task.failed": { icon: TriangleAlert, tone: "text-destructive" },
  "coding.review": { icon: GitPullRequest, tone: "text-brand" },
  "coding.deployed": { icon: Rocket, tone: "text-success" },
  "coding.failed": { icon: TriangleAlert, tone: "text-destructive" },
};

/** The bell with its unread badge; opens the panel as a popover (desktop) or sheet (phone). */
export function NotificationBell({ className, align = "start" }: { className?: string; align?: "start" | "center" | "end" }) {
  const unread = useStore((s) => s.notifications.unread);
  const [open, setOpen] = useState(false);
  const phone = !useMediaQuery(MD);
  const button = (
    <button
      type="button"
      aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"}
      className={cn("relative inline-flex items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground data-[state=open]:bg-accent data-[state=open]:text-foreground", className)}
      onClick={phone ? () => setOpen(true) : undefined}
    >
      <Bell size={18} weight={unread ? "fill" : "regular"} />
      <AnimatePresence>
        {unread > 0 && (
          <motion.span
            key="badge"
            initial={{ scale: 0.4, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.4, opacity: 0 }}
            transition={liquidSpring}
            className="absolute -top-0.5 -right-0.5 flex h-[17px] min-w-[17px] items-center justify-center rounded-full bg-brand px-1 font-mono text-[10px] leading-none font-medium text-brand-foreground ring-2 ring-background"
          >
            {unread > 99 ? "99+" : unread}
          </motion.span>
        )}
      </AnimatePresence>
    </button>
  );
  if (phone) {
    return (
      <>
        {button}
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetContent side="bottom" className="max-h-[85dvh] rounded-t-3xl p-0">
            <SheetTitle className="sr-only">Notifications</SheetTitle>
            <NotificationPanel onNavigate={() => setOpen(false)} className="max-h-[85dvh]" />
          </SheetContent>
        </Sheet>
      </>
    );
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{button}</PopoverTrigger>
      <PopoverContent align={align} side="bottom" sideOffset={8} className="w-[400px] overflow-hidden rounded-2xl p-0">
        <NotificationPanel onNavigate={() => setOpen(false)} className="max-h-[min(640px,80dvh)]" />
      </PopoverContent>
    </Popover>
  );
}

/** Header, tabs and the list. `page` renders it full width for /app/inbox. */
export function NotificationPanel({ onNavigate, className, page }: { onNavigate?: () => void; className?: string; page?: boolean }) {
  const { items, unread, more, loaded } = useStore((s) => s.notifications);
  const [tab, setTab] = useState<Tab>("all");
  const shown = tab === "all" ? items : items.filter((n) => n.category === tab);
  const count = (t: Tab) => items.filter((n) => !n.readAt && (t === "all" || n.category === t)).length;
  const [loadingMore, setLoadingMore] = useState(false);
  const navigate = useNavigate();

  return (
    <div className={cn("flex min-h-0 flex-col", className)}>
      <div className={cn("flex items-center gap-3 px-4 pt-4 pb-3", page && "px-0 pt-0")}>
        <div className="min-w-0 flex-1">
          <h2 className={cn("font-medium", page ? "text-display-md" : "text-[15px]")}>Notifications</h2>
          <p className="text-[13px] text-muted-foreground">{unread ? `${unread} unread` : "You're all caught up"}</p>
        </div>
        <button type="button" onClick={() => notes.readAll()} disabled={!unread} className="btn btn-ghost h-8 px-3 text-[13px]">
          <CheckCheck size={15} />
          Mark all read
        </button>
      </div>

      <div className={cn("px-4 pb-3", page && "px-0")}>
        <div role="tablist" aria-label="Filter notifications" className="flex gap-1 rounded-full bg-muted p-[3px]">
          {TABS.map((t) => {
            const n = count(t.id);
            const on = tab === t.id;
            return (
              <button
                key={t.id}
                role="tab"
                aria-selected={on}
                onClick={() => setTab(t.id)}
                className={cn("relative z-[1] flex h-8 flex-1 items-center justify-center gap-1.5 rounded-full px-3 text-[13px] font-medium transition-colors", on ? "text-foreground" : "text-muted-foreground hover:text-foreground")}
              >
                {on && <motion.span layoutId={page ? "ntab-page" : "ntab"} className="absolute inset-0 -z-[1] rounded-full bg-background shadow-card" transition={{ type: "spring", stiffness: 500, damping: 38 }} />}
                {t.label}
                {n > 0 && <span className={cn("rounded-full px-1.5 font-mono text-[11px] leading-[18px]", on ? "bg-foreground text-background" : "bg-secondary text-muted-foreground")}>{n}</span>}
              </button>
            );
          })}
        </div>
      </div>

      <div className={cn("min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-2", page && "px-0")}>
        {!loaded ? (
          <div className="space-y-2 p-2">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-[76px] animate-pulse rounded-xl bg-muted" />
            ))}
          </div>
        ) : shown.length === 0 ? (
          <EmptyState tab={tab} />
        ) : (
          <ul className="space-y-1">
            <AnimatePresence initial={false}>
              {shown.map((n) => (
                <motion.li key={n.id} layout initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }}>
                  <NotificationRow n={n} onNavigate={onNavigate} />
                </motion.li>
              ))}
            </AnimatePresence>
          </ul>
        )}
        {!page && loaded && items.length > 0 && (
          <div className="flex justify-center pt-1">
            <button
              type="button"
              className="btn btn-ghost h-8 text-[13px]"
              onClick={() => {
                navigate("/app/inbox");
                onNavigate?.();
              }}
            >
              See all in Inbox
            </button>
          </div>
        )}
        {page && loaded && more && tab === "all" && (
          <div className="flex justify-center py-2">
            <button
              type="button"
              className="btn btn-ghost h-8 text-[13px]"
              disabled={loadingMore}
              onClick={async () => {
                setLoadingMore(true);
                await notes.loadMore().finally(() => setLoadingMore(false));
              }}
            >
              {loadingMore ? "Loading…" : "Load older"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function EmptyState({ tab }: { tab: Tab }) {
  const copy: Record<Tab, [string, string]> = {
    all: ["No notifications yet", "When an agent needs a decision or finishes something in the background, it shows up here."],
    needs_you: ["Nothing needs you", "Approvals, reviews and failures land here."],
    scheduled: ["No scheduled runs yet", "Routines report here each time they run."],
  };
  return (
    <div className="flex flex-col items-center px-6 py-12 text-center">
      <span className="mb-3 flex h-11 w-11 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
        <Bell size={20} />
      </span>
      <p className="text-[15px] font-medium">{copy[tab][0]}</p>
      <p className="mt-1 max-w-[260px] text-[13px] text-muted-foreground">{copy[tab][1]}</p>
    </div>
  );
}

function NotificationRow({ n, onNavigate }: { n: Notification; onNavigate?: () => void }) {
  const navigate = useNavigate();
  const bot = useStore((s) => (n.botId ? s.bots[n.botId] : undefined));
  const approval = useStore((s) => (n.kind === "approval" ? s.approvals.find((a) => a.id === n.data.approvalId) : undefined));
  const decision = useStore((s) => (approval ? s.decisions[approval.id] : undefined));
  const settled = useStore((s) => (n.data.approvalId ? s.settled[n.data.approvalId]?.status : undefined));
  const busy = decision?.phase === "deciding" ? decision.answer : null;
  const unread = !n.readAt;
  const { icon: Icon, tone } = KIND_ICON[n.kind] ?? KIND_ICON.message;

  const open = () => {
    notes.read([n.id]);
    if (n.link) {
      navigate(n.link);
      onNavigate?.();
    }
  };
  // A failure shows here, from the store.
  const decide = (d: "approve" | "reject") => approval && void actions.decide(approval, d).catch(() => {});

  let actionsRow: ReactNode = null;
  if (n.kind === "approval") {
    actionsRow = approval ? (
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <button type="button" className="btn btn-primary h-8 px-3.5 text-[13px]" disabled={!!busy} onClick={(e) => (e.stopPropagation(), decide("approve"))}>
          {busy === "approve" ? "Allowing…" : "Allow"}
        </button>
        <button type="button" className="btn btn-outline h-8 px-3.5 text-[13px]" disabled={!!busy} onClick={(e) => (e.stopPropagation(), decide("reject"))}>
          {busy === "reject" ? "…" : "Don't allow"}
        </button>
        {decision?.phase === "failed" && (
          <span role="alert" className="text-[12px] text-destructive">
            Didn't go through. Try again.
          </span>
        )}
      </div>
    ) : (
      <p className="mt-1.5 text-[12px] text-tertiary">{settled === "approved" ? "Allowed" : settled === "rejected" ? "Not allowed" : settled === "expired" ? "Expired" : "Decided"}</p>
    );
  }

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={open}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), open())}
      className={cn(
        "group relative flex cursor-pointer gap-3 rounded-xl px-3 py-3 text-left outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
        unread && "bg-card",
      )}
    >
      <span className="relative mt-0.5 flex shrink-0 self-start">
        {bot ? (
          <Avatar bot={bot} size={34} />
        ) : (
          <span className={cn("flex h-[34px] w-[34px] items-center justify-center rounded-full bg-muted", tone)}>
            <Icon size={17} />
          </span>
        )}
        {bot && (
          <span className={cn("absolute -right-1 -bottom-1 flex h-[18px] w-[18px] items-center justify-center rounded-full bg-background ring-1 ring-border", tone)}>
            <Icon size={11} weight="bold" />
          </span>
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span className={cn("min-w-0 flex-1 truncate text-[14px]", unread ? "font-medium text-foreground" : "text-foreground-2")}>{n.title}</span>
          <time className="shrink-0 font-mono text-[11px] text-tertiary" dateTime={new Date(n.createdAt).toISOString()}>
            {timeAgo(n.createdAt)}
          </time>
          {unread && <span aria-label="Unread" className="h-1.5 w-1.5 shrink-0 self-center rounded-full bg-brand" />}
        </span>
        {n.body && <span className="mt-0.5 line-clamp-2 block text-[13px] leading-snug text-muted-foreground">{n.body}</span>}
        {actionsRow}
      </span>
    </div>
  );
}
