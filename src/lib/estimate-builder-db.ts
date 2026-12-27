/**
 * Estimate builder rows. Reads the shop catalog (`parts`) and writes placed
 * items, links, and the lines Save to estimate owns. No runtime DDL.
 */
import { proposalIsEditable } from "./accepted-estimate-lock.ts";
import { emptyLineHours, type LineHours } from "./catalog-line-hours.ts";
import { resolveAddedCatalogLine } from "./estimate-line-price.ts";
import { nextSectionSort } from "./estimate-sections-core.ts";
import {
  applyShellSectionOrder,
  installLoadedHierarchy,
  loadBuilderHierarchy,
} from "./estimate-builder-hierarchy.ts";
import {
  BuilderRuleError,
  emptyBuilderStructure,
  DEFAULT_LOAD_AMPS,
  LOAD_LINES_DRAFT_MESSAGE,
  attributesFromSource,
  coerceQty,
  blankSlots,
  clearedLinkSlots,
  clearLinkSlots,
  connectItems,
  itemLabel,
  layoutLoadedLines,
  parseLoadType,
  placePoint,
  planBuilderSave,
  saveWriteMatchesLine,
  type BuilderAttributes,
  type BuilderBoard,
  type BuilderItem,
  type BuilderLink,
  type Capability,
  type LoadType,
  type SaveItem,
  type SaveLine,
  type SaveSection,
  type SaveWrite,
} from "./estimate-builder-core.ts";

export type BuilderQuery = <T>(text: string, params?: unknown[]) => Promise<T[]>;

const RECEIVE = ["receives_from_1", "receives_from_2", "receives_from_3", "receives_from_4", "receives_from_5"] as const;
const SEND = ["sends_to_1", "sends_to_2", "sends_to_3", "sends_to_4", "sends_to_5"] as const;

type ItemRow = {
  id: number;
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
  shell_id?: number | null;
};

type PartRow = ItemRow & { is_assembly: boolean };

const SLOT_SELECT = `
  coalesce(belongs_to, '') as belongs_to,
  coalesce(power_zone, '') as power_zone,
  coalesce(load_amps, 99) as load_amps,
  coalesce(load_type, 'AC') as load_type,
  coalesce(receives_from_1, '') as receives_from_1,
  coalesce(receives_from_2, '') as receives_from_2,
  coalesce(receives_from_3, '') as receives_from_3,
  coalesce(receives_from_4, '') as receives_from_4,
  coalesce(receives_from_5, '') as receives_from_5,
  coalesce(sends_to_1, '') as sends_to_1,
  coalesce(sends_to_2, '') as sends_to_2,
  coalesce(sends_to_3, '') as sends_to_3,
  coalesce(sends_to_4, '') as sends_to_4,
  coalesce(sends_to_5, '') as sends_to_5
`;

export async function loadBuilderBoard(q: BuilderQuery, userId: string, projectId: number): Promise<BuilderBoard> {
  const rows = await q<ItemRow>(
    `select id, part_id, source_kind, part_number, name, pos_x, pos_y, unit, unit_cost, coalesce(qty, 1) as qty, shell_id, ${SLOT_SELECT}
       from estimate_builder_items
      where user_id = $1 and project_id = $2
      order by id`,
    [userId, projectId],
  );
  const ids = rows.map((row) => Number(row.id));
  const caps = ids.length
    ? await q<{ item_id: number; slot: number; attr_key: string; attr_value: string }>(
        `select item_id, slot, attr_key, attr_value
           from estimate_builder_capabilities
          where item_id = any($1::int[])
          order by item_id, slot`,
        [ids],
      )
    : [];
  const links = await q<{ id: number; from_item_id: number; to_item_id: number; from_slot: number; to_slot: number }>(
    `select id, from_item_id, to_item_id, from_slot, to_slot
       from estimate_builder_links
      where user_id = $1 and project_id = $2
      order by id`,
    [userId, projectId],
  );
  const byItem = new Map<number, Capability[]>();
  for (const cap of caps) {
    const list = byItem.get(Number(cap.item_id)) ?? [];
    list.push({ key: cap.attr_key ?? "", value: cap.attr_value ?? "" });
    byItem.set(Number(cap.item_id), list);
  }
  const structure = await loadBuilderHierarchy(q, userId, projectId).catch((err: unknown) => {
    const message = err instanceof Error ? err.message : "";
    if (/estimate_builder_areas|does not exist/i.test(message)) return emptyBuilderStructure();
    throw err;
  });
  return {
    items: rows.map((row) => mapItem(row, byItem.get(Number(row.id)) ?? [])),
    links: links.map((row) => ({
      id: Number(row.id),
      fromId: Number(row.from_item_id),
      toId: Number(row.to_item_id),
      fromSlot: Number(row.from_slot),
      toSlot: Number(row.to_slot),
    })),
    ...structure,
  };
}

