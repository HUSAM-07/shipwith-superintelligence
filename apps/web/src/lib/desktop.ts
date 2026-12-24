// The Mac app (apps/desktop) puts `window.shipwithDesktop` on this page; in a browser it's absent.
// Everything here is a no-op there.
import { useEffect, useRef, useState, type RefObject } from "react";
import { getToastCategories } from "./notifyPrefs";
import type { DesktopPreviewEvent, DesktopRect, ShipwithDesktop } from "@shipwith/core";

declare global {
  interface Window {
    shipwithDesktop?: ShipwithDesktop;
  }
}

export const desktop: ShipwithDesktop | undefined = typeof window === "undefined" ? undefined : window.shipwithDesktop;

/** Where signing in starts: the Mac app's welcome screen, or the login page in a browser. */
export const SIGN_IN = desktop ? "/welcome" : "/login";

const SIGN_IN_VERIFIER = "shipwith:app-signin-verifier";
const b64url = (bytes: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/**
 * Google and Apple sign-in from the Mac app. Google refuses sign-in inside an app's own window, so
 * it runs in the user's browser, which hands a login code back through the app's URL scheme to
 * /app/auth. The code only redeems with this window's verifier (PKCE), kept in localStorage since
 * the link may reopen the window.
 */
export async function startAppSignIn(provider: "google" | "apple", params: URLSearchParams): Promise<void> {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  try {
    localStorage.setItem(SIGN_IN_VERIFIER, verifier);
  } catch {
    // no storage: the code can't be redeemed, and the sign-in page says so
  }
  const q = new URLSearchParams(params);
  q.set("app", import.meta.env.DEV ? "shipwith-dev" : "shipwith");
  q.set("challenge", challenge);
  // The Mac app opens window.open URLs in the default browser.
  window.open(`${location.origin}/api/auth/${provider}/start?${q}`, "_blank");
}

/** The verifier saved by startAppSignIn, removed as it's read (login codes are single-use). */
export function takeAppSignInVerifier(): string | undefined {
  try {
    const v = localStorage.getItem(SIGN_IN_VERIFIER);
    localStorage.removeItem(SIGN_IN_VERIFIER);
    return v ?? undefined;
  } catch {
    return undefined;
  }
}

/** The Mac app's download (the server redirects to the newest DMG in the update feed). */
export const MAC_DOWNLOAD = "/download/mac";

/**
 * The download for this Mac: Intel where the browser says so (only Chromium does), else Apple
 * silicon. Safari reports Intel on every Mac, so its user agent can't be trusted for this.
 */
export function useMacDownload(): string {
  const [href, setHref] = useState(MAC_DOWNLOAD);
  useEffect(() => {
    const ua = (navigator as Navigator & { userAgentData?: { getHighEntropyValues(h: string[]): Promise<{ architecture?: string }> } }).userAgentData;
    ua?.getHighEntropyValues(["architecture"]).then(
      ({ architecture }) => architecture === "x86" && setHref(`${MAC_DOWNLOAD}?arch=x64`),
      () => {},
    );
  }, []);
  return href;
}

/** Marks the page for the Mac app's window chrome ([data-desktop] in index.css): a drag strip and room for the traffic lights. */
export function initDesktop(): void {
  if (!desktop) return;
  document.documentElement.dataset.desktop = desktop.platform;
  const strip = document.createElement("div");
  strip.className = "desktop-titlebar";
  strip.setAttribute("aria-hidden", "true");
  document.body.prepend(strip);
  // Until it loads the app keeps the window, which is the safe answer.
  void import("./letGo");
}

/** Tells the Mac app who is signed in and what to notify about, so it can without its window (null: signed out). */
export function shareAccount(token: string | null): void {
  desktop?.account?.set(token ? { token, alerts: getToastCategories() } : null);
}

const DECLINED_KEY = "shipwith.desktop.runnerDeclined";

export function runnerDeclined(): boolean {
  try {
    return localStorage.getItem(DECLINED_KEY) === "1";
  } catch {
    return false;
  }
}

export function declineRunner(): void {
  try {
    localStorage.setItem(DECLINED_KEY, "1");
  } catch {
    // storage unavailable: ask again next time
  }
}

const rectOf = (el: HTMLElement): DesktopRect => {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, width: r.width, height: r.height };
};

/**
 * A local preview (a dev server on this Mac) drawn by the Mac app as a native view over `ref`'s
 * box, kept in place as the box moves or resizes. Returns the preview's id and its latest events;
 * null id in a browser or before it opens.
 */
export function useDesktopPreview(ref: RefObject<HTMLElement | null>, url: string | null) {
  const [id, setId] = useState<string | null>(null);
  const [last, setLast] = useState<DesktopPreviewEvent | null>(null);
  const idRef = useRef<string | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!desktop || !url || !el) return;
    let cancelled = false;
    let frame = 0;
    const sync = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => idRef.current && desktop!.preview.setBounds(idRef.current, rectOf(el)));
    };
    const observer = new ResizeObserver(sync);
    const off = desktop.preview.onEvent((e) => e.id === idRef.current && setLast(e));
    desktop.preview.open({ url, bounds: rectOf(el) }).then(
      (opened) => {
        if (cancelled) return desktop!.preview.close(opened);
        idRef.current = opened;
        setId(opened);
        observer.observe(el);
        window.addEventListener("resize", sync);
        window.addEventListener("scroll", sync, true);
      },
      (err: Error) => setLast({ type: "failed", id: "", url, error: err.message }),
    );
    return () => {
      cancelled = true;
      off();
      observer.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", sync);
      window.removeEventListener("scroll", sync, true);
      if (idRef.current) desktop!.preview.close(idRef.current);
      idRef.current = null;
      setId(null);
    };
  }, [ref, url]);

  return { id, last };
}
