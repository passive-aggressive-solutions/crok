/**
 * Retire a plain duplicate and point kit members at the keeper.
 * The duplicate stays in the catalog, inactive. Nothing is hard-deleted.
 */
import type { Query } from "./accounting-core.ts";
import { choosePartMatch, partMatchKey, type PartCandidate } from "./part-match.ts";

export async function mergePlainDuplicate(q: Query, shopId: string, keeperId: number, duplicateId: number): Promise<void> {
  if (!(keeperId > 0) || !(duplicateId > 0) || keeperId === duplicateId) {
    throw new Error("Pick the part to keep and a different duplicate.");
  }
  const rows = await q<{
    id: number;
    part_number: string;
    manufacturer: string;
    unit_cost: number;
    list_price: number;
    is_assembly: boolean;
    active: boolean;
    notes: string;
  }>(
    `select id, part_number, coalesce(manufacturer, '') as manufacturer, unit_cost,
            coalesce(list_price, 0) as list_price, coalesce(is_assembly, false) as is_assembly,
            coalesce(active, true) as active, coalesce(notes, '') as notes
     from parts where user_id = $1 and id = any($2::int[])`,
    [shopId, [keeperId, duplicateId]],
  );
  const candidates: PartCandidate[] = rows.map((row) => ({
    id: Number(row.id),
    partNumber: row.part_number,
    manufacturer: row.manufacturer ?? "",
    unitCost: Number(row.unit_cost) || 0,
    listPrice: Number(row.list_price) || 0,
    isAssembly: row.is_assembly === true || String(row.is_assembly) === "t",
    active: row.active === true || String(row.active) === "t",
  }));
  const keeper = candidates.find((row) => row.id === keeperId);
  const duplicate = candidates.find((row) => row.id === duplicateId);
  if (!keeper || !duplicate) throw new Error("Those parts are not on this catalog.");
  if (keeper.isAssembly || duplicate.isAssembly) throw new Error("Merge plain parts. A kit stays a kit.");
  if (partMatchKey(keeper.partNumber) !== partMatchKey(duplicate.partNumber)) {
    throw new Error("Those part numbers are not the same after dashes and spaces are removed.");
  }
  const chosen = choosePartMatch(candidates, { partNumber: keeper.partNumber, manufacturer: keeper.manufacturer });
  if (chosen.status === "one" && chosen.part.id !== keeperId && (chosen.part.unitCost > 0 || keeper.unitCost === 0)) {
    throw new Error(`Keep ${chosen.part.partNumber}. It is the priced match.`);
  }
  const kits = await q<{ n: number }>(
    `select count(*)::int as n from assembly_members where user_id = $1 and assembly_id = $2`,
    [shopId, duplicateId],
  );
  if (Number(kits[0]?.n) > 0) throw new Error("That duplicate is a kit. Clear its sub-parts before merging it.");
  await q(
    `update assembly_members set component_id = $3 where user_id = $1 and component_id = $2`,
    [shopId, duplicateId, keeperId],
  );
  await q(
    `delete from assembly_members where user_id = $1 and assembly_id = component_id`,
    [shopId],
  );
  await q(
    `delete from catalog_prices d
     using catalog_prices k
     where d.shop_id = $1 and k.shop_id = $1 and d.part_id = $2 and k.part_id = $3 and d.catalog_name = k.catalog_name`,
    [shopId, duplicateId, keeperId],
  );
  await q(`update catalog_prices set part_id = $3 where shop_id = $1 and part_id = $2`, [shopId, duplicateId, keeperId]);
  await q(
    `delete from part_hours d
     using part_hours k
     where d.company_id = $1 and k.company_id = $1 and d.part_id = $2 and k.part_id = $3 and d.hour_type_id = k.hour_type_id`,
    [shopId, duplicateId, keeperId],
  );
  await q(`update part_hours set part_id = $3 where company_id = $1 and part_id = $2`, [shopId, duplicateId, keeperId]);
  await q(`update customer_part_prices set part_id = $3 where shop_id = $1 and part_id = $2`, [shopId, duplicateId, keeperId]);
  await q(`update job_materials set part_id = $2 where part_id = $1`, [duplicateId, keeperId]);
  await q(`update job_materials set source_member_part_id = $2 where source_member_part_id = $1`, [duplicateId, keeperId]);
  const note = `Retired as a duplicate of ${keeper.partNumber}.`;
  await q(
    `update parts
     set active = false,
         notes = case when notes like '%' || $3 || '%' then notes else left(btrim(notes || ' ' || $3), 4000) end
     where id = $2 and user_id = $1`,
    [shopId, duplicateId, note],
  );
}
