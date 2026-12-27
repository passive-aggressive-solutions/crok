/**
 * Named shop catalogs. PARTLIST, SpecialPricing, and GVOSS All Templates stay.
 * Anything else can be retired, or purged by hand. A retired catalog can be
 * opened and searched. It cannot be edited, priced, or offered when someone
 * is adding material. Purge is a separate manual step. It never runs from a
 * migration.
 *
 * Part types are not catalogs. A type named PLC does not become a price list.
 */

/** Price catalogs the shop keeps. Match is exact, including case and spaces. */
export const KEPT_SHOP_CATALOGS = ["PARTLIST", "SpecialPricing", "GVOSS All Templates"] as const;

/**
 * Catalogs are one list. A GVOSS row can have sub-parts, and so can any other
 * catalog item. The name is kept so older callers compile.
 */
export function catalogListsAssemblies(_name: string): boolean {
  return false;
}

export function isKeptShopCatalog(name: string): boolean {
  return (KEPT_SHOP_CATALOGS as readonly string[]).includes(name);
}

/** Every catalog in this shop except the three keepers, including retired ones. */
export function unusedCatalogNames(rows: readonly { name: string }[]): string[] {
  return rows.filter((row) => !isKeptShopCatalog(row.name)).map((row) => row.name);
}

export const CATALOG_ADMIN_ONLY = "Only an Owner or Admin can change catalogs.";
export const CATALOG_RETIRED = "That catalog is retired. It can be viewed, not changed.";
export const CATALOG_MISSING = "That catalog was not found.";
export const CATALOG_PURGED = "That catalog was purged.";
export const CATALOG_NAME_MAX = 120;
export const CATALOG_NAME_EMPTY = "Enter a name for the new catalog.";
export const CATALOG_NAME_LONG = "That catalog name is too long.";
export const CATALOG_NAME_TAKEN = "That catalog name is already in use.";

export type ShopCatalogRow = {
  name: string;
  retiredAt: string | null;
};

export type CatalogQuery = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

export function canManageCatalogs(me: { role: string; isOwner: boolean; isDeveloper: boolean }): boolean {
  const role = me.role.trim().toLowerCase().replace(/\s+/g, "_");
  return me.isOwner || me.isDeveloper || role === "owner" || role === "admin";
}

export function catalogNamesFromJson(raw: unknown): string[] {
  if (Array.isArray(raw)) return [...new Set(raw.map((item) => String(item).trim()).filter(Boolean))];
  const text = String(raw ?? "").trim();
  if (!text) return [];
  try {
    const parsed = JSON.parse(text) as unknown;
    if (Array.isArray(parsed)) return catalogNamesFromJson(parsed);
  } catch {
    /* not json */
  }
  return [];
}

/** Names the sample file must not insert again. */
export async function tombstoneNames(q: CatalogQuery, shopId: string): Promise<Set<string>> {
  const reg = await q<{ t: string | null }>(`select to_regclass('shop_catalog_tombstones')::text as t`);
  if (!reg[0]?.t) return new Set();
  const rows = await q<{ name: string }>(`select name from shop_catalog_tombstones where shop_id = $1`, [shopId]);
  return new Set(rows.map((row) => row.name));
}

/**
 * Register catalogs that already exist on parts and price lists.
 * A tombstone or a retired row is left alone. Part types are not catalogs.
 */
export async function syncShopCatalogs(q: CatalogQuery, shopId: string): Promise<void> {
  const reg = await q<{ t: string | null }>(`select to_regclass('shop_catalogs')::text as t`);
  if (!reg[0]?.t) return;
  await q(
    `insert into shop_catalogs (shop_id, name)
     select $1, name
     from (
       select distinct btrim(n) as name
       from (
         select unnest(crok_catalog_names(catalogs)) as n from parts where user_id = $1
         union all
         select catalog as n from price_lists where shop_id = $1
       ) found
       where btrim(n) <> '' and btrim(n) <> 'Assembly'
     ) names
     where not exists (
       select 1 from shop_catalog_tombstones t where t.shop_id = $1 and t.name = names.name
     )
     on conflict (shop_id, name) do nothing`,
    [shopId],
  );
}

export async function listShopCatalogRows(q: CatalogQuery, shopId: string): Promise<ShopCatalogRow[]> {
  await syncShopCatalogs(q, shopId);
  const reg = await q<{ t: string | null }>(`select to_regclass('shop_catalogs')::text as t`);
  if (!reg[0]?.t) return [];
  const rows = await q<{ name: string; retired_at: string | null }>(
    `select name, retired_at from shop_catalogs where shop_id = $1 order by name`,
    [shopId],
  );
  return rows.map((row) => ({ name: row.name, retiredAt: row.retired_at ? String(row.retired_at) : null }));
}

