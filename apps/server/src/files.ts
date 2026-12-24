// Uploaded files live in R2 under uploads/<id>: images (img_…) and any other file (fil_…). Each
// gets a signed, unguessable URL (/f/<id>/<sig>) so the model provider can fetch an image for
// vision, the bot's computer can download any of them to process it, and <img> tags can show
// images without auth headers. The signature never expires, so the URL is stable and prompt
// caching keeps working. Files that aren't images are only ever served as downloads.
import { id as newId, type Attachment, type StoredFile } from "@shipwith/core";
import { hmacSha256Hex, requireSecret, timingSafeEqual } from "./crypto";
import type { Env } from "./env";

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
/** Files that aren't images (documents, sheets, code, video). */
export const MAX_FILE_UPLOAD_BYTES = 25 * 1024 * 1024;
/** Upload ids: an image or another file. */
export const UPLOAD_ID = /^(img|fil)_[a-z0-9]+$/;
/** The largest computer file the app previews (it is buffered in the Worker). */
export const MAX_PREVIEW_BYTES = 20 * 1024 * 1024;
export const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

const signingKey = (env: Env) => `files:${requireSecret(env)}`;
const sign = async (env: Env, id: string) => (await hmacSha256Hex(signingKey(env), id)).slice(0, 32);

export async function fileUrl(env: Env, id: string): Promise<string> {
  return `${env.PUBLIC_URL.replace(/\/$/, "")}/f/${id}/${await sign(env, id)}`;
}

export async function verifyFileSig(env: Env, id: string, sig: string): Promise<boolean> {
  return timingSafeEqual(await sign(env, id), sig);
}

/** Store an image for an account (an upload, or a browser screenshot) and describe it as an attachment. */
export async function storeImage(
  env: Env,
  accountId: string,
  body: ArrayBuffer | Uint8Array,
  meta: { mime: string; name: string; width?: number; height?: number },
): Promise<Attachment> {
  return storeUpload(env, accountId, body, meta, "image");
}

/** Store any file for an account; images are the ones IMAGE_TYPES lists. */
export async function storeUpload(
  env: Env,
  accountId: string,
  body: ArrayBuffer | Uint8Array,
  meta: { mime: string; name: string; width?: number; height?: number },
  kind: Attachment["kind"] = IMAGE_TYPES.has(meta.mime) ? "image" : "file",
): Promise<Attachment> {
  const id = newId(kind === "image" ? "img" : "fil");
  await env.FILES.put(`uploads/${id}`, body, {
    httpMetadata: { contentType: meta.mime },
    customMetadata: { accountId, name: meta.name, width: String(meta.width ?? ""), height: String(meta.height ?? "") },
  });
  return { id, kind, name: meta.name, mime: meta.mime, size: body.byteLength, url: await fileUrl(env, id), width: meta.width, height: meta.height };
}

/** Re-read attachments by id, keeping only ones this account uploaded (the client's copy isn't trusted). */
export async function loadAttachments(env: Env, accountId: string, ids: unknown): Promise<Attachment[] | null> {
  if (!Array.isArray(ids) || ids.length === 0) return [];
  if (ids.length > 8) return null;
  const names = await fileNames(env, accountId, ids.filter((x): x is string => typeof x === "string"));
  const out: Attachment[] = [];
  for (const id of ids) {
    if (typeof id !== "string" || !UPLOAD_ID.test(id)) return null;
    const obj = await env.FILES.head(`uploads/${id}`);
    if (!obj || obj.customMetadata?.accountId !== accountId) return null;
    const m = obj.customMetadata;
    out.push({
      id,
      kind: id.startsWith("img_") ? "image" : "file",
      name: names.get(id) ?? (m.name || id),
      mime: obj.httpMetadata?.contentType ?? "application/octet-stream",
      size: obj.size,
      url: await fileUrl(env, id),
      width: Number(m.width) || undefined,
      height: Number(m.height) || undefined,
    });
  }
  return out;
}

// ---------------------------------------------------------------- the Files page (D1 `files`)

/** The page lists this many, newest first. */
export const FILES_MAX = 1000;

interface FileRow {
  id: string;
  project_id: string | null;
  bot_id: string | null;
  name: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  created_at: number;
}

const toFile = async (env: Env, r: FileRow): Promise<StoredFile> => ({
  id: r.id,
  kind: r.id.startsWith("img_") ? "image" : "file",
  name: r.name,
  mime: r.mime,
  size: r.size,
  url: await fileUrl(env, r.id),
  width: r.width ?? undefined,
  height: r.height ?? undefined,
  projectId: r.project_id,
  botId: r.bot_id,
  createdAt: r.created_at,
});

/** A file's name as people type it: one line, no path, at most 120 characters. */
export const cleanFileName = (name: string) => name.replace(/[^\p{L}\p{N}\p{M}_.\-() ]+/gu, "_").trim().slice(0, 120);

