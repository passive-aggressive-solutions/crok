import { crokpitMiddleware } from "@/lib/crokpit";
import { canEnterCrokpit } from "@/lib/crokpit-core";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { APP_MODULES, LEGACY_CROK_MODULE_ID, isCrokModule, normalizeModuleId, roleModuleGrantable, withStatus, type ModuleStatusOverrides } from "@/lib/modules";
import {
  emptyGrants,
  objectKey,
  SCREEN_STAR,
  type RoleGrants,
} from "@/lib/screens";
import { isCadManagerRole, isItManagerRole, withCadManagerEngineering, engineeringLevel } from "./engineering/roles.ts";
import {
  isManufacturingManagerRole,
  withManufacturingManagerDefaults,
  MANUFACTURING_AREAS,
  type ManufacturingAccess,
} from "./manufacturing/roles.ts";
import {
  loadRoles as loadRolesOn,
  applyRoleDefaultEdits,
  parseRoleDefaults,
  seedSystemRoles as seedSystemRolesOn,
  type SystemRoleSeed,
} from "./role-defaults-seed.ts";

export { isCadManagerRole, isItManagerRole };
export { isManufacturingManagerRole };
export { engineeringDeskLevel } from "./engineering/roles.ts";
import { isDeveloperEmail, isOwnerEmail, normalizeEmail, ownerEmails } from "@/lib/shop";
import { developerBitsFor, developerFlagOn, recordLegacyDeveloperGrant, type Q } from "@/lib/user-flags-core";
import { requireTables } from "@/lib/schema-ready";
import { cachedColumnExists } from "@/lib/schema-probe";
import { chooseShopSeat, SHOP_SEAT_SQL, type ShopSeat } from "@/lib/shop-seat";
import { visibleCompanyShopIds } from "@/lib/family-samples/ids";
import { companyShopIds, maySwitchShop, readPreferredShopId, resolvedShopId } from "@/lib/shop-switch-core";
import { refreshOwners } from "@/lib/owner-store";
import { noteChange } from "@/lib/changelog";
import { setEmployeeActiveInShop, updateEmployeeInShop } from "@/lib/people-roster";
import { inShopTransaction } from "@/lib/shop-tx";
import { canLockAssemblies } from "./assembly-lock-core.ts";

export { canLockAssemblies };

export const ACCESS_LEVELS = ["none", "view", "edit", "admin"] as const;
export type AccessLevel = (typeof ACCESS_LEVELS)[number];

export const SYSTEM_ROLES = ["owner", "admin", "it_admin", "it", "chief_estimator", "estimator", "viewer", "developer"] as const;
export type SystemRole = (typeof SYSTEM_ROLES)[number];
/** @deprecated use SYSTEM_ROLES — kept so existing imports compile */
export const EMPLOYEE_ROLES = SYSTEM_ROLES;
export type EmployeeRole = string;

export type Employee = {
  id: number;
  userId: string | null;
  name: string;
  email: string;
  role: string;
  active: boolean;
  access: Record<string, AccessLevel>;
  /** Set on People by an owner or admin. Off until they turn it on. */
  isManager: boolean;
};

export type ShopRole = {
  slug: string;
  label: string;
  isSystem: boolean;
  defaults: Record<string, AccessLevel>;
};

export type MyAccess = {
  employeeId: number;
  role: string;
  access: Record<string, AccessLevel>;
  isOwner: boolean;
  isDeveloper: boolean;
  /**
   * Platform developer (stored Developer flag, developer email, or the dev-user
   * session). Not a shop role: a shop owner, admin, or developer-role employee stays false.
   */
  platformDeveloper?: boolean;
  grants: RoleGrants;
  /** Only the shop owner(s) (shop_owner, else fallback) may open CROKPIT; everyone else sees it locked. */
  canEnterCrokpit: boolean;
  /** Install owner, or an Owner/Admin of that owner's shop. Diagnostics and Deploys. */
  installOps: boolean;
  /** People flag. Owner and Admin approve without it. */
  isManager?: boolean;
  /** Company status overrides from CROKPIT > Company Modules (empty before migration 0047). */
  moduleStatus?: ModuleStatusOverrides;
  /** Modules this company turned off. The menu hides them. Me, CROKPIT, and Sandbox stay. */
  disabledModules?: string[];
  /** True when the caller is on a read-only per-company showcase session. */
  isShowcase?: boolean;
};

export const ACCESS_LEVEL_HELP: Record<AccessLevel, string> = {
  none: "Tab is hidden.",
  view: "See it. Cannot change it.",
  edit: "Work the tab.",
  admin: "Work it and run its admin tools.",
};

/** Tabs a role can grant: open modules, plus Engineering even while it is planned. */
export function accessCategories(moduleStatus?: ModuleStatusOverrides | null) {
  return withStatus(APP_MODULES, moduleStatus)
    .filter((m) => roleModuleGrantable(m))
    .map((m) => ({ id: m.id, label: m.label }));
}

export const ACCESS_CATEGORIES = accessCategories();

const fullAdmin = Object.fromEntries(APP_MODULES.map((m) => [m.id, "admin"])) as Record<
  string,
  AccessLevel
>;

