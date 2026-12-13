import type { Context, Next } from "hono";
import { b64url, decryptJson, encryptJson, hashPassword, randomCode, randomToken, sha256, timingSafeEqual, verifyPassword } from "./crypto";
import type { AccountRow, Env } from "./env";
import { id as newId } from "@shipwith/core";

export type AppEnv = { Bindings: Env; Variables: { account: AccountRow } };

/** A null password makes a Google / Apple-only account: "!" never verifies, so password login stays closed. */
export async function createAccount(env: Env, email: string, password: string | null, name: string): Promise<AccountRow> {
  // Only a provider sign-in (null password) has proved the email; a password signup hasn't.
  const acct: AccountRow = { id: newId("acct"), email: email.toLowerCase().trim(), name: name.trim(), settings: "{}", created_at: Date.now(), email_verified: password === null ? 1 : 0 };
  await env.DB.prepare(`INSERT INTO accounts (id, email, name, password_hash, settings, created_at, email_verified) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .bind(acct.id, acct.email, acct.name, password === null ? "!" : await hashPassword(password), acct.settings, acct.created_at, acct.email_verified)
    .run();
  return acct;
}

export async function login(env: Env, email: string, password: string): Promise<AccountRow | null> {
  const row = await env.DB.prepare(`SELECT * FROM accounts WHERE email = ?`).bind(email.toLowerCase().trim()).first<AccountRow & { password_hash: string }>();
  if (!row || !(await verifyPassword(password, row.password_hash))) return null;
  const { password_hash: _ph, ...acct } = row;
  return acct;
}

export async function issueToken(env: Env, accountId: string, kind: "web" | "cli" | "api", label = ""): Promise<string> {
  const token = `drk_${randomToken(32)}`;
  const ttl = kind === "web" ? 30 * 86400_000 : kind === "cli" ? 180 * 86400_000 : null;
  await env.DB.prepare(`INSERT INTO tokens (hash, account_id, kind, label, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)`)
    .bind(await sha256(token), accountId, kind, label, Date.now(), ttl ? Date.now() + ttl : null)
    .run();
  return token;
}

export async function revokeToken(env: Env, token: string): Promise<void> {
  await env.DB.prepare(`DELETE FROM tokens WHERE hash = ?`).bind(await sha256(token)).run();
}

export async function accountForToken(env: Env, token: string | null | undefined): Promise<AccountRow | null> {
  if (!token || !token.startsWith("drk_")) return null;
  const hash = await sha256(token);
  const row = await env.DB.prepare(
    `SELECT a.id, a.email, a.name, a.settings, a.created_at, a.email_verified, t.expires_at FROM tokens t JOIN accounts a ON a.id = t.account_id WHERE t.hash = ?`,
  )
    .bind(hash)
    .first<AccountRow & { expires_at: number | null }>();
  if (!row) return null;
  if (row.expires_at && row.expires_at < Date.now()) return null;
  const { expires_at: _e, ...acct } = row;
  return acct;
}

/** The bearer token, from the Authorization header only: tokens in URLs end up in logs. */
export function bearer(c: Context): string | null {
  const h = c.req.header("authorization");
  return h?.startsWith("Bearer ") ? h.slice(7).trim() : null;
}

/** True when `key` is over its limit (and the binding exists; tests without one aren't limited). */
export async function overLimit(limiter: RateLimit | undefined, key: string): Promise<boolean> {
  if (!limiter) return false;
  try {
    return !(await limiter.limit({ key })).success;
  } catch (err) {
    console.warn("rate limiter unavailable", err); // the limiter being down must not take the API with it
    return false;
  }
}

export const tooMany = (c: Context) => c.json({ error: "rate_limited", detail: "Too many requests. Try again in a minute." }, 429, { "retry-after": "60" });

export async function requireAuth(c: Context<AppEnv>, next: Next) {
  const acct = await accountForToken(c.env, bearer(c));
  if (!acct) return c.json({ error: "unauthorized" }, 401);
  if (await overLimit(c.env.API_LIMIT, `acct:${acct.id}`)) return tooMany(c);
  c.set("account", acct);
  await next();
}

// ------------------------------------------------------------- CLI device login

/** Who's asking: the terminal reports its host and platform; Cloudflare adds the IP and place. */
export interface CliRequester {
  host: string;
  platform: string;
  ip: string;
  location: string;
}

export async function startCliLogin(env: Env, who: CliRequester): Promise<{ code: string; pollSecret: string; expiresAt: number }> {
  const code = `${randomCode(4)}-${randomCode(4)}`;
  const pollSecret = randomToken(24);
  const expiresAt = Date.now() + 10 * 60_000;
  await env.DB.prepare(`INSERT INTO cli_logins (code, poll_secret, created_at, expires_at, host, platform, ip, location) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(code, pollSecret, Date.now(), expiresAt, who.host.slice(0, 80), who.platform.slice(0, 40), who.ip.slice(0, 64), who.location.slice(0, 80))
    .run();
  return { code, pollSecret, expiresAt };
}

/** What the approval page shows before you approve: which terminal, from where, how long ago. */
export async function cliLoginRequest(env: Env, code: string): Promise<(CliRequester & { createdAt: number }) | null> {
  const row = await env.DB.prepare(`SELECT host, platform, ip, location, created_at FROM cli_logins WHERE code = ? AND expires_at > ? AND account_id IS NULL AND denied = 0`)
    .bind(code.toUpperCase(), Date.now())
    .first<{ host: string; platform: string; ip: string; location: string; created_at: number }>();
  return row ? { host: row.host, platform: row.platform, ip: row.ip, location: row.location, createdAt: row.created_at } : null;
}

export async function approveCliLogin(env: Env, code: string, accountId: string): Promise<boolean> {
  const row = await env.DB.prepare(`SELECT * FROM cli_logins WHERE code = ? AND expires_at > ? AND account_id IS NULL AND denied = 0`).bind(code.toUpperCase(), Date.now()).first<{ host: string }>();
  if (!row) return false;
  const token = await issueToken(env, accountId, "cli", `shipwith cli${row.host ? ` on ${row.host}` : ""}`.slice(0, 60));
  // Held encrypted until the terminal collects it (at most 10 minutes), then deleted.
  await env.DB.prepare(`UPDATE cli_logins SET account_id = ?, token = ? WHERE code = ?`).bind(accountId, await encryptJson(env.ENCRYPTION_KEY, token), code.toUpperCase()).run();
  return true;
}

export async function denyCliLogin(env: Env, code: string): Promise<boolean> {
  const res = await env.DB.prepare(`UPDATE cli_logins SET denied = 1 WHERE code = ? AND account_id IS NULL AND expires_at > ?`).bind(code.toUpperCase(), Date.now()).run();
  return !!res.meta.changes;
}

export async function pollCliLogin(env: Env, code: string, pollSecret: string): Promise<{ status: "pending" | "approved" | "expired" | "denied"; token?: string }> {
  const row = await env.DB.prepare(`SELECT * FROM cli_logins WHERE code = ?`).bind(code.toUpperCase()).first<{ code: string; poll_secret: string; token: string | null; expires_at: number; denied: number }>();
  // The poll secret proves this is the terminal that started the login (compared in constant time).
  if (!row || !timingSafeEqual(row.poll_secret, pollSecret) || row.expires_at < Date.now()) return { status: "expired" };
  if (row.denied) {
    await env.DB.prepare(`DELETE FROM cli_logins WHERE code = ?`).bind(row.code).run();
    return { status: "denied" };
  }
  if (!row.token) return { status: "pending" };
  // One-shot: hand the token over and forget it.
  await env.DB.prepare(`DELETE FROM cli_logins WHERE code = ?`).bind(row.code).run();
  return { status: "approved", token: await decryptJson<string>(env.ENCRYPTION_KEY, row.token) };
}

// ------------------------------------------------------------- Google / Apple sign-in

export interface ProviderProfile {
  provider: "google" | "apple";
  /** The provider's stable user id (id_token `sub`). */
  subject: string;
  /** Verified, lowercased. For Apple it may be a Hide My Email relay address. */
  email: string;
  name: string;
  relay?: boolean;
}

const ACCOUNT_COLS = `a.id, a.email, a.name, a.settings, a.created_at, a.email_verified`;

/**
 * The account a provider identity signs in to: the one it's already linked to (so an email
 * change at the provider doesn't matter), else the account with the same verified email, which
 * gets linked. Null means a new account is needed (see linkIdentity).
 */
export async function accountForIdentity(env: Env, p: ProviderProfile): Promise<AccountRow | null> {
  const linked = await env.DB.prepare(`SELECT ${ACCOUNT_COLS}, i.email AS identity_email FROM identities i JOIN accounts a ON a.id = i.account_id WHERE i.provider = ? AND i.subject = ?`)
    .bind(p.provider, p.subject)
    .first<AccountRow & { identity_email: string }>();
  if (linked) {
    const { identity_email, ...acct } = linked;
    if (identity_email !== p.email) await env.DB.prepare(`UPDATE identities SET email = ? WHERE provider = ? AND subject = ?`).bind(p.email, p.provider, p.subject).run();
    if (!acct.email_verified && acct.email === p.email.toLowerCase()) {
      await env.DB.prepare(`UPDATE accounts SET email_verified = 1 WHERE id = ?`).bind(acct.id).run();
      return { ...acct, email_verified: 1 };
    }
    return acct;
  }
  const byEmail = await env.DB.prepare(`SELECT ${ACCOUNT_COLS} FROM accounts a WHERE a.email = ?`).bind(p.email).first<AccountRow>();
  if (!byEmail) return null;
  if (!byEmail.email_verified) await takeOverUnverified(env, byEmail.id);
  await linkIdentity(env, byEmail.id, p);
  return { ...byEmail, email_verified: 1 };
}

/**
 * The provider just proved this email belongs to the person signing in, but the account was made
 * with a password nobody verified, so whoever set it may be someone else (account pre-hijacking:
 * sign up with a victim's email, wait for them to arrive through Google). Shut every door the
 * password holder could still use: the password, every token and pending login, CLI logins,
 * runners, and the chat links that would deliver this account's messages to their chats.
 */
export async function takeOverUnverified(env: Env, accountId: string): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(`UPDATE accounts SET password_hash = '!', email_verified = 1 WHERE id = ?`).bind(accountId),
    env.DB.prepare(`DELETE FROM tokens WHERE account_id = ?`).bind(accountId),
    env.DB.prepare(`DELETE FROM login_codes WHERE account_id = ?`).bind(accountId),
    env.DB.prepare(`DELETE FROM cli_logins WHERE account_id = ?`).bind(accountId),
    env.DB.prepare(`DELETE FROM runner_credentials WHERE account_id = ?`).bind(accountId),
    env.DB.prepare(`DELETE FROM links WHERE account_id = ?`).bind(accountId),
    env.DB.prepare(`DELETE FROM link_codes WHERE account_id = ?`).bind(accountId),
  ]);
}

