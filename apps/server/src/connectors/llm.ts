// Model providers by their old names (OpenRouter, Anthropic, OpenAI, xAI, a LiteLLM proxy), as bots,
// /api/providers and /api/keys/* still use them. Since the runtime layer these are thin adapters:
// each provider name means the account's oldest enabled connection of that driver and flavor
// (connections/store.ts), and keys are stored there. Bots read them through resolveLLM, never the
// browser. New code routes by connection id (connections/resolve.ts).
import { createLLM, LEGACY_PROVIDERS, PROVIDERS, proxyUrlProblem, type ApiProviderId, type LLM, type ProviderCredentials } from "@shipwith/core";
import type { Env } from "../env";
import { fetchModelIds } from "../connections/probe";
import { envBase, priced } from "../connections/resolve";
import { connectionForProvider, deleteConnection, insertConnection, legacyKind, listConnections, readConfig, updateConnection, type ConnectionPublic } from "../connections/store";
import { openRouterKeyOf, resolveOpenRouterKey, sharedKeyAllowed } from "./openrouter";

/** Why a LiteLLM URL can't be used, or null. PROXY_URL_ALLOW (local tests only) lists exempt prefixes. */
export function proxyProblem(env: Env, url: string): string | null {
  const allow = (env.PROXY_URL_ALLOW ?? "").split(",").filter(Boolean);
  return allow.some((p) => url.startsWith(p)) ? null : proxyUrlProblem(url);
}

const baseFor = (env: Env, p: ApiProviderId) => envBase(env, LEGACY_PROVIDERS[p].driver, LEGACY_PROVIDERS[p].flavor);

/** The credentials a bot on `provider` would use, or null when the account has none. */
export async function providerCredentials(env: Env, accountId: string, provider: ApiProviderId): Promise<ProviderCredentials | null> {
  if (provider === "openrouter") {
    const key = await resolveOpenRouterKey(env, accountId);
    return key ? { apiKey: key, baseUrl: env.OPENROUTER_BASE_URL } : null;
  }
  const row = await connectionForProvider(env, accountId, provider);
  if (!row) return null;
  const c = await readConfig(env, row);
  if (!c.apiKey) return null;
  if (provider === "litellm") return c.baseUrl ? { apiKey: c.apiKey, baseUrl: c.baseUrl } : null;
  const base = baseFor(env, provider);
  return { apiKey: c.apiKey, ...(base ? { baseUrl: base } : {}) };
}

/**
 * The models a key can use, which doubles as the key check: null when the provider rejects the
 * key, a list otherwise (chat models only, where the provider says).
 */
export async function listModels(env: Env, provider: ApiProviderId, creds: ProviderCredentials): Promise<string[] | null> {
  return fetchModelIds({ ...LEGACY_PROVIDERS[provider], apiKey: creds.apiKey, baseUrl: creds.baseUrl ?? baseFor(env, provider) ?? null }, PROVIDERS[provider].label);
}

export interface ProviderStatus {
  connected: boolean;
  /** OpenRouter only: the server's key covers this account. */
  sharedKey?: boolean;
  last4?: string | null;
  /** LiteLLM: the proxy's host. */
  host?: string | null;
  /** Claude plan: the runner that would answer, the Claude account signed in there, and whether its CLI needs updating. */
  runner?: string | null;
  account?: string | null;
  update?: boolean;
}

export async function providerStatuses(env: Env, account: { id: string; email: string; email_verified: number }): Promise<Record<ApiProviderId, ProviderStatus>> {
  const rows = (await listConnections(env, account.id)).filter((r) => !r.disabled);
  // As connectionForProvider picks it (the oldest), from one read.
  const rowOf = (p: ApiProviderId) => rows.find((r) => r.driver === LEGACY_PROVIDERS[p].driver && (r.flavor ?? "") === (LEGACY_PROVIDERS[p].flavor ?? ""));
  const or = await openRouterKeyOf(env, rowOf("openrouter"));
  const shared = sharedKeyAllowed(env, account);
  const out = { openrouter: { connected: !!or || shared, sharedKey: shared, last4: or?.public.last4 ?? null } } as Record<ApiProviderId, ProviderStatus>;
  for (const p of ["anthropic", "openai", "xai", "litellm"] as const) {
    const row = rowOf(p);
    const pb = row ? (JSON.parse(row.public || "{}") as ConnectionPublic) : null;
    out[p] = { connected: !!pb, last4: pb?.last4 ?? null, ...(p === "litellm" ? { host: pb?.host ?? null } : {}) };
  }
  return out;
}

