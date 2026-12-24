// Which URLs the app trusts, opens, previews or hands to the browser. Pure functions (no Electron),
// so the rules are unit-tested.

/** Sign-in pages the web app sends the window to; they come straight back to the app's origin. */
const SIGN_IN_ORIGINS = new Set(["https://accounts.google.com", "https://appleid.apple.com"]);

function parse(url: string | undefined | null, base?: string): URL | null {
  if (!url) return null;
  try {
    return new URL(url, base);
  } catch {
    return null;
  }
}

/** True only for a frame on exactly the app's origin (scheme, host and port). IPC handlers check this. */
export function isTrustedSender(frameUrl: string | undefined | null, appOrigin: string): boolean {
  const u = parse(frameUrl);
  return !!u && u.origin !== "null" && u.origin === appOrigin;
}

/** Where the main window may go itself: the app, and the sign-in pages that return to it. */
export function canNavigate(url: string, appOrigin: string): boolean {
  const u = parse(url);
  return !!u && (u.origin === appOrigin || SIGN_IN_ORIGINS.has(u.origin));
}

/** Links that leave the app open in the default browser (or mail app); anything else is dropped. */
export function isExternalUrl(url: string): boolean {
  const u = parse(url);
  return !!u && (u.protocol === "https:" || u.protocol === "http:" || u.protocol === "mailto:");
}

/** A dev server on this Mac: plain http to localhost, 127.0.0.1 or [::1], any port. */
export function isPreviewUrl(url: string): boolean {
  const u = parse(url);
  return !!u && u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]") && !u.username && !u.password;
}

/**
 * `shipwith://app/<path>` → the same path in the web app. Anything else (another host, a different
 * scheme) is not ours and maps to null.
 */
export function deepLinkTarget(link: string, scheme: string, appUrl: string): string | null {
  const u = parse(link);
  if (!u || u.protocol !== `${scheme}:` || u.hostname !== "app") return null;
  const target = new URL(`/app${u.pathname === "/" ? "" : u.pathname}${u.search}${u.hash}`, appUrl);
  return target.origin === new URL(appUrl).origin ? target.toString() : null;
}

/** An in-app path from the server (a notification's link) as a path in the app, or null if it leads anywhere else. */
export function appPath(link: string, appUrl: string): string | null {
  const u = parse(link, appUrl);
  return u && u.origin === new URL(appUrl).origin && /^\/app(\/|$)/.test(u.pathname) ? `${u.pathname}${u.search}${u.hash}` : null;
}

/**
 * Commands the web app may open in Terminal: an agent CLI or shipwith with plain arguments (sign-in
 * and setup). No shell syntax, so a page can't smuggle `; curl … | sh` through it.
 */
export function isAllowedTerminalCommand(command: string): boolean {
  return command.length <= 200 && /^(claude|codex|cursor-agent|opencode|gemini|shipwith|npx shipwith(@latest)?)( [\w@.:/=,+-]+)*$/.test(command);
}