const ROLE_DEFAULTS: Record<SystemRole, Record<string, AccessLevel>> = {
  owner: { ...fullAdmin },
  developer: { ...fullAdmin },
  admin: {
    estimate: "edit",
    job: "edit",
    time: "edit",
    labor: "edit",
    recruit: "edit",
    account: "edit",
    report: "edit",
    expense: "edit",
    material: "edit",
    manufacture: "edit",
    storage: "edit",
    chat: "edit",
    mail: "edit",
    surveys: "edit",
    banners: "edit",
    engineering: "admin",
    crok: "none",
  },
  it_admin: {
    estimate: "view",
    job: "view",
    time: "view",
    labor: "view",
    recruit: "none",
    account: "none",
    report: "view",
    expense: "none",
    material: "view",
    manufacture: "none",
    storage: "view",
    chat: "view",
    mail: "none",
    surveys: "edit",
    banners: "edit",
    engineering: "view",
    crok: "none",
  },
  it: {
    estimate: "view",
    job: "none",
    time: "none",
    labor: "view",
    recruit: "none",
    account: "none",
    report: "view",
    expense: "none",
    material: "none",
    manufacture: "none",
    storage: "none",
    chat: "view",
    mail: "none",
    surveys: "edit",
    banners: "edit",
    crok: "none",
  },
  chief_estimator: {
    estimate: "admin",
    job: "edit",
    time: "edit",
    labor: "view",
    recruit: "none",
    account: "none",
    report: "view",
    expense: "none",
    material: "admin",
    manufacture: "edit",
    storage: "view",
    chat: "edit",
    mail: "none",
    surveys: "edit",
    banners: "edit",
    crok: "none",
  },
  estimator: {
    estimate: "edit",
    job: "view",
    time: "edit",
    labor: "view",
    recruit: "none",
    account: "none",
    report: "view",
    expense: "none",
    material: "view",
    manufacture: "edit",
    storage: "view",
    chat: "edit",
    mail: "none",
    surveys: "edit",
    banners: "edit",
    crok: "none",
  },
  viewer: {
    estimate: "view",
    job: "view",
    time: "edit",
    labor: "view",
    recruit: "none",
    account: "none",
    report: "view",
    expense: "none",
    material: "none",
    manufacture: "none",
    storage: "none",
    chat: "edit",
    mail: "none",
    surveys: "edit",
    banners: "edit",
    crok: "none",
  },
};

/**
 * Built-in starting access for a role named Project Manager (a custom role, not a system role):
 * PMs create and edit estimates (estimators usually do the large ones) and run their jobs.
 * Used when a Project Manager role is made without explicit defaults; migration 0078 raised the
 * existing ones to Estimate edit.
 */
export const PROJECT_MANAGER_DEFAULTS: Record<string, AccessLevel> = {
  ...ROLE_DEFAULTS.viewer,
  estimate: "edit",
  job: "admin",
  time: "edit",
  labor: "edit",
  expense: "edit",
  storage: "edit",
  crok: "none",
};

export function isProjectManagerRole(slugOrLabel: string): boolean {
  return /^project[\s_-]?manager/.test(String(slugOrLabel ?? "").trim().toLowerCase());
}

const SYSTEM_LABELS: Record<SystemRole, string> = {
  owner: "Owner",
  developer: "Developer",
  admin: "Admin",
  it_admin: "IT Admin",
  it: "IT",
  chief_estimator: "Chief Estimator",
  estimator: "Estimator",
  viewer: "Viewer",
};

let ready = false;

async function ensureAccess() {
  if (ready) return;
  const sql = await getSql();
  await requireTables(sql.query, ["employees", "employee_access", "shop_roles", "role_grants"], "Shop access");
  ready = true;
}

export {
  assertDigestDebug,
  assertModalixReads,
  canSeeBidScanText,
  canSeeDigestDebug,
} from "./bid-scan-core";

function isAccess(v: string): v is AccessLevel {
  return (ACCESS_LEVELS as readonly string[]).includes(v);
}

function isSystemRole(v: string): v is SystemRole {
  return (SYSTEM_ROLES as readonly string[]).includes(v);
}

function parseDefaults(raw: unknown): Record<string, AccessLevel> {
  return parseRoleDefaults(raw);
}

function systemRoleCatalog(): SystemRoleSeed[] {
  return SYSTEM_ROLES.map((slug) => ({
    slug,
    label: SYSTEM_LABELS[slug],
    defaults: ROLE_DEFAULTS[slug],
  }));
}

function slugify(label: string): string {
  const s = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return s || "role";
}

async function writeAccess(employeeId: number, access: Record<string, AccessLevel>) {
  const sql = await getSql();
  await sql.query("delete from employee_access where employee_id = $1", [employeeId]);
  for (const mod of APP_MODULES) {
    const level = access[mod.id] ?? "none";
    await sql.query(
      `insert into employee_access (employee_id, module_id, access) values ($1, $2, $3)`,
      [employeeId, mod.id, level],
    );
  }
}

async function seedSystemRoles(shopId: string) {
  await seedSystemRolesOn(await getSql(), shopId, systemRoleCatalog());
}

async function loadGrants(shopId: string, role: string): Promise<RoleGrants> {
  const sql = await getSql();
  const rows = await sql.query<{ screen_no: number; object_id: string; mode: string }>(
    "select screen_no, object_id, mode from role_grants where shop_id = $1 and role_slug = $2",
    [shopId, role],
  );
  const grants = emptyGrants();
  for (const r of rows) {
    const no = Number(r.screen_no);
    if (r.object_id === SCREEN_STAR) {
      grants.screens[no] = r.mode !== "off";
    } else {
      grants.objects[objectKey(no, r.object_id)] = r.mode === "mask" ? "mask" : "show";
    }
  }
  return grants;
}

async function roleDefaults(shopId: string, slug: string): Promise<Record<string, AccessLevel>> {
  const sql = await getSql();
  const rows = await sql.query<{ defaults: string }>(
    "select defaults from shop_roles where shop_id = $1 and slug = $2 limit 1",
    [shopId, slug],
  );
  if (rows[0]) return parseDefaults(rows[0].defaults);
  if (isSystemRole(slug)) return { ...ROLE_DEFAULTS[slug] };
  return { ...ROLE_DEFAULTS.viewer };
}

async function loadRoles(shopId: string): Promise<ShopRole[]> {
  return loadRolesOn(await getSql(), shopId, systemRoleCatalog());
}

