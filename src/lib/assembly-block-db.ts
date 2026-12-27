/**
 * Block rows, the draft recompute, and applying a reviewed sheet plan.
 * Published estimates are not in the refresh.
 * misc_base for a blocked assembly is the shop-mode children's cost.
 * A zero block adds nothing. A custom percent is scaled into that base.
 * Customer-supplied children are left out. A member with no block keeps
 * its share of the line price. The shop rate is applied when the line is priced.
 */
import { BLOCK_TYPE_SEED, type BlockMode } from "./assembly-block-core.ts";
import { usableAssemblyDescription } from "./estimating-workbook-core.ts";
import { ASSEMBLY_BLOCK_LOCKED } from "./assembly-block-edit-core.ts";
import type { BlockPlan } from "./assembly-block-sheet.ts";

type Query = <T>(text: string, params?: unknown[]) => Promise<T[]>;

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
kids as (
  select c.line_id,
         pr.misc_pct as shop_pct,
         m.qty as member_qty,
         ch.unit_cost as child_cost,
         coalesce(m.customer_supplied, false) as supplied,
         coalesce(ch.misc_applies, true) as misc_applies,
         b.id as block_id,
         b.mode as block_mode,
         b.misc_pct as block_pct
    from chosen c
    join line_items li on li.id = c.line_id
    join projects pr on pr.id = li.project_id
    join assembly_members m on m.assembly_id = c.part_id
    join parts ch on ch.id = m.component_id
    left join assembly_blocks b on b.id = m.block_id
   where c.is_assembly
),
rolled as (
  select line_id,
         bool_or(block_id is not null and not supplied and member_qty > 0) as any_block,
         coalesce(bool_or(not supplied and member_qty > 0 and misc_applies and block_id is null), false) as legacy_on,
         coalesce(sum(case when not supplied and member_qty > 0 then member_qty * child_cost else 0 end), 0) as all_ext,
         coalesce(sum(case when not supplied and member_qty > 0 and misc_applies and block_id is null then member_qty * child_cost else 0 end), 0) as legacy_ext,
         coalesce(sum(
           case
             when supplied or not (member_qty > 0) then 0
             when block_id is null then case when misc_applies then member_qty * child_cost else 0 end
             when block_mode = 'zero' then 0
             when block_mode = 'rate' and shop_pct > 0 then member_qty * child_cost * coalesce(block_pct, 0) / shop_pct
             when block_mode = 'rate' then 0
             else member_qty * child_cost
           end
         ), 0) as base_ext
    from kids
   group by line_id
)
update line_items li
   set misc_applies = case
         when not c.is_assembly then c.misc_applies
         when coalesce(r.any_block, false) then coalesce(r.base_ext, 0) > 0
         else coalesce(r.legacy_on, false)
       end,
       misc_resolved = coalesce(c.is_assembly, false) and coalesce(r.any_block, false),
       misc_base = case
         when not c.is_assembly then null
         when coalesce(r.any_block, false) then coalesce(r.base_ext, 0)
         when coalesce(r.legacy_on, false) and coalesce(r.all_ext, 0) > 0 and li.unit_cost > 0
           then least(li.unit_cost, li.unit_cost * least(1, r.legacy_ext / r.all_ext))
         else 0
       end
  from chosen c
  left join rolled r on r.line_id = c.line_id
 where li.id = c.line_id
 returning li.id, c.is_assembly as is_assembly
