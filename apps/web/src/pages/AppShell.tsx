import { Menu, WifiOff } from "@/components/icons";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { Navigate, Route, Routes, useLocation, useNavigate, useParams, type Location } from "react-router-dom";
import { BotPanel } from "../components/BotPanel";
import { ChatView } from "../components/Chat";
import { RecapHome, useRecap } from "../components/RecapHome";
import { CommandPalette, NewBotDialog, NewGroupDialog } from "../components/Dialogs";
import { DesktopRunnerPrompt } from "../components/DesktopRunnerPrompt";
import { MachineSetupSheet, useMachineSetupOpen } from "../components/MachineSetup";
import { desktop, shareAccount, SIGN_IN } from "../lib/desktop";
import { Sidebar } from "../components/Sidebar";
import { SidebarInset, SidebarProvider, useSidebar } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { useMediaQuery, XL } from "../lib/useMediaQuery";
import { NewProjectDialog } from "../components/NewProjectDialog";
import { ConfirmHost } from "../components/Confirm";
import { OfflineBanner } from "../components/OfflineBanner";
import { Thinking } from "../components/ui";
import { morphSpring } from "../lib/motion";
import { api, ApiError, getToken } from "../lib/api";
import { endSession, watchSession } from "../lib/session";
import { actions, useStore, watchConnection } from "../lib/store";
import { SECTIONS, type SectionId } from "../components/settings/sectionIds";
import { lazyPart } from "../lib/lazy";

// The first load is the sidebar and a chat. Everything else loads when first opened.
const pages = () => import("./AppPages");
const CliApprovePage = lazyPart(() => pages().then((m) => m.CliApprovePage));
const ComputerPage = lazyPart(() => pages().then((m) => m.ComputerPage));
const GroupPage = lazyPart(() => pages().then((m) => m.GroupPage));
const InboxPage = lazyPart(() => pages().then((m) => m.InboxPage));
const OpenRouterCallbackPage = lazyPart(() => pages().then((m) => m.OpenRouterCallbackPage));
const SkillsPage = lazyPart(() => pages().then((m) => m.SkillsPage));
const ProjectPage = lazyPart(() => import("./ProjectPage").then((m) => m.ProjectPage));
const TaskPage = lazyPart(() => import("../components/coding/task/TaskPage").then((m) => m.TaskPage));
const ContextPage = lazyPart(() => import("./ContextPage").then((m) => m.ContextPage));
const TracePage = lazyPart(() => import("./TracePage").then((m) => m.TracePage));
const QueuePage = lazyPart(() => import("./QueuePage").then((m) => m.QueuePage));
const FilesPage = lazyPart(() => import("./FilesPage").then((m) => m.FilesPage));
const SettingsModal = lazyPart(() => import("../components/settings/SettingsModal").then((m) => m.SettingsModal), { overlay: true });
const ConnectOnboarding = lazyPart(() => import("../components/connect/ConnectOnboarding").then((m) => m.ConnectOnboarding), { overlay: true });

function BotRoute({ covered, panelOpen, setPanelOpen, onStartGroup }: { covered: boolean; panelOpen: boolean; setPanelOpen: (v: boolean) => void; onStartGroup: (botIds: string[]) => void }) {
  const { id = "" } = useParams();
  const bot = useStore((s) => s.bots[id]);
  const location = useLocation();
  const docked = useMediaQuery(XL);
  // A just-created agent opens with its editor (Create a new bot, Marketplace teammates).
  useEffect(() => {
    if ((location.state as { edit?: boolean } | null)?.edit) setPanelOpen(true);
  }, [location.key]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!bot) return <Navigate to="/app" replace />;
  // Keyed: another agent's half-edited profile or open tab must not carry over.
  const panel = <BotPanel key={bot.id} bot={bot} onClose={() => setPanelOpen(false)} initialTab={(location.state as { edit?: boolean } | null)?.edit ? "Profile" : "Overview"} />;
  return (
    <>
      <ChatView bot={bot} covered={covered || (panelOpen && !docked)} panelOpen={panelOpen} onTogglePanel={() => setPanelOpen(!panelOpen)} onStartGroup={() => onStartGroup([bot.id])} />
      {docked ? (
        // Wide screens: docked beside the chat, flush with one hairline.
        <AnimatePresence>
          {panelOpen && (
            <motion.div
              key="panel"
              initial={{ opacity: 0, x: 40 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: 40 }}
              transition={morphSpring}
              className="w-[380px] shrink-0 border-l border-border"
            >
              {panel}
            </motion.div>
          )}
        </AnimatePresence>
      ) : (
        // Narrower: a sheet over the chat (a real dialog: focus stays inside, Escape closes it).
        <Sheet open={panelOpen} onOpenChange={setPanelOpen}>
          <SheetContent side="right" showCloseButton={false} aria-describedby={undefined} className="gap-0 p-0 pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] data-[side=right]:w-full data-[side=right]:sm:max-w-[400px]">
            <SheetTitle className="sr-only">{bot.name}</SheetTitle>
            {panel}
          </SheetContent>
        </Sheet>
      )}
    </>
  );
}

