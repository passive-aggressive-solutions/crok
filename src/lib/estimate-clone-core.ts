/**
 * Copy one estimate into a new draft.
 * The source row is only read. Published revisions, signatures, contract
 * reviews, accepted state, job links, audit rows, and job files stay behind.
 */

import { copyCostBlocks } from "./cost-blocks-db.ts";
import { copySectionImageLinks } from "./section-images-db.ts";
import { copyProjectSchedule } from "./section-schedule-core.ts";

export type CloneQuery = <T>(text: string, params?: unknown[]) => Promise<T[]>;

/** The only confirm the clone endpoint accepts. */
export const CLONE_CONFIRM_WORD = "YES";

export const CLONE_CONFIRM_MESSAGE = "Type YES to clone this estimate.";

export function cloneConfirmOk(value: string): boolean {
  return value === CLONE_CONFIRM_WORD;
}

/** The new estimate name. An empty source becomes "Copy of estimate". */
export function copyEstimateName(sourceName: string): string {
  const trimmed = sourceName.trim();
  return trimmed ? `Copy of ${trimmed}` : "Copy of estimate";
}

export type CloneEstimateInput = {
  /** Shop data owner. A row from another shop is not found. */
  userId: string;
  /** The person who clicked Clone. Stored as created_by. */
  actorUserId: string;
  sourceId: number;
  year: number;
  seq: number;
  number: string;
};

export type ClonedEstimate = { id: number; number: string };

type SourceRow = { id: number; status: string | null; name: string | null };

type ListRow = { id: number; user_id: string; name: string; sort_order: number; created_by: string | null };

type SectionRow = {
  id: number;
  user_id: string;
  name: string;
  sort_order: number;
  is_default: boolean;
  locked: boolean;
  business_pct: number | null;
  business_material: boolean | null;
  business_labor: boolean | null;
  business_rest: boolean | null;
  description: string | null;
  inhouse_hours: number | null;
  field_hours: number | null;
  proposal_notes: boolean | null;
  print_images: boolean | null;
};

type NoteRow = {
  shop_id: string;
  section_id: number;
  image_id: number;
  caption: string | null;
  sort_order: number;
};

type BuilderRow = {
  id: number;
  user_id: string;
  part_id: number | null;
  source_kind: string;
  part_number: string;
  name: string;
  pos_x: number;
  pos_y: number;
  unit: string;
  unit_cost: number;
  qty: number;
  belongs_to: string;
  power_zone: string;
  load_amps: number;
  load_type: string;
  receives_from_1: string;
  receives_from_2: string;
  receives_from_3: string;
  receives_from_4: string;
  receives_from_5: string;
  sends_to_1: string;
  sends_to_2: string;
  sends_to_3: string;
  sends_to_4: string;
  sends_to_5: string;
};

type LinkRow = {
  user_id: string;
  from_item_id: number;
  to_item_id: number;
  from_slot: number;
  to_slot: number;
};

type LineRow = {
  user_id: string;
  section: string;
  part_number: string;
  description: string;
  qty: number;
  unit: string;
  unit_cost: number;
  sort_order: number;
  part_list_id: number | null;
  line_notes: string | null;
  source_format: string | null;
  estimate_section_id: number | null;
  price_list: string | null;
  eng_hours: number;
  eng_ot_hours: number;
  shop_hours: number;
  su_db_hours: number;
  su_db_ot_hours: number;
  sb_hours: number;
  sb_ot_hours: number;
  shop_wire_hours: number;
  misc_applies: boolean | null;
  misc_base: number | null;
  misc_resolved: boolean | null;
  builder_item_id: number | null;
};

async function tableReady(query: CloneQuery, name: string): Promise<boolean> {
  const rows = await query<{ t: string | null }>(`select to_regclass($1)::text as t`, [`public.${name}`]);
  return Boolean(rows[0]?.t);
}

/**
 * Insert the draft and everything that defines it.
 * Returns null when the new number is already taken, so the caller can take the next one.
 * Throws before any insert when the source is missing, another shop's, or not an estimate.
 * The caller wraps this in one transaction so a later error leaves nothing behind.
 */
