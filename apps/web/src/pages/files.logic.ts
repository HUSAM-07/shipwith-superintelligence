// What the Files page shows from the list of uploads: one folder per project, what's outside any
// project, and the search and order you picked. Pure, so it's tested without a browser.
import type { Project, StoredFile } from "@shipwith/core";

/** The folder of files that belong to no project, as it stands in the address. */
export const LOOSE = "unsorted";

export interface FileFolder {
  /** The project's id, or `LOOSE`. */
  id: string;
  name: string;
  count: number;
  /** The newest file's time; null for an empty folder. */
  updatedAt: number | null;
}

export type FileSort = "newest" | "oldest" | "name";
export const FILE_SORTS: { id: FileSort; label: string }[] = [
  { id: "newest", label: "Newest first" },
  { id: "oldest", label: "Oldest first" },
  { id: "name", label: "Name" },
];

const folderOf = (f: StoredFile, projects: Map<string, Project>) => (f.projectId && projects.has(f.projectId) ? f.projectId : LOOSE);

/** Every project (an empty one is a place to put files), then the loose files if there are any. */
export function foldersOf(files: StoredFile[], projects: Project[]): FileFolder[] {
  const byId = new Map(projects.map((p) => [p.id, p]));
  const folder = (id: string, name: string): FileFolder => {
    const mine = files.filter((f) => folderOf(f, byId) === id);
    return { id, name, count: mine.length, updatedAt: mine.length ? Math.max(...mine.map((f) => f.createdAt)) : null };
  };
  const loose = folder(LOOSE, "Not in a project");
  return [...projects.map((p) => folder(p.id, p.name)), ...(loose.count ? [loose] : [])];
}

export function filesIn(files: StoredFile[], folderId: string, projects: Project[]): StoredFile[] {
  const byId = new Map(projects.map((p) => [p.id, p]));
  return files.filter((f) => folderOf(f, byId) === folderId);
}

export function arrange(files: StoredFile[], query: string, sort: FileSort): StoredFile[] {
  const q = query.trim().toLowerCase();
  const found = q ? files.filter((f) => f.name.toLowerCase().includes(q)) : [...files];
  return found.sort((a, b) => (sort === "name" ? a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }) : sort === "oldest" ? a.createdAt - b.createdAt : b.createdAt - a.createdAt));
}

export type ArtKind = "pdf" | "sheet" | "doc";
const EXT = /\.([a-z0-9]{1,5})$/i;

/** How a file that isn't an image is drawn: its layout and the tag on it. */
export function artOf(f: Pick<StoredFile, "name" | "mime">): { kind: ArtKind; tag: string } {
  const ext = EXT.exec(f.name)?.[1]?.toLowerCase() ?? "";
  const kind = ext === "pdf" || f.mime === "application/pdf" ? "pdf" : ["xls", "xlsx", "csv", "tsv", "numbers", "ods"].includes(ext) || /spreadsheet|csv/.test(f.mime) ? "sheet" : "doc";
  return { kind, tag: (ext || (kind === "pdf" ? "pdf" : "file")).toUpperCase() };
}

export const fileSize = (n: number): string => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
