// The task page's tabs (03 §6.2). Spec: the document, the council's findings with who raised them,
// and the open-questions checklist that gates approval. Changes: the diff by source (all, latest
// turn, a turn, a commit) with line comments that become feedback. Checks: verify results and
// GitHub checks, the newest failure open with its log. Review: AI findings by file and the review
// guide. Preview: the live preview panel (04) and the deploy. Activity: agent events per turn.
import type { AgentEvent, CodeFinding, Question, ReviewStop, TaskState } from "@shipwith/core";
import { AlertTriangle, Check, ExternalLink, FileText, Loader2, MessageSquare, Pencil, Terminal, X } from "@/components/icons";
import { useEffect, useMemo, useState } from "react";
import { api, type TaskActivityRow, type TaskCommandBody, type TaskDiff, type TaskSnapshot } from "../../../lib/api";
import { FileDiff } from "../../kobra/file-diff";
import { TaskList, TaskListItem } from "../../kobra/task-list";
import { Markdown } from "../../Markdown";
import { PreviewPanel } from "../../preview/PreviewPanel";
import { Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceDescription, TraceLine, TraceTitle } from "../../ui/trace";
import { activityByTurn, checkRows, diffSources, feedbackText, findingsByFile, specFindings, splitDiff, visibleFiles, type LineComment } from "./task.logic";

type Send = (b: TaskCommandBody, key?: string) => Promise<boolean>;

const SEVERITY_TONE: Record<string, string> = { blocker: "bg-destructive-subtle text-destructive", major: "bg-warning-subtle text-warning", minor: "bg-info-subtle text-info", nit: "bg-muted text-muted-foreground" };
const STATUS_LABEL: Record<string, string> = { open: "Open", fixed: "Fixed", disputed: "Disputed", wontfix: "Won't fix" };

function Pill({ tone, children }: { tone: string; children: React.ReactNode }) {
  return <span className={`inline-flex h-5 items-center rounded-full px-2 text-[11.5px] font-medium ${tone}`}>{children}</span>;
}

function Section({ title, aside, children }: { title: string; aside?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <div className="flex items-center gap-2">
        <h3 className="text-[13px] font-medium text-foreground-2">{title}</h3>
        <span className="ml-auto">{aside}</span>
      </div>
      {children}
    </section>
  );
}

// ---------------------------------------------------------------- Spec

