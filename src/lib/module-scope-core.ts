/**
 * Per-module company and location scope.
 * No scope row means the module sees its own company and every location.
 * A share is read-only. Writes stay in the home company.
 * jobs and estimates are data kinds on the table. They are not shared yet.
 */
import { commitMajorStep, type Q } from "./auth/mfa-methods-core.ts";

export const DATA_KINDS = ["parts", "part_lists", "jobs", "estimates"] as const;
export type DataKind = (typeof DATA_KINDS)[number];

export const SCOPE_DENIED = "Only an owner can change a module's scope.";
export const SCOPE_MODULE = "That module is not on this install.";
export const SCOPE_LOCATION = "That office is not in this company.";
export const SCOPE_SHOP = "That company is not on this install.";
export const SCOPE_SHARE = "A share needs a module and an office in the other company.";
export const SHARED_READ_ONLY = "Shared records are read-only. Changes stay in the company that owns them.";
export const LOCATION_DENIED = "That record is outside this module's locations.";

const SHARE_KINDS = ["parts", "part_lists"] as const;

export type ScopeActor = {
  userId: string;
  shopId: string;
  role?: string | null;
  softwareOwner?: boolean;
};

export type ShopRead = {
  shopId: string;
  locationIds: number[] | null;
  readOnly: boolean;
};

export type ModuleScope = {
  homeShopId: string;
  moduleId: string;
  /** Null means every location of the home company. */
  locationIds: number[] | null;
  sharedReadShopIds: string[];
  sharedPartListShopIds: string[];
  /** Home company, then companies whose parts this module may read. */
  shopIds: string[];
  reads: ShopRead[];
};

export type ScopeShare = {
  shopId: string;
  dataKind: DataKind;
  moduleId: string;
  locationId: number;
};

export type ShareTarget = {
  shopId: string;
  moduleId: string;
  locationId: number;
};

export type ScopeSnapshot = {
  locations: number[] | null;
  shares: ScopeShare[];
};

export type ScopeWrite = {
  shopId: string;
  moduleId: string;
  actorId: string;
  locationIds: number[];
  shares: ShareTarget[];
};