async function seedShop(shopId: string, name: string, email: string) {
  const sql = await getSql();
  // Callers pass the user id as the shop id. If this person already has a seat
  // on another shop (the sample shop, after adopt), do not invent a second
  // empty shop under their user id.
  const seatedElsewhere = await sql.query<{ shop_id: string }>(
    `select shop_id from employees where active = true and user_id = $1 and shop_id <> $1 limit 1`,
    [shopId],
  );
  if (seatedElsewhere[0]) return;
  await seedSystemRoles(shopId);
  const existing = await sql.query<{ n: number }>(
    "select count(*)::int as n from employees where shop_id = $1",
    [shopId],
  );
  if (Number(existing[0]?.n ?? 0) > 0) {
    const self = await sql.query<{ id: number }>(
      "select id from employees where shop_id = $1 and user_id = $2 limit 1",
      [shopId, shopId],
    );
    if (!self[0]) {
      await sql.query(
        `update employees set user_id = $1 where shop_id = $1 and role = 'owner' and user_id is null`,
        [shopId],
      );
    }
    await absorbApproved(shopId);
    return;
  }

  const owner = await sql.query<{ id: number }>(
    `insert into employees (shop_id, user_id, name, email, role, active)
     values ($1, $1, $2, $3, 'owner', true) returning id`,
    [shopId, name || "Owner", email],
  );
  const ownerId = owner[0]?.id;
  if (ownerId) {
    await writeAccess(ownerId, ROLE_DEFAULTS.owner);
    await stampHomeOffice(ownerId, shopId, shopId);
  }

  const samples: { name: string; email: string; role: SystemRole }[] = [
    { name: "Pat Estimator", email: "pat@shop.local", role: "estimator" },
    { name: "Riley Viewer", email: "riley@shop.local", role: "viewer" },
  ];
  for (const s of samples) {
    const row = await sql.query<{ id: number }>(
      `insert into employees (shop_id, name, email, role, active)
       values ($1, $2, $3, $4, true) returning id`,
      [shopId, s.name, s.email, s.role],
    );
    if (row[0]) {
      await writeAccess(row[0].id, ROLE_DEFAULTS[s.role]);
      await stampHomeOffice(row[0].id, shopId, shopId);
    }
  }
  await absorbApproved(shopId);
}

async function absorbApproved(shopId: string) {
  const sql = await getSql();
  await refreshOwners();
  const ownerMail = ownerEmails()[0];
  if (ownerMail) await sql.query(
    `update employees set email = $2
     where shop_id = $1 and role = 'owner' and (email is null or trim(email) = '')`,
    [shopId, ownerMail],
  );
  let missing: { email: string; name: string }[] = [];
  try {
    missing = await sql.query<{ email: string; name: string }>(
      `select a.email, a.name from approved_emails a
       where coalesce(a.email, '') <> ''
         and not exists (
           select 1 from employees e where lower(trim(e.email)) = a.email
         )`,
    );
  } catch {
    missing = [];
  }
  for (const m of missing) {
    const mail = normalizeEmail(m.email);
    if (!mail.includes("@")) continue;
    if (isOwnerEmail(mail) || isDeveloperEmail(mail)) continue;
    const label = (m.name || "").trim() || mail.split("@")[0];
    const row = await sql.query<{ id: number }>(
      `insert into employees (shop_id, name, email, role, active)
       values ($1, $2, $3, 'estimator', true) returning id`,
      [shopId, label, mail],
    );
    if (row[0]) {
      await writeAccess(row[0].id, await roleDefaults(shopId, "estimator"));
      await stampHomeOffice(row[0].id, shopId, shopId);
    }
  }
}

async function stampHomeOffice(employeeId: number, shopId: string, userId: string) {
  try {
    const { assignDefaultHomeOffice } = await import("./office-locations-core.ts");
    const sql = await getSql();
    const q = ((text: string, params?: unknown[]) => sql.query(text, params)) as import("./accounting-core.ts").Query;
    await assignDefaultHomeOffice(q, employeeId, shopId, userId);
  } catch (err) {
    console.warn("[access] home office skipped", err instanceof Error ? err.message : err);
  }
}

function managerBit(value: unknown): boolean {
  return value === true || value === "t" || value === "true";
}

async function managerColumnReady(): Promise<boolean> {
  const sql = await getSql();
  return cachedColumnExists(sql.query, "employees", "is_manager");
}

async function readIsManager(shopId: string, userId: string): Promise<boolean> {
  const sql = await getSql();
  if (!(await managerColumnReady())) return false;
  const rows = await sql<{ is_manager: boolean }>`
    select is_manager from employees where shop_id = ${shopId} and user_id = ${userId} limit 1
  `;
  return managerBit(rows[0]?.is_manager);
}

async function managerFlags(shopId: string): Promise<Map<number, boolean>> {
  const sql = await getSql();
  if (!(await managerColumnReady())) return new Map();
  const rows = await sql<{ id: number; is_manager: boolean }>`
    select id, is_manager from employees where shop_id = ${shopId}
  `;
  return new Map(rows.map((r) => [Number(r.id), managerBit(r.is_manager)]));
}

async function loadEmployees(shopId: string): Promise<Employee[]> {
  const sql = await getSql();
  const rows = await sql<{
    id: number;
    user_id: string | null;
    name: string;
    email: string;
    role: string;
    active: boolean;
  }>`
    select id, user_id, name, email, role, active
    from employees
    where shop_id = ${shopId}
    order by case role
      when 'owner' then 0
      when 'developer' then 1
      when 'admin' then 2
      else 3 end, name
  `;
  const accessRows = await sql<{ employee_id: number; module_id: string; access: string }>`
    select a.employee_id, a.module_id, a.access
    from employee_access a
    join employees e on e.id = a.employee_id
    where e.shop_id = ${shopId}
  `;
  const byEmp = new Map<number, Record<string, AccessLevel>>();
  for (const r of accessRows) {
    const cur = byEmp.get(r.employee_id) ?? {};
    const id = normalizeModuleId(r.module_id);
    // A real "crok" row beats a leftover "boss" row.
    if (!(r.module_id === LEGACY_CROK_MODULE_ID && id in cur)) cur[id] = isAccess(r.access) ? r.access : "none";
    byEmp.set(r.employee_id, cur);
  }
  const flags = await managerFlags(shopId);
  return rows.map((r) => ({
    id: r.id,
    userId: r.user_id,
    name: r.name,
    email: r.email,
    role: r.role || "estimator",
    active: r.active !== false,
    access: byEmp.get(r.id) ?? { ...ROLE_DEFAULTS.viewer },
    isManager: flags.get(r.id) === true,
  }));
}