export async function placeFromPart(
  q: BuilderQuery,
  input: { userId: string; catalogUserId: string; projectId: number; partId: number; x: unknown; y: unknown; shellId?: number | null },
): Promise<void> {
  const parts = await q<PartRow>(
    `select id, id as part_id, case when coalesce(is_assembly, false) then 'assembly' else 'part' end as source_kind,
            coalesce(part_number, '') as part_number,
            coalesce(description, '') as name,
            0 as pos_x, 0 as pos_y,
            coalesce(nullif(uom, ''), nullif(unit, ''), 'ea') as unit,
            coalesce(unit_cost, 0) as unit_cost,
            coalesce(is_assembly, false) as is_assembly,
            ${SLOT_SELECT}
       from parts
      where id = $1 and user_id = $2
      limit 1`,
    [input.partId, input.catalogUserId],
  );
  const part = parts[0];
  if (!part) throw new BuilderRuleError("That part is not in the catalog.");
  const storedCaps = await q<{ attr_key: string; attr_value: string }>(
    `select attr_key, attr_value from part_builder_capabilities
      where part_id = $1 and slot between 1 and 5
      order by slot`,
    [input.partId],
  );
  const copied = attributesFromSource(attrsFromRow(part, storedCaps));
  const point = placePoint(input.x, input.y);
  const made = await q<{ id: number }>(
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
     ) returning id`,
    [
      input.userId,
      input.projectId,
      input.partId,
      part.is_assembly ? "assembly" : "part",
      part.part_number ?? "",
      part.name ?? "",
      point.x,
      point.y,
      part.unit || "ea",
      Number(part.unit_cost) || 0,
      copied.qty,
      copied.belongsTo,
      copied.powerZone,
      copied.loadAmps,
      copied.loadType,
      ...copied.receives,
      ...copied.sends,
    ],
  );
  const itemId = Number(made[0]?.id);
  if (!itemId) throw new BuilderRuleError("Could not place that part.");
  await writeCapabilities(q, itemId, copied.capabilities);
  if (input.shellId != null) await attachPlacedShell(q, input, itemId, copied.qty);
}

async function attachPlacedShell(
  q: BuilderQuery,
  input: { userId: string; catalogUserId: string; projectId: number; partId: number; shellId?: number | null },
  itemId: number,
  qty: number,
): Promise<void> {
  const shellId = input.shellId;
  if (shellId == null) return;
  const shells = await q<{ id: number; name: string }>(
    `select id, name from estimate_builder_shells where id = $1 and user_id = $2 and project_id = $3`,
    [shellId, input.userId, input.projectId],
  );
  const shell = shells[0];
  if (!shell) throw new BuilderRuleError("That shell is not on this estimate.");
  await q(
    `update estimate_builder_items set shell_id = $1, belongs_to = $2, updated_at = now()
      where id = $3 and user_id = $4 and project_id = $5`,
    [shellId, (shell.name ?? "").trim() || "Section", itemId, input.userId, input.projectId],
  );
  let perShop = 0;
  try {
    const hours = await q<{ labor_hours: number }>(
      `select coalesce(labor_hours, 0) as labor_hours from parts where id = $1 and user_id = $2`,
      [input.partId, input.catalogUserId],
    );
    perShop = Number(hours[0]?.labor_hours) || 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : "";
    if (!/does not exist|labor_hours/i.test(message)) throw err;
  }
  if (!(perShop > 0)) return;
  const total = Math.round(qty * perShop * 100) / 100;
  const muscle = await q<{ id: number }>(
    `insert into estimate_builder_muscles (user_id, project_id, shell_id, labor_key, label, pos_x, pos_y)
     values ($1, $2, $3, 'shop', 'SH', 0, 0)
     on conflict (shell_id, labor_key) do update set label = excluded.label
     returning id`,
    [input.userId, input.projectId, shellId],
  );
  const muscleId = Number(muscle[0]?.id);
  if (!muscleId) return;
  await q(
    `insert into estimate_builder_muscle_entries (muscle_id, item_id, source, hours, qty, label)
     values ($1, $2, 'bucket', $3, $4, $5)`,
    [muscleId, itemId, total, qty, ""],
  );
}

export type LoadLinesResult = {
  loaded: number;
  skippedPurchased: number;
  alreadyInBuilder: number;
  /** True when this pass created the first shells for blocks already on the canvas. */
  builtShells: boolean;
};

type LoadLineRow = {
  id: number;
  section: string;
  part_number: string;
  description: string;
  qty: number;
  unit: string;
  unit_cost: number;
  sort_order: number;
  purchased: boolean;
  builder_item_id: number | null;
};

/**
 * One pass over this estimate's lines. The caller wraps it in a transaction.
 * A line the builder already owns is left alone. A purchased line is left alone.
 * Every other line gets one block, then builder_item_id points at that block.
 */
export async function loadEstimateLines(
  q: BuilderQuery,
  input: { userId: string; catalogUserId: string; projectId: number },
): Promise<LoadLinesResult> {
  const projects = await q<{ status: string | null; bid_state: string | null }>(
    `select status, bid_state from projects where id = $1 and user_id = $2 for update`,
    [input.projectId, input.userId],
  );
  const project = projects[0];
  if (!project) throw new BuilderRuleError("Job not found");
  if (!proposalIsEditable(project.status, project.bid_state)) throw new BuilderRuleError(LOAD_LINES_DRAFT_MESSAGE);

  const lines = await q<LoadLineRow>(
    `select id,
            coalesce(section, '') as section,
            coalesce(part_number, '') as part_number,
            coalesce(description, '') as description,
            coalesce(qty, 1) as qty,
            coalesce(unit, '') as unit,
            coalesce(unit_cost, 0) as unit_cost,
            coalesce(sort_order, 0) as sort_order,
            coalesce(purchased, false) as purchased,
            builder_item_id
       from line_items
      where user_id = $1 and project_id = $2
      order by sort_order, id
      for update`,
    [input.userId, input.projectId],
  );
  let skippedPurchased = 0;
  let alreadyInBuilder = 0;
  const pending: LoadLineRow[] = [];
  for (const line of lines) {
    if (line.builder_item_id != null) {
      alreadyInBuilder += 1;
      continue;
    }
    if (line.purchased === true) {
      skippedPurchased += 1;
      continue;
    }
    pending.push(line);
  }
  if (!pending.length) {
    const builtShells = await installShellsIfNeeded(q, input);
    return { loaded: 0, skippedPurchased, alreadyInBuilder, builtShells };
  }

  const sections = await q<{ id: number; name: string; sort_order: number }>(
    `select id, name, sort_order from estimate_sections where project_id = $1 order by sort_order, id`,
    [input.projectId],
  );
  const occupied = await q<{ pos_x: number; pos_y: number }>(
    `select pos_x, pos_y from estimate_builder_items where user_id = $1 and project_id = $2`,
    [input.userId, input.projectId],
  );
  const spots = layoutLoadedLines(
    pending.map((line) => ({ id: Number(line.id), section: line.section ?? "", sortOrder: Number(line.sort_order) || 0 })),
    sections.map((row) => ({ id: Number(row.id), name: row.name ?? "", sortOrder: Number(row.sort_order) || 0 })),
    occupied.map((row) => ({ x: Number(row.pos_x) || 0, y: Number(row.pos_y) || 0 })),
  );
  const spotOf = new Map(spots.map((spot) => [spot.id, spot]));
  const numbers = [...new Set(pending.map((line) => line.part_number.trim().toLowerCase()).filter(Boolean))];
  const parts = numbers.length
    ? await q<PartRow>(
        `select id, id as part_id,
                case when coalesce(is_assembly, false) then 'assembly' else 'part' end as source_kind,
                coalesce(part_number, '') as part_number,
                coalesce(description, '') as name,
                0 as pos_x, 0 as pos_y,
                coalesce(nullif(uom, ''), nullif(unit, ''), 'ea') as unit,
                coalesce(unit_cost, 0) as unit_cost,
                coalesce(is_assembly, false) as is_assembly,
                ${SLOT_SELECT}
           from parts
          where user_id = $1
            and btrim(part_number) <> ''
            and lower(btrim(part_number)) = any($2::text[])`,
        [input.catalogUserId, numbers],
      )
    : [];
  const partIds = parts.map((part) => Number(part.id));
  const capRows = partIds.length
    ? await q<{ part_id: number; attr_key: string; attr_value: string }>(
        `select part_id, attr_key, attr_value
           from part_builder_capabilities
          where part_id = any($1::int[]) and slot between 1 and 5
          order by part_id, slot`,
        [partIds],
      )
    : [];
  const capsOf = new Map<number, { attr_key: string; attr_value: string }[]>();
  for (const cap of capRows) {
    const list = capsOf.get(Number(cap.part_id)) ?? [];
    list.push({ attr_key: cap.attr_key ?? "", attr_value: cap.attr_value ?? "" });
    capsOf.set(Number(cap.part_id), list);
  }

  for (const line of pending) {
    const part = pickCatalogPart(parts, line.part_number);
    const copied = part
      ? attributesFromSource({ ...attrsFromRow(part, capsOf.get(Number(part.id)) ?? []), belongsTo: line.section })
      : attributesFromSource({
          belongsTo: line.section,
          powerZone: "",
          loadAmps: DEFAULT_LOAD_AMPS,
          loadType: "AC",
          receives: [],
          sends: [],
          capabilities: [],
        });
    const spot = spotOf.get(Number(line.id)) ?? { x: LOADED_FALLBACK_X, y: LOADED_FALLBACK_Y };
    const point = placePoint(spot.x, spot.y);
    const made = await q<{ id: number }>(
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
       ) returning id`,
      [
        input.userId,
        input.projectId,
        part ? Number(part.id) : null,
        part?.is_assembly === true ? "assembly" : "part",
        line.part_number ?? "",
        line.description ?? "",
        point.x,
        point.y,
        line.unit ?? "",
        Number(line.unit_cost) || 0,
        coerceQty(line.qty),
        copied.belongsTo,
        copied.powerZone,
        copied.loadAmps,
        copied.loadType,
        ...copied.receives,
        ...copied.sends,
      ],
    );
    const itemId = Number(made[0]?.id);
    if (!itemId) throw new BuilderRuleError("Could not load that line.");
    await writeCapabilities(q, itemId, copied.capabilities);
    const claimed = await q<{ id: number }>(
      `update line_items
          set builder_item_id = $1
        where id = $2 and user_id = $3 and project_id = $4
          and builder_item_id is null
          and coalesce(purchased, false) = false
        returning id`,
      [itemId, line.id, input.userId, input.projectId],
    );
    if (!claimed[0]) throw new BuilderRuleError("That line changed before it could be loaded.");
  }
  const builtShells = await installShellsIfNeeded(q, input);
  return { loaded: pending.length, skippedPurchased, alreadyInBuilder, builtShells };
}

