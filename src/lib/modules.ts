import { diagnosticsRead } from "./install-ops.ts";
import { manufacturingAreaLevel } from "./manufacturing/roles.ts";

/** Where a module stands. Live and Beta open; Planned, Hidden and In progress stay developer-only. */
export type ModuleStatus = "live" | "beta" | "in_progress" | "planned" | "hidden";
export const MODULE_STATUSES: ModuleStatus[] = ["live", "beta", "in_progress", "planned", "hidden"];
export const MODULE_STATUS_LABEL: Record<ModuleStatus, string> = {
  live: "Live",
  beta: "Beta",
  in_progress: "In progress",
  planned: "Planned",
  hidden: "Hidden",
};

export type AppModule = {
  id: string;
  label: string;
  to?: string;
  /** Search params for `to`. */
  search?: Record<string, string>;
  /** Opens for people with access: status is live or beta (after any company override). */
  ready: boolean;
  status: ModuleStatus;
  /** One line for the Company Modules list. */
  summary: string;
  /** False for features that live inside another tab (Approvals, Feedback, Diagnostics…). */
  tab?: boolean;
  /** Where it lives when it is not its own tab. */
  home?: string;
  /** Only owners and developers see it, whatever the status. */
  ownerOnly?: boolean;
  /**
   * Off the icon rail. The modules grid and the role menu still list it.
   * The rail has to fit a laptop; these two would push that menu past it.
   */
  rail?: boolean;
  blurb: string;
  /**
   * Title-case name for the rail and the grid. `label` stays as stored (sometimes caps);
   * set this when the stored label should not be shown as-is.
   */
  title?: string;
};

/** CrokPit module id. Stored rows and old clients may still say "boss"; read through normalizeModuleId. */
export const CROK_MODULE_ID = "crok";
/** The personal module (ME): homepage, My Files, settings. Open to every signed-in user. */
export const ME_MODULE_ID = "me";
export const LEGACY_CROK_MODULE_ID = "boss";

/** Map the pre-rename id "boss" to "crok". Every other id passes through. */
export function normalizeModuleId(id: string): string {
  return id === LEGACY_CROK_MODULE_ID ? CROK_MODULE_ID : id;
}

export function isCrokModule(id: string | null | undefined): boolean {
  return id === CROK_MODULE_ID || id === LEGACY_CROK_MODULE_ID;
}

/**
 * Role defaults the desk can save. Engineering, Manufacture, Receiving, and
 * Shipping stay on the list while the built-in status is planned, so a live
 * override is not required to keep a level.
 */
const GRANT_WHILE_PLANNED = new Set(["engineering", "manufacture", "receiving", "shipping"]);

export function roleModuleGrantable(mod: { id: string; ready: boolean }): boolean {
  if (isCrokModule(mod.id) || mod.id === "chat" || mod.id === "me" || mod.id === "diagnostics") return false;
  return mod.ready || GRANT_WHILE_PLANNED.has(mod.id);
}

type Def = Omit<AppModule, "ready">;
const mod = (d: Def): AppModule => ({ ...d, ready: isOpenStatus(d.status) });

export function isOpenStatus(status: ModuleStatus): boolean {
  return status === "live" || status === "beta";
}

/**
 * The one module registry: every module and feature in CROK with its status. Rail modules
 * (tab !== false) appear in the icon rail and the grid; the rest show on CROKPIT > Company Modules only.
 * The company can override a status there (company_module.status, migration 0047).
 */
