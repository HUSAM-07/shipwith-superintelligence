// The settings modal's pages other than the Marketplace: General, Profile, Appearance,
// Notifications and Developer. Rows follow one pattern: label and hint on the left, control right.
import { Monitor, Moon, Sun } from "@/components/icons";
import { useEffect, useState, type ReactNode } from "react";
import type { NotificationCategory } from "@shipwith/core";
import { Toggle } from "../controls";
import { confirmAction } from "../Confirm";
import { LoadError } from "../LoadError";
import { useAction, useLoad } from "../../lib/async";
import { CopyField, TerminalCard } from "../connect/cards";
import { api, ApiError, getToken, type Me } from "../../lib/api";
import { desktop, shareAccount } from "../../lib/desktop";
import { actions, toast, useStore } from "../../lib/store";
import { useTheme, type ThemePref } from "../../lib/theme";
import { getToastCategories, setToastCategories } from "../../lib/notifyPrefs";
import { cn } from "@/lib/utils";
import { SignInMethodsCard } from "./signin";

export function Group({ title, children, footer }: { title?: string; children: ReactNode; footer?: ReactNode }) {
  return (
    <section className="space-y-2">
      {title && <h3 className="px-1 text-[13px] font-medium text-muted-foreground">{title}</h3>}
      <div className="divide-y divide-border rounded-2xl bg-card">{children}</div>
      {footer && <p className="px-1 text-[12px] text-muted-foreground">{footer}</p>}
    </section>
  );
}

export function Row({ label, hint, children, stack }: { label: ReactNode; hint?: ReactNode; children: ReactNode; stack?: boolean }) {
  return (
    // The control wraps under the label when the row is too narrow for both (phones).
    <div className={cn("flex gap-x-4 gap-y-2 px-4 py-3.5", stack ? "flex-col" : "flex-wrap items-center")}>
      <div className="min-w-[min(11rem,100%)] flex-1">
        <div className="text-[14px] font-medium">{label}</div>
        {hint && <div className="mt-0.5 text-[12.5px] text-muted-foreground">{hint}</div>}
      </div>
      <div className={cn("max-w-full", stack ? "" : "shrink-0")}>{children}</div>
    </div>
  );
}