/** A canvas that already has blocks but no shells gets the hierarchy once. */
async function installShellsIfNeeded(
  q: BuilderQuery,
  input: { userId: string; catalogUserId: string; projectId: number },
): Promise<boolean> {
  const items = await q<{ id: number }>(
    `select id from estimate_builder_items where user_id = $1 and project_id = $2 limit 1`,
    [input.userId, input.projectId],
  );
  if (!items[0]) return false;
  const before = await q<{ id: number }>(
    `select id from estimate_builder_shells where user_id = $1 and project_id = $2 limit 1`,
    [input.userId, input.projectId],
  );
  await installLoadedHierarchy(q, input);
  if (before[0]) return false;
  const after = await q<{ id: number }>(
    `select id from estimate_builder_shells where user_id = $1 and project_id = $2 limit 1`,
    [input.userId, input.projectId],
  );
  return Boolean(after[0]);
}

const LOADED_FALLBACK_X = 28;
const LOADED_FALLBACK_Y = 28;

function pickCatalogPart(parts: readonly PartRow[], partNumber: string): PartRow | null {
  const want = partNumber.trim().toLowerCase();
  if (!want) return null;
  const hits = parts.filter((part) => (part.part_number ?? "").trim().toLowerCase() === want);
  hits.sort((a, b) => {
    const aExact = a.part_number === partNumber ? 0 : 1;
    const bExact = b.part_number === partNumber ? 0 : 1;
    if (aExact !== bExact) return aExact - bExact;
    return Number(a.id) - Number(b.id);
  });
  return hits[0] ?? null;
}

