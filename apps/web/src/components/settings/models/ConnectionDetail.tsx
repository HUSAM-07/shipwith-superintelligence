// One connection (03-connect-ux.md §2): its status (with Refresh), name and colour, sign-in (the
// shared flow), where it runs, advanced settings, its models (hide ones you never want offered),
// and the danger zone, which says what removing it stops.
import { useMemo, useState } from "react";
import { FLAVORS, isFlavor, type RoleId } from "@shipwith/core";
import { RefreshCw } from "@/components/icons";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { api, ApiError, type ConnectionView } from "../../../lib/api";
import { connectionsStore, refreshRoles, useConnectionModels, useConnections, useThisRunnerId } from "../../../lib/connections";
import { COLOR_CLASS, CONNECTION_COLORS, hostChoices, hostLabel, inUseRoles, runsOnRunner, statusView, usageBars, type StatusView } from "../../../lib/connections.logic";
import { actions, toast, useStore } from "../../../lib/store";
import { favoriteKey, toggleFavorite } from "../../chat/ModelPicker/ModelPicker.logic";
import { ConnectionAuth } from "../../connect/ConnectionAuth";
import { ConnectionTile } from "../../connect/ConnectionMark";
import { desktop } from "../../../lib/desktop";
import { pairThisMac } from "../../DesktopRunnerPrompt";
import { canSetUp, openMachineSetup } from "../../MachineSetup";
import { roleLabel } from "./roles.logic";
import { CommandChip, Section, StatusDot, UsageBars } from "./parts";