export const MODULE_REGISTRY: AppModule[] = [
  mod({ id: "me", label: "ME", title: "Me", to: "/me", status: "live", summary: "Your home, inbox, files and settings.", blurb: "" }),
  mod({ id: "estimate", label: "Estimate", to: "/estimates", status: "live", summary: "Bids, revisions, print, T&C, score cards, and the Material catalog.", blurb: "" }),
  mod({ id: "job", label: "Job", to: "/field", status: "live", summary: "Jobs, cost codes, folders and the estimate copy.", blurb: "" }),
  mod({ id: "time", label: "Time", to: "/time", status: "live", summary: "Time entry on job cost codes.", blurb: "" }),
  mod({
    id: "labor",
    label: "Labor",
    title: "Labor & Resources",
    to: "/labor",
    status: "live",
    summary: "Who is assigned to which job, and how full the shop is.",
    blurb: "People on jobs, utilization, and planned hours against the clock.",
  }),
  mod({
    id: "recruit",
    label: "Recruit",
    to: "/recruit",
    status: "beta",
    summary: "Hiring: job openings and hiring stages. Internal only for now.",
    blurb: "Job openings and hiring stages.",
  }),
  mod({
    id: "account",
    label: "ACCOUNT",
    title: "Account",
    to: "/account",
    status: "beta",
    summary: "Books, job cost, AP, AR, tax and import.",
    blurb: "Books, job cost, AP and AR.",
  }),
  mod({ id: "report", label: "Report", to: "/reports", status: "live", summary: "Shop reports.", blurb: "" }),
  mod({ id: "expense", label: "Expense", to: "/expense", status: "live", summary: "Receipt scan, accept and coding.", blurb: "" }),
  mod({
    id: "material",
    label: "Purchasing",
    to: "/purchasing",
    status: "beta",
    summary: "Fulfill approved purchase orders: vendor quotes, the PO, receipts, and close.",
    blurb: "Approved orders arrive here. The Project Manager approves them on Approvals. Purchasing does not approve.",
  }),
  mod({
    id: "manufacture",
    label: "Manufacture",
    to: "/manufacture",
    status: "planned",
    summary: "Work orders, travelers, and labels. Closed until the company opens it.",
    blurb: "UL and General stay in separate folders. Kits for bidding stay in Estimate.",
  }),
  mod({
    id: "receiving",
    label: "Receiving",
    to: "/receiving",
    status: "planned",
    summary: "Receipts, inspection, and put-away. Closed until the company opens it.",
    blurb: "A receipt follows a purchase order. Stock is updated when put-away is stored.",
  }),
  mod({
    id: "shipping",
    label: "Shipping",
    to: "/shipping",
    status: "planned",
    summary: "Pick, pack, and ship. Closed until the company opens it.",
    blurb: "A shipment tells the job when the goods leave.",
  }),
  mod({ id: "storage", label: "SANDBOX", title: "Sandbox", to: "/storage", status: "live", summary: "Shared file drops.", blurb: "" }),
  mod({ id: "apps", label: "Apps", to: "/apps", status: "live", summary: "Documents, spreadsheets, slides and PDF in the browser.", blurb: "" }),
  mod({
    id: "diagnostics",
    label: "Diagnostics",
    to: "/diagnostics",
    status: "beta",
    summary: "Background jobs, configuration, disk, backups and services. IT admin and developer can change it. Owners can look.",
    blurb: "",
  }),
  mod({ id: "chat", label: "Chat", to: "/chat", status: "live", summary: "Team chat and calls.", blurb: "" }),
  mod({ id: "mail", label: "Mail", to: "/me/inbox", status: "beta", summary: "Shop mail with your own provider. Opens your Inbox.", blurb: "" }),
  mod({ id: "crm", label: "CRM", to: "/crm", status: "live", summary: "Contacts before the bid.", blurb: "Contacts before the bid. The customer is not a job." }),
  mod({
    id: "surveys",
    label: "Surveys",
    to: "/surveys",
    status: "live",
    rail: false,
    summary: "Questions for the shop, named or anonymous, with a window and results.",
    blurb: "Choice, multi-choice, rating, and text. Pick who answers.",
  }),
  mod({
    id: "banners",
    label: "Banners",
    to: "/banners",
    status: "live",
    rail: false,
    summary: "Scheduled notices across the top. Mute a sender or a type in Settings.",
    blurb: "Info, warning, or critical. A timesheet rule clears once time is entered.",
  }),
  mod({ id: "crok", label: "CROKPIT", title: "Pit", to: "/desk", status: "live", summary: "People, roles, company modules and volumes, and company settings. Owners.", blurb: "" }),
  // ---- features inside other tabs (Company Modules list only)
  mod({ id: "approvals", label: "Approvals", to: "/approvals", tab: false, home: "ME", status: "live", summary: "Approve timesheets, expenses and purchases.", blurb: "" }),
  mod({ id: "feedback", label: "Feedback", to: "/feedback", tab: false, home: "Header", status: "live", summary: "The feedback board.", blurb: "" }),
  mod({ id: "local-ai", label: "Local AI", to: "/apps/local-ai", tab: false, home: "Apps", status: "beta", summary: "Private chat with a model on the shop server. AnythingLLM stays a separate button.", blurb: "" }),
  mod({ id: "infrastructure", label: "Infrastructure", to: "/diagnostics", tab: false, home: "Diagnostics", ownerOnly: true, status: "beta", summary: "Optional Diagnostics add-on: Proxmox cluster, UPS power, GPU and rack watcher, storage hosts.", blurb: "" }),
  mod({ id: "windows", label: "Windows", to: "/apps/windows", tab: false, home: "Apps", status: "beta", summary: "Windows desktops in the browser.", blurb: "" }),
  mod({
    id: "engineering",
    label: "CROK Vault",
    to: "/engineering",
    status: "planned",
    summary: "CROK Vault: any file, with check-out, check-in, revisions, and vault settings.",
    blurb: "Files for a job: drawings, PDFs, models, and specs. The tab appears when this module is open.",
  }),
  mod({
    id: "company-map",
    label: "Company Map",
    to: "/apps/company-map",
    tab: false,
    home: "Apps",
    status: "beta",
    summary: "Private globe of offices, open worksites, prospects, and places people recommend.",
    blurb: "Self-hosted map. No outside map service and no live tracking.",
  }),
  mod({
    id: "software",
    label: "Software",
    to: "/apps/software",
    tab: false,
    home: "Apps",
    status: "live",
    summary: "Windows and Linux applications the shop keeps on hand.",
    blurb: "Programs people need often. License keys are not stored here.",
  }),
];