export async function moveBuilderItem(
  q: BuilderQuery,
  input: { userId: string; projectId: number; itemId: number; x: unknown; y: unknown },
): Promise<void> {
  const point = placePoint(input.x, input.y);
  const rows = await q<{ id: number }>(
    `update estimate_builder_items
        set pos_x = $1, pos_y = $2, updated_at = now()
      where id = $3 and user_id = $4 and project_id = $5
      returning id`,
    [point.x, point.y, input.itemId, input.userId, input.projectId],
  );
  if (!rows[0]) throw new BuilderRuleError("That item is not on this estimate.");
}

export async function updateBuilderAttrs(
  q: BuilderQuery,
  input: { userId: string; projectId: number; itemId: number; attrs: BuilderAttributes },
): Promise<void> {
  const board = await loadBuilderBoard(q, input.userId, input.projectId);
  const current = board.items.find((item) => item.id === input.itemId);
  if (!current) throw new BuilderRuleError("That item is not on this estimate.");
  const next = attributesFromSource(input.attrs);
  await writeAttrs(q, input.userId, input.projectId, input.itemId, next);
  const fromLinks = board.links.filter((link) => link.fromId === input.itemId);
  const toLinks = board.links.filter((link) => link.toId === input.itemId);
  const dropFrom = new Set(clearedLinkSlots(current.sends, next.sends, fromLinks.map((link) => link.fromSlot)));
  const dropTo = new Set(clearedLinkSlots(current.receives, next.receives, toLinks.map((link) => link.toSlot)));
  const dropIds = board.links
    .filter((link) => (link.fromId === input.itemId && dropFrom.has(link.fromSlot)) || (link.toId === input.itemId && dropTo.has(link.toSlot)))
    .map((link) => link.id);
  if (dropIds.length) {
    await q(
      `delete from estimate_builder_links
        where user_id = $1 and project_id = $2 and id = any($3::int[])`,
      [input.userId, input.projectId, dropIds],
    );
  }
}

