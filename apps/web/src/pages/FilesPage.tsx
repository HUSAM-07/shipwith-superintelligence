// Files: everything you've uploaded, in a folder per project (agentsUI's Folders overview and
// detail screens, on real data). A file sent in a chat is filed under that agent's project; here
// you upload, find, rename, move and delete them, or start a chat with one.
import type { BotSummary, Project, StoredFile } from "@shipwith/core";
import { useMemo, useRef, useState, type CSSProperties, type DragEvent, type ReactNode } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Check, Download, Folder, LayoutGrid, Menu as ListIcon, MessageCircle, MoreHorizontal, Pencil, Plus, Search, SquareKanban, Trash2, Upload, X } from "@/components/icons";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { DocArt, FolderGlyph } from "../components/agents-ui/screens/files/files";
import { confirmAction } from "../components/Confirm";
import { LoadError } from "../components/LoadError";
import { Avatar, timeAgo } from "../components/ui";
import { api } from "../lib/api";
import { useAction, useLoad } from "../lib/async";
import { ACCEPTED_IMAGES, prepareImage } from "../lib/images";
import { toast, useStore } from "../lib/store";
import { addAttachment } from "../lib/unsent";
import { arrange, artOf, FILE_SORTS, filesIn, fileSize, foldersOf, LOOSE, type FileFolder, type FileSort } from "./files.logic";
import { Page, PageHeader } from "./AppPages";

const WIDTH = 960;
const RECENT = 8;
const MAX_BYTES = 25 * 1024 * 1024;
const VIEW_KEY = "shipwith.files.view";

/** A file on its way up. It leaves the list when it lands; a failed one stays until retried or dismissed. */
interface Sending {
  key: string;
  file: File;
  projectId: string | null;
  progress: number;
  error?: string;
}

export function FilesPage({ onNewProject }: { onNewProject: () => void }) {
  const { folder: folderId } = useParams();
  const projects = useStore((s) => s.projects);
  const list = useLoad(() => api.uploads(), []);
  const [sending, setSending] = useState<Sending[]>([]);

  const send = async (item: Sending) => {
    const patch = (p: Partial<Sending>) => setSending((all) => all.map((s) => (s.key === item.key ? { ...s, ...p } : s)));
    patch({ error: undefined, progress: 0 });
    try {
      const body = ACCEPTED_IMAGES.includes(item.file.type) ? await prepareImage(item.file) : { blob: item.file as Blob, name: item.file.name };
      const stored = await api.upload(body, (progress) => patch({ progress }), item.projectId);
      list.set((d) => ({ ...d, files: [stored, ...d.files] }));
      setSending((all) => all.filter((s) => s.key !== item.key));
    } catch (err) {
      patch({ error: (err as Error).message });
    }
  };
  const upload = (files: Iterable<File>, projectId: string | null) => {
    for (const file of files) {
      if (!ACCEPTED_IMAGES.includes(file.type) && file.size > MAX_BYTES) {
        toast(`${file.name}: files can be up to 25 MB`, "err");
        continue;
      }
      const item: Sending = { key: crypto.randomUUID(), file, projectId, progress: 0 };
      setSending((all) => [item, ...all]);
      void send(item);
    }
  };
  const changed = (f: StoredFile) => list.set((d) => ({ ...d, files: d.files.map((x) => (x.id === f.id ? f : x)) }));
  const removed = (id: string) => list.set((d) => ({ ...d, files: d.files.filter((x) => x.id !== id) }));

  const project = projects.find((p) => p.id === folderId);
  if (folderId && folderId !== LOOSE && !project) return <Navigate to="/app/files" replace />;
  const shared = {
    projects,
    sending: folderId ? sending.filter((s) => (s.projectId ?? LOOSE) === folderId) : sending,
    onRetry: (s: Sending) => void send(s),
    onDismiss: (key: string) => setSending((all) => all.filter((s) => s.key !== key)),
    onChanged: changed,
    onRemoved: removed,
  };

  if (!list.data) {
    return (
      <div className="flex h-full flex-1 flex-col">
        <PageHeader width={WIDTH} title={project?.name ?? "Files"} sub={folderId ? undefined : SUB} icon={<Folder size={21} weight="bold" />} />
        <Page width={WIDTH}>{list.error ? <LoadError what="your files" error={list.error} onRetry={list.reload} /> : <Skeleton />}</Page>
      </div>
    );
  }
  return folderId ? (
    <FolderDetail key={folderId} name={project?.name ?? "Not in a project"} project={project} files={filesIn(list.data.files, folderId, projects)} onUpload={(f) => upload(f, project?.id ?? null)} {...shared} />
  ) : (
    <Overview files={list.data.files} more={list.data.more} onUpload={(f) => upload(f, null)} onNewProject={onNewProject} {...shared} />
  );
}