async function callerEmail(userId: string): Promise<string> {
  await refreshOwners();
  const sql = await getSql();
  const who = await sql.query<{ email: string }>(
    `select coalesce("email",'') as email from "user" where id = $1`,
    [userId],
  );
  return who[0]?.email ?? "";
}

function asBool(v: unknown): boolean {
  return v === true || v === "t" || v === "true" || v === 1;
}

async function readShopSeats(userId: string, email: string): Promise<ShopSeat[]> {
  const sql = await getSql();
  const rows = await sql.query<{ employee_id: number; shop_id: string; role: string; has_data: boolean }>(
    SHOP_SEAT_SQL,
    [email.trim().toLowerCase(), userId],
  );
  return rows.map((r) => ({
    shopId: r.shop_id,
    employeeId: Number(r.employee_id),
    role: r.role,
    hasData: asBool(r.has_data),
  }));
}

export type ShopSwitchFacts = {
  softwareOwner: boolean;
  seats: { shopId: string; role: string }[];
  chosenShopId: string | null;
};

/** Seats and the seat shop. The software owner flag is the configured owner account. */
export async function shopSwitchFacts(userId: string): Promise<ShopSwitchFacts> {
  await ensureAccess();
  const { showcaseSessionForUser } = await import("@/lib/showcase.server");
  const showcase = await showcaseSessionForUser(userId);
  if (showcase.kind === "invalid") {
    const { UnauthorizedError } = await import("@/lib/auth/verify.server");
    throw new UnauthorizedError();
  }
  if (showcase.kind === "active") {
    return {
      softwareOwner: false,
      seats: [{ shopId: showcase.shopId, role: "showcase" }],
      chosenShopId: showcase.shopId,
    };
  }
  const email = await callerEmail(userId);
  const seats = await readShopSeats(userId, email);
  const chosen = chooseShopSeat(seats);
  return {
    softwareOwner: isOwnerEmail(email),
    seats: seats.map((seat) => ({ shopId: seat.shopId, role: seat.role })),
    chosenShopId: chosen?.shopId ?? null,
  };
}

async function preferredShopId(userId: string): Promise<string> {
  const sql = await getSql();
  if (!(await cachedColumnExists(sql.query, "user_prefs", "active_shop_id"))) return "";
  return readPreferredShopId((text, params) => sql.query(text, params ?? []), userId);
}

/**
 * The one shop this person works in. See `chooseShopSeat` for the rule.
 * A blank active shop is the first real seat. The software owner
 * (the configured owner account) with a blank active shop lands on company
 * shop 10000 when that company exists. A stored active shop replaces that
 * only when it is set, it is not a sample shop, and this person is an owner,
 * an admin, or the software owner. Otherwise this is the seat path.
 */
export async function shopIdFor(userId: string): Promise<string> {
  const { showcaseSessionForUser } = await import("@/lib/showcase.server");
  const showcase = await showcaseSessionForUser(userId);
  if (showcase.kind === "invalid") {
    const { UnauthorizedError } = await import("@/lib/auth/verify.server");
    throw new UnauthorizedError();
  }
  if (showcase.kind === "active") return showcase.shopId;
  const facts = await shopSwitchFacts(userId);
  const preferred = await preferredShopId(userId);
  const sql = await getSql();
  const companies = visibleCompanyShopIds(
    await companyShopIds((text, params) => sql.query(text, params ?? [])),
    facts.softwareOwner,
  );
  const input = {
    softwareOwner: facts.softwareOwner,
    seats: facts.seats,
    chosenShopId: facts.chosenShopId,
    userId,
    companyShopIds: companies,
  };
  const fallback = resolvedShopId({ ...input, preferred: "" });
  if (!preferred || !maySwitchShop({ softwareOwner: facts.softwareOwner, seats: facts.seats })) return fallback;
  return resolvedShopId({ ...input, preferred });
}

function flagsFor(email: string, userId: string, role: string, developerFlag = false) {
  const bits = developerBitsFor({
    userId,
    role,
    developerFlag,
    developerEmail: isDeveloperEmail(email),
  });
  return { isOwner: isOwnerEmail(email) || role === "owner", ...bits };
}

async function flagRows(): Promise<Q> {
  const sql = await getSql();
  const q: Q = (text, params) => sql.query(text, params ?? []);
  return q;
}

async function notedFlags(userId: string, email: string, role: string, developerFlag: boolean) {
  const bits = flagsFor(email, userId, role, developerFlag);
  if (bits.legacyDeveloper) await recordLegacyDeveloperGrant(await flagRows(), userId, email);
  return bits;
}

export function canApprovePrices(opts: { role: string; isOwner: boolean; isDeveloper: boolean; isManager?: boolean }) {
  if (opts.isOwner || opts.isDeveloper) return true;
  return opts.role === "chief_estimator" && opts.isManager === true;
}

export async function assertCanApprove(userId: string) {
  const me = await shopAccessFor(userId);
  if (!canApprovePrices(me)) throw new Error("Only an owner, or a chief estimator who is a manager, can approve a price list.");
}