export async function removeBuilderItem(
  q: BuilderQuery,
  input: { userId: string; projectId: number; itemId: number },
): Promise<void> {
  const board = await loadBuilderBoard(q, input.userId, input.projectId);
  const current = board.items.find((item) => item.id === input.itemId);
  if (!current) throw new BuilderRuleError("That item is not on this estimate.");
  for (const link of board.links) {
    if (link.fromId !== input.itemId && link.toId !== input.itemId) continue;
    const otherId = link.fromId === input.itemId ? link.toId : link.fromId;
    const column = link.fromId === input.itemId ? RECEIVE[link.toSlot - 1] : SEND[link.fromSlot - 1];
    if (!column) continue;
    await q(
      `update estimate_builder_items set ${column} = '', updated_at = now()
        where id = $1 and user_id = $2 and project_id = $3`,
      [otherId, input.userId, input.projectId],
    );
  }
  await q(
    `delete from estimate_builder_items where id = $1 and user_id = $2 and project_id = $3`,
    [input.itemId, input.userId, input.projectId],
  );
}

export async function addBuilderLink(
  q: BuilderQuery,
  input: { userId: string; projectId: number; fromId: number; toId: number },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const board = await loadBuilderBoard(q, input.userId, input.projectId);
  const from = board.items.find((item) => item.id === input.fromId);
  const to = board.items.find((item) => item.id === input.toId);
  if (!from || !to) return { ok: false, error: "That item is not on this estimate." };
  const planned = connectItems({
    fromId: from.id,
    toId: to.id,
    fromLabel: itemLabel(from.partNumber, from.name),
    toLabel: itemLabel(to.partNumber, to.name),
    sends: from.sends,
    receives: to.receives,
    existing: board.links,
  });
  if (!planned.ok) return planned;
  const sendCol = SEND[planned.fromSlot - 1];
  const receiveCol = RECEIVE[planned.toSlot - 1];
  if (!sendCol || !receiveCol) return { ok: false, error: "This item already sends to 5 places." };
  await q(
    `update estimate_builder_items set ${sendCol} = $1, updated_at = now()
      where id = $2 and user_id = $3 and project_id = $4`,
    [planned.sends[planned.fromSlot - 1], from.id, input.userId, input.projectId],
  );
  await q(
    `update estimate_builder_items set ${receiveCol} = $1, updated_at = now()
      where id = $2 and user_id = $3 and project_id = $4`,
    [planned.receives[planned.toSlot - 1], to.id, input.userId, input.projectId],
  );
  try {
    const made = await q<{ id: number }>(
      `insert into estimate_builder_links (user_id, project_id, from_item_id, to_item_id, from_slot, to_slot)
       values ($1, $2, $3, $4, $5, $6)
       returning id`,
      [input.userId, input.projectId, from.id, to.id, planned.fromSlot, planned.toSlot],
    );
    if (!made[0]) return { ok: false, error: "That link is already drawn." };
  } catch (err) {
    await q(
      `update estimate_builder_items set ${sendCol} = '', updated_at = now()
        where id = $1 and user_id = $2 and project_id = $3`,
      [from.id, input.userId, input.projectId],
    );
    await q(
      `update estimate_builder_items set ${receiveCol} = '', updated_at = now()
        where id = $1 and user_id = $2 and project_id = $3`,
      [to.id, input.userId, input.projectId],
    );
    const message = err instanceof Error ? err.message : "";
    if (/unique|duplicate/i.test(message)) return { ok: false, error: "That link is already drawn." };
    throw err;
  }
  return { ok: true };
}

export async function removeBuilderLink(
  q: BuilderQuery,
  input: { userId: string; projectId: number; linkId: number },
): Promise<void> {
  const board = await loadBuilderBoard(q, input.userId, input.projectId);
  const link = board.links.find((row) => row.id === input.linkId);
  if (!link) throw new BuilderRuleError("That link is not on this estimate.");
  const from = board.items.find((item) => item.id === link.fromId);
  const to = board.items.find((item) => item.id === link.toId);
  if (from) {
    const cleared = clearLinkSlots(from.sends, blankSlots(), link.fromSlot, 0);
    const column = SEND[link.fromSlot - 1];
    if (column) {
      await q(
        `update estimate_builder_items set ${column} = $1, updated_at = now()
          where id = $2 and user_id = $3 and project_id = $4`,
        [cleared.sends[link.fromSlot - 1] ?? "", from.id, input.userId, input.projectId],
      );
    }
  }
  if (to) {
    const cleared = clearLinkSlots(blankSlots(), to.receives, 0, link.toSlot);
    const column = RECEIVE[link.toSlot - 1];
    if (column) {
      await q(
        `update estimate_builder_items set ${column} = $1, updated_at = now()
          where id = $2 and user_id = $3 and project_id = $4`,
        [cleared.receives[link.toSlot - 1] ?? "", to.id, input.userId, input.projectId],
      );
    }
  }
  await q(
    `delete from estimate_builder_links where id = $1 and user_id = $2 and project_id = $3`,
    [input.linkId, input.userId, input.projectId],
  );
}

export type MiscChoice = { applies: boolean; base: number | null };

