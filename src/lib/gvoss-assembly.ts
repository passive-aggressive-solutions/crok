/**
 * A GVOSS All Templates row is an assembly.
 * A template sheet keeps the child lines it already has.
 * A single part becomes an assembly of one: qty 1, pointing at the
 * PARTLIST or SpecialPricing part, or a part created for this row.
 * An assembly that already has template members keeps its raw-material
 * price. One with no members takes the GVOSS price. Either way the
 * GVOSS catalog is attached. The plain part is left as a part.
 */
import type { Query } from "./accounting-core.ts";
import { choosePartMatch, partMatchExpr, partMatchKey, type PartCandidate } from "./part-match.ts";
import { stampPartOffice } from "./part-office.ts";
import { attachPartCatalog, catalogNamesFromJson } from "./shop-catalog-core.ts";

export const GVOSS_CATALOG = "GVOSS All Templates";

type Note = (action: "insert" | "update", table: string, id: string, before?: Record<string, unknown>) => Promise<void>;

export type GvossRow = {
  partNumber: string;
  description: string;
  price: number;
  hours: number;
  manufacturer: string;
  vendor: string;
};

function on(value: unknown): boolean {
  return value === true || value === "t" || value === "true";
}

function close(a: number, b: number): boolean {
  return Math.abs(a - b) <= 0.0001;
}

async function plainCandidates(q: Query, shopId: string, partNumber: string): Promise<PartCandidate[]> {
  const rows = await q<{
    id: number;
    part_number: string;
    manufacturer: string;
    unit_cost: number;
    list_price: number;
    is_assembly: boolean;
    active: boolean;
  }>(
    `select id, part_number, coalesce(manufacturer, '') as manufacturer, unit_cost,
            coalesce(list_price, 0) as list_price, coalesce(is_assembly, false) as is_assembly,
            coalesce(active, true) as active
     from parts
     where user_id = $1 and ${partMatchExpr("part_number")} = ${partMatchExpr("$2")}`,
    [shopId, partNumber],
  );
  return rows.map((item) => ({
    id: Number(item.id),
    partNumber: item.part_number,
    manufacturer: item.manufacturer ?? "",
    unitCost: Number(item.unit_cost) || 0,
    listPrice: Number(item.list_price) || 0,
    isAssembly: item.is_assembly === true || String(item.is_assembly) === "t",
    active: item.active === true || String(item.active) === "t",
  }));
}

/** Point this kit's dashed zero twin at the priced part. A second copy of the keeper is dropped. */
export async function relinkKitMembers(q: Query, shopId: string, assemblyId: number, keeperId: number, partNumber: string): Promise<void> {
  if (!partMatchKey(partNumber) || !assemblyId || !keeperId) return;
  await q(
    `update assembly_members m
     set component_id = $3
     from parts c
     where m.user_id = $1 and m.assembly_id = $2 and c.id = m.component_id and c.user_id = m.user_id
       and ${partMatchExpr("c.part_number")} = ${partMatchExpr("$4")}
       and m.component_id <> $3`,
    [shopId, assemblyId, keeperId, partNumber],
  );
  await q(
    `delete from assembly_members a
     using assembly_members b
     where a.user_id = $1 and b.user_id = $1
       and a.assembly_id = $2 and b.assembly_id = $2
       and a.component_id = b.component_id
       and a.id > b.id`,
    [shopId, assemblyId],
  );
}