export async function linkIdentity(env: Env, accountId: string, p: ProviderProfile): Promise<void> {
  await env.DB.prepare(`INSERT OR IGNORE INTO identities (provider, subject, account_id, email, created_at) VALUES (?, ?, ?, ?, ?)`)
    .bind(p.provider, p.subject, accountId, p.email, Date.now())
    .run();
  // A provider identity on the account's own email proves the signed-in user owns it.
  await env.DB.prepare(`UPDATE accounts SET email_verified = 1 WHERE id = ? AND email = ?`).bind(accountId, p.email.toLowerCase()).run();
}

export interface IdentityRow {
  provider: "google" | "apple";
  subject: string;
  email: string;
  created_at: number;
}

export async function listIdentities(env: Env, accountId: string): Promise<IdentityRow[]> {
  const r = await env.DB.prepare(`SELECT provider, subject, email, created_at FROM identities WHERE account_id = ? ORDER BY created_at`).bind(accountId).all<IdentityRow>();
  return r.results ?? [];
}

/** How many ways an account can sign in: its password (if it has one) plus each linked identity. */
export async function signInMethods(env: Env, accountId: string): Promise<{ password: boolean; identities: number }> {
  const row = await env.DB.prepare(`SELECT a.password_hash != '!' AS password, (SELECT COUNT(*) FROM identities i WHERE i.account_id = a.id) AS identities FROM accounts a WHERE a.id = ?`)
    .bind(accountId)
    .first<{ password: number; identities: number }>();
  return { password: !!row?.password, identities: row?.identities ?? 0 };
}