const ZONES = (() => {
  try {
    return (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
  } catch {
    return [];
  }
})();

export function GeneralSection() {
  const me = useStore((s) => s.me);
  const [tz, setTz] = useState(me?.settings.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
  const save = async (timezone: string) => {
    setTz(timezone);
    const settings = await api.updateSettings({ timezone });
    if (me) actions.setMe({ ...me, settings });
    toast("Timezone saved", "ok");
  };
  return (
    <div className="space-y-6">
      <Group title="Account">
        <Row label="Name">
          <span className="text-[14px] text-foreground-2">{me?.name || "—"}</span>
        </Row>
        <Row label="Email">
          <span className="text-[14px] text-foreground-2">{me?.email}</span>
        </Row>
      </Group>
      <Group title="Time" footer="Routines and quiet hours use this timezone. New agents start in it.">
        <Row label="Timezone">
          {ZONES.length ? (
            <select className="input h-9 w-full text-[13px] sm:w-[220px]" value={tz} onChange={(e) => save(e.target.value)}>
              {!ZONES.includes(tz) && <option value={tz}>{tz}</option>}
              {ZONES.map((z) => (
                <option key={z} value={z}>
                  {z.replace(/_/g, " ")}
                </option>
              ))}
            </select>
          ) : (
            <input className="input h-9 w-full text-[13px] sm:w-[220px]" defaultValue={tz} onBlur={(e) => e.target.value !== tz && save(e.target.value)} />
          )}
        </Row>
      </Group>
    </div>
  );
}

export function ProfileSection() {
  return (
    <div className="space-y-6">
      <SignInMethodsCard />
    </div>
  );
}

const THEMES: { id: ThemePref; label: string; icon: typeof Sun }[] = [
  { id: "system", label: "System", icon: Monitor },
  { id: "light", label: "Light", icon: Sun },
  { id: "dark", label: "Dark", icon: Moon },
];

export function AppearanceSection() {
  const { pref, setPref } = useTheme();
  return (
    <div className="space-y-6">
      <Group title="Theme" footer="System follows your device and switches with it.">
        <div className="grid grid-cols-3 gap-2 p-2">
          {THEMES.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setPref(t.id)}
              aria-pressed={pref === t.id}
              className={cn(
                "flex flex-col items-center gap-2 rounded-xl px-3 py-4 text-[13px] font-medium transition-colors",
                pref === t.id ? "bg-background text-foreground ring-1 ring-strong" : "text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
            >
              <t.icon size={20} weight={pref === t.id ? "fill" : "regular"} />
              {t.label}
            </button>
          ))}
        </div>
      </Group>
    </div>
  );
}

const CATEGORY_LABEL: Record<NotificationCategory, [string, string]> = {
  needs_you: ["Needs you", "Approvals, reviews and failures"],
  scheduled: ["Scheduled", "Routines each time they run"],
  updates: ["Updates", "Finished tasks, deploys and background messages"],
};

export function NotificationsSection() {
  const me = useStore((s) => s.me);
  const [cats, setCats] = useState(getToastCategories);
  const [qh, setQh] = useState({ on: !!me?.settings.quietHours, start: me?.settings.quietHours?.start ?? 22, end: me?.settings.quietHours?.end ?? 7 });
  const toggleCat = (c: NotificationCategory, on: boolean) => {
    const next = on ? [...new Set([...cats, c])] : cats.filter((x) => x !== c);
    setCats(next);
    setToastCategories(next);
    shareAccount(getToken());
  };
  const saveQuiet = async (next: typeof qh) => {
    setQh(next);
    const settings = await api.updateSettings({ quietHours: next.on ? { start: next.start, end: next.end } : null });
    if (me) actions.setMe({ ...me, settings });
  };
  const hours = Array.from({ length: 24 }, (_, h) => h);
  return (
    <div className="space-y-6">
      <EmailGroup />
      <Group
        title={desktop?.account ? "Notifications on this Mac" : "Pop-ups in this browser"}
        footer={`Everything still lands in the notification center (the bell). These only choose what ${desktop?.account ? "this Mac also tells you about, even with the window closed" : "also pops up while you're in the app"}.`}
      >
        {(Object.keys(CATEGORY_LABEL) as NotificationCategory[]).map((c) => (
          <Row key={c} label={CATEGORY_LABEL[c][0]} hint={CATEGORY_LABEL[c][1]}>
            <Toggle checked={cats.includes(c)} onChange={(v) => toggleCat(c, v)} ariaLabel={`Pop up ${CATEGORY_LABEL[c][0]}`} />
          </Row>
        ))}
      </Group>
      <Group title="Telegram and Slack" footer="Agents' proactive messages wait until quiet hours end. Urgent ones still come through. Each agent's own switch is in its editor.">
        <Row label="Quiet hours">
          <Toggle checked={qh.on} onChange={(on) => saveQuiet({ ...qh, on })} ariaLabel="Quiet hours" />
        </Row>
        {qh.on && (
          <Row label="From" hint="In your timezone">
            <div className="flex items-center gap-2 text-[13px] text-muted-foreground">
              <select className="input h-9 w-[84px] text-[13px]" value={qh.start} onChange={(e) => saveQuiet({ ...qh, start: Number(e.target.value) })}>
                {hours.map((h) => (
                  <option key={h} value={h}>
                    {String(h).padStart(2, "0")}:00
                  </option>
                ))}
              </select>
              to
              <select className="input h-9 w-[84px] text-[13px]" value={qh.end} onChange={(e) => saveQuiet({ ...qh, end: Number(e.target.value) })}>
                {hours.map((h) => (
                  <option key={h} value={h}>
                    {String(h).padStart(2, "0")}:00
                  </option>
                ))}
              </select>
            </div>
          </Row>
        )}
      </Group>
    </div>
  );
}

const HOURS = Array.from({ length: 24 }, (_, h) => h);
const hourLabel = (h: number) => `${String(h).padStart(2, "0")}:00`;
type EmailPrefs = NonNullable<Me["settings"]["email"]>;

/** Email updates: each category as it happens, and/or one digest a day. Off until turned on. */
function EmailGroup() {
  const me = useStore((s) => s.me);
  const [prefs, setPrefs] = useState<EmailPrefs>(me?.settings.email ?? { instant: [], digestHour: null });
  const [testing, setTesting] = useState(false);
  const save = async (next: EmailPrefs) => {
    const prev = prefs;
    setPrefs(next);
    try {
      const settings = await api.updateSettings({ email: next });
      if (me) actions.setMe({ ...me, settings });
    } catch {
      setPrefs(prev);
      toast("Couldn't save email settings", "err");
    }
  };
  const toggleCat = (c: NotificationCategory, on: boolean) =>
    save({ ...prefs, instant: on ? (Object.keys(CATEGORY_LABEL) as NotificationCategory[]).filter((x) => x === c || prefs.instant.includes(x)) : prefs.instant.filter((x) => x !== c) });
  const sendTest = async () => {
    setTesting(true);
    try {
      const r = await api.testEmail();
      toast(`Test email sent to ${r.to}`, "ok");
    } catch (e) {
      toast(e instanceof ApiError && e.detail ? e.detail : "Couldn't send the test email", "err");
    } finally {
      setTesting(false);
    }
  };
  return (
    <Group
      title="Email"
      footer={
        <>
          Sent to {me?.email ?? "your account's address"}. During quiet hours only Needs you is emailed. Every email has a one-click unsubscribe.
        </>
      }
    >
      {(Object.keys(CATEGORY_LABEL) as NotificationCategory[]).map((c) => (
        <Row key={c} label={CATEGORY_LABEL[c][0]} hint={`${CATEGORY_LABEL[c][1]}, as they happen`}>
          <Toggle checked={prefs.instant.includes(c)} onChange={(v) => toggleCat(c, v)} ariaLabel={`Email ${CATEGORY_LABEL[c][0]}`} />
        </Row>
      ))}
      <Row label="Daily digest" hint="What you haven't read yet, once a day. Skipped when there's nothing new.">
        <div className="flex items-center gap-3">
          {prefs.digestHour !== null && (
            <select className="input h-9 w-[84px] text-[13px]" aria-label="Digest time" value={prefs.digestHour} onChange={(e) => save({ ...prefs, digestHour: Number(e.target.value) })}>
              {HOURS.map((h) => (
                <option key={h} value={h}>
                  {hourLabel(h)}
                </option>
              ))}
            </select>
          )}
          <Toggle checked={prefs.digestHour !== null} onChange={(on) => save({ ...prefs, digestHour: on ? 8 : null })} ariaLabel="Daily digest" />
        </div>
      </Row>
      <Row label="Test email" hint="Check that updates reach your inbox">
        <button className="btn btn-outline h-8 text-[13px]" disabled={testing} onClick={sendTest}>
          {testing ? "Sending…" : "Send test"}
        </button>
      </Row>
    </Group>
  );
}

type TokenRow = Awaited<ReturnType<typeof api.tokens>>[number];

const KIND_LABEL: Record<string, string> = { web: "Browser sign-in", cli: "CLI sign-in", api: "API token" };

/** Sign-ins, API tokens and runners: every credential for this account, each revocable on its own. */
function Credentials() {
  const tokens = useLoad(() => api.tokens(), []);
  const runners = useLoad(() => api.runners(), []);
  const { busy, run } = useAction();
  const removeRunner = async (r: { id: string; name: string }) => {
    if (!(await confirmAction({ title: `Remove ${r.name}?`, body: "Agents that use this machine's models or tools stop being able to. To use it again, pair it again from that machine.", action: "Remove runner" }))) return;
    if (await run(() => api.forgetRunner(r.id), `Removed ${r.name}`)) void runners.reload();
  };
  const revoke = async (t: TokenRow) => {
    if (!(await confirmAction({ title: `Revoke ${t.label || KIND_LABEL[t.kind] || t.kind}?`, body: "Whatever uses it is signed out right away. If it's the browser you're in now, that's you.", action: "Revoke" }))) return;
    if (await run(() => api.revokeToken(t.id), "Revoked")) void tokens.reload();
  };
  const ago = (t: number | null) => (t ? new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "—");
  return (
    <>
      <Group title="Runners" footer="Machines running shipwith for Mac or `npx shipwith runner`. Removing one revokes its credential and disconnects it.">
        {runners.error && <LoadError what="your runners" error={runners.error} onRetry={runners.reload} />}
        {runners.data?.length === 0 && <div className="px-4 py-3.5 text-[13px] text-muted-foreground">No runners yet.</div>}
        {runners.data?.map((r) => (
          <Row key={r.id} label={<span className="flex items-center gap-2"><span className={cn("h-2 w-2 rounded-full", r.connected ? "bg-success" : "bg-tertiary")} />{r.name}</span>} hint={`${r.platform} · ${r.connected ? "connected" : `last seen ${ago(r.lastSeen)}`}`}>
            <button className="btn btn-ghost h-8 text-[13px] text-destructive" disabled={busy} onClick={() => void removeRunner(r)}>Remove</button>
          </Row>
        ))}
      </Group>
      <Group title="Sign-ins and tokens" footer="Revoke anything you don't recognise. Revoking the browser sign-in you're using signs you out.">
        {tokens.error && <LoadError what="your sign-ins" error={tokens.error} onRetry={tokens.reload} />}
        {tokens.data?.map((t) => (
          <Row key={t.id} label={t.label || KIND_LABEL[t.kind] || t.kind} hint={`${KIND_LABEL[t.kind] ?? t.kind} · created ${ago(t.createdAt)}${t.expiresAt ? ` · expires ${ago(t.expiresAt)}` : " · never expires"}`}>
            <button className="btn btn-ghost h-8 text-[13px] text-destructive" disabled={busy} onClick={() => void revoke(t)}>Revoke</button>
          </Row>
        ))}
      </Group>
    </>
  );
}

export function DeveloperSection() {
  const [token, setToken] = useState("");
  return (
    <div className="space-y-6">
      <Credentials />
      <Group title="API tokens" footer={<>For scripts and integrations: <span className="font-mono">Authorization: Bearer drk_…</span></>}>
        <div className="p-4">
          {token ? (
            <CopyField label="New token (shown once)" value={token} />
          ) : (
            <button className="btn btn-outline" onClick={async () => setToken((await api.createToken("settings")).token)}>
              Create token
            </button>
          )}
        </div>
      </Group>
      <TerminalCard />
    </div>
  );
}
