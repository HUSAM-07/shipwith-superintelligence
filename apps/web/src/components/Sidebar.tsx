// The app's sidebar, on shadcn's Sidebar: it collapses to an icon rail on desktop (the trigger, the
// rail at its edge, or ⌘/Ctrl+B, remembered across visits) and is a sheet on phones. Collapsed, it
// keeps what you jump to most: the quick actions, every agent's avatar, project emojis, group chats
// and your account, each named in a tooltip.
import { Activity, Archive, Bell, ChevronDown, ChevronRight, ChevronsUpDown, Cpu, Hash, Keyboard, LifeBuoy, LogOut, Monitor, Moon, MoreHorizontal, Palette, Plus, Search, Settings, SlidersHorizontal, Sparkles, Storefront, Sun, User, Users, X, Folder } from "@/components/icons";
import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import {
  Sidebar as SidebarRoot,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarRail,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { HoverCard } from "@/components/ui/hover-card-clean";
import { CharacterAvatar } from "./avatar/CharacterAvatar";
import { Modal } from "./controls";
import { NotificationBell } from "./NotificationCenter";
import { matchesQuery, SIDEBAR_FILTERS, type BotSummary, type Project, type SidebarFilter } from "@shipwith/core";
import { sidebarSections } from "./Sidebar.logic";
import { useBotActions } from "./BotActions";
import { api } from "../lib/api";
import { actions, toast, useStore } from "../lib/store";
import { useTheme, type ThemePref } from "../lib/theme";
import { Avatar, Logo, timeAgo, Wordmark } from "./ui";

/** Agents drag onto a project row (or the Agents label) to move there. */
const BOT_MIME = "application/x-shipwith-bot";

async function moveBot(e: DragEvent, projectId: string | null) {
  const id = e.dataTransfer.getData(BOT_MIME);
  if (!id) return;
  e.preventDefault();
  try {
    actions.upsertBot(await api.updateBot(id, { projectId }));
  } catch (err) {
    toast((err as Error).message, "err");
  }
}

function useDropZone(projectId: string | null) {
  const [over, setOver] = useState(false);
  return {
    over,
    props: {
      onDragOver: (e: DragEvent) => {
        if (!e.dataTransfer.types.includes(BOT_MIME)) return;
        e.preventDefault();
        setOver(true);
      },
      onDragLeave: () => setOver(false),
      onDrop: (e: DragEvent) => {
        setOver(false);
        moveBot(e, projectId);
      },
    },
  };
}

function readCollapsed(): string[] {
  try {
    return JSON.parse(localStorage.getItem("shipwith.collapsedProjects") ?? "[]");
  } catch {
    return [];
  }
}

/** Closes the phone sheet after a tap that navigates. */
function useDone() {
  const { isMobile, setOpenMobile } = useSidebar();
  return () => isMobile && setOpenMobile(false);
}

const isAt = (pathname: string, path: string) => pathname === path || pathname.startsWith(`${path}/`);

function botSub(bot: BotSummary, detail?: string): string {
  if (bot.status === "working") return detail ? `Using ${detail}…` : "Working…";
  if (bot.status === "waiting") return "Waiting for you";
  return bot.lastMessage?.text?.replace(/\s+/g, " ") || `@${bot.handle}`;
}

/** Approvals or unread count. On desktop it steps aside on hover and focus for the row's ⋯ menu. */
function BotCount({ bot }: { bot: BotSummary }) {
  const away = "md:group-hover/menu-item:opacity-0 md:group-focus-within/menu-item:opacity-0 md:group-has-data-[state=open]/menu-item:opacity-0";
  if (bot.attention > 0) return <SidebarMenuBadge className={`orb-pulse rounded-full bg-primary text-primary-foreground! ${away}`}>{bot.attention}</SidebarMenuBadge>;
  if (bot.unread > 0) return <SidebarMenuBadge className={`rounded-full bg-secondary ${away}`} aria-label={`${bot.unread} unread`}>{bot.unread}</SidebarMenuBadge>;
  return null;
}

/** The row's ⋯ menu (desktop; on phones the chat header's menu has the same actions). */
function BotRowMenu({ bot }: { bot: BotSummary }) {
  const { items, dialogs } = useBotActions(bot);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <SidebarMenuAction showOnHover className="top-3.5 max-md:hidden" aria-label={`Options for ${bot.name}`}>
            <MoreHorizontal />
          </SidebarMenuAction>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="right" align="start" collisionPadding={12} className="w-[220px] rounded-2xl p-1.5">
          {items}
        </DropdownMenuContent>
      </DropdownMenu>
      {dialogs}
    </>
  );
}