export type LinkResult = "linked" | "moved" | { error: "already_linked"; movable: boolean; otherEmail: string };

/**
 * Connects a provider identity to a signed-in account (Settings). If it already belongs to another
 * account, it moves only when that's the other account's only way in (so whoever controls this
 * provider account is the only person who could reach it) and the user confirmed the move. The
 * other account stays as it is, minus its way in.
 */
export async function linkIdentityTo(env: Env, accountId: string, p: ProviderProfile, move: boolean): Promise<LinkResult> {
  const owner = await env.DB.prepare(`SELECT i.account_id, a.email FROM identities i JOIN accounts a ON a.id = i.account_id WHERE i.provider = ? AND i.subject = ?`)
    .bind(p.provider, p.subject)
    .first<{ account_id: string; email: string }>();
  if (!owner) {
    await linkIdentity(env, accountId, p);
    return "linked";
  }
  if (owner.account_id === accountId) {
    await env.DB.prepare(`UPDATE identities SET email = ? WHERE provider = ? AND subject = ?`).bind(p.email, p.provider, p.subject).run();
    return "linked";
  }
  const other = await signInMethods(env, owner.account_id);
  const movable = !other.password && other.identities === 1;
  if (!move || !movable) return { error: "already_linked", movable, otherEmail: owner.email };
  await env.DB.prepare(`UPDATE identities SET account_id = ?, email = ? WHERE provider = ? AND subject = ?`).bind(accountId, p.email, p.provider, p.subject).run();
  await env.DB.prepare(`DELETE FROM tokens WHERE account_id = ?`).bind(owner.account_id).run();
  return "moved";
}

