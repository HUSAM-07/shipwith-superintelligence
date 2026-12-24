// The spec, co-edited: the document on the right, the conversation with the agent on the left.
// You edit the document directly (it saves as you go); the agent's changes arrive as tracked
// suggestions you accept or reject, so nothing it writes lands without a yes. A quick edit runs on
// your OpenRouter key and returns in seconds; a redraft sends your coding agent back to the
// repository to rewrite the whole spec.
import type { CodingTask, SpecMessage } from "@shipwith/core";
import type { Editor } from "@tiptap/core";
import { Dialog as DialogPrimitive } from "radix-ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, ArrowUp, Check, Copy, Download, FileText, Loader2, RotateCcw, Sparkle, X } from "@/components/icons";
import { api, ApiError } from "../../../lib/api";
import { onCodingEvent, toast } from "../../../lib/store";
import { confirmAction } from "../../Confirm";
import { Segmented, timeAgo } from "../../ui";
import { readSelection, SpecDocument, useSpecEditor, type SpecSelection } from "./SpecDocument";
import { acceptSuggestion, cleanContent, listSuggestions, rejectSuggestion, suggestReplacement, suggestRevision } from "./suggestions";

type Save = "saved" | "dirty" | "saving" | "error" | "conflict";
type Mode = "Quick edit" | "Redraft";
const MODES: readonly Mode[] = ["Quick edit", "Redraft"];
const SAVE_DELAY = 900;

/** The spec as saved: Markdown, with pending suggestions left out. */
const savedMarkdown = (editor: Editor) => (editor.markdown ? editor.markdown.serialize(cleanContent(editor.getJSON())) : editor.getText()).trim();

/**
 * Markdown as the editor would write it. The agent's Markdown and the editor's differ in small ways
 * (list markers, blank lines), so specs are compared in this form: opening a spec mustn't save it.
 */
const normalize = (editor: Editor, md: string) => (editor.markdown ? editor.markdown.serialize(cleanContent(editor.markdown.parse(md))) : md).trim();

const KIND_LABEL: Record<SpecMessage["kind"], string> = { selection: "Selection", document: "Whole spec", redraft: "Redraft" };