const SUB = "What you've uploaded, sorted by project";

interface Shared {
  projects: Project[];
  sending: Sending[];
  onRetry: (s: Sending) => void;
  onDismiss: (key: string) => void;
  onChanged: (f: StoredFile) => void;
  onRemoved: (id: string) => void;
}

// ---------------------------------------------------------------- overview

function Overview({ files, more, onUpload, onNewProject, ...shared }: Shared & { files: StoredFile[]; more: boolean; onUpload: (f: Iterable<File>) => void; onNewProject: () => void }) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<FileSort>("newest");
  const [view, setView] = useView();
  const folders = useMemo(() => foldersOf(files, shared.projects), [files, shared.projects]);
  const q = query.trim().toLowerCase();
  const shownFolders = folders.filter((f) => f.name.toLowerCase().includes(q));
  const found = arrange(files, query, sort);
  const shown = q ? found : found.slice(0, RECENT);

  return (
    <DropArea onDrop={onUpload} label="Drop to upload">
      <PageHeader width={WIDTH} title="Files" sub={SUB} icon={<Folder size={21} weight="bold" />} actions={<UploadButton onPick={onUpload} />} />
      <Page width={WIDTH}>
        <div className="aui-root aui-fs space-y-9">
          {files.length + folders.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <SearchBox label="Search files and projects" value={query} onChange={setQuery} />
              <SortMenu value={sort} onChange={setSort} />
              <ViewToggle value={view} onChange={setView} />
            </div>
          )}

          <section aria-labelledby="files-folders">
            <div className="flex min-h-8 items-center justify-between gap-3">
              <h2 id="files-folders" className="section-label">
                Projects · {folders.filter((f) => f.id !== LOOSE).length}
              </h2>
              <button type="button" className="btn btn-ghost h-8 px-2.5 text-[13px]" onClick={onNewProject}>
                <Plus size={14} /> New project
              </button>
            </div>
            {shownFolders.length ? (
              <Folders folders={shownFolders} view={view} />
            ) : (
              <p className="py-4 text-[13px] text-muted-foreground">{q ? `No project matches “${query.trim()}”.` : "Each project gets a folder here. Files you send its agents land in it."}</p>
            )}
          </section>

          <section aria-labelledby="files-recent">
            <h2 id="files-recent" className="section-label flex min-h-8 items-center">
              {q ? `Files · ${found.length}` : "Recent files"}
            </h2>
            {shown.length + shared.sending.length > 0 ? (
              <Tiles files={shown} view={view} {...shared} />
            ) : q ? (
              <p className="py-4 text-[13px] text-muted-foreground">No file matches “{query.trim()}”.</p>
            ) : (
              <EmptyDrop onPick={onUpload} />
            )}
            {more && <p className="mt-4 text-[12.5px] text-muted-foreground">These are your 1,000 newest files. Older ones are still in the chats you sent them in.</p>}
          </section>
        </div>
      </Page>
    </DropArea>
  );
}

