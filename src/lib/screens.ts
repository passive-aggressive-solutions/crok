import { canEditVaultSettings, canViewDrawings } from "./engineering/roles.ts";
import { diagnosticsRead } from "./install-ops.ts";

export const SCREEN_OBJECTS = [
  { id: "COST", label: "Cost" },
  { id: "VENDOR", label: "Vendor" },
  { id: "LIST", label: "List price" },
  { id: "CLIENT", label: "Client" },
  { id: "PROFIT", label: "Markup / profit" },
] as const;

export type ScreenObjectId = (typeof SCREEN_OBJECTS)[number]["id"];
export type ObjectMode = "show" | "mask";
export type ScreenMode = "on" | "off";

export type AppScreen = {
  no: number;
  id: string;
  label: string;
  path: string;
  /** Optional query the URL must carry, e.g. "tab=jobs" for All Jobs on /field. */
  query?: string;
  module: string;
  stage: "live" | "new";
  objects: ScreenObjectId[];
};

export const SCREENS: AppScreen[] = [
  { no: 11, id: "home-settings", label: "Shop desk settings", path: "/settings", module: "home", stage: "live", objects: [] },
  { no: 12, id: "me", label: "ME", path: "/me", module: "me", stage: "live", objects: [] },
  { no: 13, id: "user-options", label: "My settings", path: "/me/settings", module: "me", stage: "live", objects: [] },
  { no: 14, id: "feedback", label: "Feedback", path: "/feedback", module: "me", stage: "live", objects: [] },
  { no: 15, id: "approvals", label: "Approvals", path: "/approvals", module: "me", stage: "live", objects: [] },
  { no: 16, id: "approval-settings", label: "Approval settings", path: "/approvals/settings", module: "me", stage: "live", objects: [] },
  { no: 176, id: "purchasing", label: "Purchasing", path: "/purchasing", module: "material", stage: "live", objects: [] },
  { no: 100, id: "estimates", label: "Estimates", path: "/estimates", module: "estimate", stage: "live", objects: ["COST", "CLIENT"] },
  { no: 110, id: "new-estimate", label: "New estimate", path: "/new", module: "estimate", stage: "live", objects: ["CLIENT"] },
  { no: 120, id: "estimate-desk", label: "Estimate desk", path: "/jobs", module: "estimate", stage: "live", objects: ["COST", "VENDOR", "CLIENT", "PROFIT"] },
  { no: 130, id: "material", label: "Material", path: "/material", module: "estimate", stage: "live", objects: ["COST", "VENDOR", "LIST"] },
  { no: 140, id: "assembly", label: "Material", path: "/assemblies", module: "estimate", stage: "live", objects: ["COST", "VENDOR"] },
  { no: 150, id: "terms", label: "T&C editor", path: "/terms", module: "estimate", stage: "live", objects: [] },
  { no: 160, id: "scorecards", label: "Score cards", path: "/scorecards", module: "estimate", stage: "live", objects: [] },
  { no: 170, id: "settings", label: "Settings", path: "/print-options", module: "estimate", stage: "live", objects: ["PROFIT"] },
  { no: 180, id: "proposal", label: "Proposal", path: "/print", module: "estimate", stage: "live", objects: ["COST", "CLIENT", "PROFIT"] },
  { no: 190, id: "lists", label: "Tab lists", path: "/lists", module: "estimate", stage: "live", objects: ["COST"] },
  { no: 200, id: "diagnostics", label: "Diagnostics", path: "/diagnostics", module: "estimate", stage: "live", objects: [] },
  { no: 210, id: "deploys", label: "Deploys", path: "/diagnostics/deploys", module: "estimate", stage: "live", objects: [] },
  { no: 300, id: "expense", label: "Expense", path: "/expense", module: "expense", stage: "live", objects: ["COST", "VENDOR"] },
  { no: 400, id: "storage", label: "Storage", path: "/storage", module: "storage", stage: "live", objects: [] },
  { no: 430, id: "my-inbox", label: "Inbox", path: "/me/inbox", module: "me", stage: "new", objects: [] },
  { no: 440, id: "mail-settings", label: "Company mail", path: "/me/mail-settings", module: "me", stage: "new", objects: [] },
  { no: 420, id: "my-files", label: "My Files", path: "/me/files", module: "me", stage: "live", objects: [] },
  { no: 410, id: "field", label: "Jobs", path: "/field", module: "job", stage: "live", objects: ["COST", "CLIENT"] },
  { no: 411, id: "field-all", label: "All Jobs", path: "/field", query: "tab=jobs", module: "job", stage: "live", objects: ["COST", "CLIENT"] },
  { no: 450, id: "crm", label: "CRM", path: "/crm", module: "crm", stage: "live", objects: [] },
  { no: 500, id: "chat", label: "Chat", path: "/chat", module: "chat", stage: "live", objects: [] },
  { no: 510, id: "chat-settings", label: "Chat settings", path: "/chat-settings", module: "chat", stage: "live", objects: [] },
  { no: 600, id: "time", label: "Time", path: "/time", module: "time", stage: "live", objects: [] },
  { no: 610, id: "time-settings", label: "Time settings", path: "/time/settings", module: "time", stage: "live", objects: [] },
  { no: 620, id: "labor", label: "Labor & Resources", path: "/labor", module: "labor", stage: "live", objects: [] },
  { no: 700, id: "apps", label: "Apps", path: "/apps", module: "apps", stage: "live", objects: [] },
  { no: 800, id: "reports", label: "Reports", path: "/reports", module: "report", stage: "live", objects: [] }, // S-800
  { no: 710, id: "apps-spreadsheet", label: "Spreadsheet", path: "/apps/spreadsheet", module: "apps", stage: "live", objects: [] },
  { no: 720, id: "apps-document", label: "Document", path: "/apps/document", module: "apps", stage: "live", objects: [] },
  { no: 750, id: "apps-slides", label: "Presentation", path: "/apps/slides", module: "apps", stage: "live", objects: [] },
  { no: 760, id: "apps-pdf", label: "PDF", path: "/apps/pdf", module: "apps", stage: "live", objects: [] },
  { no: 770, id: "apps-windows", label: "Windows", path: "/apps/windows", module: "apps", stage: "live", objects: [] },
  { no: 775, id: "software", label: "Software", path: "/apps/software", module: "software", stage: "live", objects: [] },
  { no: 785, id: "company-map", label: "Company Map", path: "/apps/company-map", module: "company-map", stage: "live", objects: [] },
  { no: 776, id: "engineering", label: "CROK Vault", path: "/engineering", module: "engineering", stage: "new", objects: [] },
  { no: 777, id: "manufacture", label: "Manufacture", path: "/manufacture", module: "manufacture", stage: "new", objects: [] },
  { no: 778, id: "receiving", label: "Receiving", path: "/receiving", module: "receiving", stage: "new", objects: [] },
  { no: 779, id: "shipping", label: "Shipping", path: "/shipping", module: "shipping", stage: "new", objects: [] },
  { no: 790, id: "apps-local-ai", label: "Local AI", path: "/apps/local-ai", module: "apps", stage: "live", objects: [] },
  { no: 780, id: "apps-doc", label: "Quick document", path: "/apps/doc", module: "apps", stage: "live", objects: [] },
  { no: 900, id: "crok", label: "CROK", path: "/desk", module: "crok", stage: "live", objects: [] },
  { no: 1000, id: "account", label: "Account", path: "/account", module: "account", stage: "new", objects: [] },
  { no: 1010, id: "import", label: "Import", path: "/import", module: "account", stage: "live", objects: [] },
  { no: 1020, id: "surveys", label: "Surveys", path: "/surveys", module: "surveys", stage: "live", objects: [] },
  { no: 1030, id: "banners", label: "Banners", path: "/banners", module: "banners", stage: "live", objects: [] },
];

