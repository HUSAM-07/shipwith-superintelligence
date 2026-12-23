// Starts a project. Part of the app's first load, unlike the project's page.
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { FolderKanban } from "@/components/icons";
import { board, toast } from "../lib/store";
import { Modal } from "./controls";
import { Field } from "./ui";

export const EMOJIS = ["📁", "🚀", "🛠️", "📣", "🧪", "💼", "🎨", "📈", "🧭", "🗂️", "🔬", "🏗️"];

export function NewProjectDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [form, setForm] = useState({ name: "", emoji: "🚀", description: "" });
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  useEffect(() => {
    if (open) setForm({ name: "", emoji: "🚀", description: "" });
  }, [open]);
  const create = async () => {
    if (!form.name.trim()) return;
    setBusy(true);
    try {
      const p = await board.createProject({ name: form.name.trim(), emoji: form.emoji, description: form.description });
      onClose();
      navigate(`/app/project/${p.id}`);
    } catch (err) {
      toast((err as Error).message, "err");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title="New project">
      <div className="space-y-4">
        <div className="flex flex-wrap gap-1.5">
          {EMOJIS.map((e) => (
            <button key={e} onClick={() => setForm({ ...form, emoji: e })} className={`flex h-10 w-10 items-center justify-center rounded-xl text-[20px] transition-colors ${form.emoji === e ? "bg-secondary ring-2 ring-foreground" : "bg-muted hover:bg-secondary"}`}>
              {e}
            </button>
          ))}
        </div>
        <Field label="Name">
          <input className="input" autoFocus placeholder="e.g. acme-webapp" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} onKeyDown={(e) => e.key === "Enter" && create()} />
        </Field>
        <Field label="What it's about" hint="Optional. Every agent in the project sees this.">
          <textarea className="input min-h-20 text-[14px]" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
        </Field>
        <p className="flex items-center gap-1.5 text-[13px] text-muted-foreground">
          <FolderKanban size={14} /> Projects group agents and give them a shared board of tasks.
        </p>
        <div className="flex justify-end gap-2">
          <button className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={!form.name.trim() || busy} onClick={create}>
            {busy ? "Creating…" : "Create project"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