export function ConnectionDetail({ connection: c, go }: { connection: ConnectionView; go: (path: string) => void }) {
  const { runners } = useConnections();
  const thisRunnerId = useThisRunnerId();
  const now = Date.now();
  const v = statusView(c, { runners, now, thisRunnerId });
  const [checking, setChecking] = useState(false);
  const [signIn, setSignIn] = useState(0);
  const hosts = hostChoices(c, runners, thisRunnerId);
  const save = async (patch: Parameters<typeof api.updateConnection>[1], ok?: string) => {
    try {
      connectionsStore.upsert((await api.updateConnection(c.id, patch)).connection);
      if (ok) toast(ok);
      return true;
    } catch (e) {
      toast((e as Error).message, "err");
      return false;
    }
  };
  const check = async () => {
    setChecking(true);
    try {
      const { status } = await api.checkConnection(c.id);
      connectionsStore.upsert({ ...c, status });
    } catch (e) {
      toast((e as Error).message, "err");
    } finally {
      setChecking(false);
    }
  };
  const needsSignIn = c.family === "agent" || !isFlavor(c.flavor) || !FLAVORS[c.flavor].local;

  return (
    <div className="space-y-7">
      <div className="flex items-center gap-3">
        <ConnectionTile driverId={c.driverId} color={c.color} size={44} />
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-[17px] font-medium tracking-[-0.02em]">{c.label}</h3>
          <p className="truncate text-[12.5px] text-muted-foreground">{hostLabel(c, runners, thisRunnerId)}</p>
        </div>
      </div>

      <Section
        title="Status"
        aside={
          <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={check} disabled={checking || c.disabled}>
            <RefreshCw className={cn(checking && "animate-spin")} /> {checking ? "Checking…" : "Refresh"}
          </Button>
        }
      >
        <div className="space-y-3 rounded-2xl bg-card p-4">
          <div className="flex items-start gap-2">
            <StatusDot tone={v.tone} className="mt-1.5" />
            <div className="min-w-0 flex-1">
              <p className="text-[14px] font-medium">{v.headline}</p>
              {v.detail && <p className="text-[13px] break-words text-muted-foreground">{v.detail}</p>}
            </div>
          </div>
          <StatusAction v={v} onTurnOn={() => save({ disabled: false })} onSignIn={() => setSignIn((n) => n + 1)} onCheck={check} onRoles={() => go("/app/settings/models/roles")} />
          <UsageBars bars={usageBars(c.status)} now={now} detailed />
        </div>
      </Section>

      <NameAndColour c={c} save={save} />

      {needsSignIn && (
        <Section title={c.family === "agent" ? "Sign-in" : "Key"}>
          <div className="rounded-2xl bg-card p-4">
            {/* Remounted by "Sign in" / "Replace key" in the status, which starts it. */}
            <ConnectionAuth key={signIn} connection={c} autoStart={signIn > 0} />
          </div>
        </Section>
      )}

      {runsOnRunner(c) && (
        <Section title="Where it runs">
          <div className="space-y-2 rounded-2xl bg-card p-4 text-[13.5px]">
            {hosts.length > 1 ? (
              <Select value={c.host} onValueChange={(host) => void save({ host }, "Moved")}>
                <SelectTrigger aria-label="Where it runs" className="h-9 w-full sm:w-64">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {hosts.map((h) => (
                    <SelectItem key={h.value} value={h.value}>
                      {h.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <p className="font-medium">{hostLabel(c, runners, thisRunnerId)}</p>
            )}
            {c.host === "runner:*" && <p className="text-muted-foreground">Whichever of your machines is online and signed in takes the work.</p>}
            {c.host === "computer" ? (
              <p className="text-muted-foreground">Your cloud computer, always on. Sign in once above.</p>
            ) : runners.length > 0 ? (
              <ul className="space-y-1">
                {runners.map((r) => (
                  <li key={r.id} className="flex items-center gap-2 text-[13px]">
                    <span className={cn("h-1.5 w-1.5 rounded-full", r.connected ? "bg-success" : "bg-muted-foreground")} aria-hidden />
                    <span className="min-w-0 flex-1 truncate">{r.id === thisRunnerId ? "This Mac" : r.name}</span>
                    <span className="text-muted-foreground">{r.connected ? "Online" : "Offline"}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <RunnerHelp />
            )}
          </div>
        </Section>
      )}

      <Advanced c={c} save={save} />
      <Models c={c} />
      <DangerZone c={c} go={go} />
    </div>
  );
}

function StatusAction({ v, onTurnOn, onSignIn, onCheck, onRoles }: { v: StatusView; onTurnOn: () => void; onSignIn: () => void; onCheck: () => void; onRoles: () => void }) {
  const a = v.action;
  if (!a) return null;
  if (a.kind === "copy" || a.kind === "install" || a.kind === "update") return <CommandChip command={a.command} />;
  const run = { turn_on: onTurnOn, sign_in: onSignIn, replace_key: onSignIn, check: onCheck, view_roles: onRoles }[a.kind];
  return (
    <Button size="sm" variant={a.kind === "sign_in" || a.kind === "replace_key" ? "default" : "outline"} onClick={run}>
      {a.label}
    </Button>
  );
}

export function RunnerHelp() {
  const [busy, setBusy] = useState(false);
  // In the Mac app, this Mac is the machine: one click pairs it (the list refreshes when it connects).
  if (desktop) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 text-[13px] text-foreground-2">
        <p>This Mac isn't running your agents yet. Use it, and shipwith keeps it online from the menu bar.</p>
        <Button
          size="sm"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            if ((await pairThisMac()) && canSetUp) openMachineSetup();
            setBusy(false);
          }}
        >
          {busy ? "Connecting…" : "Use this Mac"}
        </Button>
      </div>
    );
  }
  return (
    <div className="space-y-2 text-[13px] text-foreground-2">
      <p>No machine is connected yet. Get the shipwith Mac app, or run this in a terminal on the machine where you're signed in:</p>
      <CommandChip command="npx shipwith@latest runner" />
    </div>
  );
}

function NameAndColour({ c, save }: { c: ConnectionView; save: (p: { label?: string; color?: string | null }) => Promise<boolean> }) {
  const [label, setLabel] = useState(c.label);
  const commit = () => {
    const t = label.trim();
    if (t && t !== c.label) void save({ label: t });
    else setLabel(c.label);
  };
  return (
    <Section title="Name and colour">
      <div className="space-y-3 rounded-2xl bg-card p-4">
        <Input aria-label="Name" value={label} onChange={(e) => setLabel(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()} className="h-9" maxLength={60} />
        <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label="Colour">
          <button type="button" role="radio" aria-checked={!c.color} aria-label="No colour" onClick={() => save({ color: null })} className={cn("h-6 w-6 rounded-full border border-border bg-background", !c.color && "ring-2 ring-ring ring-offset-2 ring-offset-card")} />
          {CONNECTION_COLORS.map((col) => (
            <button key={col} type="button" role="radio" aria-checked={c.color === col} aria-label={col.replace("chart-", "Colour ")} onClick={() => save({ color: col })} className={cn("h-6 w-6 rounded-full", COLOR_CLASS[col].dot, c.color === col && "ring-2 ring-ring ring-offset-2 ring-offset-card")} />
          ))}
        </div>
      </div>
    </Section>
  );
}

function Advanced({ c, save }: { c: ConnectionView; save: (p: { config: Record<string, unknown> }, ok?: string) => Promise<boolean> }) {
  const agent = c.family === "agent";
  const urlFlavor = isFlavor(c.flavor) && (FLAVORS[c.flavor].baseUrl === null || FLAVORS[c.flavor].local);
  const [binaryPath, setBinaryPath] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [env, setEnv] = useState("");
  const parsedEnv = useMemo(() => {
    const out: Record<string, string> = {};
    for (const line of env.split("\n")) {
      const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)$/);
      if (m) out[m[1]] = m[2].trim();
    }
    return out;
  }, [env]);
  if (!agent && !urlFlavor) return null;
  const submit = async () => {
    const config: Record<string, unknown> = {};
    if (binaryPath.trim()) config.binaryPath = binaryPath.trim();
    if (baseUrl.trim()) config.baseUrl = baseUrl.trim();
    if (Object.keys(parsedEnv).length) config.env = parsedEnv;
    if (!Object.keys(config).length) return;
    if (await save({ config }, "Saved")) {
      setBinaryPath("");
      setBaseUrl("");
      setEnv("");
    }
  };
  return (
    <Collapsible>
      <CollapsibleTrigger className="text-[13px] font-medium text-muted-foreground hover:text-foreground">Advanced</CollapsibleTrigger>
      <CollapsibleContent>
        <form
          className="mt-3 space-y-3 rounded-2xl bg-card p-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          {agent && (
            <div className="space-y-1.5">
              <Label htmlFor="adv-bin" className="text-[13px]">
                Binary path
              </Label>
              <Input id="adv-bin" value={binaryPath} onChange={(e) => setBinaryPath(e.target.value)} placeholder="Found on your PATH" className="h-9 font-mono text-[12.5px]" />
              <p className="text-[12px] text-muted-foreground">Set this when the Mac app can't find the CLI (it doesn't read your shell's PATH).</p>
            </div>
          )}
          {urlFlavor && (
            <div className="space-y-1.5">
              <Label htmlFor="adv-url" className="text-[13px]">
                Server URL
              </Label>
              <Input id="adv-url" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder={c.public.host ?? "https://llm.example.com"} inputMode="url" className="h-9 font-mono text-[12.5px]" />
            </div>
          )}
          {agent && (
            <div className="space-y-1.5">
              <Label htmlFor="adv-env" className="text-[13px]">
                Extra environment
              </Label>
              <textarea id="adv-env" value={env} onChange={(e) => setEnv(e.target.value)} placeholder={"NAME=value, one per line"} rows={3} className="input min-h-20 w-full font-mono text-[12.5px]" />
              <p className="text-[12px] text-muted-foreground">Saved encrypted. Values you've saved before aren't shown.</p>
            </div>
          )}
          <Button type="submit" size="sm" variant="outline" disabled={!binaryPath.trim() && !baseUrl.trim() && !Object.keys(parsedEnv).length}>
            Save
          </Button>
        </form>
      </CollapsibleContent>
    </Collapsible>
  );
}