function hoursFromLine(row: {
  eng_hours: number;
  eng_ot_hours: number;
  shop_hours: number;
  su_db_hours: number;
  su_db_ot_hours: number;
  sb_hours: number;
  sb_ot_hours: number;
  shop_wire_hours: number;
}): LineHours {
  return {
    engHours: Number(row.eng_hours) || 0,
    engOtHours: Number(row.eng_ot_hours) || 0,
    shopHours: Number(row.shop_hours) || 0,
    suDbHours: Number(row.su_db_hours) || 0,
    suDbOtHours: Number(row.su_db_ot_hours) || 0,
    sbHours: Number(row.sb_hours) || 0,
    sbOtHours: Number(row.sb_ot_hours) || 0,
    shopWireHours: Number(row.shop_wire_hours) || 0,
  };
}

function textMatchesLine(item: SaveItem, line: SaveLine): boolean {
  const part = item.partNumber.trim();
  const description = item.name.trim() || part || "Item";
  const unit = item.unit.trim() || "ea";
  const cost = Number.isFinite(item.unitCost) ? item.unitCost : 0;
  return (
    line.partNumber.trim() === part &&
    (line.description.trim() || line.partNumber.trim() || "Item") === description &&
    (line.unit.trim() || "ea") === unit &&
    Math.abs(line.unitCost - cost) < 1e-6
  );
}

/**
 * New blocks take the catalog price, kit quote, and hour buckets Add line
 * would store. A block that still matches its line keeps that line, so Load
 * then Save does not reprice it.
 */
export async function priceBuilderItems(
  q: BuilderQuery,
  input: { shopId: string; miscPct?: number; items: readonly SaveItem[]; lines: readonly SaveLine[] },
): Promise<SaveItem[]> {
  const out: SaveItem[] = [];
  for (const item of input.items) {
    const line = input.lines.find((row) => row.builderItemId === item.id);
    const qty = item.qty != null && item.qty > 0 ? coerceQty(item.qty) : coerceQty(line?.qty);
    if (line && textMatchesLine(item, line)) {
      out.push({
        ...item,
        qty: Math.abs(qty - line.qty) < 1e-9 ? line.qty : qty,
        name: line.description,
        partNumber: line.partNumber,
        unit: line.unit,
        unitCost: line.unitCost,
        hours: line.hours ?? emptyLineHours(),
        priceList: line.priceList ?? null,
      });
      continue;
    }
    if (!item.partId) {
      out.push({
        ...item,
        qty,
        hours: line?.hours ?? emptyLineHours(),
        priceList: line?.priceList ?? null,
      });
      continue;
    }
    const priced = await resolveAddedCatalogLine(q, {
      shopId: input.shopId,
      section: item.belongsTo,
      partNumber: item.partNumber,
      description: item.name,
      unitCost: item.unitCost,
      partId: item.partId,
      priceFrom: "stored",
      miscPct: input.miscPct,
    });
    out.push({
      ...item,
      qty,
      name: priced.description,
      unitCost: priced.unitCost,
      partId: priced.partId ?? item.partId,
      hours: priced.hours,
      priceList: priced.priceList,
    });
  }
  return out;
}

