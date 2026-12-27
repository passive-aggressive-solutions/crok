/**
 * One icon map for the classic rail and the mint start menu.
 * Custom marks (Diagnostics, Vault) stay here so both menus stay in sync.
 */
import {
  AppWindow,
  BarChart3,
  Box,
  Briefcase,
  Calculator,
  Circle,
  ClipboardList,
  Clock,
  Factory,
  FileSpreadsheet,
  FileText,
  FileType2,
  Map as MapIcon,
  Monitor,
  Presentation,
  Sparkles,
  Gauge,
  HardHat,
  Landmark,
  LayoutGrid,
  Mail,
  Megaphone,
  MessageCircle,
  Package,
  Receipt,
  ShoppingCart,
  Truck,
  UserPlus,
  UserRound,
  Users,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { VaultIcon } from "@/components/vault-icon";

/** Pulse inside a monitor. Same 24px box, stroke, and round caps as the other rail icons. */
function DiagnosticsIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden
    >
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M9 20h6" />
      <path d="M12 16v4" />
      <path d="M7 10.25h2.1l1.05-2.2 1.9 4.4 1.05-2.2H17" />
    </svg>
  );
}

const ICONS: Record<string, LucideIcon> = {
  estimate: Calculator,
  job: Briefcase,
  time: Clock,
  labor: HardHat,
  recruit: UserPlus,
  manufacture: Factory,
  account: Landmark,
  expense: Receipt,
  material: ShoppingCart,
  report: BarChart3,
  chat: MessageCircle,
  mail: Mail,
  crm: Users,
  surveys: ClipboardList,
  banners: Megaphone,
  apps: AppWindow,
  // The apps listed in the Applications flyout (nav-rail APP_ITEM_IDS).
  "apps-spreadsheet": FileSpreadsheet,
  "apps-document": FileText,
  "apps-slides": Presentation,
  "apps-pdf": FileType2,
  "apps-windows": Monitor,
  "apps-software": Package,
  "apps-company-map": MapIcon,
  "apps-local-ai": Sparkles,
  storage: Box,
  crok: Gauge,
  me: Circle,
  receiving: Package,
  shipping: Truck,
};

export function ModuleGlyph({ id, className }: { id: string; className?: string }) {
  if (id === "diagnostics") return <DiagnosticsIcon className={className} />;
  if (id === "engineering") return <VaultIcon className={className} />;
  const Icon = ICONS[id] ?? Circle;
  return <Icon aria-hidden className={className} />;
}

const CATEGORY_ICONS: Record<string, LucideIcon> = {
  you: UserRound,
  work: Briefcase,
  money: Landmark,
  talk: MessageCircle,
  tools: Wrench,
  apps: AppWindow,
  more: LayoutGrid,
};

export function CategoryGlyph({ id, className }: { id: string; className?: string }) {
  const Icon = CATEGORY_ICONS[id] ?? LayoutGrid;
  return <Icon aria-hidden className={className} />;
}

export function hasModuleGlyph(id: string): boolean {
  return id === "diagnostics" || id === "engineering" || Boolean(ICONS[id]);
}