const STATUS_LABEL: Record<BotSummary["status"], string> = { idle: "Idle", working: "Working", waiting: "Waiting for you", error: "Stopped on an error" };

/**
 * What a bot is up to, on hover or keyboard focus of its row: its state, what it last said in full
 * (the row cuts it to one line) and what's waiting. Reading it never leaves the chat you're in, so
 * checking on five agents doesn't mean opening five threads.
 */
function BotPeek({ bot, detail }: { bot: BotSummary; detail?: string }) {
  const state = bot.status === "working" && detail ? `Using ${detail}` : STATUS_LABEL[bot.status];
  const waiting = [bot.attention > 0 && `${bot.attention} need${bot.attention === 1 ? "s" : ""} you`, bot.unread > 0 && `${bot.unread} unread`].filter(Boolean).join(" · ");
  return (
    <div className="flex w-[280px] flex-col gap-2.5 p-1">
      <div className="flex items-center gap-2.5">
        <Avatar bot={bot} size={32} status={bot.status} />
        <div className="min-w-0">
          <div className="truncate text-[14px] font-semibold">{bot.name}</div>
          <div className={`truncate text-[12.5px] ${bot.status === "working" ? "text-running" : bot.status === "waiting" ? "text-warning" : "text-muted-foreground"}`}>{state}</div>
        </div>
      </div>
      {bot.lastMessage?.text ? (
        <div className="rounded-lg bg-muted px-2.5 py-2">
          <p className="line-clamp-4 text-[13px] leading-snug whitespace-pre-line text-foreground-2">{bot.lastMessage.text}</p>
          <div className="mt-1 text-[11.5px] text-muted-foreground">{timeAgo(bot.lastMessage.at)}</div>
        </div>
      ) : (
        <div className="text-[13px] text-muted-foreground">
          <p>No messages yet.</p>
          <p className="line-clamp-2">{bot.role}</p>
        </div>
      )}
      <div className="flex items-center gap-2 text-[12px] text-muted-foreground">
        <span className="min-w-0 truncate font-mono">@{bot.handle}{bot.model ? ` · ${bot.model.split("/").pop()}` : ""}</span>
        {waiting && <span className="ml-auto shrink-0 font-medium text-foreground">{waiting}</span>}
      </div>
    </div>
  );
}

function BotRow({ bot }: { bot: BotSummary }) {
  const activity = useStore((s) => s.activity[bot.id]);
  const { pathname } = useLocation();
  const done = useDone();
  const sub = botSub(bot, activity?.detail);
  return (
    <SidebarMenuItem>
      {/* The peek replaces the collapsed sidebar's name-only tooltip, so it works in both widths. */}
      <HoverCard content={<BotPeek bot={bot} detail={activity?.detail} />} side="right" align="start" offset={12}>
      <SidebarMenuButton asChild size="lg" isActive={isAt(pathname, `/app/bot/${bot.id}`)}>
        <NavLink
          to={`/app/bot/${bot.id}`}
          onClick={done}
          draggable
          onDragStart={(e) => {
            e.dataTransfer.setData(BOT_MIME, bot.id);
            e.dataTransfer.effectAllowed = "move";
          }}
        >
          <Avatar bot={bot} size={32} status={bot.status} />
          <span className="min-w-0 flex-1 pr-6">
            <span className="flex items-baseline gap-1.5">
              <span className={`truncate text-[14px] ${bot.unread ? "font-semibold" : "font-medium"}`}>{bot.name}</span>
              {bot.lastMessage && !bot.unread && !bot.attention && <span className="ml-auto shrink-0 text-[11.5px] text-muted-foreground">{timeAgo(bot.lastMessage.at)}</span>}
            </span>
            <span className={`block truncate text-[12.5px] ${bot.status === "working" || bot.status === "waiting" ? "text-foreground-2" : "text-muted-foreground"}`}>{sub}</span>
          </span>
        </NavLink>
      </SidebarMenuButton>
      </HoverCard>
      <BotCount bot={bot} />
      <BotRowMenu bot={bot} />
    </SidebarMenuItem>
  );
}

