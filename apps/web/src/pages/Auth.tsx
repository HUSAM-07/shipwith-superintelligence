import { motion } from "motion/react";
import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { FrostCloud } from "../components/illustrations/frost-cloud";
import { GlowCloud } from "../components/illustrations/glow-cloud";
import { Avatar, LiquidButton, Logo } from "../components/ui";
import { AppleLogo, GoogleLogo } from "@/components/Brand";
import { api, ApiError, setToken } from "../lib/api";
import { desktop, startAppSignIn, takeAppSignInVerifier } from "../lib/desktop";
import { liquidSpring, morphSpring } from "../lib/motion";

const MESSAGES: Record<string, string> = {
  invalid_credentials: "That email and password don't match.",
  email_taken: "There's already an account with that email. Log in instead.",
  password_too_short: "Use at least 8 characters.",
  invalid_email: "That doesn't look like an email address.",
  // Back from Google / Apple (/login#error=…)
  denied: "Sign-in was cancelled.",
  expired: "That sign-in timed out or was started in another browser. Try again.",
  unverified_email: "Verify your email with that provider first, then try again.",
  no_email: "shipwith needs an email address to set up your account.",
  unavailable: "That sign-in option isn't set up on this server.",
  failed: "Couldn't sign you in. Try again.",
  invalid_code: "That sign-in expired. Try again.",
};

/**
 * A Google / Apple sign-in button. It's a full page load to the server, and only the first click
 * counts: a second would start a second sign-in, whose state cookie replaces the first's, and the
 * first then fails when the provider sends the browser back.
 */
function ProviderLink({ href, leaving, onLeave, onOpen, className, children }: { href: string; leaving: boolean; onLeave: (v: boolean) => void; onOpen?: (e: React.MouseEvent) => void; className: string; children: React.ReactNode }) {
  return (
    <a
      href={href}
      aria-disabled={leaving || undefined}
      onClick={(e) => {
        if (onOpen) onOpen(e);
        else if (leaving) e.preventDefault();
        else onLeave(true);
      }}
      className={`btn ${className} h-[50px] w-full text-[17px] aria-disabled:pointer-events-none aria-disabled:opacity-60`}
    >
      {children}
    </a>
  );
}

/** Same-origin paths only: "next" can arrive in a crafted link. */
const safeNext = (n: string | null) => (n && /^\/(?![/\\])/.test(n) ? n : null);