export async function cloneEstimateRows(
  query: CloneQuery,
  input: CloneEstimateInput,
): Promise<ClonedEstimate | null> {
  const locked = await query<SourceRow>(
    `select id, status, name from projects where id = $1 and user_id = $2 for update`,
    [input.sourceId, input.userId],
  );
  const source = locked[0];
  if (!source) throw new Error("Estimate not found");
  if ((source.status ?? "").trim() !== "estimate") throw new Error("Open an estimate to clone it.");

  const made = await query<{ id: number }>(
    `insert into projects (
       user_id, year, seq, number, name, client, crm_account_id, description, bid_due,
       overhead_pct, profit_pct, tax_pct, tax_exempt,
       business_pct, business_tabs,
       overhead_mode, overhead_amount, profit_mode, profit_amount,
       business_mode, business_amount, business_from_sections,
       tax_scope, tax_material, tax_labor,
       labor_basis, labor_profit_pct, material_profit_pct, misc_pct,
       inhouse_method, inhouse_pct, field_method, field_pct,
       print_show_parts, print_show_notes, print_show_sigs, print_valid_days,
       terms_id, print_logo_id, pm_owner, pm_notes,
       accred_logo_ids, accred_placement, proposal_show,
       job_start, job_finish, is_test, created_by, status, bid_state
     )
     select user_id, $3, $4, $5, $6, client, crm_account_id, description, bid_due,
            overhead_pct, profit_pct, tax_pct, tax_exempt,
            business_pct, business_tabs,
            overhead_mode, overhead_amount, profit_mode, profit_amount,
            business_mode, business_amount, business_from_sections,
            tax_scope, tax_material, tax_labor,
            labor_basis, labor_profit_pct, material_profit_pct, misc_pct,
            inhouse_method, inhouse_pct, field_method, field_pct,
            print_show_parts, print_show_notes, print_show_sigs, print_valid_days,
            terms_id, print_logo_id, pm_owner, pm_notes,
            accred_logo_ids, accred_placement, proposal_show,
            job_start, job_finish, is_test, $7, 'estimate', 'draft'
       from projects
      where id = $1 and user_id = $2
     on conflict (user_id, number) do nothing
     returning id`,
    [
      input.sourceId,
      input.userId,
      input.year,
      input.seq,
      input.number,
      copyEstimateName(source.name ?? ""),
      input.actorUserId,
    ],
  );
  const id = Number(made[0]?.id ?? 0);
  if (!id) return null;

  const listIds = await copyPartLists(query, input.sourceId, id);
  const sectionIds = await copySections(query, input.userId, input.sourceId, id);
  await copyNoteAttachments(query, input.sourceId, id, sectionIds);
  const builderIds = await copyBuilder(query, input.sourceId, id);
  await copyLines(query, input.sourceId, id, listIds, sectionIds, builderIds);
  await copyProjectSchedule(query, input.sourceId, id, sectionIds);
  await copyCostBlocks(query, input.sourceId, id, false);
  return { id, number: input.number };
}

async function copyPartLists(query: CloneQuery, sourceId: number, destId: number): Promise<Map<number, number>> {
  const ids = new Map<number, number>();
  if (!(await tableReady(query, "part_lists"))) return ids;
  const lists = await query<ListRow>(
    `select id, user_id, name, sort_order, created_by from part_lists where project_id = $1 order by id`,
    [sourceId],
  );
  for (const list of lists) {
    const next = await query<{ id: number }>(
      `insert into part_lists (user_id, project_id, name, sort_order, created_by)
       values ($1, $2, $3, $4, $5)
       returning id`,
      [list.user_id, destId, list.name, list.sort_order, list.created_by],
    );
    if (next[0]) ids.set(Number(list.id), Number(next[0].id));
  }
  return ids;
}

