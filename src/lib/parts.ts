import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { assertCanLock, shopAccessFor, shopIdFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { seedAssemblyBoms } from "@/lib/assembly-boms";
import { catalogOwner } from "@/lib/catalog-owner";
import { INDUSTRIAL_PART_TYPES, canDeletePartTypes, canEditPartTypes, normalizePartTypeName, partTypeNameError } from "@/lib/part-types-core";
import {
  CATALOG_RETIRED,
  applyPartPriceEdit,
  assertCatalogWritable,
  catalogNamesFromJson,
  type CatalogQuery,
} from "@/lib/shop-catalog-core";
import {
  affectedUserAssemblies,
  canClearSampleCatalog,
  CLEAR_SAMPLE_DENIED,
  deleteSampleCatalog,
  isSampleOrDemoShop,
} from "@/lib/catalog-sample";
import { noteChange } from "@/lib/changelog";
import { assertCanEditMiscFlag, writeMiscFlagAudit } from "@/lib/misc-flag";
import { refreshDraftLineMisc } from "@/lib/misc-live";
import { readMiscFlagActor } from "@/lib/misc-flag";
import { assertCanEditAssemblyBlocks } from "@/lib/assembly-block-edit";
import { ASSEMBLY_BLOCK_LOCKED, canEditAssemblyBlocks } from "@/lib/assembly-block-edit-core";
import {
  lockedBlockTouched,
  planMemberWrites,
  type MemberBlockChoice,
  type PriorMember,
} from "@/lib/part-member-blocks";
import { getSql } from "@/lib/db";
import { requireTables } from "@/lib/schema-ready";
import { seedShopCatalog } from "@/lib/import-catalog";
import { nonNegativeHours } from "@/lib/catalog-editor";
import { PART_PRICE_LIST, partPriceSources, sourcesForPicker } from "@/lib/part-price-sources";
import { quoteForEstimate } from "@/lib/kit-price";
import { quotesForRoots } from "@/lib/kit-price-load";
import { catalogHoursForParts } from "@/lib/catalog-line-hours-load";
import { assertPartWritable, isOpenScope, scopeListParams } from "@/lib/module-scope-core";
import { partOfficeFor, partsHaveOfficeColumn } from "@/lib/part-office";
import { moduleScopeFor } from "@/lib/module-scope";
import { cachedColumnExists } from "@/lib/schema-probe";
import { ENG_HOURS_SELECT, MEMBER_COST_SELECT, MEMBER_COUNT_SELECT, MEMBER_HOURS_SELECT } from "@/lib/member-cost";
import type { AssemblyBlockRef, AssemblyBlockTypeRef, AssemblyDetail, AssemblyMember, CatalogPart } from "@/lib/types";

type PartRow = {
  id: number;
  part_number: string;
  description: string;
  part_type: string;
  manufacturer: string;
  mfg_part: string;
  vendor: string;
  uom: string;
  unit_cost: number;
  list_price: number;
  labor_hours: number;
  eng_hours: number;
  notes: string;
  active: boolean;
  is_assembly: boolean;
  misc_applies: boolean;
  is_locked: boolean;
  catalogs: string;
  member_cost: number;
  member_count: number;
  member_hours: number;
  owner_shop?: string;
  source_shop_name?: string;
};

function parseCatalogs(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map(String).filter(Boolean);
  const s = String(raw ?? "").trim();
  if (!s) return [];
  try {
    const parsed = JSON.parse(s) as unknown;
    if (Array.isArray(parsed)) return parsed.map(String).filter(Boolean);
  } catch {
    /* comma list */
  }
  return s.split(",").map((x) => x.trim()).filter(Boolean);
}

function mapPart(r: PartRow, homeShop = ""): CatalogPart {
  const uom = r.uom || "ea";
  const partType = (r.part_type ?? "").trim();
  const ownerShop = String(r.owner_shop ?? "").trim();
  const shared = Boolean(homeShop && ownerShop && ownerShop !== homeShop);
  return {
    id: r.id,
    partNumber: r.part_number,
    description: r.description,
    partType,
    manufacturer: r.manufacturer ?? "",
    mfgPart: r.mfg_part ?? "",
    vendor: r.vendor ?? "",
    uom,
    unitCost: Number(r.unit_cost) || 0,
    listPrice: Number(r.list_price) || 0,
    laborHours: Number(r.labor_hours) || 0,
    engHours: Number(r.eng_hours) || 0,
    notes: r.notes ?? "",
    active: r.active !== false,
    isAssembly: Boolean(r.is_assembly),
    miscApplies: r.is_assembly ? r.misc_applies === true : r.misc_applies !== false,
    isLocked: Boolean(r.is_locked),
    catalogs: parseCatalogs(r.catalogs),
    section: partType,
    unit: uom,
    memberCost: Number(r.member_cost) || 0,
    memberCount: Number(r.member_count) || 0,
    memberHours: Number(r.member_hours) || 0,
    shared,
    sourceShopId: shared ? ownerShop : undefined,
    sourceShopName: shared ? String(r.source_shop_name ?? "").trim() || ownerShop : undefined,
  };
}

let catalogReady = false;

async function ensureCatalog() {
  if (catalogReady) return;
  const sql = await getSql();
  await requireTables((text, params) => sql.query(text, params), ["parts", "part_types", "assembly_members", "catalog_sample_state"], "The catalog");
  catalogReady = true;
}

async function seedTypes(owner: string) {
  const sql = await getSql();
  const existing = await sql<{ n: number }>`
    select count(*)::int as n from part_types
    where user_id = ${owner} and name <> 'Assembly'
  `;
  if ((existing[0]?.n ?? 0) > 0) return;
  for (let i = 0; i < INDUSTRIAL_PART_TYPES.length; i += 1) {
    await sql`
      insert into part_types (user_id, name, sort_order)
      values (${owner}, ${INDUSTRIAL_PART_TYPES[i]}, ${i + 1})
    `;
  }
}

async function prepareCatalog(owner: string) {
  await ensureCatalog();
  await seedTypes(owner);
  const sql = await getSql();
  if (!isSampleOrDemoShop(owner)) return;
  await seedShopCatalog(sql, owner);
  await seedAssemblyBoms(sql, owner);
}

const SELECT_PARTS = `
  id, part_number, description,
  coalesce(part_type, '') as part_type,
  coalesce(manufacturer, '') as manufacturer,
  coalesce(mfg_part, '') as mfg_part,
  coalesce(vendor, '') as vendor,
  coalesce(uom, unit, 'ea') as uom,
  unit_cost,
  coalesce(list_price, 0) as list_price,
  coalesce(labor_hours, 0) as labor_hours,
  ${ENG_HOURS_SELECT} as eng_hours,
  coalesce(notes, '') as notes,
  coalesce(active, true) as active,
  coalesce(is_assembly, false) as is_assembly,
  coalesce(misc_applies, true) as misc_applies,
  coalesce(is_locked, false) as is_locked,
  coalesce(catalogs, '[]') as catalogs,
  ${MEMBER_COST_SELECT} as member_cost,
  ${MEMBER_COUNT_SELECT} as member_count,
  ${MEMBER_HOURS_SELECT} as member_hours
`;

async function loadMembers(owner: string, assemblyId: number): Promise<AssemblyMember[]> {
  const sql = await getSql();
  const rows = await sql<{
    id: number;
    assembly_id: number;
    component_id: number;
    qty: number;
    part_number: string;
    description: string;
    uom: string;
    unit_cost: number;
    part_type: string;
    misc_applies: boolean;
    customer_supplied: boolean;
    block_id: number | null;
    block_name: string;
    block_mode: string | null;
    block_locked: boolean;
    manual: boolean;
    sort_order: number;
  }>`
    select m.id, m.assembly_id, m.component_id, m.qty,
           p.part_number, p.description, coalesce(p.uom, p.unit, 'ea') as uom, p.unit_cost,
           coalesce(p.part_type, p.section, '') as part_type,
           coalesce(p.misc_applies, true) as misc_applies,
           coalesce(m.customer_supplied, false) as customer_supplied,
           m.block_id,
           coalesce(b.name, '') as block_name,
           b.mode as block_mode,
           coalesce(b.locked, false) as block_locked,
           coalesce(m.manual, false) as manual,
           coalesce(m.sort_order, 0) as sort_order
    from assembly_members m
    join parts p on p.id = m.component_id
    left join assembly_blocks b on b.id = m.block_id
    where m.user_id = ${owner} and m.assembly_id = ${assemblyId}
    order by coalesce(m.sort_order, 0), m.id
  `;
  return rows.map((r) => ({
    id: r.id,
    assemblyId: r.assembly_id,
    componentId: r.component_id,
    qty: Number(r.qty) || 0,
    partNumber: r.part_number,
    description: r.description,
    uom: r.uom,
    unitCost: Number(r.unit_cost) || 0,
    partType: r.part_type || "",
    customerSupplied: r.customer_supplied === true || String(r.customer_supplied) === "t",
    miscApplies: r.misc_applies !== false,
    blockId: r.block_id == null ? null : Number(r.block_id),
    blockName: r.block_name || "",
    blockMode: r.block_mode === "shop" || r.block_mode === "zero" || r.block_mode === "rate" ? r.block_mode : null,
    blockLocked: r.block_locked === true || String(r.block_locked) === "t",
    manual: r.manual === true || String(r.manual) === "t",
    sortOrder: Number(r.sort_order) || 0,
  }));
}

async function loadAssemblyBlocks(owner: string, assemblyId: number): Promise<AssemblyBlockRef[]> {
  const sql = await getSql();
  const rows = await sql<{ id: number; name: string; mode: string; locked: boolean; manual: boolean }>`
    select id, name, mode, coalesce(locked, false) as locked, coalesce(manual, false) as manual
    from assembly_blocks
    where user_id = ${owner} and assembly_id = ${assemblyId}
    order by id
  `;
  return rows.flatMap((row) => {
    if (row.mode !== "shop" && row.mode !== "zero" && row.mode !== "rate") return [];
    return [{
      id: Number(row.id),
      name: row.name,
      mode: row.mode,
      locked: row.locked === true || String(row.locked) === "t",
      manual: row.manual === true || String(row.manual) === "t",
    }];
  });
}

async function loadBlockTypes(owner: string): Promise<AssemblyBlockTypeRef[]> {
  const sql = await getSql();
  const rows = await sql<{ name: string; mode: string }>`
    select name, mode from assembly_block_types
    where user_id = ${owner}
    order by name
  `;
  return rows.flatMap((row) => (row.mode === "shop" || row.mode === "zero" ? [{ name: row.name, mode: row.mode }] : []));
}

async function assemblyDetail(owner: string, id: number): Promise<AssemblyDetail> {
  const sql = await getSql();
  const rows = await sql.query<PartRow>(
    `select ${SELECT_PARTS} from parts where user_id = $1 and id = $2 limit 1`,
    [owner, id],
  );
  const row = rows[0];
  if (!row) throw new Error("Assembly not found");
  const components = await loadMembers(owner, row.id);
  const blocks = await loadAssemblyBlocks(owner, row.id);
  const blockTypes = await loadBlockTypes(owner);
  const rollCost = components.reduce((s, c) => s + c.qty * c.unitCost, 0);
  return {
    ...mapPart(row),
    components,
    blocks,
    blockTypes,
    rollCost: rollCost || Number(row.unit_cost) || 0,
    componentCount: components.length,
    preview: components.slice(0, 3).map((c) => c.partNumber),
  };
}

async function nextNumber(owner: string): Promise<string> {
  const sql = await getSql();
  const rows = await sql<{ part_number: string }>`
    select part_number from parts
    where user_id = ${owner} and coalesce(is_assembly, false) = true
  `;
  let max = 0;
  for (const row of rows) {
    const m = /^ASM-(\d+)$/i.exec(row.part_number);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `ASM-${String(max + 1).padStart(6, "0")}`;
}

export const listPartTypes = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const owner = await catalogOwner(context.userId);
    await prepareCatalog(owner);
    const sql = await getSql();
    const rows = await sql<{ id: number; name: string; sort_order: number; part_count: number }>`
      select t.id, t.name, t.sort_order,
             (
               select count(*)::int from parts p
               where p.user_id = t.user_id
                 and p.part_type = t.name
             ) as part_count
      from part_types t
      where t.user_id = ${owner} and t.name <> 'Assembly'
      order by t.sort_order, t.name
    `;
    return rows.map((row) => ({
      id: Number(row.id),
      name: row.name,
      sortOrder: Number(row.sort_order) || 0,
      partCount: Number(row.part_count) || 0,
    }));
  });