export async function applyBuilderSave(
  q: BuilderQuery,
  input: {
    userId: string;
    projectId: number;
    items: readonly SaveItem[];
    sections: readonly SaveSection[];
    lines: readonly SaveLine[];
    miscFor?: (write: SaveWrite) => Promise<MiscChoice>;
    guardNewLine?: (write: SaveWrite) => Promise<void>;
  },
): Promise<{ createdSections: string[]; written: number; deleted: number }> {
  const plan = planBuilderSave(input);
  if (!plan.ok) throw new BuilderRuleError(plan.error);
  const misc = new Map<number, MiscChoice>();
  if (input.miscFor) {
    for (const write of plan.writes) misc.set(write.itemId, await input.miscFor(write));
  }
  const known = new Map(input.sections.map((section) => [section.name.trim().toLowerCase(), section]));
  let sortBase = nextSectionSort(input.sections);
  const created: string[] = [];
  for (const name of plan.createSections) {
    const id = await insertSection(q, input.userId, input.projectId, name, sortBase, input.sections.length + created.length === 0);
    known.set(name.trim().toLowerCase(), { id, name, sortOrder: sortBase });
    created.push(name);
    sortBase += 1;
  }
  let sort = await nextLineSort(q, input.projectId);
  let written = 0;
  for (const write of plan.writes) {
    const section = known.get(write.sectionName.trim().toLowerCase());
    const sectionId = section?.id ?? null;
    const choice = misc.get(write.itemId) ?? { applies: false, base: null };
    if (write.lineId == null) {
      if (input.guardNewLine) await input.guardNewLine(write);
      await q(
        `insert into line_items (
           user_id, project_id, section, part_number, description, qty, unit, unit_cost,
           sort_order, estimate_section_id, builder_item_id, price_list,
           eng_hours, eng_ot_hours, shop_hours, su_db_hours, su_db_ot_hours, sb_hours, sb_ot_hours, shop_wire_hours,
           misc_applies, misc_base
         ) values (
           $1, $2, $3, $4, $5, $6, $7, $8,
           $9, $10, $11, $12,
           $13, $14, $15, $16, $17, $18, $19, $20,
           $21, $22
         )`,
        [
          input.userId,
          input.projectId,
          write.sectionName,
          write.partNumber,
          write.description,
          write.qty,
          write.unit,
          write.unitCost,
          sort,
          sectionId,
          write.itemId,
          write.priceList,
          write.hours.engHours,
          write.hours.engOtHours,
          write.hours.shopHours,
          write.hours.suDbHours,
          write.hours.suDbOtHours,
          write.hours.sbHours,
          write.hours.sbOtHours,
          write.hours.shopWireHours,
          choice.applies,
          choice.base,
        ],
      );
      sort += 1;
    } else {
      const current = input.lines.find((row) => row.id === write.lineId);
      if (current && saveWriteMatchesLine(current, write)) {
        written += 1;
        continue;
      }
      await q(
        `update line_items
            set section = $1, part_number = $2, description = $3, qty = $4, unit = $5, unit_cost = $6,
                estimate_section_id = $7, price_list = $8,
                eng_hours = $9, eng_ot_hours = $10, shop_hours = $11, su_db_hours = $12,
                su_db_ot_hours = $13, sb_hours = $14, sb_ot_hours = $15, shop_wire_hours = $16,
                misc_applies = $17, misc_base = $18
          where id = $19 and user_id = $20 and project_id = $21 and builder_item_id = $22
            and coalesce(purchased, false) = false`,
        [
          write.sectionName,
          write.partNumber,
          write.description,
          write.qty,
          write.unit,
          write.unitCost,
          sectionId,
          write.priceList,
          write.hours.engHours,
          write.hours.engOtHours,
          write.hours.shopHours,
          write.hours.suDbHours,
          write.hours.suDbOtHours,
          write.hours.sbHours,
          write.hours.sbOtHours,
          write.hours.shopWireHours,
          choice.applies,
          choice.base,
          write.lineId,
          input.userId,
          input.projectId,
          write.itemId,
        ],
      );
    }
    written += 1;
  }
  if (plan.deleteLineIds.length) {
    await q(
      `delete from line_items
        where user_id = $1 and project_id = $2
          and builder_item_id is not null
          and id = any($3::int[])
          and coalesce(purchased, false) = false`,
      [input.userId, input.projectId, plan.deleteLineIds],
    );
  }
  await applyShellSectionOrder(q, input.userId, input.projectId);
  return { createdSections: created, written, deleted: plan.deleteLineIds.length };
}

export async function loadSaveSnapshot(
  q: BuilderQuery,
  userId: string,
  projectId: number,
): Promise<{ items: SaveItem[]; sections: SaveSection[]; lines: SaveLine[] }> {
  const board = await loadBuilderBoard(q, userId, projectId);
  const sections = await q<{ id: number; name: string; sort_order: number }>(
    `select id, name, sort_order from estimate_sections where project_id = $1 order by sort_order, id`,
    [projectId],
  );
  const lines = await q<{
    id: number;
    builder_item_id: number | null;
    purchased: boolean;
    section: string;
    part_number: string;
    description: string;
    qty: number;
    unit: string;
    unit_cost: number;
    price_list: string | null;
    eng_hours: number;
    eng_ot_hours: number;
    shop_hours: number;
    su_db_hours: number;
    su_db_ot_hours: number;
    sb_hours: number;
    sb_ot_hours: number;
    shop_wire_hours: number;
  }>(
    `select id, builder_item_id, coalesce(purchased, false) as purchased, section, part_number, description, qty, unit, unit_cost,
            price_list,
            coalesce(eng_hours, 0) as eng_hours, coalesce(eng_ot_hours, 0) as eng_ot_hours,
            coalesce(shop_hours, 0) as shop_hours, coalesce(su_db_hours, 0) as su_db_hours,
            coalesce(su_db_ot_hours, 0) as su_db_ot_hours, coalesce(sb_hours, 0) as sb_hours,
            coalesce(sb_ot_hours, 0) as sb_ot_hours, coalesce(shop_wire_hours, 0) as shop_wire_hours
       from line_items
      where user_id = $1 and project_id = $2
      order by sort_order, id`,
    [userId, projectId],
  );
  return {
    items: board.items.map((item) => ({
      id: item.id,
      partId: item.partId,
      belongsTo: item.belongsTo,
      partNumber: item.partNumber,
      name: item.name,
      unit: item.unit,
      unitCost: item.unitCost,
      qty: coerceQty(item.qty),
    })),
    sections: sections.map((row) => ({ id: Number(row.id), name: row.name, sortOrder: Number(row.sort_order) || 0 })),
    lines: lines.map((row) => ({
      id: Number(row.id),
      builderItemId: row.builder_item_id == null ? null : Number(row.builder_item_id),
      purchased: row.purchased === true,
      section: row.section ?? "",
      partNumber: row.part_number ?? "",
      description: row.description ?? "",
      qty: Number(row.qty) || 0,
      unit: row.unit ?? "ea",
      unitCost: Number(row.unit_cost) || 0,
      priceList: row.price_list ?? null,
      hours: hoursFromLine(row),
    })),
  };
}

