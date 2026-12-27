import { csvNum } from "./csv.ts";
import { DEMO_SHOP_ID } from "./demo/demo-core.ts";
import { SAMPLE_SHOP_IDS } from "./shop-seat.ts";

/**
 * Sample and demo shops are the only ones that may receive the built-in
 * materials file. A real shop id is never one of these.
 */
export function isSampleOrDemoShop(shopId: string): boolean {
  if (shopId === DEMO_SHOP_ID) return true;
  return (SAMPLE_SHOP_IDS as readonly string[]).includes(shopId);
}

export type SampleCatalogState = "loaded" | "cleared" | null;

/**
 * Whether the built-in file may be inserted.
 * Real shops never load it. A sample shop loads it once, while it is still empty.
 * Clearing, or any existing parts, means leave the catalog alone.
 */
export function catalogSeedPlan(
  shopId: string,
  partCount: number,
  state: SampleCatalogState,
): "load" | "skip" {
  if (!isSampleOrDemoShop(shopId)) return "skip";
  if (state === "cleared" || state === "loaded") return "skip";
  if (partCount > 0) return "skip";
  return "load";
}

export function readSampleState(raw: string | null | undefined): SampleCatalogState {
  if (raw === "loaded" || raw === "cleared") return raw;
  return null;
}

/** Owner only. An admin cannot clear the sample file. */
export function canClearSampleCatalog(me: { isOwner: boolean }): boolean {
  return me.isOwner;
}

export const CLEAR_SAMPLE_DENIED = "Only the owner can clear the sample catalog.";

/** Shops that may hold the bundled materials file. Real shops are never in this list. */
export function sampleCatalogShopIds(): readonly string[] {
  return [...SAMPLE_SHOP_IDS, DEMO_SHOP_ID];
}

/** The Clear button stays up while any sample part or assembly is still in the catalog. */
export function sampleClearVisible(
  info: { canClear: boolean; parts: number; assemblies: number } | null | undefined,
): boolean {
  if (!info?.canClear) return false;
  return info.parts + info.assemblies > 0;
}

/** One bundled material row, in the shape the importer stores. */
export type BundledMaterialMatch = {
  partNumber: string;
  description: string;
  unitCost: string;
  listPrice: string;
  notes: string;
};

function cents(raw: string | undefined): string {
  const t = String(raw ?? "").trim();
  if (/^-?\d+(\.\d{1,2})?$/.test(t)) {
    const neg = t.startsWith("-");
    const [w, f = ""] = t.replace("-", "").split(".");
    return `${neg ? "-" : ""}${w}.${f.padEnd(2, "0")}`;
  }
  const n = csvNum(t);
  return (Math.round((n + Number.EPSILON) * 100) / 100).toFixed(2);
}

/**
 * Identity of a bundled material row: part number, description, and the prices
 * and notes the file shipped with. A person who changed any of those no longer matches.
 */
export function bundledMaterialMatch(row: Record<string, string>): BundledMaterialMatch {
  const partNumber = (row.part_number ?? "").trim();
  const description = (row.description ?? "").trim() || partNumber || "Part";
  const unitCost = cents(row.unit_cost);
  const listPrice = csvNum(row.list_price) ? cents(row.list_price) : unitCost;
  return { partNumber, description, unitCost, listPrice, notes: row.notes ?? "" };
}


type Queryable = {
  query: <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;
};

export type SampleClearResult = {
  /** Sample parts actually removed. */
  parts: number;
  /** Sample assemblies actually removed. */
  assemblies: number;
  /** Sample parts a shop assembly uses. They stay, and are no longer marked sample. */
  keptParts: number;
  /** Shop assemblies that use a sample part, by name. */
  affected: string[];
};

const AFFECTED_ASSEMBLIES_SQL = `
  select distinct a.description as name
  from parts a
  join assembly_members m on m.assembly_id = a.id and m.user_id = a.user_id
  join parts c on c.id = m.component_id and c.user_id = a.user_id
  where a.user_id = $1
    and coalesce(a.is_assembly, false) = true
    and coalesce(a.from_sample, false) = false
    and coalesce(c.from_sample, false) = true
  order by a.description
`;