/** Disconnects an identity, unless it's the account's last way to sign in. */
export async function unlinkIdentity(env: Env, accountId: string, provider: string, subject: string): Promise<"ok" | "not_found" | "last_sign_in_method"> {
  const row = await env.DB.prepare(`SELECT 1 FROM identities WHERE account_id = ? AND provider = ? AND subject = ?`).bind(accountId, provider, subject).first();
  if (!row) return "not_found";
  const m = await signInMethods(env, accountId);
  if (!m.password && m.identities <= 1) return "last_sign_in_method";
  await env.DB.prepare(`DELETE FROM identities WHERE account_id = ? AND provider = ? AND subject = ?`).bind(accountId, provider, subject).run();
  return "ok";
}

/**
 * Hands a finished provider sign-in to the web app without putting a session token in a URL:
 * the callback redirects with this code in the fragment and the SPA redeems it once.
 */
export async function createLoginCode(env: Env, accountId: string, created: boolean, challenge: string | null = null): Promise<string> {
  const code = randomToken(24);
  await env.DB.prepare(`INSERT INTO login_codes (hash, account_id, created, created_at, expires_at, challenge) VALUES (?, ?, ?, ?, ?, ?)`)
    .bind(await sha256(code), accountId, created ? 1 : 0, Date.now(), Date.now() + 2 * 60_000, challenge)
    .run();
  return code;
}

/** The S256 PKCE challenge for a verifier: base64url(SHA-256(verifier)). */
export async function pkceChallenge(verifier: string): Promise<string> {
  return b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
}

/**
 * One-shot: the row is deleted as it's read, so a code works at most once. A code from a Mac app
 * sign-in (one with a challenge) also needs the app's verifier, so a code intercepted on its way
 * back through the URL scheme is useless on its own.
 */
export async function redeemLoginCode(env: Env, code: string, verifier?: string): Promise<{ accountId: string; created: boolean } | null> {
  const row = await env.DB.prepare(`DELETE FROM login_codes WHERE hash = ? RETURNING account_id, created, expires_at, challenge`).bind(await sha256(code)).first<{ account_id: string; created: number; expires_at: number; challenge: string | null }>();
  await env.DB.prepare(`DELETE FROM login_codes WHERE expires_at < ?`).bind(Date.now()).run();
  if (!row || row.expires_at < Date.now()) return null;
  if (row.challenge && !(verifier && timingSafeEqual(await pkceChallenge(verifier), row.challenge))) return null;
  return { accountId: row.account_id, created: !!row.created };
}