export function activeCatalogNames(rows: ShopCatalogRow[]): string[] {
  return rows.filter((row) => !row.retiredAt).map((row) => row.name);
}

async function requireWritable(q: CatalogQuery, shopId: string, name: string): Promise<void> {
  const trimmed = name.trim();
  if (!trimmed) throw new Error(CATALOG_MISSING);
  const tomb = await q(`select 1 as n from shop_catalog_tombstones where shop_id = $1 and name = $2`, [shopId, trimmed]);
  if (tomb.length) throw new Error(CATALOG_PURGED);
  const rows = await q<{ retired_at: string | null }>(
    `select retired_at from shop_catalogs where shop_id = $1 and name = $2`,
    [shopId, trimmed],
  );
  if (!rows[0]) throw new Error(CATALOG_MISSING);
  if (rows[0].retired_at) throw new Error(CATALOG_RETIRED);
}

/** Refuse edits, new parts, and price apply when this catalog is retired or gone. */
export async function assertCatalogWritable(q: CatalogQuery, shopId: string, name: string | null | undefined): Promise<void> {
  const trimmed = name?.trim() ?? "";
  if (!trimmed) return;
  await requireWritable(q, shopId, trimmed);
}

export async function retireCatalog(q: CatalogQuery, shopId: string, userId: string, name: string): Promise<void> {
  const trimmed = name.trim();
  const rows = await q<{ retired_at: string | null }>(
    `select retired_at from shop_catalogs where shop_id = $1 and name = $2`,
    [shopId, trimmed],
  );
  if (!rows[0]) throw new Error(CATALOG_MISSING);
  if (rows[0].retired_at) return;
  await q(`update shop_catalogs set retired_at = now(), retired_by = $3 where shop_id = $1 and name = $2`, [
    shopId,
    trimmed,
    userId,
  ]);
}

export async function unretireCatalog(q: CatalogQuery, shopId: string, name: string): Promise<void> {
  const trimmed = name.trim();
  const rows = await q(`select 1 as n from shop_catalogs where shop_id = $1 and name = $2`, [shopId, trimmed]);
  if (!rows[0]) throw new Error(CATALOG_MISSING);
  await q(`update shop_catalogs set retired_at = null, retired_by = null where shop_id = $1 and name = $2`, [
    shopId,
    trimmed,
  ]);
}

/**
 * Midnight cutover and a staged list. Retired and purged catalogs are skipped.
 * A name the shop has not registered yet is created so a new import can land.
 */
export async function catalogApplyGate(q: CatalogQuery, shopId: string, name: string): Promise<"apply" | "skip"> {
  const trimmed = name.trim();
  if (!trimmed) return "skip";
  const reg = await q<{ t: string | null }>(`select to_regclass('shop_catalogs')::text as t`);
  if (!reg[0]?.t) return "apply";
  const rows = await q<{ retired_at: string | null }>(
    `select retired_at from shop_catalogs where shop_id = $1 and name = $2`,
    [shopId, trimmed],
  );
  if (rows[0]?.retired_at) return "skip";
  const tomb = await q(`select 1 as n from shop_catalog_tombstones where shop_id = $1 and name = $2`, [shopId, trimmed]);
  if (tomb.length && !rows[0]) return "skip";
  if (!rows[0]) {
    await q(`insert into shop_catalogs (shop_id, name) values ($1, $2) on conflict (shop_id, name) do nothing`, [
      shopId,
      trimmed,
    ]);
  }
  return "apply";
}

/** An explicit price import may bring a purged name back. Sample seed must not. */
export async function reopenPurgedCatalog(q: CatalogQuery, shopId: string, name: string): Promise<void> {
  const trimmed = name.trim();
  await q(`delete from shop_catalog_tombstones where shop_id = $1 and name = $2`, [shopId, trimmed]);
  await q(
    `insert into shop_catalogs (shop_id, name) values ($1, $2)
     on conflict (shop_id, name) do update set retired_at = null, retired_by = null`,
    [shopId, trimmed],
  );
}