export const listParts = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        partType: z.string().optional(),
        q: z.string().optional(),
        assemblies: z.boolean().optional(),
        catalog: z.string().optional(),
        catalogs: z.array(z.string()).optional(),
        activeOnly: z.boolean().optional(),
        includeRetired: z.boolean().optional(),
        includeInactive: z.boolean().optional(),
        untyped: z.boolean().optional(),
        splitPrices: z.boolean().optional(),
        priceList: z.string().max(120).optional(),
        limit: z.number().optional(),
        moduleId: z.string().max(40).optional(),
      })
      .parse(input ?? {}),
  )
  .handler(async ({ context, data }) => {
    const owner = await catalogOwner(context.userId);
    await prepareCatalog(owner);
    const sql = await getSql();
    const scope = await moduleScopeFor(context.userId, data.moduleId?.trim() || "estimate");
    const officeColumn =
      !isOpenScope(scope) && scope.reads.some((read) => read.locationIds != null)
        ? await cachedColumnExists((text, params) => sql.query(text, params), "parts", "office_id")
        : false;
    const scoped = !isOpenScope(scope) ? scopeListParams(scope.reads, officeColumn) : null;
    const untyped = data.untyped === true;
    const partType = untyped ? null : data.partType?.trim() || null;
    const q = data.q?.trim() || null;
    const like = q ? `%${q}%` : null;
    const assemblies = data.assemblies ?? null;
    const names = [
      ...(data.catalog?.trim() ? [data.catalog.trim()] : []),
      ...((data.catalogs ?? []).map((name) => name.trim()).filter(Boolean)),
    ];
    if (data.catalogs && data.catalogs.length === 0 && !data.catalog && !data.activeOnly) return [];
    const activeOnly = data.activeOnly === true;
    const includeRetired = data.includeRetired === true;
    // A chosen catalog shows only assemblies tagged with that catalog.
    const keepUntaggedAssemblies = false;
    const limit = Math.min(Math.max(data.limit ?? (q ? 80 : 60), 1), 500);
    const listTail = `
         and (
           ($11::bool is true and btrim(coalesce(part_type, '')) = '')
           or ($11::bool is not true and ($2::text is null or part_type = $2))
         )
         and ($3::bool is null or coalesce(is_assembly, false) = $3)
         and ($4::bool is true or coalesce(active, true) = true)
         and (
           $5::text is null
           or part_number ilike $5
           or description ilike $5
           or coalesce(mfg_part,'') ilike $5
         )
         and (
           $6::text[] is null
           or exists (
             select 1 from unnest(crok_catalog_names(catalogs)) n(name)
             where n.name = any($6::text[])
           )
           or exists (
             select 1 from catalog_prices cp
             where cp.shop_id = parts.user_id
               and cp.part_id = parts.id
               and cp.catalog_name = any($6::text[])
           )
           or (
             $8::bool is true
             and coalesce(is_assembly, false) = true
             and cardinality(crok_catalog_names(catalogs)) = 0
           )
         )
         and (
           $9::bool is not true
           or cardinality(crok_catalog_names(catalogs)) = 0
           or exists (
             select 1 from unnest(crok_catalog_names(catalogs)) n(name)
             join shop_catalogs s
               on s.shop_id = parts.user_id and s.name = n.name and s.retired_at is null
           )
         )
         and (
           $10::bool is true
           or $6::text[] is null
           or not exists (
             select 1 from shop_catalogs s
             where s.shop_id = parts.user_id
               and s.name = any($6::text[])
               and s.retired_at is not null
           )
         )
       order by coalesce(is_assembly,false) desc, part_number, description
       limit $7`;
    const listParams = [
      owner,
      partType,
      assemblies,
      data.includeInactive ?? false,
      like,
      names.length ? names : null,
      limit,
      keepUntaggedAssemblies,
      activeOnly,
      includeRetired,
      untyped,
    ];
    const rows = await sql.query<PartRow>(
      scoped && officeColumn
        ? `select ${SELECT_PARTS}, parts.user_id as owner_shop,
                coalesce((select c.name from company c where btrim(c.shop_id) = btrim(parts.user_id) limit 1), '') as source_shop_name
             from parts
            where (
              (user_id = $1 and ($13::int[] is null or office_id = any($13::int[])))
              or (
                user_id = any($12::text[])
                and ($14::int[] is null or office_id = any($14::int[]))
              )
            )
            ${listTail}`
        : scoped
          ? `select ${SELECT_PARTS}, parts.user_id as owner_shop,
                  coalesce((select c.name from company c where btrim(c.shop_id) = btrim(parts.user_id) limit 1), '') as source_shop_name
               from parts
              where user_id = $1 or user_id = any($12::text[])
              ${listTail}`
          : `select ${SELECT_PARTS} from parts
       where user_id = $1
       ${listTail}`,
      scoped
        ? [...listParams, scoped.shops, ...(officeColumn ? [scoped.homeLocs, scoped.sharedLocs] : [])]
        : listParams,
    );
    const mapped = rows.map((row) => mapPart(row, owner));
    if (!mapped.length) return mapped;
    const finish = (parts: ListedPart[]) => finishPartsInScope(sql, owner, parts);
    if (data.splitPrices) {
      const prices = await sql.query<{ part_id: number; catalog_name: string; unit_cost: number; list_price: number }>(
        `select part_id, catalog_name, unit_cost, list_price
         from catalog_prices
         where shop_id = $1 and part_id = any($2::int[])`,
        [owner, mapped.map((part) => part.id)],
      );
      const explicitKeys = new Set(prices.map((row) => `${Number(row.part_id)}:${row.catalog_name}`));
      const byPart = new Map<number, { catalog: string; unitCost: number; listPrice: number }[]>();
      for (const row of prices) {
        const id = Number(row.part_id);
        const list = byPart.get(id) ?? [];
        list.push({
          catalog: row.catalog_name,
          unitCost: Number(row.unit_cost) || 0,
          listPrice: Number(row.list_price) || 0,
        });
        byPart.set(id, list);
      }
      const asked = (data.priceList ?? "").trim();
      const expanded = mapped.flatMap((part) =>
        sourcesForPicker(partPriceSources(part, byPart.get(part.id) ?? []), asked).map((source) => ({
          ...part,
          unitCost: source.unitCost,
          listPrice: source.listPrice,
          priceList: source.list,
          catalogExplicit: source.list !== PART_PRICE_LIST && explicitKeys.has(`${part.id}:${source.list}`),
        })),
      );
      return finish(expanded);
    }
    let overlaid: ListedPart[] = mapped;
    if (names.length === 1) {
      const prices = await sql.query<{ part_id: number; unit_cost: number; list_price: number }>(
        `select part_id, unit_cost, list_price
         from catalog_prices
         where shop_id = $1 and catalog_name = $2 and part_id = any($3::int[])`,
        [owner, names[0], mapped.map((part) => part.id)],
      );
      const byId = new Map(prices.map((row) => [Number(row.part_id), row]));
      overlaid = mapped.map((part) => {
        const price = byId.get(part.id);
        if (!price) return part;
        return {
          ...part,
          unitCost: Number(price.unit_cost) || 0,
          listPrice: Number(price.list_price) || 0,
          catalogExplicit: true,
        };
      });
    }
    return finish(overlaid);
  });

