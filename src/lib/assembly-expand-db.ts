/**
 * Assembly children on an estimate line, and the catalog MISC write those
 * children share with every draft. Published lines are not in the refresh.
 */
import { insertMiscFlagAudit } from "./misc-flag-core.ts";
import { refreshDraftLineMisc, setCatalogPartMisc } from "./misc-live.ts";
import type { AssemblyMemberView } from "./assembly-expand-core.ts";

type Query = <T>(text: string, params?: unknown[]) => Promise<T[]>;

const RANKED = `
with ranked as (
  select p.id as part_id,
         row_number() over (
           order by (
             select count(*) from assembly_members m
              where m.user_id = p.user_id and m.assembly_id = p.id
           ) desc, p.id
         ) as rn
    from parts p
   where p.user_id = $1
     and lower(btrim(p.part_number)) = lower(btrim($2))
     and coalesce(p.is_assembly, false)
)`;

export async function assemblyPartNumbers(
  query: Query,
  partsUserId: string,
  lineUserId: string,
  projectId: number,
): Promise<string[]> {
  const rows = await query<{ part_number: string }>(
    `select distinct li.part_number
       from line_items li
       join parts p
         on p.user_id = $1
        and lower(btrim(p.part_number)) = lower(btrim(li.part_number))
        and coalesce(p.is_assembly, false)
       join assembly_members m on m.user_id = p.user_id and m.assembly_id = p.id
      where li.user_id = $2 and li.project_id = $3
        and btrim(coalesce(li.part_number, '')) <> ''`,
    [partsUserId, lineUserId, projectId],
  );
  return rows.map((row) => row.part_number);
}

export async function readLineAssembly(query: Query, shopId: string, partNumber: string): Promise<AssemblyMemberView[]> {
  const rows = await query<{
    part_id: number;
    part_number: string;
    description: string;
    qty: number;
    unit_cost: number;
    misc_applies: boolean;
    customer_supplied: boolean;
    block_id: number | null;
    block_name: string | null;
    block_mode: string | null;
    block_pct: number | null;
  }>(
    `${RANKED}
     select ch.id as part_id, ch.part_number, ch.description, m.qty, ch.unit_cost,
            coalesce(ch.misc_applies, true) as misc_applies,
            coalesce(m.customer_supplied, false) as customer_supplied,
            b.id as block_id, b.name as block_name, b.mode as block_mode, b.misc_pct as block_pct
       from ranked r
       join assembly_members m on m.assembly_id = r.part_id
       join parts ch on ch.id = m.component_id
       left join assembly_blocks b on b.id = m.block_id
      where r.rn = 1
      order by m.id`,
    [shopId, partNumber],
  );
  return rows.map((row) => ({
    partId: Number(row.part_id),
    partNumber: row.part_number,
    description: row.description,
    memberQty: Number(row.qty) || 0,
    unitCost: Number(row.unit_cost) || 0,
    miscApplies: row.misc_applies === true,
    supplied: row.customer_supplied === true,
    blockId: row.block_id == null ? null : Number(row.block_id),
    blockName: row.block_name ?? "",
    blockMode: row.block_mode === "zero" || row.block_mode === "rate" || row.block_mode === "shop" ? row.block_mode : null,
    blockPct: row.block_pct == null ? null : Number(row.block_pct),
  }));
}

export async function childOnLineAssembly(
  query: Query,
  partsUserId: string,
  lineUserId: string,
  projectId: number,
  lineId: number,
  partId: number,
): Promise<boolean> {
  const rows = await query<{ ok: number }>(
    `with ranked as (
       select p.id as part_id,
              row_number() over (
                order by (
                  select count(*) from assembly_members m
                   where m.user_id = p.user_id and m.assembly_id = p.id
                ) desc, p.id
              ) as rn
         from line_items li
         join parts p
           on p.user_id = $1
          and lower(btrim(p.part_number)) = lower(btrim(li.part_number))
          and coalesce(p.is_assembly, false)
        where li.user_id = $2 and li.project_id = $3 and li.id = $4
     )
     select 1 as ok
       from ranked r
       join assembly_members m on m.assembly_id = r.part_id and m.component_id = $5
      where r.rn = 1
      limit 1`,
    [partsUserId, lineUserId, projectId, lineId, partId],
  );
  return Boolean(rows[0]);
}

/** Catalog flag, audit row, then every draft line. A held estimate is not in the refresh. */
export async function commitAssemblyChildMisc(
  query: Query,
  input: { shopId: string; actorId: string; partId: number; applies: boolean },
): Promise<{ oldValue: boolean; changed: boolean }> {
  const rows = await query<{ misc_applies: boolean }>(
    `select coalesce(misc_applies, true) as misc_applies from parts where id = $1 and user_id = $2`,
    [input.partId, input.shopId],
  );
  const row = rows[0];
  if (!row) throw new Error("Part not found");
  const oldValue = row.misc_applies === true;
  if (oldValue === input.applies) return { oldValue, changed: false };
  await setCatalogPartMisc(query, input.shopId, input.partId, input.applies);
  await insertMiscFlagAudit(query, {
    shopId: input.shopId,
    actorId: input.actorId,
    target: "part",
    targetId: input.partId,
    oldValue,
    newValue: input.applies,
  });
  await refreshDraftLineMisc(query, input.shopId);
  return { oldValue, changed: true };
}