/** Modules on the rail and in the grid, in order. */
export const APP_MODULES: AppModule[] = MODULE_REGISTRY.filter((m) => m.tab !== false);

/** Modules whose status the company cannot change: they hold the app together. */
export const STATUS_LOCKED = new Set(["me", "crok", "storage"]);

/**
 * Chat stays a link for anyone who can use it. A Planned / Hidden / In progress
 * override used to grey the tab and the home tile. Live and Beta still apply.
 * Group calls hide on their own when LiveKit is off — that is not this status.
 */
export const CHAT_MODULE_ID = "chat";

/** Company Modules pane: related modules under roll-up headers. Every registry id appears once. */
export type ModuleGroup = { id: string; title: string; hint?: string; ids: readonly string[] };
export const MODULE_GROUPS: readonly ModuleGroup[] = [
  { id: "core", title: "Core", hint: "Always on", ids: ["me", "crok", "storage"] },
  { id: "work", title: "Jobs & field", ids: ["estimate", "job", "engineering", "time", "labor", "expense", "material", "manufacture", "receiving", "shipping"] },
  { id: "books", title: "Books & reports", ids: ["account", "report"] },
  { id: "people", title: "People & CRM", ids: ["recruit", "crm", "surveys", "banners"] },
  { id: "desk", title: "Desk tools", ids: ["apps", "diagnostics", "chat", "mail"] },
  {
    id: "embedded",
    title: "Inside other screens",
    hint: "Features that live in another screen",
    ids: ["approvals", "feedback", "local-ai", "windows", "infrastructure", "software", "company-map"],
  },
];

/** Resolve MODULE_GROUPS against the registry (skips unknown ids; keeps group order). */
export function modulesByGroup(registry: readonly AppModule[] = MODULE_REGISTRY): { group: ModuleGroup; mods: AppModule[] }[] {
  const byId = new Map(registry.map((m) => [m.id, m]));
  return MODULE_GROUPS.map((group) => ({
    group,
    mods: group.ids.map((id) => byId.get(id)).filter((m): m is AppModule => Boolean(m)),
  })).filter((g) => g.mods.length > 0);
}