export const SCREEN_STAR = "*";
export const MY_FILES_SCREEN = 420;

export type RoleGrants = {
  screens: Record<number, boolean>;
  objects: Record<string, ObjectMode>;
};

export function emptyGrants(): RoleGrants {
  return { screens: {}, objects: {} };
}

export function objectKey(screenNo: number, objectId: string) {
  return `${screenNo}:${objectId}`;
}

export function screenByNo(no: number): AppScreen | undefined {
  return SCREENS.find((s) => s.no === no);
}

/**
 * The screen for a URL. `search` is the query string (with or without "?"); an
 * entry with `query` only matches when the URL carries it, and wins over the
 * plain entry on the same path (S-411 All Jobs vs S-410 My jobs on /field).
 */
export function screenForPath(pathname: string, search = ""): AppScreen | undefined {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const queryOk = (q?: string) => {
    if (!q) return true;
    return [...new URLSearchParams(q)].every(([k, v]) => params.get(k) === v);
  };
  const hits = SCREENS.filter(
    (s) =>
      s.path !== "/" &&
      (pathname === s.path || pathname.startsWith(`${s.path}/`) || pathname.startsWith(`${s.path}.`)) &&
      queryOk(s.query),
  );
  hits.sort((a, b) => b.path.length - a.path.length || Number(Boolean(b.query)) - Number(Boolean(a.query)));
  return hits[0];
}