async function copySections(
  query: CloneQuery,
  userId: string,
  sourceId: number,
  destId: number,
): Promise<Map<number, number>> {
  const ids = new Map<number, number>();
  const rows = await query<SectionRow>(
    `select id, user_id, name, sort_order, is_default, locked,
            business_pct, business_material, business_labor, business_rest,
            description, inhouse_hours, field_hours, proposal_notes, print_images
       from estimate_sections
      where project_id = $1 and user_id = $2
      order by sort_order, id`,
    [sourceId, userId],
  );
  for (const section of rows) {
    const made = await query<{ id: number }>(
      `insert into estimate_sections (
         user_id, project_id, name, sort_order, is_default, locked,
         business_pct, business_material, business_labor, business_rest,
         description, inhouse_hours, field_hours, proposal_notes, print_images
       ) values (
         $1, $2, $3, $4, $5, $6,
         $7, $8, $9, $10,
         $11, $12, $13, $14, $15
       )
       returning id`,
      [
        section.user_id,
        destId,
        section.name,
        section.sort_order,
        section.is_default === true,
        section.locked === true,
        Number(section.business_pct) || 0,
        section.business_material === true,
        section.business_labor === true,
        section.business_rest === true,
        section.description ?? "",
        Number(section.inhouse_hours) || 0,
        Number(section.field_hours) || 0,
        section.proposal_notes === true,
        section.print_images === true,
      ],
    );
    const destSection = Number(made[0]?.id);
    if (!destSection) continue;
    ids.set(Number(section.id), destSection);
    await copySectionImageLinks({ query }, sourceId, Number(section.id), destId, destSection);
  }
  return ids;
}

async function copyNoteAttachments(
  query: CloneQuery,
  sourceId: number,
  destId: number,
  sectionIds: ReadonlyMap<number, number>,
): Promise<void> {
  if (!(await tableReady(query, "estimate_note_attachments"))) return;
  const rows = await query<NoteRow>(
    `select shop_id, section_id, image_id, caption, sort_order
       from estimate_note_attachments
      where project_id = $1
      order by sort_order, id`,
    [sourceId],
  );
  for (const row of rows) {
    const sectionId = sectionIds.get(Number(row.section_id));
    if (!sectionId) continue;
    await query(
      `insert into estimate_note_attachments (shop_id, project_id, section_id, image_id, caption, sort_order)
       values ($1, $2, $3, $4, $5, $6)`,
      [row.shop_id, destId, sectionId, row.image_id, row.caption ?? "", row.sort_order],
    );
  }
}

async function copyBuilder(query: CloneQuery, sourceId: number, destId: number): Promise<Map<number, number>> {
  const ids = new Map<number, number>();
  if (!(await tableReady(query, "estimate_builder_items"))) return ids;
  const items = await query<BuilderRow>(
    `select id, user_id, part_id, source_kind, part_number, name, pos_x, pos_y, unit, unit_cost, coalesce(qty, 1) as qty,
            belongs_to, power_zone, load_amps, load_type,
            receives_from_1, receives_from_2, receives_from_3, receives_from_4, receives_from_5,
            sends_to_1, sends_to_2, sends_to_3, sends_to_4, sends_to_5
       from estimate_builder_items
      where project_id = $1
      order by id`,
    [sourceId],
  );
  for (const item of items) {
    const made = await query<{ id: number }>(
      `insert into estimate_builder_items (
         user_id, project_id, part_id, source_kind, part_number, name, pos_x, pos_y, unit, unit_cost, qty,
         belongs_to, power_zone, load_amps, load_type,
         receives_from_1, receives_from_2, receives_from_3, receives_from_4, receives_from_5,
         sends_to_1, sends_to_2, sends_to_3, sends_to_4, sends_to_5
       ) values (
         $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11,
         $12, $13, $14, $15,
         $16, $17, $18, $19, $20,
         $21, $22, $23, $24, $25
       )
       returning id`,
      [
        item.user_id,
        destId,
        item.part_id,
        item.source_kind,
        item.part_number,
        item.name,
        item.pos_x,
        item.pos_y,
        item.unit,
        item.unit_cost,
        item.qty,
        item.belongs_to,
        item.power_zone,
        item.load_amps,
        item.load_type,
        item.receives_from_1,
        item.receives_from_2,
        item.receives_from_3,
        item.receives_from_4,
        item.receives_from_5,
        item.sends_to_1,
        item.sends_to_2,
        item.sends_to_3,
        item.sends_to_4,
        item.sends_to_5,
      ],
    );
    const destItem = Number(made[0]?.id);
    if (!destItem) continue;
    ids.set(Number(item.id), destItem);
    if (await tableReady(query, "estimate_builder_capabilities")) {
      await query(
        `insert into estimate_builder_capabilities (item_id, slot, attr_key, attr_value)
         select $1, slot, attr_key, attr_value
           from estimate_builder_capabilities
          where item_id = $2
          order by slot`,
        [destItem, item.id],
      );
    }
  }
  if (!(await tableReady(query, "estimate_builder_links"))) return ids;
  const links = await query<LinkRow>(
    `select user_id, from_item_id, to_item_id, from_slot, to_slot
       from estimate_builder_links
      where project_id = $1
      order by id`,
    [sourceId],
  );
  for (const link of links) {
    const fromId = ids.get(Number(link.from_item_id));
    const toId = ids.get(Number(link.to_item_id));
    if (!fromId || !toId || fromId === toId) continue;
    await query(
      `insert into estimate_builder_links (user_id, project_id, from_item_id, to_item_id, from_slot, to_slot)
       values ($1, $2, $3, $4, $5, $6)`,
      [link.user_id, destId, fromId, toId, link.from_slot, link.to_slot],
    );
  }
  return ids;
}