export async function attachPartCatalog(
  q: CatalogQuery,
  shopId: string,
  partId: number,
  name: string,
  unitCost: number,
  listPrice: number,
): Promise<void> {
  const trimmed = name.trim();
  if (!trimmed) return;
  await q(
    `update parts
     set catalogs = (
       select coalesce(jsonb_agg(to_jsonb(n)), '[]'::jsonb)::text
       from (
         select distinct n
         from unnest(crok_catalog_names(catalogs) || array[$3::text]) as n
         where btrim(n) <> ''
       ) names
     )
     where id = $2 and user_id = $1`,
    [shopId, partId, trimmed],
  );
  await q(
    `insert into catalog_prices (shop_id, catalog_name, part_id, unit_cost, list_price)
     values ($1, $2, $3, $4, $5)
     on conflict (shop_id, catalog_name, part_id) do update
     set unit_cost = excluded.unit_cost, list_price = excluded.list_price`,
    [shopId, trimmed, partId, unitCost, listPrice],
  );
}

export type PurgeResult = { parts: number; lists: number };

/**
 * Remove this catalog's prices and the parts that lived only in it.
 * A part that also belongs to another catalog stays, without this name.
 * A part used in an assembly stays so the kit is not emptied.
 */
export async function purgeCatalog(q: CatalogQuery, shopId: string, userId: string, name: string): Promise<PurgeResult> {
  const raw = String(name);
  const trimmed = raw.trim();
  if (!trimmed) throw new Error(CATALOG_MISSING);
  // Prefer the stored name. A padded leftover must not land on a keeper that
  // happens to match after spaces are removed.
  const exact = await q<{ name: string }>(`select name from shop_catalogs where shop_id = $1 and name = $2`, [
    shopId,
    raw,
  ]);
  const target = exact[0]?.name ?? trimmed;
  const rows = exact[0]
    ? exact
    : await q<{ name: string }>(`select name from shop_catalogs where shop_id = $1 and name = $2`, [shopId, target]);
  if (!rows[0]) throw new Error(CATALOG_MISSING);
  const lists = await q<{ id: number }>(`select id from price_lists where shop_id = $1 and catalog = $2`, [shopId, target]);
  await q(`delete from catalog_prices where shop_id = $1 and catalog_name = $2`, [shopId, target]);
  await q(`delete from price_lists where shop_id = $1 and catalog = $2`, [shopId, target]);
  const stripped = await q<{ id: number; names: string[] | null; is_assembly: boolean }>(
    `update parts p
     set catalogs = (
       select coalesce(jsonb_agg(to_jsonb(n)), '[]'::jsonb)::text
       from (
         select n from unnest(crok_catalog_names(p.catalogs)) as n
         where n <> $2 and btrim(n) <> ''
       ) left_names
     )
     where p.user_id = $1
       and $2 = any(crok_catalog_names(p.catalogs))
     returning p.id, crok_catalog_names(p.catalogs) as names, coalesce(p.is_assembly, false) as is_assembly`,
    [shopId, target],
  );
  const alone = stripped.filter((row) => {
    const names = Array.isArray(row.names) ? row.names.filter(Boolean) : [];
    const assembly = row.is_assembly === true || String(row.is_assembly) === "t";
    return !assembly && names.length === 0;
  });
  const removed = alone.length
    ? await q<{ id: number }>(
        `delete from parts p
         where p.user_id = $1
           and p.id = any($2::int[])
           and not exists (select 1 from assembly_members m where m.component_id = p.id or m.assembly_id = p.id)
           and not exists (select 1 from job_materials j where j.part_id = p.id)
         returning p.id`,
        [shopId, alone.map((row) => Number(row.id))],
      )
    : [];
  await q(`delete from shop_catalogs where shop_id = $1 and name = $2`, [shopId, target]);
  await q(
    `insert into shop_catalog_tombstones (shop_id, name, purged_by)
     values ($1, $2, $3)
     on conflict (shop_id, name) do update set purged_at = now(), purged_by = excluded.purged_by`,
    [shopId, target, userId],
  );
  return { parts: removed.length, lists: lists.length };
}

export type UnusedPurgeResult = { names: string[]; parts: number; lists: number };

/**
 * Purge every catalog in this shop except the three keepers.
 * One call, one shop. Shared parts stay. Tombstones block the sample file.
 */
export async function purgeUnusedCatalogs(q: CatalogQuery, shopId: string, userId: string): Promise<UnusedPurgeResult> {
  const names = unusedCatalogNames(await listShopCatalogRows(q, shopId));
  let parts = 0;
  let lists = 0;
  const purged: string[] = [];
  for (const name of names) {
    if (isKeptShopCatalog(name)) continue;
    const removed = await purgeCatalog(q, shopId, userId, name);
    purged.push(name);
    parts += removed.parts;
    lists += removed.lists;
  }
  return { names: purged, parts, lists };
}