/** Business owner role, or the software-owner account. An admin cannot. */
export function canSetModuleScope(actor: { role?: string | null; softwareOwner?: boolean }): boolean {
  if (actor.softwareOwner) return true;
  const role = String(actor.role ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  return role === "owner";
}

export function openScope(shopId: string, moduleId: string): ModuleScope {
  const home = shopId.trim();
  return {
    homeShopId: home,
    moduleId: moduleId.trim(),
    locationIds: null,
    sharedReadShopIds: [],
    sharedPartListShopIds: [],
    shopIds: home ? [home] : [],
    reads: home ? [{ shopId: home, locationIds: null, readOnly: false }] : [],
  };
}

/** No location limit and no shared companies. Same read as before a scope existed. */
export function isOpenScope(scope: ModuleScope): boolean {
  return scope.locationIds == null && scope.sharedReadShopIds.length === 0 && scope.sharedPartListShopIds.length === 0;
}

/** Parts and part lists follow shares. Jobs and estimates stay on the home company. */
export function visibleShopIds(scope: ModuleScope, kind: DataKind): string[] {
  if (kind === "parts") return scope.shopIds;
  if (kind === "part_lists") return unique([scope.homeShopId, ...scope.sharedPartListShopIds]);
  return scope.homeShopId ? [scope.homeShopId] : [];
}

export function assertShopWritable(scope: ModuleScope, recordShopId: string): void {
  const shop = recordShopId.trim();
  if (!shop || shop === scope.homeShopId) return;
  throw new Error(SHARED_READ_ONLY);
}

export function assertPartWritable(
  scope: ModuleScope,
  part: { userId: string; shopId?: string | null; officeId?: number | null },
): void {
  const user = part.userId.trim();
  const shop = String(part.shopId ?? "").trim();
  for (const id of [user, shop]) {
    if (!id || id === scope.homeShopId) continue;
    if (scope.sharedReadShopIds.includes(id)) throw new Error(SHARED_READ_ONLY);
  }
  const home = !shop || shop === scope.homeShopId || user === scope.homeShopId;
  if (home && scope.locationIds && (part.officeId == null || !scope.locationIds.includes(part.officeId))) {
    throw new Error(LOCATION_DENIED);
  }
}

/**
 * Predicate for a parts list. Parameters start at `start` so the catalog
 * filters can keep $1 through $11. $1 stays the home shop and is unused here.
 */
/** Home location ids, and one shared-location set, for a fixed parts query. */
export function scopeListParams(
  reads: readonly ShopRead[],
  officeColumn: boolean,
): { shops: string[]; homeLocs: number[] | null; sharedLocs: number[] | null } {
  const home = reads.find((read) => !read.readOnly) ?? reads[0];
  const shared = reads.filter((read) => read.readOnly && read.shopId !== home?.shopId);
  const shops = unique(reads.map((read) => read.shopId));
  if (!officeColumn) return { shops, homeLocs: null, sharedLocs: null };
  const sharedLocs =
    shared.length === 0 || shared.some((read) => read.locationIds == null)
      ? null
      : uniqueInts(shared.flatMap((read) => read.locationIds ?? []));
  return { shops: shops.filter((id) => id !== home?.shopId), homeLocs: home?.locationIds ?? null, sharedLocs };
}

export function partsScopeClause(
  reads: readonly ShopRead[],
  start = 12,
  officeColumn = true,
): { sql: string; params: unknown[] } {
  const params: unknown[] = [];
  const parts: string[] = [];
  let n = start;
  const rows = reads.length ? reads : [];
  for (const read of rows) {
    const limit = officeColumn ? read.locationIds : null;
    if (limit == null) {
      parts.push(`user_id = $${n}`);
      params.push(read.shopId);
      n += 1;
    } else {
      parts.push(`(user_id = $${n} and office_id = any($${n + 1}::int[]))`);
      params.push(read.shopId, limit);
      n += 2;
    }
  }
  if (!parts.length) return { sql: "false", params };
  return { sql: `(${parts.join(" or ")})`, params };
}

export function snapshotKey(snap: ScopeSnapshot): string {
  const shares = [...snap.shares].sort((a, b) =>
    `${a.dataKind}\u0000${a.shopId}\u0000${a.moduleId}\u0000${a.locationId}`.localeCompare(
      `${b.dataKind}\u0000${b.shopId}\u0000${b.moduleId}\u0000${b.locationId}`,
    ),
  );
  return JSON.stringify({ locations: snap.locations, shares });
}

function unique(ids: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    const shop = id.trim();
    if (!shop || seen.has(shop)) continue;
    seen.add(shop);
    out.push(shop);
  }
  return out;
}