function Folders({ folders, view }: { folders: FileFolder[]; view: View }) {
  const count = (n: number) => `${n} file${n === 1 ? "" : "s"}`;
  if (view === "list") {
    return (
      <div className="aui-fs-folder-list">
        <div className="aui-fs-folder-list__head" aria-hidden="true">
          <span>Name</span>
          <span className="aui-fs-folder-list__when">Last file</span>
          <span>Files</span>
        </div>
        {folders.map((f) => (
          <Link key={f.id} to={`/app/files/${f.id}`} className="aui-fs-folder" data-view="list" aria-label={`${f.name}, ${count(f.count)}`}>
            <FolderGlyph />
            <b className="truncate">{f.name}</b>
            <span className="aui-fs-meta aui-fs-folder-list__when">{f.updatedAt ? timeAgo(f.updatedAt) : "–"}</span>
            <span className="aui-fs-meta tabular-nums">{f.count}</span>
          </Link>
        ))}
      </div>
    );
  }
  return (
    <div className="aui-fs-folders">
      {folders.map((f, i) => (
        <Link key={f.id} to={`/app/files/${f.id}`} className="aui-fs-folder aui-fs-rise" style={{ "--i": Math.min(i, 8) } as CSSProperties}>
          <FolderGlyph />
          <span className="aui-fs-folder__text">
            <b className="truncate">{f.name}</b>
            <span className="aui-fs-meta">
              {count(f.count)}
              {f.updatedAt && ` · ${timeAgo(f.updatedAt)}`}
            </span>
          </span>
        </Link>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- a folder

function FolderDetail({ name, project, files, onUpload, ...shared }: Shared & { name: string; project?: Project; files: StoredFile[]; onUpload: (f: Iterable<File>) => void }) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<FileSort>("newest");
  const [view, setView] = useView();
  const shown = arrange(files, query, sort);
  return (
    <DropArea onDrop={onUpload} label={`Drop to add to ${name}`}>
      <header className="shrink-0 px-5 pt-16 pb-2 sm:px-8 md:pt-6">
        <div className="mx-auto" style={{ maxWidth: WIDTH }}>
          <Link to="/app/files" className="-ml-1.5 inline-flex h-8 items-center gap-1.5 rounded-md px-1.5 text-[13px] text-muted-foreground transition-colors hover:text-foreground">
            <ArrowLeft size={14} /> Files
          </Link>
          <div className="aui-fs mt-1 flex flex-wrap items-center gap-3">
            <FolderGlyph size={34} />
            <div className="min-w-0 flex-1">
              <h1 className="truncate text-display-md font-medium">{name}</h1>
              <p className="truncate text-[14px] text-muted-foreground">
                {files.length} file{files.length === 1 ? "" : "s"}
                {files.length > 0 && ` · ${fileSize(files.reduce((n, f) => n + f.size, 0))}`}
              </p>
            </div>
            {project && (
              <Link to={`/app/project/${project.id}`} className="btn btn-outline h-9 max-sm:w-9 max-sm:p-0" aria-label="Open project">
                <SquareKanban size={15} /> <span className="max-sm:hidden">Open project</span>
              </Link>
            )}
            <UploadButton onPick={onUpload} />
          </div>
        </div>
      </header>
      <Page width={WIDTH}>
        <div className="aui-root aui-fs">
          {files.length > 1 && (
            <div className="flex flex-wrap items-center gap-2">
              <SearchBox label={`Search ${name}`} value={query} onChange={setQuery} />
              <SortMenu value={sort} onChange={setSort} />
              <ViewToggle value={view} onChange={setView} />
            </div>
          )}
          {shown.length + shared.sending.length > 0 ? (
            <Tiles files={shown} view={view} {...shared} />
          ) : files.length ? (
            <p className="py-6 text-[13px] text-muted-foreground">No file matches “{query.trim()}”.</p>
          ) : (
            <EmptyDrop onPick={onUpload} project={project} />
          )}
        </div>
      </Page>
    </DropArea>
  );
}

// ---------------------------------------------------------------- tiles

function Tiles({ files, view, sending, onRetry, onDismiss, ...rest }: Shared & { files: StoredFile[]; view: View }) {
  return (
    <ul className="aui-fs-grid" data-view={view}>
      {sending.map((s) => (
        <li key={s.key} className="aui-fs-tile">
          <span className="aui-fs-tile__preview">
            <span className="aui-fs-tile__doc">
              <DocArt {...artOf({ name: s.file.name, mime: s.file.type })} />
              {!s.error && (
                <span className="aui-fs-tile__progress" role="progressbar" aria-valuenow={s.progress} aria-valuemin={0} aria-valuemax={100} aria-label={`Uploading ${s.file.name}`}>
                  <i style={{ width: `${s.progress}%` }} />
                </span>
              )}
            </span>
          </span>
          <b className="aui-fs-tile__name block truncate">{s.file.name}</b>
          {s.error ? (
            <span role="alert" className="block text-[12px] text-destructive">
              {s.error}{" "}
              <button type="button" className="font-medium underline underline-offset-2" onClick={() => onRetry(s)}>
                Try again
              </button>{" "}
              <button type="button" className="text-muted-foreground hover:text-foreground" onClick={() => onDismiss(s.key)}>
                Dismiss
              </button>
            </span>
          ) : (
            <span className="aui-fs-meta">Uploading… {s.progress}%</span>
          )}
        </li>
      ))}
      {files.map((f, i) => (
        <FileTile key={f.id} file={f} index={i} {...rest} />
      ))}
    </ul>
  );
}

function FileTile({ file, index, projects, onChanged, onRemoved }: Omit<Shared, "sending" | "onRetry" | "onDismiss"> & { file: StoredFile; index: number }) {
  const bots = useStore((s) => s.bots);
  const navigate = useNavigate();
  const { busy, run } = useAction();
  const [renaming, setRenaming] = useState(false);
  const nameField = useRef<HTMLInputElement>(null);
  const [broken, setBroken] = useState(false);
  const image = file.kind === "image" && !broken;
  const agents = Object.values(bots).filter((b) => !b.hidden);

  /** The menu holds focus until it has closed, so the name field takes it then. */
  const focusName = (e: Event) => {
    if (!nameField.current) return;
    e.preventDefault();
    nameField.current.focus();
  };
  const save = (change: { name?: string; projectId?: string | null }, done?: string) => run(async () => onChanged(await api.updateUpload(file.id, change)), done);
  const rename = async (name: string) => {
    if (name.trim() && name.trim() !== file.name && !(await save({ name: name.trim() }))) return;
    setRenaming(false);
  };
  const remove = async () => {
    if (!(await confirmAction({ title: `Delete ${file.name}?`, body: "The file is deleted for good. Messages you sent it in stay, but it can't be opened from them any more.", action: "Delete file" }))) return;
    await run(async () => {
      await api.deleteUpload(file.id);
      onRemoved(file.id);
    }, `Deleted ${file.name}`);
  };
  const chatWith = (b: BotSummary) => {
    addAttachment(`bot:${b.id}`, file);
    navigate(`/app/bot/${b.id}`);
  };

  return (
    <li className={cn("aui-fs-tile group aui-fs-rise", busy && "opacity-60")} style={{ "--i": Math.min(index, 8) } as CSSProperties}>
      <a href={file.url} target="_blank" rel="noreferrer" className="aui-fs-tile__btn" aria-label={`${image ? "Open" : "Download"} ${file.name}`}>
        <span className="aui-fs-tile__preview">
          <span className="aui-fs-tile__doc">{image ? <img src={file.url} alt="" loading="lazy" onError={() => setBroken(true)} /> : <DocArt {...artOf(file)} />}</span>
        </span>
      </a>
      {renaming ? (
        <input
          ref={nameField}
          aria-label="File name"
          className="input mt-1.5 h-8 text-[13px]"
          defaultValue={file.name}
          disabled={busy}
          maxLength={120}
          // The name without its extension, which people rarely mean to change.
          onFocus={(e) => e.target.setSelectionRange(0, file.name.lastIndexOf(".") > 0 ? file.name.lastIndexOf(".") : file.name.length)}
          onBlur={(e) => void rename(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
            if (e.key === "Escape") {
              e.currentTarget.value = file.name;
              e.currentTarget.blur();
            }
          }}
        />
      ) : (
        <b className="aui-fs-tile__name block truncate" title={file.name}>
          {file.name}
        </b>
      )}
      <span className="aui-fs-meta">
        <span className="truncate">
          {timeAgo(file.createdAt)} · {fileSize(file.size)}
          {file.botId && bots[file.botId] && ` · sent to ${bots[file.botId].name}`}
        </span>
      </span>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            disabled={busy}
            aria-label={`More for ${file.name}`}
            className="aui-fs-tile__more absolute top-3 right-3 flex size-8 items-center justify-center rounded-lg bg-card text-foreground-2 opacity-0 shadow-card transition-opacity group-hover:opacity-100 hover:text-foreground focus-visible:opacity-100 data-[state=open]:opacity-100 pointer-coarse:opacity-100"
          >
            <MoreHorizontal size={16} weight="bold" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-[210px] rounded-2xl p-1.5" onCloseAutoFocus={focusName}>
          {agents.length > 0 && (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger className={ITEM}>
                <MessageCircle size={16} /> Use in a chat
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="max-h-72 w-[210px] overflow-y-auto rounded-2xl p-1.5">
                {agents.map((b) => (
                  <DropdownMenuItem key={b.id} className={ITEM} onSelect={() => chatWith(b)}>
                    <Avatar bot={b} size={20} /> <span className="truncate">{b.name}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          )}
          <DropdownMenuItem asChild className={ITEM}>
            <a href={file.url} target="_blank" rel="noreferrer" download={file.name}>
              <Download size={16} /> {image ? "Open full size" : "Download"}
            </a>
          </DropdownMenuItem>
          <DropdownMenuItem className={ITEM} onSelect={() => setRenaming(true)}>
            <Pencil size={16} /> Rename
          </DropdownMenuItem>
          {projects.length > 0 && (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger className={ITEM}>
                <Folder size={16} /> Move to
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="max-h-72 w-[210px] overflow-y-auto rounded-2xl p-1.5">
                {[...projects.map((p) => ({ id: p.id as string | null, name: p.name })), { id: null, name: "Not in a project" }].map((p) => (
                  <DropdownMenuItem key={p.id ?? LOOSE} className={ITEM} disabled={p.id === file.projectId} onSelect={() => void save({ projectId: p.id }, p.id ? `Moved to ${p.name}` : "Taken out of its project")}>
                    <span className="min-w-0 flex-1 truncate">{p.name}</span>
                    {p.id === file.projectId && <Check size={14} />}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" className={ITEM} onSelect={() => void remove()}>
            <Trash2 size={16} /> Delete…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}
const ITEM = "gap-2.5 rounded-lg py-2 text-[14px]";

// ---------------------------------------------------------------- parts

function UploadButton({ onPick, className }: { onPick: (f: Iterable<File>) => void; className?: string }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        aria-label="Choose files"
        onChange={(e) => {
          onPick([...(e.target.files ?? [])]);
          e.target.value = "";
        }}
      />
      <button type="button" className={cn("btn btn-primary h-9", className)} onClick={() => input.current?.click()}>
        <Upload size={15} /> Upload
      </button>
    </>
  );
}

function EmptyDrop({ onPick, project }: { onPick: (f: Iterable<File>) => void; project?: Project }) {
  return (
    <div className="mt-3 flex flex-col items-center gap-3 rounded-2xl border border-dashed border-strong px-6 py-12 text-center">
      <FolderGlyph size={40} />
      <div>
        <p className="text-[15px] font-medium">No files yet</p>
        <p className="mt-1 max-w-sm text-[13px] text-muted-foreground">
          Drop files here, or upload them. {project ? `What you send ${project.name}'s agents in a chat lands here too.` : "What you send your agents in a chat shows up here too."}
        </p>
      </div>
      <UploadButton onPick={onPick} />
    </div>
  );
}

/** The whole page takes dropped files; the overlay shows only while some are held over it. */
function DropArea({ onDrop, label, children }: { onDrop: (f: Iterable<File>) => void; label: string; children: ReactNode }) {
  const [over, setOver] = useState(false);
  const files = (e: DragEvent) => e.dataTransfer.types.includes("Files");
  return (
    <div
      className="relative flex h-full flex-1 flex-col"
      onDragOver={(e) => {
        if (!files(e)) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setOver(false)}
      onDrop={(e) => {
        if (!files(e)) return;
        e.preventDefault();
        setOver(false);
        onDrop([...e.dataTransfer.files]);
      }}
    >
      {children}
      {over && (
        <div className="aui-root aui-fs">
          <div className="aui-fs-drop" aria-hidden="true">
            <span className="aui-fs-drop__card">
              <Upload size={16} /> {label}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

function SearchBox({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-full bg-muted px-3 text-muted-foreground focus-within:ring-2 focus-within:ring-ring sm:max-w-72">
      <Search size={15} className="shrink-0" />
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && onChange("")}
        placeholder={label}
        aria-label={label}
        className="h-full min-w-0 flex-1 bg-transparent text-[14px] text-foreground outline-none placeholder:text-muted-foreground pointer-coarse:text-[16px]"
      />
      {value && (
        <button type="button" onClick={() => onChange("")} aria-label="Clear search" className="flex size-6 shrink-0 items-center justify-center rounded-full hover:bg-secondary hover:text-foreground">
          <X size={12} />
        </button>
      )}
    </label>
  );
}

function SortMenu({ value, onChange }: { value: FileSort; onChange: (v: FileSort) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="btn btn-ghost h-9 px-3 text-[13px]" aria-label={`Sorted: ${FILE_SORTS.find((s) => s.id === value)!.label}`}>
          {FILE_SORTS.find((s) => s.id === value)!.label}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-[170px] rounded-2xl p-1.5">
        <DropdownMenuRadioGroup value={value} onValueChange={(v) => onChange(v as FileSort)}>
          {FILE_SORTS.map((s) => (
            <DropdownMenuRadioItem key={s.id} value={s.id} className="rounded-lg text-[14px]">
              {s.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

type View = "grid" | "list";

/** Cards or a list, remembered in this browser. */
function useView(): [View, (v: View) => void] {
  const [view, setView] = useState<View>(() => {
    try {
      return localStorage.getItem(VIEW_KEY) === "list" ? "list" : "grid";
    } catch {
      return "grid";
    }
  });
  return [
    view,
    (v) => {
      setView(v);
      try {
        localStorage.setItem(VIEW_KEY, v);
      } catch {
        // storage unavailable: it lasts for this visit
      }
    },
  ];
}

function ViewToggle({ value, onChange }: { value: View; onChange: (v: View) => void }) {
  return (
    <div role="radiogroup" aria-label="Show as" className="ml-auto flex rounded-full bg-muted p-0.5">
      {(["grid", "list"] as const).map((v) => (
        <button key={v} type="button" role="radio" aria-checked={value === v} aria-label={v === "grid" ? "Cards" : "List"} onClick={() => onChange(v)} className="flex size-8 items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-foreground aria-checked:bg-card aria-checked:text-foreground aria-checked:shadow-card">
          {v === "grid" ? <LayoutGrid size={15} /> : <ListIcon size={15} />}
        </button>
      ))}
    </div>
  );
}

function Skeleton() {
  return (
    <div role="status" aria-label="Loading your files" className="aui-root aui-fs">
      <div className="aui-fs-folders">
        {[0, 1, 2].map((i) => (
          <div key={i} className="h-[60px] animate-pulse rounded-2xl bg-muted" />
        ))}
      </div>
      <div className="aui-fs-grid mt-9">
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="h-[151px] animate-pulse rounded-2xl bg-muted" />
        ))}
      </div>
    </div>
  );
}