/** /app: the recap when something needs you or happened while you were away, otherwise the first chat. */
function Home() {
  const bots = useStore((s) => Object.values(s.bots));
  const first = bots.filter((b) => !b.hidden).sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.createdAt - b.createdAt)[0];
  const loaded = useStore((s) => s.notifications.loaded);
  const recap = useRecap();
  // Notices load after boot; give them a moment, then decide once (acting on the recap mustn't send you away).
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setWaited(true), 1500);
    return () => clearTimeout(t);
  }, []);
  const decided = useRef<boolean | null>(null);
  if (decided.current === null && (loaded || waited)) decided.current = recap.events.length > 0;
  if (decided.current === null) return null;
  if (decided.current) return <RecapHome {...recap} />;
  return first ? <Navigate to={`/app/bot/${first.id}`} replace /> : <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">Create your first bot with the + button.</div>;
}

export function AppShell() {
  const [ready, setReady] = useState(false);
  const [unreachable, setUnreachable] = useState(false);
  // false = closed; true = no project; a string = create the bot in that project.
  const [newBot, setNewBot] = useState<boolean | string>(false);
  const [newProject, setNewProject] = useState(false);
  // null = closed; otherwise the agents already picked.
  const [newGroup, setNewGroup] = useState<string[] | null>(null);
  const [palette, setPalette] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [macAnswered, setMacAnswered] = useState(!desktop);
  const settingUp = useMachineSetupOpen();
  const navigate = useNavigate();
  const location = useLocation();
  const firstBot = useStore((s) => Object.values(s.bots).filter((b) => !b.hidden).sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.createdAt - b.createdAt)[0]?.id);

  // Settings is a modal over the page you came from: remember that page, and keep showing it.
  const inSettings = /^\/app\/settings(\/|$)/.test(location.pathname);
  const lastPage = useRef<Location | null>(null);
  if (!inSettings && !/^\/app\/connect\/?$/.test(location.pathname)) lastPage.current = location;
  const background: Location = inSettings ? (lastPage.current ?? { pathname: firstBot ? `/app/bot/${firstBot}` : "/app/inbox", search: "", hash: "", state: null, key: "settings-bg" }) : location;
  const [, , , rawSection, rawApp] = location.pathname.split("/");
  // Back from linking Google / Apple to this account: /app/settings#provider=…
  const section: SectionId = SECTIONS.includes(rawSection as SectionId) ? (rawSection as SectionId) : /provider=|error=/.test(location.hash) ? "profile" : "general";
  const closeSettings = () => {
    if ((location.state as { fromApp?: boolean } | null)?.fromApp) navigate(-1);
    else navigate(background.pathname + background.search, { replace: true });
  };

  const logout = useCallback(async () => {
    // The Mac app's runner signs out with you: revoke it on the server, then forget it on this Mac.
    if (desktop) {
      const runner = desktop.runner;
      const { runnerId } = await runner.status().catch(() => ({ runnerId: null }));
      if (runnerId) await api.forgetRunner(runnerId).catch(() => {});
      await runner.unpair().catch(() => {});
    }
    await api.logout().catch(() => {});
    endSession(SIGN_IN);
  }, []);

  useEffect(() => {
    if (!getToken()) {
      navigate(`${SIGN_IN}?next=${encodeURIComponent(location.pathname + location.search)}`, { replace: true });
      return;
    }
    const onUnauthorized = () => endSession(SIGN_IN);
    const unwatch = [watchSession(SIGN_IN), watchConnection()];
    // Only a rejected token signs you out. Offline or a server hiccup keeps you signed in and
    // retries, so the installed app can open without a connection.
    let booted = false;
    const start = () => {
      if (booted) return;
      setUnreachable(false);
      actions
        .boot()
        .then(() => {
          booted = true;
          shareAccount(getToken());
          setReady(true);
        })
        .catch((err) => (err instanceof ApiError && (err.status === 401 || err.status === 403) ? onUnauthorized() : setUnreachable(true)));
    };
    start();
    window.addEventListener("shipwith:unauthorized", onUnauthorized);
    window.addEventListener("shipwith:retry", start);
    window.addEventListener("online", start);
    return () => {
      unwatch.forEach((f) => f());
      window.removeEventListener("shipwith:unauthorized", onUnauthorized);
      window.removeEventListener("shipwith:retry", start);
      window.removeEventListener("online", start);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // A notification or the menu bar asked for a page (the Mac app).
  useEffect(() => desktop?.account?.onOpen((path) => navigate(path)), [navigate]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (!ready) {
    return (
      <div className="wallpaper flex h-full items-center justify-center px-6">
        {unreachable ? (
          <div className="flex flex-col items-center gap-4 text-center">
            <WifiOff size={22} className="text-muted-foreground" />
            <div>
              <div className="text-[17px] font-medium">Can't reach shipwith</div>
              <div className="mt-1 text-[14px] text-muted-foreground">Your bots keep working. This reconnects when you're back online.</div>
            </div>
            <button className="btn btn-glass h-10 px-5" onClick={() => window.dispatchEvent(new Event("shipwith:retry"))}>
              Try again
            </button>
          </div>
        ) : (
          <Thinking label="Waking your bots" />
        )}
      </div>
    );
  }

  return (
    <TooltipProvider delayDuration={300}>
    {/* The sidebar collapses to icons on desktop (remembered in its cookie) and is a sheet on phones. */}
    <SidebarProvider defaultOpen={sidebarOpenByDefault()} className="wallpaper safe-area h-full min-h-0 overflow-hidden" style={{ "--sidebar-width": "18rem" } as CSSProperties}>
      <Sidebar onNewGroup={() => setNewGroup([])} onNewProject={() => setNewProject(true)} onLogout={logout} />
      <PhoneSidebarButton />
      {/* `*:min-w-0` lets every page shrink below its content's width instead of overflowing on phones. */}
      <SidebarInset className="relative min-h-0 min-w-0 flex-row *:min-w-0">
        <OfflineBanner />
        <Routes location={background}>
          <Route index element={<Home />} />
          <Route path="bot/:id" element={<BotRoute covered={inSettings} panelOpen={panelOpen} setPanelOpen={setPanelOpen} onStartGroup={setNewGroup} />} />
          <Route path="bot/:id/run/:runId" element={<TracePage />} />
          <Route path="bot/:id/context" element={<ContextPage />} />
          <Route path="group/:id" element={<GroupPage />} />
          <Route path="project/:id" element={<ProjectPage onNewAgent={(pid) => setNewBot(pid)} />} />
          <Route
            path="project/:id/task/:taskId"
            element={<TaskPage />}
          />
          <Route path="inbox" element={<InboxPage />} />
          <Route path="computer" element={<ComputerPage />} />
          <Route path="queue" element={<QueuePage />} />
          <Route path="files" element={<FilesPage onNewProject={() => setNewProject(true)} />} />
          <Route path="files/:folder" element={<FilesPage onNewProject={() => setNewProject(true)} />} />
          <Route path="skills" element={<SkillsPage />} />
          <Route path="connect" element={<Navigate to={`/app/settings/marketplace${location.search}`} replace state={{ fromApp: location.key !== "default" }} />} />
          <Route path="connect/openrouter" element={<OpenRouterCallbackPage />} />
          <Route path="cli" element={<CliApprovePage />} />
          <Route path="*" element={<Navigate to="/app" replace />} />
        </Routes>
      </SidebarInset>
      <NewBotDialog open={newBot !== false} projectId={typeof newBot === "string" ? newBot : null} onClose={() => setNewBot(false)} />
      <NewProjectDialog open={newProject} onClose={() => setNewProject(false)} />
      <NewGroupDialog open={newGroup !== null} preselect={newGroup ?? []} onClose={() => setNewGroup(null)} />
      <CommandPalette open={palette} onClose={() => setPalette(false)} onNewBot={() => setNewBot(true)} />
      {desktop && <DesktopRunnerPrompt onAnswered={() => setMacAnswered(true)} />}
      {desktop && <MachineSetupSheet />}
      {/* One question at a time: this Mac, then its CLIs, then a model. */}
      <ConnectOnboarding hold={inSettings || !macAnswered || settingUp} />
      <ConfirmHost />
      {inSettings && <SettingsModal section={section} sub={rawApp ?? null} onClose={closeSettings} />}
    </SidebarProvider>
    </TooltipProvider>
  );
}

/** The sidebar's last state on desktop, from the cookie its provider writes (default: open). */
function sidebarOpenByDefault(): boolean {
  return !/(?:^|;\s*)sidebar_state=false/.test(document.cookie);
}

/** Phones: the sidebar is a sheet, opened from this floating button (pages leave room for it). */
function PhoneSidebarButton() {
  const { isMobile, setOpenMobile } = useSidebar();
  if (!isMobile) return null;
  return (
    <button className="btn btn-glass btn-icon fixed top-[calc(env(safe-area-inset-top)+0.75rem)] left-[calc(env(safe-area-inset-left)+0.75rem)] z-30 h-11 w-11" onClick={() => setOpenMobile(true)} aria-label="Open sidebar">
      <Menu size={19} />
    </button>
  );
}
