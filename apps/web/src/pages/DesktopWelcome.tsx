// The Mac app's first screen when signed out (AppShell sends the app here instead of /login): the
// mark, the name, the version, and a way in. A browser can open /welcome too; it just has no version.
import { motion } from "motion/react";
import { Link, useSearchParams } from "react-router-dom";
import { Logo, Wordmark } from "../components/ui";
import { desktop } from "../lib/desktop";
import { morphSpring } from "../lib/motion";

export function DesktopWelcome() {
  const [params] = useSearchParams();
  // Pass "next" through, so signing in lands where the app was going.
  const q = params.get("next") ? `?${new URLSearchParams({ next: params.get("next")! })}` : "";
  return (
    <div className="flex min-h-full flex-col items-center justify-center bg-background px-6 pt-[var(--desktop-titlebar-inset,0px)] pb-10 text-center">
      <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={morphSpring} className="flex w-full max-w-[320px] flex-col items-center">
        <motion.span initial={{ scale: 0.9 }} animate={{ scale: 1 }} transition={{ ...morphSpring, delay: 0.05 }}>
          <Logo size={96} />
        </motion.span>
        <h1 className="mt-7 text-[34px] leading-none">
          <Wordmark /> <span className="font-brand tracking-[-0.03em] italic">for</span> <span className="font-brand tracking-[-0.03em]">Mac</span>
        </h1>
        <p className="mt-3 text-[15px] text-muted-foreground">Agents that keep working on this Mac, even with the window closed.</p>
        {desktop && <p className="mt-2 text-[13px] text-tertiary tabular-nums">Version {desktop.version}</p>}
        <div className="mt-9 flex w-full flex-col gap-3">
          <Link to={`/login${q}`} className="btn btn-primary h-[46px] w-full text-[16px]">
            Log in
          </Link>
          <Link to={`/signup${q}`} className="btn btn-glass h-[46px] w-full text-[16px]">
            Create an account
          </Link>
        </div>
      </motion.div>
    </div>
  );
}