type ListedPart = CatalogPart & { catalogExplicit?: boolean };

async function finishPartsInScope(
  sql: Awaited<ReturnType<typeof getSql>>,
  owner: string,
  parts: ListedPart[],
): Promise<CatalogPart[]> {
  const shopOf = (part: ListedPart) => part.sourceShopId || owner;
  const shops = new Set(parts.map(shopOf));
  if (shops.size <= 1) return finishListedParts(sql, parts[0] ? shopOf(parts[0]) : owner, parts);
  const done: CatalogPart[] = [];
  let index = 0;
  while (index < parts.length) {
    const shop = shopOf(parts[index]!);
    let end = index + 1;
    while (end < parts.length && shopOf(parts[end]!) === shop) end += 1;
    done.push(...(await finishListedParts(sql, shop, parts.slice(index, end))));
    index = end;
  }
  return done;
}

async function finishListedParts(
  sql: Awaited<ReturnType<typeof getSql>>,
  owner: string,
  parts: ListedPart[],
): Promise<CatalogPart[]> {
  const priced = await withKitPrices(sql, owner, parts);
  const hours = await catalogHoursForParts(
    (text, params) => sql.query(text, params),
    owner,
    priced.map((part) => ({
      id: part.id,
      partNumber: part.partNumber,
      laborHours: part.laborHours ?? 0,
      engHours: part.engHours ?? 0,
      priceList: part.priceList,
    })),
    { shopFromLabor: true },
  );
  return priced.map((part, index) => ({ ...part, ...hours[index] }));
}

