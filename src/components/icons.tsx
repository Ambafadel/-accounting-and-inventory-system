import type { LucideProps } from "lucide-react";
import {
  Activity, ArrowDownToLine, Inbox, ArrowLeft, ArrowRight, ArrowRightLeft, BadgeAlert, BadgeCheck,
  Bell, Boxes, Calculator, CalendarDays, ChartColumn, ChartLine, Check, CheckCheck, ChevronDown,
  ChevronLeft, ChevronRight, CircleAlert, CircleCheck, CircleDollarSign, CircleDot, CircleMinus,
  CirclePlus, CircleX, ClipboardCheck, ClipboardList, ClipboardPen, Clock, CloudCheck, CloudOff,
  CloudUpload, Database, Download, Eye, EyeOff, FileDown, FilePen, FileSpreadsheet, FileText,
  Filter, Fish, Gauge, History, Home, Info, KeyRound, Languages, Layers, Link2, ListChecks, LoaderCircle,
  Lock, LogOut, Minus, Moon, Package, PackageCheck, PackageOpen, PackagePlus, Percent, Plus,
  Receipt, RefreshCw, Save, ScanBarcode, Search, Settings, ShieldCheck, Snowflake, Sparkles,
  Sun, Thermometer, Trash2, TrendingDown, TrendingUp, TriangleAlert, Truck, Upload, UserPlus,
  Users, Wallet, Warehouse, X,
  Building2, Camera, CameraOff, Cpu, DownloadCloud, Fingerprint, HardDrive, Image as ImageIcon,
  ImagePlus, ListFilter, MapPin, MemoryStick, Pencil, Phone, Rocket, Share2, SlidersHorizontal, SquareCheck,
  Smartphone, Timer, Wifi, WifiOff, Zap,
} from "lucide-react";

type IconProps = Omit<LucideProps, "ref"> & { title?: string };

// Every icon in the app inherits a consistent 1.9 stroke weight and ARIA-hidden
// default so decorative icons never clutter screen readers.
const base = (p: IconProps) => ({
  size: 18,
  strokeWidth: 1.9,
  "aria-hidden": p.title ? undefined : (true as const),
  role: p.title ? ("img" as const) : undefined,
  "aria-label": p.title,
});

const make = (C: React.ComponentType<LucideProps>) =>
  function Icon(props: IconProps) {
    return <C {...base(props)} {...props} />;
  };

export const IconHome = make(Home);
export const IconReceipt = make(Receipt);
export const IconClipboardList = make(ClipboardList);
export const IconClipboardCheck = make(ClipboardCheck);
export const IconClipboardPen = make(ClipboardPen);
export const IconSummary = make(ChartColumn);
export const IconReports = make(ChartLine);
export const IconShield = make(ShieldCheck);
export const IconSettings = make(Settings);
export const IconSearch = make(Search);
export const IconBell = make(Bell);
export const IconCloud = make(CloudUpload);
export const IconCloudCheck = make(CloudCheck);
export const IconCloudOff = make(CloudOff);
export const IconSun = make(Sun);
export const IconMoon = make(Moon);
export const IconLock = make(Lock);
export const IconLogout = make(LogOut);
export const IconX = make(X);
export const IconPlus = make(Plus);
export const IconCirclePlus = make(CirclePlus);
export const IconMinus = make(Minus);
export const IconCircleMinus = make(CircleMinus);
export const IconDownload = make(Download);
export const IconArrowDownToLine = make(ArrowDownToLine);
export const IconExcel = make(FileSpreadsheet);
export const IconPdf = make(FileText);
export const IconFileDown = make(FileDown);
export const IconFilePen = make(FilePen);
export const IconSave = make(Save);
export const IconCheck = make(Check);
export const IconCheckCheck = make(CheckCheck);
export const IconAlert = make(TriangleAlert);
export const IconInfo = make(Info);
export const IconCircleAlert = make(CircleAlert);
export const IconCircleCheck = make(CircleCheck);
export const IconCircleX = make(CircleX);
export const IconCircleDot = make(CircleDot);
export const IconRefresh = make(RefreshCw);
export const IconUpload = make(Upload);
export const IconTrash = make(Trash2);
export const IconChevronLeft = make(ChevronLeft);
export const IconChevronRight = make(ChevronRight);
export const IconChevronDown = make(ChevronDown);
export const IconArrowLeft = make(ArrowLeft);
export const IconArrowRight = make(ArrowRight);
export const IconSwap = make(ArrowRightLeft);
export const IconPackage = make(Package);
export const IconPackageOpen = make(PackageOpen);
export const IconPackagePlus = make(PackagePlus);
export const IconPackageCheck = make(PackageCheck);
export const IconBoxes = make(Boxes);
export const IconWarehouse = make(Warehouse);
export const IconSnowflake = make(Snowflake);
export const IconThermometer = make(Thermometer);
export const IconClock = make(Clock);
export const IconCalendar = make(CalendarDays);
export const IconTrendUp = make(TrendingUp);
export const IconTrendDown = make(TrendingDown);
export const IconScan = make(ScanBarcode);
export const IconLayers = make(Layers);
export const IconLanguages = make(Languages);
export const IconHistory = make(History);
export const IconFilter = make(Filter);
export const IconWallet = make(Wallet);
export const IconCalculator = make(Calculator);
export const IconUsers = make(Users);
export const IconUserPlus = make(UserPlus);
export const IconKey = make(KeyRound);
export const IconDatabase = make(Database);
export const IconLoader = make(LoaderCircle);
export const IconInbox = make(Inbox);
export const IconTruck = make(Truck);
export const IconFish = make(Fish);
export const IconGauge = make(Gauge);
export const IconSparkles = make(Sparkles);
export const IconLink = make(Link2);
export const IconEye = make(Eye);
export const IconEyeOff = make(EyeOff);
export const IconPercent = make(Percent);
export const IconActivity = make(Activity);
export const IconListChecks = make(ListChecks);
export const IconBadgeCheck = make(BadgeCheck);
export const IconBadgeAlert = make(BadgeAlert);
export const IconDollar = make(CircleDollarSign);
export const IconRows = make(Layers);
export const IconInfoSmall = make(Info);

export const IconFingerprint = make(Fingerprint);
export const IconSmartphone = make(Smartphone);
export const IconMapPin = make(MapPin);
export const IconPencil = make(Pencil);
export const IconImagePlus = make(ImagePlus);
export const IconImage = make(ImageIcon);
export const IconCamera = make(Camera);
export const IconCameraOff = make(CameraOff);
export const IconHardDrive = make(HardDrive);
export const IconCpu = make(Cpu);
export const IconMemory = make(MemoryStick);
export const IconWifi = make(Wifi);
export const IconWifiOff = make(WifiOff);
export const IconRocket = make(Rocket);
export const IconCloudDownload = make(DownloadCloud);
export const IconTimer = make(Timer);
export const IconZap = make(Zap);
export const IconBuilding = make(Building2);
export const IconPhone = make(Phone);

export const IconShare = make(Share2);
export const IconFilterList = make(ListFilter);
export const IconSliders = make(SlidersHorizontal);
export const IconSquareCheck = make(SquareCheck);
