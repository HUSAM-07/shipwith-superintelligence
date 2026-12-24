// Sign-in methods: connect Google / Apple to the account you're signed in to.
import { KeyRound } from "@/components/icons";
import { useEffect, useState } from "react";
import { AppleLogo, GoogleLogo } from "@/components/Brand";
import { confirmAction } from "../Confirm";
import { api, type SignInMethods } from "../../lib/api";
import { toast } from "../../lib/store";

const PROVIDER_NAME = { google: "Google", apple: "Apple" } as const;
const LINK_ERRORS: Record<string, string> = {
  denied: "Cancelled.",
  expired: "That took too long or was started in another browser. Try again.",
  unverified_email: "Verify your email with that provider first.",
  no_email: "That provider didn't share an email address.",
  failed: "Couldn't connect it. Try again.",
};

/**
 * Sign-in methods: connect Google / Apple to the account you're signed in to. This is how a
 * Hide My Email Apple ID (which can't match your email) reaches an existing account.
 */
export function SignInMethodsCard() {
  const [data, setData] = useState<SignInMethods | null>(null);
  const [conflict, setConflict] = useState<{ provider: "google" | "apple"; other: string; movable: boolean } | null>(null);
  const [busy, setBusy] = useState("");
  const load = () => api.identities().then(setData, () => {});

  useEffect(() => {
    load();
    // Back from the provider: /app/settings#provider=apple&linked=1 (or moved=1, or error=…).
    const h = new URLSearchParams(location.hash.slice(1));
    const p = h.get("provider") as "google" | "apple" | null;
    if (!p && !h.get("error")) return;
    history.replaceState(null, "", location.pathname + location.search);
    const name = p ? PROVIDER_NAME[p] : "That sign-in";
    if (h.get("linked")) toast(`${name} connected`, "ok");
    else if (h.get("moved")) toast(`${name} moved to this account`, "ok");
    else if (h.get("error") === "already_linked" && p) setConflict({ provider: p, other: h.get("other") ?? "another account", movable: h.get("movable") === "1" });
    else toast(LINK_ERRORS[h.get("error") ?? ""] ?? LINK_ERRORS.failed, "err");
  }, []);

  const connect = async (p: "google" | "apple", move = false) => {
    setBusy(p);
    try {
      location.href = (await api.linkProvider(p, move)).url;
    } catch (e) {
      toast((e as Error).message, "err");
      setBusy("");
    }
  };
  const disconnect = async (p: string, subject: string) => {
    if (!(await confirmAction({ title: `Stop signing in with ${PROVIDER_NAME[p as keyof typeof PROVIDER_NAME] ?? p}?`, body: "You can no longer sign in to this account that way. Your other ways to sign in keep working.", action: "Disconnect" }))) return;
    setBusy(subject);
    try {
      await api.unlinkProvider(p, subject);
      await load();
    } catch (e) {
      toast((e as Error).message, "err");
    } finally {
      setBusy("");
    }
  };

  if (!data) return null;
  const lastOne = !data.password && data.identities.length <= 1;
  const offered = (["apple", "google"] as const).filter((p) => data.providers[p]);
  return (
    <section className="rounded-xl bg-card shadow-card space-y-4 p-5">
      <div>
        <h2 className="text-[17px] font-medium tracking-[-0.02em]">Sign-in methods</h2>
        <p className="text-[12.5px] text-muted-foreground">Every method here opens this account. Connect Apple to use it with Hide My Email.</p>
      </div>
      <div className="grouped divide-y divide-border bg-muted inset-ring inset-ring-border">
        <div className="flex items-center gap-3 px-4 py-3 text-[13.5px]">
          <KeyRound size={17} className="text-muted-foreground" />
          <span className="flex-1">Email and password</span>
          <span className="text-[12.5px] text-muted-foreground">{data.password ? "Set" : "Not set"}</span>
        </div>
        {data.identities.map((i) => (
          <div key={`${i.provider}:${i.subject}`} className="flex items-center gap-3 px-4 py-3 text-[13.5px]">
            {i.provider === "apple" ? <AppleLogo size={17} className="-mt-[2px]" /> : <GoogleLogo size={16} />}
            <span className="min-w-0 flex-1 truncate">
              {PROVIDER_NAME[i.provider]} <span className="text-muted-foreground">· {i.email}</span>
            </span>
            <button className="btn btn-ghost h-8 text-[12.5px] text-destructive" disabled={lastOne || busy === i.subject} title={lastOne ? "This is the only way into this account" : undefined} onClick={() => disconnect(i.provider, i.subject)}>
              Disconnect
            </button>
          </div>
        ))}
      </div>
      {conflict && (
        <div className="rounded-xl bg-muted p-4 text-[13px] inset-ring inset-ring-border">
          {conflict.movable ? (
            <>
              <p>
                That {PROVIDER_NAME[conflict.provider]} account already signs in to another shipwith account (<span className="font-medium">{conflict.other}</span>), and it's that account's only way in. Move it here? You won't be able to open the other account afterwards.
              </p>
              <div className="mt-3 flex gap-2">
                <button className="btn btn-primary h-9" disabled={!!busy} onClick={() => connect(conflict.provider, true)}>Move it here</button>
                <button className="btn btn-ghost h-9" onClick={() => setConflict(null)}>Cancel</button>
              </div>
            </>
          ) : (
            <p>
              That {PROVIDER_NAME[conflict.provider]} account is connected to another shipwith account (<span className="font-medium">{conflict.other}</span>). Sign in there and disconnect it first.
            </p>
          )}
        </div>
      )}
      {offered.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {offered.map((p) => (
            <button key={p} className="btn btn-outline h-10" disabled={!!busy} onClick={() => connect(p)}>
              {p === "apple" ? <AppleLogo size={16} className="-mt-[2px]" /> : <GoogleLogo size={15} />}
              Connect {PROVIDER_NAME[p]}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

