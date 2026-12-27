import { priceAssemblyBlocks, type BlockMode } from "./assembly-block-core.ts";
import { lineMiscFromCatalog, type LineMiscDecision, type MiscChild } from "./misc-flag-core.ts";
import { groupOf } from "./sections.ts";

type CatalogMatch = { isAssembly: boolean; flag?: boolean };

/**
 * A new Material line copies the catalog flag.
 * An in-house assembly does not copy its own flag: the children decide.
 * This helper is the non-assembly match. Assemblies use lineMiscFromCatalog.
 */
export function miscAppliesForCatalogLine(input: {
  section: string;
  matches: readonly CatalogMatch[];
}): boolean {
  if (groupOf(input.section) !== "Material") return false;
  if (!input.matches.length) return false;
  if (input.matches.some((row) => row.isAssembly)) return false;
  if (input.matches.some((row) => row.flag === false)) return false;
  return true;
}

type MiscQuery = <T>(text: string, params?: unknown[]) => Promise<T[]>;

type PartHit = { id: number; is_assembly: boolean; misc_applies: boolean };

/**
 * Look up the shop catalog and decide the line flag and the MISC base.
 * An assembly with blocks stores the shop-mode children's cost.
 * An assembly with no blocks stores the misc-applies share of the line unit price.
 */
export async function catalogLineMisc(
  query: MiscQuery,
  shopId: string,
  section: string,
  partNumber: string,
  partId?: number | null,
  unitCost?: number,
  shopPct?: number,
): Promise<LineMiscDecision> {
  const part = partNumber.trim();
  let hit: PartHit | undefined;
  if (partId != null && partId > 0) {
    const rows = await query<PartHit>(
      `select id,
              coalesce(is_assembly, false) as is_assembly,
              coalesce(misc_applies, true) as misc_applies
         from parts
        where user_id = $1 and id = $2
        limit 1`,
      [shopId, partId],
    );
    hit = rows[0];
  } else if (part) {
    const rows = await query<PartHit>(
      `select id,
              coalesce(is_assembly, false) as is_assembly,
              coalesce(misc_applies, true) as misc_applies
         from parts
        where user_id = $1 and lower(btrim(part_number)) = lower($2)
        order by (
          select count(*) from assembly_members m
           where m.user_id = parts.user_id and m.assembly_id = parts.id
        ) desc, id
        limit 1`,
      [shopId, part],
    );
    hit = rows[0];
  }
  if (!hit) return lineMiscFromCatalog({ section, isAssembly: false, flag: false });
  if (!hit.is_assembly) {
    return lineMiscFromCatalog({ section, isAssembly: false, flag: hit.misc_applies === true });
  }
  if (!(Number(unitCost) > 0)) {
    const flags = await query<{ qty: number; misc_applies: boolean; customer_supplied: boolean }>(
      `select m.qty,
              coalesce(p.misc_applies, true) as misc_applies,
              coalesce(m.customer_supplied, false) as customer_supplied
         from assembly_members m
         join parts p on p.id = m.component_id
        where m.user_id = $1 and m.assembly_id = $2`,
      [shopId, hit.id],
    );
    return lineMiscFromCatalog({
      section,
      isAssembly: true,
      flag: false,
      unitCost,
      children: flags.map((row) => ({
        qty: Number(row.qty) || 0,
        unitCost: 0,
        miscApplies: row.misc_applies === true,
        supplied: row.customer_supplied === true,
      })),
    });
  }
  const blockTable = await query<{ ok: string | null }>(`select to_regclass('public.assembly_blocks')::text as ok`);
  const children = blockTable[0]?.ok
    ? await query<{
        qty: number;
        unit_cost: number;
        misc_applies: boolean;
        customer_supplied: boolean;
        block_id: number | null;
        block_mode: string | null;
        block_pct: number | null;
      }>(
        `select m.qty, p.unit_cost,
                coalesce(p.misc_applies, true) as misc_applies,
                coalesce(m.customer_supplied, false) as customer_supplied,
                b.id as block_id, b.mode as block_mode, b.misc_pct as block_pct
           from assembly_members m
           join parts p on p.id = m.component_id
           left join assembly_blocks b on b.id = m.block_id
          where m.user_id = $1 and m.assembly_id = $2`,
        [shopId, hit.id],
      )
    : (
        await query<{
          qty: number;
          unit_cost: number;
          misc_applies: boolean;
          customer_supplied: boolean;
        }>(
          `select m.qty, p.unit_cost,
                  coalesce(p.misc_applies, true) as misc_applies,
                  coalesce(m.customer_supplied, false) as customer_supplied
             from assembly_members m
             join parts p on p.id = m.component_id
            where m.user_id = $1 and m.assembly_id = $2`,
          [shopId, hit.id],
        )
      ).map((row) => ({ ...row, block_id: null, block_mode: null, block_pct: null }));
  const members: MiscChild[] = children.map((row) => ({
    qty: Number(row.qty) || 0,
    unitCost: Number(row.unit_cost) || 0,
    miscApplies: row.misc_applies === true,
    supplied: row.customer_supplied === true,
  }));
  if (!children.some((row) => row.block_id != null)) {
    return lineMiscFromCatalog({ section, isAssembly: true, flag: false, unitCost, children: members });
  }
  if (groupOf(section) !== "Material") return { applies: false, base: null };
  const seen = new Set<string>();
  const blocks: { key: string; mode: BlockMode; pct: number | null }[] = [];
  for (const row of children) {
    if (row.block_id == null) continue;
    const key = String(row.block_id);
    if (seen.has(key)) continue;
    seen.add(key);
    const mode: BlockMode = row.block_mode === "zero" || row.block_mode === "rate" ? row.block_mode : "shop";
    blocks.push({ key, mode, pct: row.block_pct == null ? null : Number(row.block_pct) });
  }
  const priced = priceAssemblyBlocks({
    unitCost: Number(unitCost) || 0,
    qty: 1,
    shopPct: Number(shopPct) || 0,
    children: children.map((row) => ({
      qty: Number(row.qty) || 0,
      unitCost: Number(row.unit_cost) || 0,
      supplied: row.customer_supplied === true,
      miscApplies: row.misc_applies === true,
      blockKey: row.block_id == null ? null : String(row.block_id),
    })),
    blocks,
  });
  return { applies: priced.applies, base: priced.perUnit };
}
