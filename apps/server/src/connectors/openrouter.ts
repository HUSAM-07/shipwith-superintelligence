// Bring-your-own OpenRouter key. Each account stores its own key (encrypted, as an "openrouter"
// connection since the runtime layer; before that the "openrouter" connector); bots on that
// account run on it. The server-level OPENROUTER_API_KEY is only a fallback for accounts listed
// in SHARED_KEY_EMAILS.
import type { Env } from "../env";
import { connectionForProvider, deleteConnection, insertConnection, readConfig, updateConnection, type ConnectionPublic, type ConnectionRow } from "../connections/store";

export interface OpenRouterKeyInfo {
  label: string | null;
  limit: number | null;
  usage: number | null;
  /** What the key has spent (USD) and the caps on it, for the agent limits card. */
  spend: OpenRouterSpend;
}

export interface OpenRouterSpend {
  daily: number | null;
  weekly: number | null;
  monthly: number | null;
  limitRemaining: number | null;
  /** "daily" | "weekly" | "monthly", or null when the key's limit never resets. */
  limitReset: string | null;
  /** Every budget OpenRouter enforces on the key, in the order it checks them. */
  budgets: { scope: string; limit: number; spend: number; resetInterval: string | null; resetsAt: string | null }[];
  /** Free models: requests today against the daily allowance. */
  freeRequests: { used: number; limit: number } | null;
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

export interface OpenRouterKeyPublic {
  last4: string;
  label: string | null;
  source: "oauth" | "paste";
}

const base = (env: Env) => env.OPENROUTER_BASE_URL.replace(/\/$/, "");

/** What a bot says when its account has no key. */
export const noKeyMessage = (env: Env) => `No OpenRouter key connected. Connect yours in one click: ${env.PUBLIC_URL.replace(/\/$/, "")}/app/connect`;

/** Asks OpenRouter about a key. Returns null when OpenRouter rejects it. */
export async function checkOpenRouterKey(env: Env, key: string): Promise<OpenRouterKeyInfo | null> {
  const res = await fetch(`${base(env)}/key`, { signal: AbortSignal.timeout(30_000), headers: { authorization: `Bearer ${key}` } });
  if (res.status === 401 || res.status === 403) return null;
  if (!res.ok) throw new Error(`OpenRouter key check failed (${res.status})`);
  const { data } = (await res.json()) as { data?: Record<string, any> };
  const budgets = Array.isArray(data?.budgets) ? data.budgets : [];
  const free = data?.free_model_daily_requests;
  return {
    label: data?.label ?? null,
    limit: num(data?.limit),
    usage: num(data?.usage),
    spend: {
      daily: num(data?.usage_daily),
      weekly: num(data?.usage_weekly),
      monthly: num(data?.usage_monthly),
      limitRemaining: num(data?.limit_remaining),
      limitReset: typeof data?.limit_reset === "string" ? data.limit_reset : null,
      budgets: budgets
        .filter((b: any) => num(b?.limit_usd) != null)
        .map((b: any) => ({ scope: String(b.scope ?? ""), limit: b.limit_usd, spend: num(b.spend_usd) ?? 0, resetInterval: b.reset_interval ?? null, resetsAt: b.resets_at ?? null })),
      freeRequests: num(free?.limit) != null ? { used: num(free.used) ?? 0, limit: free.limit } : null,
    },
  };
}

/** Second half of OpenRouter's OAuth PKCE flow: trades the callback code for a user-owned key. */
export async function exchangeOpenRouterCode(env: Env, code: string, verifier: string): Promise<string> {
  const res = await fetch(`${base(env)}/auth/keys`, {
    signal: AbortSignal.timeout(30_000),
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: "S256" }),
  });
  const json = (await res.json().catch(() => ({}))) as { key?: string; error?: { message?: string } };
  if (!res.ok || !json.key) throw new Error(json.error?.message ?? `OpenRouter code exchange failed (${res.status})`);
  return json.key;
}

export async function saveOpenRouterKey(env: Env, accountId: string, key: string, source: OpenRouterKeyPublic["source"], label: string | null): Promise<OpenRouterKeyPublic> {
  const pub: OpenRouterKeyPublic = { last4: key.slice(-4), label, source };
  const p: ConnectionPublic = { last4: pub.last4, keyLabel: label, source, legacyKind: "openrouter" };
  const row = await connectionForProvider(env, accountId, "openrouter");
  if (row) await updateConnection(env, row, { config: { apiKey: key }, public: p });
  else await insertConnection(env, accountId, { driver: "openrouter", label: "OpenRouter", config: { apiKey: key }, public: p });
  return pub;
}

export async function getOpenRouterKey(env: Env, accountId: string): Promise<{ key: string; public: OpenRouterKeyPublic } | null> {
  return openRouterKeyOf(env, await connectionForProvider(env, accountId, "openrouter"));
}

/** The key an OpenRouter connection holds. */
export async function openRouterKeyOf(env: Env, row: ConnectionRow | null | undefined): Promise<{ key: string; public: OpenRouterKeyPublic } | null> {
  if (!row) return null;
  const { apiKey } = await readConfig(env, row);
  if (!apiKey) return null;
  const p = JSON.parse(row.public || "{}") as ConnectionPublic;
  return { key: apiKey, public: { last4: p.last4 ?? apiKey.slice(-4), label: p.keyLabel ?? null, source: p.source === "oauth" ? "oauth" : "paste" } };
}

/** Disconnects the account's OpenRouter key (the connection, and the old connectors row). */
export async function removeOpenRouterKey(env: Env, accountId: string): Promise<void> {
  const row = await connectionForProvider(env, accountId, "openrouter");
  if (row) await deleteConnection(env, row);
  await env.DB.prepare(`DELETE FROM connectors WHERE account_id = ? AND kind = 'openrouter'`).bind(accountId).run();
}

/** Whether this account may fall back to the server's own key. */
export function sharedKeyAllowed(env: Env, account: { email: string; email_verified: number } | null | undefined): boolean {
  if (!env.OPENROUTER_API_KEY) return false;
  return isOwner(env, account);
}

/** The server owner: an email in SHARED_KEY_EMAILS that someone has proved they own. Anyone can sign up with an unverified one. */
export function isOwner(env: Env, account: { email: string; email_verified: number } | null | undefined): boolean {
  if (!account?.email || !account.email_verified) return false;
  const allowed = (env.SHARED_KEY_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
  return allowed.includes(account.email.toLowerCase());
}

/** The key a run should use: the account's own, else the shared fallback if allowed, else null. */
export async function resolveOpenRouterKey(env: Env, accountId: string): Promise<string | null> {
  const own = await getOpenRouterKey(env, accountId);
  if (own) return own.key;
  if (!env.SHARED_KEY_EMAILS || !env.OPENROUTER_API_KEY) return null;
  const acct = await env.DB.prepare(`SELECT email, email_verified FROM accounts WHERE id = ?`).bind(accountId).first<{ email: string; email_verified: number }>();
  return sharedKeyAllowed(env, acct) ? env.OPENROUTER_API_KEY : null;
}