function ProjectGroup({ project, bots }: { project: Project; bots: BotSummary[] }) {
  const [open, setOpen] = useState(() => !readCollapsed().includes(project.id));
  const drop = useDropZone(project.id);
  const { pathname } = useLocation();
  const done = useDone();
  const working = bots.filter((b) => b.status === "working").length;
  const toggle = (next: boolean) => {
    setOpen(next);
    try {
      const rest = readCollapsed().filter((id) => id !== project.id);
      localStorage.setItem("shipwith.collapsedProjects", JSON.stringify(next ? rest : [...rest, project.id]));
    } catch {
      // storage unavailable
    }
  };
  const summary = bots.length === 0 ? "No agents yet" : working ? `${working} working · ${bots.length} agent${bots.length > 1 ? "s" : ""}` : `${bots.length} agent${bots.length > 1 ? "s" : ""}`;
  return (
    <Collapsible open={open} onOpenChange={toggle} asChild>
      <SidebarMenuItem {...drop.props} className={drop.over ? "rounded-lg ring-[1.5px] ring-foreground" : undefined}>
        <SidebarMenuButton asChild size="lg" isActive={isAt(pathname, `/app/project/${project.id}`)} tooltip={`${project.name} · ${summary}`}>
          <NavLink to={`/app/project/${project.id}`} onClick={done}>
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-[16px] inset-ring inset-ring-border">{project.emoji}</span>
            <span className="min-w-0 flex-1 pr-6">
              <span className="block truncate text-[14px] font-medium">{project.name}</span>
              <span className="block truncate text-[12.5px] text-muted-foreground">{summary}</span>
            </span>
          </NavLink>
        </SidebarMenuButton>
        {bots.length > 0 && (
          <>
            <CollapsibleTrigger asChild>
              <SidebarMenuAction className="top-3.5" aria-label={open ? `Collapse ${project.name}` : `Expand ${project.name}`}>
                <ChevronRight className={`transition-transform duration-200 ${open ? "rotate-90" : ""}`} />
              </SidebarMenuAction>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <SidebarMenuSub>
                {bots.map((b) => (
                  <SidebarMenuSubItem key={b.id}>
                    <SidebarMenuSubButton asChild isActive={isAt(pathname, `/app/bot/${b.id}`)}>
                      <NavLink
                        to={`/app/bot/${b.id}`}
                        onClick={done}
                        draggable
                        onDragStart={(e) => {
                          e.dataTransfer.setData(BOT_MIME, b.id);
                          e.dataTransfer.effectAllowed = "move";
                        }}
                        className="h-9"
                      >
                        <Avatar bot={b} size={22} status={b.status} />
                        <span className={`truncate ${b.unread ? "font-semibold" : ""}`}>{b.name}</span>
                        {(b.attention > 0 || b.unread > 0) && <span className={`ml-auto size-2 shrink-0 rounded-full ${b.attention ? "bg-primary" : "bg-strong"}`} aria-label={b.attention ? "Needs you" : `${b.unread} unread`} />}
                      </NavLink>
                    </SidebarMenuSubButton>
                  </SidebarMenuSubItem>
                ))}
              </SidebarMenuSub>
            </CollapsibleContent>
          </>
        )}
      </SidebarMenuItem>
    </Collapsible>
  );
}