`;

export type DraftBlockRefresh = {
  /** Material lines the draft refresh wrote, including plain catalog parts. */
  lines: number;
  /** Assembly lines whose base was rewritten from the current block modes. */
  assemblies: number;
};

function assemblyFlag(value: unknown): boolean {
  return value === true;
}

/** Recompute draft MISC bases. Published and accepted estimates are not in the statement. */
export async function refreshDraftBlockDetail(
  query: Query,
  shopId: string,
  projectId?: number | null,
): Promise<DraftBlockRefresh> {
  const rows = await query<{ id: number; is_assembly: boolean }>(REFRESH_SQL, [shopId, projectId ?? null]);
  return {
    lines: rows.length,
    assemblies: rows.filter((row) => assemblyFlag(row.is_assembly)).length,
  };
}

export async function refreshDraftBlockMisc(query: Query, shopId: string, projectId?: number | null): Promise<number> {
  const done = await refreshDraftBlockDetail(query, shopId, projectId);
  return done.lines;
}

/** Published estimates that use these assemblies. Their stored bases stay until a new revision. */
export async function countPublishedAssemblyHold(query: Query, shopId: string, assemblyIds: readonly number[]): Promise<number> {
  const ids = [...new Set(assemblyIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))];
  if (!ids.length) return 0;
  const rows = await query<{ n: number }>(
    `select count(distinct pr.id)::int as n
       from projects pr
       join line_items li on li.project_id = pr.id
       join parts p
         on p.user_id = pr.user_id
        and lower(btrim(p.part_number)) = lower(btrim(li.part_number))
        and coalesce(p.is_assembly, false)
      where pr.user_id = $1
        and pr.status = 'estimate'
        and pr.bid_state = 'published'
        and p.id = any($2::int[])
        and btrim(coalesce(li.part_number, '')) <> ''
        and (li.section = 'Material' or li.section like 'Material %')`,
    [shopId, ids],
  );
  return Number(rows[0]?.n) || 0;
}

export async function ensureBlockTypes(query: Query, shopId: string): Promise<void> {
  for (const row of BLOCK_TYPE_SEED) {
    await query(
      `insert into assembly_block_types (user_id, name, mode)
       values ($1, $2, $3)
       on conflict (user_id, lower(name)) do nothing`,
      [shopId, row.name, row.mode],
    );
  }
}

function onFlag(value: unknown): boolean {
  return value === true || value === "t" || value === "true";
}

async function blockEditorColumns(query: Query): Promise<boolean> {
  const rows = await query<{ n: number }>(
    `select count(*)::int as n from information_schema.columns
      where table_schema = 'public' and table_name = 'assembly_blocks'
        and column_name in ('locked', 'manual')`,
  );
  return Number(rows[0]?.n) >= 2;
}

export async function setAssemblyBlockMode(
  query: Query,
  input: { shopId: string; actorId: string; blockId: number; mode: BlockMode; pct: number | null },
): Promise<void> {
  const guarded = await blockEditorColumns(query);
  const rows = await query<{ assembly_id: number; name: string; mode: string; misc_pct: number | null; locked: boolean }>(
    guarded
      ? `select assembly_id, name, mode, misc_pct, coalesce(locked, false) as locked
           from assembly_blocks where id = $1 and user_id = $2`
      : `select assembly_id, name, mode, misc_pct, false as locked
           from assembly_blocks where id = $1 and user_id = $2`,
    [input.blockId, input.shopId],
  );
  const row = rows[0];
  if (!row) throw new Error("Block not found");
  if (onFlag(row.locked)) throw new Error(ASSEMBLY_BLOCK_LOCKED);
  const nextPct = input.mode === "rate" ? input.pct : null;
  if (row.mode === input.mode && Number(row.misc_pct) === Number(nextPct)) return;
  await query(
    `update assembly_blocks set mode = $3, misc_pct = $4 where id = $1 and user_id = $2`,
    [input.blockId, input.shopId, input.mode, nextPct],
  );
  await query(
    `insert into assembly_block_audit (shop_id, actor_id, assembly_id, block_name, old_mode, new_mode, old_pct, new_pct)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [input.shopId, input.actorId, row.assembly_id, row.name, row.mode, input.mode, row.misc_pct, nextPct],
  );
  await refreshDraftBlockMisc(query, input.shopId);
}

