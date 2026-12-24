// What you've written but the server doesn't have yet: a draft per conversation (text, goal, files)
// and messages on their way or that failed. Drafts live here, not in the composer, so switching
// chats loses nothing and uploads carry on. Both survive a reload of the tab, for the same account;
// in the Mac app they survive its window being let go (letGo.ts) and a restart too.
import { useSyncExternalStore } from "react";
import type { Attachment } from "@shipwith/core";
import type { PendingAttachment } from "../components/chat/ComposerAttachments";
import { api } from "./api";
import { ACCEPTED_IMAGES, prepareImage } from "./images";
import { desktop } from "./desktop";
import { UNSENT_KEY } from "./session";

/** A message of yours the server hasn't confirmed. A retry reuses `id`, so it can't arrive twice. */
export interface OutboxItem {
  id: string;
  text: string;
  attachments: Attachment[];
  createdAt: number;
  status: "sending" | "failed";
  error?: string;
}
export type Outbox = Record<string, OutboxItem[]>;

export interface Draft {
  text: string;
  /** Rides on the next message, then clears. */
  goal: string | null;
  files: PendingAttachment[];
}

/** A browser can have several tabs, each with its own drafts; the Mac app has one window, which comes and goes. */
const store = () => (desktop ? localStorage : sessionStorage);

const EMPTY: Draft = { text: "", goal: null, files: [] };
const drafts = new Map<string, Draft>();
const subs = new Set<() => void>();
let outbox: Outbox = {};
/** Whose they are; nothing is saved before that's known. */
let account: string | null = null;

interface Saved {
  account: string;
  drafts: Record<string, { text: string; goal: string | null; attachments: Attachment[] }>;
  outbox: Outbox;
}

function save() {
  if (!account) return;
  const kept: Saved = { account, drafts: {}, outbox };
  // Files still uploading can't outlive the page.
  for (const [key, d] of drafts) kept.drafts[key] = { text: d.text, goal: d.goal, attachments: d.files.flatMap((f) => f.attachment ?? []) };
  try {
    store().setItem(UNSENT_KEY, JSON.stringify(kept));
  } catch {
    // storage unavailable or full: kept until the page closes
  }
}

/** Brings back what this account left in this tab. Returns its outbox, where nothing is on its way any more. */
export function restoreUnsent(accountId: string): Outbox {
  if (account === accountId) return outbox;
  account = accountId;
  outbox = {};
  try {
    const kept = JSON.parse(store().getItem(UNSENT_KEY) ?? "null") as Saved | null;
    if (kept?.account === accountId) {
      for (const [key, d] of Object.entries(kept.drafts)) drafts.set(key, { text: d.text, goal: d.goal, files: d.attachments.map(landed) });
      outbox = Object.fromEntries(Object.entries(kept.outbox).map(([id, items]) => [id, items.map((i) => (i.status === "sending" ? { ...i, status: "failed" as const, error: "The page closed before this was confirmed." } : i))]));
    }
  } catch {
    // unreadable: start clean
  }
  save();
  subs.forEach((f) => f());
  return outbox;
}

export function saveOutbox(next: Outbox): void {
  outbox = next;
  save();
}

/** Whether something is under way that the page has to stay open for: an upload, a message being sent. */
export function unfinished(): boolean {
  return [...drafts.values()].some((d) => d.files.some((f) => !f.attachment)) || Object.values(outbox).some((items) => items.some((i) => i.status === "sending"));
}

// ---------------------------------------------------------------- drafts

export const getDraft = (key: string): Draft => drafts.get(key) ?? EMPTY;

export function updateDraft(key: string, change: (d: Draft) => Partial<Draft>): void {
  const was = getDraft(key);
  const d = { ...was, ...change(was) };
  if (!d.text && !d.goal && !d.files.length) drafts.delete(key);
  else drafts.set(key, d);
  save();
  subs.forEach((f) => f());
}

const subscribe = (fn: () => void) => {
  subs.add(fn);
  return () => void subs.delete(fn);
};
export const useDraft = (key: string): Draft => useSyncExternalStore(subscribe, () => getDraft(key));

export type ComposerState = "empty" | "uploading" | "upload_failed" | "ready";