export async function assertCanLock(userId: string) {
  await ensureAccess();
  await seedShop(userId, "Owner", "");
  const email = await callerEmail(userId);
  const flag = await developerFlagOn(await flagRows(), userId);
  const early = await notedFlags(userId, email, "viewer", flag);
  if (early.platformDeveloper || isOwnerEmail(email)) return;
  const people = await loadEmployees(await shopIdFor(userId));
  const me =
    people.find((e) => e.userId === userId) ??
    people.find((e) => e.role === "owner") ??
    people[0];
  const seated = await notedFlags(userId, email, me?.role ?? "", flag);
  if (seated.isDeveloper || (me && canLockAssemblies(me.role, me.access))) return;
  throw new Error("Only an owner, a chief estimator, an estimator, or an estimate admin can lock or unlock assemblies.");
}

async function assertCrok(userId: string) {
  const email = await callerEmail(userId);
  const people = await loadEmployees(await shopIdFor(userId));
  const me = people.find((e) => e.userId === userId) ?? people.find((e) => e.role === "owner");
  const flag = await developerFlagOn(await flagRows(), userId);
  const { isOwner, isDeveloper } = await notedFlags(userId, email, me?.role ?? "", flag);
  if (!isOwner && !isDeveloper) throw new Error("Only an owner or developer can change shop access.");
}

async function installOpsFlag(userId: string, email: string): Promise<boolean> {
  const { installOpsFor } = await import("@/lib/install-ops.server");
  return installOpsFor(userId, email);
}

export async function shopAccessFor(userId: string): Promise<MyAccess> {
  const { showcaseSessionForUser } = await import("@/lib/showcase.server");
  const showcase = await showcaseSessionForUser(userId);
  if (showcase.kind === "invalid") {
    const { UnauthorizedError } = await import("@/lib/auth/verify.server");
    throw new UnauthorizedError();
  }
  if (showcase.kind === "active") {
    const viewAll: Record<string, AccessLevel> = {};
    for (const key of Object.keys(fullAdmin)) viewAll[key] = "view";
    return {
      canEnterCrokpit: true,
      employeeId: 0,
      role: "showcase",
      access: viewAll,
      isOwner: false,
      isDeveloper: false,
      platformDeveloper: false,
      grants: emptyGrants(),
      installOps: true,
      isManager: false,
      isShowcase: true,
    };
  }
  const email = await callerEmail(userId);
  const flag = await developerFlagOn(await flagRows(), userId);
  if (flag || isDeveloperEmail(email) || userId === "dev-user") {
    await notedFlags(userId, email, "viewer", flag);
    return {
      canEnterCrokpit: canEnterCrokpit(email),
      employeeId: 0,
      role: "developer",
      access: { ...ROLE_DEFAULTS.developer },
      isOwner: isOwnerEmail(email),
      isDeveloper: true,
      platformDeveloper: true,
      grants: emptyGrants(),
      installOps: await installOpsFlag(userId, email),
      isManager: await readIsManager(await shopIdFor(userId), userId),
    };
  }
  if (isOwnerEmail(email)) {
    return {
      canEnterCrokpit: canEnterCrokpit(email),
      employeeId: 0,
      role: "owner",
      access: { ...ROLE_DEFAULTS.owner },
      isOwner: true,
      isDeveloper: false,
      platformDeveloper: false,
      grants: emptyGrants(),
      installOps: true,
      isManager: await readIsManager(await shopIdFor(userId), userId),
    };
  }
  await ensureAccess();
  const chosen = chooseShopSeat(await readShopSeats(userId, email));
  if (chosen) {
    const people = await loadEmployees(chosen.shopId);
    const me = people.find((e) => e.id === chosen.employeeId) ?? people.find((e) => e.userId === userId);
    const role = me?.role ?? chosen.role;
    const { isOwner, isDeveloper } = await notedFlags(userId, email, role, flag);
    return {
      canEnterCrokpit: canEnterCrokpit(email),
      employeeId: me?.id ?? chosen.employeeId,
      role,
      access: me?.access ?? ROLE_DEFAULTS.viewer,
      isOwner,
      isDeveloper,
      platformDeveloper: false,
      grants: isOwner || isDeveloper ? emptyGrants() : await loadGrants(chosen.shopId, role),
      installOps: await installOpsFlag(userId, email),
      isManager: me?.isManager === true,
    };
  }
  const people = await loadEmployees(userId);
  const me =
    people.find((e) => e.userId === userId) ??
    people.find((e) => e.role === "owner") ??
    people[0];
  const role = me?.role ?? "viewer";
  const { isOwner, isDeveloper } = await notedFlags(userId, email, role, flag);
  return {
      canEnterCrokpit: canEnterCrokpit(email),
    employeeId: me?.id ?? 0,
    role,
    access: me?.access ?? ROLE_DEFAULTS.viewer,
    isOwner,
    isDeveloper,
    platformDeveloper: false,
    grants: isOwner || isDeveloper ? emptyGrants() : await loadGrants(userId, role),
    installOps: await installOpsFlag(userId, email),
    isManager: me?.isManager === true,
  };
}

export async function assertStorageAdmin(userId: string) {
  await ensureAccess();
  const me = await shopAccessFor(userId);
  if (me.isOwner || me.isDeveloper) return;
  if ((me.access.storage ?? "none") === "admin") return;
  throw new Error("Only an admin can change pockets.");
}


export const listProjectManagers = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<{ id: number; name: string; active: boolean }[]> => {
    await ensureAccess();
    const sql = await getSql();
    const rows = await sql.query<{ id: number; name: string; active: boolean }>(
      `select e.id, e.name, e.active
       from employees e
       left join shop_roles r on r.shop_id = e.shop_id and r.slug = e.role
       where e.shop_id = $1
         and (
           lower(coalesce(r.label, e.role)) like '%project manager%'
           or lower(e.role) like '%project_manager%'
           or lower(e.role) like '%project-manager%'
         )
       order by e.active desc, e.name`,
      [await shopIdFor(context.userId)],
    );
    return rows.map((row) => ({ id: Number(row.id), name: row.name, active: Boolean(row.active) }));
  });

