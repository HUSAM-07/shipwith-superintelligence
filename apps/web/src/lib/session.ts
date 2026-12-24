// One signed-in account per page load. Signing out, an expired session, or another tab signing in
// as someone else reloads the page, so nothing of the old account (the store, open requests, the
// socket, any view's own state) outlives it. What the browser keeps of the account goes too.
import { getToken, setToken, TOKEN_KEY } from "./api";
import { shareAccount } from "./desktop";

/** Kept by the browser but about the account: messages not sent yet, its terminal, its previews. */
export const UNSENT_KEY = "shipwith.unsent";
const ACCOUNT_KEYS = [UNSENT_KEY, "shipwith.terminal", "shipwith.preview.recent"];

/** The token this page loaded its data with. */
let current: string | null = null;

/** In an object so tests can watch it (a real navigation would end them). */
export const page = { go: (url: string) => location.replace(url) };

export function clearAccountStorage(): void {
  for (const store of [() => localStorage, () => sessionStorage])
    for (const key of ACCOUNT_KEYS) {
      try {
        store().removeItem(key);
      } catch {
        // storage unavailable: nothing was kept
      }
    }
}

export function endSession(signIn: string): void {
  setToken(null);
  shareAccount(null);
  current = null;
  clearAccountStorage();
  page.go(signIn);
}

/** Marks this page as the current token's. False: it already shows another account, and is being reloaded. */
export function claimSession(): boolean {
  const token = getToken();
  if (current && token !== current) {
    clearAccountStorage();
    page.go("/app");
    return false;
  }
  current = token;
  return true;
}

/** Follows sign-ins and sign-outs in other tabs. */
export function watchSession(signIn: string): () => void {
  const onStorage = (e: StorageEvent) => {
    // A null key: the browser's storage was cleared.
    if ((e.key !== TOKEN_KEY && e.key !== null) || !current || getToken() === current) return;
    if (getToken()) claimSession();
    else endSession(signIn);
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}
