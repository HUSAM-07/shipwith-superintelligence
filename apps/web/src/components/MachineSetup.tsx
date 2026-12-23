// "Set up this Mac": a checklist of this Mac's runner and the agent CLIs, each with one button. In
// the Mac app the app itself installs and signs in (after its own native confirmation), and keeps
// going with the window closed; this sheet only shows where it is. Opened after "Use this Mac",
// from Settings → Models, and from an agent's setup card in the chat.
import { useEffect, useState, useSyncExternalStore } from "react";
import { setupStepTitle, type DesktopRunnerStatus, type SetupCardData, type SetupRecipeId, type SetupState } from "@shipwith/core";
import { Button } from "@/components/ui/button";
import { Check, ChevronRight, Laptop, RefreshCw, Terminal, TriangleAlert, Wrench } from "@/components/icons";
import { useConnections, useThisRunnerId } from "../lib/connections";
import { desktop, MAC_DOWNLOAD } from "../lib/desktop";
import { toast } from "../lib/store";
import { cn } from "@/lib/utils";
import { Modal } from "./controls";
import { pairThisMac } from "./DesktopRunnerPrompt";
import { manualCommands, setupCommands, setupRows, type SetupRow } from "./MachineSetup.logic";
import { CommandChip, StatusDot } from "./settings/models/parts";

// ---------------------------------------------------------------- open from anywhere

let sheet: { open: boolean; focus: SetupRecipeId | null } = { open: false, focus: null };
const subs = new Set<() => void>();
const setSheet = (next: typeof sheet) => {
  sheet = next;
  subs.forEach((f) => f());
};

const watchSheet = (f: () => void) => {
  subs.add(f);
  return () => void subs.delete(f);
};
export const useMachineSetupOpen = () => useSyncExternalStore(watchSheet, () => sheet.open);

/** Whether this app can set CLIs up itself (the Mac app 0.1.3 and later). */
export const canSetUp = !!desktop?.setup;

/** Opens the sheet; with a step, scrolls to it and starts it (the app asks before it installs). */
export function openMachineSetup(focus: SetupRecipeId | null = null) {
  setSheet({ open: true, focus });
  if (focus) void startSetup([focus]);
}

async function startSetup(ids: SetupRecipeId[]) {
  try {
    await desktop?.setup?.start(ids);
  } catch (err) {
    toast((err as Error).message, "err");
  }
}

function useSetupState(): SetupState | null {
  const [s, setS] = useState<SetupState | null>(null);
  useEffect(() => {
    const api = desktop?.setup;
    if (!api) return;
    let live = true;
    api.state().then((x) => live && setS(x), () => {});
    const off = api.onState((x) => live && setS(x));
    return () => {
      live = false;
      off();
    };
  }, []);
  return s;
}

function useRunnerStatus(): DesktopRunnerStatus | null {
  const [s, setS] = useState<DesktopRunnerStatus | null>(null);
  useEffect(() => {
    if (!desktop) return;
    let live = true;
    desktop.runner.status().then((x) => live && setS(x), () => {});
    const off = desktop.runner.onStatus((x) => live && setS(x));
    return () => {
      live = false;
      off();
    };
  }, []);
  return s;
}

// ---------------------------------------------------------------- the sheet