export const listEmployees = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Employee[]> => {
    await ensureAccess();
    await seedShop(context.userId, "Owner", "");
    const rows = await loadEmployees(await shopIdFor(context.userId));
    const { isShowcaseRead } = await import("@/lib/showcase.server");
    if (await isShowcaseRead(context.userId)) {
      const { maskEmployeeForShowcase } = await import("@/lib/showcase-core");
      return rows.map((row) => maskEmployeeForShowcase(row));
    }
    return rows;
  });

export const listRoles = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<ShopRole[]> => {
    await ensureAccess();
    await seedShop(context.userId, "Owner", "");
    return loadRoles(await shopIdFor(context.userId));
  });

export const myAccess = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<MyAccess> => {
    await ensureAccess();
    await seedShop(context.userId, "Owner", "");
    const me = await shopAccessFor(context.userId);
    const { readModuleOverrides } = await import("@/lib/module-status");
    const { disabledModuleIds } = await import("@/lib/module-api-core");
    const { withShopScope } = await import("@/lib/shop-scope");
    const sql = await getSql();
    const shopId = await shopIdFor(context.userId);
    let disabledModules: string[] = [];
    try {
      disabledModules = await withShopScope(shopId, context.userId, (tx) =>
        disabledModuleIds((text, params) => tx.query(text, params ?? []), shopId),
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!/shop_module_entitlement|does not exist/i.test(message)) throw err;
    }
    return { ...me, moduleStatus: await readModuleOverrides(sql), disabledModules };
  });

export const upsertEmployee = createServerFn({ method: "POST" })
  .middleware([crokpitMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        id: z.number().optional(),
        name: z.string().min(1),
        email: z.string().email(),
        role: z.string().min(1),
        active: z.boolean().optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    await ensureAccess();
    await assertCrok(context.userId);
    const sql = await getSql();
    const mail = normalizeEmail(data.email);
    if (data.id) {
      const shopId = await shopIdFor(context.userId);
      const id = data.id;
      await refreshOwners();
      // Saving active=false here is a deactivation too: same guard and revocation, one transaction.
      await inShopTransaction(async (q) => {
        await updateEmployeeInShop(q, {
          id,
          name: data.name,
          email: mail,
          role: data.role,
          active: data.active ?? true,
          shopId,
        });
        if (data.active === false) {
          await setEmployeeActiveInShop(q, {
            id,
            shopId,
            active: false,
            protectedEmail: (email) => isOwnerEmail(email) || isDeveloperEmail(email),
          });
        }
      });
      await noteChange(context.userId, "people", `{who} updated ${data.name.trim()} (${data.role}).`);
      return loadEmployees(shopId);
    }
    const inserted = await sql<{ id: number }>`
      insert into employees (shop_id, name, email, role, active)
      values (
        ${await shopIdFor(context.userId)}, ${data.name.trim()}, ${mail},
        ${data.role}, ${data.active ?? true}
      )
      returning id
    `;
    if (inserted[0]) {
      const shopId = await shopIdFor(context.userId);
      await writeAccess(inserted[0].id, await roleDefaults(shopId, data.role));
      await stampHomeOffice(inserted[0].id, shopId, context.userId);
    }
    await noteChange(context.userId, "people", `{who} added ${data.name.trim()} as ${data.role}.`);
    return loadEmployees(await shopIdFor(context.userId));
  });

export const setEmployeeActive = createServerFn({ method: "POST" })
  .middleware([crokpitMiddleware])
  .validator((input: unknown) => z.object({ id: z.number(), active: z.boolean() }).parse(input))
  .handler(async ({ context, data }) => {
    await ensureAccess();
    await assertCrok(context.userId);
    const shopId = await shopIdFor(context.userId);
    await refreshOwners();
    // One transaction: the flag and every revoked sign-in token, or neither.
    const change = await inShopTransaction((q) =>
      setEmployeeActiveInShop(q, {
        id: data.id,
        shopId,
        active: data.active,
        protectedEmail: (email) => isOwnerEmail(email) || isDeveloperEmail(email),
      }),
    );
    const row = [{ email: change.email }];
    await noteChange(
      context.userId,
      "people",
      `{who} marked ${row[0].email || "an employee"} ${data.active ? "active" : "inactive"}.`,
    );
    if (!data.active) {
      await noteChange(
        context.userId,
        "security",
        change.everywhere
          ? `{who}: sign-in, sessions and tokens revoked for ${row[0].email || "an employee"} (no active shop left).`
          : `{who}: invites, seats and keys in this shop revoked for ${row[0].email || "an employee"}; still active in another shop.`,
      );
    }
    if (!data.active) {
      // Removed: their My Files go to the owner (audited on the signer and here).
      try {
        const moved = await moveCubbyToOwner(await shopIdFor(context.userId), context.userId, data.id);
        await noteChange(context.userId, "people", `{who}: ${moved.message}`);
      } catch (err) {
        await noteChange(
          context.userId,
          "people",
          `{who}: My Files for ${row[0].email || "an employee"} were NOT moved (${err instanceof Error ? err.message : "error"}). Use "Move My Files to owner".`,
        );
      }
    }
    return loadEmployees(await shopIdFor(context.userId));
  });

/**
 * A removed (inactive) employee's My Files cubby -> the shop owner's, under
 * "Transferred/<name>". Needs an owner/developer caller; the signer only takes
 * the server-minted admin ticket. No browsing: files move, nothing is listed.
 */
