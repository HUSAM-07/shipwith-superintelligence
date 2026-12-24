// Interactive terminal UI (Ink): bot list, live conversation, inline approvals, composer.
import { Box, render, Text, useApp, useInput, useStdout } from "ink";
import Spinner from "ink-spinner";
import TextInput from "ink-text-input";
import { useEffect, useMemo, useState } from "react";
import { messageToUser, type Approval, type BotSummary, type ServerEvent, type ToolCall, type TranscriptEntry } from "@shipwith/core";
import type { Client } from "./client";

type Line = { key: string; node: React.ReactNode; text: string };

const ORANGE = "#ff9500"; // Apple systemOrange (brand accent)

function args(c: ToolCall): Record<string, any> {
  try {
    return JSON.parse(c.function.arguments || "{}");
  } catch {
    return {};
  }
}

function plain(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, (m) => m.replace(/```\w*\n?/g, ""))
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^#+\s*/gm, "")
    .trim();
}

function summary(c: ToolCall): string {
  const a = args(c);
  return String(a.command ?? a.path ?? a.url ?? a.query ?? a.task ?? a.content ?? (a.handle ? `@${a.handle}: ${a.text}` : "")).replace(/\s+/g, " ");
}

function toLines(entries: TranscriptEntry[], bot: BotSummary, approvals: Approval[]): Line[] {
  const out: Line[] = [];
  for (const e of entries) {
    if (e.kind === "user") {
      if (e.wake && e.wake.kind !== "user_message") {
        const label = e.wake.kind === "routine" ? "⏰ routine" : e.wake.kind === "webhook" ? "↯ webhook" : e.wake.kind === "bot_message" ? `✉ @${e.author}` : "♥ heartbeat";
        const t = e.text.replace(/^Routine "[^"]+" fired\.\s*/, "").split("\n")[0];
        out.push({ key: e.id, text: `${label} ${t}`, node: <Text dimColor>{label} {t}</Text> });
      } else {
        const via = e.surface && e.surface !== "cli" && e.surface !== "web" ? ` (via ${e.surface})` : "";
        out.push({ key: e.id, text: e.text, node: <Text><Text color="#0a84ff" bold>you{via} </Text>{e.text}</Text> });
      }
    } else if ((e.kind === "assistant" || e.kind === "tool_call") && e.text.trim() && (e.visible || e.kind === "assistant")) {
      const t = plain(e.text);
      out.push({ key: e.id, text: t, node: <Text><Text color={ORANGE} bold>{bot.emoji} {bot.name} </Text><Text dimColor={!e.visible}>{t}</Text></Text> });
    }
    if (e.kind === "tool_call") {
      for (const c of e.toolCalls ?? []) {
        const said = messageToUser(c);
        if (said !== null) {
          const t = plain(said);
          out.push({ key: c.id, text: t, node: <Text><Text color={ORANGE} bold>{bot.emoji} {bot.name} </Text><Text color="yellow">→ you </Text>{t}</Text> });
          continue;
        }
        const pending = approvals.find((a) => a.toolCallId === c.id);
        const s = summary(c).slice(0, 120);
        out.push({ key: c.id, text: s, node: <Text dimColor>   ⚙ {c.function.name} {s}</Text> });
        if (pending) {
          out.push({
            key: `${c.id}-apr`,
            text: `approval ${pending.reason}`,
            node: (
              <Box flexDirection="column" borderStyle="round" borderColor="yellow" paddingX={1}>
                <Text color="yellow" bold>! Approval needed · {pending.tool}</Text>
                <Text>{pending.tool === "shell" ? String(pending.args.command) : JSON.stringify(pending.args).slice(0, 300)}</Text>
                <Text dimColor>{pending.by === "manual" ? "Manual mode" : "Auto Review"}: {pending.reason}</Text>
                <Text>Type <Text bold>/approve</Text> or <Text bold>/reject</Text></Text>
              </Box>
            ),
          });
        }
      }
    }
    if (e.kind === "system_note") out.push({ key: e.id, text: e.text, node: <Text color="red">! {e.text}</Text> });
  }
  return out;
}

function App({ client, initialBot }: { client: Client; initialBot?: string }) {
  const { exit } = useApp();
  const stdout = useStdout().stdout as NodeJS.WriteStream;
  const [size, setSize] = useState({ cols: stdout.columns ?? 100, rows: stdout.rows ?? 30 });
  const [bots, setBots] = useState<BotSummary[]>([]);
  const [sel, setSel] = useState<string | null>(null);
  const [cursor, setCursor] = useState(0);
  const [messages, setMessages] = useState<Record<string, TranscriptEntry[]>>({});
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [activity, setActivity] = useState<Record<string, string>>({});
  const [connected, setConnected] = useState(false);
  const [input, setInput] = useState("");
  const [focus, setFocus] = useState<"input" | "list">("input");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const onResize = () => setSize({ cols: stdout.columns, rows: stdout.rows });
    stdout.on("resize", onResize);
    return () => {
      stdout.off("resize", onResize);
    };
  }, [stdout]);

  // boot
  useEffect(() => {
    (async () => {
      try {
        const list = await client.bots();
        setBots(list);
        const start = initialBot ? await client.resolveBot(initialBot) : list[0];
        if (start) {
          setSel(start.id);
          setCursor(Math.max(0, list.findIndex((b) => b.id === start.id)));
        }
        setApprovals(await client.approvals());
      } catch (err) {
        setError((err as Error).message);
      }
    })();
    return client.subscribe(onEvent, setConnected);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // load transcript of the selected bot
  useEffect(() => {
    if (!sel) return;
    if (!messages[sel]) client.messages(sel).then((m) => setMessages((s) => ({ ...s, [sel]: m }))).catch((e) => setError(e.message));
    client.read(sel).catch(() => {});
    setBots((bs) => bs.map((b) => (b.id === sel ? { ...b, unread: 0 } : b)));
  }, [sel]); // eslint-disable-line react-hooks/exhaustive-deps

  function onEvent(e: ServerEvent) {
    switch (e.type) {
      case "message":
        setMessages((s) => {
          const list = s[e.botId];
          if (!list) return s;
          const i = list.findIndex((x) => x.id === e.entry.id);
          const next = i >= 0 ? list.map((x, k) => (k === i ? e.entry : x)) : [...list, e.entry];
          return { ...s, [e.botId]: next };
        });
        break;
      case "run.status": {
        const st = e.run.status;
        const status = st === "waiting_approval" ? "waiting" : st === "running" || st === "queued" ? "working" : st === "failed" ? "error" : "idle";
        setBots((bs) => bs.map((b) => (b.id === e.botId ? { ...b, status } : b)));
        if (status !== "working") setActivity((a) => ({ ...a, [e.botId]: "" }));
        break;
      }
      case "run.step":
        setActivity((a) => ({ ...a, [e.botId]: e.step === "tool" ? `using ${e.detail}` : e.step === "reviewing" ? `Auto Review: ${e.detail}` : e.step }));
        break;
      case "approval.requested":
        setApprovals((s) => [e.approval, ...s.filter((a) => a.id !== e.approval.id)]);
        break;
      case "approval.resolved":
        setApprovals((s) => s.filter((a) => a.id !== e.approval.id));
        break;
      case "bot.updated":
        setBots((bs) => (bs.some((b) => b.id === e.bot.id) ? bs.map((b) => (b.id === e.bot.id ? { ...b, ...e.bot } : b)) : "handle" in e.bot ? [...bs, e.bot as BotSummary] : bs));
        break;
      case "bot.deleted":
        setBots((bs) => bs.filter((b) => b.id !== e.botId));
        break;
      case "memory.written":
        setNotice(`memory saved: ${e.item.content.slice(0, 60)}`);
        break;
    }
  }

  const bot = bots.find((b) => b.id === sel) ?? null;

  useInput((ch, key) => {
    if (key.ctrl && ch === "c") exit();
    if (key.tab) setFocus((f) => (f === "input" ? "list" : "input"));
    if (focus === "list") {
      if (key.upArrow) setCursor((c) => Math.max(0, c - 1));
      if (key.downArrow) setCursor((c) => Math.min(bots.length - 1, c + 1));
      if (key.return && bots[cursor]) {
        setSel(bots[cursor].id);
        setFocus("input");
      }
      if (key.escape) setFocus("input");
    }
  });

  async function submit(value: string) {
    const text = value.trim();
    setInput("");
    setNotice("");
    if (!text) return;
    if (text === "/quit" || text === "/exit") return exit();
    if (text === "/help") return setNotice("/bot <handle> · /new <name> · /approve · /reject · /approvals · /quit · Tab: bot list");
    if (text.startsWith("/bot ")) {
      try {
        const b = await client.resolveBot(text.slice(5).trim());
        setSel(b.id);
        setCursor(bots.findIndex((x) => x.id === b.id));
      } catch (err) {
        setNotice((err as Error).message);
      }
      return;
    }
    if (text.startsWith("/new ")) {
      const b = await client.createBot({ name: text.slice(5).trim() });
      setBots((bs) => [...bs.filter((x) => x.id !== b.id), b]);
      setSel(b.id);
      return;
    }
    if (text === "/approvals") return setNotice(approvals.length ? approvals.map((a) => `${bots.find((b) => b.id === a.botId)?.handle}: ${a.tool}`).join(" · ") : "No pending approvals.");
    if (text === "/approve" || text === "/reject") {
      const a = approvals.find((x) => x.botId === sel) ?? approvals[0];
      if (!a) return setNotice("Nothing waiting for approval.");
      const r = await client.decide(a.botId, a.id, text === "/approve" ? "approve" : "reject");
      setApprovals((s) => s.filter((x) => x.id !== a.id));
      return setNotice(`${a.tool}: ${r.status}`);
    }
    if (!bot) return setNotice("Pick a bot first (Tab).");
    try {
      const r = await client.send(bot.id, text);
      setMessages((s) => ({ ...s, [bot.id]: [...(s[bot.id] ?? []).filter((x) => x.id !== r.entry.id), r.entry] }));
      setBots((bs) => bs.map((b) => (b.id === bot.id ? { ...b, status: "working" } : b)));
    } catch (err) {
      setNotice((err as Error).message);
    }
  }

  const sideWidth = Math.min(30, Math.max(22, Math.floor(size.cols * 0.24)));
  const mainWidth = Math.max(30, size.cols - sideWidth - 3);
  const bodyRows = Math.max(6, size.rows - 7);

  const lines = useMemo(() => (bot ? toLines(messages[bot.id] ?? [], bot, approvals) : []), [bot, messages, approvals]);
  // Take lines from the end until the estimated height fills the viewport.
  const visible: Line[] = [];
  let used = (bot?.status === "working" ? 1 : 0) + 1;
  for (let i = lines.length - 1; i >= 0; i--) {
    const h = lines[i].key.endsWith("-apr") ? 6 : Math.max(1, Math.ceil((lines[i].text.length + 14) / mainWidth));
    if (used + h > bodyRows) break;
    used += h;
    visible.unshift(lines[i]);
  }
  const pendingHere = approvals.filter((a) => a.botId === sel && !lines.some((l) => l.key.endsWith("-apr")));

  if (error && bots.length === 0) {
    return (
      <Box flexDirection="column" padding={1}>
        <Text color="red">✗ {error}</Text>
        <Text dimColor>Server: {client.cfg.server}</Text>
      </Box>
    );
  }

  return (
    <Box flexDirection="column" width={size.cols} height={size.rows}>
      <Box justifyContent="space-between" paddingX={1}>
        <Text>
          <Text color={ORANGE} bold>◆ shipwith</Text> <Text dimColor>{client.cfg.server.replace(/^https?:\/\//, "")}</Text>
        </Text>
        <Text color={connected ? "green" : "gray"}>{connected ? "● live" : "○ connecting"}</Text>
      </Box>
      <Box flexGrow={1}>
        <Box flexDirection="column" width={sideWidth} borderStyle="round" borderColor={focus === "list" ? ORANGE : "gray"} paddingX={1}>
          <Text dimColor bold>BOTS</Text>
          {bots.filter((b) => !b.hidden).map((b, i) => {
            const mark = b.status === "working" ? "⟳" : b.status === "waiting" ? "!" : b.unread ? "•" : " ";
            const color = b.status === "working" ? ORANGE : b.status === "waiting" ? "yellow" : b.unread ? ORANGE : undefined;
            const active = b.id === sel;
            const hover = focus === "list" && i === cursor;
            return (
              <Text key={b.id} inverse={hover} bold={active} wrap="truncate">
                {active ? "▸" : " "} {b.emoji} {b.name.slice(0, sideWidth - 11).padEnd(sideWidth - 11)} 
                <Text color={color}>{mark}</Text>
              </Text>
            );
          })}
          {approvals.length > 0 && (
            <Box marginTop={1}>
              <Text color="yellow">! {approvals.length} approval{approvals.length > 1 ? "s" : ""}</Text>
            </Box>
          )}
        </Box>
        <Box flexDirection="column" flexGrow={1} borderStyle="round" borderColor="gray" paddingX={1}>
          {bot ? (
            <>
              <Text>
                <Text bold>{bot.emoji} {bot.name}</Text> <Text dimColor>@{bot.handle} · {bot.status}</Text>
              </Text>
              <Box flexDirection="column" flexGrow={1} justifyContent="flex-end" overflow="hidden">
                {visible.length === 0 && <Text dimColor>No messages yet. Say hi — it keeps working after you quit.</Text>}
                {visible.map((l) => (
                  <Box key={l.key}>{l.node}</Box>
                ))}
                {pendingHere.map((a) => (
                  <Text key={a.id} color="yellow">! {a.tool} needs approval: {a.reason} — /approve · /reject</Text>
                ))}
                {bot.status === "working" && (
                  <Text color={ORANGE}>
                    <Spinner type="dots" /> <Text dimColor>{activity[bot.id] || "thinking"}…</Text>
                  </Text>
                )}
              </Box>
            </>
          ) : (
            <Text dimColor>Loading…</Text>
          )}
        </Box>
      </Box>
      <Box borderStyle="round" borderColor={focus === "input" ? ORANGE : "gray"} paddingX={1}>
        <Text color={ORANGE}>› </Text>
        <TextInput
          value={input}
          onChange={(v) => {
            // Pasted text (or a fast terminal) can deliver "text\r" in one chunk: treat it as Enter.
            if (/[\r\n]/.test(v)) submit(v.replace(/[\r\n]+/g, " "));
            else setInput(v);
          }}
          onSubmit={submit} focus={focus === "input"} placeholder={bot ? `Message ${bot.name}  (/help)` : "…"} />
      </Box>
      <Box paddingX={1}>
        <Text dimColor wrap="truncate">{notice || "Tab bots · Enter send · /approve /reject · /bot <handle> · /new <name> · Ctrl+C quit"}</Text>
      </Box>
    </Box>
  );
}

export async function runTui(client: Client, bot?: string): Promise<void> {
  const app = render(<App client={client} initialBot={bot} />, { exitOnCtrlC: false });
  await app.waitUntilExit();
}