const insertFile = (env: Env, accountId: string, a: Attachment, at: number, projectId: string | null, botId: string | null) =>
  env.DB.prepare(`INSERT INTO files (id, account_id, project_id, bot_id, name, mime, size, width, height, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`).bind(
    a.id,
    accountId,
    projectId,
    botId,
    a.name,
    a.mime,
    a.size,
    a.width ?? null,
    a.height ?? null,
    at,
  );

/** Remember an upload, so the Files page lists it. */
export async function recordFile(env: Env, accountId: string, a: Attachment, projectId: string | null = null): Promise<StoredFile> {
  const at = Date.now();
  await insertFile(env, accountId, a, at, projectId, null).run();
  return { ...a, projectId, botId: null, createdAt: at };
}

/** Files sent in a chat belong with that agent, and with its project unless you already filed them. */
export async function filesSent(env: Env, accountId: string, ids: string[], botId: string, projectId: string | null): Promise<void> {
  if (!ids.length) return;
  await env.DB.prepare(`UPDATE files SET bot_id = ?, project_id = COALESCE(project_id, ?) WHERE account_id = ? AND bot_id IS NULL AND id IN (${ids.map(() => "?").join(",")})`)
    .bind(botId, projectId, accountId, ...ids)
    .run();
}

/**
 * The first time an account opens Files, what it sent its agents before the table existed is added
 * from the chats. Marked done only when every chat was read, so a failure is tried again next time.
 */
async function importSentFiles(env: Env, accountId: string): Promise<void> {
  if (await env.DB.prepare(`SELECT 1 FROM files_imported WHERE account_id = ?`).bind(accountId).first()) return;
  const bots = (await env.DB.prepare(`SELECT id, project_id FROM bots WHERE account_id = ?`).bind(accountId).all<{ id: string; project_id: string | null }>()).results ?? [];
  const sent = await Promise.all(bots.map(async (b) => (await env.BOT.get(env.BOT.idFromName(b.id)).sentFiles()).map((f) => insertFile(env, accountId, f.attachment, f.at, b.project_id, b.id))));
  const rows = sent.flat();
  for (let i = 0; i < rows.length; i += 50) await env.DB.batch(rows.slice(i, i + 50));
  await env.DB.prepare(`INSERT INTO files_imported (account_id, at) VALUES (?, ?) ON CONFLICT(account_id) DO NOTHING`).bind(accountId, Date.now()).run();
}

export async function listFiles(env: Env, accountId: string): Promise<{ files: StoredFile[]; more: boolean }> {
  await importSentFiles(env, accountId).catch((err) => console.error("importing sent files failed", accountId, err));
  const rows = (await env.DB.prepare(`SELECT * FROM files WHERE account_id = ? ORDER BY created_at DESC, id LIMIT ?`).bind(accountId, FILES_MAX + 1).all<FileRow>()).results ?? [];
  return { files: await Promise.all(rows.slice(0, FILES_MAX).map((r) => toFile(env, r))), more: rows.length > FILES_MAX };
}

/** Rename a file or move it to another project (null: none). Null when it isn't this account's. */
export async function updateFile(env: Env, accountId: string, id: string, change: { name?: string; projectId?: string | null }): Promise<StoredFile | null> {
  if (change.name !== undefined) await env.DB.prepare(`UPDATE files SET name = ? WHERE id = ? AND account_id = ?`).bind(change.name, id, accountId).run();
  if (change.projectId !== undefined) await env.DB.prepare(`UPDATE files SET project_id = ? WHERE id = ? AND account_id = ?`).bind(change.projectId, id, accountId).run();
  const row = await env.DB.prepare(`SELECT * FROM files WHERE id = ? AND account_id = ?`).bind(id, accountId).first<FileRow>();
  return row ? toFile(env, row) : null;
}

/** Delete a file for good: the bytes first, so a file that's gone from the list never still downloads. */
export async function deleteFile(env: Env, accountId: string, id: string): Promise<boolean> {
  const row = await env.DB.prepare(`SELECT id FROM files WHERE id = ? AND account_id = ?`).bind(id, accountId).first();
  if (!row) return false;
  await env.FILES.delete(`uploads/${id}`);
  await env.DB.prepare(`DELETE FROM files WHERE id = ? AND account_id = ?`).bind(id, accountId).run();
  return true;
}

/** The names these files go by now (they can be renamed; the stored object keeps its first name). */
async function fileNames(env: Env, accountId: string, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const rows = await env.DB.prepare(`SELECT id, name FROM files WHERE account_id = ? AND id IN (${ids.map(() => "?").join(",")})`).bind(accountId, ...ids).all<{ id: string; name: string }>();
  return new Map((rows.results ?? []).map((r) => [r.id, r.name]));
}

/** The name one file downloads as. */
export const downloadName = async (env: Env, id: string, fallback: string) => (await env.DB.prepare(`SELECT name FROM files WHERE id = ?`).bind(id).first<{ name: string }>())?.name ?? fallback;
