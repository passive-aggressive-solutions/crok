/**
 * Unpublished estimates read the catalog and the shop money settings live.
 * A published or accepted estimate, its snapshot, and a job copy stay as stored.
 */
import { cachedColumnExists, cachedColumnSet } from "./schema-probe.ts";

type Query = <T>(text: string, params?: unknown[]) => Promise<T[]>;

const MONEY_COLUMNS = [
  "overhead_pct",
  "profit_pct",
  "tax_pct",
  "tax_exempt",
  "misc_pct",
  "overhead_mode",
  "overhead_amount",
  "profit_mode",
  "profit_amount",
  "labor_basis",
  "labor_profit_pct",
  "material_profit_pct",
  "tax_material",
  "tax_labor",
] as const;

export type DraftAdminMoney = {
  overhead_pct: number;
  profit_pct: number;
  tax_pct: number;
  tax_exempt: boolean;
  misc_pct: number;
  overhead_mode: string;
  overhead_amount: number;
  profit_mode: string;
  profit_amount: number;
  labor_basis: string;
  labor_profit_pct: number | null;
  material_profit_pct: number | null;
  tax_material: boolean;
  tax_labor: boolean;
};

const REFRESH_SQL = `
with ranked as (
  select li.id as line_id,
         p.id as part_id,
         coalesce(p.is_assembly, false) as is_assembly,
         coalesce(p.misc_applies, true) as misc_applies,
         row_number() over (
           partition by li.id
           order by (
             select count(*) from assembly_members m
              where m.user_id = p.user_id and m.assembly_id = p.id
           ) desc, p.id
         ) as rn
    from line_items li
    join projects pr on pr.id = li.project_id
    join parts p
      on p.user_id = li.user_id
     and lower(btrim(p.part_number)) = lower(btrim(li.part_number))
   where pr.user_id = $1
     and pr.status = 'estimate'
     and pr.bid_state = 'draft'
     and ($2::int is null or pr.id = $2)
     and btrim(coalesce(li.part_number, '')) <> ''
     and (li.section = 'Material' or li.section like 'Material %')
),
chosen as (
  select line_id, part_id, is_assembly, misc_applies from ranked where rn = 1
),
child_base as (
  select c.line_id,
         coalesce(bool_or(
           coalesce(ch.misc_applies, true) and not coalesce(m.customer_supplied, false)
         ), false) as any_on,
         coalesce(sum(
           case when not coalesce(m.customer_supplied, false) then m.qty * ch.unit_cost else 0 end
         ), 0) as all_ext,
         coalesce(sum(
           case
             when coalesce(ch.misc_applies, true) and not coalesce(m.customer_supplied, false)
             then m.qty * ch.unit_cost
             else 0
           end
         ), 0) as misc_ext
    from chosen c
    join assembly_members m on m.assembly_id = c.part_id
    join parts ch on ch.id = m.component_id
   where c.is_assembly
   group by c.line_id
)
update line_items li
   set misc_applies = case when c.is_assembly then coalesce(b.any_on, false) else c.misc_applies end,
       misc_base = case
         when not c.is_assembly then null
         when coalesce(b.any_on, false) and coalesce(b.all_ext, 0) > 0 and li.unit_cost > 0
           then least(li.unit_cost, li.unit_cost * least(1, b.misc_ext / b.all_ext))
         else 0
       end
  from chosen c
  left join child_base b on b.line_id = c.line_id
 where li.id = c.line_id
 returning li.id
`;

async function hasColumn(query: Query, table: string, column: string): Promise<boolean> {
  return cachedColumnExists(query, table, column);
}

/** A catalog part's MISC flag. The line handler stays free of a parts write. */
export async function setCatalogPartMisc(query: Query, shopId: string, partId: number, applies: boolean): Promise<void> {
  await query(`update parts set misc_applies = $3 where id = $1 and user_id = $2`, [partId, shopId, applies]);
}

/** Recompute catalog-backed lines on draft estimates. Published lines are not in the statement. */
export async function refreshDraftLineMisc(query: Query, shopId: string, projectId?: number | null): Promise<number> {
  if (!(await hasColumn(query, "line_items", "misc_base"))) return 0;
  if (!(await hasColumn(query, "parts", "misc_applies"))) return 0;
  if (await hasColumn(query, "line_items", "misc_resolved")) {
    const { refreshDraftBlockMisc } = await import("./assembly-block-db.ts");
    return refreshDraftBlockMisc(query, shopId, projectId);
  }
  const rows = await query<{ id: number }>(REFRESH_SQL, [shopId, projectId ?? null]);
  return rows.length;
}

/**
 * The catalog part behind a line, using the same preference as a new line:
 * the match with the most assembly members wins.
 */
export async function catalogMatchForLine(
  query: Query,
  shopId: string,
  partNumber: string,
): Promise<{ id: number; isAssembly: boolean } | null> {
  const part = partNumber.trim();
  if (!part) return null;
  const rows = await query<{ id: number; is_assembly: boolean }>(
    `select id, coalesce(is_assembly, false) as is_assembly
       from parts
      where user_id = $1 and lower(btrim(part_number)) = lower($2)
      order by (
        select count(*) from assembly_members m
         where m.user_id = parts.user_id and m.assembly_id = parts.id
      ) desc, id
      limit 1`,
    [shopId, part],
  );
  const row = rows[0];
  if (!row) return null;
  return { id: Number(row.id), isAssembly: row.is_assembly === true };
}

/** Shop money settings land on draft estimates. Letterhead and a held bid stay. */
export async function pushDraftAdminMoney(query: Query, shopId: string, money: DraftAdminMoney): Promise<number> {
  if (!(await hasColumn(query, "projects", "bid_state"))) return 0;
  if (!(await hasColumn(query, "projects", "misc_pct"))) return 0;
  const present = await cachedColumnSet(query, "projects", MONEY_COLUMNS);
  const params: unknown[] = [shopId];
  const sets: string[] = [];
  for (const column of MONEY_COLUMNS) {
    if (!present.has(column)) continue;
    params.push(money[column]);
    sets.push(`${column} = $${params.length}`);
  }
  if (!sets.length) return 0;
  const rows = await query<{ id: number }>(
    `update projects set ${sets.join(", ")}
      where user_id = $1 and status = 'estimate' and bid_state = 'draft'
      returning id`,
    params,
  );
  return rows.length;
}