export function SpecTab({ s, busy, send }: { s: TaskState; busy: string | null; send: Send }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [feedback, setFeedback] = useState("");
  const editable = s.stage === "spec_approval";
  const findings = specFindings(s.findings);
  return (
    <div className="space-y-5">
      {s.questions.length > 0 && (
        <Section title={`Questions (${s.questions.filter((q) => q.answer || q.skipped).length} of ${s.questions.length} answered)`}>
          <ul className="space-y-2">
            {s.questions.map((q) => (
              <QuestionRow key={q.id} q={q} disabled={!!busy || !editable} send={send} />
            ))}
          </ul>
        </Section>
      )}
      <Section
        title={`Spec${s.specVersion ? ` · v${s.specVersion}` : ""}`}
        aside={
          editable &&
          editing === null && (
            <button className="btn h-8 text-[13px]" onClick={() => setEditing(s.spec ?? "")}>
              <Pencil size={14} /> Edit
            </button>
          )
        }
      >
        {editing !== null ? (
          <div className="space-y-2">
            <textarea aria-label="Spec" className="input min-h-[360px] w-full font-mono text-[13px]" value={editing} onChange={(e) => setEditing(e.target.value)} />
            <div className="flex justify-end gap-2">
              <button className="btn h-9" onClick={() => setEditing(null)}>
                Discard
              </button>
              <button className="btn btn-primary h-9" disabled={!!busy || !editing.trim()} onClick={async () => (await send({ type: "spec.edit", spec: editing, baseVersion: s.specVersion })) && setEditing(null)}>
                Save
              </button>
            </div>
          </div>
        ) : s.spec ? (
          <div className="rounded-xl bg-muted/50 p-4 inset-ring inset-ring-border">
            <Markdown text={s.spec} />
          </div>
        ) : (
          <p className="flex items-center gap-2 text-[13px] text-muted-foreground">
            <Loader2 size={14} className="animate-spin" /> The writer is reading the repository and drafting the spec.
          </p>
        )}
      </Section>
      <Section title={`Council${s.council.round ? ` · ${s.council.round} round${s.council.round === 1 ? "" : "s"}` : ""}`} aside={s.council.reviewers.length > 0 && <span className="text-[12px] text-muted-foreground">{s.council.reviewers.map((r) => r.label).join(" · ")}</span>}>
        {s.council.note && <p className="text-[13px] text-muted-foreground">{s.council.note}</p>}
        {findings.length === 0 ? (
          <p className="text-[13px] text-muted-foreground">{s.council.round ? "No findings." : "The council reviews the spec once it's drafted."}</p>
        ) : (
          <ul className="space-y-2">
            {findings.map((f) => (
              <li key={f.id} className="rounded-xl bg-muted/60 p-3 text-[13px] inset-ring inset-ring-border">
                <div className="flex flex-wrap items-center gap-2">
                  <Pill tone={SEVERITY_TONE[f.severity]}>{f.severity}</Pill>
                  <span className="font-medium">{f.section}</span>
                  <span className="ml-auto text-[12px] text-muted-foreground">
                    Raised by {f.raisedBy.join(", ")} · {STATUS_LABEL[f.status]}
                    {f.status === "fixed" && f.fixedIn ? ` in v${f.fixedIn}` : ""}
                  </span>
                </div>
                <p className="mt-1.5 text-foreground-2">{f.problem}</p>
                {f.proposal && <p className="mt-1 text-muted-foreground">Proposal: {f.proposal}</p>}
                {f.response && <p className="mt-1 text-muted-foreground">Writer: {f.response}</p>}
              </li>
            ))}
          </ul>
        )}
      </Section>
      {editable && (
        <Section title="Ask for changes">
          <textarea aria-label="Changes to the spec" className="input min-h-[80px] w-full text-[13px]" placeholder="What should the writer change?" value={feedback} onChange={(e) => setFeedback(e.target.value)} />
          <div className="flex justify-end">
            <button className="btn h-9" disabled={!!busy || !feedback.trim()} onClick={async () => (await send({ type: "spec.request_changes", feedback })) && setFeedback("")}>
              Redraft with this
            </button>
          </div>
        </Section>
      )}
    </div>
  );
}