export async function ensureGvossAssembly(q: Query, shopId: string, row: GvossRow, note?: Note): Promise<number> {
  const pn = row.partNumber.trim().slice(0, 120);
  if (!pn) return 0;
  const price = Number.isFinite(row.price) ? row.price : 0;
  const hours = Number.isFinite(row.hours) && row.hours > 0 ? row.hours : 0;
  const description = (row.description || pn).slice(0, 500);
  const candidates = await plainCandidates(q, shopId, pn);
  const chosen = choosePartMatch(candidates, { partNumber: pn, manufacturer: row.manufacturer });
  if (chosen.status === "ambiguous") return 0;
  const found = await q<{ id: number; is_assembly: boolean; part_number: string }>(
    `select id, coalesce(is_assembly, false) as is_assembly, part_number
     from parts
     where user_id = $1 and lower(part_number) = lower($2)
     order by coalesce(is_assembly, false), id`,
    [shopId, pn],
  );
  let material = chosen.status === "one"
    ? { id: chosen.part.id, is_assembly: false, part_number: chosen.part.partNumber }
    : found.find((item) => !on(item.is_assembly));
  let assembly = found.find((item) => on(item.is_assembly));
  const canon = pn;
  const existingMembers = assembly
    ? await q<{ n: number }>(
        `select count(*)::int as n from assembly_members where assembly_id = $1 and user_id = $2`,
        [assembly.id, shopId],
      )
    : [{ n: 0 }];
  const hasLines = Number(existingMembers[0]?.n) > 0;
  if (!material && !hasLines) {
    const inserted = await q<{ id: number }>(
      `insert into parts (
         user_id, part_number, description, part_type, section, manufacturer, vendor, uom, unit,
         unit_cost, list_price, notes, active, is_assembly, labor_hours, source_format, catalogs
       ) values (
         $1, $2, $3, crok_guess_part_type($2, $3, $4, ''), crok_guess_part_type($2, $3, $4, ''), $4, $5, 'ea', 'ea',
         $6, $6, '', true, false, $7, 'estimating', '[]'
       ) returning id`,
      [shopId, canon, description, row.manufacturer.slice(0, 200), row.vendor.slice(0, 200), price, hours],
    );
    const id = Number(inserted[0].id);
    await stampPartOffice(q, id, shopId);
    await note?.("insert", "parts", String(id));
    material = { id, is_assembly: false, part_number: canon };
  }
  if (!assembly) {
    const inserted = await q<{ id: number }>(
      `insert into parts (
         user_id, part_number, description, part_type, section, manufacturer, vendor, uom, unit,
         unit_cost, list_price, notes, active, is_assembly, labor_hours, source_format, catalogs
       ) values (
         $1, $2, $3, 'Assembly', 'Assembly', 'Assembly', 'Internal', 'ea', 'ea',
         $4, $4, '', true, true, $5, 'estimating', $6
       ) returning id`,
      [shopId, canon, description, price, hours, JSON.stringify([GVOSS_CATALOG])],
    );
    const id = Number(inserted[0].id);
    await stampPartOffice(q, id, shopId);
    await note?.("insert", "parts", String(id));
    assembly = { id, is_assembly: true, part_number: canon };
  } else if (!hasLines) {
    const prior = await q<Record<string, unknown>>(
      `select description, unit_cost, list_price, labor_hours, coalesce(is_assembly, false) as is_assembly, catalogs
       from parts where id = $1 and user_id = $2`,
      [assembly.id, shopId],
    );
    const before = prior[0] ?? {};
    const names = catalogNamesFromJson(before.catalogs);
    const storedCost = Number(before.unit_cost) || 0;
    const nextCost = price > 0 ? price : storedCost;
    const same = names.includes(GVOSS_CATALOG) && close(storedCost, nextCost);
    if (!same && price > 0) await note?.("update", "parts", String(assembly.id), before);
    if (price > 0) {
      await q(
        `update parts set unit_cost = $3, list_price = $3, is_assembly = true where id = $1 and user_id = $2`,
        [assembly.id, shopId, price],
      );
    }
  }
  const tag = price > 0 ? price : 0;
  await attachPartCatalog(q, shopId, assembly.id, GVOSS_CATALOG, tag, tag);
  if (material && material.id !== assembly.id) await relinkKitMembers(q, shopId, assembly.id, material.id, pn);
  const linked = await q<{ n: number }>(
    `select count(*)::int as n from assembly_members where assembly_id = $1 and user_id = $2`,
    [assembly.id, shopId],
  );
  if (Number(linked[0]?.n) === 0 && material && material.id !== assembly.id) {
    const member = await q<{ id: number }>(
      `insert into assembly_members (user_id, assembly_id, component_id, qty, source_format, customer_supplied, group_label)
       values ($1, $2, $3, 1, 'estimating', false, '') returning id`,
      [shopId, assembly.id, material.id],
    );
    await note?.("insert", "assembly_members", String(member[0].id));
  }
  return assembly.id;
}
