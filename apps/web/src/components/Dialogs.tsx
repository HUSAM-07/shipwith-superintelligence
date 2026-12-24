import { Activity, Bell, Check, Cpu, Hash, Plus, Settings, Sparkles, Storefront, Users, Folder } from "@/components/icons";
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { motion } from "motion/react";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { TEAMMATES, type Teammate } from "../lib/teammates";
import { CharacterAvatar } from "./avatar/CharacterAvatar";
import { api } from "../lib/api";
import { actions, toast, useStore } from "../lib/store";
import { Modal } from "./controls";
import { Avatar, Field } from "./ui";


export function NewBotDialog({ open, onClose, projectId = null }: { open: boolean; onClose: () => void; projectId?: string | null }) {
  const projects = useStore((s) => s.projects);
  const [form, setForm] = useState({ name: "", role: "", template: null as Teammate | null, projectId: "" });
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  useEffect(() => {
    if (open) setForm({ name: "", role: "", template: null, projectId: projectId ?? "" });
  }, [open, projectId]);
  const create = async () => {
    if (!form.name.trim()) return;
    setBusy(true);
    try {
      const t = form.template;
      const bot = await api.createBot({ name: form.name.trim(), role: form.role, projectId: form.projectId || null, ...(t ? { label: t.label, color: t.color, avatar: { shape: t.shape, face: t.face } } : {}) });
      actions.upsertBot(bot);
      onClose();
      // Adding an agent from a project's board keeps you on the board.
      if (!projectId) navigate(`/app/bot/${bot.id}`);
    } catch (err) {
      toast((err as Error).message, "err");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title="New agent" width={560}>
      <div className="space-y-4">
        <div>
          <span className="label">Start from a template</span>
          <div className="mt-2 grid grid-cols-2 gap-2">
            {TEAMMATES.slice(0, 6).map((t) => (
              <button
                key={t.name}
                onClick={() => setForm({ ...form, name: t.name, role: t.role, template: t })}
                className={`flex items-center gap-3 rounded-2xl px-3 py-2.5 text-left transition-colors ${form.template === t ? "bg-secondary ring-2 ring-foreground" : "bg-muted hover:bg-secondary"}`}
              >
                <CharacterAvatar shape={t.shape} face={t.face} color={t.color} size={32} />
                <span className="min-w-0">
                  <span className="block truncate text-[14.5px] font-medium">{t.name}</span>
                  <span className="block truncate text-[12px] text-muted-foreground">{t.label}</span>
                </span>
              </button>
            ))}
          </div>
        </div>
        <Field label="Name">
          <input className="input" placeholder="e.g. Scout" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} onKeyDown={(e) => e.key === "Enter" && create()} />
        </Field>
        {projects.length > 0 && (
          <Field label="Project" hint="Agents in a project take tasks from its Delegate board.">
            <select className="input" value={form.projectId} onChange={(e) => setForm({ ...form, projectId: e.target.value })}>
              <option value="">No project (account-wide)</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.emoji} {p.name}
                </option>
              ))}
            </select>
          </Field>
        )}
        <Field label="Its job" hint="Bots are named teammates with a job. They share your account's computer but keep their own chat and memory.">
          <textarea className="input min-h-28 text-[13px]" placeholder="What should this bot own?" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} />
        </Field>
        <div className="flex justify-end gap-2">
          <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={!form.name.trim() || busy} onClick={create}>
            {busy ? "Creating…" : "Create agent"}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** "Chat with your agents": pick who joins (2–6), and the group is named after them. */
export function NewGroupDialog({ open, onClose, preselect = [] }: { open: boolean; onClose: () => void; preselect?: string[] }) {
  const bots = useStore((s) => Object.values(s.bots).filter((b) => !b.hidden));
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  useEffect(() => {
    if (open) setPicked(preselect.slice(0, 6));
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const names = picked.map((id) => bots.find((b) => b.id === id)?.name ?? "").filter(Boolean);
  const name = names.length <= 3 ? names.join(names.length === 2 ? " & " : ", ") : `${names.slice(0, 2).join(", ")} & ${names.length - 2} more`;
  const create = async () => {
    setBusy(true);
    try {
      const g = await api.createGroup({ name: name.slice(0, 60), botIds: picked });
      actions.setGroups(await api.groups());
      onClose();
      navigate(`/app/group/${g.id}`);
    } catch (err) {
      toast((err as Error).message, "err");
    } finally {
      setBusy(false);
    }
  };
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length < 6 ? [...p, id] : p));
  return (
    <Modal open={open} onClose={onClose} title="Chat with your agents" width={540}>
      <div className="flex flex-col items-center pt-2 text-center">
        <span className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
          <Users size={26} />
        </span>
        <p className="text-[14px] text-muted-foreground">Choose who's joining the conversation.</p>
        <div className="mt-5 flex flex-wrap justify-center gap-2">
          {bots.map((b) => {
            const on = picked.includes(b.id);
            return (
              <motion.button
                key={b.id}
                type="button"
                layout
                aria-pressed={on}
                onClick={() => toggle(b.id)}
                whileTap={{ scale: 0.96 }}
                className={`flex h-10 items-center gap-2 rounded-full py-1 pr-4 pl-1.5 text-[14px] transition-colors ${on ? "bg-primary text-primary-foreground" : "bg-muted text-foreground hover:bg-secondary"}`}
              >
                <Avatar bot={b} size={26} />
                {b.name}
                {on && <Check size={13} weight="bold" />}
              </motion.button>
            );
          })}
        </div>
        {bots.length < 2 && <p className="mt-4 text-[13px] text-muted-foreground">Create at least two agents first.</p>}
        <p className="mt-5 text-[12.5px] text-muted-foreground">Your messages wake everyone. Agents wake each other only when they @mention one another.</p>
        <button className="btn btn-primary mt-5 h-11 w-full" disabled={picked.length < 2 || busy} onClick={create}>
          {busy ? "Starting…" : picked.length < 2 ? "Pick at least two" : `Start chat with ${picked.length}`}
        </button>
      </div>
    </Modal>
  );
}

