// The icon registry: every icon in the app comes from here, and all of them are Phosphor
// (@phosphor-icons/react, MIT). Names are what the app calls each icon; swapping a glyph is a
// one-line change. Weight follows size: regular by default, bold for small icons (pass
// weight="bold", or strokeWidth >= 2.3 from older call sites), fill for active states.
import { forwardRef } from "react";
import {
  Aperture as PAperture,
  Archive as PArchive,
  ArrowCounterClockwise as PArrowCounterClockwise,
  ArrowLeft as PArrowLeft,
  ArrowRight as PArrowRight,
  ArrowSquareOut as PArrowSquareOut,
  ArrowUp as PArrowUp,
  ArrowUpRight as PArrowUpRight,
  ArrowsClockwise as PArrowsClockwise,
  ArrowsOut as PArrowsOut,
  Bell as PBell,
  Brain as PBrain,
  CalendarBlank as PCalendarBlank,
  CaretDown as PCaretDown,
  CaretRight as PCaretRight,
  CaretUp as PCaretUp,
  Chat as PChat,
  ChatCircle as PChatCircle,
  ChatCircleDots as PChatCircleDots,
  Check as PCheck,
  CheckCircle as PCheckCircle,
  Circle as PCircle,
  CircleNotch as PCircleNotch,
  Clock as PClock,
  Cloud as PCloud,
  Copy as PCopy,
  Cpu as PCpu,
  Database as PDatabase,
  DotsSixVertical as PDotsSixVertical,
  EnvelopeSimple as PEnvelopeSimple,
  Eye as PEye,
  EyeSlash as PEyeSlash,
  File as PFile,
  FileText as PFileText,
  Folder as PFolder,
  FolderOpen as PFolderOpen,
  GearSix as PGearSix,
  GitPullRequest as PGitPullRequest,
  Globe as PGlobe,
  Hash as PHash,
  ImageSquare as PImageSquare,
  Info as PInfo,
  Kanban as PKanban,
  Key as PKey,
  Laptop as PLaptop,
  Lightning as PLightning,
  Link as PLink,
  List as PList,
  MagnifyingGlass as PMagnifyingGlass,
  Moon as PMoon,
  PaperPlaneTilt as PPaperPlaneTilt,
  Paperclip as PPaperclip,
  PencilSimple as PPencilSimple,
  Play as PPlay,
  Plus as PPlus,
  Prohibit as PProhibit,
  Pulse as PPulse,
  PushPin as PPushPin,
  PuzzlePiece as PPuzzlePiece,
  Repeat as PRepeat,
  Robot as PRobot,
  RocketLaunch as PRocketLaunch,
  ShieldCheck as PShieldCheck,
  SidebarSimple as PSidebarSimple,
  SignOut as PSignOut,
  SlidersHorizontal as PSlidersHorizontal,
  Sparkle as PSparkle,
  SquaresFour as PSquaresFour,
  Star as PStar,
  Plugs as PPlugs,
  Stack as PStack,
  Stop as PStop,
  Sun as PSun,
  Table as PTable,
  TerminalWindow as PTerminalWindow,
  Trash as PTrash,
  Tray as PTray,
  Triangle as PTriangle,
  UserMinus as PUserMinus,
  UserPlus as PUserPlus,
  Users as PUsers,
  Warning as PWarning,
  WarningOctagon as PWarningOctagon,
  WebhooksLogo as PWebhooksLogo,
  WifiSlash as PWifiSlash,
  Wrench as PWrench,
  X as PX,
  XCircle as PXCircle,
  BellSlash as PBellSlash,
  BookOpen as PBookOpen,
  CalendarCheck as PCalendarCheck,
  Checks as PChecks,
  CaretUpDown as PCaretUpDown,
  Code as PCode,
  Gauge as PGauge,
  GitBranch as PGitBranch,
  Keyboard as PKeyboard,
  Translate as PTranslate,
  Lifebuoy as PLifebuoy,
  ListChecks as PListChecks,
  Microphone as PMicrophone,
  DotsThree as PDotsThree,
  Palette as PPalette,
  Pause as PPause,
  Path as PPath,
  Shapes as PShapes,
  Export as PExport,
  Smiley as PSmiley,
  Storefront as PStorefront,
  Crosshair as PCrosshair,
  ThumbsDown as PThumbsDown,
  ThumbsUp as PThumbsUp,
  User as PUser,
  UsersThree as PUsersThree,
  SpeakerHigh as PSpeakerHigh,
  Waveform as PWaveform,
  Monitor as PMonitor,
  Camera as PCamera,
  DeviceMobile as PDeviceMobile,
  DeviceTablet as PDeviceTablet,
  DeviceRotate as PDeviceRotate,
  TextB as PTextB,
  TextItalic as PTextItalic,
  TextStrikethrough as PTextStrikethrough,
  DownloadSimple as PDownloadSimple,
  UploadSimple as PUploadSimple,
  ClockCounterClockwise as PClockCounterClockwise,
  ArrowsIn as PArrowsIn,
  type Icon as PhosphorIcon,
  type IconProps as PhosphorProps,
} from "@phosphor-icons/react";