async function moveCubbyToOwner(shopId: string, actorId: string, employeeId: number) {
  const sql = await getSql();
  const emp = await sql.query<{ name: string; email: string; role: string; active: boolean; user_id: string | null }>(
    `select name, email, role, active, user_id from employees where id = $1 and shop_id = $2`,
    [employeeId, shopId],
  );
  const e = emp[0];
  if (!e) throw new Error("Employee not in this shop");
  if (e.active) throw new Error("Mark them inactive first.");
  if (e.role === "owner" || isOwnerEmail(e.email)) throw new Error("The owner's files stay with the owner.");
  const who = e.name || "an employee";
  let fromUid = e.user_id ?? "";
  if (!fromUid && e.email) {
    const u = await sql.query<{ id: string }>(`select id from "user" where lower(email) = $1 limit 1`, [normalizeEmail(e.email)]);
    fromUid = u[0]?.id ?? "";
  }
  if (!fromUid) return { status: "no-account" as const, files: 0, message: `${who} never signed in, so there were no My Files to move.` };
  const owner = await sql.query<{ user_id: string | null }>(
    `select user_id from employees where shop_id = $1 and role = 'owner' and user_id is not null order by id limit 1`,
    [shopId],
  );
  const toUid = owner[0]?.user_id || shopId;
  if (fromUid === toUid) throw new Error("The owner's files stay with the owner.");
  const { transferCubby } = await import("./cubby-admin.server");
  const r = await transferCubby(actorId, fromUid, toUid, e.name || "Former employee");
  const message =
    r.files || r.trash
      ? `moved ${who}'s My Files to the owner (${r.files} file(s), ${r.trash} in trash) under ${r.folder ?? "Transferred"}.`
      : `${who} had no My Files to move.`;
  return { status: "moved" as const, files: r.files, message };
}

export const moveEmployeeFiles = createServerFn({ method: "POST" })
  .middleware([crokpitMiddleware])
  .validator((input: unknown) => z.object({ id: z.number() }).parse(input))
  .handler(async ({ context, data }) => {
    await ensureAccess();
    await assertCrok(context.userId);
    const r = await moveCubbyToOwner(await shopIdFor(context.userId), context.userId, data.id);
    await noteChange(context.userId, "people", `{who}: ${r.message}`);
    return { status: r.status, files: r.files, message: r.message };
  });

export const setEmployeeAccess = createServerFn({ method: "POST" })
  .middleware([crokpitMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        employeeId: z.number(),
        moduleId: z.string(),
        access: z.enum(ACCESS_LEVELS),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    await ensureAccess();
    await assertCrok(context.userId);
    const sql = await getSql();
    const owns = await sql<{ n: number }>`
      select count(*)::int as n from employees
      where id = ${data.employeeId} and shop_id = ${await shopIdFor(context.userId)}
    `;
    if (!Number(owns[0]?.n)) throw new Error("Employee not in this shop");
    await sql.query(
      `insert into employee_access (employee_id, module_id, access)
       values ($1, $2, $3)
       on conflict (employee_id, module_id) do update set access = excluded.access`,
      [data.employeeId, normalizeModuleId(data.moduleId), data.access],
    );
    return loadEmployees(await shopIdFor(context.userId));
  });