async function withKitPrices(sql: Awaited<ReturnType<typeof getSql>>, owner: string, parts: ListedPart[]): Promise<CatalogPart[]> {
  if (!parts.length) return parts;
  const quoteIds = [...new Set(parts.filter((part) => !part.catalogExplicit).map((part) => part.id))];
  const quotes = quoteIds.length
    ? await quotesForRoots((text, params) => sql.query(text, params), owner, quoteIds)
    : new Map();
  return parts.map((part) => {
    const { catalogExplicit, ...rest } = part;
    if (catalogExplicit) {
      return { ...rest, estimateCost: rest.unitCost, estimateList: rest.listPrice };
    }
    const quote = quotes.get(rest.id);
    if (!quote?.hasMembers) return rest;
    const priced = quoteForEstimate(rest.unitCost, rest.listPrice, quote);
    return {
      ...rest,
      estimateCost: priced.cost,
      estimateList: priced.list,
      priceFlag: priced.flag || undefined,
      rollupCost: quote.cost,
    };
  });
}

export const catalogStats = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const owner = await catalogOwner(context.userId);
    await prepareCatalog(owner);
    const sql = await getSql();
    const rows = await sql.query<{ parts: number; assemblies: number }>(
      `select
         count(*) filter (where coalesce(is_assembly,false) = false)::int as parts,
         count(*) filter (where coalesce(is_assembly,false) = true)::int as assemblies
       from parts where user_id = $1`,
      [owner],
    );
    return {
      parts: Number(rows[0]?.parts ?? 0),
      assemblies: Number(rows[0]?.assemblies ?? 0),
    };
  });

async function assertKnownPartType(owner: string, partType: string) {
  if (!partType) return;
  const problem = partTypeNameError(partType);
  if (problem) throw new Error(problem);
  const sql = await getSql();
  const rows = await sql<{ n: number }>`
    select 1 as n from part_types
    where user_id = ${owner} and name = ${partType} and name <> 'Assembly'
    limit 1
  `;
  if (!rows[0]) throw new Error("That part type is not on this company.");
}

async function assertPartTypeEditor(userId: string) {
  const me = await shopAccessFor(userId);
  if (!canEditPartTypes(me)) throw new Error("You can view parts, but only someone who can edit parts can change types.");
  return me;
}

async function guardPartWrite(userId: string, id: number) {
  const scope = await moduleScopeFor(userId, "estimate");
  if (isOpenScope(scope)) return;
  const sql = await getSql();
  const probe = <T>(text: string, params?: unknown[]) => sql.query<T>(text, params ?? []);
  const hasShop = await cachedColumnExists(probe, "parts", "shop_id");
  const hasOffice = await cachedColumnExists(probe, "parts", "office_id");
  const rows = await sql.query<{ user_id: string; shop_id?: string | null; office_id?: number | null }>(
    `select user_id${hasShop ? ", shop_id" : ""}${hasOffice ? ", office_id" : ""} from parts where id = $1`,
    [id],
  );
  const row = rows[0];
  if (!row) return;
  assertPartWritable(scope, {
    userId: String(row.user_id ?? ""),
    shopId: hasShop ? String(row.shop_id ?? "") : "",
    officeId: hasOffice && row.office_id != null ? Number(row.office_id) : null,
  });
}

async function assertPartEditable(q: CatalogQuery, shopId: string, id: number) {
  const rows = await q<{ catalogs: string }>(`select coalesce(catalogs, '[]') as catalogs from parts where id = $1 and user_id = $2`, [
    id,
    shopId,
  ]);
  const names = catalogNamesFromJson(rows[0]?.catalogs);
  if (!names.length) return;
  const known = await q<{ name: string; retired_at: string | null }>(
    `select name, retired_at from shop_catalogs where shop_id = $1 and name = any($2::text[])`,
    [shopId, names],
  );
  const retired = new Set(known.filter((row) => row.retired_at).map((row) => row.name));
  const active = names.some((name) => !retired.has(name));
  if (!active) throw new Error(CATALOG_RETIRED);
}

const partInput = z.object({
  id: z.number().optional(),
  partNumber: z.string().optional(),
  description: z.string().min(1),
  partType: z.string().optional().default(""),
  manufacturer: z.string().optional(),
  mfgPart: z.string().optional(),
  vendor: z.string().optional(),
  uom: z.string().default("ea"),
  unitCost: z.number(),
  listPrice: z.number().optional(),
  laborHours: z.number().optional(),
  notes: z.string().optional(),
  active: z.boolean().optional(),
  isLocked: z.boolean().optional(),
  catalog: z.string().optional(),
  miscApplies: z.boolean().optional(),
  /** False keeps the stored prices. Notes and type changes use this. */
  touchPrices: z.boolean().optional(),
});