export type ModuleStatusOverrides = Record<string, ModuleStatus>;

/** First option of the Company Modules status select: the built-in status, or "Always on" for locked ones. */
export function statusDefaultLabel(builtIn: ModuleStatus, locked: boolean): string {
  return locked ? `Always on (${MODULE_STATUS_LABEL[builtIn]})` : `Default (${MODULE_STATUS_LABEL[builtIn]})`;
}

/** Statuses the Company Modules select may save for this module (built-in is the Default option). */
export function statusChoices(id: string, builtIn: ModuleStatus): ModuleStatus[] {
  const choices = MODULE_STATUSES.filter((s) => s !== builtIn);
  if (normalizeModuleId(id) === CHAT_MODULE_ID) return choices.filter((s) => isOpenStatus(s));
  return choices;
}

/** The status after the company's override (locked modules ignore it). Chat ignores a closed override. */
export function effectiveStatus(m: Pick<AppModule, "id" | "status">, overrides?: ModuleStatusOverrides | null): ModuleStatus {
  if (STATUS_LOCKED.has(m.id)) return m.status;
  const o = overrides?.[normalizeModuleId(m.id)];
  if (!o || !MODULE_STATUSES.includes(o)) return m.status;
  if (normalizeModuleId(m.id) === CHAT_MODULE_ID && !isOpenStatus(o)) return m.status;
  return o;
}

/**
 * Header tab is a real link (same style as the other open modules).
 * False is the grey "Not launched" label (`text-muted/70`, not a link).
 * Chat always takes the link when it has a route. A closed company status,
 * a screen grant, or LiveKit being down must not mute that label.
 */
export function headerTabOpen(mod: Pick<AppModule, "id" | "ready" | "to">): boolean {
  if (!mod.to) return false;
  if (normalizeModuleId(mod.id) === CHAT_MODULE_ID) return true;
  return mod.ready;
}

/** Modules with the company's overrides applied (status and ready). */
export function withStatus<T extends AppModule>(mods: T[], overrides?: ModuleStatusOverrides | null): T[] {
  if (!overrides || !Object.keys(overrides).length) return mods;
  return mods.map((m) => {
    const status = effectiveStatus(m, overrides);
    return status === m.status ? m : { ...m, status, ready: isOpenStatus(status) };
  });
}

/** The header title for a module: its title, else its label (already title case). */
export function moduleTitle(mod: Pick<AppModule, "label" | "title">): string {
  return mod.title ?? mod.label;
}

/** A named shop role. Viewer is the floor. An empty role and "none" stay out of the org chart. */
function shopRoleSeesOrgChart(role: string | null | undefined): boolean {
  const key = String(role ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s.\-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "");
  return key.length > 0 && key !== "none";
}