/** What the composer can do now. Only `ready` sends: a file that failed is retried or removed first, never left out quietly. */
export function composerState(d: Draft): ComposerState {
  if (d.files.some((f) => f.error)) return "upload_failed";
  if (d.files.some((f) => !f.attachment)) return "uploading";
  return d.text.trim() || d.files.length ? "ready" : "empty";
}

/** Empties a draft into what to send. */
export function takeDraft(key: string): { text: string; attachments: Attachment[]; draft: Draft } {
  const draft = getDraft(key);
  const text = draft.text.trim();
  updateDraft(key, () => EMPTY);
  for (const f of draft.files) forget(f);
  return { text: draft.goal ? `Goal: ${draft.goal}\n\n${text}` : text, attachments: draft.files.flatMap((f) => f.attachment ?? []), draft };
}

/** Puts back a draft that couldn't be sent, unless something new was started meanwhile. */
export function restoreDraft(key: string, d: Draft): void {
  updateDraft(key, (now) => (now === EMPTY ? { ...d, files: d.files.flatMap((f) => (f.attachment ? landed(f.attachment) : [])) } : {}));
}

// ---------------------------------------------------------------- files

const MAX_FILES = 8;
/** Largest attachment that isn't an image (the server's cap). */
const MAX_FILE_BYTES = 25 * 1024 * 1024;
/** The files behind uploads that haven't landed, for a retry. */
const sources = new Map<string, File>();

const landed = (a: Attachment): PendingAttachment => ({ key: a.id, name: a.name, preview: a.kind === "image" ? a.url : undefined, progress: 100, attachment: a });

function forget(f: PendingAttachment) {
  sources.delete(f.key);
  if (f.preview?.startsWith("blob:")) URL.revokeObjectURL(f.preview);
}

function patchFile(key: string, fileKey: string, patch: Partial<PendingAttachment>) {
  if (getDraft(key).files.some((f) => f.key === fileKey)) updateDraft(key, (d) => ({ files: d.files.map((f) => (f.key === fileKey ? { ...f, ...patch } : f)) }));
}

/** Uploads a file of the draft, or uploads it again after a failure. */
export async function uploadFile(key: string, fileKey: string): Promise<void> {
  const file = sources.get(fileKey);
  if (!file) return;
  patchFile(key, fileKey, { error: undefined, progress: 0 });
  try {
    // Vision-ready images are resized first; anything else uploads as it is.
    const prepared = ACCEPTED_IMAGES.includes(file.type) ? await prepareImage(file) : { blob: file as Blob, name: file.name };
    const attachment = await api.upload(prepared, (progress) => patchFile(key, fileKey, { progress }));
    patchFile(key, fileKey, { attachment, progress: 100 });
    sources.delete(fileKey);
  } catch (err) {
    patchFile(key, fileKey, { error: (err as Error).message });
  }
}

/** Adds files to a draft and starts uploading them. Returns why any were left out. */
export function addFiles(key: string, files: Iterable<File>): string[] {
  const refused: string[] = [];
  for (const file of files) {
    const image = ACCEPTED_IMAGES.includes(file.type);
    if (!image && file.size > MAX_FILE_BYTES) refused.push(`${file.name}: files can be up to 25 MB`);
    else if (getDraft(key).files.length >= MAX_FILES) refused.push(`${file.name}: a message can carry up to ${MAX_FILES} files`);
    else {
      const fileKey = crypto.randomUUID();
      sources.set(fileKey, file);
      updateDraft(key, (d) => ({ files: [...d.files, { key: fileKey, name: file.name, preview: image ? URL.createObjectURL(file) : undefined, progress: 0 }] }));
      void uploadFile(key, fileKey);
    }
  }
  return refused;
}

/** Adds something already uploaded (a screenshot from the preview panel). */
export function addAttachment(key: string, a: Attachment): void {
  updateDraft(key, (d) => (d.files.length >= MAX_FILES || d.files.some((f) => f.attachment?.id === a.id) ? {} : { files: [...d.files, landed(a)] }));
}

export function removeFile(key: string, fileKey: string): void {
  const f = getDraft(key).files.find((x) => x.key === fileKey);
  if (f) forget(f);
  updateDraft(key, (d) => ({ files: d.files.filter((x) => x.key !== fileKey) }));
}