export function canOpenScreen(
  opts: {
    isOwner: boolean;
    isDeveloper: boolean;
    access: Record<string, string>;
    grants: RoleGrants;
    /** Install owner, or Owner/Admin of that owner's shop. Kept for other gates. */
    installOps?: boolean;
    /** Shop role. Import is Owner and Admin only. */
    role?: string;
  },
  screen: AppScreen,
): boolean {
  // Diagnostics and every page under it. Same rule for the parent and each child.
  // Checked before the developer bypass and before module "home" (open to everyone).
  // Owner may open it. IT admin and developer may open it. Every other role may not.
  if (screen.path === "/diagnostics" || screen.path.startsWith("/diagnostics/")) {
    return diagnosticsRead(opts);
  }
  if (opts.isDeveloper) return true;
  if (screen.path === "/approvals/settings") {
    const role = String(opts.role ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
    return opts.isOwner || role === "owner" || role === "admin";
  }
  if (screen.no === 1010 || screen.path === "/import") {
    const role = String(opts.role ?? "").trim().toLowerCase().replace(/\s+/g, "_");
    return opts.isOwner || role === "owner" || role === "admin";
  }
  if (screen.module === "home") return true;
  // CROK Vault follows Engineering access, the same level the server enforces.
  // Stage stays "new" so the role editor does not grow a second switch.
  if (screen.module === "engineering") {
    const actor = {
      userId: "",
      role: opts.role ?? "",
      isOwner: opts.isOwner,
      isDeveloper: opts.isDeveloper,
      access: opts.access,
    };
    return canViewDrawings(actor) || canEditVaultSettings(actor);
  }
  // New screens: developers and the owner (key to everything) only.
  if (screen.stage === "new") return opts.isOwner;
  // My Files is each person's own cubby: open to everyone unless a role turns S-420 off.
  if (screen.no === MY_FILES_SCREEN) return opts.grants.screens[screen.no] !== false;
  // Company Map: open to everyone in the shop unless a role turns S-785 off.
  // Worksites and prospects inside it still follow the Jobs and CRM screens.
  if (screen.module === "company-map") return opts.grants.screens[screen.no] !== false;
  // The rest of ME (home, own settings) is always open to the signed-in user.
  if (screen.module === "me") return true;
  if (screen.module === "crok" || screen.module === "boss") return opts.isOwner;
  if (screen.module === "chat") {
    // Turning the screen grant off does not close Chat when the role still has it.
    if (opts.grants.screens[screen.no] === true) return true;
    if ((opts.access.chat ?? "none") !== "none") return true;
    return opts.isOwner;
  }
  if (screen.module === "apps" || screen.module === "software") {
    if (opts.grants.screens[screen.no] === false) return false;
    if (opts.grants.screens[screen.no] === true) return true;
    if ((opts.access.apps ?? "none") !== "none" || (opts.access.software ?? "none") !== "none") return true;
    return opts.isOwner;
  }
  // An explicit off wins, including for the owner. Otherwise the owner opens it.
  if (opts.grants.screens[screen.no] === false) return false;
  if (opts.grants.screens[screen.no] === true) return true;
  if (opts.isOwner) return true;
  return (opts.access[screen.module] ?? "none") !== "none";
}

export function objectMode(
  opts: { isOwner: boolean; isDeveloper: boolean; grants: RoleGrants },
  screenNo: number,
  objectId: ScreenObjectId,
): ObjectMode {
  if (opts.isDeveloper || opts.isOwner) return "show";
  return opts.grants.objects[objectKey(screenNo, objectId)] ?? "show";
}