async function insertSection(
  q: BuilderQuery,
  userId: string,
  projectId: number,
  name: string,
  sortOrder: number,
  isDefault: boolean,
): Promise<number> {
  try {
    const made = await q<{ id: number }>(
      `insert into estimate_sections (user_id, project_id, name, sort_order, is_default)
       values ($1, $2, $3, $4, $5)
       returning id`,
      [userId, projectId, name, sortOrder, isDefault],
    );
    if (made[0]) return Number(made[0].id);
  } catch (err) {
    const message = err instanceof Error ? err.message : "";
    if (!/unique|duplicate/i.test(message)) throw err;
  }
  const again = await q<{ id: number }>(
    `select id from estimate_sections
      where project_id = $1 and lower(btrim(name)) = lower(btrim($2))
      limit 1`,
    [projectId, name],
  );
  if (!again[0]) throw new BuilderRuleError("Could not add that section.");
  return Number(again[0].id);
}

async function nextLineSort(q: BuilderQuery, projectId: number): Promise<number> {
  const rows = await q<{ n: number }>(
    `select coalesce(max(sort_order), -1) + 1 as n from line_items where project_id = $1`,
    [projectId],
  );
  return Number(rows[0]?.n) || 0;
}

async function writeAttrs(
  q: BuilderQuery,
  userId: string,
  projectId: number,
  itemId: number,
  attrs: BuilderAttributes,
): Promise<void> {
  const params: unknown[] = [
    attrs.belongsTo,
    attrs.powerZone,
    attrs.loadAmps,
    attrs.loadType,
    coerceQty(attrs.qty),
    ...attrs.receives,
    ...attrs.sends,
    itemId,
    userId,
    projectId,
  ];
  const sets = [
    "belongs_to = $1",
    "power_zone = $2",
    "load_amps = $3",
    "load_type = $4",
    "qty = $5",
    ...RECEIVE.map((name, index) => `${name} = $${6 + index}`),
    ...SEND.map((name, index) => `${name} = $${11 + index}`),
  ];
  const rows = await q<{ id: number }>(
    `update estimate_builder_items set ${sets.join(", ")}, updated_at = now()
      where id = $16 and user_id = $17 and project_id = $18
      returning id`,
    params,
  );
  if (!rows[0]) throw new BuilderRuleError("That item is not on this estimate.");
  await writeCapabilities(q, itemId, attrs.capabilities);
}

async function writeCapabilities(q: BuilderQuery, itemId: number, capabilities: Capability[]): Promise<void> {
  await q(`delete from estimate_builder_capabilities where item_id = $1`, [itemId]);
  for (let i = 0; i < capabilities.length; i += 1) {
    const row = capabilities[i];
    if (!row) continue;
    await q(
      `insert into estimate_builder_capabilities (item_id, slot, attr_key, attr_value) values ($1, $2, $3, $4)`,
      [itemId, i + 1, row.key, row.value],
    );
  }
}

function attrsFromRow(row: ItemRow, caps: readonly { attr_key: string; attr_value: string }[]): BuilderAttributes {
  return {
    belongsTo: row.belongs_to ?? "",
    powerZone: row.power_zone ?? "",
    loadAmps: Number(row.load_amps),
    loadType: parseLoadType(row.load_type) as LoadType,
    qty: coerceQty(row.qty),
    receives: [row.receives_from_1, row.receives_from_2, row.receives_from_3, row.receives_from_4, row.receives_from_5],
    sends: [row.sends_to_1, row.sends_to_2, row.sends_to_3, row.sends_to_4, row.sends_to_5],
    capabilities: caps.map((cap) => ({ key: cap.attr_key ?? "", value: cap.attr_value ?? "" })),
  };
}

function mapItem(row: ItemRow, caps: Capability[]): BuilderItem {
  const attrs = attributesFromSource({ ...attrsFromRow(row, []), capabilities: caps });
  return {
    id: Number(row.id),
    partId: row.part_id == null ? null : Number(row.part_id),
    sourceKind: row.source_kind === "assembly" ? "assembly" : "part",
    partNumber: row.part_number ?? "",
    name: row.name ?? "",
    x: Number(row.pos_x) || 0,
    y: Number(row.pos_y) || 0,
    unit: row.unit || "ea",
    unitCost: Number(row.unit_cost) || 0,
    shellId: row.shell_id == null ? null : Number(row.shell_id),
    ...attrs,
  };
}
