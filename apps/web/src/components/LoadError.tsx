// What a page or panel shows when it couldn't load: what's missing, why, and a way to try again.
import { useState } from "react";
import { AlertTriangle } from "@/components/icons";

export function LoadError({ what, error, onRetry }: { what: string; error: string; onRetry: () => Promise<unknown> | void }) {
  const [trying, setTrying] = useState(false);
  return (
    <div role="alert" className="flex flex-col items-center gap-3 rounded-2xl bg-muted px-6 py-10 text-center">
      <AlertTriangle size={20} className="text-muted-foreground" />
      <div>
        <p className="text-[15px] font-medium">Couldn't load {what}</p>
        <p className="mt-1 text-[13px] text-muted-foreground">{error}</p>
      </div>
      <button
        type="button"
        className="btn btn-outline h-9"
        disabled={trying}
        onClick={async () => {
          setTrying(true);
          await onRetry();
          setTrying(false);
        }}
      >
        {trying ? "Trying…" : "Try again"}
      </button>
    </div>
  );
}