/** ⌘K: jump to an agent, a group chat or a page. shadcn's Command (cmdk) in a dialog: type to filter, arrows to move, Enter to go. */
export function CommandPalette({ open, onClose, onNewBot }: { open: boolean; onClose: () => void; onNewBot: () => void }) {
  const bots = useStore((s) => s.bots);
  const groups = useStore((s) => s.groups);
  const navigate = useNavigate();
  const go = (fn: () => void) => {
    onClose();
    fn();
  };
  const pages = [
    { id: "new", label: "New bot", sub: "create", icon: <Plus size={16} />, run: onNewBot },
    { id: "queue", label: "Queue", sub: "waiting work", icon: <Activity size={16} />, run: () => navigate("/app/queue") },
    { id: "inbox", label: "Notifications", sub: "inbox", icon: <Bell size={16} />, run: () => navigate("/app/inbox") },
    { id: "files", label: "Files", sub: "what you've uploaded", icon: <Folder size={16} />, run: () => navigate("/app/files") },
    { id: "computer", label: "Computer", sub: "files and terminal", icon: <Cpu size={16} />, run: () => navigate("/app/computer") },
    { id: "skills", label: "Skills & memory", sub: "", icon: <Sparkles size={16} />, run: () => navigate("/app/skills") },
    { id: "connect", label: "Marketplace", sub: "connect apps, hire teammates", icon: <Storefront size={16} />, run: () => navigate("/app/settings/marketplace", { state: { fromApp: true } }) },
    { id: "settings", label: "Settings", sub: "", icon: <Settings size={16} />, run: () => navigate("/app/settings/general", { state: { fromApp: true } }) },
  ];
  const row = "gap-3 rounded-lg px-3 py-2.5 text-[15px]";
  return (
    <CommandDialog open={open} onOpenChange={(o) => !o && onClose()} title="Search" description="Jump to an agent, a group chat or a page" className="top-[12dvh] max-w-[min(640px,calc(100vw-24px))] sm:max-w-[640px]">
      <Command>
        <CommandInput placeholder="Search agents, chats and pages…" className="h-12 text-[16px]" />
        <CommandList className="max-h-[min(420px,55dvh)]">
          <CommandEmpty>Nothing matches.</CommandEmpty>
          {Object.values(bots).length > 0 && (
            <CommandGroup heading="Agents">
              {Object.values(bots).map((b) => (
                <CommandItem key={b.id} value={`${b.name} @${b.handle} ${b.label ?? ""}`} onSelect={() => go(() => navigate(`/app/bot/${b.id}`))} className={row}>
                  <Avatar bot={b} size={22} />
                  <span className="flex-1 font-medium">{b.name}</span>
                  <span className="text-[13px] text-muted-foreground">@{b.handle}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          {groups.length > 0 && (
            <CommandGroup heading="Group chats">
              {groups.map((g) => (
                <CommandItem key={g.id} value={`${g.name} group`} onSelect={() => go(() => navigate(`/app/group/${g.id}`))} className={row}>
                  <Hash size={16} className="text-muted-foreground" />
                  <span className="flex-1 font-medium">{g.name}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          <CommandGroup heading="Go to">
            {pages.map((p) => (
              <CommandItem key={p.id} value={`${p.label} ${p.sub}`} onSelect={() => go(p.run)} className={row}>
                <span className="flex w-[22px] justify-center text-muted-foreground">{p.icon}</span>
                <span className="flex-1 font-medium">{p.label}</span>
                {p.sub && <span className="text-[13px] text-muted-foreground">{p.sub}</span>}
              </CommandItem>
            ))}
          </CommandGroup>
        </CommandList>
      </Command>
    </CommandDialog>
  );
}
