// What an account's plan allows. Billing (Dodo) will set accounts.plan; until then it's set by hand,
// and the server owner's emails (SHARED_KEY_EMAILS, once verified) count as Max.
import { isOwner } from "./connectors/openrouter";
import type { Env } from "./env";

export type Plan = "free" | "starter" | "pro" | "max";

export interface Entitlements {
  plan: Plan;
  /** Spec → PR coding agents (Pro and Max). */
  codingAgents: boolean;
  /** We host the app on Cloudflare with preview links (Pro and Max). */
  managedDeploys: boolean;
}

const PAID_CODING: Plan[] = ["pro", "max"];

export async function entitlements(env: Env, accountId: string): Promise<Entitlements> {
  const row = await env.DB.prepare(`SELECT plan, email, email_verified FROM accounts WHERE id = ?`).bind(accountId).first<{ plan: string | null; email: string; email_verified: number }>();
  const plan: Plan = isOwner(env, row) ? "max" : ((row?.plan as Plan) ?? "free");
  const paid = PAID_CODING.includes(plan);
  return { plan, codingAgents: paid, managedDeploys: paid };
}
