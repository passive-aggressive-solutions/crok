import {
  CAD_MANAGER_DEFAULTS,
  CAD_MANAGER_LABEL,
  CAD_MANAGER_SLUG,
  isCadManagerRole,
  withEngineeringAdmin,
} from "./engineering/roles.ts";
import { MANUFACTURING_AREAS, isManufacturingManagerRole, withManufacturingManagerDefaults } from "./manufacturing/roles.ts";
import { APP_MODULES, CROK_MODULE_ID, LEGACY_CROK_MODULE_ID } from "./modules.ts";
import { SCREENS, type ScreenObjectId } from "./screens.ts";

const ACCESS_LEVELS = ["none", "view", "edit", "admin"] as const;
export type RoleAccessLevel = (typeof ACCESS_LEVELS)[number];

export type RoleSql = {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
};

export type SystemRoleSeed = {
  slug: string;
  label: string;
  defaults: Record<string, RoleAccessLevel>;
};

export type SeededShopRole = {
  slug: string;
  label: string;
  isSystem: boolean;
  defaults: Record<string, RoleAccessLevel>;
};

function isAccess(v: string): v is RoleAccessLevel {
  return (ACCESS_LEVELS as readonly string[]).includes(v);
}

/**
 * Copy the levels the role form is allowed to edit.
 * A module that is not in that list keeps the stored value.
 */
export function applyRoleDefaultEdits(
  current: Record<string, RoleAccessLevel>,
  incoming: Record<string, RoleAccessLevel>,
  grantableIds: readonly string[],
): Record<string, RoleAccessLevel> {
  const defaults: Record<string, RoleAccessLevel> = { ...current };
  for (const id of grantableIds) defaults[id] = incoming[id] ?? "none";
  return defaults;
}

/** Read stored role defaults. Unknown modules and bad levels are none. */
export function parseRoleDefaults(raw: unknown): Record<string, RoleAccessLevel> {
  let obj: Record<string, unknown> = {};
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    obj = raw as Record<string, unknown>;
  } else {
    try {
      const parsed = JSON.parse(String(raw || "{}")) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        obj = parsed as Record<string, unknown>;
      }
    } catch {
      obj = {};
    }
  }
  const out: Record<string, RoleAccessLevel> = {};
  for (const mod of APP_MODULES) {
    // A row saved before the CrokPit rename may still use the previous module id.
    const v = obj[mod.id] ?? (mod.id === CROK_MODULE_ID ? obj[LEGACY_CROK_MODULE_ID] : undefined);
    out[mod.id] = typeof v === "string" && isAccess(v) ? v : "none";
  }
  return out;
}

/**
 * Insert each system role once, with the built-in defaults on that first row.
 * A later load keeps the defaults the shop saved. The label still follows the
 * built-in name. Estimator, viewer, owner, and developer keep the repairs below.
 */
export async function seedSystemRoles(
  sql: RoleSql,
  shopId: string,
  roles: readonly SystemRoleSeed[],
): Promise<void> {
  for (const role of roles) {
    await sql.query(
      `insert into shop_roles (shop_id, slug, label, is_system, defaults)
       values ($1, $2, $3, true, $4)
       on conflict (shop_id, slug) do update set
         label = excluded.label,
         is_system = true`,
      [shopId, role.slug, role.label, JSON.stringify(role.defaults)],
    );
  }
  const est = await sql.query<{ defaults: string }>(
    `select defaults from shop_roles where shop_id = $1 and slug = 'estimator' limit 1`,
    [shopId],
  );
  if (est[0]) {
    const cur = parseRoleDefaults(est[0].defaults);
    if (cur.manufacture === "none") {
      cur.manufacture = "edit";
      await sql.query(`update shop_roles set defaults = $1 where shop_id = $2 and slug = 'estimator'`, [
        JSON.stringify(cur),
        shopId,
      ]);
    }
  }
  await sql.query(
    `update employee_access a
     set access = 'edit'
     from employees e
     where a.employee_id = e.id
       and a.module_id = 'time'
       and a.access = 'none'
       and e.role in ('estimator', 'chief_estimator', 'viewer', 'admin')`,
  );
  for (const slug of ["owner", "developer"] as const) {
    const row = await sql.query<{ defaults: string }>(
      `select defaults from shop_roles where shop_id = $1 and slug = $2 limit 1`,
      [shopId, slug],
    );
    if (!row[0]) continue;
    const cur = parseRoleDefaults(row[0].defaults);
    if (cur.account !== "admin") {
      cur.account = "admin";
      await sql.query(`update shop_roles set defaults = $1 where shop_id = $2 and slug = $3`, [
        JSON.stringify(cur),
        shopId,
        slug,
      ]);
    }
  }
  await sql.query(
    `insert into employee_access (employee_id, module_id, access)
     select e.id, 'account', 'admin'
     from employees e
     where e.active = true
       and (
         e.role in ('owner', 'developer')
         or exists (
           select 1 from employee_access o
           where o.employee_id = e.id and o.access <> 'none'
         )
       )
     on conflict (employee_id, module_id) do update set access = 'admin'
     where employee_access.access = 'none'`,
  );
  // Estimator and viewer still lift Time from none to edit. A saved chief estimator
  // level stays, including none.
  for (const slug of ["estimator", "viewer"] as const) {
    const row = await sql.query<{ defaults: string }>(
      `select defaults from shop_roles where shop_id = $1 and slug = $2 limit 1`,
      [shopId, slug],
    );
    if (!row[0]) continue;
    const cur = parseRoleDefaults(row[0].defaults);
    if ((cur.time ?? "none") === "none") {
      cur.time = "edit";
      await sql.query(`update shop_roles set defaults = $1 where shop_id = $2 and slug = $3`, [
        JSON.stringify(cur),
        shopId,
        slug,
      ]);
    }
  }
  await seedViewerMasks(sql, shopId);
  await seedCadManagerRole(sql, shopId);
  await attachManufacturingManager(sql, shopId);
}