export const applyRoleDefaults = createServerFn({ method: "POST" })
  .middleware([crokpitMiddleware])
  .validator((input: unknown) =>
    z.object({ employeeId: z.number(), role: z.string().min(1) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    await ensureAccess();
    await assertCrok(context.userId);
    const sql = await getSql();
    await sql`
      update employees set role = ${data.role}
      where id = ${data.employeeId} and shop_id = ${await shopIdFor(context.userId)}
    `;
    await writeAccess(data.employeeId, await roleDefaults(await shopIdFor(context.userId), data.role));
    await noteChange(context.userId, "people", `{who} set a membership to ${data.role}.`);
    return loadEmployees(await shopIdFor(context.userId));
  });

export const upsertRole = createServerFn({ method: "POST" })
  .middleware([crokpitMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        slug: z.string().optional(),
        label: z.string().min(1),
        defaults: z.record(z.string(), z.enum(ACCESS_LEVELS)).optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    await ensureAccess();
    await assertCrok(context.userId);
    const shopId = await shopIdFor(context.userId);
    await seedSystemRoles(shopId);
    const sql = await getSql();
    const slug = (data.slug?.trim() || slugify(data.label)).toLowerCase();
    if (isSystemRole(slug) && !data.slug) {
      throw new Error("That name is a system role. Pick another.");
    }
    const existing = await sql.query<{ is_system: boolean; defaults: string }>(
      "select is_system, defaults from shop_roles where shop_id = $1 and slug = $2 limit 1",
      [shopId, slug],
    );
    const row = existing[0];
    if (row?.is_system) {
      throw new Error("System roles cannot be renamed. Change the defaults on a copy.");
    }
    const cadManager = isCadManagerRole(slug) || isCadManagerRole(data.label);
    const manufacturingManager = isManufacturingManagerRole(slug) || isManufacturingManagerRole(data.label);
    const base: Record<string, AccessLevel> = data.defaults
      ? parseDefaults(data.defaults)
      : row
        ? parseDefaults(row.defaults)
        : isProjectManagerRole(slug) || isProjectManagerRole(data.label)
          ? { ...PROJECT_MANAGER_DEFAULTS }
          : cadManager || manufacturingManager
            ? {}
            : { ...ROLE_DEFAULTS.viewer, crok: "none" as const };
    let defaults: Record<string, AccessLevel> = cadManager
      ? withCadManagerEngineering(base, data.defaults?.engineering ?? engineeringLevel(row?.defaults))
      : base;
    if (manufacturingManager) {
      const raw = data.defaults ?? row?.defaults ?? {};
      const next = withManufacturingManagerDefaults(raw).defaults;
      defaults = { ...defaults };
      for (const area of MANUFACTURING_AREAS) {
        const level = next[area];
        if (level === "none" || level === "view" || level === "edit" || level === "admin") {
          defaults[area] = level as ManufacturingAccess;
        }
      }
    }
    if (cadManager && !row) {
      const taken = await sql.query<{ slug: string; label: string }>(
        `select slug, label from shop_roles where shop_id = $1`,
        [shopId],
      );
      if (taken.some((item) => isCadManagerRole(item.slug) || isCadManagerRole(item.label))) {
        throw new Error("CAD Manager already exists. Change the defaults on that role.");
      }
    }
    if (manufacturingManager && !row) {
      const taken = await sql.query<{ slug: string; label: string }>(
        `select slug, label from shop_roles where shop_id = $1`,
        [shopId],
      );
      if (taken.some((item) => isManufacturingManagerRole(item.slug) || isManufacturingManagerRole(item.label))) {
        throw new Error("Manufacturing Manager already exists. Change the defaults on that role.");
      }
    }
    if (data.slug && row) {
      await sql.query(
        `update shop_roles set label = $1, defaults = $2
         where shop_id = $3 and slug = $4 and is_system = false`,
        [data.label.trim(), JSON.stringify(defaults), shopId, slug],
      );
    } else {
      await sql.query(
        `insert into shop_roles (shop_id, slug, label, is_system, defaults)
         values ($1, $2, $3, false, $4)
         on conflict (shop_id, slug) do update set
           label = excluded.label,
           defaults = excluded.defaults`,
        [shopId, slug, data.label.trim(), JSON.stringify(defaults)],
      );
    }
    return loadRoles(await shopIdFor(context.userId));
  });

export const saveRoleDefaults = createServerFn({ method: "POST" })
  .middleware([crokpitMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        slug: z.string().min(1),
        defaults: z.record(z.string(), z.enum(ACCESS_LEVELS)),
        apply: z.boolean().optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    await ensureAccess();
    await assertCrok(context.userId);
    const shopId = await shopIdFor(context.userId);
    await seedSystemRoles(shopId);
    if (data.slug === "owner" || data.slug === "developer") {
      throw new Error("Owner and developer always see every live module.");
    }
    const current = await roleDefaults(shopId, data.slug);
    const incoming = parseDefaults(data.defaults);
    const defaults = applyRoleDefaultEdits(
      current,
      incoming,
      ACCESS_CATEGORIES.map((tab) => tab.id),
    );
    const sql = await getSql();
    const row = await sql.query<{ n: number }>(
      "select count(*)::int as n from shop_roles where shop_id = $1 and slug = $2",
      [shopId, data.slug],
    );
    if (!Number(row[0]?.n)) throw new Error("Role not found");
    await sql.query(`update shop_roles set defaults = $1 where shop_id = $2 and slug = $3`, [
      JSON.stringify(defaults),
      shopId,
      data.slug,
    ]);
    let applied = 0;
    if (data.apply) {
      const people = await sql.query<{ id: number }>(
        "select id from employees where shop_id = $1 and role = $2",
        [shopId, data.slug],
      );
      for (const p of people) {
        await writeAccess(p.id, defaults);
        applied += 1;
      }
    }
    return { roles: await loadRoles(await shopIdFor(context.userId)), employees: await loadEmployees(await shopIdFor(context.userId)), applied };
  });

export const countRolePeople = createServerFn({ method: "GET" })
  .middleware([crokpitMiddleware])
  .validator((input: unknown) => z.object({ slug: z.string().min(1) }).parse(input))
  .handler(async ({ context, data }) => {
    await ensureAccess();
    const sql = await getSql();
    const row = await sql.query<{ n: number }>(
      "select count(*)::int as n from employees where shop_id = $1 and role = $2",
      [await shopIdFor(context.userId), data.slug],
    );
    return Number(row[0]?.n ?? 0);
  });

export const deleteRole = createServerFn({ method: "POST" })
  .middleware([crokpitMiddleware])
  .validator((input: unknown) => z.object({ slug: z.string().min(1) }).parse(input))
  .handler(async ({ context, data }) => {
    await ensureAccess();
    await assertCrok(context.userId);
    if (isSystemRole(data.slug)) throw new Error("System roles stay put.");
    const shopId = await shopIdFor(context.userId);
    const sql = await getSql();
    const used = await sql.query<{ n: number }>(
      "select count(*)::int as n from employees where shop_id = $1 and role = $2",
      [shopId, data.slug],
    );
    if (Number(used[0]?.n ?? 0) > 0) {
      throw new Error("Move people off this role before deleting it.");
    }
    await sql.query("delete from shop_roles where shop_id = $1 and slug = $2 and is_system = false", [
      shopId,
      data.slug,
    ]);
    await sql.query("delete from role_grants where shop_id = $1 and role_slug = $2", [
      shopId,
      data.slug,
    ]);
    return loadRoles(await shopIdFor(context.userId));
  });

export const getRoleGrants = createServerFn({ method: "GET" })
  .middleware([crokpitMiddleware])
  .validator((input: unknown) => z.object({ role: z.string().min(1) }).parse(input))
  .handler(async ({ context, data }): Promise<RoleGrants> => {
    await ensureAccess();
    await seedShop(context.userId, "Owner", "");
    return loadGrants(await shopIdFor(context.userId), data.role);
  });

export const setRoleGrant = createServerFn({ method: "POST" })
  .middleware([crokpitMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        role: z.string().min(1),
        screenNo: z.number(),
        objectId: z.string().min(1),
        mode: z.enum(["show", "mask", "off"]),
      })
      .parse(input),
  )
  .handler(async ({ context, data }): Promise<RoleGrants> => {
    await ensureAccess();
    await assertCrok(context.userId);
    if (data.role === "owner" || data.role === "developer") {
      throw new Error("Owner and developer always see everything launched.");
    }
    const sql = await getSql();
    await sql.query(
      `insert into role_grants (shop_id, role_slug, screen_no, object_id, mode)
       values ($1, $2, $3, $4, $5)
       on conflict (shop_id, role_slug, screen_no, object_id)
       do update set mode = excluded.mode`,
      [await shopIdFor(context.userId), data.role, data.screenNo, data.objectId, data.mode],
    );
    return loadGrants(await shopIdFor(context.userId), data.role);
  });

export const DEFAULT_MY_ACCESS: MyAccess = {
  employeeId: 0,
  role: "viewer",
  access: {},
  isOwner: false,
  isDeveloper: false,
  grants: emptyGrants(),
  canEnterCrokpit: false,
  installOps: false,
};