export type IconProps = Omit<PhosphorProps, "ref"> & { strokeWidth?: number | string };
export type IconComponent = ReturnType<typeof icon>;

export function icon(Glyph: PhosphorIcon, name: string) {
  const C = forwardRef<SVGSVGElement, IconProps>(function Icon({ strokeWidth, weight, size = 24, ...rest }, ref) {
    const bold = strokeWidth !== undefined && Number(strokeWidth) >= 2.3;
    return <Glyph ref={ref} size={size} weight={weight ?? (bold ? "bold" : "regular")} aria-hidden={rest["aria-label"] ? undefined : true} {...rest} />;
  });
  C.displayName = name;
  return C;
}

export const Activity = icon(PPulse, "Activity");
export const AlertTriangle = icon(PWarning, "AlertTriangle");
export const Aperture = icon(PAperture, "Aperture");
export const Archive = icon(PArchive, "Archive");
export const ArrowLeft = icon(PArrowLeft, "ArrowLeft");
export const ArrowRight = icon(PArrowRight, "ArrowRight");
export const ArrowUp = icon(PArrowUp, "ArrowUp");
export const ArrowUpRight = icon(PArrowUpRight, "ArrowUpRight");
export const Ban = icon(PProhibit, "Ban");
export const Bell = icon(PBell, "Bell");
export const Blocks = icon(PPuzzlePiece, "Blocks");
export const Bot = icon(PRobot, "Bot");
export const Brain = icon(PBrain, "Brain");
export const CalendarClock = icon(PCalendarBlank, "CalendarClock");
export const Check = icon(PCheck, "Check");
export const CheckCircle2 = icon(PCheckCircle, "CheckCircle2");
export const CheckIcon = icon(PCheck, "CheckIcon");
export const ChevronDown = icon(PCaretDown, "ChevronDown");
export const ChevronDownIcon = icon(PCaretDown, "ChevronDownIcon");
export const ChevronRight = icon(PCaretRight, "ChevronRight");
export const ChevronRightIcon = icon(PCaretRight, "ChevronRightIcon");
export const ChevronUpIcon = icon(PCaretUp, "ChevronUpIcon");
export const CircleCheckIcon = icon(PCheckCircle, "CircleCheckIcon");
export const CircleIcon = icon(PCircle, "CircleIcon");
export const CircleSlash = icon(PProhibit, "CircleSlash");
export const Clock = icon(PClock, "Clock");
export const Cloud = icon(PCloud, "Cloud");
export const Copy = icon(PCopy, "Copy");
export const Cpu = icon(PCpu, "Cpu");
export const Database = icon(PDatabase, "Database");
export const ExternalLink = icon(PArrowSquareOut, "ExternalLink");
export const Eye = icon(PEye, "Eye");
export const EyeOff = icon(PEyeSlash, "EyeOff");
export const File = icon(PFile, "File");
export const FileText = icon(PFileText, "FileText");
export const Folder = icon(PFolder, "Folder");
export const FolderKanban = icon(PKanban, "FolderKanban");
export const FolderOpen = icon(PFolderOpen, "FolderOpen");
export const GitPullRequest = icon(PGitPullRequest, "GitPullRequest");
export const Globe = icon(PGlobe, "Globe");
export const GripVertical = icon(PDotsSixVertical, "GripVertical");
export const Hash = icon(PHash, "Hash");
export const ImagePlus = icon(PImageSquare, "ImagePlus");
export const Inbox = icon(PTray, "Inbox");
export const InfoIcon = icon(PInfo, "InfoIcon");
export const KeyRound = icon(PKey, "KeyRound");
export const Laptop = icon(PLaptop, "Laptop");
export const Layers = icon(PStack, "Layers");
export const LayoutGrid = icon(PSquaresFour, "LayoutGrid");
export const Link2 = icon(PLink, "Link2");
export const Loader2 = icon(PCircleNotch, "Loader2");
export const Loader2Icon = icon(PCircleNotch, "Loader2Icon");
export const LogOut = icon(PSignOut, "LogOut");
export const Mail = icon(PEnvelopeSimple, "Mail");
export const Maximize2 = icon(PArrowsOut, "Maximize2");
export const Menu = icon(PList, "Menu");
export const MessageCircle = icon(PChatCircle, "MessageCircle");
export const MessageCircleQuestion = icon(PChatCircleDots, "MessageCircleQuestion");
export const MessageSquare = icon(PChat, "MessageSquare");
export const Moon = icon(PMoon, "Moon");
export const OctagonXIcon = icon(PWarningOctagon, "OctagonXIcon");
export const PanelLeftIcon = icon(PSidebarSimple, "PanelLeftIcon");
export const PanelRight = icon(PSidebarSimple, "PanelRight");
export const Paperclip = icon(PPaperclip, "Paperclip");
export const Pencil = icon(PPencilSimple, "Pencil");
export const Pin = icon(PPushPin, "Pin");
export const Play = icon(PPlay, "Play");
export const Plus = icon(PPlus, "Plus");
export const RefreshCw = icon(PArrowsClockwise, "RefreshCw");
export const Repeat = icon(PRepeat, "Repeat");
export const Rocket = icon(PRocketLaunch, "Rocket");
export const RotateCcw = icon(PArrowCounterClockwise, "RotateCcw");
export const Search = icon(PMagnifyingGlass, "Search");
export const SearchIcon = icon(PMagnifyingGlass, "SearchIcon");
export const Send = icon(PPaperPlaneTilt, "Send");
export const Settings = icon(PGearSix, "Settings");
export const Settings2 = icon(PSlidersHorizontal, "Settings2");
export const SlidersHorizontal = icon(PSlidersHorizontal, "SlidersHorizontal");
export const ShieldCheck = icon(PShieldCheck, "ShieldCheck");
export const Sparkle = icon(PSparkle, "Sparkle");
export const Sparkles = icon(PSparkle, "Sparkles");
export const Square = icon(PStop, "Square");
export const SquareKanban = icon(PKanban, "SquareKanban");
export const Star = icon(PStar, "Star");
export const Plugs = icon(PPlugs, "Plugs");
export const Sun = icon(PSun, "Sun");
export const Table2 = icon(PTable, "Table2");
export const Terminal = icon(PTerminalWindow, "Terminal");
export const Trash2 = icon(PTrash, "Trash2");
export const Triangle = icon(PTriangle, "Triangle");
export const TriangleAlert = icon(PWarning, "TriangleAlert");
export const TriangleAlertIcon = icon(PWarning, "TriangleAlertIcon");
export const UserMinus = icon(PUserMinus, "UserMinus");
export const UserPlus = icon(PUserPlus, "UserPlus");
export const Users = icon(PUsers, "Users");
export const Webhook = icon(PWebhooksLogo, "Webhook");
export const WifiOff = icon(PWifiSlash, "WifiOff");
export const Wrench = icon(PWrench, "Wrench");
export const X = icon(PX, "X");
export const XCircle = icon(PXCircle, "XCircle");
export const XIcon = icon(PX, "XIcon");
export const Zap = icon(PLightning, "Zap");
export const BellOff = icon(PBellSlash, "BellOff");
export const BookOpen = icon(PBookOpen, "BookOpen");
export const CalendarCheck = icon(PCalendarCheck, "CalendarCheck");
export const CheckCheck = icon(PChecks, "CheckCheck");
export const ChevronsUpDown = icon(PCaretUpDown, "ChevronsUpDown");
export const Code = icon(PCode, "Code");
export const Gauge = icon(PGauge, "Gauge");
export const GitBranch = icon(PGitBranch, "GitBranch");
export const Keyboard = icon(PKeyboard, "Keyboard");
export const Languages = icon(PTranslate, "Languages");
export const LifeBuoy = icon(PLifebuoy, "LifeBuoy");
export const ListChecks = icon(PListChecks, "ListChecks");
export const Mic = icon(PMicrophone, "Mic");
export const MoreHorizontal = icon(PDotsThree, "MoreHorizontal");
export const Palette = icon(PPalette, "Palette");
export const Pause = icon(PPause, "Pause");
export const Route = icon(PPath, "Route");
export const Shapes = icon(PShapes, "Shapes");
export const Share = icon(PExport, "Share");
export const Smiley = icon(PSmiley, "Smiley");
export const Storefront = icon(PStorefront, "Storefront");
export const Target = icon(PCrosshair, "Target");
export const ThumbsDown = icon(PThumbsDown, "ThumbsDown");
export const ThumbsUp = icon(PThumbsUp, "ThumbsUp");
export const User = icon(PUser, "User");
export const UsersThree = icon(PUsersThree, "UsersThree");
export const Volume2 = icon(PSpeakerHigh, "Volume2");
export const Waveform = icon(PWaveform, "Waveform");
export const Monitor = icon(PMonitor, "Monitor");
export const Camera = icon(PCamera, "Camera");
export const Smartphone = icon(PDeviceMobile, "Smartphone");
export const Tablet = icon(PDeviceTablet, "Tablet");
export const RotateDevice = icon(PDeviceRotate, "RotateDevice");
export const Bold = icon(PTextB, "Bold");
export const Italic = icon(PTextItalic, "Italic");
export const Strikethrough = icon(PTextStrikethrough, "Strikethrough");
export const Download = icon(PDownloadSimple, "Download");
export const Upload = icon(PUploadSimple, "Upload");
export const History = icon(PClockCounterClockwise, "History");
export const Minimize2 = icon(PArrowsIn, "Minimize2");
