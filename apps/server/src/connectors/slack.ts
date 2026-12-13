// Slack connector (Events API + interactivity). Each account pastes its Slack app's bot
// token and signing secret, then DMs the bot a one-time link code so it knows which Slack user is
// the owner. Only the owner can talk to the bot or press its approval buttons: anyone else in the
// workspace (guests and Slack Connect members included) is ignored.
import { approvalLabel, id as newId, type Approval, type BotConfig } from "@shipwith/core";
import { hmacSha256Hex, timingSafeEqual } from "../crypto";
import type { Env } from "../env";
import { getConnector, linkFor, putConnector, resolveLinkBot } from "./store";

export interface SlackConfig {
  botToken: string;
  signingSecret: string;
  teamId?: string;
  botUserId?: string;
  /** The Slack user who redeemed a link code: the only one the bot listens to. Unset means nobody yet. */
  ownerUserId?: string;
}

export async function slackApi<T = any>(env: Env, token: string, method: string, body: Record<string, unknown>): Promise<T> {
  const base = (env.SLACK_API_URL ?? "https://slack.com/api").replace(/\/$/, "");
  const res = await fetch(`${base}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json; charset=utf-8", authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const json = await res.json<any>();
  if (!json.ok) throw new Error(`slack ${method}: ${json.error ?? res.status}`);
  return json as T;
}

/** Verify X-Slack-Signature (v0 HMAC-SHA256 over "v0:<ts>:<body>", 5-minute window). */
export async function verifySlack(signingSecret: string, headers: Headers, rawBody: string, now = Date.now()): Promise<boolean> {
  const ts = headers.get("x-slack-request-timestamp");
  const sig = headers.get("x-slack-signature");
  if (!ts || !sig) return false;
  if (Math.abs(now / 1000 - Number(ts)) > 300) return false;
  const expected = `v0=${await hmacSha256Hex(signingSecret, `v0:${ts}:${rawBody}`)}`;
  return timingSafeEqual(expected, sig);
}

export async function setupSlack(env: Env, botToken: string, signingSecret: string) {
  const auth = await slackApi<{ team_id: string; user_id: string; team: string; user: string }>(env, botToken, "auth.test", {});
  return {
    config: { botToken, signingSecret, teamId: auth.team_id, botUserId: auth.user_id } satisfies SlackConfig,
    public: { team: auth.team, teamId: auth.team_id, botUser: auth.user },
  };
}

export async function slackSend(env: Env, accountId: string, channel: string, text: string, threadTs?: string, blocks?: unknown[]): Promise<void> {
  const conn = await getConnector<SlackConfig>(env, accountId, "slack");
  if (!conn) return;
  await slackApi(env, conn.config.botToken, "chat.postMessage", { channel, text, ...(threadTs ? { thread_ts: threadTs } : {}), ...(blocks ? { blocks } : {}), unfurl_links: false });
}

export async function slackApproval(env: Env, accountId: string, channel: string, threadTs: string | undefined, bot: BotConfig, a: Approval): Promise<void> {
  const args = JSON.stringify(a.args, null, 1).slice(0, 1800);
  const text = `${bot.emoji} *${bot.name}* needs approval to run \`${a.tool}\``;
  await slackSend(env, accountId, channel, text, threadTs, [
    { type: "section", text: { type: "mrkdwn", text } },
    { type: "section", text: { type: "mrkdwn", text: "```" + args + "```" } },
    { type: "context", elements: [{ type: "mrkdwn", text: `${approvalLabel(a)}: ${a.reason}${a.unattended ? " · expires in ~10 min" : ""}` }] },
    {
      type: "actions",
      elements: [
        { type: "button", style: "primary", text: { type: "plain_text", text: "Approve" }, action_id: "shipwith_approve", value: `${a.botId}|${a.id}` },
        { type: "button", style: "danger", text: { type: "plain_text", text: "Reject" }, action_id: "shipwith_reject", value: `${a.botId}|${a.id}` },
      ],
    },
  ]);
}

/** Handle one Events API callback (already verified and deduped). */
export async function handleSlackEvent(env: Env, accountId: string, payload: any): Promise<void> {
  const conn = await getConnector<SlackConfig>(env, accountId, "slack");
  if (!conn) return;
  const ev = payload.event;
  if (!ev || ev.bot_id || ev.subtype) return; // ignore bots (incl. ourselves) and edits
  const isDm = ev.type === "message" && ev.channel_type === "im";
  if (ev.type !== "app_mention" && !isDm) return;

  const botUser = conn.config.botUserId;
  const text = String(ev.text ?? "")
    .replace(botUser ? new RegExp(`<@${botUser}>`, "g") : /^$/, "")
    .trim();
  const channel: string = ev.channel;
  const threadTs: string = ev.thread_ts ?? ev.ts;

  if (!ev.user || ev.user !== conn.config.ownerUserId) {
    // Not the owner. In a DM they may be redeeming a link code from the web app; otherwise say
    // nothing in channels and point DMs at the web app.
    if (!isDm) return;
    const code = text.match(/^link\s+([A-Za-z0-9]+)$/i)?.[1]?.toUpperCase();
    if (code && ev.user && (await claimSlackOwner(env, accountId, conn, code, ev.user))) {
      return slackSend(env, accountId, channel, "Linked to shipwith ✅ Only you can talk to this bot and approve its actions. Say `bots` to see who's here.");
    }
    return slackSend(env, accountId, channel, code ? "That link code is invalid or expired. Get a new one in shipwith → Connect apps → Slack." : "This is a private shipwith bot.");
  }

  let link = await linkFor(env, accountId, "slack", channel);
  if (!link) {
    await env.DB.prepare(`INSERT OR IGNORE INTO links (id, account_id, kind, external_id, label, proactive, created_at) VALUES (?, ?, 'slack', ?, ?, 0, ?)`)
      .bind(newId("lnk"), accountId, channel, isDm ? "DM" : `#${channel}`, Date.now())
      .run();
    link = await linkFor(env, accountId, "slack", channel);
  }

  const use = text.match(/^use\s+@?([a-z0-9-]+)/i);
  if (use) {
    const b = await env.DB.prepare(`SELECT id, name, emoji FROM bots WHERE account_id = ? AND handle = ?`).bind(accountId, use[1].toLowerCase()).first<any>();
    if (!b) return slackSend(env, accountId, channel, `No bot @${use[1]}.`, threadTs);
    await env.DB.prepare(`UPDATE links SET active_bot_id = ?, proactive = 1 WHERE id = ?`).bind(b.id, link!.id).run();
    return slackSend(env, accountId, channel, `${b.emoji} ${b.name} now answers here.`, threadTs);
  }
  if (/^(bots|help)$/i.test(text)) {
    const bots = await env.DB.prepare(`SELECT handle, name, emoji FROM bots WHERE account_id = ? AND hidden = 0 ORDER BY created_at`).bind(accountId).all<any>();
    return slackSend(env, accountId, channel, `Bots: ${(bots.results ?? []).map((b: any) => `${b.emoji} ${b.name} (@${b.handle})`).join(", ") || "none"}\nSay \`use <handle>\` to pick who answers in this channel.`, threadTs);
  }

  const bot = await resolveLinkBot(env, accountId, link);
  if (!bot) return slackSend(env, accountId, channel, "No shipwith bots yet — create one in the web app.", threadTs);
  await env.BOT.get(env.BOT.idFromName(bot.id)).postUserMessage({
    text: text || "(empty mention)",
    surface: "slack",
    author: ev.user ? `slack:${ev.user}` : "slack",
    replyTo: { kind: "slack", channel, threadTs },
    dedupeKey: `slack:${payload.event_id ?? ev.ts}`,
  });
}

/**
 * Redeems a one-time Slack link code (made in the web app, so only the account holder has it) and
 * makes `userId` the owner. Links made before, by whoever the bot listened to then, are dropped.
 */
async function claimSlackOwner(env: Env, accountId: string, conn: { config: SlackConfig; public: Record<string, unknown> }, code: string, userId: string): Promise<boolean> {
  const used = await env.DB.prepare(`DELETE FROM link_codes WHERE code = ? AND account_id = ? AND kind = 'slack' AND expires_at > ?`).bind(code, accountId, Date.now()).run();
  if (!used.meta.changes) return false;
  if (conn.config.ownerUserId !== userId) await env.DB.prepare(`DELETE FROM links WHERE account_id = ? AND kind = 'slack'`).bind(accountId).run();
  await putConnector(env, accountId, "slack", { ...conn.config, ownerUserId: userId }, { ...conn.public, ownerLinked: true });
  return true;
}

export async function handleSlackInteractive(env: Env, accountId: string, payload: any): Promise<void> {
  // Only the linked owner's clicks count: approval buttons are visible to everyone in the channel.
  const conn = await getConnector<SlackConfig>(env, accountId, "slack");
  if (!conn?.config.ownerUserId || payload.user?.id !== conn.config.ownerUserId) return;
  const action = payload.actions?.[0];
  // drake_* ids: buttons posted before the rename still work.
  if (!action || !/^(shipwith|drake)_(approve|reject)$/.test(String(action.action_id))) return;
  const [botId, approvalId] = String(action.value).split("|");
  const owner = await env.DB.prepare(`SELECT account_id FROM bots WHERE id = ?`).bind(botId).first<{ account_id: string }>();
  if (owner?.account_id !== accountId) return;
  const a = await env.BOT.get(env.BOT.idFromName(botId)).resolveApproval(approvalId, String(action.action_id).endsWith("_approve") ? "approve" : "reject");
  if (payload.response_url) {
    await fetch(payload.response_url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ replace_original: true, text: `Approval for \`${a.tool}\`: *${a.status}* by <@${payload.user?.id ?? "someone"}>` }),
    }).catch(() => {});
  }
}