export const upsertPart = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => partInput.parse(input))
  .handler(async ({ context, data }) => {
    const owner = await catalogOwner(context.userId);
    await prepareCatalog(owner);
    const sql = await getSql();
    const partNumber = (data.partNumber ?? "").trim();
    const partType = (data.partType ?? "").trim();
    await assertKnownPartType(owner, partType);
    const uom = data.uom.trim() || "ea";
    const manufacturer = data.manufacturer ?? "";
    const mfgPart = data.mfgPart ?? "";
    const vendor = data.vendor ?? "";
    const notes = data.notes ?? "";
    const listPrice = data.listPrice ?? data.unitCost;
    const laborHours = data.laborHours == null ? null : nonNegativeHours(data.laborHours, "Shop hours");
    const active = data.active ?? true;
    const isLocked = data.isLocked ?? false;
    const catalogName = data.catalog?.trim() || "";
    const db: CatalogQuery = (text, params) => sql.query(text, params);
    if (catalogName) await assertCatalogWritable(db, owner, catalogName);
    if (data.id) {
      await guardPartWrite(context.userId, data.id);
      await assertPartEditable(db, owner, data.id);
      const prior = await sql.query<{ misc_applies: boolean; is_assembly: boolean }>(
        `select coalesce(misc_applies, true) as misc_applies, coalesce(is_assembly, false) as is_assembly
           from parts where id = $1 and user_id = $2 limit 1`,
        [data.id, owner],
      );
      const was = prior[0]?.is_assembly ? prior[0]?.misc_applies === true : prior[0]?.misc_applies !== false;
      const nextFlag = data.miscApplies === undefined ? was : data.miscApplies === true;
      if (data.miscApplies !== undefined && nextFlag !== was) await assertCanEditMiscFlag(context.userId);
      await sql`
        update parts
        set part_number = ${partNumber},
            description = ${data.description.trim()},
            part_type = ${partType},
            section = ${partType},
            manufacturer = ${manufacturer},
            mfg_part = ${mfgPart},
            vendor = ${vendor},
            uom = ${uom},
            unit = ${uom},
            labor_hours = coalesce(${laborHours}, labor_hours),
            notes = ${notes},
            active = ${active},
            is_locked = ${isLocked},
            from_sample = false,
            misc_applies = ${nextFlag}
        where id = ${data.id} and user_id = ${owner}
      `;
      if (data.touchPrices !== false) {
        await applyPartPriceEdit(db, owner, data.id, catalogName, data.unitCost, listPrice);
      }
      if (data.miscApplies !== undefined && nextFlag !== was) {
        const shopId = await shopIdFor(context.userId);
        await writeMiscFlagAudit(db, {
          shopId,
          actorId: context.userId,
          target: "part",
          targetId: data.id,
          oldValue: was,
          newValue: nextFlag,
        });
      }
      await refreshDraftLineMisc(db, owner);
      await noteChange(
        context.userId,
        "part",
        `{who} edited part ${partNumber || data.id}.`,
      );
      return { ok: true as const, id: data.id };
    }
    const createdFlag = data.miscApplies !== false;
    if (data.miscApplies === false) await assertCanEditMiscFlag(context.userId);
    const sharedCost = catalogName ? 0 : data.unitCost;
    const sharedList = catalogName ? 0 : listPrice;
    const officeId = (await partsHaveOfficeColumn(db))
      ? await partOfficeFor(db, { shopId: owner, userId: context.userId })
      : null;
    const inserted = officeId == null
      ? await sql<{ id: number }>`
      insert into parts (
        user_id, part_number, description, part_type, section, manufacturer, mfg_part,
        vendor, uom, unit, unit_cost, list_price, notes, active, is_assembly, is_locked,
        labor_hours, misc_applies
      ) values (
        ${owner}, ${partNumber}, ${data.description.trim()}, ${partType}, ${partType},
        ${manufacturer}, ${mfgPart}, ${vendor}, ${uom}, ${uom}, ${sharedCost}, ${sharedList},
        ${notes}, ${active}, false, ${isLocked}, ${laborHours ?? 0}, ${createdFlag}
      )
      returning id
    `
      : await sql<{ id: number }>`
      insert into parts (
        user_id, part_number, description, part_type, section, manufacturer, mfg_part,
        vendor, uom, unit, unit_cost, list_price, notes, active, is_assembly, is_locked,
        labor_hours, misc_applies, office_id
      ) values (
        ${owner}, ${partNumber}, ${data.description.trim()}, ${partType}, ${partType},
        ${manufacturer}, ${mfgPart}, ${vendor}, ${uom}, ${uom}, ${sharedCost}, ${sharedList},
        ${notes}, ${active}, false, ${isLocked}, ${laborHours ?? 0}, ${createdFlag}, ${officeId}
      )
      returning id
    `;
    const createdId = inserted[0]?.id ?? 0;
    if (catalogName && createdId) await applyPartPriceEdit(db, owner, createdId, catalogName, data.unitCost, listPrice);
    await refreshDraftLineMisc(db, owner);
    if (data.miscApplies === false && createdId) {
      const shopId = await shopIdFor(context.userId);
      await writeMiscFlagAudit(db, {
        shopId,
        actorId: context.userId,
        target: "part",
        targetId: createdId,
        oldValue: null,
        newValue: false,
      });
    }
    await noteChange(
      context.userId,
      "part",
      `{who} added part ${partNumber} to the catalog.`,
    );
    return { ok: true as const, id: createdId };
  });

export const deletePart = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number() }).parse(input))
  .handler(async ({ context, data }) => {
    const owner = await catalogOwner(context.userId);
    await guardPartWrite(context.userId, data.id);
    const sql = await getSql();
    const row = await sql<{ is_assembly: boolean }>`
      select coalesce(is_assembly,false) as is_assembly from parts
      where id = ${data.id} and user_id = ${owner} limit 1
    `;
    if (row[0]?.is_assembly) {
      await sql`delete from assembly_members where user_id = ${owner} and assembly_id = ${data.id}`;
    }
    const db: CatalogQuery = (text, params) => sql.query(text, params);
    await assertPartEditable(db, owner, data.id);
    const named = await sql<{ part_number: string }>`
      select part_number from parts where id = ${data.id} and user_id = ${owner} limit 1
    `;
    await sql`delete from parts where id = ${data.id} and user_id = ${owner}`;
    await noteChange(
      context.userId,
      "part",
      `{who} removed part ${named[0]?.part_number || data.id} from the catalog.`,
    );
    return { ok: true as const };
  });