const FILTER_KEY = "shipwith.sidebarFilter";
function readFilter(): SidebarFilter {
  try {
    const v = localStorage.getItem(FILTER_KEY);
    return SIDEBAR_FILTERS.some((f) => f.id === v) ? (v as SidebarFilter) : "all";
  } catch {
    return "all";
  }
}

const EMPTY: Record<Exclude<SidebarFilter, "all">, string> = {
  "needs-you": "Nothing needs you right now.",
  unread: "You're all caught up.",
  working: "No agent is working right now.",
  archived: "No archived agents.",
};

/** A dashed row inviting the first project or group chat (hidden when collapsed). */
function EmptyRow({ icon, children, onClick }: { icon: ReactNode; children: ReactNode; onClick: () => void }) {
  return (
    <SidebarMenuItem className="group-data-[collapsible=icon]:hidden">
      <SidebarMenuButton size="lg" onClick={onClick} className="text-muted-foreground">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-dashed border-strong">{icon}</span>
        <span className="truncate text-[13.5px]">{children}</span>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

export function Sidebar({ onNewGroup, onNewProject, onLogout }: { onNewGroup: () => void; onNewProject: () => void; onLogout: () => void }) {
  const bots = useStore((s) => s.bots);
  const projects = useStore((s) => s.projects);
  const looseDrop = useDropZone(null);
  const groups = useStore((s) => s.groups);
  const me = useStore((s) => s.me);
  const connected = useStore((s) => s.connected);
  const [filter, setFilterState] = useState<SidebarFilter>(readFilter);
  const setFilter = (f: SidebarFilter) => {
    setFilterState(f);
    try {
      localStorage.setItem(FILTER_KEY, f);
    } catch {
      // storage unavailable: the filter lasts for this visit
    }
  };
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const [help, setHelp] = useState(false);
  const [creating, setCreating] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const { pref, setPref } = useTheme();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { setOpen, setOpenMobile, isMobile, state } = useSidebar();
  const done = () => isMobile && setOpenMobile(false);
  const q = query.trim().toLowerCase();

  useEffect(() => {
    if (searching) searchRef.current?.focus();
  }, [searching]);
  // A route change (from anywhere) closes the phone sheet.
  useEffect(() => setOpenMobile(false), [pathname, setOpenMobile]);
  const closeSearch = () => {
    setSearching(false);
    setQuery("");
  };
  const openSearch = () => {
    if (state === "collapsed") setOpen(true);
    setSearching(true);
  };

  const { pinned, byProject, loose, filtered, counts } = useMemo(() => sidebarSections(Object.values(bots), projects, q, filter), [bots, projects, q, filter]);
  const shownProjects = q ? projects.filter((p) => p.name.toLowerCase().includes(q) || (byProject.get(p.id)?.length ?? 0) > 0) : projects;
  const shownGroups = q ? groups.filter((g) => g.name.toLowerCase().includes(q) || g.botIds.some((id) => bots[id] && matchesQuery(bots[id], q))) : groups;
  const nothing = filter === "all" && q && !pinned.length && !loose.length && !shownProjects.length && !shownGroups.length;

  const settings = (section: string) => {
    done();
    navigate(`/app/settings/${section}`, { state: { fromApp: true } });
  };
  const go = (path: string) => {
    done();
    navigate(path);
  };

  /** "Create a new bot": a teammate with a fresh character, straight into its editor. */
  const createBot = async () => {
    if (creating) return;
    setCreating(true);
    try {
      const taken = new Set(Object.values(bots).map((b) => b.name));
      let name = "New teammate";
      for (let i = 2; taken.has(name); i++) name = `New teammate ${i}`;
      const bot = await api.createBot({ name });
      actions.upsertBot(bot);
      done();
      navigate(`/app/bot/${bot.id}`, { state: { edit: true } });
    } catch (err) {
      toast((err as Error).message, "err");
    } finally {
      setCreating(false);
    }
  };

  // Quick actions: a row of pills, or a column of icons when collapsed (named in a tooltip beside them).
  const tipSide = state === "collapsed" && !isMobile ? "right" : "bottom";
  const pill = "flex h-9 flex-1 items-center justify-center rounded-full bg-muted text-foreground-2 transition-colors hover:bg-secondary hover:text-foreground group-data-[collapsible=icon]:size-8 group-data-[collapsible=icon]:flex-none";

  return (
    <SidebarRoot collapsible="icon">
      <SidebarHeader className="gap-2.5">
        <div className="flex items-center gap-2.5 px-2 pt-2 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0">
          <span className="flex min-w-0 flex-1 items-center gap-2.5 group-data-[collapsible=icon]:hidden">
            <Logo size={26} />
            <Wordmark className="text-[17px]" />
            <span className={`ml-0.5 h-1.5 w-1.5 shrink-0 rounded-full ${connected ? "bg-success" : "bg-tertiary"}`} title={connected ? "Live" : "Reconnecting…"} />
          </span>
          {!isMobile && <SidebarTrigger className="size-8 text-muted-foreground" aria-label="Collapse or expand the sidebar (⌘B)" />}
        </div>
        {searching && state === "expanded" ? (
          <label className="flex h-9 items-center gap-2 rounded-full bg-muted px-3 text-muted-foreground focus-within:ring-2 focus-within:ring-ring">
            <Search size={15} />
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === "Escape" && closeSearch()}
              placeholder="Search conversations…"
              aria-label="Search conversations"
              className="h-full min-w-0 flex-1 bg-transparent text-[14px] text-foreground outline-none placeholder:text-muted-foreground pointer-coarse:text-[16px]"
            />
            <button type="button" onClick={closeSearch} aria-label="Close search" className="flex size-7 items-center justify-center rounded-full hover:bg-secondary hover:text-foreground">
              <X size={13} />
            </button>
          </label>
        ) : (
          <div className="flex gap-1.5 group-data-[collapsible=icon]:flex-col group-data-[collapsible=icon]:items-center">
            <Tip label="Search (⌘K for everything)" side={tipSide}>
              <button type="button" className={pill} onClick={openSearch} aria-label="Search conversations">
                <Search size={17} />
              </button>
            </Tip>
            <Tip label="Marketplace" side={tipSide}>
              <button type="button" className={pill} onClick={() => settings("marketplace")} aria-label="Marketplace">
                <Storefront size={17} />
              </button>
            </Tip>
            <NotificationBell className="h-9 flex-1 bg-muted text-foreground-2 hover:bg-secondary group-data-[collapsible=icon]:size-8 group-data-[collapsible=icon]:flex-none" />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button" className={`${pill} bg-brand text-brand-foreground hover:bg-brand-hover hover:text-brand-foreground data-[state=open]:bg-brand-hover`} aria-label="New">
                  <Plus size={17} weight="bold" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" sideOffset={8} collisionPadding={12} className="w-[min(290px,calc(100vw-24px))] rounded-2xl p-1.5">
                <NewItem onSelect={createBot} title="Create a new bot" sub="Customize a new teammate." art={<CharacterAvatar shape="diamond" face={0} color="violet" size={30} />} />
                <NewItem
                  onSelect={onNewGroup}
                  title="Chat with your agents"
                  sub="Bring your agents into one chat."
                  art={
                    <span className="relative block h-[30px] w-[30px]">
                      <CharacterAvatar shape="pocket" face={2} color="teal" size={20} className="absolute top-0 left-0" />
                      <CharacterAvatar shape="cloud" face={1} color="orange" size={20} className="absolute right-0 bottom-0" />
                    </span>
                  }
                />
                <NewItem onSelect={onNewProject} title="New project" sub="A task board for a team of agents." art={<span className="flex h-[30px] w-[30px] items-center justify-center rounded-lg bg-muted text-muted-foreground"><Plus size={15} /></span>} />
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
      </SidebarHeader>

      <SidebarContent className="gap-0">
        <SidebarGroup className="pb-0 group-data-[collapsible=icon]:hidden">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" className="flex h-8 w-fit items-center gap-1.5 rounded-full px-2.5 text-[12.5px] font-medium text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground data-[state=open]:bg-sidebar-accent" aria-label={`Show: ${SIDEBAR_FILTERS.find((f) => f.id === filter)!.label}`}>
                <SlidersHorizontal size={13} />
                {SIDEBAR_FILTERS.find((f) => f.id === filter)!.label}
                {filter === "all" && counts["needs-you"] > 0 && <span className="rounded-full bg-primary px-1.5 text-[11px] text-primary-foreground tabular-nums">{counts["needs-you"]} {counts["needs-you"] === 1 ? "needs" : "need"} you</span>}
                <ChevronDown size={12} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" sideOffset={6} className="w-[220px] rounded-2xl p-1.5">
              <DropdownMenuLabel className="text-[12px] font-normal text-muted-foreground">Show</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={filter} onValueChange={(v) => setFilter(v as SidebarFilter)}>
                {SIDEBAR_FILTERS.map((f) => (
                  <DropdownMenuRadioItem key={f.id} value={f.id} className="rounded-lg text-[14px]">
                    {f.label}
                    <span className="ml-auto text-[12px] text-muted-foreground tabular-nums">{counts[f.id]}</span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </SidebarGroup>
        {filter !== "all" && (
          <SidebarGroup>
            <SidebarGroupLabel>
              {SIDEBAR_FILTERS.find((f) => f.id === filter)!.label} · {filtered.length}
            </SidebarGroupLabel>
            <SidebarMenu>
              {filtered.map((b) => (
                <BotRow key={b.id} bot={b} />
              ))}
            </SidebarMenu>
            {filtered.length === 0 && <p className="px-2 py-6 text-center text-[13px] text-muted-foreground">{q ? `No agents match "${query}".` : EMPTY[filter]}</p>}
            <button type="button" onClick={() => setFilter("all")} className="mx-2 mt-1 h-8 w-fit rounded-md px-2 text-[12.5px] text-muted-foreground hover:bg-sidebar-accent hover:text-foreground group-data-[collapsible=icon]:hidden">
              Show all agents
            </button>
          </SidebarGroup>
        )}
        {filter === "all" && (
        <>
        {nothing && <p className="px-4 py-6 text-center text-[13px] text-muted-foreground">No conversations match "{query}".</p>}
        {pinned.length > 0 && (
          <SidebarGroup>
            <SidebarGroupLabel>Pinned</SidebarGroupLabel>
            <SidebarMenu>
              {pinned.map((b) => (
                <BotRow key={b.id} bot={b} />
              ))}
            </SidebarMenu>
          </SidebarGroup>
        )}
        {(!q || loose.length > 0) && (
          <SidebarGroup {...looseDrop.props} className={looseDrop.over ? "rounded-xl ring-[1.5px] ring-foreground ring-inset" : undefined}>
            <SidebarGroupLabel>Agents</SidebarGroupLabel>
            <SidebarGroupAction onClick={createBot} aria-label="New bot" title="New bot">
              <Plus weight="bold" />
            </SidebarGroupAction>
            <SidebarMenu>
              {loose.map((b) => (
                <BotRow key={b.id} bot={b} />
              ))}
            </SidebarMenu>
          </SidebarGroup>
        )}

        {(!q || shownProjects.length > 0) && (
          <SidebarGroup>
            <SidebarGroupLabel>Projects</SidebarGroupLabel>
            <SidebarGroupAction onClick={onNewProject} aria-label="New project" title="New project">
              <Plus weight="bold" />
            </SidebarGroupAction>
            <SidebarMenu>
              {!q && projects.length === 0 && (
                <EmptyRow icon={<Plus size={16} />} onClick={onNewProject}>
                  Group agents with a task board
                </EmptyRow>
              )}
              {shownProjects.map((p) => (
                <ProjectGroup key={p.id} project={p} bots={byProject.get(p.id) ?? []} />
              ))}
            </SidebarMenu>
          </SidebarGroup>
        )}

        {(!q || shownGroups.length > 0) && (
          <SidebarGroup>
            <SidebarGroupLabel>Group chats</SidebarGroupLabel>
            <SidebarGroupAction onClick={onNewGroup} aria-label="New group chat" title="New group chat">
              <Plus weight="bold" />
            </SidebarGroupAction>
            <SidebarMenu>
              {!q && groups.length === 0 && (
                <EmptyRow icon={<Users size={16} />} onClick={onNewGroup}>
                  Put 2–6 agents in one chat
                </EmptyRow>
              )}
              {shownGroups.map((g) => (
                <SidebarMenuItem key={g.id}>
                  <SidebarMenuButton asChild size="lg" isActive={isAt(pathname, `/app/group/${g.id}`)} tooltip={g.name}>
                    <NavLink to={`/app/group/${g.id}`} onClick={done}>
                      <span className="relative size-8 shrink-0">
                        {g.botIds.slice(0, 2).map(
                          (id, i) =>
                            bots[id] && (
                              <span key={id} className={`absolute ${i ? "right-0 bottom-0" : "top-0 left-0"}`}>
                                <Avatar bot={bots[id]} size={20} />
                              </span>
                            ),
                        )}
                        {!g.botIds.some((id) => bots[id]) && (
                          <span className="absolute inset-0 flex items-center justify-center">
                            <Hash size={17} />
                          </span>
                        )}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[14px] font-medium">{g.name}</span>
                        <span className="block truncate text-[12.5px] text-muted-foreground">{g.botIds.length} agents</span>
                      </span>
                    </NavLink>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroup>
        )}

        {counts.archived > 0 && (
          <SidebarGroup className="group-data-[collapsible=icon]:hidden">
            <button type="button" className="flex h-8 w-full items-center gap-1.5 rounded-md px-2 text-[12.5px] font-medium text-muted-foreground hover:bg-sidebar-accent hover:text-foreground" onClick={() => setFilter("archived")}>
              <Archive size={13} /> Archived ({counts.archived})
            </button>
          </SidebarGroup>
        )}
        </>
        )}
      </SidebarContent>

      <SidebarFooter className="border-t border-sidebar-border">
        <SidebarMenu>
          <SidebarMenuItem>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <SidebarMenuButton size="lg" tooltip={me?.name || me?.email || "You"} className="data-[state=open]:bg-sidebar-accent">
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-[13px] font-semibold text-primary-foreground uppercase">{(me?.name || me?.email || "?").slice(0, 1)}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-medium">{me?.name || "You"}</span>
                    <span className="block truncate text-[12px] text-muted-foreground">{me?.email}</span>
                  </span>
                  <ChevronsUpDown size={15} className="shrink-0 text-muted-foreground" />
                </SidebarMenuButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent side={isMobile ? "top" : "right"} align="end" sideOffset={8} collisionPadding={12} className="w-[min(260px,calc(100vw-24px))] rounded-2xl p-1.5">
                <DropdownMenuLabel className="truncate text-[12px] font-normal text-muted-foreground">{me?.email}</DropdownMenuLabel>
                <MenuItem icon={User} onSelect={() => settings("profile")}>Profile</MenuItem>
                <MenuItem icon={Bell} onSelect={() => go("/app/inbox")}>Notifications</MenuItem>
                <MenuItem icon={Storefront} onSelect={() => settings("marketplace")}>Connect apps</MenuItem>
                <DropdownMenuSeparator />
                <MenuItem icon={Activity} onSelect={() => go("/app/queue")}>Queue</MenuItem>
                <MenuItem icon={Folder} onSelect={() => go("/app/files")}>Files</MenuItem>
                <MenuItem icon={Cpu} onSelect={() => go("/app/computer")}>Computer</MenuItem>
                <MenuItem icon={Sparkles} onSelect={() => go("/app/skills")}>Skills & Memory</MenuItem>
                <MenuItem icon={Settings} onSelect={() => settings("general")}>Settings</MenuItem>
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger className="gap-2.5 rounded-lg py-2 text-[14px]">
                    <Palette size={16} /> Appearance
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent className="rounded-xl p-1">
                    <DropdownMenuRadioGroup value={pref} onValueChange={(v) => setPref(v as ThemePref)}>
                      <DropdownMenuRadioItem value="system" className="gap-2 rounded-lg text-[14px]"><Monitor size={15} /> System</DropdownMenuRadioItem>
                      <DropdownMenuRadioItem value="light" className="gap-2 rounded-lg text-[14px]"><Sun size={15} /> Light</DropdownMenuRadioItem>
                      <DropdownMenuRadioItem value="dark" className="gap-2 rounded-lg text-[14px]"><Moon size={15} /> Dark</DropdownMenuRadioItem>
                    </DropdownMenuRadioGroup>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
                <MenuItem icon={LifeBuoy} onSelect={() => setHelp(true)}>Help</MenuItem>
                <DropdownMenuSeparator />
                <MenuItem icon={LogOut} onSelect={onLogout}>Sign out</MenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
      <SidebarRail />
      <HelpDialog open={help} onClose={() => setHelp(false)} />
    </SidebarRoot>
  );
}

/** An icon button's name, on hover and keyboard focus. Not on phones: no hover there, and the sheet's
 * opening focus would pop it up uninvited (the button keeps its aria-label). */
function Tip({ label, side, children }: { label: string; side: "right" | "bottom"; children: ReactNode }) {
  const { isMobile } = useSidebar();
  if (isMobile) return <>{children}</>;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side={side}>{label}</TooltipContent>
    </Tooltip>
  );
}

function NewItem({ title, sub, art, onSelect }: { title: string; sub: string; art: ReactNode; onSelect: () => void }) {
  return (
    <DropdownMenuItem onSelect={onSelect} className="items-start gap-3 rounded-xl px-2.5 py-2.5">
      <span className="mt-0.5 shrink-0">{art}</span>
      <span className="min-w-0">
        <span className="block text-[14px] font-medium text-foreground">{title}</span>
        <span className="block text-[12.5px] text-muted-foreground">{sub}</span>
      </span>
    </DropdownMenuItem>
  );
}

function MenuItem({ icon: Icon, children, onSelect }: { icon: typeof User; children: ReactNode; onSelect: () => void }) {
  return (
    <DropdownMenuItem onSelect={onSelect} className="gap-2.5 rounded-lg py-2 text-[14px]">
      <Icon size={16} />
      {children}
    </DropdownMenuItem>
  );
}

const SHORTCUTS: [string, string][] = [
  ["⌘ K", "Search everything and jump"],
  ["⌘ B", "Collapse or expand the sidebar"],
  ["Enter", "Send a message"],
  ["Shift Enter", "New line"],
  ["@", "Mention a connected app (or an agent in a group chat)"],
  ["/", "Commands: /trace, /context"],
  ["Esc", "Close a menu or search"],
];

function HelpDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Modal open={open} onClose={onClose} title="A little help" width={480}>
      <div className="space-y-5">
        <div>
          <h3 className="mb-2 flex items-center gap-2 text-[13px] font-medium text-muted-foreground">
            <Keyboard size={15} /> Shortcuts
          </h3>
          <div className="divide-y divide-border rounded-2xl bg-card">
            {SHORTCUTS.map(([k, what]) => (
              <div key={k} className="flex items-center justify-between gap-4 px-4 py-2.5 text-[13.5px]">
                <span className="text-foreground-2">{what}</span>
                <span className="kbd shrink-0">{k}</span>
              </div>
            ))}
          </div>
        </div>
        <div className="space-y-2 text-[13.5px] text-foreground-2">
          <p>Agents work in the background: anything that needs you, or that they finish while you're away, lands in the bell.</p>
          <p>Each agent's editor (click its name above the chat) sets its look, language, voice, model and how much it may do without asking.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <a className="btn btn-outline h-9" href="/brand" target="_blank" rel="noreferrer">Design guide</a>
          <a className="btn btn-ghost h-9" href="/privacy" target="_blank" rel="noreferrer">Privacy</a>
          <a className="btn btn-ghost h-9" href="/terms" target="_blank" rel="noreferrer">Terms</a>
        </div>
      </div>
    </Modal>
  );
}