export async function saveProviderKey(env: Env, accountId: string, provider: Exclude<ApiProviderId, "openrouter">, creds: ProviderCredentials): Promise<ProviderStatus> {
  const pub: ConnectionPublic = { last4: creds.apiKey.slice(-4), source: "paste", legacyKind: legacyKind(provider), ...(provider === "litellm" && creds.baseUrl ? { host: new URL(creds.baseUrl).host } : {}) };
  const config = { apiKey: creds.apiKey, ...(creds.baseUrl && provider === "litellm" ? { baseUrl: creds.baseUrl } : {}) };
  const row = await connectionForProvider(env, accountId, provider);
  if (row) await updateConnection(env, row, { config, public: pub });
  else await insertConnection(env, accountId, { ...LEGACY_PROVIDERS[provider], label: PROVIDERS[provider].label, config, public: pub });
  return { connected: true, last4: pub.last4, ...(pub.host ? { host: pub.host } : {}) };
}

export async function removeProviderKey(env: Env, accountId: string, provider: ApiProviderId): Promise<void> {
  const row = await connectionForProvider(env, accountId, provider);
  if (row) await deleteConnection(env, row);
  // An old row the connection never came from (or one left from before the migration).
  await env.DB.prepare(`DELETE FROM connectors WHERE account_id = ? AND kind = ?`).bind(accountId, legacyKind(provider)).run();
}

/** What a bot says when its provider has no key. */
export function noProviderKeyMessage(env: Env, provider: ApiProviderId): string {
  const where = `${env.PUBLIC_URL.replace(/\/$/, "")}/app/settings/marketplace/${provider}`;
  return provider === "openrouter" ? `No OpenRouter key connected. Connect yours in one click: ${where}` : `No ${PROVIDERS[provider].label} key connected. Add yours here: ${where}`;
}

/** What a bot on a plan says when its background work has no API provider to run on. */
export function noBackgroundKeyMessage(env: Env): string {
  const where = `${env.PUBLIC_URL.replace(/\/$/, "")}/app/settings/marketplace/openrouter`;
  return `This bot answers your messages on your Claude plan, but routines, heartbeats and webhooks run on an API provider. Connect one (OpenRouter, Anthropic, OpenAI…): ${where}`;
}

/**
 * The API provider a bot on a plan uses for everything but chat: the one it names, else the
 * account's first connected one (OpenRouter first). Null when the account has none.
 */
export async function backgroundProvider(env: Env, accountId: string, chosen: ApiProviderId | null | undefined): Promise<ApiProviderId | null> {
  if (chosen) return chosen;
  for (const p of ["openrouter", "anthropic", "openai", "xai", "litellm"] as const) if (await providerCredentials(env, accountId, p)) return p;
  return null;
}

/** The models a bot on `provider` uses: its own for the conversation, the provider's fast one for the cheap calls. */
export function providerModels(env: Env, provider: ApiProviderId, botModel?: string | null): { main: string; fast: string; review: string } {
  const defaults = PROVIDERS[provider].models;
  if (provider === "openrouter" || !defaults) {
    if (provider === "openrouter") return { main: env.DEFAULT_MODEL, fast: env.FAST_MODEL, review: env.REVIEW_MODEL };
    // LiteLLM: the proxy's model names are the account's own, so every call uses the bot's model.
    const m = botModel || "";
    return { main: m, fast: m, review: m };
  }
  return { main: defaults.main, fast: defaults.fast, review: defaults.fast };
}

/** A ready client for a bot's provider, or null when the account has no key for it. */
export async function resolveLLM(env: Env, accountId: string, provider: ApiProviderId): Promise<LLM | null> {
  const creds = await providerCredentials(env, accountId, provider);
  return creds ? priced(env, LEGACY_PROVIDERS[provider], createLLM(provider, creds, { appUrl: env.PUBLIC_URL })) : null;
}

export { createLLM };
