# shipwith for Mac (`apps/desktop`)

An Electron shell around app.shipwith.si that makes this Mac an always-on runner: sign in once,
say yes to "Use this Mac for your agents?", and the menu bar keeps the runner online with your own
`claude`, `codex` and other CLIs, even with the window closed. Design: `docs/plans/next-phase/05-desktop.md`.

```
src/main.ts        lifecycle, single instance, shipwith:// links, runner child, quit ordering, --smoke-test
src/window.ts      the window (hiddenInset title bar), navigation lock, offline page
src/window-life.ts lets a closed window go after 5 minutes, unless its page says something would be lost
src/preload.ts     window.shipwithDesktop (sandboxed, bundled to one file; typed in @shipwith/core desktop.ts)
src/ipc.ts         handlers; each checks the sender frame's origin and validates arguments
src/origin.ts      pure URL rules: trusted sender, navigation, previews, deep links, Terminal commands
src/runner.ts      supervisor: readiness = socket connected, restart backoff 0.5-10 s, SIGTERM + 5 s grace
src/pairing.ts     runner credential in userData, encrypted with safeStorage (Keychain); prefs
src/shell-env.ts   login-shell PATH and friends between markers, launchctl fallback
src/env-cache.ts   what the shell said last time, so the runner starts without waiting for it
src/preview.ts     localhost previews in WebContentsViews on a persist:preview session
src/account.ts     the signed-in person's own connection: approvals, notifications, who can be messaged
src/notify.ts      macOS notifications; an approval shown in full can be answered there
src/quick.ts       the quick message box (Control+Option+Space), a local page in assets/quick
src/tray.ts        menu bar item: status, approvals, pause, updates, launch at login, quit
src/updates.ts     electron-updater against dl.shipwith.si/desktop (generic provider)
```

The runner is the CLI's own: `apps/cli` builds `dist/runner.mjs`, which the app copies to `runner/`
(unpacked beside the asar) and runs with its own binary as Node (`ELECTRON_RUN_AS_NODE=1`). The
secret goes to it as JSON on fd 3; status comes back over the IPC channel. The child leads its own
process group, so stopping it also stops the agents it started; if the app dies, the child exits
when its IPC channel closes.

## Develop

Needs the web dev server (`:5173`) and the local Worker (`:8787`):

```bash
pnpm --filter @shipwith/server dev
```

```bash
pnpm --filter @shipwith/web dev
```

```bash
pnpm --filter @shipwith/desktop dev
```

`dev` builds the CLI's runner, then rebuilds main and preload on change and restarts Electron.
Dev uses its own profile (`~/Library/Application Support/shipwith-dev`), logs
(`~/Library/Logs/shipwith-dev`) and scheme (`shipwith-dev://`), so it runs next to the installed
app. `SHIPWITH_APP_URL` and `SHIPWITH_API_URL` point it elsewhere;
`SHIPWITH_REMOTE_DEBUGGING_PORT=9223` opens the window to DevTools-protocol scripts.

```bash
pnpm --filter @shipwith/desktop test
```

## Without the window

The web app hands its sign-in to the app (`shipwithDesktop.account.set`), which keeps it encrypted
with a Keychain key, like the runner's secret, and holds its own connection. So these work from login on, with no
window: notifications for the categories chosen in Settings, approvals in the menu bar (with a count
beside the icon), and Control+Option+Space to message an agent from any app. Signing out, or the
server refusing the token, ends all three.

**Allow** is only offered in a menu or notification when everything the agent asked for fits there
(`src/approvals.ts`). Otherwise it says to review it in shipwith.

## Light when it isn't in use

- Opened by macOS at login, it starts in the menu bar: no window until you ask for one.
- A closed window hides at once and is let go after 5 minutes, which ends the web page's process. It
  reopens on the same page with drafts intact. The page is asked first (`apps/web/src/lib/letGo.ts`): an
  upload, an open terminal, a dialog or a half-filled form keeps it.