export function SpecWorkspace({ taskId, open, onClose, onTask }: { taskId: string; open: boolean; onClose: () => void; onTask: (t: CodingTask) => void }) {
  const [task, setTask] = useState<CodingTask | null>(null);
  const [messages, setMessages] = useState<SpecMessage[]>([]);

  useEffect(() => {
    if (!open) return;
    const load = () =>
      api.codingTask(taskId).then((r) => {
        setTask(r.task);
        setMessages(r.messages);
      });
    load().catch((e) => toast((e as Error).message, "err"));
    return onCodingEvent((e) => {
      if (e.type === "resynced" || (e.type === "coding.updated" && e.taskId === taskId)) load().catch(() => {});
    });
  }, [taskId, open]);

  return (
    <DialogPrimitive.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content
          className="fixed inset-0 z-50 flex flex-col bg-background outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0"
          onEscapeKeyDown={(e) => {
            // Escape belongs to the editor's toolbar first.
            if ((e.target as HTMLElement | null)?.closest(".ProseMirror, [data-spec-menu]")) e.preventDefault();
          }}
          aria-describedby={undefined}
        >
          <DialogPrimitive.Title className="sr-only">Spec</DialogPrimitive.Title>
          {task?.spec != null ? (
            <Workspace key={task.id} task={task} messages={messages} onTask={(t) => {
                setTask(t);
                onTask(t);
              }} onMessages={setMessages} onClose={onClose} />
          ) : (
            <div className="grid flex-1 place-items-center">
              <Loader2 size={18} className="animate-spin text-muted-foreground" />
            </div>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

function Workspace({ task, messages, onTask, onMessages, onClose }: { task: CodingTask; messages: SpecMessage[]; onTask: (t: CodingTask) => void; onMessages: (m: SpecMessage[]) => void; onClose: () => void }) {
  const editable = task.stage === "spec_review";
  const redrafting = task.stage === "drafting_spec";
  const [save, setSave] = useState<Save>("saved");
  const [pending, setPending] = useState<ReturnType<typeof listSuggestions>>([]);
  const [thinking, setThinking] = useState<string | null>(null);
  const [remote, setRemote] = useState(false);
  const [tab, setTab] = useState<"Document" | "Conversation">("Document");

  // What the server has, as far as this tab knows: its version and its text.
  const base = useRef({ version: task.specVersion, spec: (task.spec ?? "").trim() });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inflight = useRef<Promise<void> | null>(null);

  const editorRef = useRef<Editor | null>(null);
  const onTaskRef = useRef(onTask);
  onTaskRef.current = onTask;

  /** Saves now if there's anything unsaved. Resolves when the spec on the server is this tab's. */
  const flush = useCallback(
    async (force = false): Promise<void> => {
      if (timer.current) clearTimeout(timer.current);
      if (inflight.current) await inflight.current;
      const e = editorRef.current;
      if (!e || !e.isEditable) return;
      const spec = savedMarkdown(e);
      if (spec === base.current.spec && !force) return;
      if (!spec) return setSave("dirty"); // an empty spec isn't saved
      setSave("saving");
      const p = api
        .editSpec(task.id, spec, force ? undefined : base.current.version)
        .then((t) => {
          base.current = { version: t.specVersion, spec };
          setSave(savedMarkdown(e) === spec ? "saved" : "dirty");
          onTaskRef.current(t);
        })
        .catch((err) => {
          setSave(err instanceof ApiError && err.status === 409 ? "conflict" : "error");
          throw err;
        })
        .finally(() => {
          inflight.current = null;
        });
      inflight.current = p.catch(() => {});
      return p;
    },
    [task.id],
  );

  const onUpdate = useCallback(
    (e: Editor) => {
      setPending(listSuggestions(e));
      const same = savedMarkdown(e) === base.current.spec;
      setSave((s) => (s === "conflict" ? s : same ? "saved" : "dirty"));
      if (timer.current) clearTimeout(timer.current);
      if (!same) timer.current = setTimeout(() => void flush().catch(() => {}), SAVE_DELAY);
    },
    [flush],
  );
  const editor = useSpecEditor({ markdown: task.spec ?? "", editable, onUpdate });
  if (editor && editorRef.current !== editor) base.current.spec = normalize(editor, task.spec ?? "");
  editorRef.current = editor;

  // The task changed on the server: take the new spec if it's someone else's and nothing here is unsaved.
  useEffect(() => {
    const e = editorRef.current;
    if (!e || task.specVersion === base.current.version) return;
    const spec = normalize(e, task.spec ?? "");
    if (spec === base.current.spec) {
      base.current.version = task.specVersion;
      return;
    }
    if (inflight.current) return; // our own save; its result sets the base
    if ((save === "saved" && !listSuggestions(e).length) || redrafting) {
      base.current = { version: task.specVersion, spec };
      e.commands.setContent(task.spec ?? "", { contentType: "markdown", emitUpdate: false });
      setPending([]);
      setRemote(false);
    } else setRemote(true);
  }, [task.specVersion, task.spec]); // eslint-disable-line react-hooks/exhaustive-deps

  // Save on the way out.
  useEffect(() => () => void flush().catch(() => {}), [flush]);

  const loadTheirs = () => {
    const e = editorRef.current;
    if (!e) return;
    base.current = { version: task.specVersion, spec: normalize(e, task.spec ?? "") };
    e.commands.setContent(task.spec ?? "", { contentType: "markdown", emitUpdate: false });
    setPending([]);
    setSave("saved");
    setRemote(false);
  };

  const reportError = (err: unknown) => {
    const e = err as ApiError;
    if (e.code === "no_key") toast("Quick edits run on your OpenRouter key. Connect one in the Marketplace.", "err");
    else toast(e.message, "err");
  };

  /** A rewrite of the selected passage, shown in place as a suggestion. */
  const askSelection = async (instruction: string, sel: SpecSelection) => {
    const e = editorRef.current;
    if (!e) return;
    setThinking("Rewriting the selection");
    try {
      await flush();
      const r = await api.suggestSpec(task.id, instruction, { text: sel.text, before: sel.before, after: sel.after });
      if (r.mode !== "selection") return;
      // The text may have moved while the agent worked; find the passage again if so.
      const now = readSelection(e, sel.from, sel.to);
      if (now.text !== sel.text) return toast("The passage changed while the agent worked. Select it and ask again.", "err");
      if (r.replacement.trim() === sel.text.trim()) return toast(r.note || "The agent left the passage as it was.");
      suggestReplacement(e, sel.from, sel.to, r.replacement);
      e.commands.focus();
    } catch (err) {
      reportError(err);
    } finally {
      setThinking(null);
      setTab("Document");
    }
  };

  /** A change to the whole spec: a quick revision shown as suggestions, or a redraft by the coding agent. */
  const askDocument = async (instruction: string, mode: Mode) => {
    const e = editorRef.current;
    if (!e) return;
    try {
      await flush();
      if (mode === "Redraft") {
        onTask(await api.requestChanges(task.id, instruction));
        return;
      }
      setThinking("Revising the spec");
      const r = await api.suggestSpec(task.id, instruction, null);
      if (r.mode !== "document") return;
      const ids = suggestRevision(e, r.spec);
      if (!ids.length) toast(r.note || "The agent didn't change anything.");
    } catch (err) {
      reportError(err);
    } finally {
      setThinking(null);
    }
  };

  const approve = async () => {
    try {
      await flush();
      onTask(await api.approveSpec(task.id));
      onClose();
    } catch (err) {
      reportError(err);
    }
  };

  const close = async () => {
    const e = editorRef.current;
    if (e && listSuggestions(e).length && !(await confirmAction({ title: "Close with suggestions pending?", body: "The agent's suggestions you haven't accepted are dropped. Your own edits are saved.", action: "Close and drop them" }))) return;
    try {
      await flush();
    } catch {
      if (!(await confirmAction({ title: "Close without saving?", body: "Your latest edits couldn't be saved. Closing now loses them.", action: "Close anyway" }))) return;
    }
    onClose();
  };

  const markdown = () => (editorRef.current ? savedMarkdown(editorRef.current) : task.spec ?? "");
  const copy = () => navigator.clipboard.writeText(markdown()).then(() => toast("Copied the spec as Markdown"));
  const download = () => {
    const url = URL.createObjectURL(new Blob([markdown() + "\n"], { type: "text/markdown" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: `${task.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "spec"}.md` });
    a.click();
    URL.revokeObjectURL(url);
  };

  const status =
    save === "saving" ? "Saving…" : save === "dirty" ? "Unsaved" : save === "error" ? "Couldn't save" : save === "conflict" ? "Changed elsewhere" : `Saved · v${task.specVersion}`;

  if (!editor) return null;
  return (
    <>
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-border px-3 sm:px-4">
        <button className="btn btn-ghost btn-icon h-9" aria-label="Close" onClick={() => void close()}>
          <X size={16} />
        </button>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[14px] font-medium">{task.title}</div>
          <div className="truncate text-[12px] text-muted-foreground">
            Spec · <span className="font-mono">{task.branch}</span>
          </div>
        </div>
        <Segmented className="w-56 md:hidden" value={tab} options={["Document", "Conversation"] as const} onChange={setTab} />
        {editable && (
          <button className="btn btn-primary h-9 max-md:hidden" disabled={!!pending.length || save === "conflict" || !!thinking} title={pending.length ? "Accept or reject the agent's suggestions first" : undefined} onClick={() => void approve()}>
            <Check size={14} /> Approve spec
          </button>
        )}
      </header>

      <div className="flex min-h-0 flex-1">
        <Conversation
          className={tab === "Conversation" ? "flex" : "max-md:hidden"}
          messages={messages}
          thinking={thinking}
          redrafting={redrafting}
          editable={editable}
          pending={pending}
          onFocus={(id) => {
            const s = pending.find((p) => p.id === id);
            if (!s) return;
            editor.chain().focus().setTextSelection(s.pos).scrollIntoView().run();
            setTab("Document");
          }}
          onAccept={(id) => acceptSuggestion(editor, id)}
          onReject={(id) => rejectSuggestion(editor, id)}
          onAcceptAll={() => pending.forEach((p) => acceptSuggestion(editor, p.id))}
          onRejectAll={() => pending.forEach((p) => rejectSuggestion(editor, p.id))}
          onAsk={(text, mode) => askDocument(text, mode)}
        />

        <main className={`min-w-0 flex-1 overflow-y-auto bg-muted/50 px-3 py-4 sm:px-6 sm:py-6 ${tab === "Document" ? "" : "max-md:hidden"}`}>
          <div className="mx-auto flex max-w-[760px] flex-col overflow-hidden rounded-xl bg-card shadow-card">
            <div className="flex h-11 items-center gap-2 border-b border-border px-4">
              <FileText size={14} className="text-muted-foreground" />
              <span className="text-[13px] font-medium">SPEC.md</span>
              <span className={`text-[12px] ${save === "error" || save === "conflict" ? "text-destructive" : "text-muted-foreground"}`}>{status}</span>
              {save === "error" && (
                <button className="btn btn-ghost h-7 px-2 text-[12px]" onClick={() => void flush().catch(() => {})}>
                  <RotateCcw size={12} /> Retry
                </button>
              )}
              <span className="flex-1" />
              <button className="btn btn-ghost btn-icon size-8" aria-label="Copy as Markdown" title="Copy as Markdown" onClick={() => void copy()}>
                <Copy size={14} />
              </button>
              <button className="btn btn-ghost btn-icon size-8" aria-label="Download SPEC.md" title="Download SPEC.md" onClick={download}>
                <Download size={14} />
              </button>
            </div>

            {(save === "conflict" || remote) && (
              <Banner tone="warn">
                <span className="flex-1">{save === "conflict" ? "Someone else saved the spec while you were editing." : "The spec changed on the server."} Keep your version, or load theirs?</span>
                <button className="btn btn-ghost h-7 px-2.5 text-[12px]" onClick={loadTheirs}>
                  Load theirs
                </button>
                <button className="btn btn-outline h-7 px-2.5 text-[12px]" onClick={() => void flush(true).then(() => setRemote(false)).catch(() => {})}>
                  Keep mine
                </button>
              </Banner>
            )}
            {redrafting && (
              <Banner>
                <Loader2 size={13} className="animate-spin" />
                <span className="flex-1 shimmer-text">Your coding agent is rereading the repository and redrafting the spec.</span>
              </Banner>
            )}
            {!editable && !redrafting && <Banner>This spec is approved. It's read-only now.</Banner>}

            <div className="px-5 py-5 sm:px-8 sm:py-7">
              <SpecDocument editor={editor} onAsk={askSelection} />
            </div>
          </div>
          {editable && (
            <div className="mx-auto mt-3 flex max-w-[760px] justify-end md:hidden">
              <button className="btn btn-primary h-10 w-full" disabled={!!pending.length || save === "conflict" || !!thinking} onClick={() => void approve()}>
                <Check size={14} /> Approve spec
              </button>
            </div>
          )}
        </main>
      </div>
    </>
  );
}

function Banner({ tone, children }: { tone?: "warn"; children: React.ReactNode }) {
  return <div className={`flex flex-wrap items-center gap-2 border-b border-border px-4 py-2 text-[12.5px] ${tone === "warn" ? "bg-destructive-subtle text-foreground" : "bg-muted text-foreground-2"}`}>{tone === "warn" && <AlertTriangle size={13} className="text-destructive" />}{children}</div>;
}

function Conversation(props: {
  className: string;
  messages: SpecMessage[];
  thinking: string | null;
  redrafting: boolean;
  editable: boolean;
  pending: ReturnType<typeof listSuggestions>;
  onFocus: (id: string) => void;
  onAccept: (id: string) => void;
  onReject: (id: string) => void;
  onAcceptAll: () => void;
  onRejectAll: () => void;
  onAsk: (text: string, mode: Mode) => Promise<void>;
}) {
  const { messages, thinking, redrafting, editable, pending } = props;
  const [text, setText] = useState("");
  const [mode, setMode] = useState<Mode>("Quick edit");
  const [sending, setSending] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  // A block body: scrollIntoView returns a promise in newer browsers, and an effect may only return a cleanup.
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [messages.length, thinking, redrafting]);

  const send = async () => {
    const t = text.trim();
    if (!t || sending) return;
    setSending(true);
    setText("");
    try {
      await props.onAsk(t, mode);
    } finally {
      setSending(false);
    }
  };
  const busy = sending || !!thinking || redrafting;
  const hint = useMemo(() => (mode === "Quick edit" ? "Suggests changes here for you to accept or reject." : "Your coding agent rereads the repository and rewrites the spec."), [mode]);

  return (
    <aside className={`w-full shrink-0 flex-col border-r border-border md:flex md:w-[340px] lg:w-[380px] ${props.className}`}>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4">
        {!messages.length && !thinking && (
          <div className="rounded-xl bg-muted px-4 py-3 text-[13px] text-foreground-2">
            <div className="mb-1 flex items-center gap-1.5 font-medium text-foreground">
              <Sparkle size={14} /> Edit the spec together
            </div>
            Type in the document to change it yourself. Select a passage and choose <span className="font-medium">Ask agent</span> to have it rewritten, or ask for a change to the whole spec below.
          </div>
        )}
        {messages.map((m) =>
          m.role === "user" ? (
            <div key={m.seq} className="flex justify-end">
              <div className="max-w-[85%] rounded-2xl rounded-br-md bg-secondary px-3.5 py-2 text-[13.5px] whitespace-pre-wrap">
                <div className="mb-0.5 text-[11px] text-muted-foreground">{KIND_LABEL[m.kind]}</div>
                {m.text}
              </div>
            </div>
          ) : (
            <div key={m.seq} className="flex gap-2.5">
              <span className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground">
                <Sparkle size={12} weight="fill" />
              </span>
              <div className="min-w-0 flex-1 text-[13.5px] text-foreground-2">
                {m.text}
                <div className="mt-0.5 text-[11px] text-tertiary">{timeAgo(m.at)}</div>
              </div>
            </div>
          ),
        )}
        {(thinking || redrafting) && (
          <div className="flex items-center gap-2.5 text-[13px] text-muted-foreground">
            <span className="grid size-6 place-items-center rounded-full bg-muted">
              <Loader2 size={12} className="animate-spin" />
            </span>
            <span className="shimmer-text">{thinking ?? "Redrafting with the repository"}…</span>
          </div>
        )}
        <div ref={end} />
      </div>

      {pending.length > 0 && (
        <div className="border-t border-border px-3 py-2.5">
          <div className="mb-1.5 flex items-center gap-2 px-1 text-[12px]">
            <span className="font-medium">
              {pending.length} suggested change{pending.length === 1 ? "" : "s"}
            </span>
            <span className="flex-1" />
            <button className="btn btn-ghost h-7 px-2 text-[12px]" onClick={props.onRejectAll}>
              Reject all
            </button>
            <button className="btn btn-secondary h-7 px-2.5 text-[12px]" onClick={props.onAcceptAll}>
              Accept all
            </button>
          </div>
          <ul className="max-h-44 space-y-1 overflow-y-auto">
            {pending.map((p) => (
              <li key={p.id} className="group flex items-center gap-1 rounded-lg px-1 hover:bg-accent">
                <button className="min-w-0 flex-1 py-1.5 pl-1 text-left text-[12.5px]" onClick={() => props.onFocus(p.id)}>
                  {p.removed && <span className="spec-del line-clamp-1">{p.removed}</span>}
                  {p.inserted && <span className="spec-ins line-clamp-1">{p.inserted}</span>}
                </button>
                <button className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-background hover:text-foreground" aria-label="Reject" title="Reject" onClick={() => props.onReject(p.id)}>
                  <X size={13} />
                </button>
                <button className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-background hover:text-foreground" aria-label="Accept" title="Accept" onClick={() => props.onAccept(p.id)}>
                  <Check size={13} />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {editable && (
        <form
          className="border-t border-border p-3"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <div className="rounded-xl bg-background inset-ring inset-ring-input focus-within:inset-ring-ring">
            <textarea
              className="block max-h-40 min-h-[68px] w-full resize-none bg-transparent px-3.5 pt-3 text-[14px] outline-none placeholder:text-tertiary"
              placeholder={mode === "Quick edit" ? "Ask for a change to the spec" : "What should the redraft change?"}
              value={text}
              disabled={busy}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void send();
                }
              }}
            />
            <div className="flex items-center gap-2 px-2 pb-2">
              <Segmented className="w-52" value={mode} options={MODES} onChange={setMode} />
              <span className="flex-1" />
              <button type="submit" aria-label="Send" disabled={!text.trim() || busy} className="grid size-8 place-items-center rounded-full bg-primary text-primary-foreground transition-opacity disabled:opacity-40">
                {sending ? <Loader2 size={14} className="animate-spin" /> : <ArrowUp size={14} weight="bold" />}
              </button>
            </div>
          </div>
          <p className="mt-1.5 px-1 text-[11.5px] text-muted-foreground">
            {hint}
            {mode === "Quick edit" && (
              <>
                {" "}
                Uses your <Link to="/app/settings/marketplace/openrouter" className="underline underline-offset-2">OpenRouter key</Link>.
              </>
            )}
          </p>
        </form>
      )}
    </aside>
  );
}
