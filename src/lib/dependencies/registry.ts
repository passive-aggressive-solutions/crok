/**
 * What each CROK module needs before it can open.
 * The ids are the services the code actually calls. A module with no entry
 * fails the dependency registry test.
 */
import { MODULE_REGISTRY } from "../modules.ts";

export const DEPENDENCY_IDS = [
  "database",
  "office_healthcheck",
  "office_api",
  "office_callback",
  "office_signer",
  "system_mail",
  "shop_mail",
  "file_volumes",
  "file_shelves",
  "file_scan",
  "ollama",
  "livekit",
  "windows",
  "scheduler",
  "libredwg",
] as const;

export type DependencyId = (typeof DEPENDENCY_IDS)[number];

export type DependencyNeed = "required" | "optional";

export type DependencyDecl = {
  id: DependencyId;
  /** Required means the module stays closed while this dependency is down. */
  need: DependencyNeed;
};

export const DEPENDENCY_LABEL: Record<DependencyId, string> = {
  database: "Database",
  office_healthcheck: "ONLYOFFICE healthcheck",
  office_api: "ONLYOFFICE editor script",
  office_callback: "ONLYOFFICE callback",
  office_signer: "ONLYOFFICE signer",
  system_mail: "System mail",
  shop_mail: "Shop mail",
  file_volumes: "File volumes",
  file_shelves: "File shelves",
  file_scan: "File scan",
  ollama: "Local AI",
  livekit: "Group video",
  windows: "Windows desktops",
  scheduler: "Scheduler",
  libredwg: "LibreDWG",
};

const req = (id: DependencyId): DependencyDecl => ({ id, need: "required" });
const opt = (id: DependencyId): DependencyDecl => ({ id, need: "optional" });

/**
 * One declaration per MODULE_REGISTRY id.
 * Required is a service whose failure would crash the screen or lose a save.
 * Optional is used by the module and still shows on Diagnostics, and it does
 * not close the module.
 */
export const MODULE_DEPENDENCIES: Record<string, readonly DependencyDecl[]> = {
  me: [req("database"), opt("shop_mail"), opt("office_signer")],
  estimate: [req("database"), opt("file_volumes"), opt("file_shelves"), opt("file_scan")],
  job: [req("database"), opt("file_volumes"), opt("file_shelves")],
  time: [req("database")],
  labor: [req("database")],
  recruit: [req("database"), opt("system_mail"), opt("file_volumes"), opt("file_scan"), opt("scheduler")],
  account: [req("database"), opt("scheduler")],
  report: [req("database")],
  expense: [req("database"), opt("file_volumes"), opt("file_scan")],
  // Purchasing (id "material") keeps its order documents in the database, and the Volumes screen treats it as database-only.
  material: [req("database")],
  manufacture: [req("database")],
  receiving: [req("database")],
  shipping: [req("database")],
  storage: [req("database"), req("file_volumes")],
  apps: [
    req("database"),
    req("office_healthcheck"),
    req("office_api"),
    req("office_callback"),
    req("office_signer"),
  ],
  chat: [req("database"), opt("livekit"), opt("file_volumes")],
  mail: [req("database"), req("shop_mail")],
  crm: [req("database")],
  surveys: [req("database")],
  banners: [req("database")],
  crok: [req("database")],
  approvals: [req("database"), opt("system_mail")],
  feedback: [req("database"), opt("file_scan")],
  "local-ai": [req("database"), req("ollama"), opt("file_volumes")],
  diagnostics: [opt("database")],
  infrastructure: [opt("database")],
  windows: [req("database"), req("windows")],
  // libredwg is dwg2dxf: drawing preview and title-block reading. The module stays open when it is missing.
  engineering: [req("database"), req("file_volumes"), opt("file_scan"), opt("libredwg")],
  software: [req("database"), opt("file_volumes"), opt("file_scan")],
  "company-map": [req("database")],
};

export function dependencyDecls(moduleId: string): readonly DependencyDecl[] {
  return MODULE_DEPENDENCIES[moduleId] ?? [];
}

export function modulesMissingDependencyDecl(ids: readonly string[] = MODULE_REGISTRY.map((m) => m.id)): string[] {
  return ids.filter((id) => !MODULE_DEPENDENCIES[id]?.length);
}

/** Diagnostics stays up so the shop can see what is down and turn a module back on. */
export const MAINTENANCE_LOCKED = new Set(["diagnostics"]);

export function maintenanceAllowed(moduleId: string): boolean {
  return Boolean(MODULE_DEPENDENCIES[moduleId]) && !MAINTENANCE_LOCKED.has(moduleId);
}