- After a sleep the runner checks its connection at once instead of waiting for a timeout, and while
  an agent is working the Mac doesn't fall asleep by itself.

`scripts/measure.mjs <app binary>` reports how fast a build opens and its memory with the window open
and closed. `.github/workflows/measure-desktop.yml` runs it on a Mac for the published app and for
the change, on every pull request that touches the app.

0.2.0 beside 0.1.3 on an Intel Mac, signed out, the middle of three launches after a first one:

| | 0.1.3 | 0.2.0 |
|---|---|---|
| Open | 2.0 s | 1.6 s |
| Memory, window closed | 100 MB | 71 MB |
| Memory, window open | 108 MB | 134 MB |

The increase with the window open is unexplained. It's spread over every process, Chromium's own
network process included, and 0.1.3 was the signed release while 0.2.0 was an unsigned build, so
compare two signed builds before drawing conclusions from it.

## Build a DMG on this Mac

```bash
pnpm --filter shipwith build && pnpm --filter @shipwith/desktop dist
```

`release/shipwith-<version>-arm64.dmg` (and the zip and `latest-mac.yml` the updater uses). Without
a Developer ID it is signed ad hoc, so it runs on the Mac that built it; another Mac's Gatekeeper
refuses it (right-click → Open, or `xattr -dr com.apple.quarantine`). `--smoke-test` exits 0 once
the window has shown and a runner child is alive:

```bash
"release/mac-arm64/shipwith.app/Contents/MacOS/shipwith" --smoke-test
```

Icons, the menu bar template image and the DMG background come from `scripts/brand-assets.mjs`
(`build/icon.icns` keeps the pre-Tahoe 100/1024 inset).

## Release

Push a tag `desktop-v<version>` matching `package.json`; `.github/workflows/release-desktop.yml`
builds arm64 and x64, smoke-tests both, and, only when signed, merges the two manifests and uploads
to R2 (builds first, `latest-mac.yml` last). Unsigned runs keep their DMGs as workflow artifacts:
Squirrel.Mac can't update an unsigned app.

### Apple setup for signing (open question O2)

1. Join the Apple Developer Program ($99/year). An organization account needs a D-U-N-S number and
   shows the company name in Gatekeeper; an individual one shows yours.
2. Create a **Developer ID Application** certificate (only the Account Holder can): Xcode →
   Settings → Accounts → Manage Certificates → + → Developer ID Application.
3. In Keychain Access, export that certificate with its private key as a `.p12` with a password.
4. App Store Connect → Users and Access → Integrations → App Store Connect API → Team Keys →
   generate a key with the Developer role. Download `AuthKey_<id>.p8` (only offered once) and note
   the Key ID and Issuer ID.
5. Add GitHub repository secrets: `CSC_LINK` (`base64 -i cert.p12`), `CSC_KEY_PASSWORD`,
   `APPLE_API_KEY` (the .p8 file's contents), `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`.
6. No App ID registration or provisioning profile is needed: Developer ID apps outside the App
   Store with these (non-restricted) entitlements don't use one.

### R2 feed (dl.shipwith.si)

The bucket `shipwith-downloads` serves `https://dl.shipwith.si` (custom domain, TLS 1.2+, no
listing). Releases go under `desktop/`; `latest-mac.yml` is uploaded with `Cache-Control: no-cache`
so clients see a release the moment it exists, and builds have versioned names, so they cache.

To publish, add GitHub repository secrets (Settings → Secrets and variables → Actions):

- `R2_ACCOUNT_ID`: the Cloudflare account ID (the same value as `CLOUDFLARE_ACCOUNT_ID`).
- `R2_BUCKET`: `shipwith-downloads`.
- `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`: from an R2 API token (R2 → Manage API tokens →
  Create Account API token) with **Object Read & Write**, applied to **shipwith-downloads only**.
  Cloudflare shows the secret once.

Nothing uploads until the app is signed (see above): an unsigned app can't install updates.