export const nextAssemblyNumber = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const owner = await catalogOwner(context.userId);
    await prepareCatalog(owner);
    return nextNumber(owner);
  });

export const listAssemblies = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const owner = await catalogOwner(context.userId);
    await prepareCatalog(owner);
    const sql = await getSql();
    const rows = await sql.query<PartRow>(
      `select ${SELECT_PARTS} from parts
       where user_id = $1 and coalesce(is_assembly, false) = true
       order by part_number`,
      [owner],
    );
    const memberMeta = await sql.query<{
      assembly_id: number;
      part_number: string;
    }>(
      `select m.assembly_id, p.part_number
       from assembly_members m
       join parts p on p.id = m.component_id
       where m.user_id = $1
       order by m.id desc`,
      [owner],
    );
    const countBy = new Map<number, number>();
    const previewBy = new Map<number, string[]>();
    for (const r of memberMeta) {
      const aid = Number(r.assembly_id);
      countBy.set(aid, (countBy.get(aid) ?? 0) + 1);
      const preview = previewBy.get(aid) ?? [];
      if (preview.length < 3) {
        preview.push(r.part_number);
        previewBy.set(aid, preview);
      }
    }
    return rows.map((row) => {
      const mapped = mapPart(row);
      const id = Number(row.id);
      return {
        ...mapped,
        components: [],
        rollCost: mapped.unitCost,
        componentCount: countBy.get(id) ?? 0,
        preview: previewBy.get(id) ?? [],
      };
    });
  });

export const getAssembly = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number() }).parse(input))
  .handler(async ({ context, data }) => {
    const owner = await catalogOwner(context.userId);
    await prepareCatalog(owner);
    const detail = await assemblyDetail(owner, data.id);
    const actor = await readMiscFlagActor(context.userId, owner);
    return { ...detail, canEditBlocks: canEditAssemblyBlocks(actor) };
  });

const assemblyInput = z.object({
  id: z.number().optional(),
  description: z.string().min(1),
  notes: z.string().optional(),
  isLocked: z.boolean().optional(),
  catalogs: z.array(z.string()).optional(),
  components: z.array(z.object({ componentId: z.number(), qty: z.number() })),
});

export const saveAssembly = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => assemblyInput.parse(input))
  .handler(async ({ context, data }) => {
    const owner = await catalogOwner(context.userId);
    await prepareCatalog(owner);
    const sql = await getSql();
    const catalogsJson = JSON.stringify(
      [...new Set((data.catalogs ?? []).map((c) => c.trim()).filter(Boolean))],
    );
    for (const c of data.components) {
      if (c.qty <= 0) throw new Error("Qty must be greater than 0");
      const child = await sql<{ is_assembly: boolean; id: number }>`
        select id, coalesce(is_assembly,false) as is_assembly from parts
        where id = ${c.componentId} and user_id = ${owner} limit 1
      `;
      if (!child[0]) throw new Error("Component not in catalog");
      if (child[0].is_assembly) throw new Error("Assemblies cannot contain assemblies");
    }
    let id = data.id;
    if (id) {
      const parent = await sql<{ is_locked: boolean }>`
        select coalesce(is_locked,false) as is_locked from parts
        where id = ${id} and user_id = ${owner} and coalesce(is_assembly,false) = true
        limit 1
      `;
      if (!parent[0]) throw new Error("Assembly not found");
      if (parent[0].is_locked) throw new Error("Assembly is locked. Unlock it first.");
    } else {
      const number = await nextNumber(owner);
      const officeId = (await partsHaveOfficeColumn((text, params) => sql.query(text, params)))
        ? await partOfficeFor((text, params) => sql.query(text, params), { shopId: owner, userId: context.userId })
        : null;
      const inserted = officeId == null
        ? await sql<{ id: number }>`
        insert into parts (
          user_id, part_number, description, part_type, section, manufacturer, mfg_part,
          vendor, uom, unit, unit_cost, list_price, notes, active, is_assembly, is_locked, catalogs, misc_applies
        ) values (
          ${owner}, ${number}, ${data.description.trim()}, 'Assembly', 'Assembly',
          'Assembly', ${number}, 'Internal', 'ea', 'ea', 0, 0, ${data.notes ?? ""},
          true, true, ${data.isLocked ?? false}, ${catalogsJson}, false
        )
        returning id
      `
        : await sql<{ id: number }>`
        insert into parts (
          user_id, part_number, description, part_type, section, manufacturer, mfg_part,
          vendor, uom, unit, unit_cost, list_price, notes, active, is_assembly, is_locked, catalogs, misc_applies, office_id
        ) values (
          ${owner}, ${number}, ${data.description.trim()}, 'Assembly', 'Assembly',
          'Assembly', ${number}, 'Internal', 'ea', 'ea', 0, 0, ${data.notes ?? ""},
          true, true, ${data.isLocked ?? false}, ${catalogsJson}, false, ${officeId}
        )
        returning id
      `;
      id = inserted[0]?.id;
      if (!id) throw new Error("Could not create assembly");
      await noteChange(
        context.userId,
        "assembly",
        `{who} added assembly ${number} to the catalog.`,
      );
    }
    const memberRows = data.components.filter((c) => c.componentId !== id);
    await writeAssemblyMembers(
      (text, params) => sql.query(text, params),
      owner,
      id,
      memberRows.map((row) => ({ componentId: row.componentId, qty: row.qty })),
      false,
    );
    const components = await loadMembers(owner, id);
    const rollCost = components.reduce((s, c) => s + c.qty * c.unitCost, 0);
    await sql.query(
      `update parts
       set unit_cost = $1, list_price = $1, description = $2, notes = $3, catalogs = $4, from_sample = false
       where id = $5 and user_id = $6`,
      [rollCost, data.description.trim(), data.notes ?? "", catalogsJson, id, owner],
    );
    if (data.id) {
      await noteChange(
        context.userId,
        "assembly",
        `{who} updated assembly ${id}.`,
      );
    }
    await refreshDraftLineMisc((text, params) => sql.query(text, params), owner);
    return assemblyDetail(owner, id);
  });