function Models({ c }: { c: ConnectionView }) {
  const { models, loading, error } = useConnectionModels(c.disabled ? null : c.id);
  const hidden = useStore((s) => s.hiddenModels);
  const [all, setAll] = useState(false);
  if (c.disabled) return null;
  const list = models ?? [];
  const shown = all ? list : list.slice(0, 12);
  return (
    <Section title={models ? `Models · ${list.length}` : "Models"}>
      <div className="rounded-2xl bg-card p-2">
        {loading && !models && <p className="px-2 py-3 text-[13px] text-muted-foreground">Loading models…</p>}
        {error && <p className="px-2 py-3 text-[13px] text-destructive">{error}</p>}
        {models && !list.length && <p className="px-2 py-3 text-[13px] text-muted-foreground">No models reported yet.</p>}
        <ul>
          {shown.map((m) => {
            const key = favoriteKey(c.id, m.id);
            const off = hidden.includes(key);
            return (
              <li key={m.id} className="flex items-center gap-3 rounded-xl px-2 py-1.5">
                <span className={cn("min-w-0 flex-1", off && "opacity-50")}>
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-[13.5px]">{m.label}</span>
                    {m.status === "update_required" && <span className="shrink-0 rounded-full bg-flare-subtle px-1.5 py-px text-[10.5px] font-medium text-flare">Update required</span>}
                  </span>
                  <span className="block truncate font-mono text-[11.5px] text-muted-foreground">{m.id}</span>
                </span>
                <span className="hidden shrink-0 text-[12px] text-muted-foreground capitalize sm:block">{m.tier}</span>
                <Switch checked={!off} onCheckedChange={() => actions.setHiddenModels(toggleFavorite(hidden, key))} aria-label={off ? `Show ${m.label} in the model picker` : `Hide ${m.label} from the model picker`} />
              </li>
            );
          })}
        </ul>
        {list.length > 12 && (
          <Button variant="ghost" size="sm" className="w-full text-muted-foreground" onClick={() => setAll(!all)}>
            {all ? "Show fewer" : `Show all ${list.length}`}
          </Button>
        )}
      </div>
    </Section>
  );
}