async function copyLines(
  query: CloneQuery,
  sourceId: number,
  destId: number,
  listIds: ReadonlyMap<number, number>,
  sectionIds: ReadonlyMap<number, number>,
  builderIds: ReadonlyMap<number, number>,
): Promise<void> {
  const lines = await query<LineRow>(
    `select user_id, section, part_number, description, qty, unit, unit_cost, sort_order,
            part_list_id, line_notes, source_format, estimate_section_id, price_list,
            eng_hours, eng_ot_hours, shop_hours, su_db_hours, su_db_ot_hours, sb_hours, sb_ot_hours, shop_wire_hours,
            misc_applies, misc_base, misc_resolved, builder_item_id
       from line_items
      where project_id = $1
      order by sort_order, id`,
    [sourceId],
  );
  for (const line of lines) {
    const partListId = line.part_list_id == null ? null : (listIds.get(Number(line.part_list_id)) ?? null);
    const sectionId = line.estimate_section_id == null ? null : (sectionIds.get(Number(line.estimate_section_id)) ?? null);
    const rawBuilder = line.builder_item_id == null ? null : Number(line.builder_item_id);
    const builderId = rawBuilder == null ? null : (builderIds.get(rawBuilder) ?? null);
    await query(
      `insert into line_items (
         user_id, project_id, section, part_number, description, qty, unit, unit_cost, sort_order,
         part_list_id, line_notes, purchased, purchased_at, purchased_by, source_format, estimate_section_id, price_list,
         eng_hours, eng_ot_hours, shop_hours, su_db_hours, su_db_ot_hours, sb_hours, sb_ot_hours, shop_wire_hours,
         misc_applies, misc_base, misc_resolved, builder_item_id
       ) values (
         $1, $2, $3, $4, $5, $6, $7, $8, $9,
         $10, $11, false, null, null, $12, $13, $14,
         $15, $16, $17, $18, $19, $20, $21, $22,
         $23, $24, $25, $26
       )`,
      [
        line.user_id,
        destId,
        line.section,
        line.part_number,
        line.description,
        line.qty,
        line.unit,
        line.unit_cost,
        line.sort_order,
        partListId,
        line.line_notes ?? "",
        line.source_format,
        sectionId,
        line.price_list,
        Number(line.eng_hours) || 0,
        Number(line.eng_ot_hours) || 0,
        Number(line.shop_hours) || 0,
        Number(line.su_db_hours) || 0,
        Number(line.su_db_ot_hours) || 0,
        Number(line.sb_hours) || 0,
        Number(line.sb_ot_hours) || 0,
        Number(line.shop_wire_hours) || 0,
        line.misc_applies === true,
        line.misc_base == null ? null : Number(line.misc_base),
        line.misc_resolved === true,
        builderId,
      ],
    );
  }
}