export const deleteAssembly = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number() }).parse(input))
  .handler(async ({ context, data }) => {
    const owner = await catalogOwner(context.userId);
    const sql = await getSql();
    const named = await sql<{ part_number: string; is_locked: boolean }>`
      select part_number, coalesce(is_locked,false) as is_locked from parts
      where id = ${data.id} and user_id = ${owner} and coalesce(is_assembly,false) = true
      limit 1
    `;
    if (!named[0]) throw new Error("Assembly not found");
    if (named[0].is_locked) throw new Error("Unlock the assembly before deleting it.");
    await sql`delete from assembly_members where user_id = ${owner} and assembly_id = ${data.id}`;
    await sql`delete from parts where id = ${data.id} and user_id = ${owner}`;
    await noteChange(
      context.userId,
      "assembly",
      `{who} removed assembly ${named[0].part_number || data.id}.`,
    );
    return { ok: true as const };
  });

export const sampleCatalogStatus = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const owner = await catalogOwner(context.userId);
    await ensureCatalog();
    const me = await shopAccessFor(context.userId);
    const sql = await getSql();
    const rows = await sql.query<{ parts: number; assemblies: number }>(
      `select
         count(*) filter (where coalesce(is_assembly, false) = false)::int as parts,
         count(*) filter (where coalesce(is_assembly, false) = true)::int as assemblies
       from parts
       where user_id = $1 and from_sample`,
      [owner],
    );
    return {
      parts: Number(rows[0]?.parts ?? 0),
      assemblies: Number(rows[0]?.assemblies ?? 0),
      canClear: canClearSampleCatalog(me),
      affected: await affectedUserAssemblies(sql, owner),
    };
  });

export const clearSampleCatalog = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const me = await shopAccessFor(context.userId);
    if (!canClearSampleCatalog(me)) throw new Error(CLEAR_SAMPLE_DENIED);
    const owner = await catalogOwner(context.userId);
    await ensureCatalog();
    const sql = await getSql();
    const removed = await deleteSampleCatalog(sql, owner);
    const kept =
      removed.keptParts > 0
        ? `; kept ${removed.keptParts} part${removed.keptParts === 1 ? "" : "s"} used in shop assemblies`
        : "";
    await noteChange(
      context.userId,
      "part",
      `{who} cleared the sample catalog (${removed.parts} parts, ${removed.assemblies} assemblies${kept}).`,
    );
    return removed;
  });

export const setAssemblyLock = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ id: z.number(), locked: z.boolean() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    await assertCanLock(context.userId);
    const owner = await catalogOwner(context.userId);
    const sql = await getSql();
    const row = await sql<{ part_number: string }>`
      select part_number from parts
      where id = ${data.id} and user_id = ${owner} and coalesce(is_assembly,false) = true
      limit 1
    `;
    if (!row[0]) throw new Error("Assembly not found");
    await sql`
      update parts set is_locked = ${data.locked}, from_sample = false
      where id = ${data.id} and user_id = ${owner}
    `;
    await noteChange(
      context.userId,
      "assembly",
      `{who} ${data.locked ? "locked" : "unlocked"} assembly ${row[0].part_number}.`,
    );
    return assemblyDetail(owner, data.id);
  });

export const createPartType = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ name: z.string() }).parse(input))
  .handler(async ({ context, data }) => {
    await assertPartTypeEditor(context.userId);
    const owner = await catalogOwner(context.userId);
    await prepareCatalog(owner);
    const name = normalizePartTypeName(data.name);
    const problem = partTypeNameError(name);
    if (problem) throw new Error(problem);
    const sql = await getSql();
    const inserted = await sql<{ id: number }>`
      insert into part_types (user_id, name, sort_order)
      select ${owner}, ${name}, coalesce((select max(sort_order) from part_types where user_id = ${owner}), 0) + 1
      where not exists (
        select 1 from part_types where user_id = ${owner} and lower(name) = lower(${name})
      )
      returning id
    `;
    if (!inserted[0]) throw new Error("That type is already on this company.");
    await noteChange(context.userId, "part", `{who} added part type ${name}.`);
    return { ok: true as const, id: Number(inserted[0].id), name };
  });

export const renamePartType = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number(), name: z.string() }).parse(input))
  .handler(async ({ context, data }) => {
    await assertPartTypeEditor(context.userId);
    const owner = await catalogOwner(context.userId);
    await prepareCatalog(owner);
    const name = normalizePartTypeName(data.name);
    const problem = partTypeNameError(name);
    if (problem) throw new Error(problem);
    const sql = await getSql();
    const current = await sql<{ name: string }>`
      select name from part_types
      where id = ${data.id} and user_id = ${owner} and name <> 'Assembly'
      limit 1
    `;
    const previous = current[0]?.name;
    if (!previous) throw new Error("That type was not found.");
    if (previous === name) return { ok: true as const, name };
    const clash = await sql<{ n: number }>`
      select 1 as n from part_types
      where user_id = ${owner} and lower(name) = lower(${name}) and id <> ${data.id}
      limit 1
    `;
    if (clash[0]) throw new Error("That type is already on this company.");
    await sql`
      update part_types set name = ${name}
      where id = ${data.id} and user_id = ${owner}
    `;
    await sql`
      update parts
      set part_type = ${name},
          section = case when section = ${previous} then ${name} else section end
      where user_id = ${owner} and part_type = ${previous}
    `;
    await noteChange(context.userId, "part", `{who} renamed part type ${previous} to ${name}.`);
    return { ok: true as const, name };
  });

export const deletePartType = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number() }).parse(input))
  .handler(async ({ context, data }) => {
    const me = await shopAccessFor(context.userId);
    if (!canDeletePartTypes(me)) throw new Error("Only an Owner or Admin can remove a type.");
    const owner = await catalogOwner(context.userId);
    await prepareCatalog(owner);
    const sql = await getSql();
    const current = await sql<{ name: string }>`
      select name from part_types
      where id = ${data.id} and user_id = ${owner} and name <> 'Assembly'
      limit 1
    `;
    const name = current[0]?.name;
    if (!name) throw new Error("That type was not found.");
    const cleared = await sql<{ id: number }>`
      update parts
      set part_type = '',
          section = case when section = ${name} then '' else section end
      where user_id = ${owner} and part_type = ${name}
      returning id
    `;
    await sql`delete from part_types where id = ${data.id} and user_id = ${owner} and name <> 'Assembly'`;
    await noteChange(context.userId, "part", `{who} removed part type ${name}. Parts that used it are untyped.`);
    return { ok: true as const, unassigned: cleared.length };
  });

async function memberWouldCycle(owner: string, parentId: number, componentId: number): Promise<boolean> {
  if (componentId === parentId) return true;
  const sql = await getSql();
  const rows = await sql.query<{ hit: number }>(
    `with recursive walk(component_id, depth) as (
       select component_id, 1
         from assembly_members
        where user_id = $1 and assembly_id = $2
       union
       select m.component_id, w.depth + 1
         from assembly_members m
         join walk w on m.assembly_id = w.component_id
        where m.user_id = $1 and w.depth < 8
     )
     select 1 as hit from walk where component_id = $3 limit 1`,
    [owner, componentId, parentId],
  );
  return Boolean(rows[0]);
}