/**
 * CAD Manager is a system role when the shop has no matching slug or label.
 * A row the owner already created (any slug, label "CAD Manager", or slug
 * cad_manager / cad-manager) keeps its slug and its system bit. Engineering
 * edit is attached only when that key is missing. A saved none, view, edit,
 * or admin stays.
 */
export async function seedCadManagerRole(sql: RoleSql, shopId: string): Promise<void> {
  const rows = await sql.query<{ slug: string; label: string; defaults: string }>(
    `select slug, label, defaults from shop_roles where shop_id = $1`,
    [shopId],
  );
  const matches = rows.filter((row) => isCadManagerRole(row.slug) || isCadManagerRole(row.label));
  if (matches.length === 0) {
    await sql.query(
      `insert into shop_roles (shop_id, slug, label, is_system, defaults)
       values ($1, $2, $3, true, $4)
       on conflict (shop_id, slug) do nothing`,
      [shopId, CAD_MANAGER_SLUG, CAD_MANAGER_LABEL, JSON.stringify(CAD_MANAGER_DEFAULTS)],
    );
    const seeded = await sql.query<{ slug: string; label: string; defaults: string }>(
      `select slug, label, defaults from shop_roles where shop_id = $1 and slug = $2 limit 1`,
      [shopId, CAD_MANAGER_SLUG],
    );
    if (seeded[0]) matches.push(seeded[0]);
  }
  for (const row of matches) {
    const next = withEngineeringAdmin(row.defaults);
    if (!next.changed) continue;
    await sql.query(`update shop_roles set defaults = $1 where shop_id = $2 and slug = $3`, [
      JSON.stringify(next.defaults),
      shopId,
      row.slug,
    ]);
  }
}

/**
 * Manufacturing Manager is not inserted. A row the shop already has
 * (any slug, label "Manufacturing Manager", or slug manufacturing_manager)
 * keeps its slug. Missing levels are filled. A saved level stays.
 * People on that role get a missing access row at the same level.
 * A row they already have is left alone.
 */
export async function attachManufacturingManager(sql: RoleSql, shopId: string): Promise<void> {
  const rows = await sql.query<{ slug: string; label: string; defaults: string }>(
    `select slug, label, defaults from shop_roles where shop_id = $1`,
    [shopId],
  );
  const matches = rows.filter((row) => isManufacturingManagerRole(row.slug) || isManufacturingManagerRole(row.label));
  for (const row of matches) {
    const next = withManufacturingManagerDefaults(row.defaults);
    if (next.changed) {
      await sql.query(`update shop_roles set defaults = $1 where shop_id = $2 and slug = $3`, [
        JSON.stringify(next.defaults),
        shopId,
        row.slug,
      ]);
    }
    const levels = next.defaults;
    for (const area of MANUFACTURING_AREAS) {
      const level = levels[area];
      if (level !== "none" && level !== "view" && level !== "edit" && level !== "admin") continue;
      await sql.query(
        `insert into employee_access (employee_id, module_id, access)
         select e.id, $3, $4
         from employees e
         where e.shop_id = $1 and e.role = $2
         on conflict (employee_id, module_id) do nothing`,
        [shopId, row.slug, area, level],
      );
    }
  }
}

async function seedViewerMasks(sql: RoleSql, shopId: string) {
  const existing = await sql.query<{ n: number }>(
    "select count(*)::int as n from role_grants where shop_id = $1 and role_slug = 'viewer'",
    [shopId],
  );
  if (Number(existing[0]?.n ?? 0) > 0) return;
  const mask: ScreenObjectId[] = ["COST", "VENDOR", "LIST", "PROFIT"];
  for (const screen of SCREENS) {
    for (const obj of screen.objects) {
      if (!mask.includes(obj)) continue;
      await sql.query(
        `insert into role_grants (shop_id, role_slug, screen_no, object_id, mode)
         values ($1, 'viewer', $2, $3, 'mask')
         on conflict do nothing`,
        [shopId, screen.no, obj],
      );
    }
  }
}

export async function loadRoles(
  sql: RoleSql,
  shopId: string,
  roles: readonly SystemRoleSeed[],
): Promise<SeededShopRole[]> {
  await seedSystemRoles(sql, shopId, roles);
  const rows = await sql.query<{
    slug: string;
    label: string;
    is_system: boolean;
    defaults: string;
  }>(
    `select slug, label, is_system, defaults from shop_roles
     where shop_id = $1
     order by is_system desc, label`,
    [shopId],
  );
  return rows.map((r) => ({
    slug: r.slug,
    label: r.label,
    isSystem: Boolean(r.is_system),
    defaults: parseRoleDefaults(r.defaults),
  }));
}
