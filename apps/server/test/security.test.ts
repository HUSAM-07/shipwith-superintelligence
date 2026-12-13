// Fixes from the 2026-12 security review: account pre-hijacking through an unverified password
// signup, and a Slack bot that answered (and took approvals from) anyone in the workspace.
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { accountForIdentity } from "../src/auth";
import { createLinkCode } from "../src/connectors/telegram";
import { handleSlackEvent, handleSlackInteractive } from "../src/connectors/slack";
import { getConnector, putConnector } from "../src/connectors/store";
import { sharedKeyAllowed } from "../src/connectors/openrouter";
import { entitlements } from "../src/plans";
import { call, signUp } from "./client";
import { json, useFakeFetch } from "./fakeFetch";

const google = (email: string, subject = `g-${email}`) => ({ provider: "google" as const, subject, email, name: "Victim" });
const verified = async (id: string) => (await env.DB.prepare(`SELECT email_verified FROM accounts WHERE id = ?`).bind(id).first<{ email_verified: number }>())!.email_verified;

describe("account pre-hijacking", () => {
  it("a password signup starts unverified and can't claim owner perks", async () => {
    const u = await signUp();
    expect(await verified(u.account.id)).toBe(0);
    const ownerEnv = { ...env, SHARED_KEY_EMAILS: u.email, OPENROUTER_API_KEY: "sk-or-server" };
    expect((await entitlements(ownerEnv, u.account.id)).plan).toBe("free");
    expect(sharedKeyAllowed(ownerEnv, { email: u.email, email_verified: 0 })).toBe(false);
  });

  it("Google sign-in on that email takes the account over: password, tokens and chat links stop working", async () => {
    const attacker = await signUp();
    await env.DB.prepare(`INSERT INTO links (id, account_id, kind, external_id, label, proactive, created_at) VALUES ('lnk_x', ?, 'telegram', '999', 'attacker', 1, 0)`).bind(attacker.account.id).run();
    expect((await attacker.api("GET", "/api/me")).status).toBe(200);

    const acct = await accountForIdentity(env, google(attacker.email));
    expect(acct?.id).toBe(attacker.account.id);
    expect(acct?.email_verified).toBe(1);

    expect((await attacker.api("GET", "/api/me")).status).toBe(401);
    expect((await call("POST", "/api/auth/login", { body: { email: attacker.email, password: "correct horse battery", kind: "web" } })).status).toBe(401);
    expect(await env.DB.prepare(`SELECT 1 FROM links WHERE account_id = ?`).bind(attacker.account.id).first()).toBeNull();
    expect(await verified(attacker.account.id)).toBe(1);

    const ownerEnv = { ...env, SHARED_KEY_EMAILS: attacker.email };
    expect((await entitlements(ownerEnv, attacker.account.id)).plan).toBe("max");
  });

  it("a verified account keeps its sessions when another provider links", async () => {
    const u = await signUp();
    await accountForIdentity(env, google(u.email));
    const fresh = await call("POST", "/api/auth/signup", { body: { email: `x${Date.now()}@shipwith.test`, password: "correct horse battery" } });
    expect(fresh.status).toBe(200);
    await env.DB.prepare(`UPDATE accounts SET email_verified = 1 WHERE id = ?`).bind(fresh.json.account.id).run();
    await accountForIdentity(env, { provider: "apple", subject: "a-1", email: fresh.json.account.email, name: "" });
    expect((await call("GET", "/api/me", { token: fresh.json.token })).status).toBe(200);
  });
});

describe("Slack only listens to its linked owner", () => {
  const fetches = useFakeFetch();
  const sent = () => fetches.calls.filter((r) => r.url.endsWith("/chat.postMessage")).length;
  const dm = (user: string, text: string) => ({ event_id: `e${Math.random()}`, event: { type: "message", channel_type: "im", channel: `D-${user}`, user, text, ts: "1.0" } });

  async function connected() {
    const u = await signUp();
    await putConnector(env, u.account.id, "slack", { botToken: "xoxb-1", signingSecret: "s", botUserId: "UBOT" }, { team: "Acme" });
    fetches.on(`${env.SLACK_API_URL}/`, () => json(200, { ok: true }));
    return u;
  }

  it("ignores everyone until a link code is redeemed, then only that user", async () => {
    const u = await connected();
    await handleSlackEvent(env, u.account.id, dm("UEVE", "use primary"));
    expect(await env.DB.prepare(`SELECT 1 FROM links WHERE account_id = ?`).bind(u.account.id).first()).toBeNull();
    expect(sent()).toBe(1); // "This is a private shipwith bot."

    await handleSlackEvent(env, u.account.id, dm("UEVE", "link WRONG123"));
    const code = await createLinkCode(env, u.account.id, "slack");
    await handleSlackEvent(env, u.account.id, dm("UOWNER", `link ${code}`));
    expect((await getConnector<any>(env, u.account.id, "slack"))!.config.ownerUserId).toBe("UOWNER");
    expect((await getConnector<any>(env, u.account.id, "slack"))!.public.ownerLinked).toBe(true);

    // The code is single-use: the attacker can't reuse it to take over.
    await handleSlackEvent(env, u.account.id, dm("UEVE", `link ${code}`));
    expect((await getConnector<any>(env, u.account.id, "slack"))!.config.ownerUserId).toBe("UOWNER");

    // Mentions from anyone else in a channel get no reply and create no link.
    const before = sent();
    await handleSlackEvent(env, u.account.id, { event_id: "m1", event: { type: "app_mention", channel: "C1", user: "UEVE", text: "<@UBOT> use primary", ts: "2.0" } });
    expect(sent()).toBe(before);
    expect(await env.DB.prepare(`SELECT 1 FROM links WHERE account_id = ? AND external_id = 'C1'`).bind(u.account.id).first()).toBeNull();
  });

  it("drops approval clicks from anyone but the owner", async () => {
    const u = await connected();
    const bot = await env.DB.prepare(`SELECT id FROM bots WHERE account_id = ?`).bind(u.account.id).first<{ id: string }>();
    const click = (user: string) => ({ user: { id: user }, response_url: "https://hooks.slack.test/r", actions: [{ action_id: "shipwith_approve", value: `${bot!.id}|apr_1` }] });
    // Unrouted response_url: had either click been acted on, the fake fetch would throw.
    await expect(handleSlackInteractive(env, u.account.id, click("UEVE"))).resolves.toBeUndefined();
    const code = await createLinkCode(env, u.account.id, "slack");
    await handleSlackEvent(env, u.account.id, dm("UOWNER", `link ${code}`));
    await expect(handleSlackInteractive(env, u.account.id, click("UEVE"))).resolves.toBeUndefined();
    expect(fetches.calls.some((r) => r.url.startsWith("https://hooks.slack.test"))).toBe(false);
  });

  it("connecting returns a link code", async () => {
    const u = await signUp();
    fetches.on(`${env.SLACK_API_URL}/auth.test`, () => json(200, { ok: true, team_id: "T1", user_id: "UBOT", team: "Acme", user: "shipwith" }));
    const r = await u.api("PUT", "/api/connectors/slack", { botToken: "xoxb-1", signingSecret: "s" });
    expect(r.status).toBe(200);
    expect(r.json.code).toMatch(/^[A-Z0-9]{8}$/);
    expect((await u.api("POST", "/api/connectors/slack/link")).json.code).toMatch(/^[A-Z0-9]{8}$/);
  });
});