async function upsertBlock(
  query: Query,
  shopId: string,
  actorId: string,
  assemblyId: number,
  name: string,
  mode: BlockMode,
  pct: number | null,
): Promise<number> {
  const existing = await query<{ id: number; mode: string; misc_pct: number | null }>(
    `select id, mode, misc_pct from assembly_blocks
      where user_id = $1 and assembly_id = $2 and lower(name) = lower($3)`,
    [shopId, assemblyId, name],
  );
  const storedPct = mode === "rate" ? pct : null;
  const found = existing[0];
  if (!found) {
    const made = await query<{ id: number }>(
      `insert into assembly_blocks (user_id, assembly_id, name, mode, misc_pct)
       values ($1, $2, $3, $4, $5)
       returning id`,
      [shopId, assemblyId, name, mode, storedPct],
    );
    const id = Number(made[0]?.id);
    await query(
      `insert into assembly_block_audit (shop_id, actor_id, assembly_id, block_name, old_mode, new_mode, old_pct, new_pct)
       values ($1, $2, $3, $4, null, $5, null, $6)`,
      [shopId, actorId, assemblyId, name, mode, storedPct],
    );
    return id;
  }
  if (found.mode !== mode || Number(found.misc_pct) !== Number(storedPct)) {
    await query(`update assembly_blocks set mode = $2, misc_pct = $3, name = $4 where id = $1`, [
      found.id,
      mode,
      storedPct,
      name,
    ]);
    await query(
      `insert into assembly_block_audit (shop_id, actor_id, assembly_id, block_name, old_mode, new_mode, old_pct, new_pct)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [shopId, actorId, assemblyId, name, found.mode, mode, found.misc_pct, storedPct],
    );
  }
  return Number(found.id);
}

export type BlockApplyResult = {
  blocks: number;
  /** Draft assembly lines rewritten from the block modes. Published lines are not included. */
  draftLines: number;
  /** Published estimates that use an assembly from this plan. They keep the stored base. */
  publishedSkipped: number;
  /** Assembly descriptions that were the letter L and now use the tab description. */
  descriptions: number;
  /** Draft lines whose description was the letter L and now use the catalog text. */
  lineDescriptions: number;
  /** Catalog parts whose blank, L, or part-number description now uses the sheet text. */
  partDescriptions: number;
  /** Draft lines filled from those sheet descriptions. A published line is not included. */
  partLines: number;
};

type GuardBlock = { id: number; name: string; locked: boolean; manual: boolean };

function blockNameKey(name: string): string {
  return name.trim().toLowerCase();
}

/** Writes the reviewed plan. Does not create parts and does not touch a held estimate.
 * A locked block and a manual block keep their mode and their members. */
export async function applyBlockPlan(query: Query, shopId: string, actorId: string, plan: BlockPlan): Promise<BlockApplyResult> {
  let blocks = 0;
  let descriptions = 0;
  const assemblyIds: number[] = [];
  const guarded = await blockEditorColumns(query);
  for (const assembly of plan.assemblies) {
    assemblyIds.push(assembly.assemblyId);
    const nextDescription = usableAssemblyDescription(assembly.sheetDescription ?? "");
    if (nextDescription) {
      const renamed = await query<{ id: number }>(
        `update parts set description = $3
          where id = $1 and user_id = $2
            and coalesce(is_assembly, false)
            and btrim(description) = 'L'
          returning id`,
        [assembly.assemblyId, shopId, nextDescription],
      );
      descriptions += renamed.length;
    }
    const held: GuardBlock[] = guarded
      ? (
          await query<{ id: number; name: string; locked: boolean; manual: boolean }>(
            `select id, name, coalesce(locked, false) as locked, coalesce(manual, false) as manual
               from assembly_blocks where user_id = $1 and assembly_id = $2`,
            [shopId, assembly.assemblyId],
          )
        ).map((row) => ({
          id: Number(row.id),
          name: row.name,
          locked: onFlag(row.locked),
          manual: onFlag(row.manual),
        }))
      : [];
    const skip = new Set(held.filter((row) => row.locked || row.manual).map((row) => blockNameKey(row.name)));
    for (const block of assembly.blocks) {
      if (skip.has(blockNameKey(block.name))) continue;
      const blockId = await upsertBlock(query, shopId, actorId, assembly.assemblyId, block.name, block.mode, block.pct);
      blocks += 1;
      for (const part of block.parts) {
        if (guarded) {
          await query(
            `update assembly_members m
                set block_id = $1
               from parts p
              where m.user_id = $2
                and m.assembly_id = $3
                and m.component_id = p.id
                and lower(btrim(p.part_number)) = lower(btrim($4))
                and coalesce(m.manual, false) = false
                and not exists (
                  select 1 from assembly_blocks hb
                   where hb.id = m.block_id
                     and (coalesce(hb.locked, false) or coalesce(hb.manual, false))
                )`,
            [blockId, shopId, assembly.assemblyId, part],
          );
        } else {
          await query(
            `update assembly_members m
                set block_id = $1
               from parts p
              where m.user_id = $2
                and m.assembly_id = $3
                and m.component_id = p.id
                and lower(btrim(p.part_number)) = lower(btrim($4))`,
            [blockId, shopId, assembly.assemblyId, part],
          );
        }
      }
    }
  }
  const refreshed = await refreshDraftBlockDetail(query, shopId);
  const publishedSkipped = await countPublishedAssemblyHold(query, shopId, assemblyIds);
  const lineDescriptions = await refreshDraftLetterDescriptions(query, shopId);
  const partDescriptions = await applySheetPartDescriptions(query, shopId, plan.partDescriptions ?? []);
  return {
    blocks,
    draftLines: refreshed.assemblies,
    publishedSkipped,
    descriptions,
    lineDescriptions,
    partDescriptions: partDescriptions.parts,
    partLines: partDescriptions.lines,
  };
}

/** Fill a blank, L, or part-number description from the sheet. A hand-written description stays. */
export async function applySheetPartDescriptions(
  query: Query,
  shopId: string,
  rows: readonly { partNumber: string; description: string }[],
): Promise<{ parts: number; lines: number }> {
  const clean = rows
    .map((row) => ({ partNumber: row.partNumber.trim(), description: usableAssemblyDescription(row.description) }))
    .filter((row) => row.partNumber && row.description);
  if (!clean.length) return { parts: 0, lines: 0 };
  const partNumbers = clean.map((row) => row.partNumber);
  const descriptions = clean.map((row) => row.description);
  const parts = await query<{ id: number }>(
    `with incoming as (
       select * from unnest($2::text[], $3::text[]) as t(part_number, description)
     )
     update parts p
        set description = i.description
       from incoming i
      where p.user_id = $1
        and lower(btrim(p.part_number)) = lower(btrim(i.part_number))
        and coalesce(p.is_assembly, false) = false
        and btrim(p.description) is distinct from btrim(i.description)
        and (
          btrim(p.description) = ''
          or btrim(p.description) = 'L'
          or lower(regexp_replace(btrim(p.description), '[[:space:]_]+', '', 'g'))
             = lower(regexp_replace(btrim(p.part_number), '[[:space:]_]+', '', 'g'))
        )
      returning p.id`,
    [shopId, partNumbers, descriptions],
  );
  const lines = await query<{ id: number }>(
    `with incoming as (
       select * from unnest($2::text[], $3::text[]) as t(part_number, description)
     )
     update line_items li
        set description = i.description
       from incoming i, projects pr
      where pr.id = li.project_id
        and pr.user_id = $1
        and pr.status = 'estimate'
        and pr.bid_state = 'draft'
        and lower(btrim(li.part_number)) = lower(btrim(i.part_number))
        and btrim(li.description) is distinct from btrim(i.description)
        and (
          btrim(li.description) = ''
          or btrim(li.description) = 'L'
          or lower(regexp_replace(btrim(li.description), '[[:space:]_]+', '', 'g'))
             = lower(regexp_replace(btrim(li.part_number), '[[:space:]_]+', '', 'g'))
        )
      returning li.id`,
    [shopId, partNumbers, descriptions],
  );
  return { parts: parts.length, lines: lines.length };
}

const LETTER_L_SQL = `
with ranked as (
  select li.id as line_id,
         p.description as part_description,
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
     and btrim(li.description) = 'L'
     and btrim(coalesce(p.description, '')) <> ''
     and btrim(p.description) <> 'L'
)
update line_items li
   set description = ranked.part_description
  from ranked
 where li.id = ranked.line_id
   and ranked.rn = 1
 returning li.id
`;

/**
 * Draft lines whose description is still the letter L take the catalog
 * part's current description. A published estimate and a saved revision
 * are not in the statement. Prices are not written.
 */
export async function refreshDraftLetterDescriptions(
  query: Query,
  shopId: string,
  projectId?: number | null,
): Promise<number> {
  const rows = await query<{ id: number }>(LETTER_L_SQL, [shopId, projectId ?? null]);
  return rows.length;
}

function blockLabel(name: string): string {
  const text = name.trim().replace(/\s+/g, " ");
  if (!text || text.length > 80) throw new Error("Name the block.");
  return text;
}

function shopOrZero(mode: string): "shop" | "zero" {
  if (mode === "shop" || mode === "zero") return mode;
  throw new Error("Pick shop or none.");
}

async function assemblyOpen(query: Query, shopId: string, assemblyId: number): Promise<void> {
  const rows = await query<{ is_locked: boolean }>(
    `select coalesce(is_locked, false) as is_locked from parts where id = $1 and user_id = $2`,
    [assemblyId, shopId],
  );
  if (!rows[0]) throw new Error("Part not found");
  if (onFlag(rows[0].is_locked)) throw new Error("That item is locked. Unlock it first.");
}

async function nameTaken(query: Query, shopId: string, assemblyId: number, name: string, exceptId?: number): Promise<boolean> {
  const rows = await query<{ id: number }>(
    `select id from assembly_blocks
      where user_id = $1 and assembly_id = $2 and lower(name) = lower($3) and id <> $4`,
    [shopId, assemblyId, name, exceptId ?? 0],
  );
  return Boolean(rows[0]);
}

export async function createAssemblyBlock(
  query: Query,
  input: { shopId: string; actorId: string; assemblyId: number; name: string; mode: "shop" | "zero" },
): Promise<number> {
  const name = blockLabel(input.name);
  const mode = shopOrZero(input.mode);
  await assemblyOpen(query, input.shopId, input.assemblyId);
  if (await nameTaken(query, input.shopId, input.assemblyId, name)) {
    throw new Error("That block name is already on this assembly.");
  }
  const made = await query<{ id: number }>(
    `insert into assembly_blocks (user_id, assembly_id, name, mode, misc_pct, locked, manual)
     values ($1, $2, $3, $4, null, false, true)
     returning id`,
    [input.shopId, input.assemblyId, name, mode],
  );
  const id = Number(made[0]?.id);
  await query(
    `insert into assembly_block_audit (shop_id, actor_id, assembly_id, block_name, old_mode, new_mode, old_pct, new_pct)
     values ($1, $2, $3, $4, null, $5, null, null)`,
    [input.shopId, input.actorId, input.assemblyId, name, mode],
  );
  return id;
}

async function copyName(query: Query, shopId: string, assemblyId: number, name: string): Promise<string> {
  const base = `${name} copy`.slice(0, 80);
  if (!(await nameTaken(query, shopId, assemblyId, base))) return base;
  for (let n = 2; n < 50; n += 1) {
    const next = `${name} copy ${n}`.slice(0, 80);
    if (!(await nameTaken(query, shopId, assemblyId, next))) return next;
  }
  throw new Error("That block name is already on this assembly.");
}

/** A new manual block with the same parts. The copy is unlocked. */
export async function cloneAssemblyBlock(
  query: Query,
  input: { shopId: string; actorId: string; blockId: number },
): Promise<number> {
  const rows = await query<{ assembly_id: number; name: string; mode: string; misc_pct: number | null }>(
    `select assembly_id, name, mode, misc_pct from assembly_blocks where id = $1 and user_id = $2`,
    [input.blockId, input.shopId],
  );
  const row = rows[0];
  if (!row) throw new Error("Block not found");
  await assemblyOpen(query, input.shopId, Number(row.assembly_id));
  const name = await copyName(query, input.shopId, Number(row.assembly_id), row.name);
  const mode = row.mode === "zero" || row.mode === "rate" || row.mode === "shop" ? row.mode : "shop";
  const made = await query<{ id: number }>(
    `insert into assembly_blocks (user_id, assembly_id, name, mode, misc_pct, locked, manual)
     values ($1, $2, $3, $4, $5, false, true)
     returning id`,
    [input.shopId, row.assembly_id, name, mode, row.misc_pct],
  );
  const id = Number(made[0]?.id);
  await query(
    `insert into assembly_members (
       user_id, assembly_id, component_id, qty, customer_supplied, group_label, block_id, manual, sort_order
     )
     select user_id, assembly_id, component_id, qty, customer_supplied, group_label, $3, true, sort_order
       from assembly_members
      where user_id = $1 and block_id = $2`,
    [input.shopId, input.blockId, id],
  );
  await query(
    `insert into assembly_block_audit (shop_id, actor_id, assembly_id, block_name, old_mode, new_mode, old_pct, new_pct)
     values ($1, $2, $3, $4, null, $5, null, $6)`,
    [input.shopId, input.actorId, row.assembly_id, name, mode, row.misc_pct],
  );
  await refreshDraftBlockMisc(query, input.shopId);
  return id;
}

export async function setAssemblyBlockLock(
  query: Query,
  input: { shopId: string; blockId: number; locked: boolean },
): Promise<void> {
  const rows = await query<{ id: number; locked: boolean }>(
    `select id, coalesce(locked, false) as locked from assembly_blocks where id = $1 and user_id = $2`,
    [input.blockId, input.shopId],
  );
  if (!rows[0]) throw new Error("Block not found");
  if (onFlag(rows[0].locked) === input.locked) return;
  await query(`update assembly_blocks set locked = $3 where id = $1 and user_id = $2`, [
    input.blockId,
    input.shopId,
    input.locked,
  ]);
}

export async function updateAssemblyBlock(
  query: Query,
  input: { shopId: string; actorId: string; blockId: number; name: string; mode: BlockMode },
): Promise<void> {
  const rows = await query<{ assembly_id: number; name: string; mode: string; misc_pct: number | null; locked: boolean }>(
    `select assembly_id, name, mode, misc_pct, coalesce(locked, false) as locked
       from assembly_blocks where id = $1 and user_id = $2`,
    [input.blockId, input.shopId],
  );
  const row = rows[0];
  if (!row) throw new Error("Block not found");
  if (onFlag(row.locked)) throw new Error(ASSEMBLY_BLOCK_LOCKED);
  const name = blockLabel(input.name);
  const mode = input.mode === "rate" ? "rate" : shopOrZero(input.mode);
  if (await nameTaken(query, input.shopId, Number(row.assembly_id), name, input.blockId)) {
    throw new Error("That block name is already on this assembly.");
  }
  const nextPct = mode === "rate" ? row.misc_pct : null;
  if (row.name === name && row.mode === mode && Number(row.misc_pct) === Number(nextPct)) return;
  await query(`update assembly_blocks set name = $3, mode = $4, misc_pct = $5 where id = $1 and user_id = $2`, [
    input.blockId,
    input.shopId,
    name,
    mode,
    nextPct,
  ]);
  await query(
    `insert into assembly_block_audit (shop_id, actor_id, assembly_id, block_name, old_mode, new_mode, old_pct, new_pct)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [input.shopId, input.actorId, row.assembly_id, name, row.mode, mode, row.misc_pct, nextPct],
  );
  await refreshDraftBlockMisc(query, input.shopId);
}
