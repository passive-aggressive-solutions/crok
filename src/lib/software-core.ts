/**
 * Software library rules that do not touch the database.
 * License keys and activation codes are not a field anywhere in this module.
 */

export const SOFTWARE_MAX_BYTES = 2 * 1024 * 1024 * 1024;

export const SOFTWARE_TOO_BIG =
  "That file is over 2 GB. Upload the extracted package files instead.";

export const MANAGE_REFUSED = "Only an owner or admin can change the software library.";

export const SOFTWARE_CATEGORIES = [
  { id: "utilities", label: "Utilities" },
  { id: "engineering", label: "Engineering/PLC" },
  { id: "networking", label: "Networking" },
  { id: "office", label: "Office/PDF" },
  { id: "security", label: "Security" },
  { id: "media", label: "Media" },
] as const;

export const SOFTWARE_PLATFORMS = [
  { id: "windows", label: "Windows" },
  { id: "linux", label: "Linux" },
  { id: "both", label: "Windows and Linux" },
] as const;

export const SOFTWARE_LICENSES = [
  { id: "open_source", label: "Open source" },
  { id: "freeware", label: "Freeware" },
  { id: "licensed", label: "Licensed" },
] as const;

export type SoftwareCategory = (typeof SOFTWARE_CATEGORIES)[number]["id"];
export type SoftwarePlatform = (typeof SOFTWARE_PLATFORMS)[number]["id"];
export type SoftwareLicense = (typeof SOFTWARE_LICENSES)[number]["id"];
export type SoftwareStatus = "current" | "archived";

const CATEGORY_IDS = new Set<string>(SOFTWARE_CATEGORIES.map((row) => row.id));
const PLATFORM_IDS = new Set<string>(SOFTWARE_PLATFORMS.map((row) => row.id));
const LICENSE_IDS = new Set<string>(SOFTWARE_LICENSES.map((row) => row.id));

export type SoftwareActor = {
  role: string;
  isOwner: boolean;
  /** Platform developer seat. Shop staff with a developer role name are not this. */
  isDeveloper?: boolean;
};

export function normalizeRole(role: string): string {
  return role.trim().toLowerCase().replace(/[\s-]+/g, "_");
}

/**
 * Shop owner, shop admin, or the platform developer seat.
 * Every other signed-in role can browse and download only.
 */
export function canManageSoftware(actor: SoftwareActor): boolean {
  if (actor.isOwner || actor.isDeveloper) return true;
  const role = normalizeRole(actor.role);
  return role === "owner" || role === "admin";
}

export function assertCanManageSoftware(actor: SoftwareActor): void {
  if (!canManageSoftware(actor)) throw new Error(MANAGE_REFUSED);
}

/** The download log is for the owner. Admin can change the library and still cannot read it. */
export function canSeeSoftwareLog(actor: SoftwareActor): boolean {
  if (actor.isOwner) return true;
  return normalizeRole(actor.role) === "owner";
}

export function canSeeSoftwareItem(
  actor: SoftwareActor,
  item: { licenseKind: string; roles: readonly string[] },
): boolean {
  if (canManageSoftware(actor)) return true;
  if (item.licenseKind !== "licensed") return true;
  if (item.roles.length === 0) return true;
  const role = normalizeRole(actor.role);
  return item.roles.some((entry) => normalizeRole(entry) === role);
}

export function assertSoftwareSize(size: number): void {
  if (!Number.isFinite(size) || size <= 0) throw new Error("That file is empty.");
  if (size > SOFTWARE_MAX_BYTES) throw new Error(SOFTWARE_TOO_BIG);
}

export function cleanSoftwareFilename(name: string): string {
  const base = name.split(/[/\\]/).pop()?.replace(/[\u0000-\u001f"]/g, "").trim() ?? "";
  const clean = base.slice(0, 180);
  if (!clean || clean === "." || clean === "..") throw new Error("That file needs a name.");
  return clean;
}

export function cleanHomepage(raw: string): string {
  const text = raw.trim();
  if (!text) return "";
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error("Homepage must be an https address.");
  }
  if (url.protocol !== "https:" || url.username || url.password) throw new Error("Homepage must be an https address.");
  return url.toString().slice(0, 300);
}

export function asCategory(value: string): SoftwareCategory {
  if (!CATEGORY_IDS.has(value)) throw new Error("Pick a category.");
  return value as SoftwareCategory;
}

export function asPlatform(value: string): SoftwarePlatform {
  if (!PLATFORM_IDS.has(value)) throw new Error("Pick Windows, Linux, or both.");
  return value as SoftwarePlatform;
}

export function asLicense(value: string): SoftwareLicense {
  if (!LICENSE_IDS.has(value)) throw new Error("Pick a license type.");
  return value as SoftwareLicense;
}

export function licenseLabel(kind: string, name: string): string {
  if (kind === "open_source") return name.trim() ? `Open source · ${name.trim()}` : "Open source";
  if (kind === "freeware") return "Freeware";
  if (kind === "licensed") return "Licensed";
  return kind;
}

export function platformLabel(platform: string): string {
  return SOFTWARE_PLATFORMS.find((row) => row.id === platform)?.label ?? platform;
}

export function categoryLabel(category: string): string {
  return SOFTWARE_CATEGORIES.find((row) => row.id === category)?.label ?? category;
}

export function formatSoftwareBytes(size: number): string {
  if (!Number.isFinite(size) || size < 0) return "";
  if (size < 1024) return `${Math.round(size)} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  if (size < 1024 * 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  return `${(size / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export type SoftwareFileView = {
  id: number;
  filename: string;
  sizeBytes: number;
  sha256: string;
  uploadedBy: string;
  uploadedAt: string;
  checksumNote: string;
};

export type SoftwareItemView = {
  id: number;
  slug: string;
  name: string;
  vendor: string;
  platform: SoftwarePlatform;
  version: string;
  category: SoftwareCategory;
  licenseKind: SoftwareLicense;
  licenseName: string;
  homepageUrl: string;
  description: string;
  notes: string;
  status: SoftwareStatus;
  roles: string[];
  files: SoftwareFileView[];
  canFetch: boolean;
};

export type SoftwareLogView = {
  id: number;
  itemName: string;
  filename: string;
  userId: string;
  downloadedAt: string;
};

export type SoftwareRoleView = { slug: string; label: string };

export type SoftwareVolumeView = { ready: boolean; dataset: string; message: string };

export type SoftwareDesk = {
  canManage: boolean;
  canSeeLog: boolean;
  volume: SoftwareVolumeView;
  items: SoftwareItemView[];
  roles: SoftwareRoleView[];
  log: SoftwareLogView[];
};

export type SoftwareDraft = {
  id: number | null;
  name: string;
  vendor: string;
  platform: string;
  version: string;
  category: string;
  licenseKind: string;
  licenseName: string;
  homepageUrl: string;
  description: string;
  notes: string;
  roles: string[];
};

export function softwareOnTab(
  item: { platform: string; status: string; category: string; name: string; vendor: string; description: string },
  tab: "windows" | "linux",
  opts: { q: string; category: string; archived: boolean },
): boolean {
  if (tab === "windows" && item.platform === "linux") return false;
  if (tab === "linux" && item.platform === "windows") return false;
  if (!opts.archived && item.status !== "current") return false;
  if (opts.category && item.category !== opts.category) return false;
  const q = opts.q.trim().toLowerCase();
  if (!q) return true;
  return `${item.name} ${item.vendor} ${item.description}`.toLowerCase().includes(q);
}