export function AuthPage({ mode }: { mode: "login" | "signup" }) {
  const [form, setForm] = useState({ name: "", email: "", password: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [providers, setProviders] = useState({ google: false, apple: false });
  // Set once a Google / Apple sign-in starts, so a second click can't start another one.
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    // Back from the provider's page (the browser's back-forward cache): the buttons work again.
    const reset = (e: PageTransitionEvent) => e.persisted && setLeaving(false);
    window.addEventListener("pageshow", reset);
    return () => window.removeEventListener("pageshow", reset);
  }, []);

  useEffect(() => {
    api.providers().then(setProviders, () => {});
  }, []);

  // Back from Google / Apple: /login#code=… (or #error=…). Trade the one-time code for a session.
  useEffect(() => {
    const h = new URLSearchParams(location.hash.slice(1));
    const code = h.get("code");
    const err = h.get("error");
    if (!code && !err) return;
    history.replaceState(null, "", location.pathname + location.search);
    if (err) return setError(MESSAGES[err] ?? MESSAGES.failed);
    setBusy(true);
    api
      .exchange(code!, takeAppSignInVerifier())
      .then((r) => {
        setToken(r.token);
        navigate(safeNext(h.get("next")) ?? "/app", { replace: true });
      })
      .catch((e) => {
        setError(e instanceof ApiError ? MESSAGES[e.code] ?? MESSAGES.failed : "Couldn't reach the server.");
        setBusy(false);
      });
  }, [navigate]);

  const startParams = () => {
    const q = new URLSearchParams({ from: mode === "signup" ? "/signup" : "/login", tz: Intl.DateTimeFormat().resolvedOptions().timeZone });
    const next = safeNext(params.get("next"));
    if (next) q.set("next", next);
    return q;
  };
  const startUrl = (p: "google" | "apple") => `/api/auth/${p}/start?${startParams()}`;
  // The Mac app: sign in in the browser, which comes back to /app/auth.
  const [handoff, setHandoff] = useState(false);
  const onProvider = desktop
    ? (p: "google" | "apple") => (e: React.MouseEvent) => {
        e.preventDefault();
        setError("");
        setHandoff(true);
        void startAppSignIn(p, startParams());
      }
    : undefined;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const r =
        mode === "signup"
          ? await api.signup({ ...form, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone })
          : await api.login({ email: form.email, password: form.password });
      setToken(r.token);
      // A new account is asked to connect a model there; bots can't run without one.
      navigate(safeNext(params.get("next")) ?? "/app", { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? MESSAGES[err.code] ?? err.detail ?? err.code : "Couldn't reach the server.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="relative isolate flex min-h-full items-center justify-center overflow-hidden px-4 pt-[calc(env(safe-area-inset-top)+3rem)] pb-[calc(env(safe-area-inset-bottom)+8rem)] sm:py-12">
      <div className="pointer-events-none absolute inset-0 -z-10 bg-background">
        {/* Two cloud characters peeking out from behind the card.
            They float and blink on their own, and their eyes follow the pointer when it's over them. */}
        {/* Phones: one peeks over the card's top corner, the other sits in the space below it. */}
        <div className="pointer-events-auto absolute top-[3%] left-[2%] w-[140px] sm:top-[14%] sm:left-[calc(50%-340px)] sm:w-[230px]">
          <FrostCloud background={false} color="orange" label="A frosted cloud with eyes, peeking out from behind the sign-in card" />
        </div>
        <div className="pointer-events-auto absolute right-[4%] bottom-[3%] w-[120px] sm:right-[calc(50%-310px)] sm:bottom-[16%] sm:w-[180px]">
          <GlowCloud background={false} color="blue" label="A glowing blue cloud with eyes, peeking out from behind the sign-in card" />
        </div>
      </div>

      <motion.div initial={{ opacity: 0, y: 20, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={morphSpring} className="w-full max-w-[420px]">
        <div className="rounded-3xl bg-card px-7 pt-9 pb-7 ring-1 ring-border sm:px-9">
          <div className="relative flex flex-col items-center text-center">
            {/* The Mac app has no marketing page: its logo goes back to the welcome screen. */}
            <Link to={desktop ? `/welcome${location.search}` : "/"} aria-label="shipwith home">
              <motion.span whileHover={{ scale: 1.04 }} transition={liquidSpring} className="inline-block">
                <Logo size={72} />
              </motion.span>
            </Link>
            <h1 className="mt-6 text-display-md font-medium">{mode === "signup" ? "Hire your first bot" : "Sign in to shipwith"}</h1>
            <p className="mt-2 text-[15px] text-muted-foreground">{mode === "signup" ? "It gets a cloud computer to work on, plus its own memory and schedule." : "Your bots kept working while you were away."}</p>
          </div>
          {(providers.apple || providers.google) && (
            <div className="relative mt-8 flex flex-col gap-3">
              {providers.apple && (
                <ProviderLink href={startUrl("apple")} leaving={leaving} onLeave={setLeaving} onOpen={onProvider?.("apple")} className="btn-ink">
                  <AppleLogo />
                  Continue with Apple
                </ProviderLink>
              )}
              {providers.google && (
                <ProviderLink href={startUrl("google")} leaving={leaving} onLeave={setLeaving} onOpen={onProvider?.("google")} className="btn-glass">
                  <GoogleLogo />
                  Continue with Google
                </ProviderLink>
              )}
              {handoff && (
                <p role="status" className="text-center text-[14px] text-muted-foreground">
                  Finish signing in in your browser. You'll come straight back here.
                </p>
              )}
              <div className="mt-3 flex items-center gap-3 text-[13px] text-tertiary" aria-hidden>
                <span className="h-px flex-1 bg-border" />
                or
                <span className="h-px flex-1 bg-border" />
              </div>
            </div>
          )}
          <form onSubmit={submit} className={`relative ${providers.apple || providers.google ? "mt-3" : "mt-8"}`}>
            <div className="grouped bg-muted inset-ring inset-ring-border">
              {mode === "signup" && (
                <input className="h-12 w-full bg-transparent px-4 text-[17px] tracking-[-0.02em] outline-none placeholder:text-tertiary" aria-label="Name" placeholder="Name" autoComplete="name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              )}
              <input className="h-12 w-full bg-transparent px-4 text-[17px] tracking-[-0.02em] outline-none placeholder:text-tertiary" type="email" aria-label="Email" placeholder="Email" autoComplete="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
              <input className="h-12 w-full bg-transparent px-4 text-[17px] tracking-[-0.02em] outline-none placeholder:text-tertiary" type="password" aria-label="Password" placeholder="Password" autoComplete={mode === "signup" ? "new-password" : "current-password"} required value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
            </div>
            {error && (
              <motion.p initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} role="alert" className="mt-3 px-1 text-[14px] text-destructive">
                {error}
              </motion.p>
            )}
            <LiquidButton type="submit" disabled={busy} className="btn-primary mt-5 h-[50px] w-full text-[17px]">
              {busy ? "One moment…" : mode === "signup" ? "Create account" : "Continue"}
            </LiquidButton>
          </form>
          <p className="relative mt-6 text-center text-[15px] text-muted-foreground">
            {mode === "signup" ? "Already have an account? " : "New to shipwith? "}
            <Link className="font-medium text-foreground underline decoration-tertiary underline-offset-4 hover:decoration-foreground" to={mode === "signup" ? `/login${location.search}` : `/signup${location.search}`}>
              {mode === "signup" ? "Sign in" : "Create one"}
            </Link>
          </p>
        </div>
        <div className="mt-6 flex items-center justify-center gap-2 text-[13px] text-foreground-2">
          <span className="flex -space-x-2">
            {["⛵", "🦉", "🦖"].map((e) => (
              <span key={e} className="rounded-full ring-2 ring-background"><Avatar emoji={e} size={24} /></span>
            ))}
          </span>
          Your Primary bot is ready the moment you sign up.
        </div>
      </motion.div>
    </div>
  );
}