function uniqueInts(ids: readonly number[]): number[] {
  const out: number[] = [];
  const seen = new Set<number>();
  for (const id of ids) {
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  out.sort((a, b) => a - b);
  return out;
}

function mergeLocations(lists: readonly (number[] | null)[]): number[] | null {
  if (lists.some((list) => list == null)) return null;
  return uniqueInts(lists.flatMap((list) => list ?? []));
}

async function tableReady(q: Q, name: string): Promise<boolean> {
  const rows = await q<{ t: string | null }>(`select to_regclass($1) as t`, [`public.${name}`]);
  return Boolean(rows[0]?.t);
}

async function locationLimit(q: Q, shopId: string, moduleId: string): Promise<number[] | null> {
  const rows = await q<{ limit_locations: boolean }>(
    `select limit_locations from module_scope where shop_id = $1 and module_id = $2`,
    [shopId, moduleId],
  );
  if (!rows[0]?.limit_locations) return null;
  const locs = await q<{ location_id: number }>(
    `select location_id from module_scope_location where shop_id = $1 and module_id = $2 order by location_id`,
    [shopId, moduleId],
  );
  return locs.map((row) => Number(row.location_id));
}

export async function resolveModuleScope(
  q: Q,
  input: { shopId: string; moduleId: string; officeId?: number | null },
): Promise<ModuleScope> {
  const home = input.shopId.trim();
  const moduleId = input.moduleId.trim();
  const open = openScope(home, moduleId);
  if (!home || !moduleId) return open;
  if (!(await tableReady(q, "module_scope")) || !(await tableReady(q, "module_scope_share"))) return open;

  const locationIds = await locationLimit(q, home, moduleId);
  const officeId = input.officeId == null ? null : Number(input.officeId);
  const shares = await q<{ shop_id: string; data_kind: string; target_location_id: number }>(
    `select shop_id, data_kind, target_location_id
       from module_scope_share
      where target_shop_id = $1
        and target_module_id = $2
        and ($3::int is null or target_location_id = $3)`,
    [home, moduleId, officeId],
  );

  const partShops: string[] = [];
  const listShops: string[] = [];
  for (const row of shares) {
    const shopId = String(row.shop_id ?? "").trim();
    if (!shopId || shopId === home) continue;
    if (row.data_kind === "parts") partShops.push(shopId);
    else if (row.data_kind === "part_lists") listShops.push(shopId);
  }

  const reads: ShopRead[] = [{ shopId: home, locationIds, readOnly: false }];
  for (const shopId of unique(partShops)) {
    reads.push({ shopId, locationIds: null, readOnly: true });
  }
  const sharedReadShopIds = unique(partShops);
  return {
    homeShopId: home,
    moduleId,
    locationIds,
    sharedReadShopIds,
    sharedPartListShopIds: unique(listShops),
    shopIds: unique([home, ...sharedReadShopIds]),
    reads,
  };
}

async function readSnapshot(q: Q, shopId: string, moduleId: string): Promise<ScopeSnapshot> {
  const header = await q<{ limit_locations: boolean }>(
    `select limit_locations from module_scope where shop_id = $1 and module_id = $2`,
    [shopId, moduleId],
  );
  let locations: number[] | null = null;
  if (header[0]?.limit_locations) {
    const locs = await q<{ location_id: number }>(
      `select location_id from module_scope_location where shop_id = $1 and module_id = $2 order by location_id`,
      [shopId, moduleId],
    );
    locations = locs.map((row) => Number(row.location_id));
  }
  const shares = await q<{
    data_kind: string;
    target_shop_id: string;
    target_module_id: string;
    target_location_id: number;
  }>(
    `select data_kind, target_shop_id, target_module_id, target_location_id
       from module_scope_share
      where shop_id = $1 and module_id = $2
      order by data_kind, target_shop_id, target_module_id, target_location_id`,
    [shopId, moduleId],
  );
  return {
    locations,
    shares: shares
      .filter((row): row is typeof row & { data_kind: DataKind } =>
        (DATA_KINDS as readonly string[]).includes(row.data_kind),
      )
      .map((row) => ({
        shopId: row.target_shop_id,
        dataKind: row.data_kind,
        moduleId: row.target_module_id,
        locationId: Number(row.target_location_id),
      })),
  };
}

/** Offices and outbound part shares for the scope editor. Inbound shares are not listed here. */
export async function editorScope(
  q: Q,
  shopId: string,
  moduleId: string,
): Promise<{ locationIds: number[] | null; shares: ShareTarget[] }> {
  const home = shopId.trim();
  const mod = moduleId.trim();
  if (!home || !mod || !(await tableReady(q, "module_scope"))) return { locationIds: null, shares: [] };
  const snap = await readSnapshot(q, home, mod);
  return {
    locationIds: snap.locations,
    shares: snap.shares
      .filter((share) => share.dataKind === "parts")
      .map((share) => ({ shopId: share.shopId, moduleId: share.moduleId, locationId: share.locationId })),
  };
}

export async function writeModuleScope(q: Q, input: ScopeWrite): Promise<{ before: ScopeSnapshot; after: ScopeSnapshot }> {
  const shopId = input.shopId.trim();
  const moduleId = input.moduleId.trim();
  const before = await readSnapshot(q, shopId, moduleId);
  const locationIds = uniqueInts(input.locationIds);
  const shares = cleanShares(input.shares, shopId);
  const after: ScopeSnapshot = {
    locations: locationIds.length ? locationIds : null,
    shares: shares.flatMap((share) =>
      SHARE_KINDS.map((dataKind) => ({
        shopId: share.shopId,
        dataKind,
        moduleId: share.moduleId,
        locationId: share.locationId,
      })),
    ),
  };
  if (snapshotKey(before) === snapshotKey(after)) return { before, after };

  await q(`delete from module_scope_share where shop_id = $1 and module_id = $2`, [shopId, moduleId]);
  await q(`delete from module_scope_location where shop_id = $1 and module_id = $2`, [shopId, moduleId]);
  await q(`delete from module_scope where shop_id = $1 and module_id = $2`, [shopId, moduleId]);

  const keep = after.locations != null || after.shares.length > 0;
  if (keep) {
    await q(
      `insert into module_scope (shop_id, module_id, limit_locations, updated_by, updated_at)
       values ($1, $2, $3, $4, now())`,
      [shopId, moduleId, after.locations != null, input.actorId],
    );
    for (const locationId of after.locations ?? []) {
      await q(
        `insert into module_scope_location (shop_id, module_id, location_id) values ($1, $2, $3)`,
        [shopId, moduleId, locationId],
      );
    }
    for (const share of after.shares) {
      await q(
        `insert into module_scope_share
           (shop_id, module_id, data_kind, target_shop_id, target_module_id, target_location_id, created_by)
         values ($1, $2, $3, $4, $5, $6, $7)`,
        [shopId, moduleId, share.dataKind, share.shopId, share.moduleId, share.locationId, input.actorId],
      );
    }
  }
  await q(
    `insert into module_scope_audit (shop_id, module_id, actor_id, before_json, after_json)
     values ($1, $2, $3, $4::jsonb, $5::jsonb)`,
    [shopId, moduleId, input.actorId, snapshotKey(before), snapshotKey(after)],
  );
  return { before, after };
}

export async function commitModuleScope(
  q: Q,
  actor: ScopeActor,
  grantId: string,
  env: Record<string, string | undefined>,
  input: { moduleId: string; locationIds: number[]; shares: ShareTarget[] },
  knownModules: readonly string[],
): Promise<ScopeSnapshot> {
  if (!canSetModuleScope(actor)) throw new Error(SCOPE_DENIED);
  const shopId = actor.shopId.trim();
  const moduleId = input.moduleId.trim();
  if (!moduleId || !knownModules.includes(moduleId)) throw new Error(SCOPE_MODULE);
  const locationIds = uniqueInts(input.locationIds);
  const shares = cleanShares(input.shares, shopId);
  if (shares.some((share) => !knownModules.includes(share.moduleId))) throw new Error(SCOPE_MODULE);
  if (locationIds.length) {
    const rows = await q<{ id: number }>(
      `select id from office_locations where shop_id = $1 and id = any($2::int[])`,
      [shopId, locationIds],
    );
    if (rows.length !== locationIds.length) throw new Error(SCOPE_LOCATION);
  }
  if (shares.length) {
    const shopIds = unique(shares.map((share) => share.shopId));
    const companies = await q<{ shop_id: string }>(
      `select btrim(shop_id) as shop_id from company
        where btrim(shop_id) <> '' and btrim(shop_id) = any($1::text[])`,
      [shopIds],
    );
    const found = new Set(companies.map((row) => row.shop_id));
    if (shopIds.some((id) => !found.has(id))) throw new Error(SCOPE_SHOP);
    for (const share of shares) {
      const rows = await q<{ id: number }>(
        `select id from office_locations where shop_id = $1 and id = $2`,
        [share.shopId, share.locationId],
      );
      if (!rows[0]) throw new Error(SCOPE_LOCATION);
    }
  }
  const done = await commitMajorStep(
    q,
    actor.userId,
    "module.scope",
    grantId,
    env,
    `${shopId}:${moduleId}`,
    () =>
      writeModuleScope(q, {
        shopId,
        moduleId,
        actorId: actor.userId,
        locationIds,
        shares,
      }),
  );
  return done.value.after;
}

function cleanShares(shares: readonly ShareTarget[], homeShopId: string): ShareTarget[] {
  const out: ShareTarget[] = [];
  const seen = new Set<string>();
  for (const share of shares) {
    const shopId = share.shopId.trim();
    const moduleId = share.moduleId.trim();
    const locationId = Number(share.locationId);
    if (!shopId || shopId === homeShopId || !moduleId || !Number.isInteger(locationId) || locationId <= 0) {
      throw new Error(SCOPE_SHARE);
    }
    const key = `${shopId}\u0000${moduleId}\u0000${locationId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ shopId, moduleId, locationId });
  }
  return out;
}