/** Blank, whitespace, and overlong names. A clash is checked against the shop rows. */
export function catalogNameError(raw: string): string | null {
  const name = String(raw ?? "").trim();
  if (!name) return CATALOG_NAME_EMPTY;
  if (name.length > CATALOG_NAME_MAX) return CATALOG_NAME_LONG;
  return null;
}

/** Step-up scope for one new zero-cost catalog. Bound to the source and the new name. */
export function duplicateCatalogScope(source: string, name: string): string {
  return `${source.trim()} -> ${name.trim()}`.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 200);
}

/**
 * Price write for one part.
 * A named catalog stores that list's price only. The shared part price stays.
 * No catalog name is the shared part price, which estimates use when a list has no catalog price row.
 */
export async function applyPartPriceEdit(
  q: CatalogQuery,
  shopId: string,
  partId: number,
  catalogName: string,
  unitCost: number,
  listPrice: number,
): Promise<"catalog" | "shared"> {
  const catalog = catalogName.trim();
  if (catalog) {
    await attachPartCatalog(q, shopId, partId, catalog, unitCost, listPrice);
    return "catalog";
  }
  await q(`update parts set unit_cost = $1, list_price = $2 where id = $3 and user_id = $4`, [
    unitCost,
    listPrice,
    partId,
    shopId,
  ]);
  return "shared";
}

/**
 * Part ids in the source catalog. The select list is ids only.
 * Cost columns are not named here and must not be added.
 */
export const DUPLICATE_PRICE_SQL = `
insert into catalog_prices (shop_id, catalog_name, part_id, unit_cost, list_price)
select $1, $2, src.part_id, 0, 0
from (
  select p.id as part_id
  from parts p
  where p.user_id = $1
    and $3 = any(crok_catalog_names(p.catalogs))
  union
  select cp.part_id
  from catalog_prices cp
  where cp.shop_id = $1
    and cp.catalog_name = $3
) src
returning part_id
`;

/** Append the new name. Does not write a price column. */
export const DUPLICATE_MEMBER_SQL = `
update parts p
set catalogs = (
  select coalesce(jsonb_agg(to_jsonb(n)), '[]'::jsonb)::text
  from (
    select distinct n
    from unnest(crok_catalog_names(p.catalogs) || array[$2::text]) as n
    where btrim(n) <> ''
  ) names
)
where p.user_id = $1
  and p.id in (
    select p2.id
    from parts p2
    where p2.user_id = $1
      and $3 = any(crok_catalog_names(p2.catalogs))
    union
    select cp.part_id
    from catalog_prices cp
    where cp.shop_id = $1
      and cp.catalog_name = $3
  )
`;

export type DuplicateNoCostResult = { parts: number };

/**
 * New catalog with the source membership and a zero price on every part.
 * One transaction is the caller's job. This does not read or write shared part prices.
 */
export async function duplicateCatalogNoCost(
  q: CatalogQuery,
  shopId: string,
  sourceName: string,
  nextName: string,
): Promise<DuplicateNoCostResult> {
  const source = sourceName.trim();
  const name = nextName.trim();
  const problem = catalogNameError(name);
  if (problem) throw new Error(problem);
  if (!source) throw new Error(CATALOG_MISSING);
  const sourceRows = await q(`select 1 as n from shop_catalogs where shop_id = $1 and name = $2`, [shopId, source]);
  if (!sourceRows[0]) {
    const gone = await q(`select 1 as n from shop_catalog_tombstones where shop_id = $1 and name = $2`, [shopId, source]);
    if (gone[0]) throw new Error(CATALOG_PURGED);
    throw new Error(CATALOG_MISSING);
  }
  const clash = await q(`select 1 as n from shop_catalogs where shop_id = $1 and name = $2`, [shopId, name]);
  if (clash[0]) throw new Error(CATALOG_NAME_TAKEN);
  const tomb = await q(`select 1 as n from shop_catalog_tombstones where shop_id = $1 and name = $2`, [shopId, name]);
  if (tomb[0]) throw new Error(CATALOG_NAME_TAKEN);
  await q(`insert into shop_catalogs (shop_id, name) values ($1, $2)`, [shopId, name]);
  const inserted = await q<{ part_id: number }>(DUPLICATE_PRICE_SQL, [shopId, name, source]);
  await q(DUPLICATE_MEMBER_SQL, [shopId, name, source]);
  return { parts: inserted.length };
}