/** Shop assemblies (not from the sample file) that contain a sample part. */
export async function affectedUserAssemblies(sql: Queryable, shopId: string): Promise<string[]> {
  const rows = await sql.query<{ name: string }>(AFFECTED_ASSEMBLIES_SQL, [shopId]);
  return rows.map((r) => String(r.name || "").trim()).filter(Boolean);
}

/**
 * Confirm copy for Clear sample catalog.
 * Names and the count of shop assemblies that use sample parts, and the fact
 * those parts stay in the catalog unmarked.
 */
export function sampleClearConfirm(affected: readonly string[]): string {
  const base = "Remove the sample parts and assemblies? Parts and assemblies your shop added stay.";
  const names = affected.map((n) => n.trim()).filter(Boolean);
  if (!names.length) return base;
  const n = names.length;
  const verb = n === 1 ? "uses" : "use";
  return `${base} ${n} of your assemblies (${names.join(", ")}) ${verb} sample parts. Those parts stay in the catalog and are no longer marked as sample.`;
}

/**
 * Removes sample-file rows for one shop. Parts the shop added stay.
 * A sample part used inside a shop assembly stays too, and loses the sample flag,
 * so the assembly is not emptied.
 */
export async function deleteSampleCatalog(sql: Queryable, shopId: string): Promise<SampleClearResult> {
  const affected = await affectedUserAssemblies(sql, shopId);
  const before = await sql.query<{ parts: number; assemblies: number }>(
    `select
       count(*) filter (where coalesce(is_assembly, false) = false)::int as parts,
       count(*) filter (where coalesce(is_assembly, false) = true)::int as assemblies
     from parts
     where user_id = $1 and from_sample`,
    [shopId],
  );
  const kept = await sql.query<{ id: number; is_assembly: boolean }>(
    `with recursive keep as (
       select c.id
         from assembly_members m
         join parts a on a.id = m.assembly_id and a.user_id = m.user_id
         join parts c on c.id = m.component_id and c.user_id = m.user_id
        where m.user_id = $1
          and coalesce(a.is_assembly, false) = true
          and coalesce(a.from_sample, false) = false
          and coalesce(c.from_sample, false) = true
       union
       select c.id
         from assembly_members m
         join keep k on k.id = m.assembly_id
         join parts c on c.id = m.component_id and c.user_id = m.user_id
        where m.user_id = $1
          and coalesce(c.from_sample, false) = true
     )
     select p.id, coalesce(p.is_assembly, false) as is_assembly
       from parts p
       join keep k on k.id = p.id
      where p.user_id = $1`,
    [shopId],
  );
  const isAsm = (v: unknown) => v === true || v === "t" || v === "true";
  const keepIds = kept.map((r) => Number(r.id)).filter((id) => Number.isInteger(id));
  const keptParts = kept.filter((r) => !isAsm(r.is_assembly)).length;
  const keptAssemblies = kept.length - keptParts;
  if (keepIds.length) {
    const slots = keepIds.map((_, i) => `$${i + 2}`).join(",");
    await sql.query(`update parts set from_sample = false where user_id = $1 and id in (${slots})`, [
      shopId,
      ...keepIds,
    ]);
  }
  await sql.query(
    `delete from assembly_members m
     using parts p
     where p.user_id = $1 and p.from_sample
       and (m.assembly_id = p.id or m.component_id = p.id)`,
    [shopId],
  );
  await sql.query(`delete from parts where user_id = $1 and from_sample`, [shopId]);
  await sql.query(
    `insert into catalog_sample_state (shop_id, state) values ($1, 'cleared')
     on conflict (shop_id) do update set state = 'cleared', at = now()`,
    [shopId],
  );
  return {
    parts: Math.max(0, Number(before[0]?.parts ?? 0) - keptParts),
    assemblies: Math.max(0, Number(before[0]?.assemblies ?? 0) - keptAssemblies),
    keptParts,
    affected,
  };
}