function QuestionRow({ q, disabled, send }: { q: Question; disabled: boolean; send: Send }) {
  const [answer, setAnswer] = useState(q.answer ?? "");
  const done = !!q.answer || q.skipped;
  return (
    <li className="rounded-xl bg-muted/60 p-3 text-[13px] inset-ring inset-ring-border">
      <div className="flex items-start gap-2">
        <span className={`mt-0.5 ${done ? "text-success" : "text-warning"}`}>{done ? <Check size={14} /> : <MessageSquare size={14} />}</span>
        <div className="min-w-0 flex-1 space-y-1">
          <p className="font-medium">{q.question}</p>
          <p className="text-muted-foreground">
            {q.why} <span className="text-[12px]">· {q.source === "dispute" ? "a disputed blocker" : q.source === "agent" ? "asked by the agent" : `from ${q.source}`}</span>
          </p>
          {done ? (
            <p className="text-foreground-2">{q.skipped ? "Skipped" : `Answer: ${q.answer}`}</p>
          ) : (
            <>
              {q.options?.length ? (
                <div className="flex flex-wrap gap-1.5">
                  {q.options.map((o) => (
                    <button key={o} className="btn h-7 text-[12.5px]" disabled={disabled} onClick={() => send({ type: "question.answer", questionId: q.id, answer: o })}>
                      {o}
                    </button>
                  ))}
                </div>
              ) : null}
              <div className="flex gap-2">
                <input aria-label={`Answer: ${q.question}`} className="input h-8 min-w-0 flex-1 text-[13px]" value={answer} placeholder="Your answer" onChange={(e) => setAnswer(e.target.value)} />
                <button className="btn h-8 text-[13px]" disabled={disabled || !answer.trim()} onClick={() => send({ type: "question.answer", questionId: q.id, answer })}>
                  Answer
                </button>
                <button className="btn h-8 text-[13px] text-muted-foreground" disabled={disabled} onClick={() => send({ type: "question.answer", questionId: q.id, skip: true })}>
                  Skip
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </li>
  );
}

// ---------------------------------------------------------------- Changes

export function ChangesTab({ s, busy, send }: { s: TaskState; busy: string | null; send: Send }) {
  const [source, setSource] = useState("all");
  const [diff, setDiff] = useState<TaskDiff | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hideTests, setHideTests] = useState(false);
  const [hideWhitespace, setHideWhitespace] = useState(false);
  const [comments, setComments] = useState<LineComment[]>([]);
  const [draft, setDraft] = useState<{ path: string; line: string; text: string } | null>(null);
  const [note, setNote] = useState("");
  const head = s.pr?.headSha ?? s.turns.findLast((t) => t.sha)?.sha ?? null;
  useEffect(() => {
    if (!head) return;
    setError(null);
    api
      .taskDiff(s.id, source)
      .then(setDiff)
      .catch((e) => setError((e as Error).message));
  }, [s.id, source, head]);
  const files = useMemo(() => visibleFiles(splitDiff(diff?.diff ?? ""), { hideTests, hideWhitespace }), [diff, hideTests, hideWhitespace]);
  const canAsk = !!s.pr && (s.stage === "human_review" || s.stage === "ai_review");
  if (!head) return <p className="text-[13px] text-muted-foreground">No changes yet: the builder hasn't pushed a commit.</p>;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3 text-[13px]">
        <label className="flex items-center gap-2">
          <span className="text-muted-foreground">Show</span>
          <select aria-label="Diff source" className="input h-8 text-[13px]" value={source} onChange={(e) => setSource(e.target.value)}>
            {diffSources(diff?.turns ?? []).map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-1.5">
          <input type="checkbox" checked={hideTests} onChange={(e) => setHideTests(e.target.checked)} /> Hide tests
        </label>
        <label className="flex items-center gap-1.5">
          <input type="checkbox" checked={hideWhitespace} onChange={(e) => setHideWhitespace(e.target.checked)} /> Hide whitespace-only
        </label>
        {diff && <span className="ml-auto font-mono text-[12px] text-muted-foreground">{`${diff.base.slice(0, 12)}…${diff.head.slice(0, 7)}`}</span>}
      </div>
      {error && <p className="text-[13px] text-destructive">{error}</p>}
      {!diff && !error && <div className="h-40 animate-pulse rounded-xl bg-muted" />}
      {diff && (
        <div className="grid gap-3 xl:grid-cols-[220px_minmax(0,1fr)]">
          <nav aria-label="Changed files" className="min-w-0 space-y-0.5 text-[12.5px]">
            {files.map((f) => (
              <a key={f.path} href={`#diff-${encodeURIComponent(f.path)}`} className="flex min-w-0 items-center gap-1.5 rounded-md px-2 py-1 hover:bg-muted">
                <FileText size={13} className="shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate font-mono">{f.path}</span>
                <span className="tabular-nums text-success">+{f.added}</span>
                <span className="tabular-nums text-destructive">−{f.removed}</span>
              </a>
            ))}
            {!files.length && <p className="px-2 text-muted-foreground">No files{hideTests || hideWhitespace ? " (filtered)" : ""}.</p>}
          </nav>
          <div className="min-w-0 space-y-3">
            {files.map((f) => (
              <div key={f.path} id={`diff-${encodeURIComponent(f.path)}`} className="space-y-1.5">
                <FileDiff path={f.path}>{f.patch}</FileDiff>
                {canAsk && (
                  <button className="text-[12px] text-muted-foreground hover:text-foreground" onClick={() => setDraft({ path: f.path, line: "", text: "" })}>
                    <MessageSquare size={12} className="mr-1 inline" />
                    Comment on a line
                  </button>
                )}
                {draft?.path === f.path && (
                  <div className="flex flex-wrap gap-2">
                    <input aria-label="Line" className="input h-8 w-20 text-[13px]" inputMode="numeric" placeholder="Line" value={draft.line} onChange={(e) => setDraft({ ...draft, line: e.target.value.replace(/\D/g, "") })} />
                    <input aria-label="Comment" className="input h-8 min-w-0 flex-1 text-[13px]" placeholder="What should change here?" value={draft.text} onChange={(e) => setDraft({ ...draft, text: e.target.value })} />
                    <button
                      className="btn h-8 text-[13px]"
                      disabled={!draft.line || !draft.text.trim()}
                      onClick={() => {
                        setComments((c) => [...c, { path: draft.path, line: Number(draft.line), text: draft.text }]);
                        setDraft(null);
                      }}
                    >
                      Add
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
      {canAsk && (
        <FeedbackBox
          note={note}
          setNote={setNote}
          comments={comments}
          onRemove={(i) => setComments((c) => c.filter((_, j) => j !== i))}
          busy={!!busy}
          onSend={async () => {
            if (await send({ type: "pr.request_changes", feedback: feedbackText(note, comments) })) {
              setNote("");
              setComments([]);
            }
          }}
        />
      )}
    </div>
  );
}

function FeedbackBox({ note, setNote, comments, onRemove, busy, onSend }: { note: string; setNote: (s: string) => void; comments: LineComment[]; onRemove: (i: number) => void; busy: boolean; onSend: () => void }) {
  return (
    <div className="space-y-2 rounded-xl bg-muted/60 p-3 inset-ring inset-ring-border">
      {comments.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label="Line comments">
          {comments.map((c, i) => (
            <li key={`${c.path}:${c.line}:${i}`} className="inline-flex max-w-full items-center gap-1 rounded-full bg-card px-2.5 py-1 text-[12px] shadow-card">
              <span className="truncate font-mono">
                {c.path}:{c.line}
              </span>
              <span className="truncate text-muted-foreground">{c.text}</span>
              <button aria-label="Remove comment" onClick={() => onRemove(i)} className="text-muted-foreground hover:text-foreground">
                <X size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <textarea aria-label="Feedback" className="input min-h-[64px] w-full text-[13px]" placeholder="Request changes: the builder gets this, and it's posted as a review on the PR." value={note} onChange={(e) => setNote(e.target.value)} />
      <div className="flex justify-end">
        <button className="btn h-9" disabled={busy || (!note.trim() && !comments.length)} onClick={onSend}>
          Request changes
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Checks

export function ChecksTab({ s }: { s: TaskState }) {
  const rows = checkRows(s);
  const firstFailure = rows.find((r) => r.status === "failed")?.key;
  if (!rows.length) return <p className="text-[13px] text-muted-foreground">{s.watch?.noChecksReported ? "This repository has no CI checks on the pull request." : "No checks have run yet."}</p>;
  return (
    <Trace className="gap-1">
      {rows.map((r) => (
        <TraceCollapsible key={r.key} defaultOpen={r.key === firstFailure}>
          <TraceCollapsibleTrigger>
            <TraceLine status={r.status === "failed" ? "error" : r.status === "running" ? "running" : r.status === "skipped" ? "pending" : undefined}>
              <span className={r.status === "passed" ? "text-success" : r.status === "failed" ? "text-destructive" : "text-muted-foreground"}>{r.status === "running" ? <Loader2 size={14} className="animate-spin" /> : r.status === "failed" ? <AlertTriangle size={14} /> : <Check size={14} />}</span>
              <TraceTitle>{r.name}</TraceTitle>
              <span className="text-[12px] text-muted-foreground">{r.source === "verify" ? "verify" : "GitHub"}</span>
            </TraceLine>
          </TraceCollapsibleTrigger>
          <TraceCollapsibleContent>
            <TraceDescription className="space-y-1.5 pl-6">
              <span className="block font-mono text-[12px]">{r.detail}</span>
              {r.url && (
                <a className="inline-flex items-center gap-1 text-[12px] underline" href={r.url} target="_blank" rel="noreferrer">
                  Open on GitHub <ExternalLink size={11} />
                </a>
              )}
              {r.tail && <pre className="max-h-[320px] overflow-auto rounded-lg bg-muted p-2.5 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap text-foreground-2">{r.tail}</pre>}
            </TraceDescription>
          </TraceCollapsibleContent>
        </TraceCollapsible>
      ))}
    </Trace>
  );
}

// ---------------------------------------------------------------- Review

export function ReviewTab({ s, busy, send }: { s: TaskState; busy: string | null; send: Send }) {
  const groups = findingsByFile(s.findings);
  const guide = s.review.guide;
  const [ask, setAsk] = useState("");
  const canAsk = !!s.pr && (s.stage === "human_review" || s.stage === "ai_review");
  const askAbout = (st: ReviewStop) => setAsk(`About ${st.file}:${st.startLine}-${st.endLine}: `);
  return (
    <div className="space-y-5">
      <Section title="Review guide" aside={guide?.stale && <Pill tone="bg-warning-subtle text-warning">Stale: the head moved</Pill>}>
        {!guide ? (
          <p className="text-[13px] text-muted-foreground">{s.stage === "ai_review" ? "Written after the AI review finishes." : "Written when the pull request is ready for you."}</p>
        ) : (
          <div className="space-y-2">
            {guide.summary && <p className="text-[13px] text-foreground-2">{guide.summary}</p>}
            <TaskList title={`${guide.stops.length} stops`} empty="No stops">
              {guide.stops.map((st, i) => (
                <TaskListItem key={`${st.file}${i}`} status="pending">
                  <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                    <span className="font-mono text-[12.5px] font-medium">
                      {i + 1}. {st.file}:{st.startLine}-{st.endLine}
                    </span>
                    {st.attention && <Pill tone="bg-warning-subtle text-warning">{st.attention}</Pill>}
                    <span className="text-muted-foreground">{st.why}</span>
                    {canAsk && (
                      <button className="text-[12px] underline" onClick={() => askAbout(st)}>
                        Ask about this stop
                      </button>
                    )}
                  </span>
                </TaskListItem>
              ))}
            </TaskList>
            {guide.notes.length > 0 && (
              <ul className="list-disc space-y-0.5 pl-5 text-[13px] text-muted-foreground">
                {guide.notes.map((n) => (
                  <li key={n}>{n}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </Section>
      <Section title={`AI review${s.review.round ? ` · round ${s.review.round}` : ""}`} aside={s.review.reviewers.length > 0 && <span className="text-[12px] text-muted-foreground">{s.review.reviewers.map((r) => r.label).join(" · ")}</span>}>
        {s.review.note && <p className="text-[13px] text-muted-foreground">{s.review.note}</p>}
        {!groups.length ? (
          <p className="text-[13px] text-muted-foreground">{s.review.round ? "No findings." : "The AI review runs once the pull request is open."}</p>
        ) : (
          <div className="space-y-3">
            {groups.map((g) => (
              <div key={g.file}>
                <h4 className="mb-1 font-mono text-[12.5px] font-medium">{g.file}</h4>
                <ul className="space-y-1.5">
                  {g.findings.map((f) => (
                    <FindingRow key={f.id} f={f} />
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </Section>
      {canAsk && (
        <Section title="Ask for changes">
          <textarea aria-label="Question or change" className="input min-h-[64px] w-full text-[13px]" value={ask} onChange={(e) => setAsk(e.target.value)} placeholder="Ask the builder to change something; it's posted on the PR too." />
          <div className="flex justify-end">
            <button className="btn h-9" disabled={!!busy || !ask.trim()} onClick={async () => (await send({ type: "pr.request_changes", feedback: ask })) && setAsk("")}>
              Send to the builder
            </button>
          </div>
        </Section>
      )}
    </div>
  );
}

function FindingRow({ f }: { f: CodeFinding }) {
  const resolved = f.status === "fixed" || f.status === "wontfix";
  return (
    <li className={`rounded-xl bg-muted/60 p-3 text-[13px] inset-ring inset-ring-border ${resolved ? "opacity-70" : ""}`}>
      <div className="flex flex-wrap items-center gap-2">
        <Pill tone={SEVERITY_TONE[f.severity]}>{f.severity}</Pill>
        <span className="font-medium">{f.title}</span>
        <span className="font-mono text-[12px] text-muted-foreground">
          :{f.line}
          {f.outOfHunk ? " (not on a changed line)" : ""}
        </span>
        <span className="ml-auto text-[12px] text-muted-foreground">
          {STATUS_LABEL[f.status]} · {f.raisedBy.join(", ")}
        </span>
      </div>
      <p className="mt-1.5 whitespace-pre-wrap text-foreground-2">{f.body}</p>
      {f.response && <p className="mt-1 text-muted-foreground">Builder: {f.response}</p>}
    </li>
  );
}

// ---------------------------------------------------------------- Preview

export function PreviewTab({ s }: { s: TaskState }) {
  return (
    <div className="space-y-3">
      {s.deployUrl && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl bg-muted/60 p-3 text-[13px] inset-ring inset-ring-border">
          <span className="font-medium">Production</span>
          <a className="inline-flex items-center gap-1 font-mono underline" href={s.deployUrl} target="_blank" rel="noreferrer">
            {s.deployUrl} <ExternalLink size={12} />
          </a>
          {s.monitor && (
            <span className={`ml-auto ${s.monitor.regressed ? "text-destructive" : "text-muted-foreground"}`}>
              {s.monitor.regressed ? `Check failed: ${s.monitor.regressed}` : `${s.monitor.probes} check${s.monitor.probes === 1 ? "" : "s"} passed${s.stage === "monitoring" ? ", watching" : ""}`}
            </span>
          )}
        </div>
      )}
      <PreviewPanel className="h-[560px]" />
    </div>
  );
}

// ---------------------------------------------------------------- Activity

export function ActivityTab({ s, activity, outbox }: { s: TaskState; activity: TaskActivityRow[]; outbox: TaskSnapshot["outbox"] }) {
  const turns = useMemo(() => activityByTurn(s, activity), [s, activity]);
  const stuck = outbox.filter((o) => o.status === "failed");
  return (
    <div className="space-y-4">
      {stuck.length > 0 && (
        <div role="alert" className="rounded-xl bg-destructive-subtle p-3 text-[13px] text-destructive">
          {stuck.map((o) => (
            <p key={o.id}>
              {o.type} gave up after {o.attempts} tries: {o.lastError}
            </p>
          ))}
        </div>
      )}
      {!turns.length && <p className="text-[13px] text-muted-foreground">The agents' tool calls and messages show here as they work.</p>}
      {turns.map((t) => (
        <section key={t.turnId} className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
            <span className={`font-medium ${t.status === "failed" ? "text-destructive" : "text-foreground-2"}`}>{t.title}</span>
            {t.label && <span className="text-muted-foreground">{t.label}</span>}
            {t.usage && (
              <span className="ml-auto text-muted-foreground tabular-nums">
                {Math.round((t.usage.tokensIn + t.usage.tokensOut) / 100) / 10}k tokens{t.usage.costUsd != null ? ` · $${t.usage.costUsd.toFixed(3)}` : ""}
              </span>
            )}
          </div>
          <ul className="max-h-[320px] space-y-1 overflow-y-auto rounded-xl bg-muted p-2 text-[13px] inset-ring inset-ring-border">
            {t.rows.map((r) => (
              <ActivityRow key={r.key} e={r.event} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function ActivityRow({ e }: { e: AgentEvent }) {
  return (
    <li className="flex min-w-0 items-start gap-2 rounded-lg px-2 py-1.5">
      {e.type === "message.updated" ? (
        <span className="line-clamp-3 min-w-0 flex-1 whitespace-pre-wrap text-foreground-2">{e.text}</span>
      ) : e.type === "item.updated" ? (
        <>
          <span className="mt-0.5 shrink-0 text-muted-foreground">{e.status === "running" ? <Loader2 size={13} className="animate-spin" /> : e.status === "failed" ? <AlertTriangle size={13} className="text-destructive" /> : e.kind === "file_change" ? <Pencil size={13} /> : <Terminal size={13} />}</span>
          <span className="min-w-0 flex-1">
            <span className="font-medium">{e.name}</span> <span className="font-mono text-[12px] break-all text-muted-foreground">{e.detail}</span>
          </span>
        </>
      ) : e.type === "turn.terminal" ? (
        <span className="text-destructive">{e.error}</span>
      ) : null}
    </li>
  );
}