export function canSeeModule(
  mod: AppModule,
  opts: {
    isOwner: boolean;
    isDeveloper: boolean;
    access: Record<string, string>;
    moduleStatus?: ModuleStatusOverrides | null;
    /** Same gate as the CROKPIT page. Anyone else does not see the tile. */
    canEnterCrokpit?: boolean;
    /** Shop role. An admin may open the people import in CROKPIT. */
    role?: string;
    /** Install owner, or Owner/Admin of that owner's shop. */
    installOps?: boolean;
    /** Module ids this company turned off. Me, CROKPIT, and Sandbox stay visible. */
    disabledModules?: ReadonlySet<string>;
    /** Module ids with at least one screen turned on. Computed by the menu, not here. */
    grantedModules?: ReadonlySet<string>;
  },
): boolean {
  if (opts.disabledModules?.has(mod.id) && !STATUS_LOCKED.has(mod.id)) return false;
  const status = effectiveStatus(mod, opts.moduleStatus);
  // CROKPIT stays closed for everyone but the owner and an admin.
  // Viewer and above still see the tile so they can open the org chart.
  if (isCrokModule(mod.id)) {
    if (opts.canEnterCrokpit === true) return true;
    if ((opts.role ?? "").trim().toLowerCase() === "admin") return true;
    return shopRoleSeesOrgChart(opts.role);
  }
  // Diagnostics is its own rail item. IT admin and developer may open it. An owner may look.
  // Everyone else, including another company's admin, does not see the tile.
  // A company that hides the module still hides the tile. Infrastructure stays inside the page.
  if (mod.id === "diagnostics" || mod.id === "infrastructure") {
    return diagnosticsRead(opts) && isOpenStatus(status);
  }
  // ME is each signed-in user's own homepage: always there, no grant needed.
  if (mod.id === ME_MODULE_ID) return true;
  // The owner sees every launched module, including one their access row marks none.
  // Planned and company-hidden modules stay off the menu.
  // Engineering stays off the rail until the company opens it. A direct URL still hits the server gate.
  // CAD Manager and IT Admin or IT Manager see it then, even before a per-person access row exists.
  // The admin role does not: Engineering access has to be set.
  if (mod.id === "engineering") {
    if (!isOpenStatus(status)) return false;
    const role = (opts.role ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
    if (role === "cad_manager" || role === "it_admin" || role === "it_manager") return true;
  }
  if (opts.isOwner && isOpenStatus(status)) return true;
  if (!isOpenStatus(status)) {
    if (opts.isDeveloper) return true;
    // A closed Apps tile stays for someone the role actually granted.
    if (mod.id === "apps" && (opts.access.apps ?? "none") !== "none") return true;
    return false;
  }
  if (mod.ownerOnly) return opts.isDeveloper === true;
  if (mod.id === "chat") {
    if ((opts.access.chat ?? "none") !== "none") return true;
    return opts.grantedModules?.has("chat") === true;
  }
  if (mod.id === "apps") {
    if ((opts.access.apps ?? "none") !== "none" || (opts.access.software ?? "none") !== "none") return true;
    return opts.grantedModules?.has("apps") === true || opts.grantedModules?.has("software") === true;
  }
  if (mod.id === "manufacture" || mod.id === "receiving" || mod.id === "shipping" || mod.id === "material") {
    const level = manufacturingAreaLevel(
      { userId: "", role: opts.role ?? "", isOwner: false, isDeveloper: false, access: opts.access },
      mod.id,
    );
    if (level !== "none") return true;
  }
  if ((opts.access[mod.id] ?? "none") !== "none") return true;
  return opts.grantedModules?.has(mod.id) === true;
}

/** CROKPIT shows in the nav for everyone but is locked unless the caller may enter it. */
export function crokpitLocked(mod: Pick<AppModule, "id">, opts: { canEnterCrokpit?: boolean; role?: string }): boolean {
  if (!isCrokModule(mod.id)) return false;
  if (opts.canEnterCrokpit) return false;
  return (opts.role ?? "").trim().toLowerCase() !== "admin";
}

export type ToolLink = {
  id: string;
  label: string;
  to?: string;
  ready: boolean;
  blurb: string;
  kind?: "primary" | "ghost";
  align?: "start" | "end";
  screenNo?: number;
  action?: "print" | "noop";
};

export type ChromeModule =
  | "me"
  | "estimate"
  | "expense"
  | "crok"
  | "storage"
  | "apps"
  | "chat"
  | "job"
  | "time"
  | "labor"
  | "report"
  | "account"
  | "crm"
  | "recruit"
  | "material"
  | "surveys"
  | "banners"
  | "diagnostics"
  | "engineering"
  | "manufacture"
  | "receiving"
  | "shipping";

export function moduleForPath(pathname: string): ChromeModule | "keep" {
  if (pathname === "/purchasing" || pathname.startsWith("/purchasing/")) return "material";
  if (pathname.startsWith("/expense")) return "expense";
  if (pathname === "/me" || pathname.startsWith("/me/") || pathname.startsWith("/cubby") || pathname.startsWith("/approvals")) return "me";
  if (pathname.startsWith("/storage")) return "storage";
  if (pathname.startsWith("/apps")) return "apps";
  if (pathname.startsWith("/chat")) return "chat";
  if (pathname.startsWith("/diagnostics")) return "diagnostics";
  if (pathname.startsWith("/desk") || pathname.startsWith("/manage")) return "crok";
  if (pathname.startsWith("/field")) return "job";
  if (pathname.startsWith("/time")) return "time";
  if (pathname === "/labor" || pathname.startsWith("/labor/")) return "labor";
  if (pathname.startsWith("/reports")) return "report";
  if (pathname.startsWith("/account") || pathname === "/import") return "account";
  if (pathname === "/crm" || pathname.startsWith("/crm/")) return "crm";
  if (pathname === "/surveys" || pathname.startsWith("/surveys/")) return "surveys";
  if (pathname === "/banners" || pathname.startsWith("/banners/")) return "banners";
  if (pathname === "/recruit" || pathname.startsWith("/recruit/")) return "recruit";
  if (pathname === "/engineering" || pathname.startsWith("/engineering/")) return "engineering";
  if (pathname === "/manufacture" || pathname.startsWith("/manufacture/")) return "manufacture";
  if (pathname === "/receiving" || pathname.startsWith("/receiving/")) return "receiving";
  if (pathname === "/shipping" || pathname.startsWith("/shipping/")) return "shipping";
  if (
    pathname.startsWith("/print-options") ||
    pathname.startsWith("/estimates") ||
    pathname.startsWith("/jobs") ||
    pathname === "/new" ||
    pathname.startsWith("/print") ||
    pathname.startsWith("/terms") ||
    pathname.startsWith("/parts") ||
    pathname.startsWith("/assemblies") ||
    pathname.startsWith("/material") ||
    pathname.startsWith("/scorecards") ||
    pathname.startsWith("/lists")
  ) {
    return "estimate";
  }
  return "keep";
}

export const ESTIMATE_TOOLS: ToolLink[] = [
  { id: "new", label: "New estimate", to: "/new", ready: true, blurb: "", kind: "primary", screenNo: 110 },
  { id: "material-editor", label: "Material", to: "/material", ready: true, blurb: "", screenNo: 130 },
  { id: "terms", label: "T&C editor", to: "/terms", ready: true, blurb: "", screenNo: 150 },
  { id: "scorecards", label: "Score cards", to: "/scorecards", ready: true, blurb: "", screenNo: 160 },
  { id: "lists", label: "Tab lists", to: "/lists", ready: true, blurb: "", screenNo: 190 },
  { id: "print-options", label: "Settings", to: "/print-options", ready: true, blurb: "", align: "end", screenNo: 170 },
];

export const EXPENSE_TOOLS: ToolLink[] = [];

export const STORAGE_TOOLS: ToolLink[] = [];

export const DIAGNOSTICS_TOOLS: ToolLink[] = [
  { id: "deploys", label: "Deploys", to: "/diagnostics/deploys", ready: true, blurb: "", screenNo: 210 },
];

export const ME_TOOLS: ToolLink[] = [
  { id: "me-home", label: "Home", to: "/me", ready: true, blurb: "", kind: "primary", screenNo: 12 },
  { id: "me-inbox", label: "Inbox", to: "/me/inbox", ready: true, blurb: "", screenNo: 430 },
  { id: "me-files", label: "My Files", to: "/me/files", ready: true, blurb: "", screenNo: 420 },
  { id: "me-approvals", label: "Approvals", to: "/approvals", ready: true, blurb: "", screenNo: 15 },
  { id: "me-settings", label: "Settings", to: "/me/settings", ready: true, blurb: "", screenNo: 13 },
];

export const APP_TOOLS: ToolLink[] = [
  // No "Desk" launcher: /apps redirects to the spreadsheet. Each app below is its own sidebar row.
  { id: "apps-spreadsheet", label: "Spreadsheet", to: "/apps/spreadsheet", ready: true, blurb: "", screenNo: 710 },
  { id: "apps-document", label: "Document", to: "/apps/document", ready: true, blurb: "", screenNo: 720 },
  { id: "apps-slides", label: "Presentation", to: "/apps/slides", ready: true, blurb: "", screenNo: 750 },
  { id: "apps-pdf", label: "PDF", to: "/apps/pdf", ready: true, blurb: "", screenNo: 760 },
  { id: "apps-windows", label: "Windows", to: "/apps/windows", ready: true, blurb: "", screenNo: 770 },
  { id: "apps-local-ai", label: "Local AI", to: "/apps/local-ai", ready: true, blurb: "", screenNo: 790 },
  { id: "apps-software", label: "Software", to: "/apps/software", ready: true, blurb: "", screenNo: 775 },
  { id: "apps-company-map", label: "Company Map", to: "/apps/company-map", ready: true, blurb: "", screenNo: 785 },
];

export const CHAT_TOOLS: ToolLink[] = [
  { id: "chat-settings", label: "Settings", to: "/chat-settings", ready: true, blurb: "", align: "end", screenNo: 510 },
];

export const TIME_TOOLS: ToolLink[] = [];

export const JOB_TOOLS: ToolLink[] = [
  // My jobs / All jobs, year and filter live in the job list column (src/routes/field.index.tsx).
  { id: "field-settings", label: "Settings", to: "/field/settings", ready: true, blurb: "" },
];

export const REPORT_TOOLS: ToolLink[] = [];

export const ACCOUNT_TOOLS: ToolLink[] = [
  { id: "account-books", label: "Books", to: "/account", ready: true, blurb: "", kind: "primary", screenNo: 1000 },
  { id: "account-import", label: "Import", to: "/import", ready: true, blurb: "", screenNo: 1010 },
];

/** CRM views live in the page's own tab row (src/components/crm-desk.tsx). */
export const CRM_TOOLS: ToolLink[] = [];

/** Recruit views live in the page's own tabs (src/routes/recruit.tsx). */
export const RECRUIT_TOOLS: ToolLink[] = [];

/** Labor views live in the page's own tabs (src/routes/labor.tsx). */
export const LABOR_TOOLS: ToolLink[] = [];

export const ORG_CHART_TOOL: ToolLink = {
  id: "desk-org",
  label: "Org chart",
  to: "/desk?section=org",
  ready: true,
  blurb: "",
};

export const CROK_TOOLS: ToolLink[] = [
  { id: "desk-people", label: "People", to: "/desk", ready: true, blurb: "", kind: "primary", screenNo: 900 },
  ORG_CHART_TOOL,
  { id: "desk-roles", label: "Roles", to: "/desk?pane=roles", ready: true, blurb: "" },
  { id: "desk-modules", label: "Company Modules", to: "/desk?pane=modules", ready: true, blurb: "" },
  { id: "desk-pid", label: "PID", to: "/desk?pane=pid", ready: true, blurb: "" },
  { id: "desk-showcase", label: "Showcase Links", to: "/desk?pane=showcase", ready: true, blurb: "" },
  { id: "desk-settings", label: "Settings", to: "/desk?pane=settings", ready: true, blurb: "", align: "end" },
  { id: "desk-log", label: "Log", to: "/desk?pane=log", ready: true, blurb: "", align: "end" },
];

export function toolsForModule(mod: ChromeModule): ToolLink[] {
  if (mod === "me") return ME_TOOLS;
  if (mod === "expense") return EXPENSE_TOOLS;
  if (mod === "crok") return CROK_TOOLS;
  if (mod === "storage") return STORAGE_TOOLS;
  if (mod === "diagnostics") return DIAGNOSTICS_TOOLS;
  if (mod === "apps") return APP_TOOLS;
  if (mod === "chat") return CHAT_TOOLS;
  if (mod === "job") return JOB_TOOLS;
  if (mod === "time") return TIME_TOOLS;
  if (mod === "labor") return LABOR_TOOLS;
  if (mod === "report") return REPORT_TOOLS;
  if (mod === "account") return ACCOUNT_TOOLS;
  if (mod === "crm") return CRM_TOOLS;
  if (mod === "recruit") return RECRUIT_TOOLS;
  if (mod === "estimate") return ESTIMATE_TOOLS;
  if (mod === "material") return [];
  if (mod === "engineering") return [];
  if (mod === "manufacture" || mod === "receiving" || mod === "shipping") return [];
  return [];
}