export function MachineSetupSheet() {
  const { open, focus } = useSyncExternalStore(watchSheet, () => sheet);
  const state = useSetupState();
  const runner = useRunnerStatus();
  const thisRunner = useThisRunnerId();
  const { runners } = useConnections();
  const [, tick] = useState(0);
  // Retry countdowns move.
  useEffect(() => {
    if (!open || !state?.steps.some((s) => s.phase === "retrying")) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [open, state]);
  if (!desktop) return null;
  const agents = runners.find((r) => r.id === thisRunner)?.agents;
  const rows = setupRows(agents, state);
  const paired = runner && runner.state !== "unpaired" && runner.state !== "revoked";
  const missing = rows.filter((r) => r.action === "set-up").map((r) => r.id);

  return (
    <Modal open={open} onClose={() => setSheet({ open: false, focus: null })} title={`Set up ${desktop.hostname}`} width={560}>
      <p className="text-[13.5px] leading-relaxed text-muted-foreground">
        shipwith installs and signs in the agent CLIs your agents use on this Mac. Each one uses its maker's own installer and your own account; you confirm before anything installs, and it keeps going with this window closed.
      </p>
      <ul className="mt-4 divide-y divide-border overflow-hidden rounded-2xl bg-card">
        <li className="flex items-center gap-3 px-4 py-3">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted">
            <Laptop size={16} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-[14px] font-medium">This Mac</div>
            <div className="flex items-center gap-1.5 text-[12.5px] text-muted-foreground">
              {runner?.state === "offline" && <StatusDot tone="warn" />}
              {runner?.state === "online" ? "Connected: runs your agents" : paired ? "Connecting…" : "Not connected yet"}
            </div>
          </div>
          {!paired && (
            <Button size="sm" onClick={() => void pairThisMac()}>
              Use this Mac
            </Button>
          )}
        </li>
        {rows.map((r) => (
          <SetupRowView key={r.id} row={r} focused={focus === r.id} canRun={canSetUp} />
        ))}
      </ul>
      {!canSetUp && (
        <p className="mt-3 text-[12.5px] text-muted-foreground">This version of the app can't set CLIs up itself. Update it from the menu bar, or run the commands shown.</p>
      )}
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="ghost" onClick={() => setSheet({ open: false, focus: null })}>
          Done
        </Button>
        {canSetUp && missing.includes("claude-code") && <Button onClick={() => void startSetup(["claude-code"])}>Set up Claude Code</Button>}
      </div>
    </Modal>
  );
}

function SetupRowView({ row, focused, canRun }: { row: SetupRow; focused: boolean; canRun: boolean }) {
  const [showLog, setShowLog] = useState(false);
  const log = row.step?.log ?? [];
  return (
    <li className={cn("px-4 py-3", focused && "bg-accent/40")} ref={(el) => void (focused && el?.scrollIntoView({ block: "nearest" }))}>
      <div className="flex items-center gap-3">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted">{row.tone === "ok" ? <Check size={16} /> : row.tone === "warn" ? <TriangleAlert size={16} /> : row.tone === "busy" ? <RefreshCw size={15} className="animate-spin" /> : <Terminal size={16} />}</span>
        <div className="min-w-0 flex-1">
          <div className="text-[14px] font-medium">{row.label}</div>
          <div className="flex items-start gap-1.5 text-[12.5px] text-muted-foreground">
            {row.tone === "warn" && <StatusDot tone="warn" className="mt-1.5" />}
            <span className="min-w-0">{row.action === "set-up" && !row.step ? row.blurb : row.status}</span>
          </div>
        </div>
        {row.action && canRun && (
          <Button size="sm" variant={row.action === "set-up" ? "default" : "outline"} onClick={() => void startSetup([row.id])}>
            {row.action === "set-up" ? "Set up" : row.action === "sign-in" ? "Sign in" : "Try again"}
          </Button>
        )}
        {row.tone === "busy" && canRun && (
          <Button size="sm" variant="ghost" onClick={() => void desktop?.setup?.cancel(row.id)}>
            Stop
          </Button>
        )}
      </div>
      {row.action && !canRun && (
        <div className="mt-2 space-y-1.5 pl-11">
          {manualCommands(row.id).map((c) => (
            <CommandChip key={c} command={c} />
          ))}
        </div>
      )}
      {log.length > 0 && (
        <div className="mt-2 pl-11">
          <button type="button" className="flex items-center gap-1 text-[12px] text-muted-foreground hover:text-foreground" onClick={() => setShowLog((v) => !v)} aria-expanded={showLog}>
            <ChevronRight size={12} className={cn("transition-transform", showLog && "rotate-90")} /> {showLog ? "Hide log" : "Show log"}
          </button>
          {showLog && <pre className="mt-1.5 max-h-48 overflow-auto rounded-lg bg-muted p-2.5 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap">{log.join("\n")}</pre>}
        </div>
      )}
    </li>
  );
}

// ---------------------------------------------------------------- the agent's card

/** suggest_setup's card: what the agent suggests, and one button that does it (or the commands). */
export function SetupCard({ data }: { data: SetupCardData }) {
  const hostname = desktop?.hostname ?? null;
  // A card for another machine shows its commands, even in the Mac app.
  const here = !!desktop && (!data.machine || data.machine === hostname);
  const [busy, setBusy] = useState(false);
  const act = async () => {
    if (data.step === "runner") {
      setBusy(true);
      if (await pairThisMac()) openMachineSetup();
      setBusy(false);
    } else openMachineSetup(data.step);
  };
  return (
    <div className="max-w-md rounded-2xl border border-border bg-card p-4">
      <div className="flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted">
          <Wrench size={17} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[14.5px] font-medium">{setupStepTitle(data.step)}</div>
          {data.reason && <p className="mt-0.5 text-[13px] leading-relaxed text-muted-foreground">{data.reason}</p>}
        </div>
      </div>
      <div className="mt-3 space-y-2 pl-12">
        {here && (data.step === "runner" || canSetUp) ? (
          <Button size="sm" disabled={busy} onClick={() => void act()}>
            {data.step === "runner" ? "Use this Mac" : "Set up on this Mac"}
          </Button>
        ) : (
          <>
            <p className="text-[12.5px] text-muted-foreground">{data.machine && data.machine !== hostname ? `On ${data.machine}, run:` : "On the computer you want to use, run:"}</p>
            {setupCommands(data.step).map((c) => (
              <CommandChip key={c} command={c} />
            ))}
            {!desktop && data.step === "runner" && (
              <p className="text-[12.5px] text-muted-foreground">
                On a Mac,{" "}
                <a className="underline underline-offset-2" href={MAC_DOWNLOAD}>
                  get the Mac app
                </a>{" "}
                instead: it does this with one click.
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