function DangerZone({ c, go }: { c: ConnectionView; go: (path: string) => void }) {
  const { runners } = useConnections();
  const thisRunnerId = useThisRunnerId();
  const [confirm, setConfirm] = useState(false);
  const [inUse, setInUse] = useState<string[] | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [logoutCommand, setLogoutCommand] = useState<string | null>(null);
  const where = runsOnRunner(c) ? ` on ${hostLabel(c, runners, thisRunnerId)}` : "";
  const local = isFlavor(c.flavor) && !!FLAVORS[c.flavor].local;
  // A key can be forgotten; an agent signs out with its CLI's own command.
  const canSignOut = c.status?.auth === "authenticated" && (c.family === "agent" ? !!c.logout : !local && !!c.public.last4);
  const signOut = async () => {
    setSigningOut(true);
    try {
      const r = await api.signOutConnection(c.id);
      connectionsStore.upsert(r.connection);
      if (r.command) setLogoutCommand(r.command);
      else toast(`Signed out of ${c.label}`);
    } catch (e) {
      toast((e as Error).message, "err");
    } finally {
      setSigningOut(false);
    }
  };
  const remove = async () => {
    try {
      await api.deleteConnection(c.id);
      connectionsStore.remove(c.id);
      void refreshRoles();
      toast(`${c.label} removed`);
      go("/app/settings/models");
    } catch (e) {
      if (e instanceof ApiError && e.code === "in_use") setInUse(inUseRoles(e.data, (r) => roleLabel(r as RoleId)));
      else toast((e as Error).message, "err");
    }
  };
  return (
    <Section title="Danger zone">
      {canSignOut && (
        <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-card p-4">
          <p className="min-w-0 flex-1 text-[13px] text-muted-foreground">
            Sign out{where} but keep it in your roles, which move on to their next link until you sign in again.
          </p>
          <Button variant="outline" size="sm" onClick={signOut} disabled={signingOut}>
            {signingOut ? "Signing out…" : "Sign out"}
          </Button>
        </div>
      )}
      {logoutCommand && (
        <div className="space-y-2 rounded-2xl bg-card p-4 text-[13px]">
          <p className="text-foreground-2">shipwith doesn't touch your {c.label} login on your own machine. Run this there to sign out:</p>
          <CommandChip command={logoutCommand} />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-card p-4">
        <p className="min-w-0 flex-1 text-[13px] text-muted-foreground">Remove it from shipwith. Your {c.family === "agent" ? "sign-in stays with the vendor's CLI" : "key is deleted here; revoke it at the provider too"}.</p>
        <Button variant="destructive" size="sm" onClick={() => setConfirm(true)}>
          Remove
        </Button>
      </div>
      {inUse && (
        <p role="alert" className="rounded-xl bg-destructive/10 px-3 py-2 text-[13px] text-destructive">
          Take it out of {inUse.length ? inUse.join(", ") : "its roles"} first.{" "}
          <button type="button" className="font-medium underline" onClick={() => go("/app/settings/models/roles")}>
            Open roles
          </button>
        </p>
      )}
      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Remove {c.label}
              {where}?
            </AlertDialogTitle>
            <AlertDialogDescription>Running tasks on this connection stop. History is kept.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={remove}>
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Section>
  );
}