/** Sub-parts on a catalog item. Empty, with confirm, makes it a plain item again. */
export const setPartMembers = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      id: z.number(),
      components: z.array(z.object({
        componentId: z.number(),
        qty: z.number(),
        customerSupplied: z.boolean().optional(),
        blockId: z.number().int().nullable().optional(),
        sortOrder: z.number().int().optional(),
      })),
      confirmClear: z.boolean().optional(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const me = await shopAccessFor(context.userId);
    if (!canEditPartTypes(me)) throw new Error("You can view parts, but only someone who can edit parts can change sub-parts.");
    const owner = await catalogOwner(context.userId);
    await prepareCatalog(owner);
    const sql = await getSql();
    const parent = await sql<{ is_locked: boolean; part_number: string }>`
      select coalesce(is_locked, false) as is_locked, part_number from parts
      where id = ${data.id} and user_id = ${owner}
      limit 1
    `;
    if (!parent[0]) throw new Error("Part not found");
    if (parent[0].is_locked) throw new Error("That item is locked. Unlock it first.");
    const components = data.components.filter((row) => row.componentId !== data.id);
    const existing = await sql<{ n: number }>`
      select count(*)::int as n from assembly_members
      where user_id = ${owner} and assembly_id = ${data.id}
    `;
    const had = Number(existing[0]?.n ?? 0);
    if (!components.length && had > 0 && data.confirmClear !== true) {
      throw new Error("Confirm removing the sub-parts. The item stays in the catalog.");
    }
    const blockRows = await sql<{ n: number }>`
      select count(*)::int as n from assembly_blocks
      where user_id = ${owner} and assembly_id = ${data.id}
    `;
    if (Number(blockRows[0]?.n ?? 0) > 0) await assertCanEditAssemblyBlocks(context.userId);
    for (const row of components) {
      if (!(row.qty > 0)) throw new Error("Qty must be greater than 0");
      const child = await sql<{ id: number }>`
        select id from parts where id = ${row.componentId} and user_id = ${owner} limit 1
      `;
      if (!child[0]) throw new Error("Component not in catalog");
      if (await memberWouldCycle(owner, data.id, row.componentId)) {
        throw new Error("That sub-part would loop back to this item.");
      }
    }
    await writeAssemblyMembers(
      (text, params) => sql.query(text, params),
      owner,
      data.id,
      components.map((row) => ({
        componentId: row.componentId,
        qty: row.qty,
        supplied: row.customerSupplied === true,
        blockId: row.blockId ?? null,
        sortOrder: row.sortOrder,
      })),
      true,
    );
    const kit = components.length > 0;
    await sql`
      update parts set is_assembly = ${kit}
      where id = ${data.id} and user_id = ${owner}
    `;
    await noteChange(
      context.userId,
      "part",
      kit
        ? `{who} set sub-parts on ${parent[0].part_number || data.id}.`
        : `{who} cleared sub-parts on ${parent[0].part_number || data.id}.`,
    );
    await refreshDraftLineMisc((text, params) => sql.query(text, params), owner);
    return assemblyDetail(owner, data.id);
  });

type MemberWrite = {
  componentId: number;
  qty: number;
  supplied?: boolean;
  blockId?: number | null;
  sortOrder?: number;
};

function onFlag(value: unknown): boolean {
  return value === true || value === "t" || value === "true";
}

/** Replace the BOM. A new editor row is manual and takes the chosen block. A locked block stays as stored. */
async function writeAssemblyMembers(
  query: CatalogQuery,
  owner: string,
  assemblyId: number,
  rows: readonly MemberWrite[],
  editor: boolean,
): Promise<void> {
  const priorRows = await query<{
    component_id: number;
    block_id: number | null;
    qty: number;
    customer_supplied: boolean;
    manual: boolean;
    sort_order: number;
    locked: boolean;
  }>(
    `select m.component_id, m.block_id, m.qty,
            coalesce(m.customer_supplied, false) as customer_supplied,
            coalesce(m.manual, false) as manual,
            coalesce(m.sort_order, 0) as sort_order,
            coalesce(b.locked, false) as locked
       from assembly_members m
       left join assembly_blocks b on b.id = m.block_id
      where m.user_id = $1 and m.assembly_id = $2`,
    [owner, assemblyId],
  );
  const prior: (PriorMember & { locked: boolean })[] = priorRows.map((row) => ({
    componentId: Number(row.component_id),
    blockId: row.block_id == null ? null : Number(row.block_id),
    qty: Number(row.qty) || 0,
    supplied: onFlag(row.customer_supplied),
    manual: onFlag(row.manual),
    sortOrder: Number(row.sort_order) || 0,
    locked: onFlag(row.locked),
  }));
  const blockRows = editor
    ? await query<{ id: number; name: string; mode: string; locked: boolean }>(
        `select id, name, mode, coalesce(locked, false) as locked
           from assembly_blocks where user_id = $1 and assembly_id = $2 order by id`,
        [owner, assemblyId],
      )
    : [];
  const blocks: MemberBlockChoice[] = blockRows.flatMap((row) => {
    if (row.mode !== "shop" && row.mode !== "zero" && row.mode !== "rate") return [];
    return [{ id: Number(row.id), name: row.name, mode: row.mode, locked: onFlag(row.locked) }];
  });
  const planned = planMemberWrites({ blocks, prior, rows, editor });
  const lockedIds = blocks.filter((block) => block.locked).map((block) => block.id);
  if (editor && lockedBlockTouched(prior, planned, lockedIds)) throw new Error(ASSEMBLY_BLOCK_LOCKED);
  await query(`delete from assembly_members where user_id = $1 and assembly_id = $2`, [owner, assemblyId]);
  for (let i = 0; i < planned.length; i += 70) {
    const chunk = planned.slice(i, i + 70);
    const params: unknown[] = [];
    const tuples = chunk.map((row, idx) => {
      const b = idx * 8;
      params.push(owner, assemblyId, row.componentId, row.qty, row.supplied, row.blockId, row.manual, row.sortOrder);
      return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8})`;
    });
    await query(
      `insert into assembly_members (user_id, assembly_id, component_id, qty, customer_supplied, block_id, manual, sort_order)
       values ${tuples.join(",")}`,
      params,
    );
  }
}
