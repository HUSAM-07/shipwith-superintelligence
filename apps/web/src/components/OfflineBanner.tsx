// Says when what's on screen may be out of date: this device is offline, or the live connection
// has been gone for a few seconds (a blip while it reconnects isn't worth a banner).
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { WifiOff } from "@/components/icons";
import { materialize } from "../lib/motion";
import { useStore } from "../lib/store";

const GRACE_MS = 4000;

function watchOnline(changed: () => void) {
  addEventListener("online", changed);
  addEventListener("offline", changed);
  return () => {
    removeEventListener("online", changed);
    removeEventListener("offline", changed);
  };
}

export function OfflineBanner() {
  const connected = useStore((s) => s.connected);
  const online = useSyncExternalStore(watchOnline, () => navigator.onLine);
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (!online) return setShow(true); // the browser knows before the connection does
    if (connected) return setShow(false);
    const t = setTimeout(() => setShow(true), GRACE_MS);
    return () => clearTimeout(t);
  }, [connected, online]);
  return (
    <div role="status" className="pointer-events-none absolute inset-x-0 top-3 z-30 flex justify-center px-16">
      <AnimatePresence>
        {show && (
          <motion.div {...materialize} className="flex items-center gap-2 rounded-full bg-elevated px-3.5 py-2 text-[13px] shadow-flyout">
            <WifiOff size={14} className="shrink-0 text-muted-foreground" />
            {online ? "Reconnecting. This may be out of date." : "You're offline. Your agents keep working."}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
