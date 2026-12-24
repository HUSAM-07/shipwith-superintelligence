// Settings: one large dialog with a left nav (an icon rail on phones), driven by the URL
// (/app/settings/:section, /app/settings/marketplace/:app, /app/settings/models/:sub) and drawn
// over the page you were on.
import { Dialog as DialogPrimitive } from "radix-ui";
import { AnimatePresence, motion } from "motion/react";
import type { ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, Bell, Brain, Code, Cpu, Palette, Settings, Sparkles, Storefront, User, X, type IconComponent } from "@/components/icons";
import { cn } from "@/lib/utils";
import { APPS, Marketplace } from "./Marketplace";
import type { SectionId } from "./sectionIds";
import { ModelsSection } from "./models/ModelsSection";
import { AppearanceSection, DeveloperSection, GeneralSection, NotificationsSection, ProfileSection } from "./sections";
import { liquidSpring } from "../../lib/motion";

interface NavItem {
  id: SectionId | "computer" | "skills";
  label: string;
  icon: IconComponent;
  /** Leaves the modal for a page. */
  to?: string;
}

const NAV: { title: string; items: NavItem[] }[] = [
  {
    title: "Settings",
    items: [
      { id: "general", label: "General", icon: Settings },
      { id: "profile", label: "Profile", icon: User },
      { id: "appearance", label: "Appearance", icon: Palette },
      { id: "notifications", label: "Notifications", icon: Bell },
      { id: "models", label: "Models", icon: Brain },
      { id: "marketplace", label: "Marketplace", icon: Storefront },
      { id: "developer", label: "Developer", icon: Code },
    ],
  },
  {
    title: "Workspace",
    items: [
      { id: "computer", label: "Computer", icon: Cpu, to: "/app/computer" },
      { id: "skills", label: "Skills & Memory", icon: Sparkles, to: "/app/skills" },
    ],
  },
];

const TITLES: Record<SectionId, string> = {
  general: "General",
  profile: "Profile",
  appearance: "Appearance",
  notifications: "Notifications",
  models: "Models",
  marketplace: "Marketplace",
  developer: "Developer",
};

/** `sub`: the part of the section the URL names (a Marketplace app, a Models connection, "roles"…). */
export function SettingsModal({ section, sub = null, onClose }: { section: SectionId; sub?: string | null; onClose: () => void }) {
  const app = section === "marketplace" ? (APPS.find((a) => a.id === sub)?.id ?? null) : null;
  const navigate = useNavigate();
  // Moving between sections replaces the entry, so closing returns to the page underneath.
  const go = (path: string) => navigate(path, { replace: true, state: history.state?.usr });
  const detail = section === "marketplace" && app ? APPS.find((a) => a.id === app) : null;
  const wizard = section === "models" && sub === "new";

  let body: ReactNode;
  if (section === "models") body = <ModelsSection sub={sub} go={go} />;
  else if (section === "marketplace") body = <Marketplace app={app} onApp={(id) => go(id ? `/app/settings/marketplace/${id}` : "/app/settings/marketplace")} />;
  else if (section === "general") body = <GeneralSection />;
  else if (section === "profile") body = <ProfileSection />;
  else if (section === "appearance") body = <AppearanceSection />;
  else if (section === "notifications") body = <NotificationsSection />;
  else body = <DeveloperSection />;

  return (
    <DialogPrimitive.Root open onOpenChange={(o) => !o && onClose()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-overlay data-[state=open]:animate-in data-[state=open]:fade-in-0" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          // The dialog itself, not its first button: that drew a focus ring on General in every section.
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (e.currentTarget as HTMLElement).focus();
          }}
          className={cn(
            "fixed z-50 flex overflow-hidden bg-background shadow-lg outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-[0.98]",
            // Phones: a full-height sheet. Larger: a centred panel.
            "inset-x-0 top-[max(env(safe-area-inset-top),0.75rem)] bottom-0 rounded-t-3xl",
            "sm:inset-auto sm:top-1/2 sm:left-1/2 sm:h-[min(760px,calc(100dvh-4rem))] sm:w-[min(1000px,calc(100vw-3rem))] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-3xl",
          )}
        >
          <nav aria-label="Settings" className="flex w-14 shrink-0 flex-col overflow-y-auto border-r border-border bg-card py-3 sm:w-52 sm:px-2.5 lg:w-60">
            {NAV.map((g) => (
              <div key={g.title} className="mb-3">
                <div className="hidden px-2.5 pt-1 pb-1.5 text-[12px] font-medium text-muted-foreground sm:block">{g.title}</div>
                {g.items.map((it) => {
                  const on = it.id === section;
                  return (
                    <button
                      key={it.id}
                      type="button"
                      aria-current={on ? "page" : undefined}
                      title={it.label}
                      onClick={() => (it.to ? navigate(it.to) : go(`/app/settings/${it.id}`))}
                      className={cn(
                        "relative mx-auto flex h-10 w-10 items-center justify-center gap-2.5 rounded-xl text-[14px] transition-colors sm:mx-0 sm:h-9 sm:w-full sm:justify-start sm:px-2.5",
                        on ? "text-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground",
                      )}
                    >
                      {on && <motion.span layoutId="settings-nav" className="absolute inset-0 -z-0 rounded-xl bg-accent" transition={liquidSpring} />}
                      <it.icon size={18} weight={on ? "fill" : "regular"} className="relative" />
                      <span className="relative hidden truncate sm:block">{it.label}</span>
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>

          <div className="flex min-w-0 flex-1 flex-col">
            <header className="flex shrink-0 items-center gap-2 px-5 pt-5 pb-3 sm:px-8 sm:pt-7">
              {(detail || wizard) && (
                <button type="button" onClick={() => go(wizard ? "/app/settings/models" : "/app/settings/marketplace")} aria-label={wizard ? "Back to Models" : "Back to Marketplace"} className="-ml-1.5 flex h-8 w-8 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground">
                  <ArrowLeft size={17} />
                </button>
              )}
              <DialogPrimitive.Title className="min-w-0 flex-1 truncate text-[20px] font-medium tracking-[-0.02em]">{detail ? detail.name : wizard ? "Add a connection" : TITLES[section]}</DialogPrimitive.Title>
              <DialogPrimitive.Close aria-label="Close settings" className="flex h-8 w-8 items-center justify-center rounded-full bg-muted text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground">
                <X size={15} weight="bold" />
              </DialogPrimitive.Close>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-[max(env(safe-area-inset-bottom),1.5rem)] sm:px-8 sm:pb-8">
              <AnimatePresence mode="wait" initial={false}>
                <motion.div key={wizard ? "models-new" : section} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.15 }}>
                  {body}
                </motion.div>
              </AnimatePresence>
            </div>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
